// tab-switch 场景级披露（v2.3.4）与 fpsRecoveryMs 披露指标
//
// 口径变更（见 CONTRIBUTING「性能 Benchmark」与 report.mjs）：
// 1. tab-switch 主指标 switchMs（含 .p95）**恢复相对 FAIL 判定**（PR #471 review item 2）：
//    基线已按 chunk=250 水合口径重播种，参考值重新可比；超阈值即进复测候选并可 FAIL。
// 2. longTaskCount/longTaskMs 仍**场景级披露**：与 switchMs 帧率是同一现象的重复计量，
//    判定只添噪声不添信号；进基线记趋势、不参与判定。
// 3. fpsRecoveryMs 进基线记趋势、不参与判定，渲染在独立的「披露指标」表。
// 4. 披露是**场景级**的：同名标量在其他场景（如 input-source）照常判定。
//
// 用子进程真实调用 report.mjs（完整跑通 check → confirm → final 三阶段），
// 锁定披露行的 verdict / 文案 / 渲染位置；「披露不掩盖其他场景的 FAIL」由 input-source 对照用例锁定。

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { createPerfReportWorkspace, type PerfReportWorkspace } from "./perf-report-env";

const REPORT = "tests/perf/report.mjs";
const TAB_ID = "tab-switch-L-rich";
const INPUT_ID = "input-source-M-longtask";
const SUBPROCESS_TIMEOUT_MS = 30_000;

const FIXTURE = { version: 2, hash: "longtaskabs01", lines: 5000, source: "generated:rich" };

interface RunResult {
  status: number;
  stdout: string;
  stderr: string;
}

interface LatestJson {
  results: Array<{
    id: string;
    metrics: Array<{ metric: string; verdict: string; note?: string }>;
    disclosures?: Array<{ metric: string; base: number | null; cur: number; incomparable: string | null }>;
  }>;
}

const roots: string[] = [];
let perf: PerfReportWorkspace;

beforeEach(() => {
  perf = createPerfReportWorkspace("perf-tabswitch-disclose-");
  roots.push(perf.root);
});

afterEach(() => {
  perf.assertRepoBaselineUntouched();
});

afterAll(() => {
  for (const dir of roots) rmSync(dir, { recursive: true, force: true });
});

/** 手写基线：tab-switch 历史值（switchMs 185.4 / longTaskCount 1 / longTaskMs 83.33） */
function writeTabBaseline(): void {
  const dir = join(perf.baselineDir, "local", "quick", "headless", "r2");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, `${TAB_ID}.json`),
    JSON.stringify(
      {
        schemaVersion: 2,
        env: "local",
        profile: "quick",
        mode: "headless",
        rounds: 2,
        scenario: "tab-switch",
        tier: "L",
        kind: "rich",
        fixture: FIXTURE,
        metrics: {
          switchMs: {
            median: 185.4,
            p95: 272.7,
            max: 272.7,
            n: 6,
            history: [185.4],
            historyP95: [272.7],
          },
          longTaskCount: { median: 1, p95: null, max: null, n: null, scalar: true },
          longTaskMs: { median: 83.33, p95: null, max: null, n: null, scalar: true },
        },
        updatedAt: new Date().toISOString(),
      },
      null,
      2,
    ),
    "utf8",
  );
}

/** 手写基线：input-source 历史值（用于「披露不跨场景生效」对照） */
function writeInputBaseline(): void {
  const dir = join(perf.baselineDir, "local", "quick", "headless", "r2");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, `${INPUT_ID}.json`),
    JSON.stringify(
      {
        schemaVersion: 2,
        env: "local",
        profile: "quick",
        mode: "headless",
        rounds: 2,
        scenario: "input-source",
        tier: "M",
        kind: "rich",
        fixture: FIXTURE,
        metrics: {
          inputPaintMs: { median: 20, p95: 22, max: 22, n: 3 },
          longTaskCount: { median: 2, p95: null, max: null, n: null, scalar: true },
          longTaskMs: { median: 40, p95: null, max: null, n: null, scalar: true },
        },
        updatedAt: new Date().toISOString(),
      },
      null,
      2,
    ),
    "utf8",
  );
}

interface RawOptions {
  fpsRecoveryMs?: number;
  id?: string;
  /** 覆盖 tab-switch 的 switchMs 样本；缺省 [555, 560]（越界）。未越界用 [185, 190] 隔离主指标干扰。 */
  switchMsSamples?: number[];
}

