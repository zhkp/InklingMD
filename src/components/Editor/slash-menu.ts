// 斜杠菜单（Slash Menu）
// 在空行或行首输入 `/` 弹出块类型选择菜单，键盘上下导航，回车插入。
// 后续输入的文字作为过滤词模糊匹配命令名。
// 触发条件：光标在 paragraph 内、光标前为纯文本 `/query`（不允许前置 inline 节点），
// 且不在 code_block/frontmatter/math/toc/callout/table_cell/table_header 内。
// 浮层用纯 DOM 渲染，避免 React portal 跨层依赖。
// 状态从文档/选区直接推导（active/query/anchorPos），selectedIndex 单独维护。

import {
  Plugin,
  PluginKey,
  NodeSelection,
  TextSelection,
} from "@milkdown/kit/prose/state";
import type { Transaction } from "@milkdown/kit/prose/state";
import type { EditorView } from "@milkdown/kit/prose/view";
import { closeHistory } from "@milkdown/kit/prose/history";
import type { IconGlyphName } from "../icon-data";
import { createSvgIcon } from "../icon-dom";
import { convertToCodeBlock, exitListIfNeeded } from "./block-commands";

/** 插件状态 */
export interface SlashState {
  active: boolean;
  /**
   * 触发 `/` 的段落节点自身位置（`$head.start() - 1`，即 `$head.before($head.depth)`）。
   * 注意：这不是段落内容起点。段落内容起点是 `anchorPos + 1`（即 `$head.start()`）：
   * - 删除 `/query` 必须从 `anchorPos + 1` 删到光标（见 `deleteSlashQuery`），
   *   直接 `deleteRange(anchorPos, from)` 在非首段会连段落节点一起删掉；
   * - 节点级操作应使用目标段落节点位置：普通段落即 `anchorPos`，但列表项首段等
   *   受限上下文必须使用 `prepareBlockSlash` 返回的新段落位置，不能直接对 `anchorPos`
   *   执行 `setNodeMarkup`（会触发 `Invalid content for node list_item`）。
   */
  anchorPos: number;
  /** `/` 之后的过滤词 */
  query: string;
  /** 当前选中的命令索引（相对于过滤后的列表） */
  selectedIndex: number;
}

export interface SlashCommand {
  label: string;
  keywords: string;
  /** 线性 SVG 图标 id（几何数据见 src/components/icon-data.ts，与工具栏共用同一套） */
  icon: IconGlyphName;
  /**
   * 执行命令。
   * @param anchorPos 触发 `/` 的段落节点位置（`$head.start() - 1`），不是内容起点。
   * 块级命令必须通过 `prepareBlockSlash` 获取 `{ tr, anchor }` 并使用返回的节点位置；
   * 行内/文档级命令才可直接用 `deleteSlashQuery`。
   */
  run: (view: EditorView, anchorPos: number) => void;
}

export const slashKey = new PluginKey<SlashState>("inkling-slash-menu");

const initialState: SlashState = {
  active: false,
  anchorPos: -1,
  query: "",
  selectedIndex: 0,
};

/** 判断光标是否在不应触发的节点内 */
export function isInForbiddenNode(view: EditorView): boolean {
  const { $head } = view.state.selection;
  for (let d = $head.depth; d > 0; d--) {
    const name = $head.node(d).type.name;
    if (
      name === "code_block" ||
      name === "frontmatter" ||
      name === "math_display" ||
      name === "math_inline" ||
      name === "toc" ||
      name === "callout" ||
      name === "table_cell" ||
      name === "table_header"
    ) {
      return true;
    }
  }
  return false;
}

/**
 * 计算光标前是否符合斜杠触发条件。
 * 返回的 `anchorPos` 是当前段落节点自身的位置（`$head.start() - 1`，
 * 即 `$head.before($head.depth)`），不是段落内容起点；
 * 删除 `/query` 时从 `anchorPos + 1`（`$head.start()`）删到光标，保留段落节点。
 * 仅当光标前全部为纯文本 `/query` 时触发（前置 inline atom 不触发）。
 */
