// 行内格式命令（#499）：真实 ProseMirror schema/EditorState/EditorView 断言
// - 有选区：加粗/斜体/删除线/行内代码的添加与移除；行内代码与其它 mark 互斥
// - 空选区：切换 storedMarks（点击后继续输入即生效），行内代码同样支持
// - 代码块内（marks 禁用）：不产生任何 mark / storedMarks

import { describe, it, expect } from "vitest";
import { Schema, type Mark } from "@milkdown/kit/prose/model";
import { EditorState, TextSelection } from "@milkdown/kit/prose/state";
import { EditorView } from "@milkdown/kit/prose/view";
import { CellSelection } from "@milkdown/kit/prose/tables";
import { toggleInlineFormat } from "../../src/components/Editor/inline-commands";
import { computeToolbarContext } from "../../src/components/Editor/toolbar-context";

function makeSchema() {
  return new Schema({
    nodes: {
      doc: { content: "block+" },
      paragraph: { group: "block", content: "inline*", toDOM: () => ["p", 0] },
      code_block: {
        group: "block",
        content: "text*",
        marks: "",
        code: true,
        toDOM: () => ["pre", ["code", 0]],
      },
      table: {
        group: "block",
        content: "table_row+",
        tableRole: "table",
        toDOM: () => ["table", ["tbody", 0]],
      },
      table_row: { content: "table_cell+", tableRole: "row", toDOM: () => ["tr", 0] },
      table_cell: {
        content: "paragraph",
        tableRole: "cell",
        attrs: {
          colspan: { default: 1 },
          rowspan: { default: 1 },
          colwidth: { default: null },
        },
        toDOM: () => ["td", 0],
      },
      text: { group: "inline" },
    },
    marks: {
      strong: { toDOM: () => ["strong", 0] },
      emphasis: { toDOM: () => ["em", 0] },
      strike_through: { toDOM: () => ["del", 0] },
      inlineCode: { code: true, toDOM: () => ["code", 0] },
    },
  });
}

function makeParagraphView(schema: Schema, text: string, from: number, to?: number) {
  const doc = schema.nodes.doc.create(null, [
    schema.nodes.paragraph.create(null, [schema.text(text)]),
  ]);
  const state = EditorState.create({
    doc,
    selection: TextSelection.create(doc, from, to ?? from),
  });
  const view = new EditorView(document.createElement("div"), { state });
  return view;
}

describe("#499 toggleInlineFormat：选区切换", () => {
  const schema = makeSchema();

  it("加粗：选区添加 strong mark，再次点击移除", () => {
    const view = makeParagraphView(schema, "hello world", 7, 12);
    toggleInlineFormat(view, "strong");
    const strong = schema.marks.strong;
    expect(view.state.doc.rangeHasMark(7, 12, strong)).toBe(true);
    expect(view.state.doc.textBetween(7, 12)).toBe("world");
    // 选区保留
    expect(view.state.selection.from).toBe(7);
    expect(view.state.selection.to).toBe(12);

    toggleInlineFormat(view, "strong");
    expect(view.state.doc.rangeHasMark(7, 12, strong)).toBe(false);
    view.destroy();
  });

  it("斜体与删除线：分别切换对应 mark", () => {
    const view = makeParagraphView(schema, "hello world", 1, 6);
    toggleInlineFormat(view, "emphasis");
    expect(view.state.doc.rangeHasMark(1, 6, schema.marks.emphasis)).toBe(true);
    toggleInlineFormat(view, "strike_through");
    expect(view.state.doc.rangeHasMark(1, 6, schema.marks.strike_through)).toBe(true);
    // 两种 mark 可并存
    expect(view.state.doc.rangeHasMark(1, 6, schema.marks.emphasis)).toBe(true);
    toggleInlineFormat(view, "emphasis");
    expect(view.state.doc.rangeHasMark(1, 6, schema.marks.emphasis)).toBe(false);
    view.destroy();
  });

  it("行内代码：添加时移除其它 mark，再次点击移除自身", () => {
    const view = makeParagraphView(schema, "hello world", 7, 12);
    toggleInlineFormat(view, "strong");
    expect(view.state.doc.rangeHasMark(7, 12, schema.marks.strong)).toBe(true);

    toggleInlineFormat(view, "inlineCode");
    expect(view.state.doc.rangeHasMark(7, 12, schema.marks.inlineCode)).toBe(true);
    expect(view.state.doc.rangeHasMark(7, 12, schema.marks.strong)).toBe(false);

    toggleInlineFormat(view, "inlineCode");
    expect(view.state.doc.rangeHasMark(7, 12, schema.marks.inlineCode)).toBe(false);
    view.destroy();
  });
});

