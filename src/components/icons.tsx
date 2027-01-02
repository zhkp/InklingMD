// 统一 SVG 图标库
// 线性风格（stroke = currentColor），替代原先的 emoji / Unicode 符号混用，
// 保证跨平台渲染一致、可随文字颜色继承、尺寸统一。
// 所有图标默认 16px，基于 24x24 viewBox，可通过 size 属性调整。

import { createElement, type ReactNode, type SVGProps } from "react";
import { ICON_GLYPHS, type IconGlyphName } from "./icon-data";

export interface IconProps extends SVGProps<SVGSVGElement> {
  /** 图标边长（px），默认 16 */
  size?: number;
}

function Svg({ size = 16, children, ...rest }: IconProps & { children: ReactNode }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      {...rest}
    >
      {children}
    </svg>
  );
}

/** 文件夹 */
export function IconFolder(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13c0 1.1.9 2 2 2Z" />
    </Svg>
  );
}

/** 普通文件 */
export function IconFile(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z" />
      <polyline points="14 2 14 8 20 8" />
    </Svg>
  );
}

/** 放大镜（全局搜索入口，#500） */
export function IconSearch(props: IconProps) {
  return (
    <Svg {...props}>
      <circle cx="11" cy="11" r="8" />
      <path d="m21 21-4.3-4.3" />
    </Svg>
  );
}

/** 文件搜索（快速打开入口，#500） */
export function IconFileSearch(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z" />
      <polyline points="14 2 14 8 20 8" />
      <circle cx="11.5" cy="14.5" r="2.5" />
      <path d="M13.3 16.3 15 18" />
    </Svg>
  );
}

/** 带文本行的文件（Markdown 文件） */
export function IconFileText(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z" />
      <polyline points="14 2 14 8 20 8" />
      <line x1="16" x2="8" y1="13" y2="13" />
      <line x1="16" x2="8" y1="17" y2="17" />
      <line x1="10" x2="8" y1="9" y2="9" />
    </Svg>
  );
}

/** 星标（书签） */
export function IconStar(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="m12 2 3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z" />
    </Svg>
  );
}

/** 实心星标（已收藏书签） */
export function IconStarFilled(props: IconProps) {
  return (
    <Svg fill="currentColor" stroke="none" {...props}>
      <path d="m12 2 3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z" />
    </Svg>
  );
}

/** 太阳（浅色主题） */
export function IconSun(props: IconProps) {
  return (
    <Svg {...props}>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2" />
      <path d="M12 20v2" />
      <path d="m4.93 4.93 1.41 1.41" />
      <path d="m17.66 17.66 1.41 1.41" />
      <path d="M2 12h2" />
      <path d="M20 12h2" />
      <path d="m6.34 17.66-1.41 1.41" />
      <path d="m19.07 4.93-1.41 1.41" />
    </Svg>
  );
}

/** 月亮（深色主题） */
export function IconMoon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />
    </Svg>
  );
}

/** 最大化（禅模式） */
export function IconMaximize(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M8 3H5a2 2 0 0 0-2 2v3" />
      <path d="M21 8V5a2 2 0 0 0-2-2h-3" />
      <path d="M3 16v3a2 2 0 0 0 2 2h3" />
      <path d="M16 21h3a2 2 0 0 0 2-2v-3" />
    </Svg>
  );
}

/** 侧栏面板（切换侧边栏） */
export function IconPanelLeft(props: IconProps) {
  return (
    <Svg {...props}>
      <rect width="18" height="18" x="3" y="3" rx="2" />
      <path d="M9 3v18" />
    </Svg>
  );
}

/** 齿轮（设置） */
export function IconSettings(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
      <circle cx="12" cy="12" r="3" />
    </Svg>
  );
}

/** 问号（快捷键帮助） */
export function IconHelpCircle(props: IconProps) {
  return (
    <Svg {...props}>
      <circle cx="12" cy="12" r="10" />
      <path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3" />
      <path d="M12 17h.01" />
    </Svg>
  );
}

/** 关闭 */
export function IconX(props: IconProps) {
  return <GlyphIcon glyph="x" {...props} />;
}

/** 左右交换（分屏） */
export function IconArrowLeftRight(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M8 3 4 7l4 4" />
      <path d="M4 7h16" />
      <path d="m16 21 4-4-4-4" />
      <path d="M20 17H4" />
    </Svg>
  );
}

