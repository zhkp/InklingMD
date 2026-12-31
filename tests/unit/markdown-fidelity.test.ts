// Markdown 语法保真专项（issue #497）
//
// 覆盖 Editor.tsx 同款装配（smartPasteHarness 已同步装配 configureMarkdownFidelity /
// remarkBulletMarkerPlugin / bulletListMarkerSchema / listItemSpreadSchema）下的
// parse → serialize 往返：
// - callout 保留原文 `[!TYPE]` 大小写/别名、不转义、不插空引用行；首行行内格式不丢
// - `[TOC]` 输出未转义的 `[TOC]`
// - 列表保留原文 bullet 标记（`-` / `*` / `+`）、保持紧凑（tight）不被拆出空行，
//   真正的松散列表仍保持松散
// - 二次往返幂等

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DOMParser, DOMSerializer } from "@milkdown/kit/prose/model";
import { createHarness, findNode, type Harness } from "../fixtures/smartPasteHarness";

let h: Harness;

beforeAll(async () => {
  h = await createHarness({ markdown: "" });
}, 30_000);

afterAll(async () => {
  await h.destroy();
});

/** parse → serialize 往返，断言逐字一致且再次往返仍一致 */
function expectByteStable(markdown: string): void {
  const doc = h.parse(markdown);
  const once = h.serialize(doc);
  expect(once, markdown).toBe(markdown);
  const twice = h.serialize(h.parse(once));
  expect(twice, markdown).toBe(once);
}

