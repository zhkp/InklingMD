// 绝对判定的失败路径端到端测试（P1 回归锁）
//
// 背景：绝对判定的指标名是 `longTaskMaxMs(绝对)` 这种带后缀的形式，
// 不命中 PRIMARY_METRICS，因此会被"派生指标需主指标佐证"规则要求佐证。
// 一旦 check 阶段把它滤出复测清单，final 阶段就拿不到 raw2 → 落成 WARN「未复测」→ exit 0，
// 「绝对目标未达标（非回归）」这段分支永远不可达。
//
// 口径（PR #471 评审 item 3 后）：`frameMs.p95(绝对)` / `jankRatePct(绝对)` 按环境门控——
// CI（ci-* / prod-ci-*）或无真实渲染（headless）时只披露（无 GPU 属环境能力，非代码质量
// 目标）；真机 local + headed/uncapped 仍按阈值判定（帧间隔 p95 ≤ 2×帧预算、掉帧率 ≤ 10%）。
// 因此本文件的失败路径有两条：增量场景的 `longTaskMaxMs(绝对)`（按档位）与真机定向下的帧预算。
//
// 之前没暴露的原因：人工构造验证时直接摆好了 raw-retest 文件，绕过了 check→复测这一环。
// 所以这里用子进程真实调用 report.mjs 跑完整三阶段（check / confirm / final，#294 起），
// 断言"check 阶段必须列出该场景"。

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { createPerfReportWorkspace, type PerfReportWorkspace } from "./perf-report-env";

const REPORT = "tests/perf/report.mjs";
const ID = "scroll-E-absolute";
const BUDGET_MS = 16.7;

interface RunResult {
  status: number;
  stdout: string;
  stderr: string;
}

const roots: string[] = [];
let perf: PerfReportWorkspace;

beforeEach(() => {
  // 五个目录全隔离（含 BASELINE 与 RETEST2，#294）——隔离标准见 perf-report-env.ts
  perf = createPerfReportWorkspace("perf-abs-");
  roots.push(perf.root);
});

afterEach(() => {
  // 隔离是否完整：真实 .perf-baseline 必须一字未动（漏重定向哪个目录都会在这里炸）
  perf.assertRepoBaselineUntouched();
});

afterAll(() => {
  for (const dir of roots) rmSync(dir, { recursive: true, force: true });
});

/** 构造一份 scroll 采样：longTaskMaxMs 超 S 档阈值（≤50ms）触发绝对 FAIL 路径 */
function rawFor(longTaskMaxMs: number, absoluteEligible: boolean): Record<string, unknown> {
  const frameMs = Array.from({ length: 120 }, (_, i) => 16 + (i % 3) * 0.5);
  return {
    id: ID,
    scenario: "scroll",
    tier: "S",
    kind: "rich",
    env: "local",
    profile: "quick",
    rounds: 2,
    warmups: 1,
    mode: "headless",
    absoluteEligible,
    fixture: { version: 2, hash: "absfailpath01", lines: 1000, source: "generated:rich" },
    samples: { frameMs },
    scalars: {
      frameBudgetMs: BUDGET_MS,
      jankFactor: 1.5,
      step: 240,
      jankCount: 0,
      jankRatePct: 0,
      longFrameCount: 0,
      longTaskCount: 0,
      longTaskMs: 0,
      longTaskMaxMs,
      cls: 0,
      heapDeltaMB: 0,
    },
  };
}

function writeRaw(
  dir: "raw" | "raw-retest" | "raw-retest2",
  jankRatePct: number,
  eligible = true,
): void {
  const target =
    dir === "raw" ? perf.rawDir : dir === "raw-retest" ? perf.retestDir : perf.retest2Dir;
  writeFileSync(join(target, `${ID}.json`), JSON.stringify(rawFor(jankRatePct, eligible), null, 2), "utf8");
}

