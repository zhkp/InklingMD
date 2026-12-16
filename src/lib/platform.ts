// 平台判定（#476）：Windows 桌面端使用无边框窗口 + 自绘标题栏，
// 其他平台保留原生窗口装饰，不渲染自绘标题栏。
import { isTauri } from "@tauri-apps/api/core";

/** 运行环境是否为 Windows（WebView2 与浏览器 UA 均带 Windows 标识） */
export function isWindowsPlatform(): boolean {
  if (typeof navigator === "undefined") return false;
  return /Windows/i.test(navigator.userAgent);
}

/** 是否启用自绘标题栏：仅 Windows 桌面端（Tauri）；浏览器预览与其他平台不启用 */
export function usesCustomTitlebar(): boolean {
  return isTauri() && isWindowsPlatform();
}