/** 下箭头（展开） */
export function IconChevronDown(props: IconProps) {
  return <GlyphIcon glyph="chevronDown" {...props} />;
}

/** 右箭头（折叠） */
export function IconChevronRight(props: IconProps) {
  return <GlyphIcon glyph="chevronRight" {...props} />;
}

/** 下载/导出 */
export function IconDownload(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      <polyline points="7 10 12 15 17 10" />
      <line x1="12" x2="12" y1="15" y2="3" />
    </Svg>
  );
}

/** 源代码模式（</>） */
export function IconCode(props: IconProps) {
  return (
    <Svg {...props}>
      <polyline points="16 18 22 12 16 6" />
      <polyline points="8 6 2 12 8 18" />
    </Svg>
  );
}

/** 警告（错误边界） */
export function IconAlertTriangle(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z" />
      <path d="M12 9v4" />
      <path d="M12 17h.01" />
    </Svg>
  );
}

/** 更多（三个点） */
export function IconMoreHorizontal(props: IconProps) {
  return (
    <Svg {...props}>
      <circle cx="12" cy="12" r="1" />
      <circle cx="19" cy="12" r="1" />
      <circle cx="5" cy="12" r="1" />
    </Svg>
  );
}

/** 垃圾桶（清除/删除） */
export function IconTrash2(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M3 6h18" />
      <path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" />
      <path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" />
      <line x1="10" x2="10" y1="11" y2="17" />
      <line x1="14" x2="14" y1="11" y2="17" />
    </Svg>
  );
}

/** 文档/页面（自定义 CSS 菜单项） */
export function IconPalette(props: IconProps) {
  return (
    <Svg {...props}>
      <circle cx="13.5" cy="6.5" r=".5" fill="currentColor" />
      <circle cx="17.5" cy="10.5" r=".5" fill="currentColor" />
      <circle cx="8.5" cy="7.5" r=".5" fill="currentColor" />
      <circle cx="6.5" cy="12.5" r=".5" fill="currentColor" />
      <path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.926 0 1.648-.746 1.648-1.688 0-.437-.18-.835-.437-1.125-.29-.289-.438-.652-.438-1.125a1.64 1.64 0 0 1 1.668-1.668h1.996c3.051 0 5.555-2.503 5.555-5.554C21.965 6.012 17.461 2 12 2z" />
    </Svg>
  );
}

// ===== 线性编辑图标（几何数据统一来自 icon-data.ts，slash-menu 的 DOM 渲染复用同一份） =====

function GlyphIcon({ glyph, ...props }: IconProps & { glyph: IconGlyphName }) {
  return (
    <Svg {...props}>
      {ICON_GLYPHS[glyph].map((node, index) =>
        createElement(node.tag, { key: index, ...node.attrs }),
      )}
    </Svg>
  );
}

/** 标题 1（H1 线性图标） */
export function IconHeading1(props: IconProps) {
  return <GlyphIcon glyph="heading1" {...props} />;
}

/** 标题 2（H2 线性图标） */
export function IconHeading2(props: IconProps) {
  return <GlyphIcon glyph="heading2" {...props} />;
}

/** 标题 3（H3 线性图标） */
export function IconHeading3(props: IconProps) {
  return <GlyphIcon glyph="heading3" {...props} />;
}

/** 无序列表 */
export function IconList(props: IconProps) {
  return <GlyphIcon glyph="list" {...props} />;
}

/** 有序列表 */
export function IconListOrdered(props: IconProps) {
  return <GlyphIcon glyph="listOrdered" {...props} />;
}

/** 引用块 */
export function IconQuote(props: IconProps) {
  return <GlyphIcon glyph="quote" {...props} />;
}

/** 分割线（水平线） */
export function IconMinus(props: IconProps) {
  return <GlyphIcon glyph="minus" {...props} />;
}

/** 表格 */
export function IconTable(props: IconProps) {
  return <GlyphIcon glyph="table" {...props} />;
}

/** 块级公式（Σ） */
export function IconSigma(props: IconProps) {
  return <GlyphIcon glyph="sigma" {...props} />;
}