/** 构造帧预算绝对行 raw：可指定 env / mode 与是否超限（PR #471 评审 item 3 环境门控对照） */
function rawForFrameBudget(
  env: string,
  mode: "headless" | "headed" | "uncapped",
  over: boolean,
): Record<string, unknown> {
  // 超限时：帧间隔 p95 = 50ms > 2×16.7 = 33.4ms、掉帧率 50% > 10%；
  // longTaskMaxMs 保持 0（S 档 ≤50ms PASS），让帧预算成为唯一的 FAIL / 披露差异来源。
  const frameMs = Array.from({ length: 120 }, () => (over ? 50 : 16.5));
  return {
    id: ID,
    scenario: "scroll",
    tier: "S",
    kind: "rich",
    env,
    profile: "quick",
    rounds: 2,
    warmups: 1,
    mode,
    absoluteEligible: true,
    fixture: { version: 2, hash: "absfailpath01", lines: 1000, source: "generated:rich" },
    samples: { frameMs },
    scalars: {
      frameBudgetMs: BUDGET_MS,
      jankFactor: 1.5,
      step: 240,
      jankCount: over ? 60 : 0,
      jankRatePct: over ? 50 : 0,
      longFrameCount: 0,
      longTaskCount: 0,
      longTaskMs: 0,
      longTaskMaxMs: 0,
      cls: 0,
      heapDeltaMB: 0,
    },
  };
}

/** 写入任意 raw 对象（复用 writeRaw 的目录解析） */
function writeRawObj(
  dir: "raw" | "raw-retest" | "raw-retest2",
  raw: Record<string, unknown>,
): void {
  const target =
    dir === "raw" ? perf.rawDir : dir === "raw-retest" ? perf.retestDir : perf.retest2Dir;
  writeFileSync(join(target, `${ID}.json`), JSON.stringify(raw, null, 2), "utf8");
}

/** 真实调用 report.mjs（三个相位之一：`check` / `confirm` / `final`），返回退出码与输出 */
function runReport(phase: "check" | "final"): RunResult {
  // 判定资格完全由 raw 里的 absoluteEligible 决定；继承来的 PERF_*（含 PERF_ABSOLUTE）
  // 已由 perf.env() 统一剥离，避免开发者 shell 的 export 改变被测行为
  const env = perf.env();

  try {
    const stdout = execFileSync(process.execPath, [REPORT, `--phase=${phase}`], {
      env,
      encoding: "utf8",
    });
    return { status: 0, stdout, stderr: "" };
  } catch (error) {
    const e = error as { status?: number; stdout?: string; stderr?: string };
    return { status: e.status ?? -1, stdout: e.stdout ?? "", stderr: e.stderr ?? "" };
  }
}

function retestList(): string[] {
  const file = join(perf.outDir, "retest.json");
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as string[]) : [];
}

function reportTable(): string {
  const file = join(perf.outDir, "report.md");
  return existsSync(file) ? readFileSync(file, "utf8") : "";
}

