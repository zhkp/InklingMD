// 块级插入/转换命令：供工具栏按钮复用。
// 与斜杠菜单的插入逻辑等价，但不依赖 `/` 触发位置——直接在当前选区操作：
// - 转换类（标题/代码块/Mermaid）：把当前所在顶层块改为目标类型
// - 包裹类（列表/引用）：wrap 当前块
// - 插入类（分割线/公式/callout/TOC）：若当前段落为空则替换，否则插在当前块之后
// - frontmatter：插在文档首部

import type { EditorView } from "@milkdown/kit/prose/view";
import type { Node, NodeType } from "@milkdown/kit/prose/model";
import { TextSelection, NodeSelection } from "@milkdown/kit/prose/state";
import type { Transaction } from "@milkdown/kit/prose/state";

/** NodeSelection 选中 atom 节点（frontmatter/toc/hr/math）时返回 true */
function isAtomSelected(view: EditorView): boolean {
  const { selection } = view.state;
  return (
    selection instanceof NodeSelection &&
    Boolean((selection.node.type as unknown as { atom?: boolean }).atom)
  );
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

/** 包裹当前选区所在块为列表：需同时包 list_item 层（list content 为 list_item+） */
function wrapListBlock(view: EditorView, listType: any): void {
  const listItem = view.state.schema.nodes.list_item;
  if (!listType || !listItem) return;
  // NodeSelection 选中 atom 节点（frontmatter/toc/hr/math）时不能 wrap（atom 无 content）
  if (isAtomSelected(view)) {
    view.focus();
    return;
  }
  const { $from, $to } = view.state.selection;
  const range = $from.blockRange($to);
  if (!range) return;
  // 已在列表内时不重复 wrap（避免 invalid content for node list_item）
  if (range.parent.type.name === "list_item") {
    view.focus();
    return;
  }
  // 同一代码块内的选区不能 wrap；跨块选区交给 schema 校验：
  // list_item 首节点必须是 paragraph，起点在 code_block 时 wrap 失败由下方 catch 静默忽略
  if ($from.parent.type.name === "code_block" && $from.sameParent($to)) {
    view.focus();
    return;
  }
  try {
    view.dispatch(
      view.state.tr.wrap(range, [{ type: listType }, { type: listItem }]).scrollIntoView(),
    );
  } catch {
    // wrap 失败（content 不匹配等）时静默忽略，避免报错打断用户
  }
  view.focus();
}

/**
 * 在当前光标处插入一个块节点：
 * - 当前段落为空：直接替换该段落，避免多出空行
 * - 否则：插到当前块之后（若已是文档最后一个块，用 insert 而非 after 避免越界）
 */
function insertBlockHere(view: EditorView, node: Node): void {
  const { $from } = view.state.selection;
  const parent = $from.parent;
  if (parent.type.name === "paragraph" && parent.content.size === 0) {
    const start = $from.before($from.depth);
    view.dispatch(view.state.tr.replaceWith(start, start + parent.nodeSize, node).scrollIntoView());
  } else {
    // after() 在文档最后一个顶层块时会抛 "there is no position after the top-level node"
    // 改用 tr.insert 附加到文档末尾（insert 对末尾位置安全）
    const docSize = view.state.doc.content.size;
    let pos: number;
    try {
      pos = $from.after($from.depth);
    } catch {
      pos = docSize;
    }
    // 若 after 返回的位置超出文档范围，夹到末尾
    pos = Math.min(pos, docSize);
    view.dispatch(view.state.tr.insert(pos, node).scrollIntoView());
  }
  view.focus();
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

export function wrapBulletList(view: EditorView): void {
  const t = view.state.schema.nodes.bullet_list;
  if (t) wrapListBlock(view, t);
}

export function wrapOrderedList(view: EditorView): void {
  const t = view.state.schema.nodes.ordered_list;
  if (t) wrapListBlock(view, t);
}

export function wrapBlockquote(view: EditorView): void {
  const t = view.state.schema.nodes.blockquote;
  if (t) wrapBlock(view, t);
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

export function insertHr(view: EditorView): void {
  const t = view.state.schema.nodes.hr;
  if (t) insertBlockHere(view, t.create());
}

export function insertMathBlock(view: EditorView): void {
  const t = view.state.schema.nodes.math_display;
  if (!t) return;
  // math_display 是 atom 节点，插入空值后 KaTeX 渲染空字符串无可见内容，
  // 用户看不到也不知道要双击编辑。这里插入后自动选中并触发编辑模式。
  const node = t.create();
  const { $from } = view.state.selection;
  const parent = $from.parent;
  let nodePos: number;
  if (parent.type.name === "paragraph" && parent.content.size === 0) {
    const start = $from.before($from.depth);
    view.dispatch(
      view.state.tr
        .replaceWith(start, start + parent.nodeSize, node)
        .scrollIntoView(),
    );
    nodePos = start;
  } else {
    const pos = $from.after($from.depth);
    view.dispatch(view.state.tr.insert(pos, node).scrollIntoView());
    nodePos = pos;
  }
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
  const { from } = view.state.selection;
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
  // 向上走直到 view.dom 的直接子节点（即某个顶层块的 DOM）
  let cur: HTMLElement | null = el;
  while (cur && cur.parentElement !== view.dom) {
    cur = cur.parentElement;
  }
  if (!cur) return null;
  // 用同级兄弟计数得到该块在顶层的孩子索引
  let idx = 0;
  let sib: Element | null = cur;
  while (sib && sib.previousElementSibling) {
    idx++;
    sib = sib.previousElementSibling;
  }
  const doc = view.state.doc;
  if (idx >= doc.childCount) return null;
  let pos = 0;
  for (let i = 0; i < idx; i++) {
    pos += doc.child(i).nodeSize;
  }
  const node = doc.child(idx);
  // 只对 atom 节点走 DOM 路径删除，普通块仍走 selection 路径
  if (!(node.type as unknown as { atom?: boolean }).atom) return null;
  return { pos, node };
}

/**
 * 删除光标所在的块节点（引用/代码块/Mermaid/提示框/元数据/列表子项/公式/TOC/分割线等）。
 *
 * 定位逻辑（按优先级）：
 * 1. NodeSelection：直接拿选中的节点和位置（atom 节点如 frontmatter/toc/hr/math 被点击选中时）
 * 2. DOM 焦点回退：CodeMirror 等子编辑器获得焦点时，selection 可能不是 NodeSelection，
 *    读 document.activeElement 反查所属 atom 顶层块
 * 3. 列表子项（list_item）精准删除：如果光标在 list_item 内，只删除当前 list_item（如果父列表只有这一项则删除父列表）
 * 4. TextSelection：用 $head.before(depth) 找顶层块（depth=1 的父节点）
 *
 * 删除后：
 * - 文档变空时补一个空段落
 * - 光标移到被删块的前一块末尾（或新空段落）
 */
export function deleteCurrentBlock(view: EditorView): void {
  const { state } = view;
  let targetPos = 0;
  let targetNode: Node | null | undefined;

  if (state.selection instanceof NodeSelection) {
    // atom 节点被选中（frontmatter/toc/hr/math_display 等）
    targetPos = state.selection.from;
    targetNode = state.doc.nodeAt(targetPos);
  } else {
    // DOM 焦点回退：frontmatter 的 CodeMirror 获得焦点时，ProseMirror 的
    // selection 可能仍是旧位置（被 cm.focus()/setNodeAttribute 事务冲掉），
    // 此时按 activeElement 反查最准，否则会把旧 selection 指向的块误删
    const active = document.activeElement as HTMLElement | null;
    if (active && view.dom.contains(active)) {
      const hit = atomNodeFromDom(view, active);
      if (hit) {
        targetPos = hit.pos;
        targetNode = hit.node;
      }
    }
    if (targetNode == null) {
      const { $head } = state.selection;
      if ($head.depth === 0) {
        // 光标在文档顶层（极少见），无法定位块
        return;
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
            targetPos = $head.before(listItemDepth - 1);
            targetNode = parentList;
          } catch {
            return;
          }
        } else {
          try {
            targetPos = $head.before(listItemDepth);
            targetNode = $head.node(listItemDepth);
          } catch {
            return;
          }
        }
      } else {
        // before(1) 返回当前所在顶层块的位置
        try {
          targetPos = $head.before(1);
        } catch {
          return;
        }
        targetNode = state.doc.nodeAt(targetPos);
      }
    }
  }

  if (!targetNode) return;
  const end = targetPos + targetNode.nodeSize;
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
    const target = Math.max(0, targetPos - 1);
    const safe = Math.max(0, Math.min(target, tr.doc.content.size));
    try {
      // TextSelection.near 会找 safe 附近最近的有效文本位置（向后或向前）
      tr = tr.setSelection(TextSelection.near(tr.doc.resolve(safe), -1));
    } catch {
      // 忽略无效位置，光标留在文档开头
    }
  }
  view.dispatch(tr.scrollIntoView());
  view.focus();
}
