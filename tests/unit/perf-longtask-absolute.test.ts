// 「单次长任务」绝对判定（按档位分层 + 一次性操作只披露）
//
// 口径重定义（见 CONTRIBUTING「性能 Benchmark」与 report.mjs 的 longTaskLimitFor）：
// - 增量场景（input / input-source / scroll）按档位分层：
//   S ≤ 50ms / M ≤ 100ms / L ≤ 1000ms。平推 50ms 等价于要求「零长任务」，
//   对 M/L 档的大文档结构性成本不可达（实测 #463/#456），故按档位放宽。
// - 一次性操作（open / save / search / tab-switch，Epic #387 口径、见 issue #470）的长任务是
//   结构性成本，只披露、不判定（verdict=披露，over 恒 false → 不进复测/确认轮、绝不 FAIL），
//   回归由相对基线兜底。
// - PERF_LONG_TASK_LIMIT_MS 保留为全局覆盖口：设置时优先于档位阈值；非法值回退按档位。
//
// 这里用子进程真实调用 report.mjs（完整跑通 check → confirm → final 三阶段），锁定：
// 1. 全场景（含 input-source）都会产出 `longTaskMaxMs(绝对)` 行，且判据是「每轮单次最长」而非均值；
// 2. 阈值按档位取值：同一数值在不同档位结论不同（80ms 在 M 档 PASS、在 S 档 FAIL）；
// 3. 三轮都超 → FAIL（按长任务文案分流）+ exit 1；R2 或 R3 回落 → WARN + exit 0；
// 4. 边界值（M 档 100ms）为 PASS，100.01ms 触发复测与三轮 FAIL；老 raw 缺该字段不产出该行；
// 5. open/save 披露行：超大长任务也只披露、绝不 FAIL、exit 0、不进复测；
// 6. `PERF_LONG_TASK_LIMIT_MS` 合法值全局覆盖档位阈值；空串/非法值安全回退按档位阈值；
// 7. `tests/perf/scenarios/*.spec.ts` 全集与 `profiles.json` 对账并采集 `longTaskMaxMs`，且锁定 `readObservers()`。
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { readObservers } from "../perf/metrics.js";
import { LONG_TASK_LIMIT_BY_TIER } from "../perf/judgment.js";
import { CUSTOM_TIER } from "../perf/runner";
import { createPerfReportWorkspace, type PerfReportWorkspace } from "./perf-report-env";

const REPORT = "tests/perf/report.mjs";
const ID = "input-source-M-longtask";
const SCROLL_ID = "scroll-M-rich";
/** 多子进程串行用例的局部超时，防止 Windows CI 并发下撞 5s 默认线（与 #411 一致，不改全局配置） */
const SUBPROCESS_TIMEOUT_MS = 30_000;

interface RunResult {
  status: number;
  stdout: string;
  stderr: string;
}

interface LatestJson {
  unconfirmed: string[];
  results: Array<{
    id: string;
    confirmExpected: boolean;
    confirmTrusted: boolean;
    confirmMissingReason: string | null;
    unconfirmed: boolean;
    metrics: Array<{
      metric: string;
      base: string | number;
      cur: number;
      retest?: number | null;
      retest2?: number | null;
      over: boolean;
      verdict: string;
      note?: string;
    }>;
  }>;
}

interface RawOptions {
  includeMax?: boolean;
  id?: string;
  scenario?: string;
  tier?: "S" | "M" | "L" | "XL" | "C";
  frameBudgetMs?: number;
  jankRatePct?: number;
  frameMs?: number[];
}

/** 一次性操作场景（与 report.mjs 的 ONE_SHOT_SCENARIOS 对齐；Epic #387、见 issue #470） */
const ONE_SHOT = new Set(["open", "save", "search", "tab-switch"]);

/** 场景 id：一次性操作用 `${scenario}-${tier}-disclose`，其余用 `${scenario}-${tier}-longtask` */
function idFor(scenario: string, opts: RawOptions): string {
  if (opts.id) return opts.id;
  if (scenario === "scroll") return SCROLL_ID;
  const tier = opts.tier ?? "M";
  if (ONE_SHOT.has(scenario)) return `${scenario}-${tier}-disclose`;
  return `${scenario}-${tier}-longtask`;
}

const roots: string[] = [];
let perf: PerfReportWorkspace;

beforeEach(() => {
  perf = createPerfReportWorkspace("perf-longtask-");
  roots.push(perf.root);
});

afterEach(() => {
  perf.assertRepoBaselineUntouched();
  delete (window as unknown as { __perf?: unknown }).__perf;
});

afterAll(() => {
  for (const dir of roots) rmSync(dir, { recursive: true, force: true });
});

/** 构造一轮采样：长任务最大值可控，均值固定（防止用均值蒙混过关） */
function rawFor(longTaskMaxMs: number, opts: RawOptions = {}) {
  const includeMax = opts.includeMax !== false;
  const scenario = opts.scenario ?? "input-source";
  const tier = opts.tier ?? "M";
  const id = idFor(scenario, opts);
  const scalars: Record<string, number | null> =
    scenario === "scroll"
      ? {
          frameBudgetMs: opts.frameBudgetMs ?? 16.7,
          jankFactor: 1.5,
          step: 240,
          jankCount: 2,
          jankRatePct: opts.jankRatePct ?? 2,
          longFrameCount: 0,
          longTaskCount: 2,
          longTaskMs: 40,
          cls: 0,
          heapDeltaMB: 0,
        }
      : {
          ttiMs: 100,
          inputSyncMs: 1,
          inputPaintMs: 20,
          longTaskCount: 2,
          // 均值恒为 20ms（总和 40 / 2 次），与 longTaskMaxMs 解耦
          longTaskMs: 40,
          cls: 0,
        };
  if (includeMax) scalars.longTaskMaxMs = longTaskMaxMs;
  const samples =
    scenario === "scroll"
      ? { frameMs: opts.frameMs ?? Array.from({ length: 120 }, () => 16.5) }
      : { inputPaintMs: [18, 20, 22] };

  return {
    id,
    scenario,
    tier,
    kind: "rich",
    env: "local",
    profile: "quick",
    rounds: 2,
    warmups: 1,
    mode: "uncapped",
    absoluteEligible: true,
    fixture: { version: 2, hash: "longtaskabs01", lines: 5000, source: "generated:rich" },
    samples,
    scalars,
  };
}

