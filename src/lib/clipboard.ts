/**
 * 纯文本写入系统剪贴板（复用同一失败语义：不抛错、不静默降级，调用方自行给可见反馈）。
 * 参考 #473：代码块一键复制与「复制为 Markdown」共用这一条路径。
 */
export async function copyPlainText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
