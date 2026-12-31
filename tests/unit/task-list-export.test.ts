// 任务列表导出 / 富文本复制静态化单测（issue #496 评审 2 静态化 + Codex P2 可访问性 + 评审 5 剪贴板扁平化）
//
// 导出快照（HTML/PDF/PNG/富文本复制四路共用）不得残留编辑态控件：
// 任务项的复选框是 button[role=checkbox] + tabindex/title/aria-label，产物里必须
// 静态化为纯展示结构（span + 内联 SVG，currentColor 自洽）——已勾选项有勾、未勾选项
// 没有勾（无应用 CSS 的富文本消费端也成立）；有序序号在无应用 CSS 时由 ol/li 的 UA 标记
// 呈现，带应用 CSS 时含任务项的有序列表隐藏 UA marker、由 li::before 取 data-label 并配合
// data-ordinal-digits 决定列宽绘制，快照克隆保留这些属性；
// 剪贴板（copyRichText）无应用 CSS：写出前经 flattenTaskItemsForClipboard 展开任务项
// 块级包装并把首段 <p> 展开为行内内容，静态复选框与正文首行同行；无序任务项内联
// list-style-type: none 抑制 UA 圆点（有序任务项保留序号，普通列表项不动；HTML/PDF/PNG 仍保留包装）；
// 产物 DOM 里不出现任何可聚焦/可点击的控件语义；
// 同时勾选态必须对辅助技术可读（role="img" + aria-label「已完成/未完成」，非交互、不可聚焦），
// 不能靠 aria-hidden 把唯一的完成态视觉线索藏掉。

import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { Editor, defaultValueCtx, editorViewCtx, prosePluginsCtx, rootCtx } from "@milkdown/kit/core";
import { commonmark } from "@milkdown/kit/preset/commonmark";
import { gfm } from "@milkdown/kit/preset/gfm";
import type { EditorView } from "@milkdown/kit/prose/view";
import { buildExportSnapshot } from "../../src/lib/exportSnapshot";
import {
  taskListItemKeymapPlugin,
  taskListItemView,
} from "../../src/components/Editor/task-list-item-view";

const { showMessageMock } = vi.hoisted(() => ({ showMessageMock: vi.fn() }));
vi.mock("../../src/lib/dialogs", () => ({ showMessage: showMessageMock }));
vi.mock("../../src/components/Editor/markdown-publisher", () => ({
  flushAllMarkdownPublishers: vi.fn(),
  flushMarkdownPublishersForPath: vi.fn(),
}));

import { copyRichText } from "../../src/lib/exporter";
import { useWorkspace } from "../../src/store/workspace";

/** 混合夹具：嵌套任务（已勾选父 + 未勾选子）+ 有序任务（未勾选 / 已勾选） */
const MIXED_TASKS = [
  "- [x] 父任务已勾选",
  "  - [ ] 子任务未勾选",
  "",
  "1. [ ] 有序任务一",
  "2. [x] 有序任务二",
  "",
].join("\n");