function rawFor(opts: RawOptions = {}) {
  const id = opts.id ?? TAB_ID;
  if (id === INPUT_ID) {
    return {
      id,
      scenario: "input-source",
      tier: "M",
      kind: "rich",
      env: "local",
      profile: "quick",
      rounds: 2,
      warmups: 1,
      mode: "headless",
      absoluteEligible: false,
      fixture: FIXTURE,
      samples: { inputPaintMs: [20, 20, 20] },
      scalars: {
        ttiMs: 100,
        inputSyncMs: 1,
        inputPaintMs: 20,
        // 与 tab-switch 相同的越界值：在非 tab-switch 场景必须照常判定（不披露）
        longTaskCount: 18,
        longTaskMs: 1222,
        cls: 0,
        heapDeltaMB: 0,
      },
    };
  }
  return {
    id,
    scenario: "tab-switch",
    tier: "L",
    kind: "rich",
    env: "local",
    profile: "quick",
    rounds: 2,
    warmups: 1,
    mode: "headless",
    absoluteEligible: false,
    fixture: FIXTURE,
    samples: { switchMs: opts.switchMsSamples ?? [555, 560] },
    scalars: {
      probeMs: 45,
      // 相对基线全面越界：switchMs +200% / longTaskCount +1700% / longTaskMs +1365%
      longTaskCount: 18,
      longTaskMs: 1222,
      longTaskMaxMs: 152,
      cls: 0,
      heapDeltaMB: 0,
      fpsRecoveryMs: opts.fpsRecoveryMs ?? 2000,
    },
  };
}

function writeRaw(dir: "raw" | "raw-retest" | "raw-retest2", opts: RawOptions = {}): void {
  const target =
    dir === "raw" ? perf.rawDir : dir === "raw-retest" ? perf.retestDir : perf.retest2Dir;
  const id = opts.id ?? TAB_ID;
  writeFileSync(join(target, `${id}.json`), JSON.stringify(rawFor(opts), null, 2), "utf8");
}

function runReport(phase: "check" | "confirm" | "final"): RunResult {
  const res = spawnSync(process.execPath, [REPORT, `--phase=${phase}`], {
    env: perf.env(),
    encoding: "utf8",
  });
  return { status: res.status ?? -1, stdout: res.stdout ?? "", stderr: res.stderr ?? "" };
}

function readReportMd(): string {
  const file = join(perf.outDir, "report.md");
  return existsSync(file) ? readFileSync(file, "utf8") : "";
}

function readLatestJson(): LatestJson {
  return JSON.parse(readFileSync(join(perf.outDir, "latest.json"), "utf8")) as LatestJson;
}

function findTableRow(metric: string, id: string): string {
  return (
    readReportMd()
      .split("\n")
      .find((l) => l.startsWith(`| ${id} | ${metric} |`)) ?? ""
  );
}

describe("tab-switch 场景级披露", () => {
  it("tab-switch 主指标 switchMs 恢复相对判定：越界进复测并可 FAIL（longTask 仍场景级披露）", { timeout: SUBPROCESS_TIMEOUT_MS }, () => {
    writeTabBaseline();
    writeRaw("raw");
    const check = runReport("check");
    expect(check.status).toBe(0);
    // switchMs（主指标）恢复判定后越界 → 进复测候选（旧口径全披露时无候选）
    expect(JSON.parse(readFileSync(join(perf.outDir, "retest.json"), "utf8"))).toContain(TAB_ID);

    writeRaw("raw-retest");
    expect(runReport("confirm").status).toBe(0);
    writeRaw("raw-retest2");

    const final = runReport("final");
    // switchMs + .p95 三轮均越界 → 确认 FAIL → exit 1
    expect(final.status).toBe(1);
    const md = readReportMd();
    // switchMs 及其 .p95 恢复判定：不再是「披露」，且越界被确认为 FAIL
    const switchRow = findTableRow("switchMs", TAB_ID);
    const p95Row = findTableRow("switchMs.p95", TAB_ID);
    expect(switchRow).not.toContain("披露");
    expect(p95Row).not.toContain("披露");
    expect(switchRow).toContain("FAIL");
    // longTaskCount/longTaskMs 仍场景级披露（越界也只披露、不 FAIL）
    const countRow = findTableRow("longTaskCount", TAB_ID);
    const msRow = findTableRow("longTaskMs", TAB_ID);
    expect(countRow).toContain("| 披露（场景级披露：与 switchMs 帧率同一现象重复计量");
    expect(msRow).toContain("| 披露（场景级披露：与 switchMs 帧率同一现象重复计量");
    // 披露行仍展示基线与本次值（记趋势）：longTaskCount 1 → 18、longTaskMs 83.33 → 1222
    expect(countRow).toContain("| 1 | 18 |");
    expect(msRow).toContain("| 83.33 | 1222 |");
    // 报告头部显式披露口径，避免读者把「披露」误读成「判定通过」
    expect(md).toContain("披露指标（进基线记趋势、不参与判定）");
    expect(md).toContain("tab-switch 的 longTaskCount/longTaskMs");
  });

  it("披露是场景级的：同名标量在 input-source 照常判定（不产出「披露」行）", { timeout: SUBPROCESS_TIMEOUT_MS }, () => {
    writeInputBaseline();
    writeRaw("raw", { id: INPUT_ID });
    writeRaw("raw-retest", { id: INPUT_ID });
    writeRaw("raw-retest2", { id: INPUT_ID });
    runReport("final");
    // 派生指标无主指标佐证（inputPaintMs 与基线持平）→ WARN，而不是「披露」
    const countRow = findTableRow("longTaskCount", INPUT_ID);
    expect(countRow).toContain("| WARN");
    expect(countRow).not.toContain("披露");
    // 非 tab-switch 场景的披露清单为空：latest.json 里也不得有 disclosures 数据
    const latest = readLatestJson();
    const input = latest.results.find((r) => r.id === INPUT_ID);
    expect(input?.disclosures ?? []).toEqual([]);
  });
});

