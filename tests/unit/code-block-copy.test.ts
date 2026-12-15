// #473 代码块一键复制：源必须是 ProseMirror 节点、懒挂载占位 / 只读 / 分屏都可用、
// 成功 / 失败状态机、空块 aria-disabled、导出快照无按钮残留。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Schema } from "@milkdown/kit/prose/model";
import { EditorState, TextSelection } from "@milkdown/kit/prose/state";
import { EditorView } from "@milkdown/kit/prose/view";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";

vi.mock("../../src/store/settings", () => ({
  useSettings: {
    getState: () => ({ codeBlockTheme: "oneDark" }),
    subscribe: () => () => {},
  },
}));

import {
  CODE_BLOCK_COPY_TIMINGS,
  CodeBlockNodeView,
} from "../../src/components/Editor/code-block-view";
import { ICON_GLYPHS } from "../../src/components/icon-data";
import { IconCheck, IconCopy, IconReset } from "../../src/components/icons";
import { createSvgIcon } from "../../src/components/icon-dom";
import { copyPlainText } from "../../src/lib/clipboard";
import { buildExportSnapshot } from "../../src/lib/exportSnapshot";
import { useUI } from "../../src/store/ui";

function makeSchema() {
  return new Schema({
    nodes: {
      doc: { content: "block+" },
      paragraph: {
        group: "block",
        content: "text*",
        toDOM: () => ["p", 0],
        parseDOM: [{ tag: "p" }],
      },
      code_block: {
        group: "block",
        content: "text*",
        code: true,
        attrs: { language: { default: "text" } },
        toDOM: () => ["pre", ["code", 0]],
        parseDOM: [{ tag: "pre" }],
      },
      text: { group: "inline" },
    },
  });
}

let ioCallbacks: ((entries: unknown[]) => void)[] = [];
let ioMode: "manual" | "immediate" = "manual";

function installIntersectionObserver() {
  ioCallbacks = [];
  (globalThis as unknown as { IntersectionObserver: unknown }).IntersectionObserver = function (
    cb: (entries: unknown[]) => void,
  ) {
    return {
      observe: (target: Element) => {
        ioCallbacks.push(cb);
        if (ioMode === "immediate") {
          cb([{ isIntersecting: true, target }]);
        }
      },
      disconnect: vi.fn(),
      unobserve: vi.fn(),
    };
  };
}

function makeNode(text: string, language = "javascript") {
  const schema = makeSchema();
  const node = schema.nodes.code_block.create(
    { language },
    text ? schema.text(text) : undefined,
  );
  return { schema, node };
}

function mountNodeView(opts: { text: string; editable?: boolean; language?: string } = { text: "" }) {
  const { schema, node } = makeNode(opts.text, opts.language);
  const doc = schema.nodes.doc.create(null, [node]);
  const state = EditorState.create({
    doc,
    selection: TextSelection.create(doc, 1),
  });
  const root = document.createElement("div");
  document.body.appendChild(root);
  const view = new EditorView(root, {
    state,
    editable: opts.editable === undefined ? undefined : () => opts.editable!,
  });
  const nv = new CodeBlockNodeView(node, view, () => 0);
  return { nv, view, root, schema, node };
}

const flushMicrotasks = async () => {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
};

let writeText: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.useFakeTimers();
  ioMode = "manual";
  installIntersectionObserver();
  CodeBlockNodeView.resetMountQueueForTests();
  writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });
  localStorage.clear();
  useUI.getState().dismissNotice();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

