import { describe, it, expect } from "vitest";
import { Schema, type Node as ProseNode } from "@milkdown/kit/prose/model";
import { EditorState, TextSelection } from "@milkdown/kit/prose/state";
import { EditorView } from "@milkdown/kit/prose/view";
import {
  buildCommands,
  detectSlash,
  slashKey,
  slashMenuPlugin,
} from "../../src/components/Editor/slash-menu";

// Issue #492：斜杠菜单在非首段触发时，anchorPos 是段落节点位置（不是内容起点）。
// 删除 `/query` 若从 anchorPos 开始会把整段删掉，导致标题/代码块/Mermaid 的
// setNodeMarkup(anchorPos) 抛 `No node at given position`，其余命令也会误改前一段落。
// 这里用真实 ProseMirror schema/EditorState/EditorView 覆盖前一段为段落、标题、列表的场景。

function makeTestSchema() {
  return new Schema({
    nodes: {
      doc: { content: "block+" },
      paragraph: {
        group: "block",
        content: "inline*",
        toDOM: () => ["p", 0],
      },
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
      blockquote: {
        group: "block",
        content: "block+",
        toDOM: () => ["blockquote", 0],
      },
      bullet_list: {
        group: "block",
        content: "list_item+",
        toDOM: () => ["ul", 0],
      },
      ordered_list: {
        group: "block",
        content: "list_item+",
        attrs: { order: { default: 1 } },
        toDOM: () => ["ol", 0],
      },
      list_item: {
        content: "paragraph block*",
        toDOM: () => ["li", 0],
      },
      hr: {
        group: "block",
        toDOM: () => ["hr"],
      },
      math_display: {
        group: "block",
        atom: true,
        attrs: { value: { default: "" } },
        toDOM: () => ["div", { "data-math": "display" }],
      },
      math_inline: {
        group: "inline",
        inline: true,
        atom: true,
        attrs: { value: { default: "" } },
        toDOM: () => ["span", { "data-math": "inline" }],
      },
      toc: {
        group: "block",
        atom: true,
        toDOM: () => ["div", { "data-toc": "1" }],
      },
      callout: {
        group: "block",
        content: "block+",
        attrs: { calloutType: { default: "note" } },
        toDOM: () => ["div", { "data-callout": "" }, 0],
      },
      frontmatter: {
        group: "block",
        atom: true,
        attrs: { value: { default: "" } },
        toDOM: () => ["pre", { "data-frontmatter": "" }],
      },
      hard_break: {
        group: "inline",
        inline: true,
        selectable: false,
        toDOM: () => ["br"],
      },
      table: {
        group: "block",
        content: "table_header_row table_row+",
        toDOM: () => ["table", ["tbody", 0]],
      },
      table_header_row: {
        content: "(table_header)*",
        toDOM: () => ["tr", 0],
      },
      table_header: {
        content: "paragraph",
        toDOM: () => ["th", 0],
      },
      table_row: {
        content: "(table_cell)*",
        toDOM: () => ["tr", 0],
      },
      table_cell: {
        content: "paragraph",
        toDOM: () => ["td", 0],
      },
      text: { group: "inline" },
    },
    marks: {
      strong: { toDOM: () => ["strong", 0] },
    },
  });
}

function createView(doc: ProseNode) {
  const state = EditorState.create({
    doc,
    // 文档末尾段落的 `/query` 之后
    selection: TextSelection.create(doc, doc.content.size - 1),
  });
  const root = document.createElement("div");
  return new EditorView(root, { state });
}

function getCommand(view: EditorView, label: string) {
  const cmd = buildCommands(view).find((c) => c.label === label);
  if (!cmd) throw new Error(`slash command not found: ${label}`);
  return cmd;
}

function textEndPos(doc: ProseNode, text: string): number {
  let pos = -1;
  doc.descendants((node, offset) => {
    if (node.isText && node.text === text) {
      pos = offset + node.nodeSize;
      return false;
    }
    return true;
  });
  if (pos < 0) throw new Error(`text not found in doc: ${text}`);
  return pos;
}

