// 任务列表项 NodeView 单测（issue #496）
//
// 覆盖：任务项渲染真实可访问复选框（role=checkbox + aria-checked + aria-label）、
// 点击切换 attrs.checked 并同步回 Markdown（[x] ↔ [ ]）、选区不被抢占、撤销/重做、
// 嵌套与有序任务列表、只读态保护、文本变化后 aria-label 同步（且 DOM 不重建）。
//
// 文档用真实 Milkdown 解析器（commonmark + gfm + taskListItemView + history）构造，
// 与 Editor.tsx 的插件装配同口径，断言面是真实 DOM 与序列化文本。

import { describe, it, expect, afterEach, vi } from "vitest";
import {
  Editor,
  defaultValueCtx,
  editorViewCtx,
  parserCtx,
  prosePluginsCtx,
  rootCtx,
  serializerCtx,
} from "@milkdown/kit/core";
import { commonmark } from "@milkdown/kit/preset/commonmark";
import { gfm } from "@milkdown/kit/preset/gfm";
import { history } from "@milkdown/kit/plugin/history";
import { undo, redo } from "@milkdown/kit/prose/history";
import { Fragment, type Node as PMNode } from "@milkdown/kit/prose/model";
import { TextSelection } from "@milkdown/kit/prose/state";
import type { EditorView } from "@milkdown/kit/prose/view";
import {
  ORDINAL_DIGITS_ATTR,
  splitTaskItem,
  taskItemAccessibleName,
  taskListItemKeymapPlugin,
  taskListItemView,
} from "../../src/components/Editor/task-list-item-view";

interface Harness {
  view: EditorView;
  parse: (markdown: string) => PMNode;
  serialize: (doc: PMNode) => string;
  destroy: () => Promise<void>;
}

const openHarnesses: Harness[] = [];

async function createEditor(markdown: string): Promise<Harness> {
  const host = document.createElement("div");
  document.body.append(host);
  const editor = await Editor.make()
    .config((ctx) => {
      ctx.set(rootCtx, host);
      ctx.set(defaultValueCtx, markdown);
      // 与 Editor.tsx 同口径：Enter 切分任务项 + editable 变化同步（须在默认 keymap 之前）
      ctx.update(prosePluginsCtx, (ps) => [...ps, taskListItemKeymapPlugin()]);
    })
    .use(commonmark)
    .use(gfm)
    .use(taskListItemView)
    .use(history)
    .create();
  const view = editor.action((ctx) => ctx.get(editorViewCtx));
  const parse = editor.action((ctx) => ctx.get(parserCtx));
  const serialize = editor.action((ctx) => ctx.get(serializerCtx));
  const harness: Harness = {
    view,
    parse,
    serialize,
    destroy: async () => {
      await editor.destroy();
      host.remove();
    },
  };
  openHarnesses.push(harness);
  return harness;
}

afterEach(async () => {
  while (openHarnesses.length > 0) {
    await openHarnesses.pop()!.destroy();
  }
});

/** 所有任务项 <li>（按文档顺序） */
function taskItems(view: EditorView): HTMLElement[] {
  return Array.from(view.dom.querySelectorAll<HTMLElement>('li[data-item-type="task"]'));
}

/** 取任务项里的复选框按钮（缺失直接抛错，避免断言静默落空） */
function checkboxOf(li: HTMLElement): HTMLButtonElement {
  const btn = li.querySelector<HTMLButtonElement>('button[role="checkbox"]');
  if (!btn) throw new Error("任务项缺少 button[role=checkbox]");
  return btn;
}

/** 文档中所有 list_item（含 checked 原值）及其起始位置 */
function listItems(view: EditorView): Array<{ node: PMNode; pos: number }> {
  const out: Array<{ node: PMNode; pos: number }> = [];
  view.state.doc.descendants((node, pos) => {
    if (node.type.name === "list_item") out.push({ node, pos });
    return true;
  });
  return out;
}

/** 找到包含指定文本的段落起点（用于把选区放到非零位置） */
function paragraphPos(view: EditorView, text: string): number {
  let found = -1;
  view.state.doc.descendants((node, pos) => {
    if (found >= 0) return false;
    if (node.type.name === "paragraph" && node.textContent === text) found = pos;
    return found < 0;
  });
  if (found < 0) throw new Error(`找不到段落：${text}`);
  return found;
}

