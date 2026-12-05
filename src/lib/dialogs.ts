import { isTauri } from "./fs";

/**
 * 统一信息提示弹窗（优先调用 Tauri 桌面原生 message 对话框，Web 端回退 window.alert）
 */
export async function showMessage(
  message: string,
  options?: { title?: string; kind?: "info" | "warning" | "error" },
): Promise<void> {
  if (isTauri()) {
    try {
      const { message: tauriMessage } = await import("@tauri-apps/plugin-dialog");
      await tauriMessage(message, {
        title: options?.title || (options?.kind === "error" ? "错误" : "提示"),
        kind: options?.kind || "info",
      });
      return;
    } catch {
      // 降级回退
    }
  }
  window.alert(message);
}

/**
 * 统一确认询问对话框（优先调用 Tauri 桌面原生 ask 对话框，Web 端回退 window.confirm）
 */
export async function askConfirmation(
  message: string,
  options?: { title?: string; kind?: "info" | "warning" | "error" },
): Promise<boolean> {
  if (isTauri()) {
    try {
      const { ask } = await import("@tauri-apps/plugin-dialog");
      return await ask(message, {
        title: options?.title || "确认",
        kind: options?.kind || "info",
      });
    } catch {
      // 降级回退
    }
  }
  return window.confirm(message);
}

export type CloseUnsavedChoice = "save" | "discard" | "cancel";

/**
 * 关闭未保存标签页的三选一：保存并关闭 / 丢弃修改 / 取消。
 *
 * Tauri 用原生 `message` 的自定义按钮；Web 端没有「丢弃并关闭」的独立通道，
 * `window.confirm` 的「确定」按「保存并关闭」处理（保存失败时 tab 仍保持打开，
 * 不会静默丢内容）。弹窗异常一律按取消。
 */
export async function askCloseUnsaved(
  text: string,
  options: { title?: string; save: string; discard: string; cancel: string },
): Promise<CloseUnsavedChoice> {
  if (isTauri()) {
    try {
      const { message } = await import("@tauri-apps/plugin-dialog");
      const choice = await message(text, {
        title: options.title ?? "关闭标签页",
        kind: "warning",
        buttons: { yes: options.save, no: options.discard, cancel: options.cancel },
      });
      // 平台可能回传按钮文字或 Yes/No；其余一律当作「取消」
      if (choice === options.save || choice === "Yes") return "save";
      if (choice === options.discard || choice === "No") return "discard";
      return "cancel";
    } catch {
      return "cancel";
    }
  }
  return window.confirm(text) ? "save" : "cancel";
}
