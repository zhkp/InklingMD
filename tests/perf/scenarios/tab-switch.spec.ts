// 场景 tab-switch：标签切换 → 完成耗时（issue #216）
//
// 打开两个文档（目标档位 A + 小文档 B），测 A→B 与 B→A 两个方向并都记入样本，
// 消除"切出 / 切回"的方向性偏差。计时同样用页面内 pointerdown 打点。

import { expect, test } from "@playwright/test";
import { PERF_DOC_PATH, PERF_SECOND_DOC_PATH } from "../inject";
import { bootWithFiles, openFileInTree } from "../helpers";
import {
  armFpsRecoverySampler,
  armTiming,
  createSessionProbe,
  installObservers,
  readFpsRecovery,
  readObservers,
  readTimingStart,
  waitRenderStable,
  waitTwoFrames,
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
import { buildFixture } from "../fixtures";

const ctx = readRunContext();

/** 副文档：固定 200 行纯文本，代表"另一个已打开的普通文件" */
const SECOND_DOC = buildFixture({ lines: 200, kind: "plain" });

async function clickTab(page: import("@playwright/test").Page, name: string) {
  const tab = page.locator(".tab").filter({ hasText: name }).first();
  await tab.click();
  await expect(page.locator(".tab-active")).toContainText(name, {
    timeout: 60_000,
  });
}

for (const tier of ctx.tiers) {
  for (const kind of kindsFor("tab-switch")) {
    const id = `tab-switch-${tier}-${kind}`;

    test(id, async ({ page }) => {
      // 单测超时按档位（#247）：Playwright 的 test(details) 只认 tag/annotation，不认 timeout 选项
      test.setTimeout(testTimeoutMs(tier));
      test.skip(!shouldRun(id, ctx), "不在本次运行范围（复测过滤）");

      const fixture = fixtureFor(tier, kind);
      const probe = createSessionProbe();
      const switchSamples: number[] = [];
      const longTaskCount: number[] = [];
      const longTaskMs: number[] = [];
      const longTaskMax: number[] = [];
      const clsValues: number[] = [];
      const heapDeltas: number[] = [];
      const fpsRecovery: number[] = [];

      for (let round = 0; round < ctx.warmups + ctx.rounds; round += 1) {
        await bootWithFiles(page, [
          { path: PERF_DOC_PATH, content: fixture.content },
          { path: PERF_SECOND_DOC_PATH, content: SECOND_DOC },
        ]);
        await openFileInTree(page, PERF_DOC_PATH, 120_000);
        await openFileInTree(page, PERF_SECOND_DOC_PATH, 120_000);
        await page.evaluate(waitRenderStable, {
          stableFrames: 10,
          maxFrames: 900,
        });

        const collect =
          round >= ctx.warmups
            ? (ms: number) => switchSamples.push(ms)
            : (_ms: number) => {};

        await page.evaluate(installObservers);

        // A（大文档）→ B（小文档）
        await clickTab(page, "readme.md");
        await page.evaluate(armTiming, { event: "pointerdown" } as const);
        await clickTab(page, "todo.md");
        await page.evaluate(waitRenderStable, {
          stableFrames: 6,
          maxFrames: 600,
        });
        const endB = await page.evaluate(waitTwoFrames);
        const startB = await page.evaluate(readTimingStart);
        collect(endB - startB);

        // B → A
        // v2.3.4 验证指标：切换点击前安装帧率恢复采样器（仅采集轮）。
        // switchMs 在「scrollHeight 稳定 6 帧」后就返回（~800ms），但 mermaid 空闲
        // 预渲染风暴可以在那之后把帧率压在 6~26fps 长达 ~10s——fpsRecoveryMs 测
        // 「切回后多久才重新变顺滑」，目前只披露不判定（见 report.mjs disclosureRows）。
        const collectRecovery = round >= ctx.warmups;
        if (collectRecovery) {
          // cast 说明：采样器的 opts 是可选参数，与 Playwright PageFunction<void, …> 的
          // 形参类型（void）不兼容；运行时 Playwright 以 undefined 调用，走默认判据。
          await page.evaluate(armFpsRecoverySampler as unknown as () => void);
        }
        await page.evaluate(armTiming, { event: "pointerdown" } as const);
        await clickTab(page, "readme.md");
        await page.evaluate(waitRenderStable, {
          stableFrames: 6,
          maxFrames: 600,
        });
        const endA = await page.evaluate(waitTwoFrames);
        const startA = await page.evaluate(readTimingStart);
        collect(endA - startA);

        // ⚠️ 顺序契约：observers 必须在恢复采样**之前**快照——
        // readFpsRecovery 会阻塞到帧率恢复（秒级），若放在前面会把这段等待
        // 计入 longTask 观测窗口，污染 longTaskCount/longTaskMs 的测量语义。
        const observers = await page.evaluate(readObservers);
        if (collectRecovery) {
          // 同上的 cast：waitMs 可选，运行时以 undefined 调用（默认 45s 轮询上限）。
          fpsRecovery.push(
            await page.evaluate(readFpsRecovery as unknown as () => Promise<number>),
          );
        }
        if (round >= ctx.warmups) {
          // 标定负载：#236 与编辑器代码无关的固定工作量，用于把「机器慢」与「代码回归」分开
          await probe.measure(page);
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

      expect(switchSamples.length).toBe(ctx.rounds * 2);

      writeRawFile({
        id,
        scenario: "tab-switch",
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
        samples: { switchMs: switchSamples },
        scalars: {
          ...probe.scalars(),
          longTaskCount: avg(longTaskCount),
          longTaskMs: avg(longTaskMs),
          longTaskMaxMs: maxOf(longTaskMax),
          cls: avg(clsValues),
          heapDeltaMB: avg(heapDeltas),
          fpsRecoveryMs: recoveryAgg(fpsRecovery),
        },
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

/**
 * fpsRecoveryMs 聚合：任一轮未在上限内恢复（-1）就记 -1（最坏情况优先）。
 * 不能把 -1 与正数一起取均值——那会把「从未恢复」粉饰成「部分恢复」。
 */
function recoveryAgg(values: number[]): number {
  if (values.length === 0) return 0;
  if (values.some((v) => v < 0)) return -1;
  return avg(values);
}