export function detectSlash(view: EditorView): { anchorPos: number; query: string } | null {
  const { selection } = view.state;
  if (!selection.empty) return null;
  if (isInForbiddenNode(view)) return null;
  const $head = selection.$head;
  if ($head.parent.type.name !== "paragraph") return null;
  // 只认光标前为纯文本 `/query`：避免段落开头的 hardbreak/image 等 inline 节点
  // 让 parentOffset 与 textContent 错位（误触发后会把前置节点连 `/query` 一起删掉）
  const before = $head.parent.content.cut(0, $head.parentOffset);
  let hasOnlyText = true;
  let textBefore = "";
  before.forEach((child) => {
    if (child.isText) textBefore += child.text ?? "";
    else hasOnlyText = false;
  });
  if (!hasOnlyText) return null;
  const m = /^\/(\S*)$/.exec(textBefore);
  if (!m) return null;
  return { anchorPos: $head.start() - 1, query: m[1] };
}

/** 从文档推导状态（不依赖 selectedIndex） */
export function deriveState(view: EditorView, prev: SlashState): SlashState {
  const detected = detectSlash(view);
  if (!detected) {
    return { ...initialState };
  }
  // query 变化时重置选中索引
  const selectedIndex = detected.query === prev.query ? prev.selectedIndex : 0;
  return {
    active: true,
    anchorPos: detected.anchorPos,
    query: detected.query,
    selectedIndex,
  };
}

export function matchCommand(cmd: SlashCommand, query: string): boolean {
  if (!query) return true;
  const q = query.toLowerCase();
  return (
    cmd.label.toLowerCase().includes(q) ||
    cmd.keywords.toLowerCase().includes(q)
  );
}

/**
 * 删除段落内从内容起点到光标的 `/` 与过滤词，保留段落节点本身。
 * `anchorPos` 是段落节点位置（`$head.start() - 1`）；删除必须从 `anchorPos + 1`
 * （段落内容起点 `$head.start()`）开始，否则非首段时会把整个段落节点一起删掉，
 * 使后续 `setNodeMarkup(anchorPos, ...)` 抛 `No node at given position`。
 */
function deleteSlashQuery(tr: Transaction, anchorPos: number, from: number): Transaction {
  return tr.deleteRange(anchorPos + 1, from);
}

/**
 * 为块级斜杠命令准备事务与目标节点位置：
 * - 常规段落：返回包含删除 `/query` 的新事务，目标节点位置仍是 anchorPos；
 * - 列表项首段：`list_item` 的 content 要求首个子节点必须是 paragraph，
 *   直接替换/包裹当前段落会抛 "Invalid content for node list_item"。
 *   会直接 dispatch 删除 `/query` 并复用工具栏的 `exitListIfNeeded` 退出列表；
 *   若原段落仍有尾随内容则搬到列表后的新段落并清空原段落，
 *   返回基于最新 view.state 的新事务与新段落节点位置。
 * 注意：列表项首段路径具有 dispatch 副作用，返回的 `tr` 不含已 dispatch 的步骤；
 * 调用方必须只使用返回的 `tr` 与 `anchor`，不要再用旧 `anchorPos`。
 */
function prepareBlockSlash(
  view: EditorView,
  anchorPos: number,
): { tr: Transaction; anchor: number } {
  const selection = view.state.selection;
  const $head = selection.$head;
  const parentBlock = $head.depth >= 2 ? $head.node($head.depth - 1) : null;
  const isFirstParagraphInListItem =
    parentBlock?.type.name === "list_item" && $head.index($head.depth - 1) === 0;
  if (!isFirstParagraphInListItem) {
    return {
      tr: deleteSlashQuery(view.state.tr, anchorPos, selection.from),
      anchor: anchorPos,
    };
  }
  view.dispatch(deleteSlashQuery(view.state.tr, anchorPos, selection.from));
  // 删除后段落可能仍有光标后的尾随内容（如 "/h1 已有文本" 光标停在 /h1 后）。
  // 退出列表后把尾随内容搬到列表后的新段落，保持与普通段落“转换整段保留尾随文本”一致。
  const remaining = view.state.doc.nodeAt(anchorPos)?.content;
  if (!exitListIfNeeded(view)) {
    return { tr: view.state.tr, anchor: anchorPos };
  }
  const $afterExit = view.state.selection.$from;
  if ($afterExit.parent.type.name !== "paragraph") {
    return { tr: view.state.tr, anchor: anchorPos };
  }
  const emptyNewPos = $afterExit.start($afterExit.depth) - 1;
  if (!remaining || remaining.size === 0) {
    return { tr: view.state.tr, anchor: emptyNewPos };
  }
  const tr = view.state.tr;
  // 新段落当前位置为空段落，先把尾随内容插入其内容起点
  tr.replaceWith(emptyNewPos + 1, emptyNewPos + 1, remaining);
  // 清空原列表项首段里的尾随内容（新段落在其后，位置整体前移 remaining.size）
  tr.deleteRange(anchorPos + 1, anchorPos + 1 + remaining.size);
  const newPos = emptyNewPos - remaining.size;
  tr.setSelection(TextSelection.create(tr.doc, newPos + 1));
  return { tr, anchor: newPos };
}

