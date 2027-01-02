// 工具栏上下文（#499）：从编辑器选区推导格式激活态 / 块类型 / 表格上下文，
// 供格式工具栏（TableToolbar）渲染按钮激活态、禁用态与菜单上下文提示。
//
// 以 ProseMirror 插件形式在 view.update 时重算，仅在快照变化时回调外部（React），
// 避免每次按键/滚动都触发工具栏重渲染。纯计算函数 computeToolbarContext 单独导出，
// 便于用真实 schema/EditorState 单测覆盖。

import { Plugin, PluginKey, NodeSelection } from "@milkdown/kit/prose/state";
import type { EditorState } from "@milkdown/kit/prose/state";
import type { MarkType, NodeType } from "@milkdown/kit/prose/model";
import { CellSelection } from "@milkdown/kit/prose/tables";
import {
  blockLabelForNode,
  canInsertBlockAtSelection,
  canLiftOutOfBlockquote,
  selectionQuoteState,
} from "./block-commands";

export interface ToolbarContext {
  /** 光标/选区是否在表格内 */
  inTable: boolean;
  /** 行内格式激活态（空选区取 storedMarks/光标前 marks；非空选区按 rangeHasMark） */
  strong: boolean;
  emphasis: boolean;
  strike: boolean;
  inlineCode: boolean;
  /** 当前上下文是否允许行内格式（代码块/元数据/原子节点选中时为 false） */
  canFormatInline: boolean;
  /** 当前块标题级别（1–6，工具栏仅提供 H1–H3 按钮），非标题为 null */
  headingLevel: number | null;
  /** 光标所在列表容器类型 */
  inBulletList: boolean;
  inOrderedList: boolean;
  /** 当前列表项是否为任务项（checked 为布尔） */
  taskItem: boolean;
  /** 当前是否可把选区/段落包成列表（列表内或普通段落/标题——标题先转回段落；代码块/表格单元格/原子节点不可） */
  canWrapList: boolean;
  /** 当前是否可切换标题级别（表格单元格/原子选中/顶层选区等无法替换块类型时为 false） */
  canToggleHeading: boolean;
  /** 当前是否可切换代码块（含 Mermaid 转换；表格单元格/原子选中/顶层选区等无法转换时为 false） */
  canToggleCodeBlock: boolean;
  /** 当前容器能否插入块级节点（分割线/块级公式/提示框/目录；表格单元格仅允许一个段落，不能插入） */
  canInsertBlock: boolean;
  /** 当前选区能否插入行内公式（父文本块需允许行内 atom；代码块/原子选中时为 false） */
  canInsertInlineMath: boolean;
  /** 当前是否可切换引用块（引用内可取消引用——含逐层 lift 与列表容器降级，不可 lift 时禁用；代码块/表格单元格/列表项首段/原子节点不可包裹） */
  canWrapQuote: boolean;
  // 注：引用内取消引用走逐层 lift + 列表容器降级（对列表项首段同样有效）；仅非引用态包裹时才受首段限制
  inBlockquote: boolean;
  inCodeBlock: boolean;
  /** 文档已有 YAML Front Matter */
  hasFrontmatter: boolean;
  /** 删除当前块的目标名称（如「代码块」「列表项」），用于菜单项上下文提示 */
  blockLabel: string;
}

export const DEFAULT_TOOLBAR_CONTEXT: ToolbarContext = {
  inTable: false,
  strong: false,
  emphasis: false,
  strike: false,
  inlineCode: false,
  canFormatInline: false,
  headingLevel: null,
  inBulletList: false,
  inOrderedList: false,
  taskItem: false,
  canWrapList: false,
  canToggleHeading: false,
  canToggleCodeBlock: false,
  canInsertBlock: false,
  canInsertInlineMath: false,
  canWrapQuote: false,
  inBlockquote: false,
  inCodeBlock: false,
  hasFrontmatter: false,
  blockLabel: "块",
};

export function toolbarContextEqual(a: ToolbarContext, b: ToolbarContext): boolean {
  return (
    a.inTable === b.inTable &&
    a.strong === b.strong &&
    a.emphasis === b.emphasis &&
    a.strike === b.strike &&
    a.inlineCode === b.inlineCode &&
    a.canFormatInline === b.canFormatInline &&
    a.headingLevel === b.headingLevel &&
    a.inBulletList === b.inBulletList &&
    a.inOrderedList === b.inOrderedList &&
    a.taskItem === b.taskItem &&
    a.canWrapList === b.canWrapList &&
    a.canToggleHeading === b.canToggleHeading &&
    a.canToggleCodeBlock === b.canToggleCodeBlock &&
    a.canInsertBlock === b.canInsertBlock &&
    a.canInsertInlineMath === b.canInsertInlineMath &&
    a.canWrapQuote === b.canWrapQuote &&
    a.inBlockquote === b.inBlockquote &&
    a.inCodeBlock === b.inCodeBlock &&
    a.hasFrontmatter === b.hasFrontmatter &&
    a.blockLabel === b.blockLabel
  );
}

