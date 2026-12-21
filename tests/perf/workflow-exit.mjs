#!/usr/bin/env node
// GitHub Actions 的 PR advisory / tag 发版验证共用同一份退出语义。
// 原始测量退出码始终写入 GITHUB_OUTPUT 与 Summary；这里只决定 check 是否失败。

export function workflowExitCode(reportExitCode, refType) {
  // 空串 / 空白不得经 Number("") 变成 0，否则 tag 会把「没拿到结论」当成 PASS
  const raw = String(reportExitCode ?? "").trim();
  const code = raw === "" ? NaN : Number(raw);
  const normalized = Number.isInteger(code) && code >= 0 ? code : 2;
  return refType === "tag" ? normalized : 0;
}

if (process.argv[1]?.endsWith("workflow-exit.mjs")) {
  process.exit(workflowExitCode(process.argv[2], process.argv[3]));
}
