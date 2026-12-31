// 任务列表项 NodeView 与交互（issue #496）
//
// 背景：@milkdown/preset-gfm 的 extendListItemSchemaForTask 只给 list_item 增加 checked
// 属性，并在 toDOM 输出 data-item-type="task" / data-checked 的 <li>——不生成真实复选框，
// 也不绑定切换交互，于是 `- [x]` / `- [ ]` 在富文本视图里退化成普通列表。
//
// 本文件为任务项（checked 为布尔）提供 NodeView 与键盘交互：
// - 渲染真实的 <button role="checkbox" aria-checked>，而不是 <input type="checkbox">：
//   第三方 Typora 主题普遍用 `#write input[type=checkbox]` 隐藏原生 input 再自行绘制
//   （drake / lapis 实测），原生 input 会被主题改写藏掉；button + role=checkbox 既有
//   完整语义（aria-checked、原生 Space/Enter 激活），又不会被主题规则误伤。
// - 点击/键盘切换只改 node.attrs.checked：nodeSize 与位置不变，选区不受影响；
//   docChanged 走既有 markdownPublisher → 自动保存链路，序列化仍由 GFM 扩展输出
//   `- [x]` / `- [ ]`（markdown-serialize.ts 的 #284/#286 规整逻辑不变）。
// - mousedown 阻止默认行为与冒泡（同 mermaid-view 工具栏按钮的既有约定），点击复选框
//   不把焦点/选区从编辑器文本上抢走；Tab 聚焦后 Space/Enter 由按钮原生激活。
// - Enter 切分：拆分出的新任务项一律 checked=false（上游 splitListItem 会复制原项的
//   checked，勾选项后按 Enter 会得到一条「已完成」的空待办）；普通列表项仍走默认命令。
// - DOM：li 保持 display:list-item（CSS 不改成 grid/flex），让 UA list-item 计数器对
//   全部 li 连续自增——混合有序列表里普通项与任务项共用同一序号序列；行内容器
//   .task-item-row 排「复选框 + 正文」；有序任务列表的可见序号由 CSS 用 li::before
//   取 attr(data-label) 画在 gutter 左列（隐藏 UA marker，与普通项同列同序）。
// - 只读态：view.setProps({ editable }) 不会触发 NodeView.update，由配套插件在
//   view 更新时把 disabled 同步到所有已挂载的复选框。

import { $view } from "@milkdown/kit/utils";
import { listItemSchema } from "@milkdown/kit/preset/commonmark";
import type { Node as PMNode } from "@milkdown/kit/prose/model";
import { Plugin, PluginKey } from "@milkdown/kit/prose/state";
import type { EditorState, Transaction } from "@milkdown/kit/prose/state";
import { splitListItem } from "@milkdown/kit/prose/schema-list";
import type {
  EditorView as PMView,
  NodeView,
  NodeViewConstructor,
  ViewMutationRecord,
} from "@milkdown/kit/prose/view";
import { createSvgIcon } from "../icon-dom";

/** 复选框的可访问名称：取列表项首块文本（不把嵌套子列表读进来），空任务回退「任务项」 */
export function taskItemAccessibleName(node: PMNode): string {
  const first = node.firstChild;
  const raw = first && first.isTextblock ? first.textContent : node.textContent;
  const text = raw.replace(/\s+/g, " ").trim();
  return text || "任务项";
}

/** 任务项的 data-* 镜像（与 Milkdown 默认 toDOM 同名字段，Typora 主题映射选择器继续可用） */
function syncTaskAttrs(dom: HTMLElement, node: PMNode): void {
  const checked = node.attrs.checked === true;
  dom.dataset.itemType = "task";
  dom.dataset.label = String(node.attrs.label ?? "");
  dom.dataset.listType = String(node.attrs.listType ?? "bullet");
  dom.dataset.spread = String(node.attrs.spread ?? true);
  dom.dataset.checked = String(checked);
}

/** 每个 EditorView 已挂载的任务项视图（editable 变化时由插件统一同步 disabled） */
const taskViewsByEditor = new WeakMap<PMView, Set<TaskItemNodeView>>();

