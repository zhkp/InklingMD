// 场景 input：连续输入 → 输入延迟（issue #216）
//
// 测量方式：页面内 rAF 循环 + execCommand('insertText')，逐字符记录
//   - inputSyncMs：单次插入的同步阻塞时长（PM 事务处理耗时）
//   - inputPaintMs：插入 → 下一帧绘制（更接近体感延迟，主判据）
// 不用 page.keyboard.type：它每个字符一次 CDP 往返，往返噪声远大于真实输入延迟。
//
// 两个指标都送进 baseline 比较，因为它们的敏感度互补（实测 1000 行档）：
//   - inputSyncMs ≈ 1.9ms：只含 JS 同步开销，无 vsync 量化，对亚帧级回归最敏感
//   - inputPaintMs ≈ 17ms：含等待下一帧，被 vsync 量化到 ~16.7ms 的整数倍，
//     但只有它能捕获布局/绘制侧的回归（JS 侧看不出来的那部分）
//
// 防假阴性：整批结束后必须校验文档文本长度真的增长了。execCommand 在未生效时
// 返回 false 且耗时接近 0，若不校验，"编辑器根本没接收输入"会被记录成"极快"。

import { expect, test } from "@playwright/test";
import { PERF_DOC_PATH } from "../inject";
import { bootWithFiles, focusEditorEnd, openFileInTree } from "../helpers";
import {
  createAttributionAggregator,
  createSessionProbe,
  INPUT_LANDING_RETRIES,
  installObservers,
  installPerfProbe,
  readObservers,
  readPerfProbeEvents,
  runInputBurst,
  waitForProbeBuckets,
  waitRenderStable,
} from "../metrics";
import {
  detectEnv,
  fixtureFor,
  kindsFor,
  readRunContext,
  shouldRun,
  testTimeoutMs,
  writeRawFile,
} from "../runner";

const ctx = readRunContext();
const CHARS = 60;

