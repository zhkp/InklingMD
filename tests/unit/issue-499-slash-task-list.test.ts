// 斜杠菜单「任务列表」命令（#499 补充需求）：
// - 位于「有序列表」之后，keywords 覆盖 task/todo/checklist/checkbox/待办/清单/复选
// - 空段落：插入未勾选任务项（checked=false），光标落在项内
// - 普通列表项内：只把当前列表项转为任务项，不退出列表、不丢文字
// - 有序列表项内：保留有序容器与 listType/label

import { describe, it, expect } from "vitest";
import { Schema, type Node as ProseNode } from "@milkdown/kit/prose/model";
import { EditorState, TextSelection } from "@milkdown/kit/prose/state";
import { EditorView } from "@milkdown/kit/prose/view";
import {
  buildCommands,
  detectSlash,
  matchCommand,
  type SlashCommand,
} from "../../src/components/Editor/slash-menu";

function makeTestSchema() {
  return new Schema({
    nodes: {
      doc: { content: "block+" },
      paragraph: { group: "block", content: "inline*", toDOM: () => ["p", 0] },
      heading: {
        group: "block",
        content: "inline*",
        attrs: { level: { default: 1 } },
        toDOM: (node) => [`h${node.attrs.level}`, 0],
      },
      code_block: {
        group: "block",
        content: "text*",
        attrs: { language: { default: "" } },
        marks: "",
        toDOM: () => ["pre", ["code", 0]],
      },
      blockquote: { group: "block", content: "block+", toDOM: () => ["blockquote", 0] },
      bullet_list: { group: "block", content: "list_item+", toDOM: () => ["ul", 0] },
      ordered_list: {
        group: "block",
        content: "list_item+",
        attrs: { order: { default: 1 } },
        toDOM: () => ["ol", 0],
      },
      list_item: {
        content: "paragraph block*",
        attrs: {
          checked: { default: null },
          label: { default: "•" },
          listType: { default: "bullet" },
          spread: { default: true },
        },
        toDOM: () => ["li", 0],
      },
      text: { group: "inline" },
    },
    marks: {
      strong: { toDOM: () => ["strong", 0] },
    },
  });
}

const schema = makeTestSchema();

function textEndPos(doc: ProseNode, text: string): number {
  let pos = -1;
  doc.descendants((node, offset) => {
    if (node.isText && node.text === text) {
      pos = offset + node.nodeSize;
      return false;
    }
    return true;
  });
  if (pos < 0) throw new Error(`text not found: ${text}`);
  return pos;
}

function makeParagraph(text = "") {
  return schema.nodes.paragraph.create(null, text ? [schema.text(text)] : []);
}

function createView(doc: ProseNode, cursor: number) {
  const state = EditorState.create({
    doc,
    selection: TextSelection.create(doc, cursor),
  });
  return new EditorView(document.createElement("div"), { state });
}

function getTaskCommand(view: EditorView): SlashCommand {
  const cmd = buildCommands(view).find((c) => c.label === "任务列表");
  if (!cmd) throw new Error("slash command not found: 任务列表");
  return cmd;
}

