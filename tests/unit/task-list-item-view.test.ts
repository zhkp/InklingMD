// 任务列表项 NodeView 单测（issue #496）
//
// 覆盖：任务项渲染真实可访问复选框（role=checkbox + aria-checked + aria-label）、
// 点击切换 attrs.checked 并同步回 Markdown（[x] ↔ [ ]）、选区不被抢占、撤销/重做、
// 嵌套与有序任务列表、只读态保护、文本变化后 aria-label 同步（且 DOM 不重建）。
//
// 文档用真实 Milkdown 解析器（commonmark + gfm + taskListItemView + history）构造，
// 与 Editor.tsx 的插件装配同口径，断言面是真实 DOM 与序列化文本。

import { describe, it, expect, afterEach } from "vitest";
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

  it("嵌套任务与有序任务列表同样渲染复选框（有序序号由 UA ::marker 承担，DOM 不再自带序号列）", async () => {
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

    // 有序任务项：不再自带序号元素（序号由 UA ::marker 与普通有序项同列同序渲染）；
    // data-* 镜像保留（序列化与 Typora 主题选择器口径）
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