function writeRaw(
  dir: "raw" | "raw-retest" | "raw-retest2",
  max: number,
  opts: RawOptions = {},
): void {
  const target =
    dir === "raw" ? perf.rawDir : dir === "raw-retest" ? perf.retestDir : perf.retest2Dir;
  const id = idFor(opts.scenario ?? "input-source", opts);
  writeFileSync(join(target, `${id}.json`), JSON.stringify(rawFor(max, opts), null, 2), "utf8");
}

function writeScrollBaseline(): void {
  const dir = join(perf.baselineDir, "local", "quick", "uncapped", "r2");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, `${SCROLL_ID}.json`),
    JSON.stringify(
      {
        schemaVersion: 2,
        env: "local",
        profile: "quick",
        mode: "uncapped",
        rounds: 2,
        scenario: "scroll",
        tier: "M",
        kind: "rich",
        fixture: { version: 2, hash: "longtaskabs01", lines: 5000, source: "generated:rich" },
        metrics: {
          frameMs: {
            median: 16.5,
            p95: 16.5,
            max: 16.5,
            n: 120,
            history: [16.5, 16.5, 16.5],
            historyP95: [16.5, 16.5, 16.5],
          },
        },
        updatedAt: new Date().toISOString(),
      },
      null,
      2,
    ),
    "utf8",
  );
}

function runReport(
  phase: "check" | "confirm" | "final",
  opts: { extraEnv?: NodeJS.ProcessEnv; requireComparison?: boolean } = {},
): RunResult {
  const env = perf.env({
    ...(opts.requireComparison ? { PERF_REQUIRE_COMPARISON: "1" } : {}),
    ...opts.extraEnv,
  });
  const res = spawnSync(process.execPath, [REPORT, `--phase=${phase}`], {
    env,
    encoding: "utf8",
  });
  return {
    status: res.status ?? -1,
    stdout: res.stdout ?? "",
    stderr: res.stderr ?? "",
  };
}

function readReportMd(): string {
  const file = join(perf.outDir, "report.md");
  return existsSync(file) ? readFileSync(file, "utf8") : "";
}

function readLatestJson(): LatestJson {
  return JSON.parse(readFileSync(join(perf.outDir, "latest.json"), "utf8")) as LatestJson;
}

function readJsonList(name: "retest.json" | "retest2.json"): string[] {
  const file = join(perf.outDir, name);
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as string[]) : [];
}

function findTableRow(metric: string, id = ID): string {
  return (
    readReportMd()
      .split("\n")
      .find((l) => l.startsWith(`| ${id} | ${metric} |`)) ?? ""
  );
}

