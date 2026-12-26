#!/usr/bin/env node
// GitHub Actions 的 PR advisory / tag 发版验证共用同一份退出语义。
// 原始测量退出码始终写入 GITHUB_OUTPUT（非 tag 另写入 Job Summary）；这里只决定 check 是否失败。

export function workflowExitCode(reportExitCode, refType) {
  // 空串 / 空白不得经 Number("") 变成 0，否则 tag 会把「没拿到结论」当成 PASS；
  // 只承认测量协议定义的精确文本 0/1/2（0x1、1.0、01、+1 等都不算），
  // 其它崩溃/信号/非法码统一按「结论不完整」(2) 处理（#483 评审）。
  const raw = String(reportExitCode ?? "").trim();
  const normalized = raw === "0" || raw === "1" || raw === "2" ? Number(raw) : 2;
  return refType === "tag" ? normalized : 0;
}

if (process.argv[1]?.endsWith("workflow-exit.mjs")) {
  process.exit(workflowExitCode(process.argv[2], process.argv[3]));
}