function registerTaskView(view: PMView, item: TaskItemNodeView): void {
  let set = taskViewsByEditor.get(view);
  if (!set) {
    set = new Set();
    taskViewsByEditor.set(view, set);
  }
  set.add(item);
}

function unregisterTaskView(view: PMView, item: TaskItemNodeView): void {
  taskViewsByEditor.get(view)?.delete(item);
}

/**
 * 任务列表项的 ProseMirror NodeView。
 *
 * DOM 结构：
 *   <li class="task-item" data-item-type="task" data-checked=…>
 *     <div class="task-item-row">
 *       <button class="task-checkbox" role="checkbox" aria-checked=… aria-label=…>
 *         <span class="task-checkbox-box"><svg …/></span>
 *       </button>
 *       <div class="task-item-body">…ProseMirror 子节点…</div>
 *     </div>
 *   </li>
 *
 * 有序任务项：li 保持 list-item 以维持 UA 计数器；有序任务列表的可见序号由 App.css
 * 用 li::before 取 attr(data-label) 画在 gutter 左列（隐藏 UA marker），DOM 不自带序号元素。
 */
export class TaskItemNodeView implements NodeView {
  dom: HTMLLIElement;
  contentDOM: HTMLDivElement;
  private node: PMNode;
  private view: PMView;
  private getPos: () => number | undefined;
  private checkbox: HTMLButtonElement;
  private row: HTMLDivElement;

  constructor(node: PMNode, view: PMView, getPos: () => number | undefined) {
    this.node = node;
    this.view = view;
    this.getPos = getPos;

    this.dom = document.createElement("li");
    this.dom.className = "task-item";

    this.row = document.createElement("div");
    this.row.className = "task-item-row";

    this.checkbox = document.createElement("button");
    this.checkbox.type = "button";
    this.checkbox.className = "task-checkbox";
    this.checkbox.setAttribute("role", "checkbox");
    this.checkbox.setAttribute("contenteditable", "false");
    // 显式 tabindex：Tab 可达，焦点环由 :focus-visible 呈现；Space/Enter 原生激活
    this.checkbox.tabIndex = 0;
    // 视觉 18px 的圆角方框 + 勾选图形（复用 icon-data 的 check 几何，currentColor 取 --accent-fg）
    const box = document.createElement("span");
    box.className = "task-checkbox-box";
    box.setAttribute("aria-hidden", "true");
    box.appendChild(createSvgIcon("check", 12));
    this.checkbox.appendChild(box);

    // 既有 NodeView 约定（mermaid-view / code-block-view）：mousedown 阻止默认行为，
    // 不把焦点/选区从编辑器文本上抢走；键盘 Tab 聚焦后按钮仍可 Space/Enter 激活。
    this.checkbox.addEventListener("mousedown", this.onMouseDown);
    this.checkbox.addEventListener("click", this.onClick);

    this.contentDOM = document.createElement("div");
    this.contentDOM.className = "task-item-body";

    this.row.append(this.checkbox, this.contentDOM);
    this.dom.append(this.row);
    registerTaskView(view, this);
    this.sync();
  }

  /** mousedown 阻止默认行为与冒泡：点击复选框不抢编辑器焦点/选区 */
  private onMouseDown = (event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
  };

  private onClick = (event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    this.toggle();
  };

  /**
   * 切换完成状态：只改 checked 属性。节点大小/位置不变，选区不受影响；
   * 走标准 dispatch → docChanged → 既有自动保存链路（可撤销/重做）。
   */
  toggle(): boolean {
    if (!this.view.editable) return false;
    const pos = this.getPos();
    if (pos == null) return false;
    const current = this.view.state.doc.nodeAt(pos);
    if (!current || current.type !== this.node.type) return false;
    const checked = current.attrs.checked === true;
    const tr = this.view.state.tr.setNodeMarkup(pos, undefined, {
      ...current.attrs,
      checked: !checked,
    });
    this.view.dispatch(tr);
    return true;
  }

