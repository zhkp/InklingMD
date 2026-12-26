// block-commands 块级插入命令测试
// 重点验证：
// - v1.2.6 insertMathBlock：插入空 math_display 节点后自动选中并触发 dblclick 进入编辑模式
// - v1.2.7 修复多项边界 bug：
//   * deleteCurrentBlock 对 NodeSelection（frontmatter/toc/hr）正确删除
//   * insertBlockHere 在文档末尾块不抛 "there is no position after the top-level node"
//   * wrapListBlock 在列表内不重复 wrap（避免 invalid content for node list_item）
//   * wrapBlock/wrapListBlock 在 code_block/atom 节点内不 wrap（避免 content does not fit）

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { Schema } from "@milkdown/kit/prose/model";
import { EditorState, NodeSelection, TextSelection, AllSelection } from "@milkdown/kit/prose/state";
import { EditorView } from "@milkdown/kit/prose/view";
import {
  insertMathBlock,
  insertInlineMath,
  insertHr,
  deleteCurrentBlock,
  wrapBulletList,
  wrapOrderedList,
  wrapBlockquote,
  turnIntoCodeBlock,
  turnIntoHeading,
  turnIntoMermaid,
  exitListIfNeeded,
} from "../../src/components/Editor/block-commands";

// 构建完整 schema：覆盖所有被测命令涉及的节点类型
function makeSchema() {
  return new Schema({
    nodes: {
      doc: { content: "(paragraph | heading | math_display | math_inline_seq | hr | blockquote | bullet_list | ordered_list | code_block | frontmatter | toc | table)*" },
      paragraph: {
        group: "block",
        content: "inline*",
        toDOM: () => ["p", 0],
        parseDOM: [{ tag: "p" }],
      },
      text: { group: "inline" },
      math_inline: {
        group: "inline",
        inline: true,
        atom: true,
        attrs: { value: { default: "" } },
        toDOM: () => ["span", 0],
        parseDOM: [{ tag: "span" }],
      },
      hardbreak: {
        group: "inline",
        inline: true,
        selectable: false,
        attrs: { isInline: { default: false } },
        toDOM: () => ["br"],
      },
      image: {
        group: "inline",
        inline: true,
        atom: true,
        marks: "",
        attrs: {
          src: { default: "" },
          alt: { default: "" },
          title: { default: "" },
        },
        toDOM: () => ["img"],
      },
      // 仅用于让 doc.content 接受 math_inline 顶层块（实际不会出现，占位）
      math_inline_seq: {
        group: "block",
        content: "math_inline",
        toDOM: () => ["div", 0],
        parseDOM: [{ tag: "div.seq" }],
      },
      heading: {
        group: "block",
        content: "inline*",
        attrs: { level: { default: 1 } },
        toDOM: () => ["h1", 0],
        parseDOM: [{ tag: "h1" }],
      },
      math_display: {
        group: "block",
        atom: true,
        attrs: { value: { default: "" }, number: { default: null } },
        toDOM: () => ["div", 0],
        parseDOM: [{ tag: "div" }],
      },
      hr: {
        group: "block",
        toDOM: () => ["hr"],
        parseDOM: [{ tag: "hr" }],
      },
      blockquote: {
        group: "block",
        content: "block+",
        toDOM: () => ["blockquote", 0],
        parseDOM: [{ tag: "blockquote" }],
      },
      bullet_list: {
        group: "block",
        content: "list_item+",
        toDOM: () => ["ul", 0],
        parseDOM: [{ tag: "ul" }],
      },
      ordered_list: {
        group: "block",
        content: "list_item+",
        toDOM: () => ["ol", 0],
        parseDOM: [{ tag: "ol" }],
      },
      list_item: {
        content: "paragraph block*",
        toDOM: () => ["li", 0],
        parseDOM: [{ tag: "li" }],
      },
      code_block: {
        group: "block",
        content: "text*",
        code: true,
        marks: "",
        attrs: { language: { default: "text" } },
        toDOM: () => ["pre", ["code", 0]],
        parseDOM: [{ tag: "pre" }],
      },
      frontmatter: {
        group: "block",
        atom: true,
        attrs: { value: { default: "" } },
        toDOM: () => ["div", 0],
        parseDOM: [{ tag: "div" }],
      },
      toc: {
        group: "block",
        atom: true,
        attrs: {},
        toDOM: () => ["div", { "data-toc": "" }],
        parseDOM: [{ tag: "div" }],
      },
      table: {
        group: "block",
        content: "table_header_row table_row+",
        toDOM: () => ["table", ["tbody", 0]],
        parseDOM: [{ tag: "table" }],
      },
      table_header_row: {
        content: "(table_header)*",
        toDOM: () => ["tr", 0],
        parseDOM: [{ tag: "tr" }],
      },
      table_header: {
        content: "paragraph",
        toDOM: () => ["th", 0],
        parseDOM: [{ tag: "th" }],
      },
      table_row: {
        content: "(table_cell)*",
        toDOM: () => ["tr", 0],
        parseDOM: [{ tag: "tr" }],
      },
      table_cell: {
        content: "paragraph",
        toDOM: () => ["td", 0],
        parseDOM: [{ tag: "td" }],
      },
    },
    marks: {
      strong: {
        toDOM: () => ["strong", 0],
        parseDOM: [{ tag: "strong" }],
      },
    },
  });
}