describe("任务列表渲染（#496）", () => {
  it("为每个任务项渲染真实复选框：role=checkbox、aria-checked、aria-label 与 data-* 镜像", async () => {
    const { view } = await createEditor("- [x] 订机票\n- [ ] 预约民宿\n- [ ] 更新护照\n");

    const items = taskItems(view);
    expect(items).toHaveLength(3);
    // 不是原生 input（第三方主题会按 input[type=checkbox] 把原生框隐藏掉）
    expect(view.dom.querySelector('input[type="checkbox"]')).toBeNull();

    const states = items.map((li) => ({
      ariaChecked: checkboxOf(li).getAttribute("aria-checked"),
      ariaLabel: checkboxOf(li).getAttribute("aria-label"),
      dataChecked: li.getAttribute("data-checked"),
      title: checkboxOf(li).title,
      bodyText: li.querySelector(".task-item-body")?.textContent,
    }));
    expect(states).toEqual([
      { ariaChecked: "true", ariaLabel: "订机票", dataChecked: "true", title: "标记为未完成", bodyText: "订机票" },
      { ariaChecked: "false", ariaLabel: "预约民宿", dataChecked: "false", title: "标记为已完成", bodyText: "预约民宿" },
      { ariaChecked: "false", ariaLabel: "更新护照", dataChecked: "false", title: "标记为已完成", bodyText: "更新护照" },
    ]);

    // 复选框可键盘激活：原生 button + type=button + 可聚焦 + 不在 contentDOM 里可编辑
    for (const li of items) {
      const btn = checkboxOf(li);
      expect(btn.tagName).toBe("BUTTON");
      expect(btn.type).toBe("button");
      expect(btn.tabIndex).toBe(0);
      expect(btn.disabled).toBe(false);
      expect(btn.getAttribute("contenteditable")).toBe("false");
      // 视觉框与勾选图形存在（不只靠颜色区分完成态）
      expect(btn.querySelector(".task-checkbox-box svg")).not.toBeNull();
    }
  });

  it("普通列表项保持默认渲染：不出现复选框，也不误标 data-item-type", async () => {
    const { view, serialize } = await createEditor("- 普通条目\n- [ ] 任务条目\n");

    const allItems = Array.from(view.dom.querySelectorAll<HTMLElement>("li"));
    expect(allItems).toHaveLength(2);
    const [plain, task] = allItems;
    expect(plain.hasAttribute("data-item-type")).toBe(false);
    expect(plain.querySelector('[role="checkbox"]')).toBeNull();
    expect(plain.textContent).toContain("普通条目");
    expect(task.getAttribute("data-item-type")).toBe("task");
    expect(checkboxOf(task).getAttribute("aria-checked")).toBe("false");

    // 普通项与任务项的序列化形态都不变
    expect(serialize(view.state.doc)).toBe("* 普通条目\n\n* [ ] 任务条目\n");
  });

  it("嵌套任务与有序任务列表同样渲染复选框（可见序号走 li::before 取 data-label，DOM 不含序号元素）", async () => {
    const { view, serialize } = await createEditor(
      "- [ ] 父任务\n  - [x] 子任务\n\n1. [ ] 第一步\n2. [x] 第二步\n",
    );

    const items = taskItems(view);
    expect(items).toHaveLength(4);
    expect(items.map((li) => checkboxOf(li).getAttribute("aria-checked"))).toEqual([
      "false",
      "true",
      "false",
      "true",
    ]);

    // 嵌套：父项 li 内含子任务 li；子项是独立 NodeView 实例
    const [parent, child] = items;
    expect(parent.querySelector("li.task-item")).toBe(child);
    expect(checkboxOf(parent)).not.toBe(checkboxOf(child));

    // 行容器结构：li > .task-item-row > (button.task-checkbox + .task-item-body)
    for (const li of items) {
      const row = li.children[0] as HTMLElement;
      expect(row.classList.contains("task-item-row")).toBe(true);
      expect(row.children[0]).toBe(checkboxOf(li));
      expect(row.children[1].classList.contains("task-item-body")).toBe(true);
    }

    // 有序任务项：DOM 不含序号元素（可见序号由 App.css 的 li::before 取 data-label 绘制，
    // 与普通有序项同列同序）；data-* 镜像保留（序列化与 Typora 主题选择器口径）
    const ordered = items.filter((li) => li.getAttribute("data-list-type") === "ordered");
    expect(ordered).toHaveLength(2);
    expect(ordered.map((li) => li.querySelector(".task-item-ordinal"))).toEqual([null, null]);
    expect(ordered.map((li) => li.getAttribute("data-label"))).toEqual(["1.", "2."]);
    expect(parent.getAttribute("data-list-type")).toBe("bullet");

    // 序列化往返后四个任务项仍在
    const md = serialize(view.state.doc);
    expect(md).toContain("[ ] 父任务");
    expect(md).toContain("[x] 子任务");
    expect(md).toContain("[ ] 第一步");
    expect(md).toContain("[x] 第二步");
  });

  it("空任务项（正文删空）的复选框回退可访问名称「任务项」", async () => {
    const { view } = await createEditor("- [ ] 占位\n");
    const para = paragraphPos(view, "占位");
    view.dispatch(view.state.tr.delete(para + 1, para + 1 + "占位".length));
    const [item] = taskItems(view);
    expect(checkboxOf(item).getAttribute("aria-label")).toBe("任务项");
    // 删空正文不改变任务身份
    expect(checkboxOf(item).getAttribute("aria-checked")).toBe("false");
    expect(item.getAttribute("data-item-type")).toBe("task");
  });
});

describe("切换完成状态（#496）", () => {
  it("点击复选框：attrs.checked、data-checked、aria-checked 同步翻转，序列化 [x] ↔ [ ]，且不抢占选区", async () => {
    const { view, parse, serialize } = await createEditor("- [x] 订机票\n- [ ] 预约民宿\n- [ ] 更新护照\n");

    // 把选区放在第三项文本中间（非零位置），验证点击复选框不改变它
    const thirdPara = paragraphPos(view, "更新护照");
    const selection = TextSelection.create(view.state.doc, thirdPara + 3, thirdPara + 5);
    view.dispatch(view.state.tr.setSelection(selection));
    const before = { anchor: view.state.selection.anchor, head: view.state.selection.head };

    const first = taskItems(view)[0];
    const btn = checkboxOf(first);
    btn.click();

    expect(listItems(view)[0].node.attrs.checked).toBe(false);
    expect(first.getAttribute("data-checked")).toBe("false");
    expect(btn.getAttribute("aria-checked")).toBe("false");
    expect(btn.title).toBe("标记为已完成");
    expect(serialize(view.state.doc)).toBe("* [ ] 订机票\n\n* [ ] 预约民宿\n\n* [ ] 更新护照\n");

    // 选区原样保留（点击复选框没有把光标/选区挪到复选框处）
    expect(view.state.selection.anchor).toBe(before.anchor);
    expect(view.state.selection.head).toBe(before.head);

    // 再次点击恢复勾选
    btn.click();
    expect(listItems(view)[0].node.attrs.checked).toBe(true);
    expect(btn.getAttribute("aria-checked")).toBe("true");
    expect(serialize(view.state.doc)).toBe("* [x] 订机票\n\n* [ ] 预约民宿\n\n* [ ] 更新护照\n");

    // 序列化 → 重新解析：勾选状态保持一致（往返保真）
    const flags: Array<boolean | null> = [];
    parse(serialize(view.state.doc)).descendants((node) => {
      if (node.type.name === "list_item") flags.push(node.attrs.checked);
      return true;
    });
    expect(flags).toEqual([true, false, false]);
  });

  it("嵌套任务只切换被点击的子项，父项不受影响；序列化保持嵌套缩进", async () => {
    const { view, serialize } = await createEditor("- [ ] 父任务\n  - [ ] 子任务\n");
    const [parent, child] = taskItems(view);
    checkboxOf(child).click();

    const items = listItems(view);
    expect(items[0].node.attrs.checked).toBe(false);
    expect(items[1].node.attrs.checked).toBe(true);
    expect(checkboxOf(parent).getAttribute("aria-checked")).toBe("false");
    expect(checkboxOf(child).getAttribute("aria-checked")).toBe("true");
    expect(serialize(view.state.doc)).toBe("* [ ] 父任务\n  * [x] 子任务\n");
  });

  it("切换可撤销/重做：撤销恢复 checked 且 aria-checked 同步回滚", async () => {
    const { view } = await createEditor("- [x] 订机票\n");
    const [li] = taskItems(view);
    const btn = checkboxOf(li);

    btn.click();
    expect(btn.getAttribute("aria-checked")).toBe("false");

    expect(undo(view.state, view.dispatch)).toBe(true);
    expect(listItems(view)[0].node.attrs.checked).toBe(true);
    expect(buttonOf(view).getAttribute("aria-checked")).toBe("true");

    expect(redo(view.state, view.dispatch)).toBe(true);
    expect(listItems(view)[0].node.attrs.checked).toBe(false);
    expect(buttonOf(view).getAttribute("aria-checked")).toBe("false");
  });

  it("只读态：setProps({ editable:false }) 无文档变更也立即 disabled，点击无效；恢复可编辑后立即可用", async () => {
    const { view, serialize } = await createEditor("- [ ] 预约民宿\n");
    const [li] = taskItems(view);
    const btn = checkboxOf(li);
    expect(btn.disabled).toBe(false);

    // 不产生任何文档变更：disabled 必须立即同步（不能等下一次 update(node)）
    view.setProps({ editable: () => false });
    expect(btn.disabled).toBe(true);
    btn.click();
    expect(listItems(view)[0].node.attrs.checked).toBe(false);
    expect(btn.getAttribute("aria-checked")).toBe("false");
    expect(serialize(view.state.doc)).toBe("* [ ] 预约民宿\n");

    // 恢复可编辑：立即恢复可用，点击重新生效
    view.setProps({ editable: () => true });
    expect(btn.disabled).toBe(false);
    btn.click();
    expect(listItems(view)[0].node.attrs.checked).toBe(true);
    expect(btn.getAttribute("aria-checked")).toBe("true");
  });
});