describe("longTaskMaxMs 绝对判定（按档位分层）", () => {
  it("输入类场景也产出绝对行，且判据是「单次最长」而非均值（完整三阶段流转）", { timeout: SUBPROCESS_TIMEOUT_MS }, () => {
    // M 档阈值 100ms：均值 20ms（40/2，不超）、单次最长 120ms（超）——只有取 max 才判得出来
    writeRaw("raw", 120);
    const check = runReport("check");
    expect(check.status).toBe(0);
    expect(check.stdout).toContain("疑似超阈值");
    expect(check.stdout).toContain(ID);
    expect(readJsonList("retest.json")).toEqual([ID]);

    writeRaw("raw-retest", 120);
    const confirm = runReport("confirm");
    expect(confirm.status).toBe(0);
    expect(readJsonList("retest2.json")).toEqual([ID]);

    writeRaw("raw-retest2", 120);
    const final = runReport("final");
    expect(final.status).toBe(1);
    const row = findTableRow("longTaskMaxMs(绝对)");
    expect(row).toBe(
      `| ${ID} | longTaskMaxMs(绝对) | ≤100 | 120 | 120 | 120 | — | — | FAIL（复测仍超单次长任务阈值 100ms + 末轮仍超） |`,
    );
    expect(readReportMd()).toContain("按档位 S ≤ 50ms / M ≤ 100ms / L ≤ 1000ms");
    expect(final.stderr).toContain("单次长任务超出档位阈值");
    expect(final.stderr).not.toContain("相对回归确认");
    expect(readLatestJson().unconfirmed).toEqual([]);
  });

  it("档位分层：同一 80ms 在 M 档 PASS（≤100ms）", { timeout: SUBPROCESS_TIMEOUT_MS }, () => {
    writeRaw("raw", 80);
    expect(runReport("check").status).toBe(0);
    expect(readJsonList("retest.json")).toEqual([]);
    const mFinal = runReport("final");
    expect(mFinal.status).toBe(0);
    expect(findTableRow("longTaskMaxMs(绝对)", ID)).toContain("| PASS |");
  });

  it("档位分层：同一 80ms 在 S 档 FAIL（≤50ms）——阈值随档位变化", { timeout: SUBPROCESS_TIMEOUT_MS }, () => {
    const sId = "input-source-S-longtask";
    writeRaw("raw", 80, { tier: "S", id: sId });
    const sCheck = runReport("check");
    expect(sCheck.status).toBe(0);
    expect(readJsonList("retest.json")).toEqual([sId]);
    writeRaw("raw-retest", 80, { tier: "S", id: sId });
    expect(runReport("confirm").status).toBe(0);
    writeRaw("raw-retest2", 80, { tier: "S", id: sId });
    const sFinal = runReport("final");
    expect(sFinal.status).toBe(1);
    expect(findTableRow("longTaskMaxMs(绝对)", sId)).toContain(
      "FAIL（复测仍超单次长任务阈值 50ms + 末轮仍超）",
    );
  });

  it("L 档阈值 1000ms：实测量级（859ms）PASS，1000.01ms 才 FAIL", { timeout: SUBPROCESS_TIMEOUT_MS }, () => {
    // L 档（≤1000ms）：859ms（input-L 实测最大量级，#463）达标
    writeRaw("raw", 859, { tier: "L", id: "input-L-longtask" });
    expect(runReport("check").status).toBe(0);
    expect(readJsonList("retest.json")).toEqual([]);
    const final = runReport("final");
    expect(final.status).toBe(0);
    expect(findTableRow("longTaskMaxMs(绝对)", "input-L-longtask")).toContain("| PASS |");
  });

  // —— PR #471 评审 item 1：XL / 自定义 C 档必须显式登记阈值，不得回退最严 S 档 50ms ——
  it("XL 档 859ms PASS：阈值 1000ms（旧实现漏登 XL → 回退 S 档 50ms 会误判 FAIL）", { timeout: SUBPROCESS_TIMEOUT_MS }, () => {
    // XL 档（5 万行，profiles.xl）：859ms（L 档实测最大量级）达标。
    // 859 ≤ 1000 → 不进复测；若回退 50ms 这里会是 [xlId]。
    const xlId = "input-XL-longtask";
    writeRaw("raw", 859, { tier: "XL", id: xlId });
    expect(runReport("check").status).toBe(0);
    expect(readJsonList("retest.json")).toEqual([]);
    const final = runReport("final");
    expect(final.status).toBe(0);
    const row = findTableRow("longTaskMaxMs(绝对)", xlId);
    expect(row).toContain("≤1000");
    expect(row).toContain("| PASS |");
  });

  it("XL 档 1001ms 越过 1000ms → 三轮 FAIL + exit 1（证明阈值确为 1000）", { timeout: SUBPROCESS_TIMEOUT_MS }, () => {
    const xlId = "input-XL-longtask";
    writeRaw("raw", 1001, { tier: "XL", id: xlId });
    expect(runReport("check").status).toBe(0);
    expect(readJsonList("retest.json")).toEqual([xlId]);
    writeRaw("raw-retest", 1001, { tier: "XL", id: xlId });
    expect(runReport("confirm").status).toBe(0);
    expect(readJsonList("retest2.json")).toEqual([xlId]);
    writeRaw("raw-retest2", 1001, { tier: "XL", id: xlId });
    const final = runReport("final");
    expect(final.status).toBe(1);
    const row = findTableRow("longTaskMaxMs(绝对)", xlId);
    expect(row).toContain("≤1000");
    expect(row).toContain("FAIL");
  });

  it("自定义 C 档 859ms PASS：阈值取 L/XL 量级 1000ms（不回退 S 档 50ms）", { timeout: SUBPROCESS_TIMEOUT_MS }, () => {
    // C 档是 runner.CUSTOM_TIER 的虚拟档位（PERF_DOC_FILE 整份文档一档），行数不定；
    // 默认取 L/XL 量级 1000ms，文档特别小/大时由 PERF_LONG_TASK_LIMIT_MS 覆盖。
    const cId = "input-C-longtask";
    writeRaw("raw", 859, { tier: "C", id: cId });
    expect(runReport("check").status).toBe(0);
    expect(readJsonList("retest.json")).toEqual([]);
    const final = runReport("final");
    expect(final.status).toBe(0);
    const row = findTableRow("longTaskMaxMs(绝对)", cId);
    expect(row).toContain("≤1000");
    expect(row).toContain("| PASS |");
  });

  it("自定义 C 档 1001ms 越过 1000ms → 进复测", { timeout: SUBPROCESS_TIMEOUT_MS }, () => {
    const cId = "input-C-longtask";
    writeRaw("raw", 1001, { tier: "C", id: cId });
    expect(runReport("check").status).toBe(0);
    expect(readJsonList("retest.json")).toEqual([cId]);
  });

  it("三轮都超 → 完整 check → confirm → final 判 FAIL + exit 1（锁定文案分流）", { timeout: SUBPROCESS_TIMEOUT_MS }, () => {
    writeRaw("raw", 120);
    const check = runReport("check");
    expect(check.status).toBe(0);
    expect(readJsonList("retest.json")).toEqual([ID]);

    writeRaw("raw-retest", 115);
    const confirm = runReport("confirm");
    expect(confirm.status).toBe(0);
    expect(readJsonList("retest2.json")).toEqual([ID]);

    writeRaw("raw-retest2", 130);
    const final = runReport("final");
    expect(final.status).toBe(1);
    const report = readReportMd();
    expect(report).toContain("按档位 S ≤ 50ms / M ≤ 100ms / L ≤ 1000ms");
    expect(findTableRow("longTaskMaxMs(绝对)")).toBe(
      `| ${ID} | longTaskMaxMs(绝对) | ≤100 | 120 | 115 | 130 | — | — | FAIL（复测仍超单次长任务阈值 100ms + 末轮仍超） |`,
    );
    expect(final.stderr).toContain("单次长任务超出档位阈值");
    expect(final.stderr).not.toContain("相对回归确认");
    expect(readLatestJson().unconfirmed).toEqual([]);
  });

  it("单轮超、复测回落 → 表格行落 WARN（复测回落（抖动）），不进确认轮，exit 0", { timeout: SUBPROCESS_TIMEOUT_MS }, () => {
    writeRaw("raw", 120);
    expect(runReport("check").status).toBe(0);
    expect(readJsonList("retest.json")).toEqual([ID]);

    writeRaw("raw-retest", 30);
    expect(runReport("confirm").status).toBe(0);
    expect(readJsonList("retest2.json")).toEqual([]);

    const final = runReport("final");
    expect(final.status).toBe(0);
    expect(final.stderr).not.toContain("绝对目标未达标");
    expect(readReportMd()).not.toContain("| FAIL");
    expect(findTableRow("longTaskMaxMs(绝对)")).toBe(
      `| ${ID} | longTaskMaxMs(绝对) | ≤100 | 120 | 30 | — | — | — | WARN（复测回落（抖动）） |`,
    );
    expect(readLatestJson().unconfirmed).toEqual([]);
  });

  it("R1∧R2 双超、确认轮（R3）回落 → 表格行落 WARN（末轮回落（抖动）），exit 0", { timeout: SUBPROCESS_TIMEOUT_MS }, () => {
    writeRaw("raw", 120);
    expect(runReport("check").status).toBe(0);
    expect(readJsonList("retest.json")).toEqual([ID]);

    writeRaw("raw-retest", 110);
    expect(runReport("confirm").status).toBe(0);
    expect(readJsonList("retest2.json")).toEqual([ID]);

    writeRaw("raw-retest2", 50);
    const final = runReport("final");
    expect(final.status).toBe(0);
    expect(final.stderr).not.toContain("绝对目标未达标");
    expect(readReportMd()).not.toContain("| FAIL");
    expect(findTableRow("longTaskMaxMs(绝对)")).toBe(
      `| ${ID} | longTaskMaxMs(绝对) | ≤100 | 120 | 110 | 50 | — | — | WARN（末轮回落（抖动）） |`,
    );
    expect(readLatestJson().unconfirmed).toEqual([]);
  });

  it("全部在阈值内（40 / 35 / 30）→ 表格行严格为 PASS 且无 WARN/FAIL", { timeout: SUBPROCESS_TIMEOUT_MS }, () => {
    writeRaw("raw", 40);
    expect(runReport("check").status).toBe(0);
    expect(readJsonList("retest.json")).toEqual([]);

    writeRaw("raw-retest", 35);
    writeRaw("raw-retest2", 30);
    const final = runReport("final");
    expect(final.status).toBe(0);
    expect(final.stderr).toBe("");
    const row = findTableRow("longTaskMaxMs(绝对)");
    expect(row).toBe(`| ${ID} | longTaskMaxMs(绝对) | ≤100 | 40 | — | — | — | — | PASS |`);
    expect(readReportMd()).not.toContain("| WARN");
    expect(readReportMd()).not.toContain("| FAIL");
  });

  it("0ms 零长任务是合法值 → 正常产出 PASS 行（不被真值判断吞掉）", { timeout: SUBPROCESS_TIMEOUT_MS }, () => {
    writeRaw("raw", 0);
    expect(runReport("check").status).toBe(0);
    expect(readJsonList("retest.json")).toEqual([]);

    const final = runReport("final");
    expect(final.status).toBe(0);
    expect(findTableRow("longTaskMaxMs(绝对)")).toBe(
      `| ${ID} | longTaskMaxMs(绝对) | ≤100 | 0 | — | — | — | — | PASS |`,
    );
    const latest = readLatestJson();
    expect(latest.results[0].metrics).toEqual([
      expect.objectContaining({
        metric: "longTaskMaxMs(绝对)",
        cur: 0,
        over: false,
        verdict: "PASS",
      }),
    ]);
  });

  it("阈值边界：M 档 100ms 精确达标 PASS（不进复测）", { timeout: SUBPROCESS_TIMEOUT_MS }, () => {
    writeRaw("raw", 100);
    expect(runReport("check").status).toBe(0);
    expect(readJsonList("retest.json")).toEqual([]);

    const final = runReport("final");
    expect(final.status).toBe(0);
    expect(findTableRow("longTaskMaxMs(绝对)")).toBe(
      `| ${ID} | longTaskMaxMs(绝对) | ≤100 | 100 | — | — | — | — | PASS |`,
    );
  });

  it("阈值边界：100.01ms 触发复测，三轮均超标判 FAIL + exit 1", { timeout: SUBPROCESS_TIMEOUT_MS }, () => {
    writeRaw("raw", 100.01);
    expect(runReport("check").status).toBe(0);
    expect(readJsonList("retest.json")).toEqual([ID]);

    writeRaw("raw-retest", 100.01);
    expect(runReport("confirm").status).toBe(0);
    expect(readJsonList("retest2.json")).toEqual([ID]);

    writeRaw("raw-retest2", 100.01);
    const final = runReport("final");
    expect(final.status).toBe(1);
    expect(findTableRow("longTaskMaxMs(绝对)")).toBe(
      `| ${ID} | longTaskMaxMs(绝对) | ≤100 | 100.01 | 100.01 | 100.01 | — | — | FAIL（复测仍超单次长任务阈值 100ms + 末轮仍超） |`,
    );
    expect(readLatestJson().unconfirmed).toEqual([]);
  });

  it("老 raw 没有 longTaskMaxMs：check 不进复测，且 final 的 report.md 与 latest.json 均不产出该行", { timeout: SUBPROCESS_TIMEOUT_MS }, () => {
    writeRaw("raw", 0, { includeMax: false });
    const check = runReport("check");
    expect(check.status).toBe(0);
    expect(readJsonList("retest.json")).toEqual([]);

    const final = runReport("final");
    expect(final.status).toBe(0);
    expect(readReportMd()).not.toContain("longTaskMaxMs(绝对)");
    const latest = readLatestJson();
    expect(latest.results[0].metrics.some((m) => m.metric === "longTaskMaxMs(绝对)")).toBe(false);
  });
});