  /** 把节点状态同步到 DOM（创建与每次 update 共用；不重建 DOM → 切换无闪烁、无布局跳动） */
  private sync(): void {
    const node = this.node;
    const checked = node.attrs.checked === true;
    syncTaskAttrs(this.dom, node);

    this.checkbox.setAttribute("aria-checked", String(checked));
    this.checkbox.setAttribute("aria-label", taskItemAccessibleName(node));
    this.checkbox.title = checked ? "标记为未完成" : "标记为已完成";
    this.syncEditable();
  }

  /**
   * 只读态同步：setProps({ editable }) 不会触发 NodeView.update，
   * 由 taskListItemKeymapPlugin 的 view.update 在 editorView.editable 变化时调用。
   */
  syncEditable(): void {
    this.checkbox.disabled = !this.view.editable;
  }

  update(node: PMNode): boolean {
    if (node.type !== this.node.type) return false;
    // checked 变回 null（如撤销 `[ ] ` 输入规则）：返回 false，让 PM 用默认列表项 DOM 重建
    if (typeof node.attrs.checked !== "boolean") return false;
    this.node = node;
    this.sync();
    return true;
  }

  /** 仅拦截复选框自身的事件：别让 PM 把按钮上的点击/键盘当成文档编辑（Space/Enter 交原生按钮激活） */
  stopEvent(event: Event): boolean {
    const target = event.target as globalThis.Node | null;
    return !!target && this.checkbox.contains(target);
  }

  ignoreMutation(mutation: ViewMutationRecord): boolean {
    // 复选框/li 的属性由本 NodeView 维护，不当作文档内容变更让 PM 重解析
    return !this.contentDOM.contains(mutation.target);
  }

  destroy(): void {
    this.checkbox.removeEventListener("mousedown", this.onMouseDown);
    this.checkbox.removeEventListener("click", this.onClick);
    unregisterTaskView(this.view, this);
  }
}

/** 选区所在（最近的）list_item 任务项深度；非任务项或不在列表项内返回 -1 */
function taskItemDepthAt(state: EditorState): number {
  const { $from } = state.selection;
  for (let d = $from.depth; d > 0; d--) {
    const node = $from.node(d);
    if (node.type.name !== "list_item") continue;
    return typeof node.attrs.checked === "boolean" ? d : -1;
  }
  return -1;
}

/**
 * Enter 切分任务项：沿用 splitListItem 处理段落/嵌套/选区映射，再把**真正新建的**
 * 任务项置为 checked=false（上游会复制原项的 checked，勾选项后按 Enter 会得到已完成项）。
 *
 * 新项定位（段首 / 段中 / 段尾分支不能用切分后的选区：段首切分时选区落在保留正文的
 * 右半项，不是新项；空嵌套末项见下）：
 * - 段首切分（光标在列表项首块开头，含首块为空但项内仍有后续块如嵌套子列表）：split
 *   的布局是左半（原项起点）为新建空壳、右半保留原内容；按 Enter 的直觉即「在上方插入
 *   一个空待办」，右项延续原 checked；
 * - 段中 / 段尾：左半保留原项（位置不变），新项紧随其后；
 * - 空嵌套末项分支（splitListItem 用 createAndFill 生成默认新项并把选区放到新空文本块，
 *   丢了任务属性）：从切分后选区向上找最近 list_item 定位新项（不能假设在原项起点：
 *   内层列表多项 / 内层项多段时拆的是外层项，原起点可能指向保留的原任务项）；真正被拆
 *   的是 `$from.node(-3)` 这一层祖先项——可能是普通项（普通父项下的空嵌套任务末项 /
 *   外层任务 > 中间普通 > 内层任务）：仅当该祖先项是任务项（checked 为布尔）才给新项
 *   设 checked=false 并沿用其 spread/label/listType；普通项保持 splitListItem 默认的
 *   checked=null，不得被任务化；label/listType 由 syncListOrderPlugin 按新父列表类型
 *   补齐（bullet 保持默认 / ordered 改 ordered 并重排）；空嵌套非末项时 splitListItem
 *   返回 false，交回默认命令链（行为不变）。
 * 普通列表项（checked 非布尔）返回 false，交回默认命令链，行为不变。
 */
