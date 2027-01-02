// 块级插入/转换命令：供工具栏按钮复用。
// 与斜杠菜单的插入逻辑等价，但不依赖 `/` 触发位置——直接在当前选区操作：
// - 转换类（标题/代码块/Mermaid）：把当前所在顶层块改为目标类型
// - 包裹类（列表/引用）：wrap 当前块
// - 插入类（分割线/公式/callout/TOC）：若当前段落为空则替换，否则插在当前块之后
// - frontmatter：插在文档首部

import type { EditorView } from "@milkdown/kit/prose/view";
import { NodeRange } from "@milkdown/kit/prose/model";
import type { Node, NodeType, ResolvedPos } from "@milkdown/kit/prose/model";
import { TextSelection, NodeSelection } from "@milkdown/kit/prose/state";
import type { EditorState, Transaction } from "@milkdown/kit/prose/state";
import { lift } from "@milkdown/kit/prose/commands";
import { liftTarget } from "@milkdown/kit/prose/transform";
import { closeHistory } from "@milkdown/kit/prose/history";

/** 块节点类型的中文名称（删除当前块提示与工具栏菜单上下文共用，与 deleteCurrentBlock 目标口径一致） */
const BLOCK_LABELS: Record<string, string> = {
  paragraph: "段落",
  heading: "标题",
  bullet_list: "列表",
  ordered_list: "列表",
  list_item: "列表项",
  blockquote: "引用块",
  code_block: "代码块",
  table: "表格",
  callout: "提示框",
  frontmatter: "元数据",
  toc: "目录",
  hr: "分割线",
  math_display: "公式",
  math_inline: "行内公式",
  image: "图片",
};

export function blockLabelForNode(node: Node): string {
  return BLOCK_LABELS[node.type.name] ?? "块";
}

/** NodeSelection 选中 atom 节点（frontmatter/toc/hr/math）时返回 true */
function isAtomSelected(view: EditorView): boolean {
  const { selection } = view.state;
  // ProseMirror NodeType 的原子标记是 isAtom（由 spec.atom 推导），不存在 .atom 字段
  return selection instanceof NodeSelection && selection.node.isAtom;
}

/** 包裹当前选区所在块为指定节点（引用：单层） */
function wrapBlock(view: EditorView, nodeType: any): void {
  // NodeSelection 选中 atom 节点（frontmatter/toc/hr/math）时不能 wrap（atom 无 content）
  if (isAtomSelected(view)) {
    view.focus();
    return;
  }
  const { $from, $to } = view.state.selection;
  const range = $from.blockRange($to);
  if (!range) return;
  // 同一代码块内的选区不能 wrap（range.parent 是外层容器；跨块选区仍可整体 wrap）
  if ($from.parent.type.name === "code_block" && $from.sameParent($to)) {
    view.focus();
    return;
  }
  try {
    view.dispatch(view.state.tr.wrap(range, [{ type: nodeType }]).scrollIntoView());
  } catch {
    // wrap 失败（content 不匹配等）时静默忽略，避免报错打断用户
  }
  view.focus();
}

/** 包裹当前选区所在块为列表；已在列表内时切换容器类型（无序 ⇄ 有序，保留文字与任务勾选）；
 *  已是目标类型时取消列表，把选区所在块提出为普通段落（可逆切换） */