describe("fpsRecoveryMs 披露指标", () => {
  it("渲染在独立「披露指标」表：基线没有该指标时 base 显示 —，不参与判定", { timeout: SUBPROCESS_TIMEOUT_MS }, () => {
    writeTabBaseline();
    // switchMs 用未越界读数：隔离出 fpsRecoveryMs 的披露行为，避免主指标 FAIL 干扰退出码
    const keep = { fpsRecoveryMs: 2000, switchMsSamples: [185, 190] };
    writeRaw("raw", keep);
    expect(runReport("check").status).toBe(0);
    writeRaw("raw-retest", keep);
    expect(runReport("confirm").status).toBe(0);
    writeRaw("raw-retest2", keep);
    const final = runReport("final");

    const md = readReportMd();
    expect(md).toContain("### 披露指标（进基线记趋势，不参与判定）");
    expect(md).toContain(`| ${TAB_ID} | fpsRecoveryMs | — | 2000 | — |`);
    // latest.json 携带结构化披露数据；且 fpsRecoveryMs 绝不进主判定表（避免被读成 PASS/FAIL 行）
    const latest = readLatestJson();
    const tab = latest.results.find((r) => r.id === TAB_ID);
    expect(tab?.disclosures).toEqual([
      { metric: "fpsRecoveryMs", base: null, cur: 2000, incomparable: null },
    ]);
    expect(tab?.metrics.every((m) => m.metric !== "fpsRecoveryMs")).toBe(true);
    // switchMs 未越界 PASS、fpsRecoveryMs 只披露 → 无 FAIL，exit 0
    expect(final.status).toBe(0);
  });

  it("-1（上限内未恢复）渲染为「未恢复（超上限）」，不算百分比", { timeout: SUBPROCESS_TIMEOUT_MS }, () => {
    writeTabBaseline();
    writeRaw("raw", { fpsRecoveryMs: -1 });
    expect(runReport("check").status).toBe(0);
    writeRaw("raw-retest");
    expect(runReport("confirm").status).toBe(0);
    writeRaw("raw-retest2");
    runReport("final");
    const md = readReportMd();
    expect(md).toContain(`| ${TAB_ID} | fpsRecoveryMs | — | 未恢复（超上限） | — |`);
    expect(md).not.toContain(`| ${TAB_ID} | fpsRecoveryMs | — | -1 |`);
  });

  it("-2（采样超时未测到）渲染为「未测到（采样超时）」，与「未恢复」分列不混淆", { timeout: SUBPROCESS_TIMEOUT_MS }, () => {
    writeTabBaseline();
    // switchMs 用未越界读数：隔离出 fpsRecoveryMs=-2 的披露行为，不引入主指标 FAIL 噪声
    writeRaw("raw", { fpsRecoveryMs: -2, switchMsSamples: [185, 190] });
    expect(runReport("check").status).toBe(0);
    writeRaw("raw-retest", { fpsRecoveryMs: -2, switchMsSamples: [185, 190] });
    expect(runReport("confirm").status).toBe(0);
    writeRaw("raw-retest2", { fpsRecoveryMs: -2, switchMsSamples: [185, 190] });
    const final = runReport("final");
    const md = readReportMd();
    expect(md).toContain(`| ${TAB_ID} | fpsRecoveryMs | — | 未测到（采样超时） | — |`);
    expect(md).not.toContain(`| ${TAB_ID} | fpsRecoveryMs | — | -2 |`);
    // 两种负值语义必须分列：-2 不能被渲染成「未恢复」
    expect(md).not.toContain(`| ${TAB_ID} | fpsRecoveryMs | — | 未恢复（超上限） | — |`);
    expect(final.status).toBe(0);
  });

  it("基线已有 fpsRecoveryMs 时展示参考值与变化率（先披露也能看趋势）", { timeout: SUBPROCESS_TIMEOUT_MS }, () => {
    writeTabBaseline();
    // 手工给基线补一个 fpsRecoveryMs 参考值（模拟积累几轮后的播种结果）
    const file = join(perf.baselineDir, "local", "quick", "headless", "r2", `${TAB_ID}.json`);
    const baseline = JSON.parse(readFileSync(file, "utf8"));
    baseline.metrics.fpsRecoveryMs = { median: 2500, p95: null, max: null, n: null, scalar: true };
    writeFileSync(file, JSON.stringify(baseline, null, 2), "utf8");

    writeRaw("raw", { fpsRecoveryMs: 2000 });
    expect(runReport("check").status).toBe(0);
    writeRaw("raw-retest");
    expect(runReport("confirm").status).toBe(0);
    writeRaw("raw-retest2");
    runReport("final");
    const md = readReportMd();
    // 2000 vs 2500 → -20.0%
    expect(md).toContain(`| ${TAB_ID} | fpsRecoveryMs | 2500 | 2000 | -20.0% |`);
  });
});