export function splitTaskItem(
  state: EditorState,
  dispatch?: (tr: Transaction) => void,
): boolean {
  const depth = taskItemDepthAt(state);
  if (depth < 0) return false;
  const { $from } = state.selection;
  const original = $from.node(depth);
  // 光标在列表项首块的开头：拆出的空项在前（itemStart），保留原内容的项在后。
  // 首块为空但项内仍有后续块（如嵌套子列表）也成立：split 布局同样是左半新建空壳、
  // 右半保留后续内容（此时若落进 else 分支会把左右半的角色弄反）。
  const splitAtItemStart =
    $from.parent.isTextblock && $from.parentOffset === 0 && $from.index(depth) === 0;
  // 与 splitListItem 的空块分支同条件：空文本块位于列表项内容末尾，且是嵌套列表的末项
  // （顶层空项或空嵌套非末项会被 splitListItem 拒绝，返回 false 交回默认命令链）
  const emptyNestedSplit =
    $from.parent.isTextblock &&
    $from.parent.content.size === 0 &&
    $from.node(-1).childCount === $from.indexAfter(-1) &&
    $from.depth > 3 &&
    $from.node(-3).type === original.type &&
    $from.index(-2) === $from.node(-2).childCount - 1;

  const holder: { tr: Transaction | null } = { tr: null };
  const handled = splitListItem(original.type)(state, (tr) => {
    holder.tr = tr;
  });
  if (!handled) return false;
  if (!dispatch) return true;
  const splitTr = holder.tr;
  if (!splitTr) return false;

  // 原列表项起点（切分点在项内，起点位置不变）：段首时该位置是新建空项；段中 / 段尾分支
  // 该位置是保留的原项，新项在其后（= nodeAt(itemStart).nodeSize 之后）；空嵌套末项见上
  const itemStart = $from.before(depth);
  let newItemPos: number;
  if (emptyNestedSplit) {
    // createAndFill 分支会把选区放到新建的空文本块：从选区向上找最近 list_item 即新项。
    // 不能假设新项在 itemStart：内层列表有多个子项或内层项有多段时 splitListItem 实际拆的
    // 是 node(-3) 这一层祖先项，新项可能落在别处，itemStart 甚至会指向保留下来的原任务项。
    const $new = splitTr.selection.$from;
    let d = $new.depth;
    while (d > 0 && $new.node(d).type.name !== "list_item") d--;
    if (d <= 0) {
      dispatch(splitTr);
      return true;
    }
    newItemPos = $new.before(d);
  } else if (splitAtItemStart) {
    newItemPos = itemStart;
  } else {
    const kept = splitTr.doc.nodeAt(itemStart);
    if (!kept || kept.type.name !== "list_item") {
      // 结构不符合预期：不动属性，保持 splitListItem 原结果（不猜、不越界写）
      dispatch(splitTr);
      return true;
    }
    newItemPos = itemStart + kept.nodeSize;
  }
  const newItem = splitTr.doc.nodeAt(newItemPos);
  if (newItem && newItem.type.name === "list_item") {
    if (emptyNestedSplit) {
      // 真正被拆的是 node(-3) 祖先项：只有它本身是任务项时才给新项补任务属性；
      // 普通项（checked=null）保持 createAndFill 默认结果，不得被转成任务项
      const splitTarget = $from.node(-3);
      if (typeof splitTarget.attrs.checked === "boolean") {
        splitTr.setNodeMarkup(newItemPos, undefined, {
          ...newItem.attrs,
          label: splitTarget.attrs.label,
          listType: splitTarget.attrs.listType,
          spread: splitTarget.attrs.spread,
          checked: false,
        });
      }
    } else if (newItem.attrs.checked !== false) {
      splitTr.setNodeMarkup(newItemPos, undefined, {
        ...newItem.attrs,
        label: original.attrs.label,
        listType: original.attrs.listType,
        spread: original.attrs.spread,
        checked: false,
      });
    }
  }

  dispatch(splitTr);
  return true;
}

