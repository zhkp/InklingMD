import { describe, expect, it } from "vitest";
import { workflowExitCode } from "../perf/workflow-exit.mjs";

describe("#483 workflow advisory 退出语义", () => {
  it("PR / main / 手动分支保留测量报告但 check 不失败", () => {
    for (const refType of ["branch", "pull_request"]) {
      expect(workflowExitCode(0, refType)).toBe(0);
      expect(workflowExitCode(1, refType)).toBe(0);
      expect(workflowExitCode(2, refType)).toBe(0);
    }
  });

  it("tag 原样保留 PASS / 真回归 / 结论不完整退出码", () => {
    expect(workflowExitCode(0, "tag")).toBe(0);
    expect(workflowExitCode(1, "tag")).toBe(1);
    expect(workflowExitCode(2, "tag")).toBe(2);
  });

  it("非法原始退出码按结论不完整处理，绝不伪装成功（tag）", () => {
    expect(workflowExitCode("not-a-number", "tag")).toBe(2);
    expect(workflowExitCode(-1, "tag")).toBe(2);
  });
});