function wrapListBlock(view: EditorView, listType: any): void {
  const listItem = view.state.schema.nodes.list_item;
  if (!listType || !listItem) return;
  // NodeSelection 选中 atom 节点（frontmatter/toc/hr/math）时不能 wrap（atom 无 content）
  if (isAtomSelected(view)) {
    view.focus();
    return;
  }
  const { $from, $to } = view.state.selection;

  // 已在列表内：切换当前列表容器类型；已是目标类型则 no-op
  // （不重复 wrap，避免 invalid content for node list_item）
  let listDepth = -1;
  for (let d = $from.depth; d > 0; d--) {
    const name = $from.node(d).type.name;
    if (name === "bullet_list" || name === "ordered_list") {
      listDepth = d;
      break;
    }
  }
  if (listDepth > 0) {
    const list = $from.node(listDepth);
    if (list.type === listType) {
      // 可逆切换（#523 复审）：已是目标列表类型时取消列表，把选区所在块提出为普通段落。
      // 先走标准 lift（单/多列表项均按选区拆出段落，其余项保留在列表内）；
      // 单块无法 lift（如列表项首段后带嵌套列表/多块）时降级为整体展开当前列表为块序列。
      const lifted = lift(view.state, (tr) => view.dispatch(tr.scrollIntoView()));
      if (!lifted) {
        const listPos = $from.before(listDepth);
        const blocks: Node[] = [];
        list.forEach((child) => {
          if (child.type.name === "list_item") {
            child.forEach((grand) => blocks.push(grand));
          } else {
            blocks.push(child);
          }
        });
        if (blocks.length > 0) {
          try {
            view.dispatch(
              view.state.tr
                .replaceWith(listPos, listPos + list.nodeSize, blocks)
                .scrollIntoView(),
            );
          } catch {
            // 展开失败（schema 不兼容等）时静默忽略，避免破坏文档
          }
        }
      }
      view.focus();
      return;
    }
    const listPos = $from.before(listDepth);
    const ordered = listType.name === "ordered_list";
    const order = 1;
    const tr = view.state.tr.setNodeMarkup(
      listPos,
      listType,
      ordered ? { order, spread: list.attrs.spread } : { spread: list.attrs.spread },
    );
    let index = 0;
    list.forEach((child, offset) => {
      if (child.type === listItem) {
        tr.setNodeMarkup(listPos + 1 + offset, undefined, {
          ...child.attrs,
          listType: ordered ? "ordered" : "bullet",
          label: ordered ? `${order + index}.` : "•",
        });
        index += 1;
      }
    });
    view.dispatch(tr.scrollIntoView());
    view.focus();
    return;
  }

  const range = $from.blockRange($to);
  if (!range) return;
  // 同一代码块内的选区不能 wrap；跨块选区交给 schema 校验：
  // list_item 首节点必须是 paragraph，起点在 code_block 时 wrap 失败由下方 catch 静默忽略
  if ($from.parent.type.name === "code_block" && $from.sameParent($to)) {
    view.focus();
    return;
  }
  try {
    const tr = view.state.tr;
    // 标题转列表：先把当前标题转回普通段落（list_item 首节点必须是 paragraph），
    // 节点尺寸不变，range 位置保持有效
    if ($from.parent.type.name === "heading") {
      const paragraphType = view.state.schema.nodes.paragraph;
      if (!paragraphType) {
        view.focus();
        return;
      }
      tr.setNodeMarkup($from.start($from.depth) - 1, paragraphType);
    }
    tr.wrap(range, [{ type: listType }, { type: listItem }]);
    view.dispatch(tr.scrollIntoView());
  } catch {
    // wrap 失败（content 不匹配等）时静默忽略，避免报错打断用户
  }
  view.focus();
}

/**
 * 当前选区所在容器能否容纳指定块级节点（供 insertBlockHere 守卫与工具栏禁用态共用）：
 * - 空段落会被原位替换 → 检查容器能否用目标类型替换该段落；
 * - 非空段落插到其后 → 检查容器在当前位置能否插入目标块。
 * 表格单元格（content: paragraph）等仅允许单个段落的容器返回 false，避免 ProseMirror fitter 拆表。
 */
export function canInsertBlockAtSelection(state: EditorState, nodeType: NodeType): boolean {
  const { selection } = state;
  if (selection instanceof NodeSelection) return false;
  const { $from } = selection;
  if ($from.depth === 0) return false;
  const container = $from.node($from.depth - 1);
  const index = $from.index($from.depth - 1);
  const parent = $from.parent;
  const emptyPara = parent.type.name === "paragraph" && parent.content.size === 0;
  return emptyPara
    ? container.canReplaceWith(index, index + 1, nodeType)
    : container.canReplaceWith(index + 1, index + 1, nodeType);
}

/**
 * 在当前光标处插入一个块节点，返回插入位置（无插入时 null）：
 * - 父容器不能容纳该块（如表格单元格仅允许一个 paragraph）→ 安全 no-op
 * - 当前段落为空：直接替换该段落，避免多出空行
 * - 否则：插到当前块之后（若已是文档最后一个块，用 insert 而非 after 避免越界）
 */
function insertBlockHere(view: EditorView, node: Node): number | null {
  const { state } = view;
  if (!canInsertBlockAtSelection(state, node.type)) {
    view.focus();
    return null;
  }
  const { $from } = state.selection;
  const parent = $from.parent;
  if (parent.type.name === "paragraph" && parent.content.size === 0) {
    const start = $from.before($from.depth);
    view.dispatch(state.tr.replaceWith(start, start + parent.nodeSize, node).scrollIntoView());
    view.focus();
    return start;
  }
  // after() 在文档最后一个顶层块时会抛 "there is no position after the top-level node"
  // 改用 tr.insert 附加到文档末尾（insert 对末尾位置安全）
  const docSize = state.doc.content.size;
  let pos: number;
  try {
    pos = $from.after($from.depth);
  } catch {
    pos = docSize;
  }
  // 若 after 返回的位置超出文档范围，夹到末尾
  pos = Math.min(pos, docSize);
  view.dispatch(state.tr.insert(pos, node).scrollIntoView());
  view.focus();
  return pos;
}

/**
 * 若光标在列表（bullet_list/ordered_list）内，在列表之后插入一个空段落
 * 并把光标移过去，使后续的块类型转换/插入不再受 list_item 的 content 约束。
 *
 * list_item 的 content 是 `paragraph block*`：第一个子节点必须是 paragraph。
 * 直接把当前 paragraph 改成 code_block/heading，或把 table 插到 list_item 第一位，
 * 都会触发 "invalid content for node list_item"。退出列表后操作才合法。
 *
 * 嵌套列表场景：after() 返回最内层 list 的末尾，新段落落到外层 list_item 下，
 * 作为其第二个子节点（block*），仍然合法。
 *
 * 仅当当前块是 list_item 首个子节点时才需要调用；列表项第二段可直接原地转换。
 * 返回 true 表示已退出（view.state 已更新），调用方需重新读取选区。
 */