describe("#499 toggleInlineFormat：空选区 storedMarks", () => {
  const schema = makeSchema();

  it("加粗空选区：设置/取消 storedMarks", () => {
    const view = makeParagraphView(schema, "hello", 3);
    toggleInlineFormat(view, "strong");
    expect(view.state.storedMarks?.some((m) => m.type === schema.marks.strong)).toBe(true);
    expect(view.state.doc.rangeHasMark(1, 6, schema.marks.strong)).toBe(false);

    toggleInlineFormat(view, "strong");
    expect(view.state.storedMarks?.some((m) => m.type === schema.marks.strong) ?? false).toBe(false);
    view.destroy();
  });

  it("行内代码空选区：设置 storedMarks 并清掉其它待生效 mark", () => {
    const view = makeParagraphView(schema, "hello", 3);
    toggleInlineFormat(view, "strong");
    expect(view.state.storedMarks?.some((m) => m.type === schema.marks.strong)).toBe(true);

    toggleInlineFormat(view, "inlineCode");
    const stored = view.state.storedMarks ?? [];
    expect(stored.some((m) => m.type === schema.marks.inlineCode)).toBe(true);
    expect(stored.some((m) => m.type === schema.marks.strong)).toBe(false);

    toggleInlineFormat(view, "inlineCode");
    expect(
      view.state.storedMarks?.some((m) => m.type === schema.marks.inlineCode) ?? false,
    ).toBe(false);
    view.destroy();
  });
});

describe("#499 toggleInlineFormat：代码块内不生效", () => {
  const schema = makeSchema();

  it("代码块空选区：加粗/行内代码均不写入 storedMarks，文档不变", () => {
    const doc = schema.nodes.doc.create(null, [
      schema.nodes.code_block.create(null, [schema.text("const x = 1")]),
    ]);
    const state = EditorState.create({ doc, selection: TextSelection.create(doc, 3) });
    const view = new EditorView(document.createElement("div"), { state });
    const before = view.state.doc;

    toggleInlineFormat(view, "strong");
    toggleInlineFormat(view, "inlineCode");
    expect(view.state.storedMarks ?? null).toBeNull();
    expect(view.state.doc.eq(before)).toBe(true);
    view.destroy();
  });
});

describe("#499 toggleInlineFormat：跨段落与代码块混合选区", () => {
  const schema = makeSchema();

  function makeMixedView(from: number, to: number) {
    const doc = schema.nodes.doc.create(null, [
      schema.nodes.paragraph.create(null, [schema.text("hello")]),
      schema.nodes.code_block.create(null, [schema.text("const x = 1")]),
    ]);
    // paragraph 0..7（文本 1..6），code_block 7..20（文本 8..19）
    const state = EditorState.create({ doc, selection: TextSelection.create(doc, from, to) });
    return new EditorView(document.createElement("div"), { state });
  }

  it("行内代码只写入支持 mark 的文本块：代码块文本不产生非法 mark，文档校验通过", () => {
    const view = makeMixedView(2, 12);
    toggleInlineFormat(view, "inlineCode");
    // 文档必须保持 schema 合法（code_block marks: "" 不允许携带任何 mark）
    expect(() => view.state.doc.check()).not.toThrow();
    let codeTextMarks: readonly Mark[] | null = null;
    view.state.doc.descendants((node) => {
      if (node.isText && node.text === "const x = 1") codeTextMarks = node.marks;
      return true;
    });
    expect(codeTextMarks).toEqual([]);
    // 段落内选中部分获得 inlineCode，未选中部分不受影响
    expect(view.state.doc.rangeHasMark(2, 6, schema.marks.inlineCode)).toBe(true);
    expect(view.state.doc.rangeHasMark(1, 2, schema.marks.inlineCode)).toBe(false);
    // 代码块文本保持原样
    expect(view.state.doc.textBetween(8, 19)).toBe("const x = 1");
    view.destroy();
  });

  it("再次切换只移除支持 mark 的文本块上的行内代码，文档保持合法", () => {
    const view = makeMixedView(2, 12);
    toggleInlineFormat(view, "inlineCode");
    toggleInlineFormat(view, "inlineCode");
    expect(() => view.state.doc.check()).not.toThrow();
    expect(view.state.doc.rangeHasMark(2, 6, schema.marks.inlineCode)).toBe(false);
    expect(view.state.doc.textBetween(8, 19)).toBe("const x = 1");
    view.destroy();
  });

  it("加粗/斜体/删除线在混合选区同样不写入代码块，且工具栏仍允许格式", () => {
    const view = makeMixedView(2, 12);
    expect(computeToolbarContext(view.state).canFormatInline).toBe(true);
    toggleInlineFormat(view, "strong");
    toggleInlineFormat(view, "emphasis");
    toggleInlineFormat(view, "strike_through");
    expect(() => view.state.doc.check()).not.toThrow();
    expect(view.state.doc.rangeHasMark(2, 6, schema.marks.strong)).toBe(true);
    expect(view.state.doc.rangeHasMark(2, 6, schema.marks.emphasis)).toBe(true);
    expect(view.state.doc.rangeHasMark(2, 6, schema.marks.strike_through)).toBe(true);
    let codeTextMarks: readonly Mark[] | null = null;
    view.state.doc.descendants((node) => {
      if (node.isText && node.text === "const x = 1") codeTextMarks = node.marks;
      return true;
    });
    expect(codeTextMarks).toEqual([]);
    expect(view.state.doc.textBetween(8, 19)).toBe("const x = 1");
    view.destroy();
  });
});

