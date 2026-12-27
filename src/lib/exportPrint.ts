// 桌面端 PDF 的「当前 WebView 打印副本」（#495）
//
// 为什么不走 window.open：Tauri / WRY 未注册 new_window handler 时，WebView2 默认
// 拒绝弹窗，window.open("", "_blank") 恒为 null。桌面端改为在当前文档里挂一份
// 与独立导出文档同构的打印副本（[data-theme] > .editor-scroll > .milkdown），
// 通过 @media print 规则在打印时隐藏应用本体、只显示副本，再由 window.print()
// 唤出 WebView2 原生打印面板（可选「另存为 PDF」或实体打印机）。
//
// 复用当前文档已注入的样式表（含主题与偏好层），与 PNG 离屏容器同一口径；
// 唯一需要补的是独立文档的纸张骨架 / 打印防裁切规则（EXPORT_FRAMING_CSS）。
// 屏幕态副本必须不可见（inline display:none + style 仅 media=print 生效）。
//
// 副本内容由调用方把已清理/已内联资源的 DOM 节点直接 clone 进来（不解析 HTML 字符串）：
// 既避免把主题/用户内容重新拼成 HTML，也不绕过 S15 的 innerHTML 审计守卫。

import { EXPORT_FRAMING_CSS } from "./exportTheme";

const PRINT_ROOT_ID = "inkling-print-root";
const PRINT_STYLE_ID = "inkling-print-style";

/**
 * 注入到当前文档的打印专用样式（放在 `<style media="print">` 内）。
 * - 屏幕态不生效；打印态隐藏 body 下除副本外的一切节点，并显示副本；
 * - 纸张骨架复用 EXPORT_FRAMING_CSS：不裁切 .editor-scroll、打印时去掉纸张外边距。
 */
const IN_PLACE_PRINT_CSS = `${EXPORT_FRAMING_CSS}
#${PRINT_ROOT_ID} { display: none !important; }
@media print {
  body > :not(#${PRINT_ROOT_ID}) { display: none !important; }
  #${PRINT_ROOT_ID} { display: block !important; }
}`;

export interface MountedPrintRoot {
  root: HTMLElement;
  /** 幂等移除副本与样式（打印结束 / 异常 / 下次导出前调用） */
  dispose: () => void;
}

/** 清掉可能残留的打印副本与样式（上次打印窗口异常关闭等） */
export function disposePrintArtifacts(doc: Document = document): void {
  doc.getElementById(PRINT_ROOT_ID)?.remove();
  doc.getElementById(PRINT_STYLE_ID)?.remove();
}

/**
 * 挂载打印副本（屏幕态隐藏），返回用于清理的句柄。
 * `contentRoot` 是已清理的导出快照根（其子节点即正文）；这里复制子节点到
 * `.editor-scroll > .milkdown` 两层结构里——应用与主题规则都依赖这两层后代选择器。
 */
export function mountPrintRoot(
  contentRoot: Node,
  doc: Document = document,
): MountedPrintRoot {
  disposePrintArtifacts(doc);

  const style = doc.createElement("style");
  style.id = PRINT_STYLE_ID;
  style.setAttribute("media", "print");
  style.textContent = IN_PLACE_PRINT_CSS;

  const root = doc.createElement("div");
  root.id = PRINT_ROOT_ID;
  root.setAttribute("aria-hidden", "true");
  const html = doc.documentElement;
  root.setAttribute("data-theme", html.getAttribute("data-theme") || "light");
  const themeId = html.getAttribute("data-theme-id");
  if (themeId) root.setAttribute("data-theme-id", themeId);
  const spacing = html.getAttribute("data-content-spacing");
  if (spacing) root.setAttribute("data-content-spacing", spacing);
  // 屏幕态彻底隐藏（打印时由 @media print 的 !important 规则覆盖）
  root.style.display = "none";

  const scroll = doc.createElement("div");
  scroll.className = "editor-scroll";
  const milkdown = doc.createElement("div");
  milkdown.className = "milkdown";
  for (const child of Array.from(contentRoot.childNodes)) {
    milkdown.appendChild(child.cloneNode(true));
  }
  scroll.appendChild(milkdown);
  root.appendChild(scroll);

  doc.head.appendChild(style);
  doc.body.appendChild(root);

  let disposed = false;
  return {
    root,
    dispose: () => {
      if (disposed) return;
      disposed = true;
      style.remove();
      root.remove();
    },
  };
}