export function exitListIfNeeded(view: EditorView): boolean {
  // 与 isFirstBlockInListItem / 后续转换目标一致，使用选区起点 $from（跨块选区时按起点所在列表退出）
  const $from = view.state.selection.$from;
  let listDepth = -1;
  for (let d = $from.depth; d > 0; d--) {
    const name = $from.node(d).type.name;
    if (name === "bullet_list" || name === "ordered_list") {
      listDepth = d;
      break;
    }
  }
  if (listDepth === -1) return false;

  let listEnd: number;
  try {
    listEnd = $from.after(listDepth);
  } catch {
    // list 是文档最后一个顶层块时 after() 会抛错，夹到文档末尾
    listEnd = view.state.doc.content.size;
  }
  listEnd = Math.min(Math.max(listEnd, 0), view.state.doc.content.size);

  const para = view.state.schema.nodes.paragraph.create();
  const tr = view.state.tr.insert(listEnd, para);
  try {
    // listEnd + 1 落在新段落内容起始位置
    tr.setSelection(TextSelection.near(tr.doc.resolve(listEnd + 1)));
  } catch {
    // 忽略无效位置
  }
  view.dispatch(tr);
  return true;
}

/**
 * 将指定位置的块节点转为代码块（工具栏与斜杠菜单共用）：
 * - 目标内容满足 code_block（`text*` 且禁用 marks）且父节点允许原位替换 → setNodeMarkup；
 * - 否则保留原段落，在父节点允许的前提下于其后插入空代码块（含 mark、hardbreak、
 *   行内公式等不合法内容时避免 "Invalid content for node type code_block"）；
 * - 父节点不允许放入代码块（如 table_cell/table_header 仅允许一个 paragraph）则安全 no-op，
 *   避免抛 "Invalid content for node table_cell" 或把节点 fit 到表格之外。
 */
export function convertToCodeBlock(
  tr: Transaction,
  nodePos: number,
  codeBlockType: NodeType,
  language: string,
): void {
  const target = tr.doc.nodeAt(nodePos);
  if (!target) return;
  const $inside = tr.doc.resolve(nodePos + 1);
  if ($inside.depth === 0) return;
  const parent = $inside.node($inside.depth - 1);
  const index = $inside.index($inside.depth - 1);
  if (
    codeBlockType.validContent(target.content) &&
    parent.canReplaceWith(index, index + 1, codeBlockType)
  ) {
    tr.setNodeMarkup(nodePos, codeBlockType, { language });
    return;
  }
  if (parent.canReplaceWith(index + 1, index + 1, codeBlockType)) {
    tr.insert(nodePos + target.nodeSize, codeBlockType.create({ language }));
  }
}

/**
 * 当前选区是否位于 list_item 的首个子节点（paragraph）。
 * 只有这种位置才必须先退出列表；列表项第二个及以后段落（block*）可直接原地转换。
 */
export function isFirstBlockInListItem(view: EditorView): boolean {
  // 与后续定位一致，使用选区起点 $from（跨块选区时 $from 才是被转换的目标块）
  const $from = view.state.selection.$from;
  if ($from.depth < 2) return false;
  const parentBlock = $from.node($from.depth - 1);
  return parentBlock.type.name === "list_item" && $from.index($from.depth - 1) === 0;
}

/** 转换当前块为指定类型（保留选区位置） */
function setBlockType(view: EditorView, nodeType: any, attrs?: Record<string, unknown>): void {
  // 仅列表项首段需要先退出：list_item 要求首个子节点必须是 paragraph
  if (isFirstBlockInListItem(view)) exitListIfNeeded(view);
  const { $from } = view.state.selection;
  // AllSelection / 顶层 NodeSelection 的 $from 在 depth 0：没有可替换的文本块
  if ($from.depth === 0) {
    view.focus();
    return;
  }
  // $from.before() 在文档第一个顶层节点时会抛 "there is no position before the top-level node"，
  // 改用 $from.start() - 1 得到当前所在块节点的位置（语义等价但对首节点安全）
  const nodePos = $from.start($from.depth) - 1;
  const target = view.state.doc.nodeAt(nodePos);
  // 非文本块（如容器内 NodeSelection 选中的 math_display 时 nodePos 落在其父容器上）不转换
  if (!target || !target.isTextblock) {
    view.focus();
    return;
  }
  const parent = $from.node($from.depth - 1);
  const index = $from.index($from.depth - 1);
  if (!parent.canReplaceWith(index, index + 1, nodeType)) {
    view.focus();
    return;
  }
  view.dispatch(view.state.tr.setNodeMarkup(nodePos, nodeType, attrs).scrollIntoView());
  view.focus();
}

