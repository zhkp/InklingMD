import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// 与 workflow 的调用方式一致：`node tests/perf/workflow-exit.mjs <原始退出码> <ref 类型>`。
// 直接 import 这个带 shebang 的脚本在 Windows runner 上会报语法错误，这里只走真实 CLI 契约。
const SCRIPT = resolve(process.cwd(), "tests/perf/workflow-exit.mjs");

function runExit(rawExitCode: string, refType: string): number | null {
  const result = spawnSync(process.execPath, [SCRIPT, rawExitCode, refType], { encoding: "utf8" });
  expect(result.stderr, "workflow-exit 不应输出错误").toBe("");
  return result.status;
}

describe("#483 workflow advisory 退出语义", () => {
  it("PR / main / 手动分支保留测量报告但 check 不失败", () => {
    for (const refType of ["branch", "pull_request"]) {
      expect(runExit("0", refType)).toBe(0);
      expect(runExit("1", refType)).toBe(0);
      expect(runExit("2", refType)).toBe(0);
    }
  });

  it("tag 原样保留 PASS / 真回归 / 结论不完整退出码", () => {
    expect(runExit("0", "tag")).toBe(0);
    expect(runExit("1", "tag")).toBe(1);
    expect(runExit("2", "tag")).toBe(2);
  });

  it("非法原始退出码按结论不完整处理，绝不伪装成功（tag）", () => {
    expect(runExit("not-a-number", "tag")).toBe(2);
    expect(runExit("-1", "tag")).toBe(2);
    expect(runExit("", "tag")).toBe(2);
  });

  it("协议外退出码（如命令崩溃 3 / 命令不存在 127 / 信号终止 137）在 tag 下归一为 2", () => {
    for (const raw of ["3", "127", "137"]) {
      expect(runExit(raw, "tag")).toBe(2);
      expect(runExit(raw, "branch")).toBe(0);
    }
  });

  it("只认精确文本 0/1/2：十六进制 / 小数 / 前导零 / 正号不当作协议码", () => {
    for (const raw of ["0x1", "1.0", "01", "+1", "+2"]) {
      expect(runExit(raw, "tag")).toBe(2);
      expect(runExit(raw, "branch")).toBe(0);
    }
  });
});