/** 创建命令列表 */
export function buildCommands(view: EditorView): SlashCommand[] {
  const schema = view.state.schema;
  const cmds: SlashCommand[] = [];

  /**
   * 在当前光标处插入一个块节点：
   * - 若当前段落为空（无文本），直接替换该段落为目标节点，避免多出空行
   * - 否则在当前块之后插入（不主动移动光标）
   * 调用方传入的 `tr` 必须已应用（或已通过前置 dispatch 完成）`/query` 删除，
   * 且 `tr.selection` 位于目标段落内。
   */
  const insertBlockAtCursor = (
    tr: import("@milkdown/kit/prose/state").Transaction,
    node: import("@milkdown/kit/prose/model").Node,
  ) => {
    const $from = tr.selection.$from;
    const parent = $from.parent;
    // 当前在空段落内：直接替换
    if (parent.type.name === "paragraph" && parent.content.size === 0) {
      const start = $from.before($from.depth);
      tr.replaceWith(start, start + parent.nodeSize, node);
    } else {
      // 非空：插到当前块之后
      const pos = $from.after($from.depth);
      tr.insert(pos, node);
    }
  };

  // 标题 1-3
  for (let level = 1; level <= 3; level++) {
    const lv = level;
    cmds.push({
      label: `标题 ${lv}`,
      keywords: `heading h${lv} 标题`,
      icon: level === 1 ? "heading1" : level === 2 ? "heading2" : "heading3",
      run: (v, anchor) => {
        const headingType = schema.nodes.heading;
        if (!headingType) return;
        const { tr, anchor: nodePos } = prepareBlockSlash(v, anchor);
        // nodePos 即目标段落节点位置（$head.start()-1，或退出列表后的新段落位置）；
        // 不能用 $pos.before()，文档第一个节点时会抛 "there is no position before the top-level node"
        tr.setNodeMarkup(nodePos, headingType, { level: lv });
        v.dispatch(tr);
        v.focus();
      },
    });
  }

  // 无序列表
  if (schema.nodes.bullet_list) {
    cmds.push({
      label: "无序列表",
      keywords: "bullet list ul 无序列表 列表",
      icon: "list",
      run: (v, anchor) => {
        const { tr } = prepareBlockSlash(v, anchor);
        const range = tr.selection.$from.blockRange(tr.selection.$to);
        // bullet_list 的 content 是 list_item+，必须同时包 list_item 这一层，
        // 否则 paragraph 直接进 bullet_list 会报 "content does not fit in gap"
        if (range) tr.wrap(range, [{ type: schema.nodes.bullet_list }, { type: schema.nodes.list_item }]);
        v.dispatch(tr.scrollIntoView());
        v.focus();
      },
    });
  }

  // 有序列表
  if (schema.nodes.ordered_list) {
    cmds.push({
      label: "有序列表",
      keywords: "ordered list ol 有序列表 编号",
      icon: "listOrdered",
      run: (v, anchor) => {
        const { tr } = prepareBlockSlash(v, anchor);
        const range = tr.selection.$from.blockRange(tr.selection.$to);
        // ordered_list 的 content 是 list_item+，同上需包两层
        if (range) tr.wrap(range, [{ type: schema.nodes.ordered_list }, { type: schema.nodes.list_item }]);
        v.dispatch(tr.scrollIntoView());
        v.focus();
      },
    });
  }

  // 任务列表（#499）：空块插入未勾选任务项；普通列表项内只转当前项，不退出列表、不丢文字
  if (schema.nodes.bullet_list && schema.nodes.list_item) {
    cmds.push({
      label: "任务列表",
      keywords: "task todo checklist checkbox 任务列表 待办 清单 复选",
      icon: "squareCheck",
      run: (v, anchor) => {
        const selection = v.state.selection;
        const $head = selection.$head;
        let listItemDepth = -1;
        for (let d = $head.depth; d > 0; d--) {
          if ($head.node(d).type.name === "list_item") {
            listItemDepth = d;
            break;
          }
        }
        if (listItemDepth > 0) {
          // 列表项内：删除 /query 后仅把当前列表项标为任务项（不退出列表）
          const tr = deleteSlashQuery(v.state.tr, anchor, selection.from);
          const itemPos = $head.before(listItemDepth);
          const item = v.state.doc.nodeAt(itemPos);
          if (item && item.type.name === "list_item") {
            tr.setNodeMarkup(itemPos, undefined, { ...item.attrs, checked: false });
          }
          // 独立成一次撤销步：Ctrl+Z 只回退本次转换并保留刚输入的 /query 文本
          v.dispatch(closeHistory(tr));
          v.focus();
          return;
        }
        const { tr } = prepareBlockSlash(v, anchor);
        const range = tr.selection.$from.blockRange(tr.selection.$to);
        if (range) {
          tr.wrap(range, [
            { type: schema.nodes.bullet_list },
            { type: schema.nodes.list_item, attrs: { checked: false } },
          ]);
        }
        v.dispatch(closeHistory(tr).scrollIntoView());
        v.focus();
      },
    });
  }

  // 引用块
  if (schema.nodes.blockquote) {
    cmds.push({
      label: "引用块",
      keywords: "quote blockquote 引用",
      icon: "quote",
      run: (v, anchor) => {
        const { tr } = prepareBlockSlash(v, anchor);
        const range = tr.selection.$from.blockRange(tr.selection.$to);
        if (range) tr.wrap(range, [{ type: schema.nodes.blockquote }]);
        v.dispatch(tr.scrollIntoView());
        v.focus();
      },
    });
  }

  // 代码块
  if (schema.nodes.code_block) {
    cmds.push({
      label: "代码块",
      keywords: "code codeblock 代码",
      icon: "code",
      run: (v, anchor) => {
        const { tr, anchor: nodePos } = prepareBlockSlash(v, anchor);
        convertToCodeBlock(tr, nodePos, schema.nodes.code_block, "text");
        v.dispatch(tr);
        v.focus();
      },
    });
  }

  // 分割线
  if (schema.nodes.hr) {
    cmds.push({
      label: "分割线",
      keywords: "hr divider 分割线 横线",
      icon: "minus",
      run: (v, anchor) => {
        const { tr } = prepareBlockSlash(v, anchor);
        insertBlockAtCursor(tr, schema.nodes.hr.create());
        v.dispatch(tr.scrollIntoView());
        v.focus();
      },
    });
  }

  // 表格
  if (schema.nodes.table) {
    cmds.push({
      label: "表格",
      keywords: "table 表格",
      icon: "table",
      run: (v, anchor) => {
        const { tr } = prepareBlockSlash(v, anchor);
        const cell = schema.nodes.table_cell;
        const header = schema.nodes.table_header;
        const row = schema.nodes.table_row;
        // GFM 把 table_row 拆成两种节点：表头行 table_header_row（content: (table_header)*）
        // 与普通行 table_row（content: (table_cell)*）；table 的 content 要求
        // 「table_header_row table_row+」。若把 table_header 塞进 table_row，
        // 会触发 "invalid content for node table_row" 导致列宽调整等操作报错。
        const headerRow = schema.nodes.table_header_row;
        if (!cell || !header || !row || !headerRow) {
          v.dispatch(tr);
          v.focus();
          return;
        }
        // table_cell / table_header 的 contentSpec 是 paragraph（恰好一个），
        // 不能直接塞 text node，否则节点结构非法会导致 cell 无法编辑。
        const makeHeaderRow = () =>
          headerRow.create(null, [
            header.create(null, schema.nodes.paragraph.create()),
            header.create(null, schema.nodes.paragraph.create()),
          ]);
        const makeBodyRow = () =>
          row.create(null, [
            cell.create(null, schema.nodes.paragraph.create()),
            cell.create(null, schema.nodes.paragraph.create()),
          ]);
        const table = schema.nodes.table.create(null, [makeHeaderRow(), makeBodyRow()]);
        insertBlockAtCursor(tr, table);
        v.dispatch(tr.scrollIntoView());
        v.focus();
      },
    });
  }

  // 块级公式
  if (schema.nodes.math_display) {
    cmds.push({
      label: "块级公式",
      keywords: "math formula 公式 display",
      icon: "sigma",
      run: (v, anchor) => {
        const { tr } = prepareBlockSlash(v, anchor);
        const node = schema.nodes.math_display.create();
        let nodePos: number;
        // 复制 insertBlockAtCursor 的位置计算逻辑，记录插入位置以便后续选中
        const $from = tr.selection.$from;
        const parent = $from.parent;
        if (parent.type.name === "paragraph" && parent.content.size === 0) {
          const start = $from.before($from.depth);
          tr.replaceWith(start, start + parent.nodeSize, node);
          nodePos = start;
        } else {
          const pos = $from.after($from.depth);
          tr.insert(pos, node);
          nodePos = pos;
        }
        v.dispatch(tr.scrollIntoView());
        // 插入后自动选中并触发双击进入编辑模式（atom 节点空值无可视区域）
        requestAnimationFrame(() => {
          try {
            const sel = NodeSelection.create(v.state.doc, nodePos);
            v.dispatch(v.state.tr.setSelection(sel));
            const dom = v.nodeDOM(nodePos) as HTMLElement | null;
            if (dom) {
              dom.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
            }
          } catch {
            // 位置无效时静默失败
          }
        });
        v.focus();
      },
    });
  }

  // 行内公式
  if (schema.nodes.math_inline) {
    cmds.push({
      label: "行内公式",
      keywords: "math formula 公式 inline 行内",
      icon: "superscript",
      run: (v, anchor) => {
        const tr = deleteSlashQuery(v.state.tr, anchor, v.state.selection.from);
        const node = schema.nodes.math_inline.create();
        const pos = tr.selection.from;
        tr.insert(pos, node);
        v.dispatch(tr.scrollIntoView());
        // 插入后自动选中并触发双击进入编辑模式
        requestAnimationFrame(() => {
          try {
            const sel = NodeSelection.create(v.state.doc, pos);
            v.dispatch(v.state.tr.setSelection(sel));
            const dom = v.nodeDOM(pos) as HTMLElement | null;
            if (dom) {
              dom.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
            }
          } catch {
            // 位置无效时静默失败
          }
        });
        v.focus();
      },
    });
  }

  // Mermaid 图表
  if (schema.nodes.code_block) {
    cmds.push({
      label: "Mermaid 图表",
      keywords: "mermaid diagram 图表 流程图",
      icon: "workflow",
      run: (v, anchor) => {
        const { tr, anchor: nodePos } = prepareBlockSlash(v, anchor);
        convertToCodeBlock(tr, nodePos, schema.nodes.code_block, "mermaid");
        v.dispatch(tr);
        v.focus();
      },
    });
  }

  // callout（四种类型）
  if (schema.nodes.callout) {
    const calloutTypes: Array<{ t: "note" | "warning" | "tip" | "important"; label: string; kw: string }> = [
      { t: "note", label: "提示框：注意", kw: "callout note 提示 注意 info" },
      { t: "warning", label: "提示框：警告", kw: "callout warning 提示 警告 caution" },
      { t: "tip", label: "提示框：技巧", kw: "callout tip 提示 技巧 hint" },
      { t: "important", label: "提示框：重要", kw: "callout important 提示 重要" },
    ];
    for (const ct of calloutTypes) {
      cmds.push({
        label: ct.label,
        keywords: ct.kw,
        icon: "messageSquare",
        run: (v, anchor) => {
          const { tr } = prepareBlockSlash(v, anchor);
          const callout = schema.nodes.callout.create(
            { calloutType: ct.t },
            schema.nodes.paragraph.create(),
          );
          insertBlockAtCursor(tr, callout);
          v.dispatch(tr.scrollIntoView());
          v.focus();
        },
      });
    }
  }

  // [TOC] 目录
  if (schema.nodes.toc) {
    cmds.push({
      label: "目录 [TOC]",
      keywords: "toc 目录 contents",
      icon: "listTree",
      run: (v, anchor) => {
        const { tr } = prepareBlockSlash(v, anchor);
        insertBlockAtCursor(tr, schema.nodes.toc.create());
        v.dispatch(tr.scrollIntoView());
        v.focus();
      },
    });
  }

  // YAML Front Matter
  if (schema.nodes.frontmatter) {
    cmds.push({
      label: "YAML Front Matter",
      keywords: "frontmatter yaml 元数据",
      icon: "braces",
      run: (v, anchor) => {
        v.dispatch(deleteSlashQuery(v.state.tr, anchor, v.state.selection.from));
        const doc = v.state.doc;
        if (doc.firstChild?.type.name === "frontmatter") {
          v.focus();
          return;
        }
        const fm = schema.nodes.frontmatter.create({ value: "title: \ndate: " });
        v.dispatch(v.state.tr.insert(0, fm));
        v.focus();
      },
    });
  }

  return cmds;
}