describe("#473 代码块复制：内容源与懒挂载边界", () => {
  it("CM 未挂载（占位阶段）也能复制，且复制内容严格是 ProseMirror 节点原文", async () => {
    const text = "  const a = 1;\n\treturn `x`;\n// 中文注释  <tag> & \"引号\"";
    const { nv, view } = mountNodeView({ text });
    expect((nv as unknown as { cm: unknown }).cm).toBeNull();
    expect(nv.dom.querySelector(".code-block-placeholder")).not.toBeNull();

    const btn = nv.dom.querySelector<HTMLButtonElement>(".code-block-copy")!;
    expect(btn.title).toBe("复制代码");
    expect(btn.getAttribute("aria-disabled")).toBeNull();
    expect(nv.dom.querySelector(".code-block-copy-live")!.getAttribute("aria-live")).toBe("polite");

    btn.click();
    await flushMicrotasks();

    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText).toHaveBeenCalledWith(text);
    expect(btn.dataset.copyState).toBe("copied");
    expect(btn.title).toBe("已复制");
    expect(nv.dom.querySelector(".code-block-copy-live")!.textContent).toBe("已复制");

    // copied 状态 1.2s 后回 idle
    vi.advanceTimersByTime(CODE_BLOCK_COPY_TIMINGS.copiedMs - 1);
    expect(btn.dataset.copyState).toBe("copied");
    vi.advanceTimersByTime(1);
    expect(btn.dataset.copyState).toBe("idle");
    expect(btn.title).toBe("复制代码");
    expect(nv.dom.querySelector(".code-block-copy-live")!.textContent).toBe("");

    nv.destroy();
    view.destroy();
  });

  it("CM 已挂载：内容仍以 ProseMirror 节点为准（含节点更新后的最新文本）", async () => {
    ioMode = "immediate";
    installIntersectionObserver();
    const { nv, view, schema } = mountNodeView({ text: "const v = 1;" });
    CodeBlockNodeView.flushMountQueueForTests();
    expect((nv as unknown as { cm: unknown }).cm).not.toBeNull();
    // 行号栏是 gutter DOM，不应混入复制内容；CM 内容与节点一致
    expect(nv.dom.querySelector(".cm-gutters")).not.toBeNull();

    const btn = nv.dom.querySelector<HTMLButtonElement>(".code-block-copy")!;
    btn.click();
    await flushMicrotasks();
    expect(writeText).toHaveBeenLastCalledWith("const v = 1;");

    // 节点内容更新后再复制：必须拿到最新节点文本
    const updated = schema.nodes.code_block.create(
      { language: "javascript" },
      schema.text("const v = 2;\nconsole.log(v);"),
    );
    nv.update(updated);
    vi.advanceTimersByTime(CODE_BLOCK_COPY_TIMINGS.copiedMs);
    btn.click();
    await flushMicrotasks();
    expect(writeText).toHaveBeenLastCalledWith("const v = 2;\nconsole.log(v);");
    expect(writeText).toHaveBeenCalledTimes(2);

    nv.destroy();
    view.destroy();
  });

  it("只读模式与第二个编辑器实例（分屏）同样可用", async () => {
    const main = mountNodeView({ text: "main text", editable: true });
    const split = mountNodeView({ text: "split text", editable: false });
    expect(split.view.editable).toBe(false);

    main.nv.dom.querySelector<HTMLButtonElement>(".code-block-copy")!.click();
    await flushMicrotasks();
    expect(writeText).toHaveBeenNthCalledWith(1, "main text");
    expect(main.nv.dom.querySelector<HTMLButtonElement>(".code-block-copy")!.dataset.copyState).toBe(
      "copied",
    );

    split.nv.dom.querySelector<HTMLButtonElement>(".code-block-copy")!.click();
    await flushMicrotasks();
    expect(writeText).toHaveBeenNthCalledWith(2, "split text");
    expect(split.nv.dom.querySelector<HTMLButtonElement>(".code-block-copy")!.dataset.copyState).toBe(
      "copied",
    );

    main.nv.destroy();
    main.view.destroy();
    split.nv.destroy();
    split.view.destroy();
  });

  it("空代码块：aria-disabled=true，不写空串、不出现已复制；更新为非空后恢复可用", async () => {
    const { nv, view, schema } = mountNodeView({ text: "" });
    const btn = nv.dom.querySelector<HTMLButtonElement>(".code-block-copy")!;
    expect(btn.getAttribute("aria-disabled")).toBe("true");
    btn.click();
    await flushMicrotasks();
    expect(writeText).not.toHaveBeenCalled();
    expect(btn.dataset.copyState).toBe("idle");
    expect(nv.dom.querySelector(".code-block-copy-live")!.textContent).toBe("");

    const withText = schema.nodes.code_block.create(
      { language: "text" },
      schema.text("now has code"),
    );
    nv.update(withText);
    expect(btn.getAttribute("aria-disabled")).toBeNull();
    btn.click();
    await flushMicrotasks();
    expect(writeText).toHaveBeenCalledWith("now has code");
    expect(btn.dataset.copyState).toBe("copied");

    // 再清空：回到 idle 且 aria-disabled 恢复
    const emptied = schema.nodes.code_block.create({ language: "text" });
    nv.update(emptied);
    expect(btn.getAttribute("aria-disabled")).toBe("true");
    expect(btn.dataset.copyState).toBe("idle");

    nv.destroy();
    view.destroy();
  });
});