/** 空选区取 storedMarks（点击加粗后尚未输入时的待生效格式）或光标前 marks；非空选区同 toggleMark 口径 */
function isMarkActive(state: EditorState, type: MarkType | undefined): boolean {
  if (!type) return false;
  const { selection, storedMarks, doc } = state;
  if (selection.empty) {
    const marks = storedMarks ?? selection.$from.marks();
    // MarkType.isInSet 未命中时返回 undefined（不是 null），必须用真值判断
    return Boolean(type.isInSet(marks));
  }
  // 与 prosemirror-commands toggleMark 的 removeWhenPresent 口径一致：遍历全部 ranges
  // （CellSelection 的 $from/$to 只覆盖首个单元格，必须用 ranges 才能与切换方向一致）
  return selection.ranges.some((range) =>
    doc.rangeHasMark(range.$from.pos, range.$to.pos, type),
  );
}

/** 选区/光标上下文是否允许指定 mark（跨块选区只要有可承载 mark 的文本块即可） */
function selectionAllowsMark(state: EditorState, type: MarkType | undefined): boolean {
  if (!type) return false;
  const { selection, doc } = state;
  if (selection instanceof NodeSelection) return false;
  if (selection.empty) return selection.$from.parent.type.allowsMarkType(type);
  let allowed = false;
  doc.nodesBetween(selection.from, selection.to, (node) => {
    if (allowed) return false;
    if (node.isTextblock && node.type.allowsMarkType(type)) {
      allowed = true;
      return false;
    }
    return true;
  });
  return allowed;
}

/** 当前选区能否把所在块替换为指定块类型（与 setBlockType 同口径：表格单元格/原子选中为 false） */
function canSetBlockTypeAtSelection(state: EditorState, nodeType: NodeType | undefined): boolean {
  if (!nodeType) return false;
  const { selection } = state;
  if (selection instanceof NodeSelection) return false;
  const { $from } = selection;
  if ($from.depth === 0) return false;
  // 列表项首段：命令会先 exitListIfNeeded 到列表后的新段落再转换，必可执行
  const container = $from.node($from.depth - 1);
  const index = $from.index($from.depth - 1);
  if (container.type.name === "list_item" && index === 0) return true;
  const target = state.doc.nodeAt($from.start($from.depth) - 1);
  if (!target || !target.isTextblock) return false;
  return container.canReplaceWith(index, index + 1, nodeType);
}

/** 当前选区能否转换为代码块（与 convertToCodeBlock / convertCurrentBlockToCodeBlock 同口径） */
function canConvertToCodeBlock(state: EditorState): boolean {
  const codeBlockType = state.schema.nodes.code_block;
  if (!codeBlockType) return false;
  const { selection } = state;
  if (selection instanceof NodeSelection) return false;
  const { $from } = selection;
  if ($from.depth === 0) return false;
  const container = $from.node($from.depth - 1);
  const index = $from.index($from.depth - 1);
  if (container.type.name === "list_item" && index === 0) return true;
  const target = state.doc.nodeAt($from.start($from.depth) - 1);
  if (!target || !target.isTextblock) return false;
  return (
    (codeBlockType.validContent(target.content) &&
      container.canReplaceWith(index, index + 1, codeBlockType)) ||
    container.canReplaceWith(index + 1, index + 1, codeBlockType)
  );
}

/** 当前选区能否插入行内公式（父文本块需允许行内 atom） */
function canInsertInlineMathAtSelection(state: EditorState): boolean {
  const mathInline = state.schema.nodes.math_inline;
  if (!mathInline) return false;
  const { selection } = state;
  if (selection instanceof NodeSelection) return false;
  const { $from } = selection;
  if ($from.depth === 0) return false;
  return $from.parent.canReplaceWith($from.index(), $from.index(), mathInline);
}

/** 选区所在顶层块（或列表项）的中文名称，口径与 deleteCurrentBlock 的删除目标一致 */
function computeBlockLabel(state: EditorState): string {
  const { selection, doc } = state;
  if (selection instanceof NodeSelection) {
    const node = doc.nodeAt(selection.from);
    if (node) return blockLabelForNode(node);
  }
  const $head = selection.$head;
  for (let d = $head.depth; d > 0; d--) {
    if ($head.node(d).type.name === "list_item") {
      // 与 deleteCurrentBlock 一致：父列表仅此一项时删除的是整个列表而非单个列表项
      const parentList = d > 1 ? $head.node(d - 1) : null;
      if (
        parentList &&
        (parentList.type.name === "bullet_list" || parentList.type.name === "ordered_list") &&
        parentList.childCount <= 1
      ) {
        return blockLabelForNode(parentList);
      }
      return "列表项";
    }
  }
  if ($head.depth > 0) {
    try {
      const top = doc.nodeAt($head.before(1));
      if (top) return blockLabelForNode(top);
    } catch {
      // 位置异常（极少见）回退通用名称
    }
  }
  return "块";
}

