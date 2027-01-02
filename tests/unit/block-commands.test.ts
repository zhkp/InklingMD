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
import { history, redo, undo } from "@milkdown/kit/prose/history";
import {
  insertMathBlock,
  insertInlineMath,
  insertHr,
  insertToc,
  deleteCurrentBlock,
  deleteBlockLabel,
  canLiftOutOfBlockquote,
  wrapBulletList,
  wrapOrderedList,
  wrapBlockquote,
  turnIntoCodeBlock,
  turnIntoHeading,
  turnIntoMermaid,
  exitListIfNeeded,
  toggleHeading,
  toggleBlockquote,
  toggleCodeBlock,
  toggleTaskList,
} from "../../src/components/Editor/block-commands";
import { blockDragPlugin } from "../../src/components/Editor/block-drag";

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
        attrs: { spread: { default: false } },
        toDOM: () => ["ul", 0],
        parseDOM: [{ tag: "ul" }],
      },
      ordered_list: {
        group: "block",
        content: "list_item+",
        attrs: { order: { default: 1 }, spread: { default: false } },
        toDOM: () => ["ol", 0],
        parseDOM: [{ tag: "ol" }],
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

describe("块级插入守卫：表格单元格内不拆表（#523 复审）", () => {
  it("表格单元格内 insertHr / insertMathBlock / insertToc 均安全 no-op，表格结构不变", () => {
    const schema = makeSchema();
    const cellPara = schema.nodes.paragraph.create(null, [schema.text("cell")]);
    for (const run of [insertHr, insertMathBlock, insertToc]) {
      const { doc, table, cursor } = makeTableDoc(schema, cellPara);
      const { view } = makeView(schema, [table], { from: cursor });
      expect(() => run(view)).not.toThrow();
      expect(view.state.doc.eq(doc)).toBe(true);
      expect(view.state.doc.firstChild?.type.name).toBe("table");
      expect(() => view.state.doc.check()).not.toThrow();
      view.destroy();
    }
  });

  it("表格空单元格内插入块同样 no-op（不替换段落、不拆表）", () => {
    const schema = makeSchema();
    const cell = schema.nodes.table_cell.create(null, [schema.nodes.paragraph.create()]);
    const table = schema.nodes.table.create(null, [
      schema.nodes.table_header_row.create(null, [
        schema.nodes.table_header.create(null, [schema.nodes.paragraph.create()]),
      ]),
      schema.nodes.table_row.create(null, [cell]),
    ]);
    const doc = schema.nodes.doc.create(null, [table]);
    let cellPos = -1;
    doc.descendants((node, pos) => {
      if (node.type.name === "table_cell") cellPos = pos;
      return true;
    });
    // table_cell > paragraph（空）内容起始位置
    const cursor = cellPos + 2;
    const { view } = makeView(schema, [table], { from: cursor });
    for (const run of [insertHr, insertMathBlock, insertToc]) {
      expect(() => run(view)).not.toThrow();
      expect(view.state.doc.eq(doc)).toBe(true);
    }
    view.destroy();
  });

  it("表外段落仍正常插入 hr / math_display / toc（守卫不过度限制）", () => {
    const schema = makeSchema();
    const para = schema.nodes.paragraph.create(null, [schema.text("正文")]);
    for (const [run, expected] of [
      [insertHr, "hr"],
      [insertMathBlock, "math_display"],
      [insertToc, "toc"],
    ] as const) {
      const { view } = makeView(schema, [para], { from: 2 });
      run(view);
      expect(view.state.doc.child(1).type.name).toBe(expected);
      view.destroy();
    }
  });

  it("行内公式：表格单元格段落内正常插入；代码块与原子节点选中时 no-op", () => {
    const schema = makeSchema();
    const cellPara = schema.nodes.paragraph.create(null, [schema.text("cell")]);
    const { table, cursor } = makeTableDoc(schema, cellPara);
    const { view: cellView } = makeView(schema, [table], { from: cursor });
    insertInlineMath(cellView);
    expect(() => cellView.state.doc.check()).not.toThrow();
    expect(cellView.state.doc.firstChild?.type.name).toBe("table");
    expect(cellView.state.doc.textContent).toContain("cell");
    cellView.destroy();

    // 代码块内容 text* 不允许行内 atom
    const cb = schema.nodes.code_block.create(null, [schema.text("code")]);
    const { view: codeView } = makeView(schema, [cb], { from: 2 });
    const before = codeView.state.doc;
    expect(() => insertInlineMath(codeView)).not.toThrow();
    expect(codeView.state.doc.eq(before)).toBe(true);
    codeView.destroy();

    // 原子节点 NodeSelection（顶层选区）
    const doc = schema.nodes.doc.create(null, [
      schema.nodes.math_display.create({ value: "x" }),
      schema.nodes.paragraph.create(null, [schema.text("p")]),
    ]);
    const atomView = new EditorView(document.createElement("div"), {
      state: EditorState.create({ doc, selection: NodeSelection.create(doc, 0) }),
    });
    expect(() => insertInlineMath(atomView)).not.toThrow();
    expect(atomView.state.doc.eq(doc)).toBe(true);
    atomView.destroy();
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
    expect(deleteCurrentBlock(view)).toBe("列表");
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

  it("已在列表内时再点同类型列表不重复 wrap，而是可逆取消列表为段落（#523 复审）", () => {
    const schema = makeSchema();
    const para = schema.nodes.paragraph.create(null, [schema.text("item")]);
    const li = schema.nodes.list_item.create(null, [para]);
    const ul = schema.nodes.bullet_list.create(null, [li]);
    // doc: ul(0) > li(1) > para(2) > text(3..7)
    // paragraph 内部光标在 pos=3
    const { view } = makeView(schema, [ul], { from: 3 });
    expect(() => wrapBulletList(view)).not.toThrow();
    // 不产生嵌套：列表被取消，当前项转为顶层段落
    expect(view.state.doc.childCount).toBe(1);
    expect(view.state.doc.firstChild?.type.name).toBe("paragraph");
    expect(view.state.doc.firstChild?.textContent).toBe("item");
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


// ===== #499：工具栏重构新增的块级切换/任务列表/删除块契约 =====

describe("wrapListBlock 列表容器互转（#499）", () => {
  it("无序列表 → 有序列表：容器类型、列表项 listType/label 同步更新，文字保留", () => {
    const schema = makeSchema();
    const li1 = schema.nodes.list_item.create(null, [
      schema.nodes.paragraph.create(null, [schema.text("one")]),
    ]);
    const li2 = schema.nodes.list_item.create(null, [
      schema.nodes.paragraph.create(null, [schema.text("two")]),
    ]);
    const ul = schema.nodes.bullet_list.create(null, [li1, li2]);
    const { view } = makeView(schema, [ul], { from: 3 });
    wrapOrderedList(view);

    const doc = view.state.doc;
    expect(doc.childCount).toBe(1);
    const ol = doc.firstChild!;
    expect(ol.type.name).toBe("ordered_list");
    expect(ol.attrs.order).toBe(1);
    expect(ol.childCount).toBe(2);
    expect(ol.child(0).type.name).toBe("list_item");
    expect(ol.child(0).attrs.listType).toBe("ordered");
    expect(ol.child(0).attrs.label).toBe("1.");
    expect(ol.child(1).attrs.listType).toBe("ordered");
    expect(ol.child(1).attrs.label).toBe("2.");
    expect(ol.child(0).textContent).toBe("one");
    expect(ol.child(1).textContent).toBe("two");
    view.destroy();
  });

  it("有序列表 → 无序列表：保留任务项 checked（含已勾选 true）与文字", () => {
    const schema = makeSchema();
    const li1 = schema.nodes.list_item.create({ checked: true, listType: "ordered", label: "1." }, [
      schema.nodes.paragraph.create(null, [schema.text("todo")]),
    ]);
    const li2 = schema.nodes.list_item.create({ listType: "ordered", label: "2." }, [
      schema.nodes.paragraph.create(null, [schema.text("plain")]),
    ]);
    const ol = schema.nodes.ordered_list.create({ order: 1 }, [li1, li2]);
    const { view } = makeView(schema, [ol], { from: 3 });
    wrapBulletList(view);

    const doc = view.state.doc;
    expect(doc.firstChild?.type.name).toBe("bullet_list");
    const ul = doc.firstChild!;
    expect(ul.child(0).attrs.checked).toBe(true);
    expect(ul.child(0).attrs.listType).toBe("bullet");
    expect(ul.child(0).attrs.label).toBe("•");
    expect(ul.child(0).textContent).toBe("todo");
    expect(ul.child(1).attrs.checked).toBe(null);
    expect(ul.child(1).attrs.listType).toBe("bullet");
    expect(ul.child(1).textContent).toBe("plain");
    view.destroy();
  });

  it("已是有序列表内再点有序列表：取消列表转回普通段落，再次点击恢复列表（可逆切换）", () => {
    const schema = makeSchema();
    const li = schema.nodes.list_item.create({ listType: "ordered", label: "1." }, [
      schema.nodes.paragraph.create(null, [schema.text("item")]),
    ]);
    const ol = schema.nodes.ordered_list.create({ order: 1 }, [li]);
    const { view } = makeView(schema, [ol], { from: 3 });
    wrapOrderedList(view);
    expect(view.state.doc.childCount).toBe(1);
    expect(view.state.doc.firstChild?.type.name).toBe("paragraph");
    expect(view.state.doc.firstChild?.textContent).toBe("item");

    wrapOrderedList(view);
    expect(view.state.doc.firstChild?.type.name).toBe("ordered_list");
    expect(view.state.doc.firstChild?.textContent).toBe("item");
    view.destroy();
  });

  it("多项列表内再点同类型：只把选区所在列表项提出为段落，其余项保留在列表内", () => {
    const schema = makeSchema();
    const mk = (text: string) =>
      schema.nodes.list_item.create({ listType: "bullet", label: "•" }, [
        schema.nodes.paragraph.create(null, [schema.text(text)]),
      ]);
    const ul = schema.nodes.bullet_list.create(null, [mk("one"), mk("two")]);
    // ul(0) > li1(1)>p(2)>"one"(3..6)，li2(7)>p(8)>"two"(9..12)
    const { view } = makeView(schema, [ul], { from: 4 });
    wrapBulletList(view);
    const doc = view.state.doc;
    expect(doc.childCount).toBe(2);
    expect(doc.child(0).type.name).toBe("paragraph");
    expect(doc.child(0).textContent).toBe("one");
    expect(doc.child(1).type.name).toBe("bullet_list");
    expect(doc.child(1).textContent).toBe("two");
    view.destroy();
  });

  it("列表项首段带嵌套列表无法 lift 时降级整体展开当前列表，不抛错且保留文字", () => {
    const schema = makeSchema();
    const nested = schema.nodes.bullet_list.create(null, [
      schema.nodes.list_item.create(null, [
        schema.nodes.paragraph.create(null, [schema.text("child")]),
      ]),
    ]);
    const li = schema.nodes.list_item.create(null, [
      schema.nodes.paragraph.create(null, [schema.text("parent")]),
      nested,
    ]);
    const ul = schema.nodes.bullet_list.create(null, [li]);
    const { view } = makeView(schema, [ul], { from: 4 });
    expect(() => wrapBulletList(view)).not.toThrow();
    const doc = view.state.doc;
    expect(() => doc.check()).not.toThrow();
    // 列表被展开：顶层段落 + 嵌套列表保留
    expect(doc.child(0).type.name).toBe("paragraph");
    expect(doc.child(0).textContent).toBe("parent");
    expect(doc.child(1).type.name).toBe("bullet_list");
    expect(doc.textContent).toBe("parentchild");
    view.destroy();
  });

  it("标题转列表：先转回段落再包 list_item，文字保留", () => {
    const schema = makeSchema();
    const heading = schema.nodes.heading.create({ level: 2 }, [schema.text("标题文字")]);
    const { view } = makeView(schema, [heading], { from: 3 });
    wrapBulletList(view);

    const doc = view.state.doc;
    expect(doc.firstChild?.type.name).toBe("bullet_list");
    const li = doc.firstChild!.firstChild!;
    expect(li.type.name).toBe("list_item");
    expect(li.firstChild?.type.name).toBe("paragraph");
    expect(li.textContent).toBe("标题文字");
    view.destroy();
  });
});

describe("toggleTaskList 任务列表三态切换（#499）", () => {
  it("普通段落 → 无序任务列表（首项 checked=false），文字保留", () => {
    const schema = makeSchema();
    const para = schema.nodes.paragraph.create(null, [schema.text("买牛奶")]);
    const { view } = makeView(schema, [para], { from: 2 });
    toggleTaskList(view);

    const doc = view.state.doc;
    expect(doc.firstChild?.type.name).toBe("bullet_list");
    const li = doc.firstChild!.firstChild!;
    expect(li.type.name).toBe("list_item");
    expect(li.attrs.checked).toBe(false);
    expect(li.firstChild?.type.name).toBe("paragraph");
    expect(li.textContent).toBe("买牛奶");
    view.destroy();
  });

  it("标题 → 任务列表：标题先转回段落，文字保留", () => {
    const schema = makeSchema();
    const heading = schema.nodes.heading.create({ level: 1 }, [schema.text("待办标题")]);
    const { view } = makeView(schema, [heading], { from: 2 });
    toggleTaskList(view);

    const doc = view.state.doc;
    expect(doc.firstChild?.type.name).toBe("bullet_list");
    const li = doc.firstChild!.firstChild!;
    expect(li.attrs.checked).toBe(false);
    expect(li.firstChild?.type.name).toBe("paragraph");
    expect(li.textContent).toBe("待办标题");
    view.destroy();
  });

  it("多个段落选区：每个段落各自生成一个任务项（独立复选框），文字与选区保留", () => {
    const schema = makeSchema();
    const p = (text: string) =>
      schema.nodes.paragraph.create(null, [schema.text(text)]);
    // p1 0..5（文本 1..4），p2 5..10（文本 6..9），p3 10..15（文本 11..14）
    const { view } = makeView(schema, [p("one"), p("two"), p("three")], { from: 2, to: 13 });
    toggleTaskList(view);

    const doc = view.state.doc;
    expect(() => doc.check()).not.toThrow();
    expect(doc.childCount).toBe(1);
    const list = doc.firstChild!;
    expect(list.type.name).toBe("bullet_list");
    expect(list.childCount).toBe(3);
    const texts = [0, 1, 2].map((i) => list.child(i).textContent);
    expect(texts).toEqual(["one", "two", "three"]);
    for (let i = 0; i < 3; i++) {
      expect(list.child(i).type.name).toBe("list_item");
      expect(list.child(i).attrs.checked).toBe(false);
      expect(list.child(i).firstChild?.type.name).toBe("paragraph");
    }
    // 选区端点映射到对应任务项内的相对位置（第 1 项偏移 1 → 第 3 项偏移 2）
    expect(view.state.selection.$from.parent.textContent).toBe("one");
    expect(view.state.selection.$from.parentOffset).toBe(1);
    expect(view.state.selection.$to.parent.textContent).toBe("three");
    expect(view.state.selection.$to.parentOffset).toBe(2);
    view.destroy();
  });

  it("标题 + 段落多块选区：每块独立任务项，标题转回段落且文字保留", () => {
    const schema = makeSchema();
    const heading = schema.nodes.heading.create({ level: 2 }, [schema.text("H")]);
    const para = schema.nodes.paragraph.create(null, [schema.text("P")]);
    // heading 0..3（文本 1..2），para 3..6（文本 4..5）
    const { view } = makeView(schema, [heading, para], { from: 1, to: 5 });
    toggleTaskList(view);

    const doc = view.state.doc;
    expect(() => doc.check()).not.toThrow();
    const list = doc.firstChild!;
    expect(list.type.name).toBe("bullet_list");
    expect(list.childCount).toBe(2);
    expect(list.child(0).firstChild?.type.name).toBe("paragraph");
    expect(list.child(0).textContent).toBe("H");
    expect(list.child(1).firstChild?.type.name).toBe("paragraph");
    expect(list.child(1).textContent).toBe("P");
    expect(list.child(0).attrs.checked).toBe(false);
    expect(list.child(1).attrs.checked).toBe(false);
    view.destroy();
  });

  it("选区含已有列表/代码块等非段落块：整体 no-op，不把其它块嵌进任务项", () => {
    const schema = makeSchema();
    const para = schema.nodes.paragraph.create(null, [schema.text("out")]);
    const li = schema.nodes.list_item.create(null, [
      schema.nodes.paragraph.create(null, [schema.text("in")]),
    ]);
    const ul = schema.nodes.bullet_list.create(null, [li]);
    const doc = schema.nodes.doc.create(null, [para, ul]);
    let from = -1;
    let to = -1;
    doc.descendants((node, pos) => {
      if (node.isText && node.text === "out") from = pos + 1;
      if (node.isText && node.text === "in") to = pos + 1;
      return true;
    });
    const view = new EditorView(document.createElement("div"), {
      state: EditorState.create({ doc, selection: TextSelection.create(doc, from, to) }),
    });
    toggleTaskList(view);
    expect(view.state.doc.eq(doc)).toBe(true);
    view.destroy();

    const para2 = schema.nodes.paragraph.create(null, [schema.text("p")]);
    const cb = schema.nodes.code_block.create(null, [schema.text("code")]);
    const doc2 = schema.nodes.doc.create(null, [para2, cb]);
    let from2 = -1;
    let to2 = -1;
    doc2.descendants((node, pos) => {
      if (node.isText && node.text === "p") from2 = pos + 1;
      if (node.isText && node.text === "code") to2 = pos + 1;
      return true;
    });
    const view2 = new EditorView(document.createElement("div"), {
      state: EditorState.create({ doc: doc2, selection: TextSelection.create(doc2, from2, to2) }),
    });
    toggleTaskList(view2);
    expect(view2.state.doc.eq(doc2)).toBe(true);
    view2.destroy();
  });

  it("普通无序列表项 → 任务项（不退出列表、不丢文字、保留 listType）", () => {
    const schema = makeSchema();
    const li = schema.nodes.list_item.create(null, [
      schema.nodes.paragraph.create(null, [schema.text("普通项")]),
    ]);
    const ul = schema.nodes.bullet_list.create(null, [li]);
    const { view } = makeView(schema, [ul], { from: 3 });
    toggleTaskList(view);

    const doc = view.state.doc;
    expect(doc.firstChild?.type.name).toBe("bullet_list");
    expect(doc.firstChild?.childCount).toBe(1);
    const item = doc.firstChild!.firstChild!;
    expect(item.type.name).toBe("list_item");
    expect(item.attrs.checked).toBe(false);
    expect(item.attrs.listType).toBe("bullet");
    expect(item.textContent).toBe("普通项");
    view.destroy();
  });

  it("任务项 → 普通列表项（checked=null），再次点击恢复任务项", () => {
    const schema = makeSchema();
    const li = schema.nodes.list_item.create({ checked: true }, [
      schema.nodes.paragraph.create(null, [schema.text("已完成")]),
    ]);
    const ul = schema.nodes.bullet_list.create(null, [li]);
    const { view } = makeView(schema, [ul], { from: 3 });
    toggleTaskList(view);
    expect(view.state.doc.firstChild!.firstChild!.attrs.checked).toBe(null);
    expect(view.state.doc.firstChild!.firstChild!.textContent).toBe("已完成");

    toggleTaskList(view);
    expect(view.state.doc.firstChild!.firstChild!.attrs.checked).toBe(false);
    view.destroy();
  });

  it("有序任务项 → 普通有序项保留容器类型与 listType", () => {
    const schema = makeSchema();
    const li = schema.nodes.list_item.create({ checked: false, listType: "ordered", label: "1." }, [
      schema.nodes.paragraph.create(null, [schema.text("第一步")]),
    ]);
    const ol = schema.nodes.ordered_list.create({ order: 1 }, [li]);
    const { view } = makeView(schema, [ol], { from: 3 });
    toggleTaskList(view);

    const doc = view.state.doc;
    expect(doc.firstChild?.type.name).toBe("ordered_list");
    const item = doc.firstChild!.firstChild!;
    expect(item.attrs.checked).toBe(null);
    expect(item.attrs.listType).toBe("ordered");
    expect(item.attrs.label).toBe("1.");
    expect(item.textContent).toBe("第一步");
    view.destroy();
  });

  it("多选列表项：只切换选区覆盖的项，未选中的项不受影响", () => {
    const schema = makeSchema();
    const mk = (text: string) =>
      schema.nodes.list_item.create(null, [
        schema.nodes.paragraph.create(null, [schema.text(text)]),
      ]);
    const ul = schema.nodes.bullet_list.create(null, [mk("A"), mk("B"), mk("C")]);
    // ul(0) > liA(1)>p(2)>"A"(3..4), liB(5)>p(6)>"B"(7..8), liC(9)>p(10)>"C"(11..12)
    const { view } = makeView(schema, [ul], { from: 3, to: 8 });
    toggleTaskList(view);

    const items = view.state.doc.firstChild!;
    expect(items.child(0).attrs.checked).toBe(false);
    expect(items.child(1).attrs.checked).toBe(false);
    expect(items.child(2).attrs.checked).toBe(null);

    // 再选前两项（均已是任务）→ 一起转回普通项
    toggleTaskList(view);
    const itemsAfter = view.state.doc.firstChild!;
    expect(itemsAfter.child(0).attrs.checked).toBe(null);
    expect(itemsAfter.child(1).attrs.checked).toBe(null);
    expect(itemsAfter.child(2).attrs.checked).toBe(null);
    view.destroy();
  });

  it("嵌套列表：只切换光标所在的最内层列表项，祖先任务项不变", () => {
    const schema = makeSchema();
    const nested = schema.nodes.bullet_list.create(null, [
      schema.nodes.list_item.create(null, [
        schema.nodes.paragraph.create(null, [schema.text("child")]),
      ]),
    ]);
    const outer = schema.nodes.list_item.create({ checked: false }, [
      schema.nodes.paragraph.create(null, [schema.text("parent")]),
      nested,
    ]);
    const ul = schema.nodes.bullet_list.create(null, [outer]);
    const fullDoc = schema.nodes.doc.create(null, [ul]);
    let cursor = -1;
    fullDoc.descendants((node, pos) => {
      if (node.isText && node.text === "child") cursor = pos + 2;
      return true;
    });
    expect(cursor).toBeGreaterThan(0);
    const { view } = makeView(schema, [ul], { from: cursor });
    toggleTaskList(view);

    const doc = view.state.doc;
    const outerItem = doc.firstChild!.firstChild!;
    expect(outerItem.attrs.checked).toBe(false);
    const innerItem = outerItem.lastChild!.firstChild!;
    expect(innerItem.attrs.checked).toBe(false);
    expect(innerItem.textContent).toBe("child");
    view.destroy();
  });

  it("代码块内与原子节点选中时安全 no-op", () => {
    const schema = makeSchema();
    const cb = schema.nodes.code_block.create(null, [schema.text("code")]);
    const { view } = makeView(schema, [cb], { from: 2 });
    const before = view.state.doc;
    expect(() => toggleTaskList(view)).not.toThrow();
    expect(view.state.doc.eq(before)).toBe(true);
    view.destroy();

    const doc = schema.nodes.doc.create(null, [
      schema.nodes.math_display.create({ value: "x" }),
      schema.nodes.paragraph.create(null, [schema.text("p")]),
    ]);
    const atomView = new EditorView(document.createElement("div"), {
      state: EditorState.create({ doc, selection: NodeSelection.create(doc, 0) }),
    });
    expect(() => toggleTaskList(atomView)).not.toThrow();
    expect(atomView.state.doc.eq(doc)).toBe(true);
    atomView.destroy();
  });

  it("表格单元格内不包裹任务列表（保持原文档）", () => {
    const schema = makeSchema();
    const cellPara = schema.nodes.paragraph.create(null, [schema.text("cell")]);
    const { doc, table, cursor } = makeTableDoc(schema, cellPara);
    const { view } = makeView(schema, [table], { from: cursor });
    toggleTaskList(view);
    expect(view.state.doc.eq(doc)).toBe(true);
    view.destroy();
  });
});

describe("toggleHeading / toggleBlockquote / toggleCodeBlock 可逆切换（#499）", () => {
  it("toggleHeading：普通段落 → 标题，重复点击同级标题转回段落，点另一级切换级别", () => {
    const schema = makeSchema();
    const para = schema.nodes.paragraph.create(null, [schema.text("title")]);
    const { view } = makeView(schema, [para], { from: 2 });

    toggleHeading(view, 2);
    expect(view.state.doc.firstChild?.type.name).toBe("heading");
    expect(view.state.doc.firstChild?.attrs.level).toBe(2);

    toggleHeading(view, 2);
    expect(view.state.doc.firstChild?.type.name).toBe("paragraph");
    expect(view.state.doc.firstChild?.textContent).toBe("title");

    toggleHeading(view, 2);
    toggleHeading(view, 1);
    expect(view.state.doc.firstChild?.type.name).toBe("heading");
    expect(view.state.doc.firstChild?.attrs.level).toBe(1);
    view.destroy();
  });

  it("toggleBlockquote：段落 → 引用，引用内再点把当前块提出引用", () => {
    const schema = makeSchema();
    const para = schema.nodes.paragraph.create(null, [schema.text("quote")]);
    const { view } = makeView(schema, [para], { from: 2 });

    toggleBlockquote(view);
    expect(view.state.doc.firstChild?.type.name).toBe("blockquote");
    expect(view.state.doc.firstChild?.textContent).toBe("quote");

    toggleBlockquote(view);
    expect(view.state.doc.firstChild?.type.name).toBe("paragraph");
    expect(view.state.doc.firstChild?.textContent).toBe("quote");
    view.destroy();
  });

  it("toggleBlockquote：引用内列表项首段一次点击真正取消引用（逐层 lift 到顶层段落，文字保留）", () => {
    const schema = makeSchema();
    const li = schema.nodes.list_item.create(null, [
      schema.nodes.paragraph.create(null, [schema.text("引用内项")]),
    ]);
    const ul = schema.nodes.bullet_list.create(null, [li]);
    const quote = schema.nodes.blockquote.create(null, [ul]);
    const { view } = makeView(schema, [quote], { from: 4 });
    toggleBlockquote(view);

    const doc = view.state.doc;
    // 引用已取消：顶层是段落，不再残留 blockquote / 列表
    expect(doc.childCount).toBe(1);
    expect(doc.firstChild?.type.name).toBe("paragraph");
    expect(doc.firstChild?.textContent).toBe("引用内项");
    view.destroy();
  });

  it("toggleBlockquote：引用内列表项带嵌套列表（单块无法 lift）时降级整体提出列表，保持列表结构与文字", () => {
    const schema = makeSchema();
    const nested = schema.nodes.bullet_list.create(null, [
      schema.nodes.list_item.create(null, [
        schema.nodes.paragraph.create(null, [schema.text("two")]),
      ]),
    ]);
    const li = schema.nodes.list_item.create(null, [
      schema.nodes.paragraph.create(null, [schema.text("one")]),
      nested,
    ]);
    const ul = schema.nodes.bullet_list.create(null, [li]);
    const quote = schema.nodes.blockquote.create(null, [ul]);
    const { view } = makeView(schema, [quote], { from: 4 });
    toggleBlockquote(view);

    const doc = view.state.doc;
    expect(doc.childCount).toBe(1);
    expect(doc.firstChild?.type.name).toBe("bullet_list");
    expect(doc.firstChild?.firstChild?.type.name).toBe("list_item");
    expect(doc.firstChild?.firstChild?.firstChild?.textContent).toBe("one");
    expect(doc.firstChild?.textContent).toBe("onetwo");
    view.destroy();
  });

  it("toggleCodeBlock：段落 → 代码块；已是代码块（含非 text 语言）再点转回段落且不丢文字", () => {
    const schema = makeSchema();
    const para = schema.nodes.paragraph.create(null, [schema.text("code")]);
    const { view } = makeView(schema, [para], { from: 2 });

    toggleCodeBlock(view);
    expect(view.state.doc.firstChild?.type.name).toBe("code_block");
    expect(view.state.doc.firstChild?.attrs.language).toBe("text");

    toggleCodeBlock(view);
    expect(view.state.doc.firstChild?.type.name).toBe("paragraph");
    expect(view.state.doc.firstChild?.textContent).toBe("code");
    view.destroy();

    const jsBlock = schema.nodes.code_block.create({ language: "javascript" }, [
      schema.text("const x = 1"),
    ]);
    const { view: jsView } = makeView(schema, [jsBlock], { from: 2 });
    toggleCodeBlock(jsView);
    expect(jsView.state.doc.firstChild?.type.name).toBe("paragraph");
    expect(jsView.state.doc.firstChild?.textContent).toBe("const x = 1");
    jsView.destroy();
  });
});

describe("deleteCurrentBlock 返回值与 activeElement 覆盖（#499）", () => {
  it("成功删除返回被删块名称；无目标可删（AllSelection 顶层）返回 null", () => {
    const schema = makeSchema();
    const para = schema.nodes.paragraph.create(null, [schema.text("正文")]);
    const { view } = makeView(schema, [para], { from: 2 });
    expect(deleteCurrentBlock(view)).toBe("段落");
    view.destroy();

    const doc = schema.nodes.doc.create(null, [para]);
    const state = EditorState.create({ doc, selection: new AllSelection(doc) });
    const view2 = new EditorView(document.createElement("div"), { state });
    expect(deleteCurrentBlock(view2)).toBe(null);
    expect(view2.state.doc.eq(doc)).toBe(true);
    view2.destroy();
  });

  it("传入菜单打开前捕获的 activeElement 时，frontmatter 内嵌编辑器 DOM 回退仍精准删除元数据块", () => {
    const schema = makeSchema();
    const fm = schema.nodes.frontmatter.create({ value: "title: test" });
    const para = schema.nodes.paragraph.create(null, [schema.text("正文")]);
    const doc = schema.nodes.doc.create(null, [fm, para]);
    // 选区停在正文段落（模拟内嵌编辑器焦点被菜单抢走后的陈旧 selection）
    const state = EditorState.create({
      doc,
      selection: TextSelection.create(doc, fm.nodeSize + 2),
    });
    const view = new EditorView(document.createElement("div"), { state });
    // frontmatter 的 DOM 是 view.dom 的第一个顶层子节点；构造其内部元素作为捕获的 activeElement
    const fmDom = view.dom.children[0] as HTMLElement;
    const inner = document.createElement("span");
    fmDom.appendChild(inner);

    // 返回值是实际删除的元数据块名称，而非陈旧 selection 指向的「段落」
    expect(deleteCurrentBlock(view, inner)).toBe("元数据");
    const after = view.state.doc;
    expect(after.childCount).toBe(1);
    expect(after.firstChild?.type.name).toBe("paragraph");
    expect(after.firstChild?.textContent).toBe("正文");
    view.destroy();
  });
});

describe("#499 任务列表 / 列表容器互转：撤销与重做可回退", () => {
  function makeHistoryView(doc: any, from: number) {
    const root = document.createElement("div");
    document.body.appendChild(root);
    const state = EditorState.create({
      doc,
      selection: TextSelection.create(doc, from),
      plugins: [history()],
    });
    return new EditorView(root, { state });
  }

  it("toggleTaskList 段落 → 任务列表：undo 回退段落，redo 恢复任务列表", () => {
    const schema = makeSchema();
    const para = schema.nodes.paragraph.create(null, [schema.text("待办")]);
    const doc = schema.nodes.doc.create(null, [para]);
    const view = makeHistoryView(doc, 2);

    toggleTaskList(view);
    expect(view.state.doc.firstChild?.type.name).toBe("bullet_list");
    expect(view.state.doc.firstChild!.firstChild!.attrs.checked).toBe(false);

    expect(undo(view.state, view.dispatch)).toBe(true);
    expect(view.state.doc.firstChild?.type.name).toBe("paragraph");
    expect(view.state.doc.firstChild?.textContent).toBe("待办");

    expect(redo(view.state, view.dispatch)).toBe(true);
    expect(view.state.doc.firstChild?.type.name).toBe("bullet_list");
    expect(view.state.doc.firstChild!.firstChild!.attrs.checked).toBe(false);
    expect(view.state.doc.firstChild!.firstChild!.textContent).toBe("待办");
    view.destroy();
  });

  it("toggleTaskList 多段落 → 多个任务项：undo 回退为原段落，redo 恢复独立任务项", () => {
    const schema = makeSchema();
    const p = (text: string) =>
      schema.nodes.paragraph.create(null, [schema.text(text)]);
    const doc = schema.nodes.doc.create(null, [p("a"), p("b")]);
    const root = document.createElement("div");
    document.body.appendChild(root);
    const state = EditorState.create({
      doc,
      // p("a") 0..3（文本 1..2），p("b") 3..6（文本 4..5）
      selection: TextSelection.create(doc, 1, 5),
      plugins: [history()],
    });
    const view = new EditorView(root, { state });

    toggleTaskList(view);
    expect(view.state.doc.firstChild?.type.name).toBe("bullet_list");
    expect(view.state.doc.firstChild?.childCount).toBe(2);

    expect(undo(view.state, view.dispatch)).toBe(true);
    expect(view.state.doc.childCount).toBe(2);
    expect(view.state.doc.child(0).type.name).toBe("paragraph");
    expect(view.state.doc.child(1).textContent).toBe("b");

    expect(redo(view.state, view.dispatch)).toBe(true);
    expect(view.state.doc.firstChild?.type.name).toBe("bullet_list");
    expect(view.state.doc.firstChild?.childCount).toBe(2);
    view.destroy();
  });

  it("toggleTaskList 普通列表项 → 任务项：undo 回退普通项，redo 恢复任务项", () => {
    const schema = makeSchema();
    const li = schema.nodes.list_item.create(null, [
      schema.nodes.paragraph.create(null, [schema.text("普通项")]),
    ]);
    const ul = schema.nodes.bullet_list.create(null, [li]);
    const doc = schema.nodes.doc.create(null, [ul]);
    const view = makeHistoryView(doc, 3);

    toggleTaskList(view);
    expect(view.state.doc.firstChild!.firstChild!.attrs.checked).toBe(false);

    expect(undo(view.state, view.dispatch)).toBe(true);
    expect(view.state.doc.firstChild?.type.name).toBe("bullet_list");
    expect(view.state.doc.firstChild!.firstChild!.attrs.checked).toBe(null);
    expect(view.state.doc.firstChild!.firstChild!.textContent).toBe("普通项");

    expect(redo(view.state, view.dispatch)).toBe(true);
    expect(view.state.doc.firstChild!.firstChild!.attrs.checked).toBe(false);
    view.destroy();
  });

  it("wrapOrderedList / wrapBulletList 容器互转：undo 回退原类型，redo 恢复转换", () => {
    const schema = makeSchema();
    const li = schema.nodes.list_item.create(null, [
      schema.nodes.paragraph.create(null, [schema.text("项")]),
    ]);
    const ul = schema.nodes.bullet_list.create(null, [li]);
    const doc = schema.nodes.doc.create(null, [ul]);
    const view = makeHistoryView(doc, 3);

    wrapOrderedList(view);
    expect(view.state.doc.firstChild?.type.name).toBe("ordered_list");
    expect(view.state.doc.firstChild!.firstChild!.attrs.label).toBe("1.");

    expect(undo(view.state, view.dispatch)).toBe(true);
    expect(view.state.doc.firstChild?.type.name).toBe("bullet_list");
    expect(view.state.doc.firstChild!.firstChild!.attrs.label).toBe("•");

    expect(redo(view.state, view.dispatch)).toBe(true);
    expect(view.state.doc.firstChild?.type.name).toBe("ordered_list");
    expect(view.state.doc.firstChild!.firstChild!.attrs.label).toBe("1.");

    wrapBulletList(view);
    expect(view.state.doc.firstChild?.type.name).toBe("bullet_list");
    expect(undo(view.state, view.dispatch)).toBe(true);
    expect(view.state.doc.firstChild?.type.name).toBe("ordered_list");
    view.destroy();
  });
});

describe("deleteBlockLabel：与 deleteCurrentBlock 同一目标口径（#499）", () => {
  it("单项列表返回「列表」，多项列表返回「列表项」", () => {
    const schema = makeSchema();
    const mk = (text: string) =>
      schema.nodes.list_item.create(null, [
        schema.nodes.paragraph.create(null, [schema.text(text)]),
      ]);
    const single = schema.nodes.doc.create(null, [
      schema.nodes.bullet_list.create(null, [mk("only")]),
    ]);
    const { view: singleView } = makeView(schema, [single.firstChild!], { from: 3 });
    expect(deleteBlockLabel(singleView)).toBe("列表");
    singleView.destroy();

    const multi = schema.nodes.doc.create(null, [
      schema.nodes.bullet_list.create(null, [mk("one"), mk("two")]),
    ]);
    const { view: multiView } = makeView(schema, [multi.firstChild!], { from: 3 });
    expect(deleteBlockLabel(multiView)).toBe("列表项");
    multiView.destroy();
  });

  it("frontmatter 内嵌编辑器 DOM 聚焦 + 陈旧 selection：返回实际目标「元数据」", () => {
    const schema = makeSchema();
    const fm = schema.nodes.frontmatter.create({ value: "title: test" });
    const para = schema.nodes.paragraph.create(null, [schema.text("正文")]);
    const doc = schema.nodes.doc.create(null, [fm, para]);
    const state = EditorState.create({
      doc,
      selection: TextSelection.create(doc, fm.nodeSize + 2),
    });
    const view = new EditorView(document.createElement("div"), { state });
    const fmDom = view.dom.children[0] as HTMLElement;
    const inner = document.createElement("span");
    fmDom.appendChild(inner);

    expect(deleteBlockLabel(view, inner)).toBe("元数据");
    // dry-run：不修改文档
    expect(view.state.doc.eq(doc)).toBe(true);
    view.destroy();
  });
});

describe("deleteCurrentBlock / deleteBlockLabel × blockDragPlugin 顶层 widget（#523 复审）", () => {
  const widgetChildren = (dom: HTMLElement) =>
    Array.from(dom.children).filter((el) => el.classList.contains("ProseMirror-widget"));

  it("带真实 blockDragPlugin 手柄时：DOM 回退忽略 widget，精准删除 frontmatter 并保留相邻 hr 与正文", () => {
    const schema = makeSchema();
    const fm = schema.nodes.frontmatter.create({ value: "title: test" });
    const hr = schema.nodes.hr.create();
    const para = schema.nodes.paragraph.create(null, [schema.text("正文")]);
    const doc = schema.nodes.doc.create(null, [fm, hr, para]);
    // 选区停在正文段落（陈旧 selection），活动焦点在 frontmatter 内嵌 DOM
    const state = EditorState.create({
      doc,
      selection: TextSelection.create(doc, doc.content.size - 2),
      plugins: [blockDragPlugin()],
    });
    const view = new EditorView(document.createElement("div"), { state });
    // 确认 blockDragPlugin 确实为每个顶层块渲染了 widget 手柄（否则该用例无意义）
    expect(widgetChildren(view.dom).length).toBe(3);
    const fmDom = view.nodeDOM(0) as HTMLElement;
    const inner = document.createElement("span");
    fmDom.appendChild(inner);

    expect(deleteBlockLabel(view, inner)).toBe("元数据");
    // 即使存在指向相邻 hr 的陈旧 NodeSelection，DOM 焦点证据仍优先
    view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, fm.nodeSize)));
    expect(deleteBlockLabel(view, inner)).toBe("元数据");
    expect(deleteCurrentBlock(view, inner)).toBe("元数据");

    const after = view.state.doc;
    expect(after.childCount).toBe(2);
    expect(after.child(0).type.name).toBe("hr");
    expect(after.child(1).type.name).toBe("paragraph");
    expect(after.child(1).textContent).toBe("正文");
    view.destroy();
  });

  it("焦点在视图层 widget 手柄上时不被当作文档块：回退到 selection 目标", () => {
    const schema = makeSchema();
    const fm = schema.nodes.frontmatter.create({ value: "title: test" });
    const para = schema.nodes.paragraph.create(null, [schema.text("正文")]);
    const doc = schema.nodes.doc.create(null, [fm, para]);
    const state = EditorState.create({
      doc,
      selection: TextSelection.create(doc, fm.nodeSize + 2),
      plugins: [blockDragPlugin()],
    });
    const view = new EditorView(document.createElement("div"), { state });
    const widget = widgetChildren(view.dom)[0] as HTMLElement;
    expect(widget).toBeTruthy();
    expect(deleteBlockLabel(view, widget)).toBe("段落");
    view.destroy();
  });
});

describe("#499 toggleBlockquote / canLiftOutOfBlockquote 规划一致性（边界结构）", () => {
  it("嵌套引用 + 引用内列表项带嵌套列表：一次点击移出所有引用，保留列表结构与文字", () => {
    const schema = makeSchema();
    const nested = schema.nodes.bullet_list.create(null, [
      schema.nodes.list_item.create(null, [
        schema.nodes.paragraph.create(null, [schema.text("two")]),
      ]),
    ]);
    const li = schema.nodes.list_item.create(null, [
      schema.nodes.paragraph.create(null, [schema.text("one")]),
      nested,
    ]);
    const ul = schema.nodes.bullet_list.create(null, [li]);
    const innerQuote = schema.nodes.blockquote.create(null, [ul]);
    const outerQuote = schema.nodes.blockquote.create(null, [innerQuote]);
    const { view } = makeView(schema, [outerQuote], { from: 5 });
    toggleBlockquote(view);

    const doc = view.state.doc;
    expect(doc.childCount).toBe(1);
    expect(doc.firstChild?.type.name).toBe("bullet_list");
    expect(doc.firstChild?.textContent).toBe("onetwo");
    view.destroy();
  });

  it("引用内列表 → 引用外段落跨边界选区：不抛错、不改文档（不可规划）", () => {
    const schema = makeSchema();
    const li = schema.nodes.list_item.create(null, [
      schema.nodes.paragraph.create(null, [schema.text("one")]),
    ]);
    const ul = schema.nodes.bullet_list.create(null, [li]);
    const quote = schema.nodes.blockquote.create(null, [ul]);
    const outside = schema.nodes.paragraph.create(null, [schema.text("two")]);
    const doc = schema.nodes.doc.create(null, [quote, outside]);
    let from = -1;
    let to = -1;
    doc.descendants((node, pos) => {
      if (node.isText && node.text === "one") from = pos + 1;
      if (node.isText && node.text === "two") to = pos + 2;
      return true;
    });
    const view = new EditorView(document.createElement("div"), {
      state: EditorState.create({ doc, selection: TextSelection.create(doc, from, to) }),
    });
    expect(canLiftOutOfBlockquote(view.state)).toBe(false);
    expect(() => toggleBlockquote(view)).not.toThrow();
    expect(view.state.doc.eq(doc)).toBe(true);
    view.destroy();
  });

  it("段落 → 引用内跨边界选区：toggleBlockquote 不嵌套引用、不改文档", () => {
    const schema = makeSchema();
    const outside = schema.nodes.paragraph.create(null, [schema.text("out")]);
    const quote = schema.nodes.blockquote.create(null, [
      schema.nodes.paragraph.create(null, [schema.text("in")]),
    ]);
    const doc = schema.nodes.doc.create(null, [outside, quote]);
    let from = -1;
    let to = -1;
    doc.descendants((node, pos) => {
      if (node.isText && node.text === "out") from = pos + 1;
      if (node.isText && node.text === "in") to = pos + 1;
      return true;
    });
    const view = new EditorView(document.createElement("div"), {
      state: EditorState.create({ doc, selection: TextSelection.create(doc, from, to) }),
    });
    toggleBlockquote(view);
    expect(view.state.doc.eq(doc)).toBe(true);
    expect(view.state.doc.childCount).toBe(2);
    expect(view.state.doc.child(1).type.name).toBe("blockquote");
    // 直接调用 wrapBlockquote 同样不产生嵌套引用
    wrapBlockquote(view);
    expect(view.state.doc.eq(doc)).toBe(true);
    view.destroy();
  });

  it("引用外两端跨过中间引用块：toggleBlockquote 不嵌套已有引用、不改文档", () => {
    const schema = makeSchema();
    const before = schema.nodes.paragraph.create(null, [schema.text("before")]);
    const quote = schema.nodes.blockquote.create(null, [
      schema.nodes.paragraph.create(null, [schema.text("quoted")]),
    ]);
    const after = schema.nodes.paragraph.create(null, [schema.text("after")]);
    const doc = schema.nodes.doc.create(null, [before, quote, after]);
    let from = -1;
    let to = -1;
    doc.descendants((node, pos) => {
      if (node.isText && node.text === "before") from = pos + 1;
      if (node.isText && node.text === "after") to = pos + 2;
      return true;
    });
    const view = new EditorView(document.createElement("div"), {
      state: EditorState.create({ doc, selection: TextSelection.create(doc, from, to) }),
    });
    toggleBlockquote(view);
    expect(view.state.doc.eq(doc)).toBe(true);
    view.destroy();
  });

  it("纯段落多块选区仍正常包裹为单个引用（不因跨边界防护过度限制）", () => {
    const schema = makeSchema();
    const p1 = schema.nodes.paragraph.create(null, [schema.text("one")]);
    const p2 = schema.nodes.paragraph.create(null, [schema.text("two")]);
    const doc = schema.nodes.doc.create(null, [p1, p2]);
    let from = -1;
    let to = -1;
    doc.descendants((node, pos) => {
      if (node.isText && node.text === "one") from = pos + 1;
      if (node.isText && node.text === "two") to = pos + 2;
      return true;
    });
    const view = new EditorView(document.createElement("div"), {
      state: EditorState.create({ doc, selection: TextSelection.create(doc, from, to) }),
    });
    toggleBlockquote(view);
    expect(view.state.doc.childCount).toBe(1);
    expect(view.state.doc.firstChild?.type.name).toBe("blockquote");
    expect(view.state.doc.firstChild?.childCount).toBe(2);
    expect(view.state.doc.firstChild?.textContent).toBe("onetwo");
    view.destroy();
  });

  it("引用内 isolating 容器（提示框）阻断：不可规划、toggle 不改文档不拆列表", () => {
    const iso = new Schema({
      nodes: {
        doc: { content: "block+" },
        paragraph: { group: "block", content: "inline*", toDOM: () => ["p", 0] },
        blockquote: { group: "block", content: "block+", toDOM: () => ["blockquote", 0] },
        callout: {
          group: "block",
          content: "block+",
          isolating: true,
          toDOM: () => ["div", 0],
        },
        bullet_list: { group: "block", content: "list_item+", toDOM: () => ["ul", 0] },
        list_item: { content: "paragraph block*", toDOM: () => ["li", 0] },
        text: { group: "inline" },
      },
    });
    const li = iso.nodes.list_item.create(null, [
      iso.nodes.paragraph.create(null, [iso.text("x")]),
    ]);
    const ul = iso.nodes.bullet_list.create(null, [li]);
    const callout = iso.nodes.callout.create(null, [ul]);
    const quote = iso.nodes.blockquote.create(null, [callout]);
    const doc = iso.nodes.doc.create(null, [quote]);
    let cursor = -1;
    doc.descendants((node, pos) => {
      if (node.isText && node.text === "x") cursor = pos + 1;
      return true;
    });
    const view = new EditorView(document.createElement("div"), {
      state: EditorState.create({ doc, selection: TextSelection.create(doc, cursor) }),
    });
    expect(canLiftOutOfBlockquote(view.state)).toBe(false);
    toggleBlockquote(view);
    expect(view.state.doc.eq(doc)).toBe(true);
    expect(view.state.doc.firstChild?.firstChild?.type.name).toBe("callout");
    view.destroy();
  });
});