describe("#499 斜杠菜单：任务列表命令", () => {
  it("命令位于「有序列表」之后，使用 checkbox 图标", () => {
    const doc = schema.nodes.doc.create(null, [makeParagraph("/")]);
    const view = createView(doc, 2);
    const labels = buildCommands(view).map((c) => c.label);
    const orderedIdx = labels.indexOf("有序列表");
    const taskIdx = labels.indexOf("任务列表");
    expect(orderedIdx).toBeGreaterThanOrEqual(0);
    expect(taskIdx).toBe(orderedIdx + 1);

    const cmd = getTaskCommand(view);
    expect(cmd.icon).toBe("squareCheck");
    view.destroy();
  });

  it.each([
    "task",
    "todo",
    "checklist",
    "checkbox",
    "任务",
    "待办",
    "清单",
    "复选",
  ])("过滤词 %s 命中「任务列表」", (query) => {
    const doc = schema.nodes.doc.create(null, [makeParagraph("/" + query)]);
    const view = createView(doc, doc.content.size - 1);
    const filtered = buildCommands(view).filter((c) => matchCommand(c, query));
    expect(filtered.some((c) => c.label === "任务列表")).toBe(true);
    view.destroy();
  });

  it("空段落 /todo：插入未勾选任务项，/query 删净，光标落在项内", () => {
    const doc = schema.nodes.doc.create(null, [makeParagraph("/todo")]);
    const view = createView(doc, textEndPos(doc, "/todo"));
    const detected = detectSlash(view);
    expect(detected).toMatchObject({ query: "todo" });

    getTaskCommand(view).run(view, detected!.anchorPos);

    const after = view.state.doc;
    expect(after.childCount).toBe(1);
    const list = after.firstChild!;
    expect(list.type.name).toBe("bullet_list");
    expect(list.childCount).toBe(1);
    const item = list.firstChild!;
    expect(item.type.name).toBe("list_item");
    expect(item.attrs.checked).toBe(false);
    expect(item.firstChild?.type.name).toBe("paragraph");
    expect(item.textContent).toBe("");
    // 光标落在新任务项的段落内（可继续输入 / Enter 连续新增）
    const $sel = view.state.selection.$from;
    expect($sel.parent.type.name).toBe("paragraph");
    expect($sel.node(-1).type.name).toBe("list_item");
    expect($sel.node(-2).type.name).toBe("bullet_list");
    view.destroy();
  });

  it("普通无序列表项内 /task：只转当前项为任务项，不退出列表、不丢文字", () => {
    const para = makeParagraph("/task 买牛奶");
    const li = schema.nodes.list_item.create(null, [para]);
    const ul = schema.nodes.bullet_list.create(null, [li]);
    const doc = schema.nodes.doc.create(null, [ul]);
    // 光标停在 "/task" 之后、尾随文本之前
    const cursor = textEndPos(doc, "/task 买牛奶") - " 买牛奶".length;
    const view = createView(doc, cursor);
    const detected = detectSlash(view);
    expect(detected).toMatchObject({ query: "task" });

    getTaskCommand(view).run(view, detected!.anchorPos);

    const after = view.state.doc;
    expect(after.childCount).toBe(1);
    const list = after.firstChild!;
    expect(list.type.name).toBe("bullet_list");
    expect(list.childCount).toBe(1);
    const item = list.firstChild!;
    expect(item.type.name).toBe("list_item");
    expect(item.attrs.checked).toBe(false);
    expect(item.attrs.listType).toBe("bullet");
    expect(item.textContent).toBe(" 买牛奶");
    expect(item.firstChild?.type.name).toBe("paragraph");
    view.destroy();
  });

  it("有序列表项内 /待办：保留有序容器与 listType/label", () => {
    const para = makeParagraph("/待办");
    const li = schema.nodes.list_item.create(
      { listType: "ordered", label: "1.", checked: null },
      [para],
    );
    const ol = schema.nodes.ordered_list.create({ order: 1 }, [li]);
    const doc = schema.nodes.doc.create(null, [ol]);
    const view = createView(doc, textEndPos(doc, "/待办"));
    const detected = detectSlash(view);
    expect(detected).toMatchObject({ query: "待办" });

    getTaskCommand(view).run(view, detected!.anchorPos);

    const after = view.state.doc;
    expect(after.childCount).toBe(1);
    const list = after.firstChild!;
    expect(list.type.name).toBe("ordered_list");
    expect(list.childCount).toBe(1);
    const item = list.firstChild!;
    expect(item.attrs.checked).toBe(false);
    expect(item.attrs.listType).toBe("ordered");
    expect(item.attrs.label).toBe("1.");
    expect(item.textContent).toBe("");
    view.destroy();
  });

  it("嵌套列表：光标在内层普通列表项内时只转内层项，外层不变", () => {
    const innerPara = makeParagraph("/复选");
    const innerLi = schema.nodes.list_item.create(null, [innerPara]);
    const innerUl = schema.nodes.bullet_list.create(null, [innerLi]);
    const outerLi = schema.nodes.list_item.create(null, [
      makeParagraph("外层"),
      innerUl,
    ]);
    const outerUl = schema.nodes.bullet_list.create(null, [outerLi]);
    const doc = schema.nodes.doc.create(null, [outerUl]);
    const view = createView(doc, textEndPos(doc, "/复选"));
    const detected = detectSlash(view);
    expect(detected).toMatchObject({ query: "复选" });

    getTaskCommand(view).run(view, detected!.anchorPos);

    const after = view.state.doc;
    const outerItem = after.firstChild!.firstChild!;
    expect(outerItem.attrs.checked).toBe(null);
    const innerItem = outerItem.lastChild!.firstChild!;
    expect(innerItem.attrs.checked).toBe(false);
    expect(innerItem.textContent).toBe("");
    view.destroy();
  });
});
