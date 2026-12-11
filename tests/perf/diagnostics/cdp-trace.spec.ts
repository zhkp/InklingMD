// CDP CPU Profiler 诊断 spec（issue #457 阶段 0 沉淀，issue #463 跟踪）
//
// **opt-in**：仅当 `PERF_CDP_TRACE=1` 时运行。默认 benchmark（benchmark.mjs）
// 不设该变量 → 本 spec 恒 skip，不进 CI 门禁、不影响任何现有场景。
// 手动运行示例（本机 Windows 需 PERF_PORT 覆盖保留端口段，见 AGENTS.md 本机经验）：
//   PERF_CDP_TRACE=1 PERF_PORT=3000 npx playwright test \
//     --config tests/perf/playwright.perf.config.ts cdp-trace
//
// 目的：把「单次 Long Task」分解到函数级占比 + 时间位置，回答 #463 的待解问题
// （装饰来源 / appendTransaction 位置解析来源 / 是否全量进 DOM / 测试装置成分）。
// 口径与 scenarios/input.spec.ts 对齐：同一 fixture 生成器、同一 burst 方式
// （逐字符 execCommand + 每字符一帧）、同一启动/注入/打开流程。
//
// 能力本体在 ../cdp-trace.ts（归类/对齐/聚合为纯逻辑，单测见
// tests/unit/perf-cdp-trace.test.ts；本 spec 是它们的真实调用链）。

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { PERF_DOC_PATH } from "../inject";
import { bootWithFiles, focusEditorEnd, openFileInTree } from "../helpers";
import {
  installPerfProbe,
  readPerfProbeEvents,
  runInputBurst,
  waitForProbeBuckets,
  waitRenderStable,
} from "../metrics";
import {
  buildCdpTraceReport,
  DEFAULT_SAMPLING_INTERVAL_US,
  installLongTaskRecorder,
  readLongTaskRecorder,
  startCdpCpuProfiler,
  stopCdpCpuProfiler,
} from "../cdp-trace";
import { buildFixture, countLines, fixtureHash } from "../fixtures";

/** 与 input.spec.ts 一致的 burst 长度 */
const CHARS = 60;
/** 默认 #457/#463 的验收档位（L=20k 行）；本机快速迭代可用 PERF_CDP_TRACE_LINES=1000 */
const LINES = Number(process.env.PERF_CDP_TRACE_LINES ?? "20000");
/** 报告落盘路径（tmp/ 已 gitignore；产物是诊断数据，不进仓库） */
const OUT_PATH = process.env.PERF_CDP_TRACE_OUT ?? "tmp/cdp-trace-output.json";

test("cdp-trace input-L-rich single burst", async ({ page }) => {
  test.skip(
    process.env.PERF_CDP_TRACE !== "1",
    "opt-in 诊断：仅 PERF_CDP_TRACE=1 时运行",
  );
  // 20k 行档的 burst + settle 等待可能到分钟级（对齐 input 场景 L 档超时线再放宽）
  test.setTimeout(420_000);

  const fixture = buildFixture({ lines: LINES, kind: "rich" });
  const hash = fixtureHash(fixture);
  const lines = countLines(fixture);
  console.log(`[cdp-trace] fixture lines=${lines} hash=${hash}`);

  // ---- 启动 + 注入 + 打开（复用场景共享助手，口径与 input.spec.ts 一致）----
  await bootWithFiles(page, [
    { path: PERF_DOC_PATH, content: fixture },
  ]);
  await openFileInTree(page, PERF_DOC_PATH, 120_000);
  await page.evaluate(waitRenderStable, { stableFrames: 10, maxFrames: 900 });
  await focusEditorEnd(page);

  // ---- 页面侧采集：带时间戳的 longtask 观察器 + 归因探针 ----
  await page.evaluate(installLongTaskRecorder);
  await page.evaluate(installPerfProbe);

  // ---- CDP：CPU Profiler（1ms 采样，#457 诊断口径）----
  const cdp = await startCdpCpuProfiler(page);
  const profileStart = await page.evaluate(() => performance.now());

  // ---- 单次 burst（与 input.spec.ts 同参数）----
  const burst = await page.evaluate(runInputBurst, {
    count: CHARS,
    text: "x",
  });

  // 尾巴：等最后一次发布 + 统计 settle 落进 profile（statsSettle 桶出现即止；
  // L 档发布前要序列化全文，固定等待不可靠，轮询到桶出现为止）
  const settleBuckets = await waitForProbeBuckets(page, ["statsSettle"], {
    timeoutMs: 6000,
  });
  const profileEnd = await page.evaluate(() => performance.now());
  const profile = await stopCdpCpuProfiler(cdp);
  const longTasks = await page.evaluate(readLongTaskRecorder);
  const settleEvents = await page.evaluate(readPerfProbeEvents);

  // 假阴性披露（诊断工具不做门禁，但数据必须可信）：输入未全部落地时报告仍产出，
  // 由 allApplied 字段标记，避免把「没输入」的 profile 当有效样本读。
  if (!burst.allApplied || burst.inserted < CHARS) {
    console.warn(
      `[cdp-trace] 警告：burst 未全部落地（allApplied=${burst.allApplied}, ` +
        `inserted=${burst.inserted}/${CHARS}），报告仅作定性参考`,
    );
  }

  // ---- 组装报告（纯逻辑，与单测同一调用链）并落盘 ----
  const report = buildCdpTraceReport({
    scenario: `input rich single burst (CDP CPU profile, ${LINES} lines)`,
    fixture: { lines, hash, chars: CHARS },
    samplingIntervalUs: DEFAULT_SAMPLING_INTERVAL_US,
    origin: { profileStart, profileEnd },
    burst: {
      t0: burst.t0,
      t1: burst.t1,
      inserted: burst.inserted,
      allApplied: burst.allApplied,
    },
    profile,
    longTasks,
    settleBuckets,
    settleEvents,
  });

  const outPath = resolve(OUT_PATH);
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, JSON.stringify(report, null, 2), "utf8");
  console.log(`[cdp-trace] wrote ${outPath}`);

  // 摘要：与 #457 诊断输出同口径，便于人工对账
  const top5 = [...report.longTasks]
    .sort((a, b) => b.duration - a.duration)
    .slice(0, 5)
    .map(
      (lt) =>
        `  start=${lt.startTime.toFixed(0)}ms dur=${lt.duration.toFixed(0)}ms ` +
        `top: ${lt.top.map((t) => `${t.category}=${t.ms.toFixed(1)}ms`).join(", ") || "(no samples)"}`,
    )
    .join("\n");
  console.log(
    `[cdp-trace] burst inserted=${burst.inserted} allApplied=${burst.allApplied} ` +
      `longTasks=${report.longTaskCount} maxLong=${report.longTaskMaxMs}ms\n` +
      top5,
  );
  // 真实断言：采集管线确实工作——profile 有采样 self-time、burst 窗口时间线已分桶。
  // （诊断工具不对性能数值设门禁，但「没采到东西」必须当场暴露。）
  expect(report.selfTimeByFunction.length).toBeGreaterThan(0);
  expect(report.timelineBuckets).toHaveLength(48);
});