describe("#499 toggleInlineFormat：表格单元格选区（CellSelection）跨单元格一致", () => {
  const schema = makeSchema();

  function makeCellSelectionView() {
    const cell = (text: string, marks: Mark[] = []) =>
      schema.nodes.table_cell.create(null, [
        schema.nodes.paragraph.create(null, [schema.text(text, marks)]),
      ]);
    const strongMark = schema.marks.strong.create();
    const doc = schema.nodes.doc.create(null, [
      schema.nodes.table.create(null, [
        schema.nodes.table_row.create(null, [cell("A", [strongMark]), cell("B")]),
      ]),
    ]);
    const cellPositions: number[] = [];
    doc.descendants((node, pos) => {
      if (node.type.name === "table_cell") cellPositions.push(pos);
      return true;
    });
    const selection = CellSelection.create(doc, cellPositions[0], cellPositions[1]);
    const state = EditorState.create({ doc, selection });
    return new EditorView(document.createElement("div"), { state });
  }

  it("混合格式选区：激活态按全部 ranges 判定（与 toggleMark 移除方向一致）", () => {
    const view = makeCellSelectionView();
    // A 加粗、B 普通：some(rangeHasMark) 为 true，与 toggleMark 的 removeWhenPresent 一致
    expect(computeToolbarContext(view.state).strong).toBe(true);

    toggleInlineFormat(view, "strong");
    // 两个单元格都不再含 strong（A 被移除，B 本就无）
    const strong = schema.marks.strong;
    let hasStrong = false;
    view.state.doc.descendants((node) => {
      if (node.isText && strong.isInSet(node.marks)) hasStrong = true;
      return true;
    });
    expect(hasStrong).toBe(false);
    expect(computeToolbarContext(view.state).strong).toBe(false);
    view.destroy();
  });

  it("行内代码作用于全部选中单元格（不只 head 单元格），且与其它 mark 互斥", () => {
    const view = makeCellSelectionView();
    toggleInlineFormat(view, "inlineCode");

    const codeType = schema.marks.inlineCode;
    const codeTexts: string[] = [];
    let hasStrong = false;
    view.state.doc.descendants((node) => {
      if (node.isText) {
        if (codeType.isInSet(node.marks)) codeTexts.push(node.text ?? "");
        if (schema.marks.strong.isInSet(node.marks)) hasStrong = true;
      }
      return true;
    });
    expect(codeTexts).toEqual(["A", "B"]);
    expect(hasStrong).toBe(false);
    expect(computeToolbarContext(view.state).inlineCode).toBe(true);

    // 再次切换：两个单元格一起移除行内代码
    toggleInlineFormat(view, "inlineCode");
    let stillCode = false;
    view.state.doc.descendants((node) => {
      if (node.isText && codeType.isInSet(node.marks)) stillCode = true;
      return true;
    });
    expect(stillCode).toBe(false);
    view.destroy();
  });
});