export const taskListItemPluginKey = new PluginKey("inkling-task-list-item");
/** 有序任务列表的序号列位宽档位（1..6 位封顶，含 label 字符数下界），CSS 据此选 --list-gutter 档位 */
export const ORDINAL_DIGITS_ATTR = "data-ordinal-digits";
const ORDINAL_DIGITS_MAX = 6;

/**
 * 把档位写到 ol 的 data-ordinal-digits（null 表示移除）。
 * ol 是默认 NodeViewDesc 且带 contentDOM，ProseMirror 不会忽略它的属性变更：MutationObserver
 * 收到后 registerMutation 返回整段 ol 范围 → markDirty → readDOMChange；即使内容解析无差异
 * 不 dispatch 文档事务，随后仍会因 docView.dirty 走 view.updateState(view.state) 重建 ol DOM，
 * 重打标再次写属性 → 死循环（实测重开标签页卡死）。因此写属性必须避开 PM 的 MutationObserver，
 * 与 PM 自身改 draggable / contentEditable 的做法一致：stop → 写 → start（同步成对）。
 */
function applyOrdinalDigits(view: PMView, el: HTMLElement, value: string | null): void {
  if (el.getAttribute(ORDINAL_DIGITS_ATTR) === value) return;
  const observer = (view as unknown as { domObserver?: { stop: () => void; start: () => void } })
    .domObserver;
  observer?.stop();
  try {
    if (value === null) el.removeAttribute(ORDINAL_DIGITS_ATTR);
    else el.setAttribute(ORDINAL_DIGITS_ATTR, value);
  } finally {
    observer?.start();
  }
}

interface ChangedRange {
  from: number;
  to: number;
}
interface OrdinalSyncState {
  /** 最近一次文档变更事务影响的新文档坐标范围；null = 初始化 / 需全量同步 */
  ranges: ChangedRange[] | null;
  /**
   * ranges 计算前的基准文档（变更链起点之前的文档）：view 侧要求它等于上次同步的 lastDoc，
   * 否则说明有事务绕过 view.update 被合并应用（范围只覆盖最后一条事务）→ 退回全量
   */
  baseDoc: PMNode | null;
}
/** 增量事务步数上限：超过后（如长列表重排 label 的批量 setNodeMarkup）直接退回全量，避免范围映射 O(S²) */
const MAX_INCREMENTAL_STEPS = 64;

function mergeRanges(ranges: ChangedRange[]): ChangedRange[] {
  if (ranges.length <= 1) return ranges;
  const sorted = [...ranges].sort((a, b) => a.from - b.from || a.to - b.to);
  const merged: ChangedRange[] = [];
  for (const r of sorted) {
    const last = merged[merged.length - 1];
    if (last && r.from <= last.to) {
      if (r.to > last.to) last.to = r.to;
    } else {
      merged.push({ from: r.from, to: r.to });
    }
  }
  return merged;
}

/**
 * 计算有序列表的档位值（null = 不含任务项，应移除旧属性）：
 * 序号列宽（CSS）无法按 attr(data-label) 的长度算，纯 CSS 只能按项数 / start 属性猜
 * （start≥1000 的短列表就会被给成 3 位列宽，4 位 label 压到复选框）；这里按
 * max(已同步 label 数值, order + 子项数 - 1, 1) 的十进制位数计算，并取已同步 label 去掉
 * 末尾句点后的字符数作下界（兼容前导零 / 负号等非规范 label 的实际渲染宽度），1..6 位封顶。
 * 只处理直接子项里含任务项的有序列表（与 CSS `ol:has(> li.task-item)` 同口径）。
 */