describe("Markdown 语法保真（#497）", () => {
  it("无序列表保留原文 bullet 标记（- / * / +）与紧凑结构", () => {
    expectByteStable("- a\n- b\n");
    expectByteStable("* a\n* b\n");
    expectByteStable("+ a\n+ b\n");
    expectByteStable("- a\n  - b\n  - c\n");
    expectByteStable("- a\n  - b\n\n- c\n");
    // 同一文档内不同列表可使用不同 marker 风格
    expectByteStable("- a\n- b\n\n* c\n* d\n\n+ e\n+ f\n");
  });

  it("松散列表保持松散，不被压成紧凑", () => {
    expectByteStable("- a\n\n- b\n");
    expectByteStable("1. a\n\n2. b\n");
    expectByteStable("- a\n\n  second para\n- b\n");
  });

  it("有序列表保持紧凑与起始编号", () => {
    expectByteStable("1. a\n2. b\n");
    expectByteStable("3. a\n4. b\n");
  });

  it("callout 保留原文大小写与别名，不转义、不插空引用行", () => {
    for (const md of [
      "> [!TIP]\n> 这是一条提示。\n",
      "> [!WARNING]\n> 这是一条警告。\n",
      "> [!NOTE]\n> 这是一条注意。\n",
      "> [!IMPORTANT]\n> 这是一条重要提示。\n",
      "> [!Hint]\n> 别名写法保留原文。\n",
      "> [!tip]\n> 小写写法保留原文。\n",
    ]) {
      expectByteStable(md);
      expect(h.serialize(h.parse(md))).not.toContain("\\[!");
    }
  });

  it("callout 首行行内格式、多段与嵌套列表不丢失", () => {
    expectByteStable("> [!TIP]\n> **加粗** 与 [链接](https://example.com)\n");
    expectByteStable("> [!NOTE]\n> 多段第一段。\n>\n> 多段第二段。\n");
    // 首块不是段落（列表/引用/表格/编号非 1 列表）：用空引用行隔开保证块边界，
    // 不允许为了去掉 `>` 空行而把后续块压进 marker 段落（#497 复审）
    expectByteStable("> [!TIP]\n>\n> - 项一\n> - 项二\n");
    expectByteStable("> [!TIP]\n>\n> 2. a\n> 3. b\n");
    expectByteStable("> [!TIP]\n>\n> | a | b |\n> | - | - |\n>\n> 后\n");
    expectByteStable("> [!TIP]\n>\n> > 引用\n>\n> 后\n");
    expectByteStable("> [!TIP]\n>\n> - 项一\n>\n> 结束\n");
  });

  it("空 callout 不插入多余 `>` 空行", () => {
    expectByteStable("> [!TIP]\n");
    expectByteStable("> [!NOTE]\n");
  });

  it("同行 callout 归一为两行后稳定（不丢内容）", () => {
    const md = "> [!TIP] 技巧内容\n";
    const once = h.serialize(h.parse(md));
    expect(once).toBe("> [!TIP]\n> 技巧内容\n");
    expect(h.serialize(h.parse(once))).toBe(once);
  });

  it("callout/列表 marker 经 DOM 序列化→解析（复制粘贴路径）不丢失", () => {
    for (const md of [
      "* a\n* b\n",
      "+ a\n+ b\n",
      "> [!Hint]\n> 别名保留。\n",
    ]) {
      const doc = h.parse(md);
      const schema = h.view.state.schema;
      const dom = document.createElement("div");
      dom.appendChild(
        DOMSerializer.fromSchema(schema).serializeFragment(doc.content, {
          document,
        }),
      );
      const pasted = DOMParser.fromSchema(schema).parse(dom);
      expect(h.serialize(pasted), md).toBe(md);
    }
  });

  it("[TOC] 输出未转义占位，外部工具可识别", () => {
    const md = "# 标题\n\n[TOC]\n\n## 一级章节\n\n正文。\n";
    expectByteStable(md);
    expect(findNode(h.parse(md), "toc")).toBeTruthy();
    expect(h.serialize(h.parse(md))).not.toContain("\\[TOC\\]");
  });

  it("issue 复现夹具整体逐字往返（callout + 任务列表 + [TOC]）", () => {
    expectByteStable(
      "> [!TIP]\n> 这是一条提示。\n\n- [x] 已完成\n- [ ] 未完成\n\n[TOC]\n",
    );
  });

  it("紧凑列表项混排列表/段落时规范为 loose，重解析不吞并后续段落（#497 复审）", () => {
    const schema = h.view.state.schema;
    const para = (text: string) => schema.nodes.paragraph.create(null, schema.text(text));
    const item = (content: Parameters<typeof schema.nodes.list_item.create>[1]) =>
      schema.nodes.list_item.create({ spread: "false" }, content);
    const mkList = () =>
      schema.nodes.bullet_list.create({ spread: "false" }, [
        item([
          para("a"),
          schema.nodes.bullet_list.create({ spread: "false" }, [item([para("b")])]),
          para("new"),
        ]),
        item([para("c")]),
      ]);
    const doc = schema.nodes.doc.create(null, mkList());
    const out = h.serialize(doc);
    expect(out).toBe("- a\n\n  - b\n\n  new\n- c\n");

    const reparsed = h.parse(out);
    const firstItem = reparsed.firstChild!.firstChild!;
    expect(firstItem.childCount).toBe(3);
    expect(firstItem.child(2).type.name).toBe("paragraph");
    expect(firstItem.child(2).textContent).toBe("new");
    expect(firstItem.attrs.spread).toBe("true");
    expect(h.serialize(reparsed)).toBe(out);

    // 段落 + 起始编号非 1 的有序列表：不压紧，否则有序列表会被段落吞掉
    const orderedDoc = schema.nodes.doc.create(
      null,
      schema.nodes.bullet_list.create({ spread: "false" }, [
        item([
          para("a"),
          schema.nodes.ordered_list.create({ order: 2, spread: "false" }, [
            item([para("b")]),
          ]),
        ]),
      ]),
    );
    const orderedOut = h.serialize(orderedDoc);
    expect(orderedOut).toBe("- a\n\n  2. b\n");
    const orderedReparsed = h.parse(orderedOut);
    expect(orderedReparsed.firstChild!.firstChild!.childCount).toBe(2);
    expect(orderedReparsed.firstChild!.firstChild!.child(1).type.name).toBe("ordered_list");
    expect(orderedReparsed.firstChild!.firstChild!.child(1).attrs.order).toBe(2);
    expect(h.serialize(orderedReparsed)).toBe(orderedOut);
  });

  it("普通正文中的方括号转义规则不被 raw 通道破坏", () => {
    const doc = h.parse("正文里出现 [不是目录] 也需要正常转义。\n");
    const out = h.serialize(doc);
    expect(out).toBe("正文里出现 \\[不是目录] 也需要正常转义。\n");
  });
});
