// #483：headless CI 的滚动 p95 / 掉帧率只披露，frameMs 主指标仍保留三轮 FAIL。

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { createPerfReportWorkspace, type PerfReportWorkspace } from "./perf-report-env";

const REPORT = "tests/perf/report.mjs";
const ID = "scroll-M-rich";
const FIXTURE = { version: 2, hash: "scroll483demo", lines: 5000, source: "generated:rich" };
const roots: string[] = [];
let perf: PerfReportWorkspace;

beforeEach(() => {
  perf = createPerfReportWorkspace("perf-scroll483-");
  roots.push(perf.root);
});
afterEach(() => perf.assertRepoBaselineUntouched());
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

type TestEnv = "ci-ubuntu" | "prod-ci-ubuntu" | "local";
type TestMode = "headless" | "uncapped";

function writeBaseline(env: TestEnv, onlyJank = false, mode: TestMode = "headless"): void {
  const prefix = env === "ci-ubuntu" ? "" : `${env}/`;
  const dir = join(perf.baselineDir, `${prefix}quick`, mode, "r2");
  mkdirSync(dir, { recursive: true });
  const history = [23.8, 24.1, 24.3, 24.5, 24, 24.4, 24.2, 24.3];
  const metrics = {
    frameMs: { median: 24.3, p95: 24.3, max: 25, n: 30, history, historyP95: history },
    jankRatePct: { median: 8, p95: null, max: null, n: null, scalar: true, history: [7, 8, 7.5, 8.2, 7.8, 8.1, 7.9, 8] },
    probeMs: { median: 40, p95: null, max: null, n: null, scalar: true, history: [35, 40, 38, 42, 39, 41, 36, 40] },
  };
  writeFileSync(
    join(dir, `${ID}.json`),
    JSON.stringify({
      schemaVersion: 2,
      env,
      profile: "quick",
      mode,
      rounds: 2,
      scenario: "scroll",
      tier: "M",
      kind: "rich",
      fixture: FIXTURE,
      // onlyJank：模拟「基线只有 jankRatePct」的部分生成形态，用于锁定披露行不计入覆盖（#483 评审）
      metrics: onlyJank ? { jankRatePct: metrics.jankRatePct } : metrics,
      updatedAt: new Date().toISOString(),
    }),
    "utf8",
  );
}

function writeRound(
  dir: "raw" | "raw-retest" | "raw-retest2",
  env: TestEnv,
  median: number,
  p95: number,
  jankRatePct = 8,
  mode: TestMode = "headless",
): void {
  const target = dir === "raw" ? perf.rawDir : dir === "raw-retest" ? perf.retestDir : perf.retest2Dir;
  writeFileSync(
    join(target, `${ID}.json`),
    JSON.stringify({
      id: ID,
      scenario: "scroll",
      tier: "M",
      kind: "rich",
      env,
      profile: "quick",
      rounds: 2,
      warmups: 1,
      mode,
      absoluteEligible: false,
      fixture: FIXTURE,
      samples: { frameMs: [...Array<number>(28).fill(median), ...Array<number>(2).fill(p95)] },
      scalars: { frameBudgetMs: 16.7, jankRatePct, probeMs: 40 },
    }),
    "utf8",
  );
}

