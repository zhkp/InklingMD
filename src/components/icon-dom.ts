// 命令式 DOM 图标入口：与 icons.tsx 共用 icon-data.ts 的同一份几何数据，
// 供 NodeView（代码块复制按钮）与斜杠菜单等非 React 渲染路径使用。

import { ICON_GLYPHS, type IconGlyphName } from "./icon-data";

/** 按 icon-data 几何数据构建线性 SVG 图标（不拼 HTML 字符串，避免 innerHTML 注入面） */
export function createSvgIcon(name: IconGlyphName, size = 15): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  for (const node of ICON_GLYPHS[name]) {
    const el = document.createElementNS(ns, node.tag);
    for (const [attr, value] of Object.entries(node.attrs)) {
      el.setAttribute(attr, String(value));
    }
    svg.appendChild(el);
  }
  return svg;
}