interface SlashViewHandle {
  dom: HTMLDivElement;
  list: HTMLDivElement;
  items: HTMLDivElement[];
}

function renderPopup(
  handle: SlashViewHandle,
  commands: SlashCommand[],
  selectedIndex: number,
  onPick: (cmd: SlashCommand) => void,
  onHover: (index: number) => void,
): void {
  while (handle.list.firstChild) handle.list.removeChild(handle.list.firstChild);
  handle.items = [];

  commands.forEach((cmd, idx) => {
    const item = document.createElement("div");
    item.className = `slash-item${idx === selectedIndex ? " slash-item-active" : ""}`;

    const icon = document.createElement("span");
    icon.className = "slash-icon";
    icon.appendChild(createSvgIcon(cmd.icon));

    const label = document.createElement("span");
    label.className = "slash-label";
    label.textContent = cmd.label;

    item.appendChild(icon);
    item.appendChild(label);
    item.addEventListener("mouseenter", () => onHover(idx));
    item.addEventListener("mousedown", (e) => {
      e.preventDefault();
      onPick(cmd);
    });

    handle.list.appendChild(item);
    handle.items.push(item);
  });

  // 滚动选中项到可视区
  const activeEl = handle.items[selectedIndex];
  if (activeEl) {
    activeEl.scrollIntoView({ block: "nearest" });
  }
}

