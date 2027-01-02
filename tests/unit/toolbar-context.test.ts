// 工具栏上下文推导（#499）：用真实 ProseMirror schema/EditorState/EditorView 验证
// 行内格式激活态（选区 / storedMarks / 代码块禁用）、块类型、列表/任务、表格与块名称，
// 以及插件只在上下文变化时回调（避免每次按键触发工具栏重渲染）。

import { describe, it, expect } from "vitest";
import { Schema, type Node as ProseNode } from "@milkdown/kit/prose/model";
import { EditorState, NodeSelection, TextSelection } from "@milkdown/kit/prose/state";
import { EditorView } from "@milkdown/kit/prose/view";
import { CellSelection } from "@milkdown/kit/prose/tables";
import {
  computeToolbarContext,
  toolbarContextPlugin,
  DEFAULT_TOOLBAR_CONTEXT,
  type ToolbarContext,
} from "../../src/components/Editor/toolbar-context";

function makeSchema() {
  return new Schema({
    nodes: {
      doc: { content: "block+" },
      paragraph: { group: "block", content: "inline*", toDOM: () => ["p", 0] },
      heading: {
        group: "block",
        content: "inline*",
        attrs: { level: { default: 1 } },
        toDOM: (n) => [`h${n.attrs.level}`, 0],
      },
      code_block: {
        group: "block",
        content: "text*",
        marks: "",
        code: true,
        toDOM: () => ["pre", ["code", 0]],
      },
      math_inline: {
        group: "inline",
        inline: true,
        atom: true,
        attrs: { value: { default: "" } },
        toDOM: () => ["span", 0],
      },
      math_display: {
        group: "block",
        atom: true,
        attrs: { value: { default: "" } },
        toDOM: () => ["div", 0],
      },
      toc: { group: "block", atom: true, toDOM: () => ["div", { "data-toc": "" }] },
      blockquote: { group: "block", content: "block+", toDOM: () => ["blockquote", 0] },
      callout: {
        group: "block",
        content: "block+",
        isolating: true,
        toDOM: () => ["div", { "data-callout": "" }, 0],
      },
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
      frontmatter: {
        group: "block",
        atom: true,
        attrs: { value: { default: "" } },
        toDOM: () => ["pre", { "data-frontmatter": "" }],
      },
      hr: { group: "block", atom: true, toDOM: () => ["hr"] },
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

/** 找到包含指定文本的文本节点起始位置（cursor 在 offset 处 = pos + offset） */
function textPos(doc: ProseNode, needle: string, offset = 0): number {
  let found = -1;
  doc.descendants((node, pos) => {
    if (node.isText && node.text?.includes(needle)) {
      found = pos + node.text.indexOf(needle) + offset;
      return false;
    }
    return true;
  });
  if (found < 0) throw new Error(`text not found: ${needle}`);
  return found;
}

function stateWith(doc: ProseNode, selection?: { from: number; to?: number }) {
  return EditorState.create({
    doc,
    selection: selection
      ? TextSelection.create(doc, selection.from, selection.to ?? selection.from)
      : undefined,
  });
}

describe("#499 computeToolbarContext：行内格式激活态", () => {
  const schema = makeSchema();
  const strong = schema.marks.strong.create();
  const emphasis = schema.marks.emphasis.create();
  const strike = schema.marks.strike_through.create();
  const code = schema.marks.inlineCode.create();

  function richDoc() {
    return schema.nodes.doc.create(null, [
      schema.nodes.paragraph.create(null, [
        schema.text("plain "),
        schema.text("bold", [strong]),
        schema.text(" "),
        schema.text("italic", [emphasis]),
        schema.text(" "),
        schema.text("gone", [strike]),
        schema.text(" "),
        schema.text("code", [code]),
        schema.text(" end"),
      ]),
    ]);
  }

  it("空选区位于加粗文字内：strong=true，其余 false", () => {
    const doc = richDoc();
    const pos = textPos(doc, "bold", 2);
    const ctx = computeToolbarContext(stateWith(doc, { from: pos }));
    expect(ctx.strong).toBe(true);
    expect(ctx.emphasis).toBe(false);
    expect(ctx.strike).toBe(false);
    expect(ctx.inlineCode).toBe(false);
    expect(ctx.canFormatInline).toBe(true);
  });

  it("空选区位于斜体/删除线/行内代码内分别激活对应按钮", () => {
    const doc = richDoc();
    const italic = computeToolbarContext(stateWith(doc, { from: textPos(doc, "italic", 2) }));
    expect(italic.emphasis).toBe(true);
    expect(italic.strong).toBe(false);
    const gone = computeToolbarContext(stateWith(doc, { from: textPos(doc, "gone", 2) }));
    expect(gone.strike).toBe(true);
    const codeCtx = computeToolbarContext(stateWith(doc, { from: textPos(doc, "code", 2) }));
    expect(codeCtx.inlineCode).toBe(true);
    expect(codeCtx.strike).toBe(false);
  });

  it("非空选区覆盖加粗文字时 strong=true；纯文本选区为 false", () => {
    const doc = richDoc();
    const boldPos = textPos(doc, "bold", 0);
    const withBold = computeToolbarContext(
      stateWith(doc, { from: boldPos, to: boldPos + 4 }),
    );
    expect(withBold.strong).toBe(true);
    const plainPos = textPos(doc, "plain", 0);
    const plainOnly = computeToolbarContext(
      stateWith(doc, { from: plainPos, to: plainPos + 5 }),
    );
    expect(plainOnly.strong).toBe(false);
  });

  it("空选区 storedMarks（待输入格式）优先于光标前 marks", () => {
    const doc = schema.nodes.doc.create(null, [
      schema.nodes.paragraph.create(null, [schema.text("hello")]),
    ]);
    const base = stateWith(doc, { from: textPos(doc, "hello", 3) });
    const withStored = base.apply(base.tr.addStoredMark(schema.marks.emphasis.create()));
    const ctx = computeToolbarContext(withStored);
    expect(ctx.emphasis).toBe(true);
    expect(ctx.strong).toBe(false);
  });

  it("代码块内：行内格式禁用、inCodeBlock=true、列表/引用不可用、块名称为代码块", () => {
    const doc = schema.nodes.doc.create(null, [
      schema.nodes.code_block.create(null, [schema.text("const x = 1")]),
    ]);
    const ctx = computeToolbarContext(stateWith(doc, { from: 3 }));
    expect(ctx.inCodeBlock).toBe(true);
    expect(ctx.canFormatInline).toBe(false);
    expect(ctx.strong).toBe(false);
    expect(ctx.canWrapList).toBe(false);
    expect(ctx.canWrapQuote).toBe(false);
    expect(ctx.canInsertInlineMath).toBe(false);
    expect(ctx.canToggleCodeBlock).toBe(true);
    expect(ctx.blockLabel).toBe("代码块");
  });

  it("选中原子节点（分割线）：行内格式与列表/引用禁用，块名称为分割线", () => {
    const doc = schema.nodes.doc.create(null, [
      schema.nodes.hr.create(),
      schema.nodes.paragraph.create(null, [schema.text("正文")]),
    ]);
    const state = EditorState.create({
      doc,
      selection: NodeSelection.create(doc, 0),
    });
    const ctx = computeToolbarContext(state);
    expect(ctx.canFormatInline).toBe(false);
    expect(ctx.canWrapList).toBe(false);
    expect(ctx.canWrapQuote).toBe(false);
    expect(ctx.canToggleHeading).toBe(false);
    expect(ctx.canToggleCodeBlock).toBe(false);
    expect(ctx.canInsertBlock).toBe(false);
    expect(ctx.canInsertInlineMath).toBe(false);
    expect(ctx.blockLabel).toBe("分割线");
  });

  it("默认上下文为全关闭（供组件初始渲染使用）", () => {
    expect(DEFAULT_TOOLBAR_CONTEXT.strong).toBe(false);
    expect(DEFAULT_TOOLBAR_CONTEXT.inTable).toBe(false);
    expect(DEFAULT_TOOLBAR_CONTEXT.blockLabel).toBe("块");
  });
});

describe("#499 computeToolbarContext：块类型、列表与任务", () => {
  const schema = makeSchema();

  it("标题级别与可包裹状态", () => {
    const doc = schema.nodes.doc.create(null, [
      schema.nodes.heading.create({ level: 2 }, [schema.text("Title")]),
    ]);
    const ctx = computeToolbarContext(stateWith(doc, { from: 3 }));
    expect(ctx.headingLevel).toBe(2);
    expect(ctx.canWrapList).toBe(true);
    expect(ctx.canWrapQuote).toBe(true);
    expect(ctx.blockLabel).toBe("标题");
  });

  it("普通段落：headingLevel=null，可包裹列表与引用，块名称为段落", () => {
    const doc = schema.nodes.doc.create(null, [
      schema.nodes.paragraph.create(null, [schema.text("hello")]),
    ]);
    const ctx = computeToolbarContext(stateWith(doc, { from: 2 }));
    expect(ctx.headingLevel).toBeNull();
    expect(ctx.canWrapList).toBe(true);
    expect(ctx.canWrapQuote).toBe(true);
    expect(ctx.canToggleHeading).toBe(true);
    expect(ctx.canToggleCodeBlock).toBe(true);
    expect(ctx.canInsertBlock).toBe(true);
    expect(ctx.canInsertInlineMath).toBe(true);
    expect(ctx.inBulletList).toBe(false);
    expect(ctx.taskItem).toBe(false);
    expect(ctx.blockLabel).toBe("段落");
  });

  it("无序普通列表项：inBulletList=true、taskItem=false；单项列表删除目标是整个列表", () => {
    const doc = schema.nodes.doc.create(null, [
      schema.nodes.bullet_list.create(null, [
        schema.nodes.list_item.create(null, [
          schema.nodes.paragraph.create(null, [schema.text("item")]),
        ]),
      ]),
    ]);
    const ctx = computeToolbarContext(stateWith(doc, { from: 4 }));
    expect(ctx.inBulletList).toBe(true);
    expect(ctx.inOrderedList).toBe(false);
    expect(ctx.taskItem).toBe(false);
    expect(ctx.canWrapList).toBe(true);
    // 父列表仅此一项：与 deleteCurrentBlock 删除整个列表的口径一致
    expect(ctx.blockLabel).toBe("列表");
  });

  it("多项列表中的普通列表项：删除目标为当前列表项", () => {
    const doc = schema.nodes.doc.create(null, [
      schema.nodes.bullet_list.create(null, [
        schema.nodes.list_item.create(null, [
          schema.nodes.paragraph.create(null, [schema.text("one")]),
        ]),
        schema.nodes.list_item.create(null, [
          schema.nodes.paragraph.create(null, [schema.text("two")]),
        ]),
      ]),
    ]);
    const ctx = computeToolbarContext(stateWith(doc, { from: 4 }));
    expect(ctx.inBulletList).toBe(true);
    expect(ctx.blockLabel).toBe("列表项");
  });

  it("有序任务列表项：inOrderedList=true 且 taskItem=true", () => {
    const doc = schema.nodes.doc.create(null, [
      schema.nodes.ordered_list.create({ order: 1 }, [
        schema.nodes.list_item.create({ checked: false, listType: "ordered", label: "1." }, [
          schema.nodes.paragraph.create(null, [schema.text("todo")]),
        ]),
      ]),
    ]);
    const ctx = computeToolbarContext(stateWith(doc, { from: 4 }));
    expect(ctx.inOrderedList).toBe(true);
    expect(ctx.inBulletList).toBe(false);
    expect(ctx.taskItem).toBe(true);
  });

  it("嵌套列表：按最内层所在列表与列表项判断", () => {
    const doc = schema.nodes.doc.create(null, [
      schema.nodes.bullet_list.create(null, [
        schema.nodes.list_item.create({ checked: false }, [
          schema.nodes.paragraph.create(null, [schema.text("parent")]),
          schema.nodes.ordered_list.create(null, [
            schema.nodes.list_item.create({ checked: null, listType: "ordered", label: "1." }, [
              schema.nodes.paragraph.create(null, [schema.text("child")]),
            ]),
          ]),
        ]),
      ]),
    ]);
    const ctx = computeToolbarContext(stateWith(doc, { from: textPos(doc, "child", 2) }));
    expect(ctx.inOrderedList).toBe(true);
    expect(ctx.inBulletList).toBe(false);
    expect(ctx.taskItem).toBe(false);
  });

  it("引用块内：inBlockquote=true 且可取消引用", () => {
    const doc = schema.nodes.doc.create(null, [
      schema.nodes.blockquote.create(null, [
        schema.nodes.paragraph.create(null, [schema.text("quote")]),
      ]),
    ]);
    const ctx = computeToolbarContext(stateWith(doc, { from: 3 }));
    expect(ctx.inBlockquote).toBe(true);
    expect(ctx.canWrapQuote).toBe(true);
    expect(ctx.blockLabel).toBe("引用块");
  });

  it("表格单元格内：inTable=true、列表不可包裹、块名称为表格", () => {
    const doc = schema.nodes.doc.create(null, [
      schema.nodes.table.create(null, [
        schema.nodes.table_row.create(null, [
          schema.nodes.table_cell.create(null, [
            schema.nodes.paragraph.create(null, [schema.text("cell")]),
          ]),
        ]),
      ]),
    ]);
    const ctx = computeToolbarContext(stateWith(doc, { from: textPos(doc, "cell", 2) }));
    expect(ctx.inTable).toBe(true);
    expect(ctx.canWrapList).toBe(false);
    expect(ctx.canWrapQuote).toBe(false);
    expect(ctx.canToggleHeading).toBe(false);
    expect(ctx.canToggleCodeBlock).toBe(false);
    expect(ctx.canInsertBlock).toBe(false);
    expect(ctx.canInsertInlineMath).toBe(true);
    expect(ctx.blockLabel).toBe("表格");
  });

  it("文档已有 frontmatter：hasFrontmatter=true", () => {
    const doc = schema.nodes.doc.create(null, [
      schema.nodes.frontmatter.create({ value: "title: x" }),
      schema.nodes.paragraph.create(null, [schema.text("body")]),
    ]);
    const ctx = computeToolbarContext(stateWith(doc, { from: doc.child(0).nodeSize + 2 }));
    expect(ctx.hasFrontmatter).toBe(true);
  });

  it("列表项首段不可包裹引用（避免 invalid content 静默空操作），第二段可包裹", () => {
    const doc = schema.nodes.doc.create(null, [
      schema.nodes.bullet_list.create(null, [
        schema.nodes.list_item.create(null, [
          schema.nodes.paragraph.create(null, [schema.text("首段")]),
          schema.nodes.paragraph.create(null, [schema.text("次段")]),
        ]),
      ]),
    ]);
    const first = computeToolbarContext(stateWith(doc, { from: textPos(doc, "首段", 1) }));
    expect(first.canWrapList).toBe(true);
    expect(first.canWrapQuote).toBe(false);

    const second = computeToolbarContext(stateWith(doc, { from: textPos(doc, "次段", 1) }));
    expect(second.canWrapQuote).toBe(true);
  });

  it("引用内列表项首段：取消引用走 lift 可拆出首段，引用按钮保持可用", () => {
    const doc = schema.nodes.doc.create(null, [
      schema.nodes.blockquote.create(null, [
        schema.nodes.bullet_list.create(null, [
          schema.nodes.list_item.create(null, [
            schema.nodes.paragraph.create(null, [schema.text("引用内项")]),
          ]),
        ]),
      ]),
    ]);
    const ctx = computeToolbarContext(stateWith(doc, { from: textPos(doc, "引用内项", 1) }));
    expect(ctx.inBlockquote).toBe(true);
    expect(ctx.canWrapQuote).toBe(true);
  });

  it("引用内列表项首段带嵌套列表：单块 lift 失败但可整体提出列表，引用按钮仍可用", () => {
    const nested = schema.nodes.bullet_list.create(null, [
      schema.nodes.list_item.create(null, [
        schema.nodes.paragraph.create(null, [schema.text("two")]),
      ]),
    ]);
    const doc = schema.nodes.doc.create(null, [
      schema.nodes.blockquote.create(null, [
        schema.nodes.bullet_list.create(null, [
          schema.nodes.list_item.create(null, [
            schema.nodes.paragraph.create(null, [schema.text("one")]),
            nested,
          ]),
        ]),
      ]),
    ]);
    const ctx = computeToolbarContext(stateWith(doc, { from: textPos(doc, "one", 1) }));
    expect(ctx.inBlockquote).toBe(true);
    expect(ctx.canWrapQuote).toBe(true);
  });

  it("跨引用边界选区（引用内 → 引用外）：两端不都在引用内，引用按钮禁用而非空操作", () => {
    const doc = schema.nodes.doc.create(null, [
      schema.nodes.blockquote.create(null, [
        schema.nodes.paragraph.create(null, [schema.text("in")]),
      ]),
      schema.nodes.paragraph.create(null, [schema.text("out")]),
    ]);
    const from = textPos(doc, "in", 1);
    const to = textPos(doc, "out", 2);
    const ctx = computeToolbarContext(stateWith(doc, { from, to }));
    expect(ctx.inBlockquote).toBe(false);
    expect(ctx.canWrapQuote).toBe(false);
  });

  it("跨引用边界选区（引用外段落 → 引用内）：不得走包裹路径产生嵌套引用", () => {
    const doc = schema.nodes.doc.create(null, [
      schema.nodes.paragraph.create(null, [schema.text("out")]),
      schema.nodes.blockquote.create(null, [
        schema.nodes.paragraph.create(null, [schema.text("in")]),
      ]),
    ]);
    const from = textPos(doc, "out", 1);
    const to = textPos(doc, "in", 1);
    const ctx = computeToolbarContext(stateWith(doc, { from, to }));
    expect(ctx.inBlockquote).toBe(false);
    expect(ctx.canWrapQuote).toBe(false);
  });

  it("引用外两端跨过中间引用块的选区：包裹会嵌套已有引用，引用按钮禁用", () => {
    const doc = schema.nodes.doc.create(null, [
      schema.nodes.paragraph.create(null, [schema.text("before")]),
      schema.nodes.blockquote.create(null, [
        schema.nodes.paragraph.create(null, [schema.text("quoted")]),
      ]),
      schema.nodes.paragraph.create(null, [schema.text("after")]),
    ]);
    const from = textPos(doc, "before", 1);
    const to = textPos(doc, "after", 2);
    const ctx = computeToolbarContext(stateWith(doc, { from, to }));
    expect(ctx.inBlockquote).toBe(false);
    expect(ctx.canWrapQuote).toBe(false);
  });

  it("引用内列表 → 引用外段落跨边界选区：不可规划，引用按钮禁用", () => {
    const doc = schema.nodes.doc.create(null, [
      schema.nodes.blockquote.create(null, [
        schema.nodes.bullet_list.create(null, [
          schema.nodes.list_item.create(null, [
            schema.nodes.paragraph.create(null, [schema.text("one")]),
          ]),
        ]),
      ]),
      schema.nodes.paragraph.create(null, [schema.text("two")]),
    ]);
    const from = textPos(doc, "one", 1);
    const to = textPos(doc, "two", 2);
    const ctx = computeToolbarContext(stateWith(doc, { from, to }));
    expect(ctx.inBlockquote).toBe(false);
    expect(ctx.canWrapQuote).toBe(false);
  });

  it("引用内 isolating 容器（提示框）阻断 lift：引用按钮禁用", () => {
    const doc = schema.nodes.doc.create(null, [
      schema.nodes.blockquote.create(null, [
        schema.nodes.callout.create(null, [
          schema.nodes.bullet_list.create(null, [
            schema.nodes.list_item.create(null, [
              schema.nodes.paragraph.create(null, [schema.text("x")]),
            ]),
          ]),
        ]),
      ]),
    ]);
    const ctx = computeToolbarContext(stateWith(doc, { from: textPos(doc, "x", 1) }));
    expect(ctx.inBlockquote).toBe(true);
    expect(ctx.canWrapQuote).toBe(false);
  });

  it("表格单元格选区（CellSelection）：inTable=true、列表/引用不可包裹、块名称为表格", () => {
    const cell = (text: string) =>
      schema.nodes.table_cell.create(null, [
        schema.nodes.paragraph.create(null, [schema.text(text)]),
      ]);
    const doc = schema.nodes.doc.create(null, [
      schema.nodes.table.create(null, [
        schema.nodes.table_row.create(null, [cell("A"), cell("B")]),
        schema.nodes.table_row.create(null, [cell("C"), cell("D")]),
      ]),
    ]);
    const cellPositions: number[] = [];
    doc.descendants((node, pos) => {
      if (node.type.name === "table_cell") cellPositions.push(pos);
      return true;
    });
    expect(cellPositions.length).toBe(4);
    const selection = CellSelection.create(doc, cellPositions[0], cellPositions[3]);
    const state = EditorState.create({ doc, selection });
    const ctx = computeToolbarContext(state);
    expect(ctx.inTable).toBe(true);
    expect(ctx.canWrapList).toBe(false);
    expect(ctx.canWrapQuote).toBe(false);
    expect(ctx.canToggleHeading).toBe(false);
    expect(ctx.canToggleCodeBlock).toBe(false);
    expect(ctx.canInsertBlock).toBe(false);
    expect(ctx.canInsertInlineMath).toBe(false);
    expect(ctx.blockLabel).toBe("表格");
  });

  it("引用内表格的单元格选区：删除目标与 deleteCurrentBlock 一致为整个引用块", () => {
    const cell = (text: string) =>
      schema.nodes.table_cell.create(null, [
        schema.nodes.paragraph.create(null, [schema.text(text)]),
      ]);
    const table = schema.nodes.table.create(null, [
      schema.nodes.table_row.create(null, [cell("A"), cell("B")]),
    ]);
    const doc = schema.nodes.doc.create(null, [
      schema.nodes.blockquote.create(null, [table]),
    ]);
    const cellPositions: number[] = [];
    doc.descendants((node, pos) => {
      if (node.type.name === "table_cell") cellPositions.push(pos);
      return true;
    });
    const state = EditorState.create({
      doc,
      selection: CellSelection.create(doc, cellPositions[0], cellPositions[1]),
    });
    const ctx = computeToolbarContext(state);
    expect(ctx.inTable).toBe(true);
    expect(ctx.blockLabel).toBe("引用块");
  });
});

describe("#499 toolbarContextPlugin：仅在上下文变化时回调", () => {
  const schema = makeSchema();
  const strong = schema.marks.strong.create();

  it("初始化回调一次；纯选区移动且上下文不变不重复回调；切换格式后回调新快照", () => {
    const doc = schema.nodes.doc.create(null, [
      schema.nodes.paragraph.create(null, [schema.text("aaa")]),
      schema.nodes.paragraph.create(null, [schema.text("bbb")]),
    ]);
    const calls: ToolbarContext[] = [];
    const plugin = toolbarContextPlugin((ctx) => calls.push(ctx));
    const state = EditorState.create({
      doc,
      selection: TextSelection.create(doc, 2),
      plugins: [plugin],
    });
    const view = new EditorView(document.createElement("div"), { state });
    expect(calls).toHaveLength(1);
    expect(calls[0].strong).toBe(false);

    // 在纯文本之间移动光标：上下文不变 → 不回调
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 6)));
    expect(calls).toHaveLength(1);

    // 选中文字并加粗：上下文变化 → 回调 strong=true
    const boldTr = view.state.tr;
    boldTr.addMark(1, 4, strong);
    boldTr.setSelection(TextSelection.create(boldTr.doc, 1, 4));
    view.dispatch(boldTr);
    expect(calls).toHaveLength(2);
    expect(calls[1].strong).toBe(true);

    // 再次移动光标到另一段纯文本：上下文变化 → 回调 strong=false
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 6)));
    expect(calls).toHaveLength(3);
    expect(calls[2].strong).toBe(false);
    view.destroy();
  });
});