describe("档位阈值来源对账（PR #471 评审 item 1 解除条件 c）", () => {
  it("profiles.json 的每个档位 + 自定义 C 档都能在 LONG_TASK_LIMIT_BY_TIER 命中（防漏档回退 S 档）", () => {
    const profiles = JSON.parse(readFileSync("tests/perf/profiles.json", "utf8")) as {
      tiers: Record<string, number>;
    };
    for (const tier of Object.keys(profiles.tiers)) {
      expect(
        LONG_TASK_LIMIT_BY_TIER[tier],
        `档位 ${tier}（profiles.json）未在 LONG_TASK_LIMIT_BY_TIER 登记，会回退最严 S 档 50ms`,
      ).toBeTypeOf("number");
    }
    // 自定义档 C（runner.CUSTOM_TIER，PERF_DOC_FILE 整份文档一档）不在 profiles.json，必须显式登记
    expect(
      LONG_TASK_LIMIT_BY_TIER[CUSTOM_TIER],
      `自定义档 ${CUSTOM_TIER} 未在 LONG_TASK_LIMIT_BY_TIER 登记`,
    ).toBeTypeOf("number");
    // 阈值随行数单调不减：XL（5 万行）不低于 L（2 万行）
    expect(LONG_TASK_LIMIT_BY_TIER.XL).toBeGreaterThanOrEqual(LONG_TASK_LIMIT_BY_TIER.L);
  });
});