/** 行内公式（x²） */
export function IconSuperscript(props: IconProps) {
  return <GlyphIcon glyph="superscript" {...props} />;
}

/** 流程图 / 图表块（Mermaid） */
export function IconWorkflow(props: IconProps) {
  return <GlyphIcon glyph="workflow" {...props} />;
}

/** 提示框（消息气泡） */
export function IconMessageSquare(props: IconProps) {
  return <GlyphIcon glyph="messageSquare" {...props} />;
}

/** 目录（树形列表） */
export function IconListTree(props: IconProps) {
  return <GlyphIcon glyph="listTree" {...props} />;
}

/** 元数据 / 花括号 */
export function IconBraces(props: IconProps) {
  return <GlyphIcon glyph="braces" {...props} />;
}

/** 橡皮擦（删除整块） */
export function IconEraser(props: IconProps) {
  return <GlyphIcon glyph="eraser" {...props} />;
}

/** 行上方插入（箭头到顶线） */
export function IconArrowUpToLine(props: IconProps) {
  return <GlyphIcon glyph="arrowUpToLine" {...props} />;
}

/** 行下方插入（箭头到底线） */
export function IconArrowDownToLine(props: IconProps) {
  return <GlyphIcon glyph="arrowDownToLine" {...props} />;
}

/** 左侧插入列（箭头到左线） */
export function IconArrowLeftToLine(props: IconProps) {
  return <GlyphIcon glyph="arrowLeftToLine" {...props} />;
}

/** 右侧插入列（箭头到右线） */
export function IconArrowRightToLine(props: IconProps) {
  return <GlyphIcon glyph="arrowRightToLine" {...props} />;
}

/** 左对齐 */
export function IconAlignLeft(props: IconProps) {
  return <GlyphIcon glyph="alignLeft" {...props} />;
}

/** 居中对齐 */
export function IconAlignCenter(props: IconProps) {
  return <GlyphIcon glyph="alignCenter" {...props} />;
}

/** 右对齐 */
export function IconAlignRight(props: IconProps) {
  return <GlyphIcon glyph="alignRight" {...props} />;
}

/** 上箭头（上一个） */
export function IconArrowUp(props: IconProps) {
  return <GlyphIcon glyph="arrowUp" {...props} />;
}

/** 下箭头（下一个） */
export function IconArrowDown(props: IconProps) {
  return <GlyphIcon glyph="arrowDown" {...props} />;
}

/** 逆时针旋转（恢复默认） */
export function IconRotateCcw(props: IconProps) {
  return <GlyphIcon glyph="rotateCcw" {...props} />;
}

/** 实心圆点（未保存标记，用 SVG 代替文字符号） */
export function IconDot(props: IconProps) {
  return <GlyphIcon glyph="dot" {...props} />;
}

/** 勾选（完成 / 步骤已通过，#495） */
export function IconCheck(props: IconProps) {
  return <GlyphIcon glyph="check" {...props} />;
}

/** 复制（复制诊断信息，#495） */
export function IconCopy(props: IconProps) {
  return <GlyphIcon glyph="copy" {...props} />;
}

/** 加粗（#499 行内格式） */
export function IconBold(props: IconProps) {
  return <GlyphIcon glyph="bold" {...props} />;
}

/** 斜体（#499 行内格式） */
export function IconItalic(props: IconProps) {
  return <GlyphIcon glyph="italic" {...props} />;
}

/** 删除线（#499 行内格式） */
export function IconStrikethrough(props: IconProps) {
  return <GlyphIcon glyph="strikethrough" {...props} />;
}

/** 任务列表（#499 列表组三态切换与斜杠菜单共用几何） */
export function IconSquareCheck(props: IconProps) {
  return <GlyphIcon glyph="squareCheck" {...props} />;
}

/** 加号（新建入口，#498） */
export function IconPlus(props: IconProps) {
  return <GlyphIcon glyph="plus" {...props} />;
}

/** 新建文件（文件轮廓 + 加号，#498） */
export function IconFilePlus(props: IconProps) {
  return <GlyphIcon glyph="filePlus" {...props} />;
}

/** 新建文件夹（文件夹轮廓 + 加号，#498） */
export function IconFolderPlus(props: IconProps) {
  return <GlyphIcon glyph="folderPlus" {...props} />;
}