function ordinalDigitsValue(node: PMNode): string | null {
  let hasTask = false;
  let maxLabelNumber = 0;
  let maxLabelChars = 0;
  node.forEach((child) => {
    if (child.type.name !== "list_item") return;
    if (typeof child.attrs.checked === "boolean") hasTask = true;
    const label = child.attrs.label == null ? "" : String(child.attrs.label);
    if (!label) return;
    // 已同步的 label（如 "1000."）：数值决定位数；去点后的字符数兜底前导零 / 负号
    const body = label.replace(/\.$/, "");
    const n = parseInt(body, 10);
    if (Number.isFinite(n) && n > maxLabelNumber) maxLabelNumber = n;
    if (body.length > maxLabelChars) maxLabelChars = body.length;
  });
  if (!hasTask) return null;
  const order = typeof node.attrs.order === "number" ? node.attrs.order : 1;
  // label 尚未同步时用 order + 子项数 - 1（最后一项序号）兜底，与 syncListOrderPlugin 同值
  const upper = order + node.childCount - 1;
  const digits = Math.max(
    String(Math.max(maxLabelNumber, upper, 1)).length,
    maxLabelChars,
    1,
  );
  return String(Math.min(digits, ORDINAL_DIGITS_MAX));
}

/** 对单个有序列表（当前文档坐标 pos）重算并写档位，维护已打标元素集合 */
function syncOrdinalListAt(
  view: PMView,
  pos: number,
  node: PMNode,
  tagged: Set<HTMLElement>,
): void {
  const el = view.nodeDOM(pos);
  if (!(el instanceof HTMLElement)) return;
  const value = ordinalDigitsValue(node);
  applyOrdinalDigits(view, el, value);
  if (value === null) tagged.delete(el);
  else tagged.add(el);
}

/**
 * 只遍历与 [from, to] 相交的节点，收集其中有序列表的文档位置。
 * 不用 doc.nodesBetween：Fragment.nodesBetween 从索引 0 逐个累加前置兄弟，文档后部的小
 * 编辑仍要扫过全部前置兄弟（O(文档)）；这里用 doc.resolve(from) 的解析路径 O(1) 定位首个
 * 可能相交的子节点，跳过高位偏移之前的兄弟，只沿与范围相交的分支向下，代价只与范围相关。
 */
function collectOrderedListsInRange(
  doc: PMNode,
  from: number,
  to: number,
  positions: Set<number>,
): void {
  const $from = doc.resolve(from);
  const walk = (node: PMNode, contentStart: number, depth: number): void => {
    const contentEnd = contentStart + node.content.size;
    if (contentStart >= to || contentEnd <= from) return;
    let index = 0;
    let childPos = contentStart;
    if (from > contentStart) {
      // from 位于本节点内容内部（或子节点边界上）：从 $from 路径取首个可能相交的子节点；
      // depth 与 $from 路径不匹配属于异常情况，保留 index=0 / childPos=contentStart 保守遍历
      if ($from.depth > depth) {
        index = $from.index(depth);
        childPos = $from.before(depth + 1);
      } else if ($from.depth === depth) {
        index = $from.index(depth);
        childPos = $from.pos;
      }
    }
    for (let i = index; i < node.childCount && childPos < to; i++) {
      const child = node.child(i);
      const childEnd = childPos + child.nodeSize;
      if (childEnd > from) {
        if (child.type.name === "ordered_list") positions.add(childPos);
        if (child.content.size > 0) walk(child, childPos + 1, depth + 1);
      }
      childPos = childEnd;
    }
  };
  walk(doc, 0, 0);
}

/**
 * 收集本次事务影响到的有序列表位置（新文档坐标）：
 * - 变更范围内部 / 边界上的有序列表（新建、替换、移动列表）；
 * - 变更点所在或所指向的有序列表祖先（插入 / 删除列表项；属性变更如 setNodeAttribute 的 checked / order）。
 */
function collectAffectedOrderedListPositions(doc: PMNode, ranges: ChangedRange[]): number[] {
  const positions = new Set<number>();
  const max = doc.content.size;
  const addAt = (pos: number) => {
    const clamped = Math.max(0, Math.min(pos, max));
    const $pos = doc.resolve(clamped);
    if ($pos.nodeAfter && $pos.nodeAfter.type.name === "ordered_list") positions.add(clamped);
    for (let d = $pos.depth; d > 0; d--) {
      if ($pos.node(d).type.name === "ordered_list") positions.add($pos.before(d));
    }
  };
  for (const { from, to } of mergeRanges(ranges)) {
    const start = Math.max(0, Math.min(from, max));
    const end = Math.max(start, Math.min(to, max));
    addAt(start);
    addAt(end);
    collectOrderedListsInRange(doc, start, end, positions);
  }
  return Array.from(positions).sort((a, b) => a - b);
}