function positionPopup(handle: SlashViewHandle, view: EditorView): void {
  const coords = view.coordsAtPos(view.state.selection.$head.pos);
  const rect = handle.dom.getBoundingClientRect();
  let left = coords.left;
  let top = coords.bottom + 4;
  if (left + rect.width > window.innerWidth - 8) {
    left = window.innerWidth - rect.width - 8;
  }
  if (top + rect.height > window.innerHeight - 8) {
    top = coords.top - rect.height - 4;
  }
  handle.dom.style.left = `${Math.max(8, left)}px`;
  handle.dom.style.top = `${Math.max(8, top)}px`;
}

/** 斜杠菜单 ProseMirror 插件 */
export function slashMenuPlugin(): Plugin {
  let handle: SlashViewHandle | null = null;
  let currentCommands: SlashCommand[] = [];

  const ensureHandle = (onPick: (cmd: SlashCommand) => void, onHover: (index: number) => void): SlashViewHandle => {
    if (handle && handle.dom.isConnected) return handle;
    const dom = document.createElement("div");
    dom.className = "slash-popup";
    dom.style.display = "none";
    const list = document.createElement("div");
    list.className = "slash-list";
    dom.appendChild(list);
    document.body.appendChild(dom);
    handle = { dom, list, items: [] };
    // 存回调以便复用
    (dom as HTMLDivElement & { _pick?: (c: SlashCommand) => void; _hover?: (i: number) => void })._pick = onPick;
    (dom as HTMLDivElement & { _pick?: (c: SlashCommand) => void; _hover?: (i: number) => void })._hover = onHover;
    return handle;
  };

  const showPopup = (view: EditorView, commands: SlashCommand[], selectedIndex: number, onPick: (c: SlashCommand) => void, onHover: (i: number) => void) => {
    const h = ensureHandle(onPick, onHover);
    renderPopup(h, commands, selectedIndex, onPick, onHover);
    positionPopup(h, view);
    // 打开期间停用 Windows 标题栏原生命中窗口，让标题栏按钮与最小化/关闭一样经 DOM 接收点击。
    h.dom.setAttribute("data-titlebar-overlay", "");
    h.dom.style.display = "block";
  };

  const hidePopup = () => {
    if (handle) {
      handle.dom.removeAttribute("data-titlebar-overlay");
      handle.dom.style.display = "none";
    }
  };

  return new Plugin<SlashState>({
    key: slashKey,
    state: {
      init: () => initialState,
      apply: (tr, value, _oldState, newState) => {
        // 处理 setMeta 单独更新 selectedIndex（不改变文档/选区）
        const meta = tr.getMeta(slashKey) as { selectedIndex?: number } | undefined;
        if (meta && typeof meta.selectedIndex === "number" && !tr.docChanged && !tr.selectionSet) {
          return { ...value, selectedIndex: meta.selectedIndex };
        }
        // 选区/文档变化时重新推导状态
        if (tr.docChanged || tr.selectionSet || !value.active) {
          // 构造一个临时 view-like 对象读取 state（deriveState 只用到 state.selection）
          const fakeView = { state: newState } as unknown as EditorView;
          const derived = deriveState(fakeView, value);
          return derived;
        }
        return value;
      },
    },
    view: (view: EditorView) => {
      const onPick = (cmd: SlashCommand) => {
        const st = slashKey.getState(view.state);
        if (!st || !st.active) return;
        cmd.run(view, st.anchorPos);
        hidePopup();
        // 触发一次空 tr 让状态重新推导为关闭
        view.dispatch(view.state.tr.scrollIntoView());
      };
      const onHover = (index: number) => {
        const st = slashKey.getState(view.state);
        if (!st || !st.active) return;
        const filtered = currentCommands.filter((c) => matchCommand(c, st.query));
        if (handle) renderPopup(handle, filtered, index, onPick, onHover);
        // 用 setMeta 更新 selectedIndex（不触发文档变化）
        view.dispatch(view.state.tr.setMeta(slashKey, { selectedIndex: index }));
      };

      return {
        update: (v: EditorView) => {
          const st = slashKey.getState(v.state);
          if (!st || !st.active) {
            hidePopup();
            return;
          }
          if (currentCommands.length === 0) {
            currentCommands = buildCommands(v);
          }
          const filtered = currentCommands.filter((c) => matchCommand(c, st.query));
          if (filtered.length === 0) {
            hidePopup();
            return;
          }
          let sel = st.selectedIndex;
          if (sel >= filtered.length) sel = 0;
          showPopup(v, filtered, sel, onPick, onHover);
        },
        destroy: () => {
          hidePopup();
          if (handle) {
            handle.dom.remove();
            handle = null;
          }
          currentCommands = [];
        },
      };
    },
    props: {
      handleKeyDown: (view, event) => {
        const st = slashKey.getState(view.state);
        if (!st || !st.active) return false;
        const key = event.key;
        if (key === "ArrowDown" || key === "ArrowUp") {
          event.preventDefault();
          const filtered = currentCommands.filter((c) => matchCommand(c, st.query));
          if (filtered.length === 0) return true;
          let idx = st.selectedIndex;
          if (key === "ArrowDown") idx = (idx + 1) % filtered.length;
          else idx = (idx - 1 + filtered.length) % filtered.length;
          view.dispatch(view.state.tr.setMeta(slashKey, { selectedIndex: idx }));
          if (handle) renderPopup(handle, filtered, idx, (c) => { void c; }, () => {});
          return true;
        }
        if (key === "Enter") {
          event.preventDefault();
          const filtered = currentCommands.filter((c) => matchCommand(c, st.query));
          if (filtered.length === 0) return true;
          const cmd = filtered[st.selectedIndex] ?? filtered[0];
          cmd.run(view, st.anchorPos);
          hidePopup();
          view.dispatch(view.state.tr.scrollIntoView());
          return true;
        }
        if (key === "Escape") {
          event.preventDefault();
          // 删除触发的 "/" 与已输入过滤词：从段落内容起点（anchorPos + 1）删到当前光标，
          // 保留段落节点本身；anchorPos 是段落节点位置，直接当删除起点会在非首段删掉整段
          const { from } = view.state.selection;
          const tr = typeof st.anchorPos === "number" && st.anchorPos >= 0
            ? deleteSlashQuery(view.state.tr, st.anchorPos, from)
            : view.state.tr.deleteRange(view.state.selection.$head.start(), from);
          view.dispatch(tr);
          return true;
        }
        return false;
      },
    },
  });
}