/** 在编辑器根节点派发真实 Enter keydown（走 PM editHandlers → 插件 handleKeyDown 链路） */
function pressEnter(view: EditorView): void {
  view.dom.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
  );
}

/** 把光标放到指定段落的末尾 */
function cursorToParagraphEnd(view: EditorView, text: string): void {
  const para = paragraphPos(view, text);
  const end = para + 1 + text.length;
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, end)));
}

describe("Enter 切分任务项（#496 评审 1）", () => {
  it("已完成项末尾按 Enter：新项 checked=false，原项保持已完成，序列化为 [ ]", async () => {
    const { view, serialize } = await createEditor("- [x] 已完成项\n");
    cursorToParagraphEnd(view, "已完成项");

    pressEnter(view);

    const items = listItems(view);
    expect(items).toHaveLength(2);
    expect(items[0].node.attrs.checked).toBe(true);
    expect(items[1].node.attrs.checked).toBe(false);
    expect(items[0].node.textContent).toBe("已完成项");
    expect(items[1].node.textContent).toBe("");

    // DOM：两项都是任务项，新项渲染为未勾选复选框
    const lis = taskItems(view);
    expect(lis).toHaveLength(2);
    expect(checkboxOf(lis[1]).getAttribute("aria-checked")).toBe("false");

    const md = serialize(view.state.doc);
    expect(md).toContain("[x] 已完成项");
    expect(md).toMatch(/\* \[ \]/);
    expect(md).not.toMatch(/\* \[x\]\s*\n/);
  });

  it("光标在已完成项中间按 Enter：前段保持已完成，后段（新项）未完成", async () => {
    const { view, serialize } = await createEditor("- [x] 已完成项\n");
    const para = paragraphPos(view, "已完成项");
    // 「已完|成项」：光标在已完之后
    view.dispatch(
      view.state.tr.setSelection(TextSelection.create(view.state.doc, para + 1 + 2)),
    );

    pressEnter(view);

    const items = listItems(view);
    expect(items).toHaveLength(2);
    expect(items[0].node.attrs.checked).toBe(true);
    expect(items[0].node.textContent).toBe("已完");
    expect(items[1].node.attrs.checked).toBe(false);
    expect(items[1].node.textContent).toBe("成项");

    const md = serialize(view.state.doc);
    expect(md).toContain("[x] 已完");
    expect(md).toContain("[ ] 成项");
  });

  it("嵌套任务项内按 Enter：新项为同级未完成任务项，父项与原项不变", async () => {
    const { view, serialize } = await createEditor("- [ ] 父任务\n  - [x] 子任务\n");
    cursorToParagraphEnd(view, "子任务");

    pressEnter(view);

    const items = listItems(view);
    expect(items.map((it) => it.node.attrs.checked)).toEqual([false, true, false]);
    expect(items[1].node.textContent).toBe("子任务");
    expect(items[2].node.type.name).toBe("list_item");
    // 新项与原子项同级（同属内层 bullet_list，位于父任务项内部）
    expect(view.state.doc.resolve(items[2].pos).parent.type.name).toBe("bullet_list");
    expect(items[2].pos).toBeGreaterThan(items[0].pos);
    const lis = taskItems(view);
    expect(lis).toHaveLength(3);
    expect(lis[0].querySelectorAll("li.task-item")).toHaveLength(2);
    expect(checkboxOf(lis[2]).getAttribute("aria-checked")).toBe("false");

    const md = serialize(view.state.doc);
    expect(md).toContain("[ ] 父任务");
    expect(md).toContain("[x] 子任务");
    // 新切出的空任务项：序列化为未勾选任务项（写盘前由 normalizeListPlaceholders 规整空段落）
    expect(md).toMatch(/\n\s*\* \[ \]/);
  });

  it("已完成项段首按 Enter：在它上方新建未勾选空项，原项文字与勾选不变（评审 2）", async () => {
    const { view, serialize } = await createEditor("- [x] 任务一\n- [ ] 任务二\n");
    // 光标放到「任务一」段首
    const para = paragraphPos(view, "任务一");
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, para + 1)));

    pressEnter(view);

    const items = listItems(view);
    expect(items).toHaveLength(3);
    // 新空项在上且未勾选；原项（任务一）保留正文与 checked=true
    expect(items[0].node.attrs.checked).toBe(false);
    expect(items[0].node.textContent).toBe("");
    expect(items[1].node.attrs.checked).toBe(true);
    expect(items[1].node.textContent).toBe("任务一");
    expect(items[2].node.attrs.checked).toBe(false);
    expect(items[2].node.textContent).toBe("任务二");

    // DOM：同样是三个任务项，顺序与勾选态一致
    const lis = taskItems(view);
    expect(lis).toHaveLength(3);
    expect(lis.map((li) => checkboxOf(li).getAttribute("aria-checked"))).toEqual([
      "false",
      "true",
      "false",
    ]);
    expect(lis[0].querySelector(".task-item-body")?.textContent).toBe("");
    expect(lis[1].querySelector(".task-item-body")?.textContent).toBe("任务一");

    const md = serialize(view.state.doc);
    expect(md).toContain("[x] 任务一");
    // 新空项在上（未勾选）——不会被序列化成已完成
    expect(md).toMatch(/^\* \[ \]/m);
  });

  it("有序已完成项段首按 Enter：新空项在上未勾选，原项保留 [x] 且序号连续重排 1./2./3.", async () => {
    const { view, serialize } = await createEditor("1. [x] 第一项\n2. [ ] 第二项\n");
    const para = paragraphPos(view, "第一项");
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, para + 1)));

    pressEnter(view);

    const items = listItems(view);
    expect(items).toHaveLength(3);
    expect(items.map((it) => it.node.attrs.checked)).toEqual([false, true, false]);
    expect(items.map((it) => it.node.textContent)).toEqual(["", "第一项", "第二项"]);
    // 序号连续重排（Milkdown syncListOrderPlugin 更新 label）
    expect(items.map((it) => it.node.attrs.label)).toEqual(["1.", "2.", "3."]);

    const lis = taskItems(view);
    expect(lis.map((li) => li.getAttribute("data-label"))).toEqual(["1.", "2.", "3."]);
    expect(lis.map((li) => checkboxOf(li).getAttribute("aria-checked"))).toEqual([
      "false",
      "true",
      "false",
    ]);

    const md = serialize(view.state.doc);
    expect(md).toContain("2. [x] 第一项");
    expect(md).toContain("3. [ ] 第二项");
    expect(md).toMatch(/^1\. \[ \]/m);
  });

  it("普通列表项按 Enter 行为不变：新项仍是普通列表项（无复选框、checked=null）", async () => {
    const { view, serialize } = await createEditor("- 普通项\n");
    cursorToParagraphEnd(view, "普通项");

    pressEnter(view);

    const items = listItems(view);
    expect(items).toHaveLength(2);
    expect(items.map((it) => it.node.attrs.checked)).toEqual([null, null]);
    expect(taskItems(view)).toHaveLength(0);
    expect(view.dom.querySelectorAll("li")).toHaveLength(2);
    expect(view.dom.querySelector('button[role="checkbox"]')).toBeNull();
    expect(serialize(view.state.doc)).toContain("普通项");
  });

  it("只读态（view.editable=false）按 Enter 不切分、不改文档；恢复可编辑后 Enter 正常切分", async () => {
    const { view, serialize } = await createEditor("- [x] 已完成项\n");
    cursorToParagraphEnd(view, "已完成项");
    const before = serialize(view.state.doc);

    // 只读：真实 Enter keydown 走 PM 事件链 → 不得建新项/改 checked/改 doc
    view.setProps({ editable: () => false });
    pressEnter(view);
    expect(listItems(view)).toHaveLength(1);
    expect(serialize(view.state.doc)).toBe(before);

    // 恢复可编辑：Enter 重新生效（新项未勾选）
    view.setProps({ editable: () => true });
    pressEnter(view);
    const items = listItems(view);
    expect(items).toHaveLength(2);
    expect(items[0].node.attrs.checked).toBe(true);
    expect(items[1].node.attrs.checked).toBe(false);
  });

  it("splitTaskItem 的 can() 探测（不传 dispatch）返回 true 且不修改文档；非任务项返回 false", async () => {
    const taskHarness = await createEditor("- [x] 已完成项\n");
    cursorToParagraphEnd(taskHarness.view, "已完成项");
    const before = taskHarness.view.state.doc;
    expect(splitTaskItem(taskHarness.view.state)).toBe(true);
    expect(taskHarness.view.state.doc).toBe(before);
    expect(listItems(taskHarness.view)).toHaveLength(1);

    const plainHarness = await createEditor("- 普通项\n");
    cursorToParagraphEnd(plainHarness.view, "普通项");
    expect(splitTaskItem(plainHarness.view.state)).toBe(false);
  });

  it("空嵌套任务项（末项）按 Enter：新外层项是未勾选任务项，父项保持原勾选", async () => {
    const { view, serialize } = await createEditor("- [x] 父任务\n  - [x] 子任务\n");
    const para = paragraphPos(view, "子任务");
    view.dispatch(view.state.tr.delete(para + 1, para + 1 + "子任务".length));
    const emptyPara = paragraphPos(view, "");
    view.dispatch(
      view.state.tr.setSelection(TextSelection.create(view.state.doc, emptyPara + 1)),
    );

    pressEnter(view);

    const items = listItems(view);
    expect(items).toHaveLength(2);
    expect(items.map((it) => it.node.attrs.checked)).toEqual([true, false]);
    expect(items[0].node.textContent).toBe("父任务");
    expect(items[1].node.textContent).toBe("");
    const lis = taskItems(view);
    expect(lis).toHaveLength(2);
    expect(lis.map((li) => checkboxOf(li).getAttribute("aria-checked"))).toEqual([
      "true",
      "false",
    ]);
    const md = serialize(view.state.doc);
    expect(md).toContain("[x] 父任务");
    expect(md).toMatch(/\* \[ \]/);
  });

  it("空嵌套任务项（内层列表多项的末项）按 Enter：新外层项未勾选，原内层项勾选不变", async () => {
    const { view } = await createEditor("- [ ] 父任务\n  - [ ] 第一子\n  - [x] 子任务\n");
    const para = paragraphPos(view, "子任务");
    view.dispatch(view.state.tr.delete(para + 1, para + 1 + "子任务".length));
    const emptyPara = paragraphPos(view, "");
    view.dispatch(
      view.state.tr.setSelection(TextSelection.create(view.state.doc, emptyPara + 1)),
    );

    pressEnter(view);

    const items = listItems(view);
    const first = items.find((it) => it.node.textContent === "第一子");
    expect(first).toBeDefined();
    expect(first!.node.attrs.checked).toBe(false);
    const newest = items[items.length - 1];
    expect(newest.node.textContent).toBe("");
    expect(newest.node.attrs.checked).toBe(false);
    expect(view.state.doc.resolve(newest.pos).depth).toBe(1);
    const newestLi = taskItems(view).find((li) => li.textContent === "");
    expect(newestLi).toBeDefined();
    expect(checkboxOf(newestLi!).getAttribute("aria-checked")).toBe("false");
  });

  it("空嵌套任务项（内层项多段，空尾段）按 Enter：新外层项未勾选，保留的原任务项仍已完成", async () => {
    const { view } = await createEditor("- [ ] 父任务\n  - [x] 子任务\n\n    续段\n");
    const para = paragraphPos(view, "续段");
    view.dispatch(view.state.tr.delete(para + 1, para + 1 + "续段".length));
    const emptyPara = paragraphPos(view, "");
    view.dispatch(
      view.state.tr.setSelection(TextSelection.create(view.state.doc, emptyPara + 1)),
    );

    pressEnter(view);

    const items = listItems(view);
    const kept = items.find((it) => it.node.textContent.startsWith("子任务"));
    expect(kept).toBeDefined();
    expect(kept!.node.attrs.checked).toBe(true);
    const newest = items.find(
      (it) => it.node.textContent === "" && view.state.doc.resolve(it.pos).depth === 1,
    );
    expect(newest).toBeDefined();
    expect(newest!.node.attrs.checked).toBe(false);
  });

  it("空嵌套有序任务项（末项）按 Enter：新外层项补未勾选，序号连续重排", async () => {
    const { view, serialize } = await createEditor("1. [ ] 父任务\n   1. [x] 子任务\n");
    const para = paragraphPos(view, "子任务");
    view.dispatch(view.state.tr.delete(para + 1, para + 1 + "子任务".length));
    const emptyPara = paragraphPos(view, "");
    view.dispatch(
      view.state.tr.setSelection(TextSelection.create(view.state.doc, emptyPara + 1)),
    );

    pressEnter(view);

    const items = listItems(view);
    expect(items).toHaveLength(2);
    expect(items.map((it) => it.node.attrs.checked)).toEqual([false, false]);
    expect(items.map((it) => it.node.attrs.label)).toEqual(["1.", "2."]);
    expect(items.map((it) => it.node.attrs.listType)).toEqual(["ordered", "ordered"]);
    expect(taskItems(view)).toHaveLength(2);
    const md = serialize(view.state.doc);
    expect(md).toContain("1. [ ] 父任务");
    expect(md).toMatch(/2\. \[ \]/);
  });

  it("空嵌套任务项（非末项，后续已完成任务）按 Enter：不误改后续兄弟项", async () => {
    const { view } = await createEditor("- [ ] 父任务\n  - [ ] 子任务\n  - [x] 第二项\n");
    const para = paragraphPos(view, "子任务");
    view.dispatch(view.state.tr.delete(para + 1, para + 1 + "子任务".length));
    const emptyPara = paragraphPos(view, "");
    view.dispatch(
      view.state.tr.setSelection(TextSelection.create(view.state.doc, emptyPara + 1)),
    );

    pressEnter(view);

    const second = listItems(view).find((it) => it.node.textContent === "第二项");
    expect(second).toBeDefined();
    expect(second!.node.attrs.checked).toBe(true);
    expect(second!.node.attrs.label).toBe("•");
    expect(second!.node.attrs.listType).toBe("bullet");
    const secondLi = taskItems(view).find((li) => li.textContent === "第二项");
    expect(secondLi).toBeDefined();
    expect(checkboxOf(secondLi!).getAttribute("aria-checked")).toBe("true");
  });

  it("普通无序父项下的空嵌套任务末项按 Enter：新兄弟项保持普通（不被任务化）", async () => {
    const { view, serialize } = await createEditor("- 普通父项\n  - [x] 子任务\n");
    const para = paragraphPos(view, "子任务");
    view.dispatch(view.state.tr.delete(para + 1, para + 1 + "子任务".length));
    const emptyPara = paragraphPos(view, "");
    view.dispatch(
      view.state.tr.setSelection(TextSelection.create(view.state.doc, emptyPara + 1)),
    );

    pressEnter(view);

    // 被拆的是普通父项（checked=null）：新外层兄弟项必须保持普通项
    const items = listItems(view);
    expect(items.map((it) => it.node.attrs.checked)).toEqual([null, null]);
    expect(items[0].node.textContent).toBe("普通父项");
    expect(items[1].node.textContent).toBe("");
    const allLis = Array.from(view.dom.querySelectorAll<HTMLElement>("li"));
    expect(allLis).toHaveLength(2);
    for (const li of allLis) {
      expect(li.hasAttribute("data-item-type")).toBe(false);
      expect(li.querySelector('[role="checkbox"]')).toBeNull();
    }
    const md = serialize(view.state.doc);
    expect(md).toContain("普通父项");
    expect(md).not.toContain("[ ]");
    expect(md).not.toContain("[x]");
  });

  it("普通有序父项下的空嵌套任务末项按 Enter：新兄弟项保持普通有序项且序号连续", async () => {
    const { view, serialize } = await createEditor("1. 普通父项\n   - [x] 子任务\n");
    const para = paragraphPos(view, "子任务");
    view.dispatch(view.state.tr.delete(para + 1, para + 1 + "子任务".length));
    const emptyPara = paragraphPos(view, "");
    view.dispatch(
      view.state.tr.setSelection(TextSelection.create(view.state.doc, emptyPara + 1)),
    );

    pressEnter(view);

    const items = listItems(view);
    expect(items.map((it) => it.node.attrs.checked)).toEqual([null, null]);
    expect(items.map((it) => it.node.attrs.label)).toEqual(["1.", "2."]);
    expect(items.map((it) => it.node.attrs.listType)).toEqual(["ordered", "ordered"]);
    const allLis = Array.from(view.dom.querySelectorAll<HTMLElement>("li"));
    expect(allLis).toHaveLength(2);
    for (const li of allLis) {
      expect(li.hasAttribute("data-item-type")).toBe(false);
      expect(li.querySelector('[role="checkbox"]')).toBeNull();
    }
    const md = serialize(view.state.doc);
    expect(md).toContain("1. 普通父项");
    expect(md).toMatch(/^2\./m);
    expect(md).not.toContain("[ ]");
    expect(md).not.toContain("[x]");
  });

  it("外层任务 > 中间普通 > 内层任务：清空内层任务末项按 Enter，新兄弟项保持普通", async () => {
    const { view, serialize } = await createEditor(
      "- [ ] 外层任务\n  - 中间普通\n    - [x] 内层任务\n",
    );
    const para = paragraphPos(view, "内层任务");
    view.dispatch(view.state.tr.delete(para + 1, para + 1 + "内层任务".length));
    const emptyPara = paragraphPos(view, "");
    view.dispatch(
      view.state.tr.setSelection(TextSelection.create(view.state.doc, emptyPara + 1)),
    );

    pressEnter(view);

    const items = listItems(view);
    // 真正被拆的是「中间普通」（checked=null）：新项保持普通，不得变成任务项
    const middle = items.find((it) => it.node.textContent === "中间普通");
    expect(middle).toBeDefined();
    expect(middle!.node.attrs.checked).toBeNull();
    const newItem = items.find(
      (it) => it.node.textContent === "" && it.node.attrs.checked === null,
    );
    expect(newItem).toBeDefined();
    const newEl = view.nodeDOM(newItem!.pos) as HTMLElement;
    expect(newEl.hasAttribute("data-item-type")).toBe(false);
    expect(newEl.querySelector('[role="checkbox"]')).toBeNull();
    const falseItems = items.filter((it) => it.node.attrs.checked === false);
    expect(falseItems).toHaveLength(1);
    expect(falseItems[0].node.textContent).toContain("外层任务");
    expect(taskItems(view)).toHaveLength(1);
    const md = serialize(view.state.doc);
    expect(md).toContain("外层任务");
    expect(md).toContain("中间普通");
    expect(md.match(/\[ \]/g) ?? []).toHaveLength(1);
    expect(md).not.toContain("[x]");
  });

  it("已勾选任务项首段清空但仍有嵌套子列表，段首 Enter：新建空左项未勾选，承载子列表的右项保持已完成", async () => {
    const { view, serialize } = await createEditor("- [x] parent\n  - [x] child\n");
    const para = paragraphPos(view, "parent");
    view.dispatch(view.state.tr.delete(para + 1, para + 1 + "parent".length));
    view.dispatch(
      view.state.tr.setSelection(TextSelection.create(view.state.doc, para + 1)),
    );

    pressEnter(view);

    const items = listItems(view);
    expect(items).toHaveLength(3);
    expect(items.map((it) => it.node.attrs.checked)).toEqual([false, true, true]);
    // 左半（新建空项）：空且未勾选
    expect(items[0].node.textContent).toBe("");
    expect(items[0].node.attrs.checked).toBe(false);
    // 右半（保留原内容）：空首段 + 嵌套子列表，勾选态保持已完成
    expect(items[1].node.childCount).toBe(2);
    expect(items[1].node.lastChild?.type.name).toBe("bullet_list");
    expect(items[1].node.attrs.checked).toBe(true);
    expect(items[2].node.textContent).toBe("child");
    expect(items[2].node.attrs.checked).toBe(true);

    const lis = taskItems(view);
    expect(lis).toHaveLength(3);
    expect(lis.map((li) => checkboxOf(li).getAttribute("aria-checked"))).toEqual([
      "false",
      "true",
      "true",
    ]);
    // 右项仍带嵌套子列表
    expect(lis[1].querySelector("li.task-item")).not.toBeNull();
    expect(lis[0].querySelector("li.task-item")).toBeNull();

    const md = serialize(view.state.doc);
    expect(md).toMatch(/^\* \[ \]/m);
    expect(md).toMatch(/^\* \[x\]/m);
    expect(md).toContain("[x] child");
  });

  it("有序已勾选任务项首段清空但仍有嵌套子列表，段首 Enter：左新项未勾选，右项保持已完成且序号连续", async () => {
    const { view, serialize } = await createEditor("1. [x] parent\n   1. [x] child\n");
    const para = paragraphPos(view, "parent");
    view.dispatch(view.state.tr.delete(para + 1, para + 1 + "parent".length));
    view.dispatch(
      view.state.tr.setSelection(TextSelection.create(view.state.doc, para + 1)),
    );

    pressEnter(view);

    const items = listItems(view);
    expect(items).toHaveLength(3);
    expect(items.map((it) => it.node.attrs.checked)).toEqual([false, true, true]);
    expect(items.map((it) => it.node.textContent)).toEqual(["", "child", "child"]);
    expect(items.map((it) => it.node.attrs.label)).toEqual(["1.", "2.", "1."]);
    expect(items.map((it) => it.node.attrs.listType)).toEqual([
      "ordered",
      "ordered",
      "ordered",
    ]);
    const lis = taskItems(view);
    expect(lis.map((li) => li.getAttribute("data-label"))).toEqual(["1.", "2.", "1."]);
    expect(lis.map((li) => checkboxOf(li).getAttribute("aria-checked"))).toEqual([
      "false",
      "true",
      "true",
    ]);
    const md = serialize(view.state.doc);
    expect(md).toMatch(/^1\. \[ \]/m);
    expect(md).toMatch(/^2\. \[x\]/m);
    expect(md).toContain("[x] child");
  });

  it("空嵌套任务项（非末项，后续普通项）按 Enter：不把后续普通项变成任务项", async () => {
    const { view } = await createEditor("- [ ] 父任务\n  - [ ] 子任务\n  - 普通项\n");
    const para = paragraphPos(view, "子任务");
    view.dispatch(view.state.tr.delete(para + 1, para + 1 + "子任务".length));
    const emptyPara = paragraphPos(view, "");
    view.dispatch(
      view.state.tr.setSelection(TextSelection.create(view.state.doc, emptyPara + 1)),
    );

    pressEnter(view);

    const plain = listItems(view).find((it) => it.node.textContent === "普通项");
    expect(plain).toBeDefined();
    expect(plain!.node.attrs.checked).toBeNull();
    const plainLi = Array.from(view.dom.querySelectorAll<HTMLElement>("li")).find(
      (li) => li.textContent === "普通项",
    );
    expect(plainLi).toBeDefined();
    expect(plainLi!.hasAttribute("data-item-type")).toBe(false);
    expect(plainLi!.querySelector('[role="checkbox"]')).toBeNull();
  });
});