describe("绝对判定的失败路径", () => {
  it("绝对行超阈值必须进入复测清单（曾被佐证规则滤掉，导致 FAIL 路径不可达）", () => {
    writeRaw("raw", 120); // 120ms > S 档 50ms 阈值
    const check = runReport("check");

    expect(check.status).toBe(0);
    expect(retestList()).toContain(ID);
  });

  it("三轮都超 → 绝对行 FAIL + 输出「绝对目标未达标」+ exit 1", () => {
    writeRaw("raw", 120);
    expect(runReport("check").status).toBe(0);
    writeRaw("raw-retest", 120); // 复测复现
    // #294：FAIL 须由第三个独立 runner 确认（绝对行同样适用——它也是"双超即判"的行）
    writeRaw("raw-retest2", 120);
    perf.writeConfirmCandidates([ID]);

    const final = runReport("final");

    expect(final.status).toBe(1);
    expect(final.stderr).toContain("绝对目标未达标");
    // 汇总按行类型拆分：本例只有 longTaskMaxMs 超阈值 → 必须描述成「单次长任务」，不得带上帧预算
    expect(final.stderr).toContain("单次长任务超出档位阈值");
    expect(final.stderr).not.toContain("scroll 帧预算超出");
    expect(final.stderr).not.toContain("相对回归确认");
    const table = reportTable();
    expect(table).toContain("longTaskMaxMs(绝对)");
    expect(table).toMatch(/longTaskMaxMs\(绝对\)[^\n]*FAIL（复测仍超单次长任务阈值 50ms \+ 末轮仍超）/);
  });

  it("绝对行的确认轮回落 → 降 WARN「末轮回落」，不判 FAIL（#294 在绝对判定上同样生效）", () => {
    // 绝对行不参与主/派生分层，但它此前同样在双超时直接判 FAIL ——
    // #294 的根治必须覆盖它，否则「绝对目标未达标」仍是假 FAIL 的漏网口。
    writeRaw("raw", 120);
    expect(runReport("check").status).toBe(0);
    writeRaw("raw-retest", 120);
    writeRaw("raw-retest2", 30); // 确认轮回落到阈值内
    perf.writeConfirmCandidates([ID]);

    const final = runReport("final");

    expect(final.status).toBe(0);
    expect(final.stderr).not.toContain("绝对目标未达标");
    expect(reportTable()).toMatch(/longTaskMaxMs\(绝对\)[^\n]*WARN（末轮回落（抖动））/);
  });

  it("复测回落 → 判为抖动（WARN）+ exit 0，不把单次波动当目标未达标", () => {
    writeRaw("raw", 120);
    expect(runReport("check").status).toBe(0);
    writeRaw("raw-retest", 30); // 复测回落到阈值内

    const final = runReport("final");

    expect(final.status).toBe(0);
    expect(final.stderr).not.toContain("绝对目标未达标");
    expect(reportTable()).toMatch(/longTaskMaxMs\(绝对\)[^\n]*WARN（复测回落（抖动））/);
  });

  it("对照组：absoluteEligible=false 时不产出绝对行，check 无复测项、exit 0", () => {
    writeRaw("raw", 120, false);
    const check = runReport("check");

    expect(check.status).toBe(0);
    expect(retestList()).toEqual([]);

    const final = runReport("final");
    expect(final.status).toBe(0);
    expect(reportTable()).not.toContain("(绝对)");
    expect(reportTable()).toContain("未参与绝对判定");
  });
});

describe("帧预算绝对行的环境门控（PR #471 评审 item 3）", () => {
  it("真机 local + uncapped 超限 → 参与判定：进复测、三轮后 FAIL（不再是披露）", () => {
    const raw = rawForFrameBudget("local", "uncapped", true);
    writeRawObj("raw", raw);
    expect(runReport("check").status).toBe(0);
    // 超限且未披露 → 必须进复测（证明它在判定，而不是被降级成披露）
    expect(retestList()).toContain(ID);
    writeRawObj("raw-retest", raw);
    writeRawObj("raw-retest2", raw);
    perf.writeConfirmCandidates([ID]);

    const final = runReport("final");

    expect(final.status).toBe(1);
    expect(final.stderr).toContain("绝对目标未达标");
    // 汇总按行类型拆分：本例只有帧预算超阈值 → 必须描述成「scroll 帧预算超出」，不得被误描述成「单次长任务」
    expect(final.stderr).toContain("scroll 帧预算超出");
    expect(final.stderr).not.toContain("单次长任务超出档位阈值");
    const table = reportTable();
    // 帧预算行判 FAIL，且不再带「披露」文案
    expect(table).toMatch(/frameMs\.p95\(绝对\)[^\n]*FAIL（复测仍超帧预算 \+ 末轮仍超）/);
    expect(table).not.toMatch(/frameMs\.p95\(绝对\)[^\n]*披露/);
  });

  it("CI（ci-ubuntu）即使 uncapped 超限 → 只披露不判定：不进复测、exit 0", () => {
    const raw = rawForFrameBudget("ci-ubuntu", "uncapped", true);
    writeRawObj("raw", raw);
    expect(runReport("check").status).toBe(0);
    // 披露 → 不进复测
    expect(retestList()).toEqual([]);

    const final = runReport("final");

    expect(final.status).toBe(0);
    const table = reportTable();
    // 帧预算行渲染为披露（带环境能力文案），不产 FAIL
    expect(table).toMatch(/frameMs\.p95\(绝对\)[^\n]*披露/);
    expect(table).not.toContain("绝对目标未达标");
  });
});