describe("口径文案锁定（PR #471 评审 item 5：头部计数 / 阈值适用范围 / 披露 bullet）", () => {
  it("头部计数按实际行为分裂：一次性场景产出绝对行但不参与判定（产出 1 / 判定 0）", { timeout: SUBPROCESS_TIMEOUT_MS }, () => {
    writeRaw("raw", 5000, { scenario: "open", id: "open-M-disclose" });
    runReport("check");
    runReport("final");
    expect(readReportMd()).toContain("1 个场景产出绝对行，其中 0 个场景实际参与阈值判定");
  });

  it("头部计数按实际行为分裂：增量场景产出绝对行且参与判定（产出 1 / 判定 1）", { timeout: SUBPROCESS_TIMEOUT_MS }, () => {
    writeRaw("raw", 30); // ID = input-source-M-longtask（增量场景，M 档 30ms ≤ 100ms PASS）
    runReport("check");
    runReport("final");
    expect(readReportMd()).toContain("1 个场景产出绝对行，其中 1 个场景实际参与阈值判定");
  });

  it("longTaskLimitDescription() 非覆盖分支锁定全文：含 XL/C 档与增量场景适用范围", { timeout: SUBPROCESS_TIMEOUT_MS }, () => {
    writeRaw("raw", 30);
    runReport("check");
    runReport("final");
    expect(readReportMd()).toContain(
      "按档位 S ≤ 50ms / M ≤ 100ms / L ≤ 1000ms / XL ≤ 1000ms / C ≤ 1000ms；仅对增量场景 input/input-source/scroll 生效，一次性操作只披露",
    );
  });

  it("头部披露 bullet 锁定：fpsRecoveryMs 三值语义（-2 = 采样超时未测到）+ switchMs 已恢复相对判定", { timeout: SUBPROCESS_TIMEOUT_MS }, () => {
    writeRaw("raw", 30);
    runReport("check");
    runReport("final");
    const md = readReportMd();
    expect(md).toContain("-2 = 采样超时未测到");
    expect(md).toContain("switchMs（含 .p95）本身已恢复相对判定");
  });
});

describe("一次性操作（open / save / search / tab-switch）长任务只披露、不判定", () => {
  it("open 场景超大长任务（5000ms）→ 披露行、绝不 FAIL、不进复测、exit 0", { timeout: SUBPROCESS_TIMEOUT_MS }, () => {
    const openId = "open-M-disclose";
    writeRaw("raw", 5000, { scenario: "open", id: openId });
    const check = runReport("check");
    expect(check.status).toBe(0);
    // over 恒 false → 不进复测候选
    expect(readJsonList("retest.json")).toEqual([]);

    const final = runReport("final");
    expect(final.status).toBe(0);
    expect(final.stderr).not.toContain("绝对目标未达标");
    expect(final.stderr).not.toContain("相对回归确认");
    expect(readReportMd()).not.toContain("| FAIL");
    // 披露行：base 为「披露」、verdict 为「披露」
    const row = findTableRow("longTaskMaxMs(绝对)", openId);
    expect(row).toContain("| 披露 |");
    expect(row).toContain("| 5000 |");
    const latest = readLatestJson();
    expect(latest.results[0].metrics).toEqual([
      expect.objectContaining({
        metric: "longTaskMaxMs(绝对)",
        base: "披露",
        cur: 5000,
        over: false,
        verdict: "披露",
      }),
    ]);
    expect(latest.unconfirmed).toEqual([]);
  });

  it("save 场景超大长任务（3000ms）→ 同样只披露、exit 0", { timeout: SUBPROCESS_TIMEOUT_MS }, () => {
    const saveId = "save-M-disclose";
    writeRaw("raw", 3000, { scenario: "save", id: saveId });
    expect(runReport("check").status).toBe(0);
    expect(readJsonList("retest.json")).toEqual([]);

    const final = runReport("final");
    expect(final.status).toBe(0);
    expect(findTableRow("longTaskMaxMs(绝对)", saveId)).toContain("| 披露 |");
    expect(readLatestJson().results[0].metrics[0]).toMatchObject({
      base: "披露",
      over: false,
      verdict: "披露",
    });
  });

  it("search 场景超大长任务 → 只披露、不判定（Epic #387 一次性操作，issue #470）", { timeout: SUBPROCESS_TIMEOUT_MS }, () => {
    const searchId = "search-M-disclose";
    writeRaw("raw", 4000, { scenario: "search", id: searchId });
    expect(runReport("check").status).toBe(0);
    expect(readJsonList("retest.json")).toEqual([]);

    const final = runReport("final");
    expect(final.status).toBe(0);
    expect(final.stderr).not.toContain("绝对目标未达标");
    expect(findTableRow("longTaskMaxMs(绝对)", searchId)).toContain("| 披露 |");
    expect(readLatestJson().results[0].metrics[0]).toMatchObject({
      base: "披露",
      over: false,
      verdict: "披露",
    });
  });

  it("tab-switch 场景超大长任务（L 档 1500ms > 旧硬目标 1000ms）→ 新口径只披露、绝不 FAIL", { timeout: SUBPROCESS_TIMEOUT_MS }, () => {
    const tabId = "tab-switch-L-disclose";
    writeRaw("raw", 1500, { scenario: "tab-switch", tier: "L", id: tabId });
    expect(runReport("check").status).toBe(0);
    // over 恒 false → 不进复测候选（旧口径下 1500ms > L 档 1000ms 会进复测乃至 FAIL）
    expect(readJsonList("retest.json")).toEqual([]);

    const final = runReport("final");
    expect(final.status).toBe(0);
    expect(final.stderr).not.toContain("绝对目标未达标");
    expect(findTableRow("longTaskMaxMs(绝对)", tabId)).toContain("| 披露 |");
    expect(readLatestJson().results[0].metrics[0]).toMatchObject({
      base: "披露",
      over: false,
      verdict: "披露",
    });
  });

  it("open 场景小长任务（在增量阈值内）也走披露行（一次性操作不判定，与增量场景区分）", { timeout: SUBPROCESS_TIMEOUT_MS }, () => {
    const openId = "open-M-disclose";
    writeRaw("raw", 30, { scenario: "open", id: openId });
    expect(runReport("check").status).toBe(0);
    expect(readJsonList("retest.json")).toEqual([]);

    const final = runReport("final");
    expect(final.status).toBe(0);
    // 即便是小值，open 场景也是披露行（而非 PASS），保持口径一致
    const row = findTableRow("longTaskMaxMs(绝对)", openId);
    expect(row).toContain("| 披露 |");
    expect(row).not.toContain("| PASS |");
  });
});