for (const tier of ctx.tiers) {
  for (const kind of kindsFor("input")) {
    const id = `input-${tier}-${kind}`;

    test(id, async ({ page }) => {
      // 单测超时按档位（#247）：Playwright 的 test(details) 只认 tag/annotation，不认 timeout 选项
      test.setTimeout(testTimeoutMs(tier));
      test.skip(!shouldRun(id, ctx), "不在本次运行范围（复测过滤）");

      const fixture = fixtureFor(tier, kind);
      const probe = createSessionProbe();
      const attribution = createAttributionAggregator();
      const paintSamples: number[] = [];
      const syncSamples: number[] = [];
      const longTaskCount: number[] = [];
      const longTaskMs: number[] = [];
      const longTaskMax: number[] = [];
      const clsValues: number[] = [];
      const heapDeltas: number[] = [];
      // #457 阶段 0：statsSettle 逐次事件（时间戳 + 触发来源），随 raw 落盘
      const settleTrace: { round: number; trigger: string; start: number; end: number }[] = [];

      for (let round = 0; round < ctx.warmups + ctx.rounds; round += 1) {
        // 一轮 = 重新 goto + 注入 + 测量。输入未全部落地时**重来一轮**：
        // 每轮本就把文档复位，重试不污染测量；重试到上限才判测量故障（守卫语义不变）。
        const measured = await (async () => {
          for (let attempt = 0; ; attempt += 1) {
            // 每轮重新 goto + 注入：文档回到初始状态，无需 undo，也不会被上一轮的插入撑大
            await bootWithFiles(page, [{ path: PERF_DOC_PATH, content: fixture.content }]);
            await openFileInTree(page, PERF_DOC_PATH, 120_000);
            await page.evaluate(waitRenderStable, {
              stableFrames: 10,
              maxFrames: 900,
            });
            await focusEditorEnd(page);

            await page.evaluate(installObservers);
            await page.evaluate(installPerfProbe);
            const burst = await page.evaluate(runInputBurst, {
              count: CHARS,
              text: "x",
            });
            const observers = await page.evaluate(readObservers);
            // WYSIWYG 的逐键延迟由 publisher 150ms 防抖主导，#374 的统计防抖只会在
            // 停笔后跑一次，二者不在同一窗口：这里的归因只用于记录「停笔后统计一次
            // 要多久」，不能反过来解释上面的 inputPaintMs/inputSyncMs。
            // 等待用轮询：L 档发布前要序列化全文，固定 700ms 采不到（首轮实测缺失）。
            const buckets = await waitForProbeBuckets(page, ["statsSettle"]);
            // 逐次事件与桶同轮采集（探针状态随每轮 goto 重置，不会跨轮累积）
            const settleEvents = await page.evaluate(readPerfProbeEvents);

            // 假阴性守卫：输入必须真的落到文档里
            if (burst.allApplied && burst.inserted >= CHARS) {
              return { burst, observers, buckets, settleEvents };
            }
            if (attempt >= INPUT_LANDING_RETRIES) {
              expect(
                burst.allApplied,
                `${id}：execCommand 未能插入文本（含 ${INPUT_LANDING_RETRIES} 次重试）`,
              ).toBe(true);
              expect(burst.inserted).toBeGreaterThanOrEqual(CHARS);
              return { burst, observers, buckets, settleEvents };
            }
            console.warn(
              `[perf] ${id} 第 ${round + 1} 轮输入未全部落地（allApplied=${burst.allApplied}, ` +
                `inserted=${burst.inserted}），重新加载后重试 ${attempt + 1}/${INPUT_LANDING_RETRIES}`,
            );
          }
        })();
        const { burst, observers, buckets, settleEvents } = measured;

        if (round >= ctx.warmups) {
          // 标定负载：#236 与编辑器代码无关的固定工作量，用于把「机器慢」与「代码回归」分开
          await probe.measure(page);
          attribution.add(buckets);
          for (const ev of settleEvents) {
            settleTrace.push({
              round,
              trigger: ev.trigger,
              start: Math.round(ev.start * 100) / 100,
              end: Math.round(ev.end * 100) / 100,
            });
          }
          paintSamples.push(...burst.paint);
          syncSamples.push(...burst.sync);
          longTaskCount.push(observers.longTaskCount);
          longTaskMs.push(observers.longTaskMs);
          // 单次最长长任务（#387 验收项），逐轮 push 后取最坏一次
          longTaskMax.push(observers.longTaskMaxMs);
          clsValues.push(observers.cls);
          heapDeltas.push(
            observers.heapStartMB !== null && observers.heapEndMB !== null
              ? Math.round((observers.heapEndMB - observers.heapStartMB) * 100) / 100
              : 0,
          );
        }
      }

      expect(paintSamples.length).toBe(CHARS * ctx.rounds);

      writeRawFile({
        id,
        scenario: "input",
        tier,
        kind,
        env: detectEnv(),
        profile: ctx.profile,
        rounds: ctx.rounds,
        warmups: ctx.warmups,
        fixture: {
          version: fixture.version,
          hash: fixture.hash,
          lines: fixture.lines,
          source: fixture.source,
        },
        samples: { inputPaintMs: paintSamples, inputSyncMs: syncSamples },
        scalars: {
          ...probe.scalars(),
          ...attribution.scalars(),
          longTaskCount: avg(longTaskCount),
          longTaskMs: avg(longTaskMs),
          longTaskMaxMs: maxOf(longTaskMax),
          cls: avg(clsValues),
          heapDeltaMB: avg(heapDeltas),
        },
        attributionCoverage: attribution.coverage(),
        statsSettleTrace: settleTrace,
      });
    });
  }
}

function avg(values: number[]): number {
  if (values.length === 0) return 0;
  return Math.round((values.reduce((s, v) => s + v, 0) / values.length) * 100) / 100;
}

/** 轮次聚合：取最坏一次（单次长任务用，均值会掩盖偶发长任务） */
function maxOf(values: number[]): number {
  if (values.length === 0) return 0;
  return Math.round(values.reduce((m, v) => (v > m ? v : m), 0) * 100) / 100;
}