export function turnIntoHeading(view: EditorView, level: number): void {
  const t = view.state.schema.nodes.heading;
  if (t) setBlockType(view, t, { level });
}

/** 切换标题级别：点击当前已激活的标题级别时转回普通段落（可逆切换，与行内格式按钮一致） */
export function toggleHeading(view: EditorView, level: number): void {
  const { $from } = view.state.selection;
  if ($from.parent.type.name === "heading" && $from.parent.attrs.level === level) {
    const paragraphType = view.state.schema.nodes.paragraph;
    if (paragraphType) setBlockType(view, paragraphType);
    return;
  }
  turnIntoHeading(view, level);
}

export function wrapBulletList(view: EditorView): void {
  const t = view.state.schema.nodes.bullet_list;
  if (t) wrapListBlock(view, t);
}

export function wrapOrderedList(view: EditorView): void {
  const t = view.state.schema.nodes.ordered_list;
  if (t) wrapListBlock(view, t);
}

export function wrapBlockquote(view: EditorView): void {
  // 跨引用边界选区（如段落 → 引用内、区间内含已有引用块）：包裹会产生嵌套引用，直接 no-op
  if (selectionQuoteState(view.state) === "crossing") {
    view.focus();
    return;
  }
  const t = view.state.schema.nodes.blockquote;
  if (t) wrapBlock(view, t);
}

/** 位置是否位于引用块内 */
function posInBlockquote($pos: ResolvedPos): boolean {
  for (let d = $pos.depth; d > 0; d--) {
    if ($pos.node(d).type.name === "blockquote") return true;
  }
  return false;
}

/** 选区起点是否仍在引用块内（state 版本，供逐层 lift 规划使用） */
function stateInBlockquote(state: EditorState): boolean {
  return posInBlockquote(state.selection.$from);
}

export type QuoteSelectionState = "inside" | "outside" | "crossing";

/**
 * 选区相对引用块的位置（#523 复审）：
 * - "inside"：两端都在引用内（可尝试取消引用）；
 * - "outside"：两端都在引用外且区间内不含引用块（可包裹为引用）；
 * - "crossing"：一端在引用内另一端在外，或区间内已含引用块。
 *   "crossing" 时包裹会产生嵌套引用、取消引用也无法整体成立，引用按钮必须禁用/命令 no-op。
 */
export function selectionQuoteState(state: EditorState): QuoteSelectionState {
  const { selection, doc } = state;
  const fromIn = posInBlockquote(selection.$from);
  const toIn = posInBlockquote(selection.$to);
  if (fromIn !== toIn) return "crossing";
  if (fromIn) return "inside";
  let hasQuote = false;
  doc.nodesBetween(selection.from, selection.to, (node) => {
    if (node.type.name === "blockquote") {
      hasQuote = true;
      return false;
    }
    return true;
  });
  return hasQuote ? "crossing" : "outside";
}

/** 选区是否仍在引用块内（view 版本） */
function selectionInBlockquote(view: EditorView): boolean {
  return stateInBlockquote(view.state);
}

/**
 * 定位「直接位于引用下」的列表容器（用于无法直接 lift 选区块时整体提出列表）。
 * 要求选区两端完全落在该列表内且位于同一父容器，避免构造越界 NodeRange；
 * liftTarget 必须真正把列表提到引用之外（target 小于列表父级深度），否则拒绝。
 */
function quoteListRange(
  state: EditorState,
): { range: NodeRange; target: number } | null {
  const { $from, $to } = state.selection;
  let listDepth = -1;
  for (let d = $from.depth; d > 1; d--) {
    const name = $from.node(d).type.name;
    if (name !== "bullet_list" && name !== "ordered_list") continue;
    if ($from.node(d - 1).type.name === "blockquote") {
      listDepth = d;
      break;
    }
  }
  if (listDepth < 0) return null;
  // 选区两端必须在同一父容器且完全落在该列表内
  if ($to.depth < listDepth - 1 || $from.node(listDepth - 1) !== $to.node(listDepth - 1)) {
    return null;
  }
  const listStart = $from.before(listDepth);
  const listEnd = $from.after(listDepth);
  if ($to.pos < listStart || $to.pos > listEnd) return null;
  try {
    const range = new NodeRange($from, $to, listDepth - 1);
    const target = liftTarget(range);
    if (target == null || target >= listDepth - 1) return null;
    return { range, target };
  } catch {
    return null;
  }
}

/**
 * 在克隆状态上规划「把选区移出引用」的事务序列（不直接 dispatch）：
 * - 常规：逐层 lift 选区所在块出引用；
 * - 降级：列表项首段后还有嵌套列表/代码块等导致单块无法 lift 时，把引用下直接列表整体提出；
 * - 任一环节无法继续（如 isolating 容器阻断、跨引用边界选区）则整体返回 null，不产生半截修改。
 */