describe("PERF_LONG_TASK_LIMIT_MS 全局覆盖（#424 评审）", () => {
  it("合法覆盖值（60ms）优先于 M 档默认 100ms：80ms 超标 FAIL + exit 1", { timeout: SUBPROCESS_TIMEOUT_MS }, () => {
    // 无覆盖时 80ms 在 M 档（≤100）本应 PASS；覆盖为 60 后超标 → 证明覆盖优先于档位
    writeRaw("raw", 80);
    expect(runReport("check", { extraEnv: { PERF_LONG_TASK_LIMIT_MS: "60" } }).status).toBe(0);
    expect(readJsonList("retest.json")).toEqual([ID]);
    writeRaw("raw-retest", 80);
    expect(runReport("confirm", { extraEnv: { PERF_LONG_TASK_LIMIT_MS: "60" } }).status).toBe(0);
    expect(readJsonList("retest2.json")).toEqual([ID]);
    writeRaw("raw-retest2", 80);
    const failFinal = runReport("final", { extraEnv: { PERF_LONG_TASK_LIMIT_MS: "60" } });
    expect(failFinal.status).toBe(1);
    expect(findTableRow("longTaskMaxMs(绝对)")).toBe(
      `| ${ID} | longTaskMaxMs(绝对) | ≤60 | 80 | 80 | 80 | — | — | FAIL（复测仍超单次长任务阈值 60ms + 末轮仍超） |`,
    );
    expect(readReportMd()).toContain("≤ 60ms（PERF_LONG_TASK_LIMIT_MS 全局覆盖，仅对增量场景");
    expect(failFinal.stderr).toContain("单次长任务超出档位阈值");
  });

  it("合法覆盖值（120ms）放宽：100ms 达标 PASS（M 档默认也会 PASS，覆盖不产生误判）", { timeout: SUBPROCESS_TIMEOUT_MS }, () => {
    writeRaw("raw", 100);
    expect(runReport("check", { extraEnv: { PERF_LONG_TASK_LIMIT_MS: "120" } }).status).toBe(0);
    expect(readJsonList("retest.json")).toEqual([]);

    const passFinal = runReport("final", { extraEnv: { PERF_LONG_TASK_LIMIT_MS: "120" } });
    expect(passFinal.status).toBe(0);
    expect(passFinal.stderr).toBe("");
    expect(readReportMd()).toContain("≤ 120ms（PERF_LONG_TASK_LIMIT_MS 全局覆盖，仅对增量场景");
    expect(findTableRow("longTaskMaxMs(绝对)")).toBe(
      `| ${ID} | longTaskMaxMs(绝对) | ≤120 | 100 | — | — | — | — | PASS |`,
    );
  });

  it("覆盖口径下一次性操作仍只披露（覆盖只改增量阈值，不改一次性操作的披露口径）", { timeout: SUBPROCESS_TIMEOUT_MS }, () => {
    const openId = "open-M-disclose";
    writeRaw("raw", 5000, { scenario: "open", id: openId });
    expect(runReport("check", { extraEnv: { PERF_LONG_TASK_LIMIT_MS: "60" } }).status).toBe(0);
    expect(readJsonList("retest.json")).toEqual([]);

    const final = runReport("final", { extraEnv: { PERF_LONG_TASK_LIMIT_MS: "60" } });
    expect(final.status).toBe(0);
    expect(findTableRow("longTaskMaxMs(绝对)", openId)).toContain("| 披露 |");
  });

  for (const [label, empty] of [
    ["空串", ""],
    ["空白", "   "],
  ] as const) {
    it(`${label}（${JSON.stringify(empty)}）视为未设置，回退按档位阈值（M 档 100ms，10ms 样本 PASS）`, { timeout: SUBPROCESS_TIMEOUT_MS }, () => {
      writeRaw("raw", 10);
      const check = runReport("check", { extraEnv: { PERF_LONG_TASK_LIMIT_MS: empty } });
      expect(check.status).toBe(0);
      expect(readJsonList("retest.json")).toEqual([]);

      const final = runReport("final", { extraEnv: { PERF_LONG_TASK_LIMIT_MS: empty } });
      expect(final.status).toBe(0);
      expect(final.stderr).toBe("");
      expect(readReportMd()).toContain("按档位 S ≤ 50ms / M ≤ 100ms / L ≤ 1000ms");
      expect(readReportMd()).not.toContain("≤0");
      expect(findTableRow("longTaskMaxMs(绝对)")).toBe(
        `| ${ID} | longTaskMaxMs(绝对) | ≤100 | 10 | — | — | — | — | PASS |`,
      );
    });
  }

  for (const invalid of ["50ms", "-1", "0", "Infinity"] as const) {
    it(`非法值 ${JSON.stringify(invalid)} 回退按档位阈值并告警，绝不静默产出 ≤NaN / ≤-1 / ≤0`, { timeout: SUBPROCESS_TIMEOUT_MS }, () => {
      // 非法值回退 M 档 100ms：80ms 达标 PASS（旧口径回退 50ms 会 FAIL，这里锁定新行为）
      writeRaw("raw", 80);
      const check = runReport("check", { extraEnv: { PERF_LONG_TASK_LIMIT_MS: invalid } });
      expect(check.status).toBe(0);
      expect(check.stderr).toContain("忽略非法的 PERF_LONG_TASK_LIMIT_MS");
      expect(readJsonList("retest.json")).toEqual([]);

      const final = runReport("final", { extraEnv: { PERF_LONG_TASK_LIMIT_MS: invalid } });
      expect(final.status).toBe(0);
      const report = readReportMd();
      expect(report).toContain("按档位 S ≤ 50ms / M ≤ 100ms / L ≤ 1000ms");
      expect(report).not.toContain("≤NaN");
      expect(report).not.toContain("≤-1");
      expect(report).not.toContain("≤0");
      expect(findTableRow("longTaskMaxMs(绝对)")).toBe(
        `| ${ID} | longTaskMaxMs(绝对) | ≤100 | 80 | — | — | — | — | PASS |`,
      );
    });
  }

  it("非法值回退后，超档位阈值（120ms > M 档 100ms）仍正常触发三轮 FAIL", { timeout: SUBPROCESS_TIMEOUT_MS }, () => {
    writeRaw("raw", 120);
    writeRaw("raw-retest", 120);
    writeRaw("raw-retest2", 120);
    expect(runReport("check", { extraEnv: { PERF_LONG_TASK_LIMIT_MS: "-1" } }).status).toBe(0);
    expect(readJsonList("retest.json")).toEqual([ID]);
    expect(runReport("confirm", { extraEnv: { PERF_LONG_TASK_LIMIT_MS: "-1" } }).status).toBe(0);
    expect(readJsonList("retest2.json")).toEqual([ID]);

    const final = runReport("final", { extraEnv: { PERF_LONG_TASK_LIMIT_MS: "-1" } });
    expect(final.status).toBe(1);
    expect(final.stderr).toContain("忽略非法的 PERF_LONG_TASK_LIMIT_MS");
    expect(findTableRow("longTaskMaxMs(绝对)")).toBe(
      `| ${ID} | longTaskMaxMs(绝对) | ≤100 | 120 | 120 | 120 | — | — | FAIL（复测仍超单次长任务阈值 100ms + 末轮仍超） |`,
    );
  });
});