describe("#473 代码块复制：成功 / 失败状态机", () => {
  it("剪贴板失败：idle → failed（2s）→ idle，显示可见反馈与提示，不出现「已复制」", async () => {
    writeText.mockRejectedValueOnce(new Error("clipboard denied"));
    const { nv, view } = mountNodeView({ text: "secret" });
    const btn = nv.dom.querySelector<HTMLButtonElement>(".code-block-copy")!;
    btn.click();
    await flushMicrotasks();

    expect(writeText).toHaveBeenCalledWith("secret");
    expect(btn.dataset.copyState).toBe("failed");
    expect(btn.title).toBe("复制失败");
    // 失败只由 notice（role=status）播报一次，按钮内 live 区留空避免读屏重复播报
    expect(nv.dom.querySelector(".code-block-copy-live")!.textContent).toBe("");
    expect(useUI.getState().notice?.text).toBe("复制失败，请手动选择代码复制");

    vi.advanceTimersByTime(CODE_BLOCK_COPY_TIMINGS.failedMs - 1);
    expect(btn.dataset.copyState).toBe("failed");
    vi.advanceTimersByTime(1);
    expect(btn.dataset.copyState).toBe("idle");
    expect(btn.title).toBe("复制代码");

    nv.destroy();
    view.destroy();
  });

  it("剪贴板 API 不可用：走同一失败路径（不静默吞掉）", async () => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
    const { nv, view } = mountNodeView({ text: "abc" });
    const btn = nv.dom.querySelector<HTMLButtonElement>(".code-block-copy")!;
    btn.click();
    await flushMicrotasks();
    expect(btn.dataset.copyState).toBe("failed");
    expect(useUI.getState().notice?.text).toBe("复制失败，请手动选择代码复制");
    nv.destroy();
    view.destroy();
  });

  it("copyPlainText（复制为 Markdown 与代码块复制共用的唯一写入实现）：成功 true / 失败 false", async () => {
    expect(await copyPlainText("hello")).toBe(true);
    expect(writeText).toHaveBeenCalledWith("hello");
    writeText.mockRejectedValueOnce(new Error("nope"));
    expect(await copyPlainText("hello")).toBe(false);
  });

  it("卸载后忽略在途剪贴板结果（不更新已销毁 DOM、不弹提示）", async () => {
    let resolveWrite!: () => void;
    writeText.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveWrite = resolve;
        }),
    );
    const { nv, view } = mountNodeView({ text: "pending" });
    const btn = nv.dom.querySelector<HTMLButtonElement>(".code-block-copy")!;
    btn.click();
    nv.destroy();
    view.destroy();
    resolveWrite();
    await flushMicrotasks();
    expect(btn.dataset.copyState).toBe("idle");
    expect(useUI.getState().notice).toBeNull();
  });
});

describe("#473 图标与导出快照", () => {
  it("icon-data 提供 copy / check / reset，React 与命令式 DOM 入口共用同一几何", () => {
    for (const name of ["copy", "check", "reset"] as const) {
      expect(ICON_GLYPHS[name].length).toBeGreaterThan(0);
      const svg = createSvgIcon(name, 14);
      expect(svg.getAttribute("viewBox")).toBe("0 0 24 24");
      expect(svg.getAttribute("width")).toBe("14");
      expect(svg.children.length).toBe(ICON_GLYPHS[name].length);
    }
    const copyHtml = renderToStaticMarkup(createElement(IconCopy, { size: 14 }));
    expect(copyHtml).toContain('viewBox="0 0 24 24"');
    expect(copyHtml).toContain('width="14"');
    expect(renderToStaticMarkup(createElement(IconCheck, { size: 12 }))).toContain('width="12"');
    expect(renderToStaticMarkup(createElement(IconReset, { size: 12 }))).toContain('width="12"');
  });

  it("导出快照剥离整个工具栏：产物中无复制按钮残留，代码内容完整", async () => {
    const text = "line1\nline2\nline3";
    const schema = makeSchema();
    const codeNode = schema.nodes.code_block.create({ language: "js" }, schema.text(text));
    const doc = schema.nodes.doc.create(null, [codeNode]);

    const liveRoot = document.createElement("div");
    const block = document.createElement("div");
    block.className = "code-block";
    const toolbar = document.createElement("div");
    toolbar.className = "code-block-toolbar";
    const select = document.createElement("select");
    select.className = "code-block-lang";
    const copyBtn = document.createElement("button");
    copyBtn.className = "code-block-copy";
    copyBtn.dataset.copyState = "copied";
    const live = document.createElement("span");
    live.className = "code-block-copy-live";
    live.textContent = "已复制";
    toolbar.append(select, copyBtn, live);
    const cmHost = document.createElement("div");
    cmHost.className = "code-block-cm";
    cmHost.textContent = "line1"; // 模拟 CM 虚拟化只渲染首行
    block.append(toolbar, cmHost);
    liveRoot.appendChild(block);

    const snap = await buildExportSnapshot(
      { liveRoot, doc, nodeDOM: () => block },
      { mathWaitMs: 0 },
    );
    expect(snap.root.querySelector(".code-block-toolbar")).toBeNull();
    expect(snap.root.querySelector(".code-block-copy")).toBeNull();
    expect(snap.root.querySelector(".code-block-copy-live")).toBeNull();
    expect(snap.root.querySelector(".code-block-export code")!.textContent).toBe(text);
  });
});