function planLiftOutOfBlockquote(state: EditorState): Transaction[] | null {
  let current = state;
  const plan: Transaction[] = [];
  for (let guard = 0; guard < 8 && stateInBlockquote(current); guard++) {
    const holder: { tr: Transaction | null } = { tr: null };
    const lifted = lift(current, (tr) => {
      holder.tr = tr;
    });
    if (lifted && holder.tr) {
      plan.push(holder.tr);
      current = current.apply(holder.tr);
      continue;
    }
    const fallback = quoteListRange(current);
    if (!fallback) return null;
    const tr = current.tr.lift(fallback.range, fallback.target);
    plan.push(tr);
    current = current.apply(tr);
  }
  if (stateInBlockquote(current) || plan.length === 0) return null;
  return plan;
}

/**
 * 引用内选区能否真正取消引用（供工具栏「引用」按钮禁用态判定，避免启用态空操作）。
 * 与 toggleBlockquote 共用同一规划逻辑，保证「按钮可用 ⇔ 点击后能真正移出引用」。
 */
export function canLiftOutOfBlockquote(state: EditorState): boolean {
  return planLiftOutOfBlockquote(state) !== null;
}

/**
 * 引用块可逆切换：已在引用内时把选区所在块提出引用（取消引用），否则包裹为引用块。
 * 引用内可能嵌套列表（如引用内列表项首段）：单次 lift 只拆出列表、仍在引用内，
 * 需逐层 lift 直到不再有 blockquote 祖先；若单块无法 lift（列表项首段后还有嵌套列表/代码块），
 * 降级为把引用下直接列表整体提出。规划失败时不做任何修改（避免半截破坏结构）。
 */
export function toggleBlockquote(view: EditorView): void {
  const state = view.state;
  // 跨引用边界选区（含「段落 → 引用内」与「区间内含引用块」）：包裹会嵌套已有引用，
  // 取消引用也无法整体成立，直接 no-op（与 canWrapQuote 的禁用判定同口径）
  if (selectionQuoteState(state) === "crossing") {
    view.focus();
    return;
  }
  if (!selectionInBlockquote(view)) {
    wrapBlockquote(view);
    return;
  }
  const plan = planLiftOutOfBlockquote(state);
  if (plan) {
    for (const tr of plan) {
      view.dispatch(tr.scrollIntoView());
    }
  }
  view.focus();
}

/**
 * 任务列表可逆切换（#499）：
 * - 不在列表内：把选区覆盖的每个段落/标题各自包成一个任务项（checked=false，标题先转回段落）；
 * - 在普通列表项内：把光标/选区覆盖的列表项转为任务项（checked=false），不退出列表、不丢文字；
 * - 已在任务项内：全部为任务项时转回普通列表项（checked=null），保持原列表容器类型。
 * 多选时只切换与选区相交的当前列表直接子项；嵌套列表只作用于最内层所在列表。
 */
export function toggleTaskList(view: EditorView): void {
  const { state } = view;
  if (isAtomSelected(view)) {
    view.focus();
    return;
  }
  const { $from, $to } = state.selection;

  // 1) 在列表内：切换选区覆盖的列表项 checked 属性
  let listItemDepth = -1;
  for (let d = $from.depth; d > 0; d--) {
    if ($from.node(d).type.name === "list_item") {
      listItemDepth = d;
      break;
    }
  }
  if (listItemDepth > 0) {
    const list = $from.node(listItemDepth - 1);
    const listStart = $from.start(listItemDepth - 1);
    const listEnd = listStart + list.content.size;
    const from = Math.max(state.selection.from, listStart);
    const to = Math.min(state.selection.to, listEnd);
    const items: Array<{ pos: number; node: Node }> = [];
    list.forEach((child, offset) => {
      if (child.type.name !== "list_item") return;
      const pos = listStart + offset;
      const end = pos + child.nodeSize;
      if (end > from && pos < to) items.push({ pos, node: child });
    });
    if (items.length === 0) {
      view.focus();
      return;
    }
    const allTask = items.every((it) => typeof it.node.attrs.checked === "boolean");
    const tr = state.tr;
    for (const it of items) {
      const checked = allTask
        ? null
        : typeof it.node.attrs.checked === "boolean"
          ? it.node.attrs.checked
          : false;
      tr.setNodeMarkup(it.pos, undefined, { ...it.node.attrs, checked });
    }
    view.dispatch(tr);
    view.focus();
    return;
  }

  // 2) 不在列表内：普通段落 / 标题可包成任务列表（表格单元格/代码块/原子节点不可）
  const parentName = $from.parent.type.name;
  if (parentName !== "paragraph" && parentName !== "heading") {
    view.focus();
    return;
  }
  for (let d = $from.depth; d > 0; d--) {
    const name = $from.node(d).type.name;
    if (name === "table_cell" || name === "table_header") {
      view.focus();
      return;
    }
  }
  const bulletList = state.schema.nodes.bullet_list;
  const listItem = state.schema.nodes.list_item;
  const paragraphType = state.schema.nodes.paragraph;
  if (!bulletList || !listItem || !paragraphType) return;
  const range = $from.blockRange($to);
  if (!range) return;
  // 收集选区覆盖的顶层块：每个段落/标题生成独立任务项（#523 复审：
  // 整段选区包进单个 list_item 会让多个段落共用一个复选框，无法独立勾选）。
  // 含代码块/表格/已有列表/引用等非段落块时整体 no-op，避免把其它块嵌进任务项。
  const blocks: Array<{ node: Node; start: number; end: number }> = [];
  let offset = range.start;
  let supported = true;
  range.parent.forEach((child, _childOffset, index) => {
    if (index < range.startIndex || index >= range.endIndex) return;
    if (child.type.name !== "paragraph" && child.type.name !== "heading") {
      supported = false;
    }
    blocks.push({ node: child, start: offset, end: offset + child.nodeSize });
    offset += child.nodeSize;
  });
  if (!supported || blocks.length === 0) {
    view.focus();
    return;
  }
  const items = blocks.map(({ node }) =>
    listItem.create(
      { checked: false },
      node.type.name === "heading" ? paragraphType.create(null, node.content) : node,
    ),
  );
  const list = bulletList.create(null, items);
  const tr = state.tr.replaceWith(range.start, range.end, list);
  // 选区端点映射到新列表：第 i 个块前新增 1（列表开标签）+ 1（项开标签）+ 2*i（之前各项标签）
  const { selection } = state;
  if (selection instanceof TextSelection) {
    const mapPos = (pos: number): number | null => {
      for (let i = 0; i < blocks.length; i++) {
        const block = blocks[i];
        if (pos >= block.start && pos <= block.end) return pos + 2 + 2 * i;
      }
      return null;
    };
    const anchor = mapPos(selection.anchor);
    const head = mapPos(selection.head);
    if (anchor != null && head != null) {
      try {
        tr.setSelection(TextSelection.between(tr.doc.resolve(anchor), tr.doc.resolve(head)));
      } catch {
        // 映射位置异常时保留事务默认选区
      }
    }
  }
  view.dispatch(tr.scrollIntoView());
  view.focus();
}