describe("R2 / R3 存在其他指标行但缺少 longTaskMaxMs 时的降级判定（#424 评审）", () => {
  it("R2 存在其他指标行但缺 longTaskMaxMs → 不抛 TypeError，落 WARN（复测缺该指标）", { timeout: SUBPROCESS_TIMEOUT_MS }, () => {
    writeRaw("raw", 120, { scenario: "scroll" });
    expect(runReport("check").status).toBe(0);
    expect(readJsonList("retest.json")).toEqual([SCROLL_ID]);

    // R2 有 frameMs / jankRatePct（PASS），但缺少 longTaskMaxMs
    writeRaw("raw-retest", 0, { scenario: "scroll", includeMax: false });
    expect(runReport("confirm").status).toBe(0);
    expect(readJsonList("retest2.json")).toEqual([]);

    const final = runReport("final");
    expect(final.status).toBe(0);
    expect(final.stderr).not.toContain("TypeError");
    expect(findTableRow("longTaskMaxMs(绝对)", SCROLL_ID)).toBe(
      `| ${SCROLL_ID} | longTaskMaxMs(绝对) | ≤100 | 120 | — | — | — | — | WARN（复测缺该指标） |`,
    );
    // item 3：local + uncapped = 真机渲染 → 帧预算参与判定（不再无条件披露）；16.5 ≤ 33.4 → PASS
    expect(findTableRow("frameMs.p95(绝对)", SCROLL_ID)).not.toContain("披露");
    expect(findTableRow("frameMs.p95(绝对)", SCROLL_ID)).toContain("PASS");
    expect(readLatestJson().unconfirmed).toEqual([]);
  });

  it("R1∧R2 超 M 档 100ms、R3 存在其他指标行但缺 longTaskMaxMs → 落 WARN（未确认：确认轮缺该指标）+ UNCONFIRMED，tag 模式 exit 2", { timeout: SUBPROCESS_TIMEOUT_MS }, () => {
    writeScrollBaseline();
    writeRaw("raw", 120, { scenario: "scroll" });
    expect(runReport("check").status).toBe(0);
    expect(readJsonList("retest.json")).toEqual([SCROLL_ID]);

    writeRaw("raw-retest", 110, { scenario: "scroll" });
    expect(runReport("confirm").status).toBe(0);
    expect(readJsonList("retest2.json")).toEqual([SCROLL_ID]);

    // R3 含 frameMs / jankRatePct（rows3.length > 0），但缺少 longTaskMaxMs
    writeRaw("raw-retest2", 0, { scenario: "scroll", includeMax: false });

    const finalPr = runReport("final");
    expect(finalPr.status).toBe(0);
    expect(finalPr.stderr).not.toContain("TypeError");
    expect(findTableRow("longTaskMaxMs(绝对)", SCROLL_ID)).toBe(
      `| ${SCROLL_ID} | longTaskMaxMs(绝对) | ≤100 | 120 | 110 | — | — | — | WARN（未确认：确认轮缺该指标） |`,
    );
    // item 3：local + uncapped = 真机渲染 → 帧预算参与判定（不再无条件披露）；16.5 ≤ 33.4 → PASS
    expect(findTableRow("frameMs.p95(绝对)", SCROLL_ID)).not.toContain("披露");
    expect(findTableRow("frameMs.p95(绝对)", SCROLL_ID)).toContain("PASS");
    const report = readReportMd();
    expect(report).not.toContain("| FAIL");
    expect(report).not.toContain("无 UNCONFIRMED");
    expect(report).toContain(`确认轮未给出可信结论：1/1 个候选场景（${SCROLL_ID}:确认轮缺该指标）`);
    expect(report).toContain(`未确认：1 个场景（${SCROLL_ID}）`);

    const latest = readLatestJson();
    expect(latest.unconfirmed).toEqual([SCROLL_ID]);
    expect(latest.results[0]).toMatchObject({
      id: SCROLL_ID,
      confirmExpected: true,
      confirmTrusted: false,
      confirmMissingReason: "确认轮缺该指标",
      unconfirmed: true,
    });

    // tag 模式（PERF_REQUIRE_COMPARISON=1）：已匹配基线（覆盖 1/1），必须由 UNCONFIRMED 触发 exit 2
    const finalTag = runReport("final", { requireComparison: true });
    expect(finalTag.status).toBe(2);
    expect(finalTag.stderr).toContain(`有 1 个场景未确认：${SCROLL_ID}`);
  });
});

function collectAstNodes<T extends ts.Node>(root: ts.Node, predicate: (node: ts.Node) => node is T): T[] {
  const out: T[] = [];
  const visit = (node: ts.Node): void => {
    if (predicate(node)) out.push(node);
    ts.forEachChild(node, visit);
  };
  visit(root);
  return out;
}