interface Harness {
  view: EditorView;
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
      // 与 Editor.tsx 同口径：有序任务列表的 data-ordinal-digits 档位由该插件写入
      ctx.update(prosePluginsCtx, (ps) => [...ps, taskListItemKeymapPlugin()]);
    })
    .use(commonmark)
    .use(gfm)
    .use(taskListItemView)
    .create();
  const view = editor.action((ctx) => ctx.get(editorViewCtx));
  const harness: Harness = {
    view,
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

async function snapshot(view: EditorView): Promise<HTMLElement> {
  const snap = await buildExportSnapshot({
    liveRoot: view.dom,
    doc: view.state.doc,
    nodeDOM: (pos) => view.nodeDOM(pos),
  });
  return snap.root;
}

/** 取任务项自己的静态复选框：导出快照在 .task-item-row 内；剪贴板扁平化后为 li 直接子级 */
function ownStaticMarker(li: Element): HTMLElement | null {
  const direct = Array.from(li.children).find((el) =>
    el.classList.contains("task-checkbox-static"),
  );
  if (direct) return direct as HTMLElement;
  const row = Array.from(li.children).find((el) => el.classList.contains("task-item-row"));
  if (!row) return null;
  return (
    (Array.from(row.children).find((el) =>
      el.classList.contains("task-checkbox-static"),
    ) as HTMLElement | undefined) ?? null
  );
}

describe("buildExportSnapshot：任务项静态化（#496 评审 2）", () => {
  it("产物不含任何编辑态控件语义：无 button / role=checkbox / tabindex / title / contenteditable；仅静态标记以 role=img + aria-label 暴露勾选态", async () => {
    const { view } = await createEditor(MIXED_TASKS);
    // 前置：编辑态 DOM 确实有 4 个可交互复选框（确保下面的断言不是空集恒真）
    expect(view.dom.querySelectorAll('button[role="checkbox"]').length).toBe(4);
    expect(view.dom.querySelectorAll("[tabindex]").length).toBe(4);

    const root = await snapshot(view);

    expect(root.querySelectorAll("button").length).toBe(0);
    expect(root.querySelector('[role="checkbox"]')).toBeNull();
    expect(root.querySelector("[tabindex]")).toBeNull();
    expect(root.querySelector("[title]")).toBeNull();
    expect(root.querySelector("[contenteditable]")).toBeNull();
    // 勾选态对辅助技术可见（Codex P2）：aria-label 只出现在静态标记上，role=img 非交互、不可聚焦
    const labeled = Array.from(root.querySelectorAll("[aria-label]"));
    expect(labeled).toHaveLength(4);
    for (const el of labeled) {
      expect(el.classList.contains("task-checkbox-static")).toBe(true);
      expect(el.getAttribute("role")).toBe("img");
      expect(el.hasAttribute("tabindex")).toBe(false);
      expect(el.tagName).toBe("SPAN");
    }
    // 只改克隆：用户正在编辑的 DOM 保持原样
    expect(view.dom.querySelectorAll('button[role="checkbox"]').length).toBe(4);
  });

  it("静态复选框按 checked 输出：已勾选才有 tick，未勾选只有空框（无 CSS 也不会显示勾）", async () => {
    const { view } = await createEditor(MIXED_TASKS);
    const root = await snapshot(view);

    const items = Array.from(root.querySelectorAll<HTMLElement>('li[data-item-type="task"]'));
    expect(items).toHaveLength(4);
    const states = items.map((li) => li.getAttribute("data-checked"));
    expect(states).toEqual(["true", "false", "false", "true"]);

    for (const li of items) {
      const marker = ownStaticMarker(li);
      expect(marker, "任务项应有静态复选框").not.toBeNull();
      expect(marker!.tagName).toBe("SPAN");
      // 可访问性（Codex P2）：读屏能区分完成/未完成，而不是 aria-hidden 把状态藏掉
      expect(marker!.getAttribute("aria-hidden")).toBeNull();
      expect(marker!.getAttribute("role")).toBe("img");
      expect(marker!.getAttribute("aria-label")).toBe(
        li.dataset.checked === "true" ? "已完成" : "未完成",
      );
      const svg = marker!.querySelector("svg");
      expect(svg, "静态复选框应为内联 SVG").not.toBeNull();
      expect(svg!.getAttribute("viewBox")).toBe("0 0 18 18");
      const outline = svg!.querySelector(".task-checkbox-outline");
      expect(outline).not.toBeNull();
      // 自带描边（currentColor）：无应用 CSS 时也能画出空框
      expect(outline!.getAttribute("stroke")).toBe("currentColor");
      expect(outline!.getAttribute("fill")).toBe("none");

      const tick = svg!.querySelector(".task-checkbox-tick");
      if (li.dataset.checked === "true") {
        expect(tick, "已勾选项必须有勾").not.toBeNull();
        expect(tick!.getAttribute("stroke")).toBe("currentColor");
        expect(tick!.getAttribute("fill")).toBe("none");
      } else {
        expect(tick, "未勾选项不得有勾图形").toBeNull();
      }
    }
  });

  it("有序/嵌套结构保留：ol、嵌套任务、data-* 字段都在，每个任务项恰好一个静态复选框", async () => {
    const { view } = await createEditor(MIXED_TASKS);
    const root = await snapshot(view);

    const ol = root.querySelector("ol");
    expect(ol).not.toBeNull();
    const ordered = Array.from(ol!.querySelectorAll<HTMLElement>('li[data-item-type="task"]'));
    expect(ordered).toHaveLength(2);
    expect(ordered.map((li) => li.getAttribute("data-label"))).toEqual(["1.", "2."]);
    expect(ordered.map((li) => li.getAttribute("data-list-type"))).toEqual(["ordered", "ordered"]);
    // 序号列宽档位随快照保留（CSS 依赖 ol[data-ordinal-digits] 选 --list-gutter）
    expect(ol!.getAttribute("data-ordinal-digits")).toBe("1");

    const nested = root.querySelector('li[data-item-type="task"] li[data-item-type="task"]');
    expect(nested, "嵌套任务结构应保留").not.toBeNull();
    expect(nested!.getAttribute("data-checked")).toBe("false");

    // 每个任务项各自 1 个静态复选框（不会把嵌套子项的算到父项上，也不残留空壳）
    const statics = Array.from(root.querySelectorAll(".task-checkbox-static"));
    expect(statics).toHaveLength(4);
    expect(root.querySelectorAll(".task-item-body").length).toBe(4);
    expect(root.querySelectorAll(".task-item-row").length).toBe(4);
  });
});

describe("copyRichText：任务列表富文本片段静态化与无 CSS 扁平化（#496 评审 2/5）", () => {
  const writeMock = vi.fn();
  const writeTextMock = vi.fn();

  beforeEach(() => {
    showMessageMock.mockReset();
    writeMock.mockReset();
    writeTextMock.mockReset();
    writeMock.mockResolvedValue(undefined);
    writeTextMock.mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { write: writeMock, writeText: writeTextMock },
      configurable: true,
      writable: true,
    });
    vi.stubGlobal(
      "ClipboardItem",
      class {
        constructor(public items: Record<string, Blob>) {}
      },
    );
    useWorkspace.setState({ currentContent: "正文", currentFile: "/notes/a.md" });
  });

  /** 伪 editor：只实现 exporter 用到的 editor.action(ctx => ctx.get(editorViewCtx)) */
  function editorOf(view: EditorView) {
    return {
      action: (fn: (ctx: { get: (key: unknown) => unknown }) => unknown) =>
        fn({
          get: (key) => {
            if (key === editorViewCtx) return view;
            throw new Error("unexpected ctx key");
          },
        }),
    } as never;
  }

  it("剪贴板 HTML 无 button / role=checkbox / tabindex / title / contenteditable；静态标记带 role=img + aria-label（已完成/未完成）且勾选状态正确", async () => {
    const { view } = await createEditor(MIXED_TASKS);

    await expect(copyRichText(() => editorOf(view))).resolves.toBe(true);
    expect(writeMock).toHaveBeenCalledTimes(1);
    expect(writeTextMock).not.toHaveBeenCalled();

    const clipboardItems = writeMock.mock.calls[0][0] as Array<{ items: Record<string, Blob> }>;
    const html = await clipboardItems[0].items["text/html"].text();

    expect(html).not.toContain("<button");
    expect(html).not.toContain('role="checkbox"');
    expect(html).not.toContain("tabindex");
    expect(html).not.toContain("title=");
    expect(html).not.toContain("contenteditable");
    expect(html).not.toContain("aria-hidden=\"true\"><svg"); // 静态标记不再整体 aria-hidden
    // 剪贴板无应用 CSS：任务项块级包装（row/body）已展开，首段 p 已展开为行内内容
    expect(html).not.toContain("task-item-row");
    expect(html).not.toContain("task-item-body");

    const doc = new DOMParser().parseFromString(html, "text/html");
    const items = Array.from(doc.querySelectorAll<HTMLElement>('li[data-item-type="task"]'));
    expect(items).toHaveLength(4);
    for (const li of items) {
      const checked = li.getAttribute("data-checked") === "true";
      const marker = ownStaticMarker(li);
      expect(marker, "富文本片段应带静态复选框").not.toBeNull();
      expect(marker!.parentElement, "静态复选框应为 li 直接子级").toBe(li);
      // 勾选态对辅助技术可读（role=img + aria-label），且不引入交互语义
      expect(marker!.getAttribute("role")).toBe("img");
      expect(marker!.getAttribute("aria-label")).toBe(checked ? "已完成" : "未完成");
      expect(!!li.querySelector(".task-checkbox-tick"), `${li.textContent} 勾选状态`).toBe(checked);
      // 首段紧跟静态复选框且为行内文本（无 <p> 包住首段 → 裸文档里复选框与正文同行）
      const inlineFirst = marker!.nextSibling;
      expect(inlineFirst?.nodeType, `${li.textContent} 首段应为行内节点`).toBe(Node.TEXT_NODE);
      expect((inlineFirst?.textContent ?? "").trim().length).toBeGreaterThan(0);
      expect(Array.from(li.children).some((el) => el.tagName === "P")).toBe(false);
    }
  });

  it("剪贴板扁平化保留多段/嵌套结构：首段与复选框行内相邻，后续段落与嵌套任务仍完整", async () => {
    const { view } = await createEditor(
      "- [x] 第一段\n\n  第二段\n\n  - [ ] 子任务\n",
    );
    await expect(copyRichText(() => editorOf(view))).resolves.toBe(true);
    const clipboardItems = writeMock.mock.calls[0][0] as Array<{ items: Record<string, Blob> }>;
    const html = await clipboardItems[0].items["text/html"].text();
    expect(html).not.toContain("task-item-row");
    expect(html).not.toContain("task-item-body");

    const doc = new DOMParser().parseFromString(html, "text/html");
    const outer = doc.querySelector<HTMLElement>('li[data-item-type="task"]');
    expect(outer).not.toBeNull();
    const marker = ownStaticMarker(outer!);
    expect(marker).not.toBeNull();
    expect(marker!.nextSibling?.nodeType).toBe(Node.TEXT_NODE);
    expect((marker!.nextSibling?.textContent ?? "").trim()).toBe("第一段");
    const paragraphs = Array.from(outer!.children).filter((el) => el.tagName === "P");
    expect(paragraphs.map((p) => p.textContent)).toEqual(["第二段"]);
    const nestedList = Array.from(outer!.children).find((el) => el.tagName === "UL");
    expect(nestedList, "嵌套列表应保留为 li 直接子级").toBeDefined();
    const nested = Array.from(nestedList!.children).find(
      (el) => el.tagName === "LI" && el.getAttribute("data-item-type") === "task",
    );
    expect(nested, "嵌套任务项应保留").toBeDefined();
    expect(ownStaticMarker(nested!)).not.toBeNull();
  });

  it("剪贴板无序任务项抑制 UA 圆点（内联 list-style-type: none）：有序任务项保留序号、普通列表项不动、导出快照不写入", async () => {
    const markdown = [
      "- 普通条目",
      "- [x] 无序已完成",
      "  - [ ] 嵌套未完成",
      "",
      "1. [x] 有序一",
      "2. [ ] 有序二",
      "",
    ].join("\n");
    const { view } = await createEditor(markdown);

    // buildExportSnapshot（HTML/PDF/PNG 路径）不写剪贴板专属内联样式
    const snapRoot = await snapshot(view);
    const snapTasks = Array.from(
      snapRoot.querySelectorAll<HTMLElement>('li[data-item-type="task"]'),
    );
    expect(snapTasks).toHaveLength(4);
    for (const li of snapTasks) {
      expect(li.style.listStyleType, "导出快照由应用 CSS 负责 marker，不写内联样式").toBe("");
    }

    await expect(copyRichText(() => editorOf(view))).resolves.toBe(true);
    const clipboardItems = writeMock.mock.calls[0][0] as Array<{ items: Record<string, Blob> }>;
    const html = await clipboardItems[0].items["text/html"].text();
    const doc = new DOMParser().parseFromString(html, "text/html");
    const taskLis = Array.from(doc.querySelectorAll<HTMLElement>('li[data-item-type="task"]'));
    expect(taskLis).toHaveLength(4);
    const byParent = taskLis.map((li) => {
      const marker = ownStaticMarker(li);
      const firstText = marker?.nextSibling?.textContent?.trim() ?? "";
      return {
        text: firstText,
        parent: li.parentElement?.tagName ?? "",
        listStyleType: li.style.listStyleType,
        hasStaticMarker: marker !== null,
      };
    });
    expect(byParent).toEqual([
      { text: "无序已完成", parent: "UL", listStyleType: "none", hasStaticMarker: true },
      { text: "嵌套未完成", parent: "UL", listStyleType: "none", hasStaticMarker: true },
      { text: "有序一", parent: "OL", listStyleType: "", hasStaticMarker: true },
      { text: "有序二", parent: "OL", listStyleType: "", hasStaticMarker: true },
    ]);
    // 普通无序列表项不是任务项，不抑制圆点
    const plainLi = Array.from(doc.querySelectorAll<HTMLElement>("li")).find(
      (li) => li.getAttribute("data-item-type") !== "task" && li.textContent?.includes("普通条目"),
    );
    expect(plainLi, "普通列表项应保留").toBeDefined();
    expect(plainLi!.style.listStyleType).toBe("");
    // 有序列表结构与序号仍存在（不破坏 ol / data-label）
    const ol = doc.querySelector("ol");
    expect(ol).not.toBeNull();
    expect(
      Array.from(ol!.querySelectorAll<HTMLElement>('li[data-item-type="task"]')).map((li) =>
        li.getAttribute("data-label"),
      ),
    ).toEqual(["1.", "2."]);
  });
});