function convertCurrentBlockToCodeBlock(view: EditorView, language: string): void {
  const codeBlockType = view.state.schema.nodes.code_block;
  if (!codeBlockType) return;
  // 仅列表项首段需要先退出：list_item 首个子节点必须是 paragraph
  if (isFirstBlockInListItem(view)) exitListIfNeeded(view);
  const { $from } = view.state.selection;
  // AllSelection / 顶层 NodeSelection（如选中 frontmatter/hr/math）没有目标段落
  if ($from.depth === 0) {
    view.focus();
    return;
  }
  const nodePos = $from.start($from.depth) - 1;
  // 非文本块（容器内 NodeSelection 选中 atom 时 nodePos 指向其父容器）安全 no-op
  const target = view.state.doc.nodeAt(nodePos);
  if (!target || !target.isTextblock) {
    view.focus();
    return;
  }
  const tr = view.state.tr;
  convertToCodeBlock(tr, nodePos, codeBlockType, language);
  view.dispatch(tr.scrollIntoView());
  view.focus();
}

export function turnIntoCodeBlock(view: EditorView): void {
  convertCurrentBlockToCodeBlock(view, "text");
}

/** 代码块可逆切换：已在代码块内时转回普通段落（code_block 节点及其 language 属性随转换丢弃），否则转为代码块 */
export function toggleCodeBlock(view: EditorView): void {
  const { $from } = view.state.selection;
  if ($from.parent.type.name === "code_block") {
    const paragraphType = view.state.schema.nodes.paragraph;
    if (paragraphType) setBlockType(view, paragraphType);
    return;
  }
  turnIntoCodeBlock(view);
}

export function insertHr(view: EditorView): void {
  const t = view.state.schema.nodes.hr;
  if (t) insertBlockHere(view, t.create());
}

export function insertMathBlock(view: EditorView): void {
  const t = view.state.schema.nodes.math_display;
  if (!t) return;
  // math_display 是 atom 节点，插入空值后 KaTeX 渲染空字符串无可见内容，
  // 用户看不到也不知道要双击编辑。这里插入后自动选中并触发编辑模式。
  const nodePos = insertBlockHere(view, t.create());
  if (nodePos == null) return;
  // 选中新插入的 atom 节点（NodeSelection），下一帧触发双击进入编辑模式
  // 下一帧是为了等 NodeView 完成 DOM 挂载
  requestAnimationFrame(() => {
    try {
      const sel = NodeSelection.create(view.state.doc, nodePos);
      view.dispatch(view.state.tr.setSelection(sel));
      const dom = view.nodeDOM(nodePos) as HTMLElement | null;
      if (dom) {
        dom.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
      }
    } catch {
      // 位置无效时静默失败，不影响插入
    }
  });
  view.focus();
}

/**
 * 插入行内公式 math_inline 节点。
 * - 在当前光标处插入空 atom 行内节点
 * - 插入后自动选中（NodeSelection）并触发双击进入编辑模式
 * - 空值时 NodeView 显示占位提示
 */