/** 从编辑器状态推导工具栏上下文（纯函数） */
export function computeToolbarContext(state: EditorState): ToolbarContext {
  const { schema, selection } = state;
  const $from = selection.$from;

  let inTable = false;
  let listDepth = -1;
  let listItemDepth = -1;
  let inTableCell = false;
  for (let d = $from.depth; d > 0; d--) {
    const name = $from.node(d).type.name;
    if (name === "table") inTable = true;
    else if (name === "table_cell" || name === "table_header") inTableCell = true;
    else if (name === "list_item") {
      if (listItemDepth < 0) listItemDepth = d;
    } else if ((name === "bullet_list" || name === "ordered_list") && listDepth < 0) {
      listDepth = d;
    }
  }

  const inBulletList = listDepth > 0 && $from.node(listDepth).type.name === "bullet_list";
  const inOrderedList = listDepth > 0 && $from.node(listDepth).type.name === "ordered_list";
  const taskItem =
    listItemDepth > 0 && typeof $from.node(listItemDepth).attrs.checked === "boolean";

  const headingNode = $from.parent.type.name === "heading" ? $from.parent : null;
  const headingLevel =
    headingNode && typeof headingNode.attrs.level === "number"
      ? (headingNode.attrs.level as number)
      : null;

  const strongType = schema.marks.strong;
  const canFormatInline = selectionAllowsMark(state, strongType);

  const inList = listDepth > 0;
  const inCodeBlock = $from.parent.type.name === "code_block";
  const isNodeSelection = selection instanceof NodeSelection;
  const isCellSelection = selection instanceof CellSelection;
  const parentName = $from.parent.type.name;
  const paragraphType = schema.nodes.paragraph;
  const canToggleHeading =
    canSetBlockTypeAtSelection(state, schema.nodes.heading) ||
    (parentName === "heading" && canSetBlockTypeAtSelection(state, paragraphType));
  const canToggleCodeBlock = inCodeBlock
    ? canSetBlockTypeAtSelection(state, paragraphType)
    : canConvertToCodeBlock(state);
  const canInsertBlock = ["hr", "math_display", "callout", "toc"].some((name) => {
    const type = schema.nodes[name];
    return type ? canInsertBlockAtSelection(state, type) : false;
  });
  const canInsertInlineMath = canInsertInlineMathAtSelection(state);
  // 引用位置按选区两端 + 区间内是否含引用块判定（#523 复审）：
  // 只有两端都在引用内才算 inBlockquote；跨引用边界（含「段落 → 引用内」）一律视为 crossing
  const quoteState = selectionQuoteState(state);
  const inBlockquote = quoteState === "inside";
  // 列表项首段：list_item 要求首个子节点是 paragraph，直接包列表/引用都会触发 invalid content
  const firstBlockInListItem = listItemDepth > 0 && $from.index(listItemDepth) === 0;
  const canWrapList =
    inList ||
    ((parentName === "paragraph" || parentName === "heading") &&
      !inTableCell &&
      !isCellSelection &&
      !isNodeSelection);
  const canWrapQuote =
    !isNodeSelection &&
    !isCellSelection &&
    !inTableCell &&
    quoteState !== "crossing" &&
    (inBlockquote
      ? canLiftOutOfBlockquote(state)
      : !firstBlockInListItem && !inCodeBlock);

  return {
    inTable: inTable || isCellSelection,
    strong: isMarkActive(state, strongType),
    emphasis: isMarkActive(state, schema.marks.emphasis),
    strike: isMarkActive(state, schema.marks.strike_through),
    inlineCode: isMarkActive(state, schema.marks.inlineCode),
    canFormatInline,
    headingLevel,
    inBulletList,
    inOrderedList,
    taskItem,
    canWrapList,
    canToggleHeading,
    canToggleCodeBlock,
    canInsertBlock,
    canInsertInlineMath,
    canWrapQuote,
    inBlockquote,
    inCodeBlock,
    hasFrontmatter: state.doc.firstChild?.type.name === "frontmatter",
    blockLabel: computeBlockLabel(state),
  };
}

export const toolbarContextKey = new PluginKey("inkling-toolbar-context");

/**
 * 工具栏上下文插件：初始化与每次 view.update 时重算，仅在上下文变化时回调。
 * 回调发生在 ProseMirror 状态更新内（React 事件或编辑器 effect 中），由调用方负责去重/批量。
 */
export function toolbarContextPlugin(onChange: (context: ToolbarContext) => void): Plugin {
  let last: ToolbarContext | null = null;
  const emit = (state: EditorState) => {
    const next = computeToolbarContext(state);
    if (last && toolbarContextEqual(last, next)) return;
    last = next;
    onChange(next);
  };
  return new Plugin({
    key: toolbarContextKey,
    view: (view) => {
      emit(view.state);
      return {
        update: (v) => emit(v.state),
      };
    },
  });
}