/** 全量刷新（初始化 / redraw 重建 DOM / 外部换文档时）：遍历整篇文档找有序列表 */
function syncAllOrdinalDigits(view: PMView): Set<HTMLElement> {
  const tagged = new Set<HTMLElement>();
  view.state.doc.descendants((node, pos) => {
    if (node.type.name === "ordered_list") syncOrdinalListAt(view, pos, node, tagged);
    return true;
  });
  return tagged;
}

/**
 * 任务列表配套插件（须在 prosePluginsCtx 中位于 keymap 之前，才能先于默认 Enter 生效）：
 * - handleKeyDown：Enter 在任务项内走 splitTaskItem（新项未勾选）；只读态直接放行；
 * - state：记录每个文档事务影响到的范围（新文档坐标），供 view.update 只重算受影响的有序列表；
 * - view.update：editorView.editable 变化时立即同步全部任务复选框的 disabled；
 *   文档变化时只重算本次事务影响到的有序列表（代价 O(变更范围) + O(已打标列表数)，不做全文档扫描）；
 *   初始化 / redraw 重建 / 已打标 ol 失联 / 外部换文档 / 合并应用事务时退回全量刷新。
 */
export function taskListItemKeymapPlugin(): Plugin {
  return new Plugin({
    key: taskListItemPluginKey,
    state: {
      init: (_config: unknown): OrdinalSyncState => ({ ranges: null, baseDoc: null }),
      apply: (
        tr: Transaction,
        value: OrdinalSyncState,
        oldState: EditorState,
      ): OrdinalSyncState => {
        // 无文档变更（选区/仅 meta 等，含 appendTransaction 追加的空事务）：保留上一次记录的
        // ranges；若后续追加事务在此之上改文档，其 baseDoc 仍早于当前 lastDoc → 校验不通过走全量
        if (!tr.docChanged) return value;
        const appended = tr.getMeta("appendedTransaction");
        // baseDoc = 变更链起点之前的文档：根事务取 oldState.doc，同批追加事务继承链起点的基准；
        // 绕过 view.update 合并应用多条事务时 baseDoc !== lastDoc → 校验失败退回全量
        const baseDoc: PMNode | null = appended ? value.baseDoc : oldState.doc;
        // 步数过多（如长列表重排 label 的批量 setNodeMarkup → ReplaceAroundStep）：直接全量，避免逐 step 映射的 O(S²)
        if (tr.steps.length > MAX_INCREMENTAL_STEPS) return { ranges: null, baseDoc };
        const local: ChangedRange[] = [];
        for (let i = 0; i < tr.steps.length; i++) {
          const step = tr.steps[i];
          const toFinal = tr.mapping.slice(i + 1);
          let hasMappedRange = false;
          step.getMap().forEach((_oldStart, _oldEnd, newStart, newEnd) => {
            hasMappedRange = true;
            local.push({
              from: toFinal.map(newStart, -1),
              to: toFinal.map(newEnd, 1),
            });
          });
          if (!hasMappedRange) {
            // AttrStep（tr.setNodeAttribute 产生的 checked / order / label 等属性）的 getMap() 是
            // StepMap.empty，不改位置映射；直接用其 pos 补目标位置。checkbox 切换与重排 label 走
            // setNodeMarkup 生成 ReplaceAroundStep（getMap 非空，走上面的分支）；纯 mark 步骤
            // 不影响档位相关属性，跳过
            const attrStep = step as unknown as { pos?: unknown; attr?: unknown };
            if (typeof attrStep.pos === "number" && typeof attrStep.attr === "string") {
              local.push({
                from: toFinal.map(attrStep.pos, -1),
                to: toFinal.map(attrStep.pos, 1),
              });
            }
          }
        }
        // appendTransaction 追加的事务属于同一次 dispatch：把前序 ranges 映射到新文档后合并，
        // 避免丢失根事务里的变更（如插入/删除列表项）；前序 ranges 为 null 时保持 null（全量）
        let ranges: ChangedRange[] | null = local;
        if (appended) {
          if (value.ranges === null) {
            ranges = null;
          } else if (value.ranges) {
            const prior = value.ranges.map(({ from, to }) => ({
              from: tr.mapping.map(from, -1),
              to: tr.mapping.map(to, 1),
            }));
            ranges = [...prior, ...local];
          }
        }
        return { ranges, baseDoc };
      },
    },
    props: {
      handleKeyDown(view, event) {
        // 只读态（view.editable=false）不得切分/改文档：PROSEMIRROR 的 keydown 入口在不同
        // 版本/路径下不一定都先判 editable，这里显式守一道（Codex P2）
        if (!view.editable) return false;
        if (event.key !== "Enter") return false;
        if (event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return false;
        if (event.isComposing || event.keyCode === 229) return false;
        return splitTaskItem(view.state, (tr) => view.dispatch(tr));
      },
    },
    view(editorView) {
      let editable = editorView.editable;
      let lastDoc: PMNode | null = null;
      let tagged = new Set<HTMLElement>();
      const syncDocState = (view: PMView) => {
        const docChanged = view.state.doc !== lastDoc;
        // redraw（如启动时的 props/插件更新）会在 doc 不变的情况下重建 ol DOM，
        // 之前打上的 data-ordinal-digits 随之丢失 → 已打标元素不在当前编辑器 DOM 时也要重打
        let domRebuilt = false;
        for (const el of tagged) {
          if (!view.dom.contains(el)) {
            domRebuilt = true;
            break;
          }
        }
        if (!docChanged && !domRebuilt) return;
        const meta = taskListItemPluginKey.getState(view.state) as OrdinalSyncState | undefined;
        // 增量：只重算本次事务影响到的有序列表（代价 O(变更范围) + O(已打标列表数)）；
        // 初始化 / redraw / 外部换文档（新 EditorState 的 plugin state 初始 ranges=null）/
        // 绕过 view.update 合并应用事务（meta.baseDoc !== lastDoc）/ 旧打标元素失联时退回全量
        if (docChanged && !domRebuilt && meta && meta.ranges && meta.baseDoc === lastDoc) {
          // domRebuilt 为 false 已保证 tagged 中元素全部仍挂在当前编辑器 DOM 上，可原地维护
          for (const pos of collectAffectedOrderedListPositions(view.state.doc, meta.ranges)) {
            const node = view.state.doc.nodeAt(pos);
            if (node && node.type.name === "ordered_list") {
              syncOrdinalListAt(view, pos, node, tagged);
            }
          }
          lastDoc = view.state.doc;
          return;
        }
        // 先算完再提交状态：同步抛错时下次 update 仍会重试，不会静默丢档位
        const next = syncAllOrdinalDigits(view);
        tagged = next;
        lastDoc = view.state.doc;
      };
      syncDocState(editorView);
      return {
        update(view) {
          if (view.editable !== editable) {
            editable = view.editable;
            const set = taskViewsByEditor.get(view);
            if (set) for (const item of set) item.syncEditable();
          }
          syncDocState(view);
        },
        destroy() {
          taskViewsByEditor.delete(editorView);
        },
      };
    },
  });
}

/**
 * 任务列表项视图插件：只接管任务项（checked 为布尔）。
 * 普通列表项返回 null，由 ProseMirror 回退到 schema.toDOM 的默认渲染（DOM 结构不变）。
 * 注：NodeViewConstructor 类型签名不允许 null，但 ProseMirror 运行时按 falsy spec
 * 回退默认渲染（prosemirror-view NodeViewDesc.create：`let spec = custom && custom(...)`）。
 */
export const taskListItemView = $view(listItemSchema.node, () =>
  ((node: PMNode, view: PMView, getPos: () => number | undefined) => {
    if (typeof node.attrs.checked !== "boolean") return null;
    return new TaskItemNodeView(node, view, getPos);
  }) as unknown as NodeViewConstructor,
);