export function insertInlineMath(view: EditorView): void {
  const t = view.state.schema.nodes.math_inline;
  if (!t) return;
  const node = t.create();
  const { selection } = view.state;
  const { $from, from } = selection;
  // 父文本块必须允许行内 atom（段落/标题允许；代码块 text*、原子节点选中、顶层选区不允许）
  if (!$from.parent.canReplaceWith($from.index(), $from.index(), t)) {
    view.focus();
    return;
  }
  // 行内节点直接 insert 在光标处（不替换段落）
  view.dispatch(view.state.tr.insert(from, node).scrollIntoView());
  // 下一帧选中并触发编辑模式
  requestAnimationFrame(() => {
    try {
      const sel = NodeSelection.create(view.state.doc, from);
      view.dispatch(view.state.tr.setSelection(sel));
      const dom = view.nodeDOM(from) as HTMLElement | null;
      if (dom) {
        dom.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
      }
    } catch {
      // 位置无效时静默失败
    }
  });
  view.focus();
}

export function turnIntoMermaid(view: EditorView): void {
  convertCurrentBlockToCodeBlock(view, "mermaid");
}

export function insertCallout(view: EditorView, calloutType: "note" | "warning" | "tip" | "important"): void {
  const schema = view.state.schema;
  if (!schema.nodes.callout) return;
  const callout = schema.nodes.callout.create(
    { calloutType },
    schema.nodes.paragraph.create(),
  );
  insertBlockHere(view, callout);
}

export function insertToc(view: EditorView): void {
  const t = view.state.schema.nodes.toc;
  if (t) insertBlockHere(view, t.create());
}

export function insertFrontmatter(view: EditorView): void {
  const schema = view.state.schema;
  if (!schema.nodes.frontmatter) return;
  // 文档已有 frontmatter 则跳过
  if (view.state.doc.firstChild?.type.name === "frontmatter") return;
  const fm = schema.nodes.frontmatter.create({ value: "title: \ndate: " });
  view.dispatch(view.state.tr.insert(0, fm).scrollIntoView());
  view.focus();
}

/**
 * 从一个 DOM 元素向上查找，定位它所属的「顶层块节点」在文档中的位置与节点。
 *
 * 用于 deleteCurrentBlock 的 DOM 焦点回退路径：当 atom 节点内嵌的子编辑器
 * （如 frontmatter 的 CodeMirror）获得焦点时，ProseMirror 的 selection
 * 不一定是 NodeSelection（可能被 CodeMirror 的 focus/blur 周期冲掉），
 * 此时直接读 document.activeElement 更可靠。
 *
 * 仅返回 atom 类型的顶层块，避免误删普通段落（普通段落的删除走 TextSelection 路径）。
 */
function atomNodeFromDom(
  view: EditorView,
  el: HTMLElement,
): { pos: number; node: Node } | null {
  // 向上走直到 view.dom 的直接子节点（可能是顶层块 DOM，也可能是视图层 widget 手柄）
  let cur: HTMLElement | null = el;
  while (cur && cur.parentElement !== view.dom) {
    cur = cur.parentElement;
  }
  if (!cur) return null;
  // 按文档顺序用 view.nodeDOM 与 DOM 节点比对：block-drag 手柄等 .ProseMirror-widget
  // 不是文档节点，不会匹配；禁止用 previousElementSibling 计数（会把 widget 算进块索引）。
  const doc = view.state.doc;
  let pos = 0;
  for (let i = 0; i < doc.childCount; i++) {
    const node = doc.child(i);
    let dom: Element | null = null;
    try {
      const raw = view.nodeDOM(pos);
      dom = raw instanceof Element ? raw : null;
    } catch {
      dom = null;
    }
    if (dom && (dom === cur || dom.contains(cur))) {
      // 只对 atom 节点走 DOM 路径删除，普通块仍走 selection 路径（Node.isAtom 由 spec.atom 推导）
      return node.isAtom ? { pos, node } : null;
    }
    pos += node.nodeSize;
  }
  return null;
}

interface DeleteTarget {
  pos: number;
  node: Node;
}

/**
 * 解析「删除当前块」的目标（不执行删除），供删除执行与菜单提示/撤销文案共用同一口径：
 * 1. DOM 焦点优先：CodeMirror 等子编辑器获得焦点时，selection 可能陈旧，
 *    按 activeElement 反查所属 atom 顶层块（忽略视图层 widget，按 doc 节点比对）
 * 2. NodeSelection：直接拿选中的节点和位置（atom 节点如 frontmatter/toc/hr/math 被点击选中时）
 * 3. 列表子项（list_item）精准定位：只删当前 list_item（父列表仅此一项时删整个父列表）
 * 4. TextSelection：用 $head.before(1) 找顶层块
 */
