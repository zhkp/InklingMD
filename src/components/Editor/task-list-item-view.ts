// 任务列表项 NodeView（issue #496）
//
// 背景：@milkdown/preset-gfm 的 extendListItemSchemaForTask 只给 list_item 增加 checked
// 属性，并在 toDOM 输出 data-item-type="task" / data-checked 的 <li>——不生成真实复选框，
// 也不绑定切换交互，于是 `- [x]` / `- [ ]` 在富文本视图里退化成普通列表。
//
// 本文件为任务项（checked 为布尔）提供 NodeView：
// - 渲染真实的 <button role="checkbox" aria-checked>，而不是 <input type="checkbox">：
//   第三方 Typora 主题普遍用 `#write input[type=checkbox]` 隐藏原生 input 再自行绘制
//   （drake / lapis 实测），原生 input 会被主题改写藏掉；button + role=checkbox 既有
//   完整语义（aria-checked、原生 Space/Enter 激活），又不会被主题规则误伤。
// - 点击/键盘切换只改 node.attrs.checked：nodeSize 与位置不变，选区不受影响；
//   docChanged 走既有 markdownPublisher → 自动保存链路，序列化仍由 GFM 扩展输出
//   `- [x]` / `- [ ]`（markdown-serialize.ts 的 #284/#286 规整逻辑不变）。
// - mousedown 阻止默认行为与冒泡（同 mermaid-view 工具栏按钮的既有约定），点击复选框
//   不把焦点/选区从编辑器文本上抢走；Tab 聚焦后 Space/Enter 由按钮原生激活。
// - 普通列表项（checked == null）返回 null，交回 ProseMirror 默认渲染，行为与 DOM 不变。

import { $view } from "@milkdown/kit/utils";
import { listItemSchema } from "@milkdown/kit/preset/commonmark";
import type { Node as PMNode } from "@milkdown/kit/prose/model";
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

/**
 * 任务列表项的 ProseMirror NodeView。
 *
 * DOM 结构：
 *   <li class="task-item" data-item-type="task" data-checked=…>
 *     <span class="task-item-ordinal" aria-hidden="true">1.</span>   ← 仅有序任务列表可见
 *     <button class="task-checkbox" role="checkbox" aria-checked=… aria-label=…>
 *       <span class="task-checkbox-box"><svg …/></span>
 *     </button>
 *     <div class="task-item-body">…ProseMirror 子节点…</div>
 *   </li>
 */
export class TaskItemNodeView implements NodeView {
  dom: HTMLLIElement;
  contentDOM: HTMLDivElement;
  private node: PMNode;
  private view: PMView;
  private getPos: () => number | undefined;
  private checkbox: HTMLButtonElement;
  private ordinal: HTMLSpanElement;

  constructor(node: PMNode, view: PMView, getPos: () => number | undefined) {
    this.node = node;
    this.view = view;
    this.getPos = getPos;

    this.dom = document.createElement("li");
    this.dom.className = "task-item";

    // 有序任务列表保留序号（`1. [ ]`）；无序任务项的圆点位置让给复选框
    this.ordinal = document.createElement("span");
    this.ordinal.className = "task-item-ordinal";
    this.ordinal.setAttribute("aria-hidden", "true");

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

    this.dom.append(this.ordinal, this.checkbox, this.contentDOM);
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
    this.checkbox.disabled = !this.view.editable;

    const ordered = node.attrs.listType === "ordered";
    this.ordinal.hidden = !ordered;
    this.ordinal.textContent = ordered ? String(node.attrs.label ?? "") : "";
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
  }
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