describe("场景采集器与 readObservers() 单元测试（#424 评审）", () => {
  it("tests/perf/scenarios/*.spec.ts 全集与 profiles.json 对账，且每个场景均通过真实 AST 采集 longTaskMaxMs", () => {
    const profiles = JSON.parse(readFileSync("tests/perf/profiles.json", "utf8")) as {
      scenarios: string[];
    };
    const dir = "tests/perf/scenarios";
    const files = readdirSync(dir)
      .filter((f) => f.endsWith(".spec.ts"))
      .sort();
    const specNames = files.map((f) => f.replace(/\.spec\.ts$/, "")).sort();
    expect(specNames).toEqual([...profiles.scenarios].sort());
    expect(files.length).toBeGreaterThanOrEqual(7);

    for (const f of files) {
      const filePath = join(dir, f);
      const src = readFileSync(filePath, "utf8");
      const sf = ts.createSourceFile(filePath, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);

      const calls = collectAstNodes(sf, ts.isCallExpression);
      const readObserverCalls = calls.filter(
        (c) => c.expression.getText(sf) === "page.evaluate" && c.arguments[0]?.getText(sf) === "readObservers",
      );
      expect(readObserverCalls.length, `${f} 缺少真实的 page.evaluate(readObservers) 调用`).toBeGreaterThanOrEqual(1);

      const pushCalls = calls.filter((c) => c.expression.getText(sf) === "longTaskMax.push");
      expect(pushCalls.length, `${f} 缺少 longTaskMax.push(...) 调用`).toBeGreaterThanOrEqual(1);

      const formulaCalls = calls.filter(
        (c) => c.expression.getText(sf) === "page.evaluate" && c.arguments[0]?.getText(sf) === "waitFormulaSettled",
      );
      if (f === "open.spec.ts" || formulaCalls.length > 0) {
        // open 场景在 TTI 之后等待 waitFormulaSettled，必须在 waitFormulaSettled 之后再读一次 readObservers 并取前后最大值
        expect(formulaCalls.length, `${f} 缺少 waitFormulaSettled 调用`).toBeGreaterThanOrEqual(1);
        const formulaEnd = formulaCalls[0].getEnd();
        const varDecls = collectAstNodes(sf, ts.isVariableDeclaration);
        const postFormulaDecl = varDecls.find(
          (v) =>
            v.getStart(sf) > formulaEnd &&
            v.initializer !== undefined &&
            collectAstNodes(v.initializer, ts.isCallExpression).some(
              (c) => c.expression.getText(sf) === "page.evaluate" && c.arguments[0]?.getText(sf) === "readObservers",
            ),
        );
        expect(postFormulaDecl, `${f} 必须在 waitFormulaSettled 之后读取 readObservers`).toBeDefined();
        const postVarName = postFormulaDecl!.name.getText(sf);

        const maxPush = pushCalls.some((p) => {
          const arg = p.arguments[0];
          if (!arg || !ts.isCallExpression(arg) || arg.expression.getText(sf) !== "Math.max") return false;
          const argTexts = new Set(arg.arguments.map((a) => a.getText(sf)));
          return argTexts.has("observers.longTaskMaxMs") && argTexts.has(`${postVarName}.longTaskMaxMs`);
        });
        expect(
          maxPush,
          `${f} 必须用 Math.max(observers.longTaskMaxMs, ${postVarName}.longTaskMaxMs) 纳入公式尾部渲染长任务`,
        ).toBe(true);
      } else {
        const directPush = pushCalls.some((p) => p.arguments[0]?.getText(sf) === "observers.longTaskMaxMs");
        expect(directPush, `${f} 缺少 longTaskMax.push(observers.longTaskMaxMs)`).toBe(true);
      }

      const writeRawCalls = calls.filter((c) => c.expression.getText(sf) === "writeRawFile");
      expect(writeRawCalls.length, `${f} 缺少 writeRawFile 调用`).toBe(1);
      const rawArg = writeRawCalls[0].arguments[0];
      expect(rawArg && ts.isObjectLiteralExpression(rawArg), `${f} writeRawFile 参数须为对象字面量`).toBe(true);
      const scalarsProp = (rawArg as ts.ObjectLiteralExpression).properties.find(
        (p): p is ts.PropertyAssignment =>
          ts.isPropertyAssignment(p) &&
          (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) &&
          p.name.text === "scalars",
      );
      expect(
        scalarsProp && ts.isObjectLiteralExpression(scalarsProp.initializer),
        `${f} writeRawFile 缺少 scalars 对象`,
      ).toBe(true);
      const longTaskMaxProp = (scalarsProp!.initializer as ts.ObjectLiteralExpression).properties.find(
        (p): p is ts.PropertyAssignment =>
          ts.isPropertyAssignment(p) &&
          (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) &&
          p.name.text === "longTaskMaxMs",
      );
      expect(
        longTaskMaxProp?.initializer.getText(sf),
        `${f} scalars.longTaskMaxMs 必须由 maxOf(longTaskMax) 聚合`,
      ).toBe("maxOf(longTaskMax)");

      const maxOfDecl = collectAstNodes(sf, ts.isFunctionDeclaration).find(
        (fn) => fn.name?.getText(sf) === "maxOf",
      );
      expect(maxOfDecl, `${f} 缺少 maxOf 函数声明`).toBeDefined();
      const hasGt = collectAstNodes(maxOfDecl!, ts.isBinaryExpression).some(
        (b) => b.operatorToken.kind === ts.SyntaxKind.GreaterThanToken,
      );
      expect(hasGt, `${f} 的 maxOf 未使用 > 比较取最大值`).toBe(true);
    }
  });

  it("readObservers()：多条长任务取最大值并保留 2 位小数；空数组与未安装观察器返回 0", () => {
    // 1. 未安装观察器（window.__perf === undefined）
    delete (window as unknown as { __perf?: unknown }).__perf;
    expect(readObservers()).toMatchObject({
      longTaskCount: 0,
      longTaskMs: 0,
      longTaskMaxMs: 0,
      cls: 0,
      heapStartMB: null,
    });

    // 2. 已安装但空数组
    const w = window as unknown as {
      __perf?: { longTasks: number[]; cls: number; heapStartMB: number | null };
    };
    w.__perf = { longTasks: [], cls: 0, heapStartMB: null };
    expect(readObservers()).toMatchObject({
      longTaskCount: 0,
      longTaskMs: 0,
      longTaskMaxMs: 0,
      cls: 0,
    });

    // 3. 多条长任务：取最大值而非均值，且四舍五入保留 2 位小数
    w.__perf = { longTasks: [12.344, 80.566, 25.1], cls: 0.01234, heapStartMB: 10 };
    expect(readObservers()).toMatchObject({
      longTaskCount: 3,
      longTaskMs: 118.01,
      longTaskMaxMs: 80.57,
      cls: 0.0123,
      heapStartMB: 10,
    });

    // 4. 边界值精确保留
    w.__perf = { longTasks: [50], cls: 0, heapStartMB: null };
    expect(readObservers()).toMatchObject({
      longTaskCount: 1,
      longTaskMs: 50,
      longTaskMaxMs: 50,
    });
  });
});