function resolveDeleteTarget(
  view: EditorView,
  activeElement: Element | null,
): DeleteTarget | null {
  const { state } = view;
  // 1) DOM 焦点优先：活动焦点位于某个顶层 atom NodeView 内时（如 frontmatter 内嵌
  //    CodeMirror），ProseMirror 的 selection 可能是陈旧位置（甚至陈旧 NodeSelection），
  //    以真实焦点所在块作为删除目标最可靠
  const active = activeElement instanceof HTMLElement ? activeElement : null;
  if (active && view.dom.contains(active)) {
    const hit = atomNodeFromDom(view, active);
    if (hit) return hit;
  }

  // 2) NodeSelection：直接拿选中的节点和位置（atom 节点如 frontmatter/toc/hr/math 被点击选中时）
  if (state.selection instanceof NodeSelection) {
    const pos = state.selection.from;
    const node = state.doc.nodeAt(pos);
    return node ? { pos, node } : null;
  }

  const { $head } = state.selection;
  if ($head.depth === 0) {
    // 光标在文档顶层（极少见），无法定位块
    return null;
  }

  // 检查光标是否在 list_item 内（多级嵌套列表中精准删除当前 item，而非直接删掉顶级 bullet_list/ordered_list）
  let listItemDepth = -1;
  for (let d = $head.depth; d > 0; d--) {
    if ($head.node(d).type.name === "list_item") {
      listItemDepth = d;
      break;
    }
  }

  if (listItemDepth > 0) {
    const parentList = $head.node(listItemDepth - 1);
    // 如果父列表只有这 1 个 item，则直接删掉该列表（避免留下空列表）
    if (
      parentList &&
      (parentList.type.name === "bullet_list" || parentList.type.name === "ordered_list") &&
      parentList.childCount <= 1
    ) {
      try {
        return { pos: $head.before(listItemDepth - 1), node: parentList };
      } catch {
        return null;
      }
    }
    try {
      return { pos: $head.before(listItemDepth), node: $head.node(listItemDepth) };
    } catch {
      return null;
    }
  }

  // before(1) 返回当前所在顶层块的位置
  try {
    const pos = $head.before(1);
    const node = state.doc.nodeAt(pos);
    return node ? { pos, node } : null;
  } catch {
    return null;
  }
}

/**
 * 当前「删除当前块」将作用的目标名称（不执行删除）。
 * 菜单项提示在打开菜单时调用，与 deleteCurrentBlock 使用同一解析口径（含 activeElement DOM 回退）。
 */
export function deleteBlockLabel(
  view: EditorView,
  activeElement: Element | null = document.activeElement,
): string | null {
  const target = resolveDeleteTarget(view, activeElement);
  return target ? blockLabelForNode(target.node) : null;
}

/**
 * 删除光标所在的块节点（引用/代码块/Mermaid/提示框/元数据/列表子项/公式/TOC/分割线等）。
 * 目标解析见 resolveDeleteTarget。
 *
 * 删除后：
 * - 文档变空时补一个空段落
 * - 光标移到被删块的前一块末尾（或新空段落）
 *
 * @param activeElement 打开删除入口前的活动元素（默认 document.activeElement）。
 *   工具栏菜单在打开时会把焦点移入菜单项，调用方需在打开菜单前捕获并传入，
 *   否则 frontmatter 内嵌 CodeMirror 的 DOM 回退路径会失效。
 * @returns 实际删除目标的中文名称（如「元数据」「代码块」）；无可删目标时返回 null。
 *   调用方用返回值生成撤销提示，避免 DOM 回退删除了与陈旧 selection 不同的块时提示失真。
 */
export function deleteCurrentBlock(
  view: EditorView,
  activeElement: Element | null = document.activeElement,
): string | null {
  const target = resolveDeleteTarget(view, activeElement);
  if (!target) return null;
  const { pos: targetPos, node: targetNode } = target;
  const deletedLabel = blockLabelForNode(targetNode);
  const end = targetPos + targetNode.nodeSize;
  const { state } = view;
  let tr = state.tr.delete(targetPos, end);

  // 文档变空时补一个空段落避免无法编辑
  if (tr.doc.content.size === 0 || tr.doc.childCount === 0) {
    const para = state.schema.nodes.paragraph.create();
    tr = tr.insert(0, para);
    tr = tr.setSelection(TextSelection.near(tr.doc.resolve(1)));
  } else {
    // 光标移到删除位置附近的前一个块末尾
    // targetPos 是被删块的起始位置，targetPos-1 是前一个块的末尾位置
    // 但若 targetPos=0（删第一个块），targetPos-1=-1 无效，改用 0 找下一个有效位置
    const nearPos = Math.max(0, targetPos - 1);
    const safe = Math.max(0, Math.min(nearPos, tr.doc.content.size));
    try {
      // TextSelection.near 会找 safe 附近最近的有效文本位置（向后或向前）
      tr = tr.setSelection(TextSelection.near(tr.doc.resolve(safe), -1));
    } catch {
      // 忽略无效位置，光标留在文档开头
    }
  }
  // 单独成一次撤销步：删除块前刚输入的内容不应与删除合并，Ctrl+Z 只恢复被删的块
  // （与「已删除…（Ctrl/Cmd+Z 可撤销）」提示语义一致）
  view.dispatch(closeHistory(tr).scrollIntoView());
  view.focus();
  return deletedLabel;
}