function runReport(phase: "check" | "confirm" | "final", extra: NodeJS.ProcessEnv = {}) {
  const result = spawnSync(process.execPath, [REPORT, `--phase=${phase}`], {
    env: perf.env(extra),
    encoding: "utf8",
  });
  return { status: result.status ?? -1, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

function report(): string {
  const file = join(perf.outDir, "report.md");
  return existsSync(file) ? readFileSync(file, "utf8") : "";
}
function row(metric: string): string {
  return report().split("\n").find((line) => line.startsWith(`| ${ID} | ${metric} |`)) ?? "";
}
function ids(file: string): string[] {
  const path = join(perf.outDir, file);
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as string[]) : [];
}

describe("#483 headless CI 滚动辅助指标披露", () => {
  it("Issue 三轮 p95 / 掉帧率噪声不再触发复测或 FAIL，frameMs 稳定时正常通过", () => {
    writeBaseline("ci-ubuntu");
    const rounds = [
      { dir: "raw" as const, median: 24.3, p95: 33.6, jank: 22 },
      { dir: "raw-retest" as const, median: 24.4, p95: 34.5, jank: 24 },
      { dir: "raw-retest2" as const, median: 24.3, p95: 37.3, jank: 26 },
    ];
    for (const round of rounds) writeRound(round.dir, "ci-ubuntu", round.median, round.p95, round.jank);

    expect(runReport("check").status).toBe(0);
    expect(ids("retest.json")).toEqual([]);
    expect(runReport("confirm").status).toBe(0);
    expect(ids("retest2.json")).toEqual([]);
    const final = runReport("final");

    expect(final.status).toBe(0);
    expect(report()).not.toContain("| FAIL");
    expect(row("frameMs")).not.toContain("披露");
    expect(row("frameMs.p95")).toContain("披露（headless CI 披露");
    expect(row("jankRatePct")).toContain("披露（headless CI 披露");
    expect(row("frameMs.p95")).toContain("33.6");
  });

  it("frameMs 主指标三轮真实恶化仍确认 FAIL，辅助行披露不掩盖主回归", () => {
    writeBaseline("ci-ubuntu");
    writeRound("raw", "ci-ubuntu", 33.6, 35.1, 22);
    writeRound("raw-retest", "ci-ubuntu", 34.5, 36.2, 24);
    writeRound("raw-retest2", "ci-ubuntu", 37.3, 40, 26);

    expect(runReport("check").status).toBe(0);
    expect(ids("retest.json")).toEqual([ID]);
    expect(runReport("confirm").status).toBe(0);
    expect(ids("retest2.json")).toEqual([ID]);
    const final = runReport("final");

    expect(final.status).toBe(1);
    expect(row("frameMs")).toContain("FAIL（复测仍超阈值 + 末轮仍超）");
    expect(row("frameMs.p95")).toContain("披露（headless CI 披露");
    expect(row("jankRatePct")).toContain("披露（headless CI 披露");
  });

  it("非 CI 的 headless 对照仍保留 p95 三轮判定，披露不会全局误关", () => {
    writeBaseline("local");
    writeRound("raw", "local", 24.3, 33.6);
    writeRound("raw-retest", "local", 24.4, 34.5);
    writeRound("raw-retest2", "local", 24.3, 37.3);

    expect(runReport("check").status).toBe(0);
    expect(ids("retest.json")).toEqual([ID]);
    expect(runReport("confirm").status).toBe(0);
    expect(ids("retest2.json")).toEqual([ID]);
    const final = runReport("final");

    expect(final.status).toBe(1);
    expect(row("frameMs")).not.toContain("FAIL");
    expect(row("frameMs.p95")).toContain("FAIL（复测仍超阈值 + 末轮仍超）");
    expect(row("frameMs.p95")).not.toContain("headless CI 披露");
  });

  it("prod-ci-* + headless 同样按披露处理：p95 / 掉帧率噪声不触发复测或 FAIL", () => {
    writeBaseline("prod-ci-ubuntu");
    const rounds = [
      { dir: "raw" as const, median: 24.3, p95: 33.6, jank: 22 },
      { dir: "raw-retest" as const, median: 24.4, p95: 34.5, jank: 24 },
      { dir: "raw-retest2" as const, median: 24.3, p95: 37.3, jank: 26 },
    ];
    for (const round of rounds) {
      writeRound(round.dir, "prod-ci-ubuntu", round.median, round.p95, round.jank);
    }

    expect(runReport("check").status).toBe(0);
    expect(ids("retest.json")).toEqual([]);
    expect(runReport("confirm").status).toBe(0);
    expect(ids("retest2.json")).toEqual([]);
    const final = runReport("final");

    expect(final.status).toBe(0);
    expect(report()).not.toContain("| FAIL");
    expect(row("frameMs")).not.toContain("披露");
    expect(row("frameMs.p95")).toContain("披露（headless CI 披露");
    expect(row("jankRatePct")).toContain("披露（headless CI 披露");
  });

  it("ci-* + uncapped 不享受披露：frameMs.p95 三轮仍确认 FAIL（mode 门控不可省）", () => {
    writeBaseline("ci-ubuntu", false, "uncapped");
    writeRound("raw", "ci-ubuntu", 24.3, 33.6, 8, "uncapped");
    writeRound("raw-retest", "ci-ubuntu", 24.4, 34.5, 8, "uncapped");
    writeRound("raw-retest2", "ci-ubuntu", 24.3, 37.3, 8, "uncapped");

    expect(runReport("check").status).toBe(0);
    expect(ids("retest.json")).toEqual([ID]);
    expect(runReport("confirm").status).toBe(0);
    expect(ids("retest2.json")).toEqual([ID]);
    const final = runReport("final");

    expect(final.status).toBe(1);
    expect(row("frameMs")).not.toContain("FAIL");
    expect(row("frameMs.p95")).toContain("FAIL（复测仍超阈值 + 末轮仍超）");
    expect(row("frameMs.p95")).not.toContain("headless CI 披露");
    expect(row("jankRatePct")).not.toContain("headless CI 披露");
  });

  it("基线仅含披露指标时不计入覆盖：EMPTY_BASELINE 不得虚报已比较（tag 要求覆盖时 exit 2）", () => {
    writeBaseline("ci-ubuntu", true);
    writeRound("raw", "ci-ubuntu", 24.3, 33.6, 22);

    const final = runReport("final", { PERF_REQUIRE_COMPARISON: "1" });

    expect(final.status).toBe(2);
    expect(final.stderr).toContain("判定覆盖不足");
    expect(report()).toContain("判定覆盖：0/1");
    expect(report()).toContain("未参与相对判定：EMPTY_BASELINE");
    expect(row("jankRatePct")).toContain("披露（headless CI 披露");
  });
});
