// #473 样式契约：静息零常驻、拖拽/浮层视觉、唯一 width 过渡、减少动效、无原生 resize。
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

// 统一换行：Windows CI checkout 可能是 CRLF，样式断言不依赖行尾
const read = (rel: string) => readFileSync(resolve(process.cwd(), rel), "utf8").replace(/\r\n/g, "\n");
const resizerCss = read("src/components/Layout/PanelResizer.css");
const sidebarCss = read("src/components/Sidebar/Sidebar.css");
const outlineCss = read("src/components/Outline/OutlinePanel.css");
const appCss = read("src/App.css");

function block(css: string, selector: string): string {
  const start = css.indexOf(`${selector} {`);
  if (start < 0) throw new Error(`缺少规则：${selector}`);
  const open = css.indexOf("{", start);
  let depth = 0;
  for (let i = open; i < css.length; i++) {
    if (css[i] === "{") depth++;
    else if (css[i] === "}") {
      depth--;
      if (depth === 0) return css.slice(open + 1, i);
    }
  }
  throw new Error(`规则未闭合：${selector}`);
}

describe("#473 分隔条与浮层样式契约", () => {
  it("栏宽消费 CSS 变量并保留默认回退", () => {
    expect(block(sidebarCss, ".sidebar")).toContain("width: var(--sidebar-width, 260px)");
    expect(block(outlineCss, ".outline-panel")).toContain("width: var(--outline-width, 230px)");
    expect(block(appCss, ".app-main")).toContain("--sidebar-width: 260px");
    expect(block(appCss, ".app-main")).toContain("--outline-width: 230px");
  });

  it("焦点环只由键盘模态 class 点亮：指针/程序化回焦不残留 ring", () => {
    expect(resizerCss).toMatch(
      /\.panel-resizer \.panel-resizer-hit:focus-visible\s*\{[^}]*box-shadow: none;/,
    );
    expect(resizerCss).toMatch(
      /\.panel-resizer\.panel-resizer--keyboard \.panel-resizer-hit[^{]*\{[^}]*box-shadow: var\(--ring\);/,
    );
  });

  it("热区 6px 绝对定位不占布局、col-resize、touch-action:none；拖动期间 body resizing 态", () => {
    const hit = block(resizerCss, ".panel-resizer-hit");
    expect(hit).toContain("position: absolute");
    expect(hit).toContain("width: 6px");
    expect(hit).toContain("cursor: col-resize");
    expect(hit).toContain("touch-action: none");
    expect(resizerCss).toContain("body.panel-resizing");
    expect(resizerCss).toContain("user-select: none !important");
    expect(resizerCss).toContain("cursor: col-resize !important");
  });

  it("浮层为 26px 高胶囊、消费语义 token、读数使用等宽 tabular-nums", () => {
    const pop = block(resizerCss, ".panel-resizer-pop");
    expect(pop).toContain("height: 26px");
    expect(pop).toContain("padding: 0 10px");
    expect(pop).toContain("border-radius: 999px");
    expect(pop).toContain("background: var(--bg-elevated)");
    expect(pop).toContain("border: 1px solid var(--border-subtle)");
    expect(pop).toContain("box-shadow: var(--shadow-sm)");
    expect(pop).toContain("font-size: 0.72rem");
    const value = block(resizerCss, ".panel-resizer-value");
    expect(value).toContain("font-family: var(--mono-font)");
    expect(value).toContain("font-variant-numeric: tabular-nums");
    expect(block(resizerCss, ".panel-resizer-reset")).toContain("color: var(--accent)");
    expect(resizerCss).toContain(".panel-resizer-reset:hover");
    expect(resizerCss).toContain("color: var(--accent-hover)");
    expect(resizerCss).toContain("width: 1px");
    expect(resizerCss).toContain("margin: 0 8px");
  });

  it("浮层带不可见 hover 桥填平热区与浮层间隙（含 1px 边框），不遮挡热区", () => {
    const bridge = resizerCss.slice(
      resizerCss.indexOf(".panel-resizer-pop::before"),
      resizerCss.indexOf(".panel-resizer--outline .panel-resizer-pop::before"),
    );
    expect(bridge).toContain("width: 10px");
    expect(bridge).toContain("pointer-events: inherit");
    expect(bridge).toContain("left: -10px");
    expect(resizerCss).toContain(".panel-resizer--outline .panel-resizer-pop::before");
    expect(resizerCss.slice(resizerCss.indexOf(".panel-resizer--outline .panel-resizer-pop::before"))).toContain(
      "right: -10px",
    );
  });

  it("浮层进出场 120ms / 160ms，拖动中 pointer-events:none", () => {
    expect(resizerCss).toContain("animation: panel-resizer-pop-in 120ms var(--ease)");
    expect(resizerCss).toContain("transition:\n    opacity 160ms var(--ease),\n    transform 160ms var(--ease)");
    expect(resizerCss).toMatch(/\.panel-resizer-pop--hint,[\s\S]*?\.panel-resizer-pop--drag[\s\S]*?pointer-events: none;/);
  });

  it("width 过渡只出现在 panel-width-animating（180ms --ease），栏自身静息无 width 过渡", () => {
    expect(block(resizerCss, ".sidebar.panel-width-animating,\n.outline-panel.panel-width-animating")).toContain(
      "transition: width 180ms var(--ease)",
    );
    expect(block(sidebarCss, ".sidebar")).not.toContain("transition");
    expect(block(outlineCss, ".outline-panel")).not.toContain("transition");
    // 禁止原生 CSS resize 手柄 / 双箭头图标相关属性
    expect(resizerCss).not.toMatch(/(^|[^-])resize\s*:/m);
  });

  it("prefers-reduced-motion: reduce 下关闭分隔条与浮层过渡/动画", () => {
    const rm = resizerCss.slice(resizerCss.indexOf("@media (prefers-reduced-motion: reduce)"));
    expect(rm).toContain(".panel-resizer-pop");
    expect(rm).toContain("transition: none !important");
    expect(rm).toContain("animation: none !important");
    expect(rm).toContain(".sidebar.panel-width-animating");
    // 全局兜底仍保留
    expect(appCss).toContain("@media (prefers-reduced-motion: reduce)");
  });

  it("代码块复制按钮 24×24 / 7px 圆角 / 状态色不被 hover 覆盖", () => {
    const copyCss = appCss.slice(appCss.indexOf("/* #473 代码块一键复制"));
    expect(copyCss).toContain("width: 24px");
    expect(copyCss).toContain("height: 24px");
    expect(copyCss).toContain("border-radius: var(--radius-sm)");
    // :hover 提色规则必须排除 copied / failed 状态
    expect(copyCss).toContain(
      '.code-block:hover .code-block-copy:not([aria-disabled="true"]):not([data-copy-state="copied"]):not([data-copy-state="failed"])',
    );
    expect(copyCss).toContain('.code-block-copy[data-copy-state="copied"]');
    expect(copyCss).toContain('.code-block-copy[data-copy-state="failed"]');
    expect(copyCss).toContain("color: var(--code-block-focus)");
    expect(copyCss).toContain("color: var(--danger)");
    expect(copyCss).toContain("transform: scale(0.94)");
    expect(copyCss).toContain("@keyframes code-copy-check-in");
  });
});
