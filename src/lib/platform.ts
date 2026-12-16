// 平台判定（#476）：Windows / Linux 桌面端共享无边框窗口 + 前端自绘标题栏；
// 其他平台（如 macOS）保留原生窗口装饰，不渲染自绘标题栏。
import { isTauri } from "@tauri-apps/api/core";

/** 运行环境是否为 Windows（WebView2 与浏览器 UA 均带 Windows 标识） */
export function isWindowsPlatform(): boolean {
  if (typeof navigator === "undefined") return false;
  return /Windows/i.test(navigator.userAgent);
}

/** 运行环境是否为 Linux 桌面端（WebKitGTK UA 带 Linux 标识；排除 Android） */
export function isLinuxPlatform(): boolean {
  if (typeof navigator === "undefined") return false;
  const ua = navigator.userAgent;
  return /Linux/i.test(ua) && !/Android/i.test(ua);
}

/** 当前平台是否使用无边框窗口 + 前端自绘标题栏（Windows / Linux 复用同一套实现） */
export function supportsCustomTitlebar(): boolean {
  return isWindowsPlatform() || isLinuxPlatform();
}

/** 是否启用自绘标题栏：仅 Windows / Linux 桌面端（Tauri）；浏览器预览与其他平台不启用 */
export function usesCustomTitlebar(): boolean {
  return isTauri() && supportsCustomTitlebar();
}
