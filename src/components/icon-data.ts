// 统一线性图标几何数据（24×24 viewBox，stroke = currentColor，圆角线帽/连接）。
// 同时供 React 图标组件（icons.tsx）与命令式 DOM 渲染（slash-menu.ts）使用，
// 避免同一套图标在两个渲染路径里各写一份路径数据而漂移。

export interface IconNode {
  tag: "path" | "polyline" | "line" | "circle" | "rect";
  attrs: Record<string, string | number>;
}

export const ICON_GLYPHS = {
  heading1: [
    { tag: "path", attrs: { d: "M4 12h8" } },
    { tag: "path", attrs: { d: "M4 18V6" } },
    { tag: "path", attrs: { d: "M12 18V6" } },
    { tag: "path", attrs: { d: "m17 12 3-2v8" } },
  ],
  heading2: [
    { tag: "path", attrs: { d: "M4 12h8" } },
    { tag: "path", attrs: { d: "M4 18V6" } },
    { tag: "path", attrs: { d: "M12 18V6" } },
    { tag: "path", attrs: { d: "M21 18h-4c0-1.5.442-2 1.5-2.5S20 14.334 20 13.002c0-.472-.17-.93-.484-1.29a2.105 2.105 0 0 0-2.617-.436c-.42.239-.738.614-.899 1.06" } },
  ],
  heading3: [
    { tag: "path", attrs: { d: "M4 12h8" } },
    { tag: "path", attrs: { d: "M4 18V6" } },
    { tag: "path", attrs: { d: "M12 18V6" } },
    { tag: "path", attrs: { d: "M17.5 10.5c1.7-1 3.5 0 3.5 1.5a2 2 0 0 1-2 2" } },
    { tag: "path", attrs: { d: "M17 17.5c2 1.5 4 .3 4-1.5a2 2 0 0 0-2-2" } },
  ],
  list: [
    { tag: "line", attrs: { x1: 8, x2: 21, y1: 6, y2: 6 } },
    { tag: "line", attrs: { x1: 8, x2: 21, y1: 12, y2: 12 } },
    { tag: "line", attrs: { x1: 8, x2: 21, y1: 18, y2: 18 } },
    { tag: "line", attrs: { x1: 3, x2: 3.01, y1: 6, y2: 6 } },
    { tag: "line", attrs: { x1: 3, x2: 3.01, y1: 12, y2: 12 } },
    { tag: "line", attrs: { x1: 3, x2: 3.01, y1: 18, y2: 18 } },
  ],
  listOrdered: [
    { tag: "path", attrs: { d: "M10 12h11" } },
    { tag: "path", attrs: { d: "M10 18h11" } },
    { tag: "path", attrs: { d: "M10 6h11" } },
    { tag: "path", attrs: { d: "M4 10h2" } },
    { tag: "path", attrs: { d: "M4 6h1v4" } },
    { tag: "path", attrs: { d: "M6 18H4c0-1 2-2 2-3s-1-1.5-2-1" } },
  ],
  quote: [
    { tag: "path", attrs: { d: "M10 11H6a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h1a2 2 0 0 1 2 2v4c0 3-1.5 5-4 6" } },
    { tag: "path", attrs: { d: "M20 11h-4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h1a2 2 0 0 1 2 2v4c0 3-1.5 5-4 6" } },
  ],
  code: [
    { tag: "polyline", attrs: { points: "16 18 22 12 16 6" } },
    { tag: "polyline", attrs: { points: "8 6 2 12 8 18" } },
  ],
  minus: [{ tag: "path", attrs: { d: "M5 12h14" } }],
  table: [
    { tag: "path", attrs: { d: "M12 3v18" } },
    { tag: "rect", attrs: { width: 18, height: 18, x: 3, y: 3, rx: 2 } },
    { tag: "path", attrs: { d: "M3 9h18" } },
    { tag: "path", attrs: { d: "M3 15h18" } },
  ],
  sigma: [
    { tag: "path", attrs: { d: "M18 7V5a1 1 0 0 0-1-1H6.5a.5.5 0 0 0-.4.8l4.5 6.2a2 2 0 0 1 0 2.4l-4.5 6.2a.5.5 0 0 0 .4.8H17a1 1 0 0 0 1-1v-2" } },
  ],
  superscript: [
    { tag: "path", attrs: { d: "m4 19 8-8" } },
    { tag: "path", attrs: { d: "m12 19-8-8" } },
    { tag: "path", attrs: { d: "M20 12h-4c0-1.5.442-2 1.5-2.5S20 8.334 20 7.002c0-.472-.17-.93-.484-1.29a2.105 2.105 0 0 0-2.617-.436c-.42.239-.738.614-.899 1.06" } },
  ],
  workflow: [
    { tag: "rect", attrs: { width: 8, height: 8, x: 3, y: 3, rx: 2 } },
    { tag: "path", attrs: { d: "M7 11v4a2 2 0 0 0 2 2h4" } },
    { tag: "rect", attrs: { width: 8, height: 8, x: 13, y: 13, rx: 2 } },
  ],
  messageSquare: [
    { tag: "path", attrs: { d: "M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" } },
    { tag: "path", attrs: { d: "M12 7v4" } },
    { tag: "path", attrs: { d: "M12 15h.01" } },
  ],
  listTree: [
    { tag: "path", attrs: { d: "M21 12h-8" } },
    { tag: "path", attrs: { d: "M21 6H8" } },
    { tag: "path", attrs: { d: "M21 18h-8" } },
    { tag: "path", attrs: { d: "M3 6v4c0 1.1.9 2 2 2h3" } },
    { tag: "path", attrs: { d: "M3 10v6c0 1.1.9 2 2 2h3" } },
  ],
  braces: [
    { tag: "path", attrs: { d: "M8 3H7a2 2 0 0 0-2 2v5a2 2 0 0 1-2 2 2 2 0 0 1 2 2v5c0 1.1.9 2 2 2h1" } },
    { tag: "path", attrs: { d: "M16 3h1a2 2 0 0 1 2 2v5a2 2 0 0 0 2 2 2 2 0 0 0-2 2v5a2 2 0 0 1-2 2h-1" } },
  ],
  eraser: [
    { tag: "path", attrs: { d: "m7 21-4.3-4.3c-1-1-1-2.5 0-3.4l9.6-9.6c1-1 2.5-1 3.4 0l5.6 5.6c1 1 1 2.5 0 3.4L13 21" } },
    { tag: "path", attrs: { d: "M22 21H7" } },
    { tag: "path", attrs: { d: "m5 11 9 9" } },
  ],
  arrowUpToLine: [
    { tag: "path", attrs: { d: "M5 3h14" } },
    { tag: "path", attrs: { d: "m18 13-6-6-6 6" } },
    { tag: "path", attrs: { d: "M12 7v14" } },
  ],
  arrowDownToLine: [
    { tag: "path", attrs: { d: "M12 17V3" } },
    { tag: "path", attrs: { d: "m6 11 6 6 6-6" } },
    { tag: "path", attrs: { d: "M19 21H5" } },
  ],
  arrowLeftToLine: [
    { tag: "path", attrs: { d: "M3 19V5" } },
    { tag: "path", attrs: { d: "m13 6-6 6 6 6" } },
    { tag: "path", attrs: { d: "M7 12h14" } },
  ],
  arrowRightToLine: [
    { tag: "path", attrs: { d: "M17 12H3" } },
    { tag: "path", attrs: { d: "m11 18 6-6-6-6" } },
    { tag: "path", attrs: { d: "M21 5v14" } },
  ],
  alignLeft: [
    { tag: "line", attrs: { x1: 21, x2: 3, y1: 6, y2: 6 } },
    { tag: "line", attrs: { x1: 15, x2: 3, y1: 12, y2: 12 } },
    { tag: "line", attrs: { x1: 17, x2: 3, y1: 18, y2: 18 } },
  ],
  alignCenter: [
    { tag: "line", attrs: { x1: 21, x2: 3, y1: 6, y2: 6 } },
    { tag: "line", attrs: { x1: 17, x2: 7, y1: 12, y2: 12 } },
    { tag: "line", attrs: { x1: 19, x2: 5, y1: 18, y2: 18 } },
  ],
  alignRight: [
    { tag: "line", attrs: { x1: 21, x2: 3, y1: 6, y2: 6 } },
    { tag: "line", attrs: { x1: 21, x2: 9, y1: 12, y2: 12 } },
    { tag: "line", attrs: { x1: 21, x2: 7, y1: 18, y2: 18 } },
  ],
  arrowUp: [
    { tag: "path", attrs: { d: "m5 12 7-7 7 7" } },
    { tag: "path", attrs: { d: "M12 19V5" } },
  ],
  arrowDown: [
    { tag: "path", attrs: { d: "M12 5v14" } },
    { tag: "path", attrs: { d: "m19 12-7 7-7-7" } },
  ],
  rotateCcw: [
    { tag: "path", attrs: { d: "M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" } },
    { tag: "path", attrs: { d: "M3 3v5h5" } },
  ],
  dot: [{ tag: "circle", attrs: { cx: 12, cy: 12, r: 5, fill: "currentColor", stroke: "none" } }],
  // #473：代码块一键复制（命令式 DOM 渲染入口 createSvgIcon 使用；分隔条复位复用既有 rotateCcw）
  copy: [
    { tag: "rect", attrs: { width: 14, height: 14, x: 8, y: 8, rx: 2, ry: 2 } },
    { tag: "path", attrs: { d: "M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" } },
  ],
  check: [{ tag: "path", attrs: { d: "M20 6 9 17l-5-5" } }],
  // #499：行内格式 / 插入菜单 / 任务列表（线性几何，供 React 与命令式 DOM 共用）
  bold: [
    { tag: "path", attrs: { d: "M6 4h8a4 4 0 0 1 0 8H6z" } },
    { tag: "path", attrs: { d: "M6 12h9a4 4 0 0 1 0 8H6z" } },
  ],
  italic: [
    { tag: "path", attrs: { d: "M19 4h-9" } },
    { tag: "path", attrs: { d: "M14 20H5" } },
    { tag: "path", attrs: { d: "M15 4 9 20" } },
  ],
  strikethrough: [
    { tag: "path", attrs: { d: "M16 4H9a3 3 0 0 0-2.83 4" } },
    { tag: "path", attrs: { d: "M14 12a4 4 0 0 1 0 8H6" } },
    { tag: "path", attrs: { d: "M4 12h16" } },
  ],
  // #499 任务列表（复选方框）
  squareCheck: [
    { tag: "rect", attrs: { width: 18, height: 18, x: 3, y: 3, rx: 3 } },
    { tag: "path", attrs: { d: "m8.5 12 2.5 2.5 4.5-5" } },
  ],
  // #498：新建入口（与 IconFolder / IconFileText 同几何风格：文件/文件夹轮廓 + 加号）
  plus: [
    { tag: "path", attrs: { d: "M5 12h14" } },
    { tag: "path", attrs: { d: "M12 5v14" } },
  ],
  filePlus: [
    { tag: "path", attrs: { d: "M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z" } },
    { tag: "polyline", attrs: { points: "14 2 14 8 20 8" } },
    { tag: "line", attrs: { x1: 12, x2: 12, y1: 18, y2: 12 } },
    { tag: "line", attrs: { x1: 9, x2: 15, y1: 15, y2: 15 } },
  ],
  folderPlus: [
    { tag: "path", attrs: { d: "M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13c0 1.1.9 2 2 2Z" } },
    { tag: "line", attrs: { x1: 12, x2: 12, y1: 10, y2: 16 } },
    { tag: "line", attrs: { x1: 9, x2: 15, y1: 13, y2: 13 } },
  ],
  // #501：源码模式查找/替换面板（命令式 DOM 渲染，与 icons.tsx 同名图标同几何）
  x: [
    { tag: "path", attrs: { d: "M18 6 6 18" } },
    { tag: "path", attrs: { d: "m6 6 12 12" } },
  ],
  chevronDown: [{ tag: "path", attrs: { d: "m6 9 6 6 6-6" } }],
  chevronRight: [{ tag: "path", attrs: { d: "m9 18 6-6-6-6" } }],
} as const satisfies Record<string, readonly IconNode[]>;

export type IconGlyphName = keyof typeof ICON_GLYPHS;