describe("有序任务列表序号列位宽档位（#496 Codex P2）", () => {
  const digits = (view: EditorView) =>
    Array.from(view.dom.querySelectorAll<HTMLElement>("ol")).map((ol) =>
      ol.getAttribute(ORDINAL_DIGITS_ATTR),
    );

  it("按该列表实际最大序号位数写 data-ordinal-digits（含 start=1000 的短列表）；普通列表不写", async () => {
    const { view } = await createEditor(
      [
        "1. [ ] 甲",
        "",
        "分隔一。",
        "",
        "1. 普通参照",
        "",
        "分隔二。",
        "",
        "100. [ ] 百位项",
        "",
        "分隔三。",
        "",
        "1000. [ ] 千位项",
        "",
        "分隔四。",
        "",
        Array.from({ length: 10 }, (_, i) => `${i + 1}. [ ] 第${i + 1}项`).join("\n"),
        "",
        "分隔五。",
        "",
        "100000. [ ] 十万位项",
        "",
      ].join("\n"),
    );
    // 1 位档 / 普通列表不写 / 100→3 位 / 1000→4 位 / 10 项→2 位 / 100000→6 位
    expect(digits(view)).toEqual(["1", null, "3", "4", "2", "6"]);
  });

  it("列表变长跨过位数边界时档位随文档更新（9 项 → 10 项：1 位档 → 2 位档）", async () => {
    const { view } = await createEditor(
      "1. [ ] 甲\n2. [x] 乙\n3. [ ] 丙\n4. [ ] 丁\n5. [ ] 戊\n6. [ ] 己\n7. [ ] 庚\n8. [ ] 辛\n9. [ ] 壬\n",
    );
    expect(digits(view)).toEqual(["1"]);

    cursorToParagraphEnd(view, "壬");
    pressEnter(view);

    expect(listItems(view)).toHaveLength(10);
    expect(listItems(view)[9].node.attrs.label).toBe("10.");
    expect(digits(view)).toEqual(["2"]);
  });

  it("嵌套有序任务列表各自按自身位数分档", async () => {
    const { view } = await createEditor("1. [ ] 外层\n\n   1000. [ ] 内层\n");
    expect(digits(view)).toEqual(["1", "4"]);
  });

  it("doc 不变、redraw 重建 ol DOM 后重新打标（data-ordinal-digits 不丢失）", async () => {
    const { view } = await createEditor("1000. [ ] 千位项\n");
    expect(digits(view)).toEqual(["4"]);
    const oldOl = view.dom.querySelector("ol")!;

    // 换一组 nodeViews 函数标识触发 PM redraw：doc 实例不变，ol DOM 重建（新元素无属性）
    const nodeViews = view.props.nodeViews as Record<string, unknown>;
    const wrapped = Object.fromEntries(
      Object.entries(nodeViews).map(([name, ctor]) => [
        name,
        typeof ctor === "function"
          ? (...args: unknown[]) => (ctor as (...a: unknown[]) => unknown)(...args)
          : ctor,
      ]),
    ) as typeof view.props.nodeViews;
    view.setProps({ nodeViews: wrapped });

    const freshOl = view.dom.querySelector("ol")!;
    expect(freshOl).not.toBe(oldOl);
    expect(freshOl.getAttribute(ORDINAL_DIGITS_ATTR)).toBe("4");
    expect(digits(view)).toEqual(["4"]);
  });

  it("列表不再含任务项时移除旧的 data-ordinal-digits", async () => {
    const { view } = await createEditor("1. [ ] 任务项\n");
    expect(digits(view)).toEqual(["1"]);
    const item = listItems(view)[0];
    view.dispatch(
      view.state.tr.setNodeMarkup(item.pos, undefined, { ...item.node.attrs, checked: null }),
    );
    expect(view.dom.querySelector("ol")!.hasAttribute(ORDINAL_DIGITS_ATTR)).toBe(false);
    expect(digits(view)).toEqual([null]);
  });

  it("列表外的普通文本编辑不做全文档档位扫描（增量更新，不调用 nodeDOM）", async () => {
    const { view } = await createEditor("1. [ ] 甲\n\n普通段落。\n\n1. [ ] 乙\n");
    expect(digits(view)).toEqual(["1", "1"]);
    const nodeDomSpy = vi.spyOn(view, "nodeDOM");
    const para = paragraphPos(view, "普通段落。");
    view.dispatch(view.state.tr.insertText("改", para + 1 + "普通段落。".length));

    expect(paragraphPos(view, "普通段落。改")).toBeGreaterThan(0);
    expect(digits(view)).toEqual(["1", "1"]);
    // 全量扫描会对每个有序列表调用 nodeDOM（≥2 次）；增量路径此处不受影响 → 0 次
    expect(nodeDomSpy).not.toHaveBeenCalled();
  });

  it("列表内文本编辑只重算所在有序列表，不触碰其他列表", async () => {
    const { view } = await createEditor("1. [ ] 甲\n\n分隔段。\n\n1. [ ] 乙\n");
    const ols = Array.from(view.dom.querySelectorAll("ol"));
    expect(ols).toHaveLength(2);
    const nodeDomSpy = vi.spyOn(view, "nodeDOM");
    const para = paragraphPos(view, "甲");
    view.dispatch(view.state.tr.insertText("改", para + 1 + "甲".length));

    expect(digits(view)).toEqual(["1", "1"]);
    // 只对第一个有序列表调用一次 nodeDOM；第二个列表不受影响
    expect(nodeDomSpy).toHaveBeenCalledTimes(1);
    expect(nodeDomSpy.mock.results[0].value).toBe(ols[0]);
  });

  it("AttrStep（setNodeAttribute）：改 checked 时增量只重算所在有序列表；改 order 得正确档位", async () => {
    const { view } = await createEditor("1. [ ] 甲\n\n分隔段。\n\n1. [x] 乙\n");
    const ols = Array.from(view.dom.querySelectorAll("ol"));
    expect(ols).toHaveLength(2);
    const nodeDomSpy = vi.spyOn(view, "nodeDOM");

    // checked 变 null（AttrStep）：第一个列表不再含任务项 → 移除属性，只触碰第一个 ol
    const firstItem = listItems(view)[0];
    view.dispatch(view.state.tr.setNodeAttribute(firstItem.pos, "checked", null));
    expect(digits(view)).toEqual([null, "1"]);
    expect(nodeDomSpy).toHaveBeenCalledTimes(1);
    expect(nodeDomSpy.mock.results[0].value).toBe(ols[0]);

    // 恢复任务项（checked=false）→ 档位 1；再切 checked=true：均只重算第一个 ol
    const restored = listItems(view)[0];
    view.dispatch(view.state.tr.setNodeAttribute(restored.pos, "checked", false));
    expect(digits(view)).toEqual(["1", "1"]);
    const toggled = listItems(view)[0];
    view.dispatch(view.state.tr.setNodeAttribute(toggled.pos, "checked", true));
    expect(digits(view)).toEqual(["1", "1"]);
    expect(nodeDomSpy).toHaveBeenCalledTimes(3);
    expect(nodeDomSpy.mock.results[1].value).toBe(ols[0]);
    expect(nodeDomSpy.mock.results[2].value).toBe(ols[0]);

    // order AttrStep（pos 指向 ordered_list 自身；属性变更会重建 ol → 全量兜底）仍得正确档位
    view.dispatch(view.state.tr.setNodeAttribute(0, "order", 100000));
    expect(digits(view)).toEqual(["6", "1"]);
  });

  it("checkbox 点击切换只重算所在有序列表（不触碰其他列表）", async () => {
    const { view } = await createEditor("1. [ ] 甲\n\n分隔段。\n\n1. [x] 乙\n");
    const ols = Array.from(view.dom.querySelectorAll("ol"));
    expect(ols).toHaveLength(2);
    const nodeDomSpy = vi.spyOn(view, "nodeDOM");
    checkboxOf(taskItems(view)[0]).click();

    expect(digits(view)).toEqual(["1", "1"]);
    expect(nodeDomSpy).toHaveBeenCalledTimes(1);
    expect(nodeDomSpy.mock.results[0].value).toBe(ols[0]);
  });

  it("大事务（>64 步批量 setNodeMarkup 重排 label）退回全量仍算出正确档位", async () => {
    const items = Array.from({ length: 70 }, (_, i) => `${i + 1}. [ ] 第${i + 1}项`).join("\n");
    const { view } = await createEditor(`${items}\n\n分隔段。\n\n1. [ ] 独立列表\n`);
    expect(digits(view)).toEqual(["2", "1"]);
    const nodeDomSpy = vi.spyOn(view, "nodeDOM");
    cursorToParagraphEnd(view, "第1项");
    pressEnter(view);

    expect(listItems(view)).toHaveLength(72);
    expect(digits(view)).toEqual(["2", "1"]);
    // 追加事务 70 步 > 64 → ranges=null 退回全量：两个有序列表都会被 nodeDOM 触碰
    expect(nodeDomSpy).toHaveBeenCalledTimes(2);
  });

  it("多条事务合并到一次 view 更新（绕过 dispatch 的 updateState）时退回全量，档位不遗漏", async () => {
    const nine = Array.from({ length: 9 }, (_, i) => `${i + 1}. [ ] 第${i + 1}项`).join("\n");
    const { view, serialize } = await createEditor(`${nine}\n\n独立段落。\n`);
    expect(digits(view)).toEqual(["1"]);

    // 事务一：第 9 项末尾 Enter 切出第 10 项（列表 9→10 跨位数边界，档位 1→2），
    // 只应用到 state，不经过 view.dispatch / view.update
    cursorToParagraphEnd(view, "第9项");
    let state = view.state;
    const splitHandled = splitTaskItem(state, (tr) => {
      state = state.apply(tr);
    });
    expect(splitHandled).toBe(true);
    const ninePlus = state.doc.firstChild!;
    expect(ninePlus.childCount).toBe(10);

    // 事务二：列表外段落加字（范围不含任何有序列表）
    let paraPos = -1;
    state.doc.descendants((node, pos) => {
      if (node.type.name === "paragraph" && node.textContent === "独立段落。") paraPos = pos;
      return paraPos < 0;
    });
    expect(paraPos).toBeGreaterThan(0);
    state = state.apply(
      state.tr.insertText("改", paraPos + 1 + "独立段落。".length),
    );

    // 一次 updateState 提交两次事务的累积结果
    view.updateState(state);

    expect(listItems(view)).toHaveLength(10);
    expect(serialize(view.state.doc)).toContain("10. [ ]");
    expect(paragraphPos(view, "独立段落。改")).toBeGreaterThan(0);
    // 增量范围只覆盖最后一次事务（段落），若不做基准文档校验就会漏掉列表档位
    expect(digits(view)).toEqual(["2"]);
  });

  it("根事务与 appendTransaction（重排 label）同批：合并范围增量刷新两处列表，不触碰无关列表", async () => {
    const markdown = [
      "1. [ ] 甲一",
      "",
      "分隔一。",
      "",
      "1. [x] 乙一",
      "2. [ ] 乙二",
      "3. [ ] 乙三",
      "",
      "分隔二。",
      "",
      "1. [ ] 丙一",
      "",
    ].join("\n");
    const { view } = await createEditor(markdown);
    const ols = Array.from(view.dom.querySelectorAll("ol"));
    expect(ols).toHaveLength(3);
    const items = listItems(view);
    const aPara = paragraphPos(view, "甲一");
    const bSecond = items.find((it) => it.node.textContent === "乙二")!;
    const nodeDomSpy = vi.spyOn(view, "nodeDOM");

    // 单个根事务两步：先删 B 的第 2 项（B 的 "3." 过期 → syncListOrderPlugin 追加事务重排 label），
    // 再改 A 首项文本（两步在同一次 dispatch 中分别影响 A、B 两个列表）
    const tr = view.state.tr.delete(bSecond.pos, bSecond.pos + bSecond.node.nodeSize);
    tr.insertText("改", aPara + 1 + "甲一".length);
    view.dispatch(tr);

    const bItems = listItems(view).filter((it) => /乙/.test(it.node.textContent));
    expect(bItems.map((it) => it.node.attrs.label)).toEqual(["1.", "2."]);
    expect(paragraphPos(view, "甲一改")).toBeGreaterThan(0);
    expect(digits(view)).toEqual(["1", "1", "1"]);
    // 追加事务的 label 重排范围必须与根事务范围合并：只触碰 A/B 两个受影响列表，C 不触碰
    // （去掉合并时 baseDoc 校验仍通过，但 ranges 只剩追加事务自身范围 → 只刷新 B、漏掉根事务
    // 改动的 A，nodeDOM 仅 1 次；若整段退回全量则会触碰全部 3 个列表）
    expect(nodeDomSpy).toHaveBeenCalledTimes(2);
    expect(nodeDomSpy.mock.results.map((r) => r.value)).toEqual([ols[0], ols[1]]);
  });

  it("大文档（多顶层块 + 长有序列表）末尾编辑只触碰所在列表，不触发全量扫描", async () => {
    const blocks = Array.from({ length: 1500 }, (_, i) => `段落 ${i + 1}。`).join("\n\n");
    const tail = Array.from({ length: 9 }, (_, i) => `${i + 1}. [ ] 尾${i + 1}项`).join("\n");
    // 远端另放一个无关有序任务列表：全量刷新会触碰 2 个列表，增量只触碰所在列表
    const { view } = await createEditor(`${blocks}\n\n1. [ ] 远端项\n\n分隔。\n\n${tail}\n`);
    expect(digits(view)).toEqual(["1", "1"]);
    const ols = Array.from(view.dom.querySelectorAll("ol"));
    expect(ols).toHaveLength(2);

    // 尾部列表末项文本编辑：只触碰尾部列表 1 次（全量刷新会触碰 2 个列表，远端列表不触碰）
    const nodeDomSpy = vi.spyOn(view, "nodeDOM");
    cursorToParagraphEnd(view, "尾9项");
    view.dispatch(view.state.tr.insertText("改"));
    expect(digits(view)).toEqual(["1", "1"]);
    expect(nodeDomSpy).toHaveBeenCalledTimes(1);
    expect(nodeDomSpy.mock.results[0].value).toBe(ols[1]);

    // 前置 1500 段中的中部段落编辑：不触碰任何有序列表
    nodeDomSpy.mockClear();
    const mid = paragraphPos(view, "段落 1000。");
    view.dispatch(view.state.tr.insertText("改", mid + 1 + "段落 1000。".length));
    expect(paragraphPos(view, "段落 1000。改")).toBeGreaterThan(0);
    expect(digits(view)).toEqual(["1", "1"]);
    expect(nodeDomSpy).not.toHaveBeenCalled();

    // 尾部列表 9→10 项跨位数边界：档位 1→2 仍正确刷新（远端列表不受影响）
    cursorToParagraphEnd(view, "尾9项改");
    pressEnter(view);
    expect(listItems(view)).toHaveLength(11);
    expect(digits(view)).toEqual(["1", "2"]);
  });

  it("依赖探针：写 data-ordinal-digits 时成对调用 PM domObserver.stop/start（避免 MutationObserver 重建 ol）", async () => {
    const { view } = await createEditor("1. [ ] 甲\n");
    const observer = (
      view as unknown as { domObserver?: { stop: () => void; start: () => void } }
    ).domObserver;
    expect(typeof observer?.stop).toBe("function");
    expect(typeof observer?.start).toBe("function");
    const stopSpy = vi.spyOn(observer!, "stop");
    const startSpy = vi.spyOn(observer!, "start");

    // 把列表 start 改为 1000：档位 1 → 4，写属性走 stop/start
    const olNode = view.state.doc.firstChild!;
    view.dispatch(
      view.state.tr.setNodeMarkup(0, undefined, { ...olNode.attrs, order: 1000 }),
    );

    expect(digits(view)).toEqual(["4"]);
    // PM 自身在 updateStateInner 里已 stop/start 一次；applyOrdinalDigits 写属性必须再成对调用一次
    expect(stopSpy.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(stopSpy.mock.calls.length).toBe(startSpy.mock.calls.length);
  });
});

describe("NodeView 状态同步（#496）", () => {
  it("文本变化后 aria-label 同步更新，且复用同一个按钮 DOM（不重建、不闪烁）", async () => {
    const { view } = await createEditor("- [ ] 订机票\n");
    const [li] = taskItems(view);
    const btn = checkboxOf(li);
    expect(btn.getAttribute("aria-label")).toBe("订机票");

    // 在段落末尾追加文本（模拟用户输入）
    const para = paragraphPos(view, "订机票");
    const end = para + 1 + "订机票".length;
    view.dispatch(view.state.tr.insertText("（含税）", end));

    const liAfter = taskItems(view)[0];
    expect(liAfter).toBe(li);
    expect(checkboxOf(liAfter)).toBe(btn);
    expect(btn.getAttribute("aria-label")).toBe("订机票（含税）");
  });

  it("aria-label 取首块文本，不把嵌套子列表读进来", async () => {
    const { view } = await createEditor("- [ ] 父任务\n  - [x] 子任务\n");
    const [parent, child] = taskItems(view);
    expect(checkboxOf(parent).getAttribute("aria-label")).toBe("父任务");
    expect(checkboxOf(child).getAttribute("aria-label")).toBe("子任务");
  });

  it("taskItemAccessibleName：连续空白折叠为单空格，空任务回退「任务项」", async () => {
    const { parse } = await createEditor("- [ ] 两个   空格\n");
    const tasks: PMNode[] = [];
    parse("- [ ] 两个   空格\n").descendants((node) => {
      if (node.type.name === "list_item") tasks.push(node);
      return true;
    });
    expect(tasks).toHaveLength(1);
    expect(taskItemAccessibleName(tasks[0])).toBe("两个 空格");
    // 首段清空（空任务）：回退默认名称
    const para = tasks[0].firstChild!;
    const empty = tasks[0].copy(Fragment.fromArray([para.type.create(para.attrs, Fragment.empty)]));
    expect(taskItemAccessibleName(empty)).toBe("任务项");
  });
});

/** 文档中的第一个复选框按钮 */
function buttonOf(view: EditorView): HTMLButtonElement {
  const items = taskItems(view);
  if (items.length === 0) throw new Error("文档里没有任务项");
  return checkboxOf(items[0]);
}