describe("Issue #492: 斜杠菜单在非首段的删除范围与节点替换", () => {
  const schema = makeTestSchema();
  const makeParagraph = (text = "") =>
    schema.nodes.paragraph.create(null, text ? [schema.text(text)] : []);

  function makePredecessors(): Array<{ name: string; node: ProseNode }> {
    return [
      { name: "段落", node: makeParagraph("hello") },
      { name: "标题", node: schema.nodes.heading.create({ level: 2 }, [schema.text("标题文本")]) },
      {
        name: "列表",
        node: schema.nodes.bullet_list.create(null, [
          schema.nodes.list_item.create(null, [makeParagraph("列表项")]),
        ]),
      },
    ];
  }

  const markupCommands: Array<{
    label: string;
    query: string;
    assertNode: (node: ProseNode) => void;
  }> = [
    {
      label: "标题 1",
      query: "h1",
      assertNode: (node) => {
        expect(node.type.name).toBe("heading");
        expect(node.attrs.level).toBe(1);
      },
    },
    {
      label: "标题 2",
      query: "h2",
      assertNode: (node) => {
        expect(node.type.name).toBe("heading");
        expect(node.attrs.level).toBe(2);
      },
    },
    {
      label: "标题 3",
      query: "h3",
      assertNode: (node) => {
        expect(node.type.name).toBe("heading");
        expect(node.attrs.level).toBe(3);
      },
    },
    {
      label: "代码块",
      query: "代码",
      assertNode: (node) => {
        expect(node.type.name).toBe("code_block");
        expect(node.attrs.language).toBe("text");
      },
    },
    {
      label: "Mermaid 图表",
      query: "mermaid",
      assertNode: (node) => {
        expect(node.type.name).toBe("code_block");
        expect(node.attrs.language).toBe("mermaid");
      },
    },
  ];

  for (const pred of makePredecessors()) {
    for (const cmd of markupCommands) {
      it(`前一段为${pred.name}时，在第二段执行「${cmd.label}」替换当前段而不崩溃`, () => {
        const doc = schema.nodes.doc.create(null, [
          pred.node,
          makeParagraph(`/${cmd.query}`),
        ]);
        const view = createView(doc);

        const detected = detectSlash(view);
        expect(detected).toMatchObject({ anchorPos: pred.node.nodeSize, query: cmd.query });
        const before = view.state.doc;
        expect(before.childCount).toBe(2);

        getCommand(view, cmd.label).run(view, detected!.anchorPos);

        const after = view.state.doc;
        // 前一段完整保留（类型/属性/文本不变），当前段替换为目标块且 `/query` 已删净
        expect(after.childCount).toBe(2);
        expect(after.child(0).eq(pred.node)).toBe(true);
        cmd.assertNode(after.child(1));
        expect(after.child(1).textContent).toBe("");
        view.destroy();
      });
    }
  }

  it("非首段的其他斜杠命令只删除 /query，不删改前一段落", () => {
    const cases: Array<{
      label: string;
      query: string;
      assertSecond: (node: ProseNode) => void;
    }> = [
      {
        label: "无序列表",
        query: "无序",
        assertSecond: (node) => {
          expect(node.type.name).toBe("bullet_list");
          expect(node.firstChild?.type.name).toBe("list_item");
          expect(node.firstChild?.firstChild?.type.name).toBe("paragraph");
          expect(node.textContent).toBe("");
        },
      },
      {
        label: "有序列表",
        query: "有序",
        assertSecond: (node) => {
          expect(node.type.name).toBe("ordered_list");
          expect(node.firstChild?.type.name).toBe("list_item");
          expect(node.textContent).toBe("");
        },
      },
      {
        label: "表格",
        query: "表格",
        assertSecond: (node) => {
          expect(node.type.name).toBe("table");
          expect(node.childCount).toBe(2);
          expect(node.child(0).type.name).toBe("table_header_row");
          expect(node.child(0).childCount).toBe(2);
          expect(node.child(0).firstChild?.type.name).toBe("table_header");
          expect(node.child(1).type.name).toBe("table_row");
          expect(node.child(1).firstChild?.type.name).toBe("table_cell");
        },
      },
      {
        label: "引用块",
        query: "引用",
        assertSecond: (node) => {
          expect(node.type.name).toBe("blockquote");
          expect(node.textContent).toBe("");
        },
      },
      {
        label: "分割线",
        query: "分割",
        assertSecond: (node) => {
          expect(node.type.name).toBe("hr");
        },
      },
      {
        label: "块级公式",
        query: "块级",
        assertSecond: (node) => {
          expect(node.type.name).toBe("math_display");
        },
      },
      {
        label: "行内公式",
        query: "行内",
        assertSecond: (node) => {
          expect(node.type.name).toBe("paragraph");
          expect(node.childCount).toBe(1);
          expect(node.firstChild?.type.name).toBe("math_inline");
        },
      },
      {
        label: "目录 [TOC]",
        query: "目录",
        assertSecond: (node) => {
          expect(node.type.name).toBe("toc");
        },
      },
      {
        label: "提示框：注意",
        query: "注意",
        assertSecond: (node) => {
          expect(node.type.name).toBe("callout");
          expect(node.attrs.calloutType).toBe("note");
          expect(node.textContent).toBe("");
        },
      },
    ];

    const paragraph = makeParagraph("hello");
    for (const c of cases) {
      const doc = schema.nodes.doc.create(null, [paragraph, makeParagraph(`/${c.query}`)]);
      const view = createView(doc);
      const detected = detectSlash(view);
      expect(detected).toMatchObject({ anchorPos: paragraph.nodeSize, query: c.query });

      getCommand(view, c.label).run(view, detected!.anchorPos);

      const after = view.state.doc;
      expect(after.childCount).toBe(2);
      expect(after.child(0).eq(paragraph)).toBe(true);
      c.assertSecond(after.child(1));
      view.destroy();
    }
  });

  it("非首段执行 YAML Front Matter 保留原段落并在文首插入 frontmatter", () => {
    const paragraph = makeParagraph("hello");
    const doc = schema.nodes.doc.create(null, [paragraph, makeParagraph("/frontmatter")]);
    const view = createView(doc);
    const detected = detectSlash(view);
    expect(detected).toMatchObject({ anchorPos: paragraph.nodeSize, query: "frontmatter" });

    getCommand(view, "YAML Front Matter").run(view, detected!.anchorPos);

    const after = view.state.doc;
    expect(after.childCount).toBe(3);
    expect(after.child(0).type.name).toBe("frontmatter");
    expect(after.child(1).eq(paragraph)).toBe(true);
    expect(after.child(2).type.name).toBe("paragraph");
    expect(after.child(2).textContent).toBe("");
    view.destroy();
  });

  it("非首段按 Esc 只清除 /query，不删除段落节点", () => {
    const plugin = slashMenuPlugin();
    const paragraph = makeParagraph("hello");
    // 第二段为空段落，光标在段首；输入 "/h1" 触发插件推导 active 状态
    const doc = schema.nodes.doc.create(null, [paragraph, makeParagraph()]);
    const state = EditorState.create({
      doc,
      selection: TextSelection.create(doc, paragraph.nodeSize + 1),
      plugins: [plugin],
    });
    const view = new EditorView(document.createElement("div"), { state });
    view.dispatch(view.state.tr.insertText("/h1"));
    expect(slashKey.getState(view.state)).toMatchObject({
      active: true,
      anchorPos: paragraph.nodeSize,
      query: "h1",
    });

    const event = new KeyboardEvent("keydown", { key: "Escape", cancelable: true });
    // ProseMirror 调用 EditorProps 处理器时以 plugin 实例作为 this
    const handled = plugin.props.handleKeyDown?.call(plugin, view, event);
    expect(handled).toBe(true);
    expect(event.defaultPrevented).toBe(true);

    const after = view.state.doc;
    expect(after.childCount).toBe(2);
    expect(after.child(0).eq(paragraph)).toBe(true);
    expect(after.child(1).type.name).toBe("paragraph");
    expect(after.child(1).textContent).toBe("");
    view.destroy();
  });

  it("列表项首段的斜杠块命令退出列表后落到列表后的新段落，不抛 invalid content", () => {
    const cases: Array<{
      label: string;
      query: string;
      assertTarget: (node: ProseNode) => void;
    }> = [
      {
        label: "标题 1",
        query: "h1",
        assertTarget: (node) => {
          expect(node.type.name).toBe("heading");
          expect(node.attrs.level).toBe(1);
        },
      },
      {
        label: "代码块",
        query: "代码",
        assertTarget: (node) => {
          expect(node.type.name).toBe("code_block");
          expect(node.attrs.language).toBe("text");
        },
      },
      {
        label: "Mermaid 图表",
        query: "mermaid",
        assertTarget: (node) => {
          expect(node.type.name).toBe("code_block");
          expect(node.attrs.language).toBe("mermaid");
        },
      },
      {
        label: "无序列表",
        query: "无序",
        assertTarget: (node) => expect(node.type.name).toBe("bullet_list"),
      },
      {
        label: "表格",
        query: "表格",
        assertTarget: (node) => {
          expect(node.type.name).toBe("table");
          expect(node.child(0).type.name).toBe("table_header_row");
          expect(node.child(1).type.name).toBe("table_row");
        },
      },
      {
        label: "引用块",
        query: "引用",
        assertTarget: (node) => expect(node.type.name).toBe("blockquote"),
      },
      {
        label: "分割线",
        query: "分割",
        assertTarget: (node) => expect(node.type.name).toBe("hr"),
      },
      {
        label: "块级公式",
        query: "块级",
        assertTarget: (node) => expect(node.type.name).toBe("math_display"),
      },
      {
        label: "目录 [TOC]",
        query: "目录",
        assertTarget: (node) => expect(node.type.name).toBe("toc"),
      },
      {
        label: "提示框：注意",
        query: "注意",
        assertTarget: (node) => expect(node.type.name).toBe("callout"),
      },
    ];

    for (const c of cases) {
      const doc = schema.nodes.doc.create(null, [
        schema.nodes.bullet_list.create(null, [
          schema.nodes.list_item.create(null, [makeParagraph(`/${c.query}`)]),
        ]),
      ]);
      const state = EditorState.create({
        doc,
        selection: TextSelection.create(doc, textEndPos(doc, `/${c.query}`)),
      });
      const view = new EditorView(document.createElement("div"), { state });
      const detected = detectSlash(view);
      expect(detected).toMatchObject({ query: c.query });
      getCommand(view, c.label).run(view, detected!.anchorPos);

      const after = view.state.doc;
      expect(after.childCount).toBe(2);
      expect(after.child(0).type.name).toBe("bullet_list");
      expect(after.child(0).firstChild?.type.name).toBe("list_item");
      expect(after.child(0).textContent).toBe("");
      c.assertTarget(after.child(1));
      view.destroy();
    }
  });

  it("列表项首段 /query 后仍有尾随文本时，尾随文本随目标块一起移出列表", () => {
    const doc = schema.nodes.doc.create(null, [
      schema.nodes.bullet_list.create(null, [
        schema.nodes.list_item.create(null, [makeParagraph("/h1 已有文本")]),
      ]),
    ]);
    const state = EditorState.create({
      doc,
      // 光标停在 "/h1" 之后、尾随文本 " 已有文本" 之前
      selection: TextSelection.create(doc, textEndPos(doc, "/h1 已有文本") - 5),
    });
    const view = new EditorView(document.createElement("div"), { state });
    const detected = detectSlash(view);
    expect(detected).toMatchObject({ query: "h1" });
    getCommand(view, "标题 1").run(view, detected!.anchorPos);

    const after = view.state.doc;
    expect(after.childCount).toBe(2);
    expect(after.child(0).type.name).toBe("bullet_list");
    expect(after.child(0).textContent).toBe("");
    expect(after.child(1).type.name).toBe("heading");
    expect(after.child(1).attrs.level).toBe(1);
    expect(after.child(1).textContent).toBe(" 已有文本");
    view.destroy();
  });

  it("尾随内容含 marks/hard_break 时代码块与 Mermaid 不抛错并保留原段落内容", () => {
    const strong = schema.marks.strong.create();
    for (const c of [
      { label: "代码块", language: "text" },
      { label: "Mermaid 图表", language: "mermaid" },
    ]) {
      const richDoc = schema.nodes.doc.create(null, [
        makeParagraph("hello"),
        schema.nodes.paragraph.create(null, [
          schema.text("/代码"),
          schema.text(" 粗体", [strong]),
          schema.nodes.hard_break.create(),
          schema.text("下一行"),
        ]),
      ]);
      const state = EditorState.create({
        doc: richDoc,
        selection: TextSelection.create(richDoc, textEndPos(richDoc, "/代码")),
      });
      const view = new EditorView(document.createElement("div"), { state });
      const detected = detectSlash(view);
      expect(detected).toMatchObject({ query: "代码" });
      getCommand(view, c.label).run(view, detected!.anchorPos);

      const after = view.state.doc;
      expect(after.childCount).toBe(3);
      expect(after.child(0).textContent).toBe("hello");
      expect(after.child(1).type.name).toBe("paragraph");
      expect(after.child(1).textContent).toBe(" 粗体下一行");
      expect(after.child(1).firstChild?.marks.some((m) => m.type.name === "strong")).toBe(true);
      expect(after.child(1).childCount).toBe(3);
      expect(after.child(1).child(1).type.name).toBe("hard_break");
      expect(after.child(2).type.name).toBe("code_block");
      expect(after.child(2).attrs.language).toBe(c.language);
      expect(after.child(2).textContent).toBe("");
      view.destroy();
    }
  });

  it("列表项首段尾随内容含 mark 时代码块命令不抛错", () => {
    const strong = schema.marks.strong.create();
    const doc = schema.nodes.doc.create(null, [
      schema.nodes.bullet_list.create(null, [
        schema.nodes.list_item.create(null, [
          schema.nodes.paragraph.create(null, [
            schema.text("/代码"),
            schema.text(" 粗体", [strong]),
          ]),
        ]),
      ]),
    ]);
    const state = EditorState.create({
      doc,
      selection: TextSelection.create(doc, textEndPos(doc, "/代码")),
    });
    const view = new EditorView(document.createElement("div"), { state });
    const detected = detectSlash(view);
    expect(detected).toMatchObject({ query: "代码" });
    getCommand(view, "代码块").run(view, detected!.anchorPos);

    const after = view.state.doc;
    expect(after.childCount).toBe(3);
    expect(after.child(0).type.name).toBe("bullet_list");
    expect(after.child(0).textContent).toBe("");
    expect(after.child(1).type.name).toBe("paragraph");
    expect(after.child(1).textContent).toBe(" 粗体");
    expect(after.child(2).type.name).toBe("code_block");
    expect(after.child(2).attrs.language).toBe("text");
    view.destroy();
  });

  it("列表项第二个段落可直接转换，无需退出列表", () => {
    const first = makeParagraph("列表首段");
    const doc = schema.nodes.doc.create(null, [
      schema.nodes.bullet_list.create(null, [
        schema.nodes.list_item.create(null, [first, makeParagraph("/h1")]),
      ]),
    ]);
    const state = EditorState.create({
      doc,
      selection: TextSelection.create(doc, textEndPos(doc, "/h1")),
    });
    const view = new EditorView(document.createElement("div"), { state });
    const detected = detectSlash(view);
    expect(detected?.query).toBe("h1");
    getCommand(view, "标题 1").run(view, detected!.anchorPos);

    const after = view.state.doc;
    expect(after.childCount).toBe(1);
    const listItem = after.child(0).firstChild!;
    expect(listItem.childCount).toBe(2);
    expect(listItem.child(0).eq(first)).toBe(true);
    expect(listItem.child(1).type.name).toBe("heading");
    expect(listItem.child(1).attrs.level).toBe(1);
    expect(listItem.child(1).textContent).toBe("");
    view.destroy();
  });

  it("表格单元格与表头单元格内不触发斜杠菜单", () => {
    const docs = [
      schema.nodes.doc.create(null, [
        schema.nodes.table.create(null, [
          schema.nodes.table_header_row.create(null, [
            schema.nodes.table_header.create(null, [makeParagraph("表头")]),
          ]),
          schema.nodes.table_row.create(null, [
            schema.nodes.table_cell.create(null, [makeParagraph("/h1")]),
          ]),
        ]),
      ]),
      schema.nodes.doc.create(null, [
        schema.nodes.table.create(null, [
          schema.nodes.table_header_row.create(null, [
            schema.nodes.table_header.create(null, [makeParagraph("/h1")]),
          ]),
          schema.nodes.table_row.create(null, [
            schema.nodes.table_cell.create(null, [makeParagraph("单元格")]),
          ]),
        ]),
      ]),
    ];
    for (const doc of docs) {
      const state = EditorState.create({
        doc,
        selection: TextSelection.create(doc, textEndPos(doc, "/h1")),
      });
      const view = new EditorView(document.createElement("div"), { state });
      expect(detectSlash(view)).toBeNull();
      view.destroy();
    }
  });

  it("段落开头有 hard_break 或行内原子节点时，后续 /query 不触发斜杠菜单", () => {
    const docs = [
      schema.nodes.doc.create(null, [
        schema.nodes.paragraph.create(null, [schema.nodes.hard_break.create(), schema.text("/h1")]),
      ]),
      schema.nodes.doc.create(null, [
        schema.nodes.paragraph.create(null, [schema.nodes.math_inline.create(), schema.text("/h1")]),
      ]),
    ];
    for (const doc of docs) {
      const state = EditorState.create({
        doc,
        selection: TextSelection.create(doc, textEndPos(doc, "/h1")),
      });
      const view = new EditorView(document.createElement("div"), { state });
      expect(detectSlash(view)).toBeNull();
      view.destroy();
    }
  });
});