// 构造假 EditorView
function makeView(schema: Schema, docContent: any[], selection?: { from: number; to?: number }) {
  const doc = schema.nodes.doc.create(null, docContent);
  const state = EditorState.create({
    doc,
    selection: selection
      ? TextSelection.create(doc, selection.from, selection.to ?? selection.from)
      : TextSelection.create(doc, 1),
  });
  const root = document.createElement("div");
  document.body.appendChild(root);
  const view = new EditorView(root, { state });
  view.nodeDOM = vi.fn((_pos: number) => {
    const el = document.createElement("div");
    el.dispatchEvent = vi.fn();
    return el;
  }) as any;
  return { view, root };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("insertMathBlock", () => {
  it("在空段落处插入 math_display 节点（替换空段落）", () => {
    const schema = makeSchema();
    const { view } = makeView(schema, [schema.nodes.paragraph.create()]);
    insertMathBlock(view);
    expect(view.state.doc.firstChild?.type.name).toBe("math_display");
    view.destroy();
  });

  it("插入后调度 NodeSelection 选中新节点（requestAnimationFrame）", () => {
    const schema = makeSchema();
    const { view } = makeView(schema, [schema.nodes.paragraph.create()]);
    insertMathBlock(view);
    expect(view.state.doc.firstChild?.type.name).toBe("math_display");
    vi.runAllTimers();
    expect(view.state.selection instanceof NodeSelection).toBe(true);
    if (view.state.selection instanceof NodeSelection) {
      expect(view.state.selection.from).toBe(0);
    }
    view.destroy();
  });

  it("插入后触发 dblclick 事件进入编辑模式（nodeDOM.dispatchEvent 被调用）", () => {
    const schema = makeSchema();
    const { view } = makeView(schema, [schema.nodes.paragraph.create()]);
    insertMathBlock(view);
    vi.runAllTimers();
    expect(view.nodeDOM).toHaveBeenCalled();
    view.destroy();
  });

  it("在非空段落插入 math_display（插到当前块之后）", () => {
    const schema = makeSchema();
    const para = schema.nodes.paragraph.create(null, [schema.text("hello")]);
    const { view } = makeView(schema, [para]);
    insertMathBlock(view);
    expect(view.state.doc.child(0).type.name).toBe("paragraph");
    expect(view.state.doc.child(1).type.name).toBe("math_display");
    view.destroy();
  });

  it("在文档最后一个块（非空段落）插入不抛错（v1.2.7 修复 there is no position after top-level node）", () => {
    const schema = makeSchema();
    const para = schema.nodes.paragraph.create(null, [schema.text("end")]);
    const { view } = makeView(schema, [para], { from: 4 });
    expect(() => insertMathBlock(view)).not.toThrow();
    // math_display 应插到末尾
    expect(view.state.doc.lastChild?.type.name).toBe("math_display");
    view.destroy();
  });

  it("schema 无 math_display 时不报错（静默返回）", () => {
    const schema = new Schema({
      nodes: {
        doc: { content: "paragraph*" },
        paragraph: {
          group: "block",
          content: "text*",
          toDOM: () => ["p", 0],
          parseDOM: [{ tag: "p" }],
        },
        text: { group: "inline" },
      },
    });
    const { view } = makeView(schema, [schema.nodes.paragraph.create()]);
    expect(() => insertMathBlock(view)).not.toThrow();
    view.destroy();
  });
});

describe("insertHr（对照组）", () => {
  it("在空段落处插入 hr 节点", () => {
    const schema = makeSchema();
    const { view } = makeView(schema, [schema.nodes.paragraph.create()]);
    insertHr(view);
    expect(view.state.doc.firstChild?.type.name).toBe("hr");
    view.destroy();
  });

  it("在文档最后一个块插入 hr 不抛错（v1.2.7 修复）", () => {
    const schema = makeSchema();
    const para = schema.nodes.paragraph.create(null, [schema.text("end")]);
    const { view } = makeView(schema, [para], { from: 4 });
    expect(() => insertHr(view)).not.toThrow();
    expect(view.state.doc.lastChild?.type.name).toBe("hr");
    view.destroy();
  });
});

describe("deleteCurrentBlock", () => {
  it("通过 NodeSelection 删除 frontmatter（点击元数据后删除）", () => {
    const schema = makeSchema();
    const fm = schema.nodes.frontmatter.create({ value: "title: test" });
    const para = schema.nodes.paragraph.create(null, [schema.text("正文")]);
    const doc = schema.nodes.doc.create(null, [fm, para]);
    const state = EditorState.create({
      doc,
      selection: NodeSelection.create(doc, 0),
    });
    const root = document.createElement("div");
    document.body.appendChild(root);
    const view = new EditorView(root, { state });
    deleteCurrentBlock(view);
    // frontmatter 应被删除，只剩 paragraph
    expect(view.state.doc.childCount).toBe(1);
    expect(view.state.doc.firstChild?.type.name).toBe("paragraph");
    view.destroy();
  });

  it("通过 NodeSelection 删除 toc（点击目录块后删除）", () => {
    const schema = makeSchema();
    const toc = schema.nodes.toc.create();
    const para = schema.nodes.paragraph.create(null, [schema.text("正文")]);
    const doc = schema.nodes.doc.create(null, [toc, para]);
    const state = EditorState.create({
      doc,
      selection: NodeSelection.create(doc, 0),
    });
    const root = document.createElement("div");
    document.body.appendChild(root);
    const view = new EditorView(root, { state });
    deleteCurrentBlock(view);
    expect(view.state.doc.childCount).toBe(1);
    expect(view.state.doc.firstChild?.type.name).toBe("paragraph");
    view.destroy();
  });

  it("通过 NodeSelection 删除 hr", () => {
    const schema = makeSchema();
    const para1 = schema.nodes.paragraph.create(null, [schema.text("第一段")]);
    const hr = schema.nodes.hr.create();
    const para2 = schema.nodes.paragraph.create(null, [schema.text("第二段")]);
    const doc = schema.nodes.doc.create(null, [para1, hr, para2]);
    const state = EditorState.create({
      doc,
      selection: NodeSelection.create(doc, para1.nodeSize),
    });
    const root = document.createElement("div");
    document.body.appendChild(root);
    const view = new EditorView(root, { state });
    deleteCurrentBlock(view);
    // hr 应被删除，剩 para1 和 para2
    expect(view.state.doc.childCount).toBe(2);
    expect(view.state.doc.child(0).type.name).toBe("paragraph");
    expect(view.state.doc.child(1).type.name).toBe("paragraph");
    view.destroy();
  });

  it("通过 TextSelection 删除普通段落", () => {
    const schema = makeSchema();
    const para1 = schema.nodes.paragraph.create(null, [schema.text("第一段")]);
    const para2 = schema.nodes.paragraph.create(null, [schema.text("第二段")]);
    const { view } = makeView(schema, [para1, para2], { from: 1 });
    deleteCurrentBlock(view);
    expect(view.state.doc.childCount).toBe(1);
    expect(view.state.doc.firstChild?.textContent).toBe("第二段");
    view.destroy();
  });

  it("删除唯一块后补空段落（文档不为空）", () => {
    const schema = makeSchema();
    const para = schema.nodes.paragraph.create(null, [schema.text("唯一")]);
    const { view } = makeView(schema, [para], { from: 1 });
    deleteCurrentBlock(view);
    expect(view.state.doc.childCount).toBe(1);
    expect(view.state.doc.firstChild?.type.name).toBe("paragraph");
    expect(view.state.doc.firstChild?.content.size).toBe(0);
    view.destroy();
  });

  it("删除第一个块（topPos=0）光标定位不抛错", () => {
    const schema = makeSchema();
    const para1 = schema.nodes.paragraph.create(null, [schema.text("第一")]);
    const para2 = schema.nodes.paragraph.create(null, [schema.text("第二")]);
    const { view } = makeView(schema, [para1, para2], { from: 1 });
    expect(() => deleteCurrentBlock(view)).not.toThrow();
    expect(view.state.doc.firstChild?.textContent).toBe("第二");
    view.destroy();
  });
});

// v2.3.8 修复 #65：多级嵌套列表中删除块应删当前 list_item，而非整个顶级列表
describe("deleteCurrentBlock 列表子项精准删除（#65）", () => {
  // 支持嵌套列表的 schema：list_item 允许 段落 + 子列表
  function makeNestedSchema() {
    return new Schema({
      nodes: {
        doc: { content: "(paragraph | bullet_list | ordered_list)*" },
        paragraph: {
          group: "block",
          content: "text*",
          toDOM: () => ["p", 0],
          parseDOM: [{ tag: "p" }],
        },
        text: { group: "inline" },
        bullet_list: {
          group: "block",
          content: "list_item+",
          toDOM: () => ["ul", 0],
          parseDOM: [{ tag: "ul" }],
        },
        ordered_list: {
          group: "block",
          content: "list_item+",
          toDOM: () => ["ol", 0],
          parseDOM: [{ tag: "ol" }],
        },
        list_item: {
          content: "paragraph (bullet_list | ordered_list)*",
          toDOM: () => ["li", 0],
          parseDOM: [{ tag: "li" }],
        },
      },
    });
  }

  it("多项列表中删除当前子项，不删整个列表", () => {
    const schema = makeNestedSchema();
    const liA = schema.nodes.list_item.create(null, [
      schema.nodes.paragraph.create(null, [schema.text("A")]),
    ]);
    const liB = schema.nodes.list_item.create(null, [
      schema.nodes.paragraph.create(null, [schema.text("B")]),
    ]);
    const ul = schema.nodes.bullet_list.create(null, [liA, liB]);
    // doc: ul(0) > liA(1)>para(2)>"A"(3), liB(6)>para(7)>"B"(8)
    const { view } = makeView(schema, [ul], { from: 8 });
    deleteCurrentBlock(view);
    const doc = view.state.doc;
    expect(doc.childCount).toBe(1);
    expect(doc.firstChild?.type.name).toBe("bullet_list");
    expect(doc.firstChild?.childCount).toBe(1);
    expect(doc.firstChild?.firstChild?.textContent).toBe("A");
    view.destroy();
  });

  it("父列表只有当前一个子项时删除整个列表（不留空列表）", () => {
    const schema = makeNestedSchema();
    const li = schema.nodes.list_item.create(null, [
      schema.nodes.paragraph.create(null, [schema.text("only")]),
    ]);
    const ul = schema.nodes.bullet_list.create(null, [li]);
    const after = schema.nodes.paragraph.create(null, [schema.text("after")]);
    const { view } = makeView(schema, [ul, after], { from: 3 });
    deleteCurrentBlock(view);
    const doc = view.state.doc;
    expect(doc.childCount).toBe(1);
    expect(doc.firstChild?.type.name).toBe("paragraph");
    expect(doc.firstChild?.textContent).toBe("after");
    view.destroy();
  });

  it("嵌套列表中删除子项：只删子项所在的嵌套列表，顶级列表与其他项保留", () => {
    const schema = makeNestedSchema();
    // ul > liA[para "A", ul[liA1[para "A1"]]], liB[para "B"]
    const nestedLi = schema.nodes.list_item.create(null, [
      schema.nodes.paragraph.create(null, [schema.text("A1")]),
    ]);
    const nestedUl = schema.nodes.bullet_list.create(null, [nestedLi]);
    const liA = schema.nodes.list_item.create(null, [
      schema.nodes.paragraph.create(null, [schema.text("A")]),
      nestedUl,
    ]);
    const liB = schema.nodes.list_item.create(null, [
      schema.nodes.paragraph.create(null, [schema.text("B")]),
    ]);
    const ul = schema.nodes.bullet_list.create(null, [liA, liB]);
    // doc: ul(0) > liA(1)>para(2)>"A"(3..4)、nestedUl(5)>li(6)>para(7)>"A1"(8..10)
    // liA 之后 liB(14)>para(15)>"B"(16)
    const { view } = makeView(schema, [ul], { from: 8 });
    deleteCurrentBlock(view);
    const doc = view.state.doc;
    expect(doc.childCount).toBe(1);
    expect(doc.firstChild?.type.name).toBe("bullet_list");
    // 顶级列表仍含 A、B 两项
    expect(doc.firstChild?.childCount).toBe(2);
    // A 项只剩段落，嵌套子列表被删除
    const firstLi = doc.firstChild?.firstChild!;
    expect(firstLi.childCount).toBe(1);
    expect(firstLi.firstChild?.textContent).toBe("A");
    view.destroy();
  });
});

describe("wrapListBlock / wrapBlockquote 边界修复", () => {
  it("在普通段落 wrap 无序列表", () => {
    const schema = makeSchema();
    const para = schema.nodes.paragraph.create(null, [schema.text("hello")]);
    const { view } = makeView(schema, [para], { from: 1 });
    wrapBulletList(view);
    expect(view.state.doc.firstChild?.type.name).toBe("bullet_list");
    view.destroy();
  });

  it("已在列表内时再点列表不重复 wrap（v1.2.7 修复 invalid content for node list_item）", () => {
    const schema = makeSchema();
    const para = schema.nodes.paragraph.create(null, [schema.text("item")]);
    const li = schema.nodes.list_item.create(null, [para]);
    const ul = schema.nodes.bullet_list.create(null, [li]);
    // doc: ul(0) > li(1) > para(2) > text(3..7)
    // paragraph 内部光标在 pos=3
    const { view } = makeView(schema, [ul], { from: 3 });
    expect(() => wrapBulletList(view)).not.toThrow();
    // 不产生嵌套，仍是单层 bullet_list
    expect(view.state.doc.firstChild?.type.name).toBe("bullet_list");
    expect(view.state.doc.firstChild?.childCount).toBe(1);
    view.destroy();
  });

  it("已在无序列表内点有序列表不报错", () => {
    const schema = makeSchema();
    const para = schema.nodes.paragraph.create(null, [schema.text("item")]);
    const li = schema.nodes.list_item.create(null, [para]);
    const ul = schema.nodes.bullet_list.create(null, [li]);
    const { view } = makeView(schema, [ul], { from: 3 });
    expect(() => wrapOrderedList(view)).not.toThrow();
    view.destroy();
  });

  it("在 code_block 内点列表不报错（v1.2.7 修复 content does not fit in gap）", () => {
    const schema = makeSchema();
    const cb = schema.nodes.code_block.create(null, [schema.text("code")]);
    // doc: code_block(0) > text(1..5)，光标在 code_block 内部 pos=1
    const { view } = makeView(schema, [cb], { from: 1 });
    expect(() => wrapBulletList(view)).not.toThrow();
    // code_block 不被 wrap，仍是 code_block
    expect(view.state.doc.firstChild?.type.name).toBe("code_block");
    view.destroy();
  });

  it("在 code_block 内点引用不报错", () => {
    const schema = makeSchema();
    const cb = schema.nodes.code_block.create(null, [schema.text("code")]);
    const { view } = makeView(schema, [cb], { from: 1 });
    expect(() => wrapBlockquote(view)).not.toThrow();
    expect(view.state.doc.firstChild?.type.name).toBe("code_block");
    view.destroy();
  });

  it("在 atom 节点（math_display）上点列表不报错", () => {
    const schema = makeSchema();
    const math = schema.nodes.math_display.create({ value: "x^2" });
    const para = schema.nodes.paragraph.create();
    const doc = schema.nodes.doc.create(null, [math, para]);
    const state = EditorState.create({
      doc,
      selection: NodeSelection.create(doc, 0),
    });
    const root = document.createElement("div");
    document.body.appendChild(root);
    const view = new EditorView(root, { state });
    expect(() => wrapBulletList(view)).not.toThrow();
    view.destroy();
  });
});

// v1.2.8 新增：行内公式插入、列表内退出后转换块类型
describe("insertInlineMath（v1.2.8）", () => {
  it("在段落光标处插入 math_inline 节点", () => {
    const schema = makeSchema();
    const para = schema.nodes.paragraph.create(null, [schema.text("ab")]);
    // doc: paragraph(0) > text "ab"(1..3)，光标在 pos=2（a 与 b 之间）
    const { view } = makeView(schema, [para], { from: 2 });
    insertInlineMath(view);
    // 段落内应含 text + math_inline
    const paraNode = view.state.doc.firstChild!;
    const types: string[] = [];
    paraNode.content.forEach((c: any) => types.push(c.type.name));
    expect(types).toContain("math_inline");
    view.destroy();
  });

  it("插入后调度 NodeSelection 选中行内公式（requestAnimationFrame）", () => {
    const schema = makeSchema();
    const para = schema.nodes.paragraph.create(null, [schema.text("ab")]);
    const { view } = makeView(schema, [para], { from: 2 });
    insertInlineMath(view);
    vi.runAllTimers();
    expect(view.state.selection instanceof NodeSelection).toBe(true);
    view.destroy();
  });

  it("schema 无 math_inline 时静默返回不抛错", () => {
    const schema = new Schema({
      nodes: {
        doc: { content: "paragraph*" },
        paragraph: {
          group: "block",
          content: "text*",
          toDOM: () => ["p", 0],
          parseDOM: [{ tag: "p" }],
        },
        text: { group: "inline" },
      },
    });
    const para = schema.nodes.paragraph.create(null, [schema.text("x")]);
    const { view } = makeView(schema, [para], { from: 1 });
    expect(() => insertInlineMath(view)).not.toThrow();
    view.destroy();
  });
});

describe("exitListIfNeeded / 列表内转换块类型（v1.2.8）", () => {
  it("在列表内调用 exitListIfNeeded 后追加空段落并移出光标", () => {
    const schema = makeSchema();
    const para = schema.nodes.paragraph.create(null, [schema.text("item")]);
    const li = schema.nodes.list_item.create(null, [para]);
    const ul = schema.nodes.bullet_list.create(null, [li]);
    const { view } = makeView(schema, [ul], { from: 3 });
    const exited = exitListIfNeeded(view);
    expect(exited).toBe(true);
    // doc 应变成 bullet_list + paragraph
    expect(view.state.doc.childCount).toBe(2);
    expect(view.state.doc.child(0).type.name).toBe("bullet_list");
    expect(view.state.doc.child(1).type.name).toBe("paragraph");
    view.destroy();
  });

  it("不在列表内时 exitListIfNeeded 返回 false", () => {
    const schema = makeSchema();
    const para = schema.nodes.paragraph.create(null, [schema.text("hello")]);
    const { view } = makeView(schema, [para], { from: 1 });
    expect(exitListIfNeeded(view)).toBe(false);
    view.destroy();
  });

  it("列表内点代码块按钮不报错（v1.2.8 修复 invalid content for node list_item）", () => {
    const schema = makeSchema();
    const para = schema.nodes.paragraph.create(null, [schema.text("item")]);
    const li = schema.nodes.list_item.create(null, [para]);
    const ul = schema.nodes.bullet_list.create(null, [li]);
    const { view } = makeView(schema, [ul], { from: 3 });
    expect(() => turnIntoCodeBlock(view)).not.toThrow();
    // 转换发生在退出列表后的新段落上，list 保留，后接 code_block
    expect(view.state.doc.child(0).type.name).toBe("bullet_list");
    expect(view.state.doc.child(1).type.name).toBe("code_block");
    view.destroy();
  });

  it("列表内点标题按钮不报错", () => {
    const schema = makeSchema();
    const para = schema.nodes.paragraph.create(null, [schema.text("item")]);
    const li = schema.nodes.list_item.create(null, [para]);
    const ol = schema.nodes.ordered_list.create(null, [li]);
    const { view } = makeView(schema, [ol], { from: 3 });
    expect(() => turnIntoHeading(view, 2)).not.toThrow();
    expect(view.state.doc.child(0).type.name).toBe("ordered_list");
    expect(view.state.doc.child(1).type.name).toBe("heading");
    view.destroy();
  });
});

describe("turnIntoCodeBlock / turnIntoMermaid 内容合法性兜底（PR #494 评审）", () => {
  const commands = [
    { name: "代码块", language: "text", run: turnIntoCodeBlock },
    { name: "Mermaid 图表", language: "mermaid", run: turnIntoMermaid },
  ];

  function makeInvalidParagraphs() {
    const schema = makeSchema();
    const strong = schema.marks.strong.create();
    return {
      schema,
      cases: [
        {
          name: "strong mark",
          node: schema.nodes.paragraph.create(null, [schema.text("粗体", [strong])]),
        },
        {
          name: "hardbreak",
          node: schema.nodes.paragraph.create(null, [
            schema.text("第一行"),
            schema.nodes.hardbreak.create(),
            schema.text("第二行"),
          ]),
        },
        {
          name: "math_inline atom",
          node: schema.nodes.paragraph.create(null, [
            schema.text("前"),
            schema.nodes.math_inline.create(),
            schema.text("后"),
          ]),
        },
        {
          name: "image atom",
          node: schema.nodes.paragraph.create(null, [
            schema.text("图前"),
            schema.nodes.image.create({ src: "x.png", alt: "x" }),
            schema.text("图后"),
          ]),
        },
      ],
    };
  }

  for (const cmd of commands) {
    for (const kind of ["strong mark", "hardbreak", "math_inline atom", "image atom"]) {
      it(`${cmd.name} 遇到${kind}段落不抛错，保留原段落并在其后插入空代码块`, () => {
        const { schema, cases } = makeInvalidParagraphs();
        const target = cases.find((c) => c.name === kind)!.node;
        const prev = schema.nodes.paragraph.create(null, [schema.text("hello")]);
        // 第二段内容起点：前一段 nodeSize 之后
        const from = prev.nodeSize + 1;
        const { view } = makeView(schema, [prev, target], { from });

        expect(() => cmd.run(view)).not.toThrow();

        const doc = view.state.doc;
        expect(doc.childCount).toBe(3);
        expect(doc.child(0).textContent).toBe("hello");
        // 原段落完整保留（含 marks / hardbreak / 行内 atom）
        expect(doc.child(1).eq(target)).toBe(true);
        expect(doc.child(2).type.name).toBe("code_block");
        expect(doc.child(2).attrs.language).toBe(cmd.language);
        expect(doc.child(2).textContent).toBe("");
        view.destroy();
      });
    }

    it(`${cmd.name} 对纯文本段落仍原地转换为代码块并保留文本`, () => {
      const schema = makeSchema();
      const prev = schema.nodes.paragraph.create(null, [schema.text("hello")]);
      const target = schema.nodes.paragraph.create(null, [schema.text("/plain")]);
      const { view } = makeView(schema, [prev, target], { from: prev.nodeSize + 1 });

      expect(() => cmd.run(view)).not.toThrow();

      const doc = view.state.doc;
      expect(doc.childCount).toBe(2);
      expect(doc.child(0).eq(prev)).toBe(true);
      expect(doc.child(1).type.name).toBe("code_block");
      expect(doc.child(1).attrs.language).toBe(cmd.language);
      expect(doc.child(1).textContent).toBe("/plain");
      view.destroy();
    });

    it(`${cmd.name} 在 AllSelection 下安全 no-op 不抛错`, () => {
      const schema = makeSchema();
      const para = schema.nodes.paragraph.create(null, [schema.text("hello")]);
      const { view } = makeView(schema, [para], { from: 2 });
      view.dispatch(view.state.tr.setSelection(new AllSelection(view.state.doc)));
      const before = view.state.doc;
      expect(() => cmd.run(view)).not.toThrow();
      expect(view.state.doc.eq(before)).toBe(true);
      view.destroy();
    });

    it(`${cmd.name} 选中顶层 atom 节点时安全 no-op 不抛错`, () => {
      const schema = makeSchema();
      const doc = schema.nodes.doc.create(null, [schema.nodes.hr.create()]);
      const view = new EditorView(document.createElement("div"), {
        state: EditorState.create({ doc, selection: NodeSelection.create(doc, 0) }),
      });
      expect(() => cmd.run(view)).not.toThrow();
      expect(view.state.doc.eq(doc)).toBe(true);
      view.destroy();
    });

    for (const kind of ["纯文本", "strong mark"]) {
      it(`${cmd.name} 在表格单元格（${kind}）内保持原段落且不崩溃`, () => {
        const schema = makeSchema();
        const strong = schema.marks.strong.create();
        const cellPara =
          kind === "纯文本"
            ? schema.nodes.paragraph.create(null, [schema.text("cell")])
            : schema.nodes.paragraph.create(null, [schema.text("cell", [strong])]);
        const { doc, table, cursor } = makeTableDoc(schema, cellPara);
        const { view } = makeView(schema, [table], { from: cursor });

        expect(() => cmd.run(view)).not.toThrow();
        expect(view.state.doc.eq(doc)).toBe(true);
        view.destroy();
      });
    }
  }

  it("表格单元格内点标题按钮安全 no-op 不抛错", () => {
    const schema = makeSchema();
    const cellPara = schema.nodes.paragraph.create(null, [schema.text("cell")]);
    const { doc, table, cursor } = makeTableDoc(schema, cellPara);
    const { view } = makeView(schema, [table], { from: cursor });

    expect(() => turnIntoHeading(view, 1)).not.toThrow();
    expect(view.state.doc.eq(doc)).toBe(true);
    view.destroy();
  });

  it("列表项第二段原地转换，不再退出列表或生成多余空块", () => {
    const schema = makeSchema();
    const first = schema.nodes.paragraph.create(null, [schema.text("first")]);
    const second = schema.nodes.paragraph.create(null, [schema.text("second")]);
    const ul = schema.nodes.bullet_list.create(null, [
      schema.nodes.list_item.create(null, [first, second]),
    ]);
    const cases = [
      {
        name: "代码块",
        run: turnIntoCodeBlock,
        assert: (node: any) => {
          expect(node.type.name).toBe("code_block");
          expect(node.attrs.language).toBe("text");
        },
      },
      {
        name: "Mermaid",
        run: turnIntoMermaid,
        assert: (node: any) => {
          expect(node.type.name).toBe("code_block");
          expect(node.attrs.language).toBe("mermaid");
        },
      },
      {
        name: "标题 2",
        run: (view: EditorView) => turnIntoHeading(view, 2),
        assert: (node: any) => {
          expect(node.type.name).toBe("heading");
          expect(node.attrs.level).toBe(2);
        },
      },
    ];
    for (const c of cases) {
      // 第二段在 bullet_list(1) + list_item(1) + first.nodeSize 之后的段落内容起点
      const cursor = 2 + first.nodeSize + 1;
      const { view } = makeView(schema, [ul], { from: cursor });
      expect(() => c.run(view)).not.toThrow();

      const doc = view.state.doc;
      expect(doc.childCount).toBe(1);
      const li = doc.child(0).firstChild!;
      expect(li.childCount).toBe(2);
      expect(li.child(0).eq(first)).toBe(true);
      c.assert(li.child(1));
      expect(li.child(1).textContent).toBe("second");
      view.destroy();
    }
  });

  it("blockquote 内段落原地转换，不退出到外层", () => {
    const schema = makeSchema();
    const para = schema.nodes.paragraph.create(null, [schema.text("quote")]);
    const bq = schema.nodes.blockquote.create(null, [para]);
    // blockquote 位置 0，内容起点 1，段落在 pos 1，内容起点 2
    const { view } = makeView(schema, [bq], { from: 2 });
    expect(() => turnIntoCodeBlock(view)).not.toThrow();

    const doc = view.state.doc;
    expect(doc.childCount).toBe(1);
    expect(doc.child(0).type.name).toBe("blockquote");
    const inside = doc.child(0).firstChild!;
    expect(inside.type.name).toBe("code_block");
    expect(inside.attrs.language).toBe("text");
    expect(inside.textContent).toBe("quote");
    view.destroy();
  });

  it("容器内 NodeSelection 选中 atom 节点时工具栏转换安全 no-op", () => {
    const schema = makeSchema();
    const bq = schema.nodes.blockquote.create(null, [
      schema.nodes.math_display.create({ value: "x^2" }),
    ]);
    const doc = schema.nodes.doc.create(null, [bq]);
    const actions = [
      turnIntoCodeBlock,
      turnIntoMermaid,
      (view: EditorView) => turnIntoHeading(view, 1),
    ];
    for (const run of actions) {
      const view = new EditorView(document.createElement("div"), {
        state: EditorState.create({ doc, selection: NodeSelection.create(doc, 1) }),
      });
      expect(() => run(view)).not.toThrow();
      expect(view.state.doc.eq(doc)).toBe(true);
      view.destroy();
    }
  });

  it("跨列表项两段的选区以 $from 首段为准退出列表，不把目标块塞进两段之间", () => {
    const schema = makeSchema();
    const first = schema.nodes.paragraph.create(null, [schema.text("first")]);
    const second = schema.nodes.paragraph.create(null, [schema.text("second")]);
    const ul = schema.nodes.bullet_list.create(null, [
      schema.nodes.list_item.create(null, [first, second]),
    ]);
    // ul(0) > li(1) > p1(2) text(3..8); p2(9) text(10..16)，选区从首段跨到第二段
    const cases = [
      {
        run: turnIntoCodeBlock,
        assert: (node: any) => {
          expect(node.type.name).toBe("code_block");
          expect(node.attrs.language).toBe("text");
        },
      },
      {
        run: turnIntoMermaid,
        assert: (node: any) => {
          expect(node.type.name).toBe("code_block");
          expect(node.attrs.language).toBe("mermaid");
        },
      },
      {
        run: (view: EditorView) => turnIntoHeading(view, 2),
        assert: (node: any) => {
          expect(node.type.name).toBe("heading");
          expect(node.attrs.level).toBe(2);
        },
      },
    ];
    for (const c of cases) {
      const { view } = makeView(schema, [ul], { from: 4, to: 12 });
      expect(() => c.run(view)).not.toThrow();
      const doc = view.state.doc;
      expect(doc.childCount).toBe(2);
      expect(doc.child(0).eq(ul)).toBe(true);
      c.assert(doc.child(1));
      expect(doc.child(1).textContent).toBe("");
      view.destroy();
    }
  });

  it("跨代码块与段落的选区仍可整体 wrap 为引用块（不因起点在代码块内被误拦截）", () => {
    const schema = makeSchema();
    const cb = schema.nodes.code_block.create(null, [schema.text("code")]);
    const para = schema.nodes.paragraph.create(null, [schema.text("a")]);
    // code_block(0) text(1..5); paragraph(6) text(7..8)
    for (const [from, to] of [
      [2, 8],
      [8, 2],
    ]) {
      const { view } = makeView(schema, [cb, para], { from, to });
      expect(() => wrapBlockquote(view)).not.toThrow();
      const doc = view.state.doc;
      expect(doc.childCount).toBe(1);
      expect(doc.child(0).type.name).toBe("blockquote");
      expect(doc.child(0).childCount).toBe(2);
      expect(doc.child(0).child(0).type.name).toBe("code_block");
      expect(doc.child(0).child(0).textContent).toBe("code");
      expect(doc.child(0).child(1).type.name).toBe("paragraph");
      expect(doc.child(0).child(1).textContent).toBe("a");
      view.destroy();
    }
  });

  it("从列表首段跨到列表外段落时，不因拖选方向改变结果，退出列表后落到列表后", () => {
    const schema = makeSchema();
    const item = schema.nodes.paragraph.create(null, [schema.text("item")]);
    const ul = schema.nodes.bullet_list.create(null, [
      schema.nodes.list_item.create(null, [item]),
    ]);
    const after = schema.nodes.paragraph.create(null, [schema.text("after")]);
    // ul(0..10) 内 item 文本 3..7；after 段落(10) 文本 11..16
    const actions = [
      {
        run: turnIntoCodeBlock,
        assert: (node: any) => {
          expect(node.type.name).toBe("code_block");
          expect(node.attrs.language).toBe("text");
        },
      },
      {
        run: (view: EditorView) => turnIntoHeading(view, 2),
        assert: (node: any) => {
          expect(node.type.name).toBe("heading");
          expect(node.attrs.level).toBe(2);
        },
      },
    ];
    for (const [from, to] of [
      [4, 12],
      [12, 4],
    ]) {
      for (const action of actions) {
        const { view } = makeView(schema, [ul, after], { from, to });
        expect(() => action.run(view)).not.toThrow();
        const doc = view.state.doc;
        expect(doc.childCount).toBe(3);
        expect(doc.child(0).eq(ul)).toBe(true);
        action.assert(doc.child(1));
        expect(doc.child(1).textContent).toBe("");
        expect(doc.child(2).eq(after)).toBe(true);
        view.destroy();
      }
    }
  });

  it("跨两个独立列表的选区始终按起点所在列表退出并落块", () => {
    const schema = makeSchema();
    const p1 = schema.nodes.paragraph.create(null, [schema.text("one")]);
    const p2 = schema.nodes.paragraph.create(null, [schema.text("two")]);
    const ul1 = schema.nodes.bullet_list.create(null, [
      schema.nodes.list_item.create(null, [p1]),
    ]);
    const ul2 = schema.nodes.bullet_list.create(null, [
      schema.nodes.list_item.create(null, [p2]),
    ]);
    // ul1 占 0..9（"one" 3..6），ul2 占 9..18（"two" 12..15）
    for (const [from, to] of [
      [4, 13],
      [13, 4],
    ]) {
      const { view } = makeView(schema, [ul1, ul2], { from, to });
      expect(() => turnIntoCodeBlock(view)).not.toThrow();
      const doc = view.state.doc;
      expect(doc.childCount).toBe(3);
      expect(doc.child(0).eq(ul1)).toBe(true);
      expect(doc.child(1).type.name).toBe("code_block");
      expect(doc.child(1).attrs.language).toBe("text");
      expect(doc.child(1).textContent).toBe("");
      expect(doc.child(2).eq(ul2)).toBe(true);
      view.destroy();
    }
  });

  it("跨段落与代码块的选区 wrap 列表按 schema 校验：首节点为段落时合法，反之为代码块时静默忽略", () => {
    const schema = makeSchema();
    const para = schema.nodes.paragraph.create(null, [schema.text("a")]);
    const cb = schema.nodes.code_block.create(null, [schema.text("code")]);

    // 段落(0..3) 在前、代码块(3..9) 在后：选区 1..6 合法包成 ul>li(p, code_block)
    {
      const { view } = makeView(schema, [para, cb], { from: 1, to: 6 });
      expect(() => wrapBulletList(view)).not.toThrow();
      const doc = view.state.doc;
      expect(doc.childCount).toBe(1);
      expect(doc.child(0).type.name).toBe("bullet_list");
      const li = doc.child(0).firstChild!;
      expect(li.type.name).toBe("list_item");
      expect(li.childCount).toBe(2);
      expect(li.child(0).eq(para)).toBe(true);
      expect(li.child(1).eq(cb)).toBe(true);
      view.destroy();
    }

    // 代码块(0..6) 在前、段落(6..9) 在后：list_item 首节点不能是 code_block，抛错被 catch，文档不变
    const before = schema.nodes.doc.create(null, [cb, para]);
    {
      const { view } = makeView(schema, [cb, para], { from: 2, to: 8 });
      expect(() => wrapBulletList(view)).not.toThrow();
      expect(view.state.doc.eq(before)).toBe(true);
      view.destroy();
    }
  });
});

function makeTableDoc(schema: Schema, cellPara: any) {
  const table = schema.nodes.table.create(null, [
    schema.nodes.table_header_row.create(null, [
      schema.nodes.table_header.create(null, [
        schema.nodes.paragraph.create(null, [schema.text("表头")]),
      ]),
    ]),
    schema.nodes.table_row.create(null, [schema.nodes.table_cell.create(null, [cellPara])]),
  ]);
  const doc = schema.nodes.doc.create(null, [table]);
  let cursor = -1;
  doc.descendants((node, pos) => {
    if (node.isText && node.text === "cell") {
      cursor = pos;
      return false;
    }
    return true;
  });
  if (cursor < 0) throw new Error("table cell text not found");
  return { doc, table, cursor };
}

