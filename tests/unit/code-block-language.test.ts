// #502 代码块语言选择器：
// - 围栏别名（js/ts/py/rs/yml/md/sh/bash/c++/txt）显示规范语言名，绝不再回退成 text；
// - 未改语言时不 dispatch 文档变更，节点 language 保留原始别名；
// - 切换语言时写回规范名，显示 / 高亮 / 节点属性一致；
// - 自定义 listbox：分组置顶、ARIA 契约、键盘导航、点外关闭、单例与销毁清理；
// - 样式契约：面板走「墨纸 · 青瓷」--bg-subtle / --border / --ring token。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Schema } from "@milkdown/kit/prose/model";
import { EditorState, TextSelection } from "@milkdown/kit/prose/state";
import { EditorView } from "@milkdown/kit/prose/view";

vi.mock("../../src/store/settings", () => ({
  useSettings: {
    getState: () => ({ codeBlockTheme: "light" }),
    subscribe: () => () => {},
  },
}));

import {
  CodeBlockNodeView,
  codeLanguageLoader,
  resolveCodeBlockLanguage,
} from "../../src/components/Editor/code-block-view";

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

let ioCallbacks: Array<(entries: { isIntersecting: boolean; target: Element }[]) => void> = [];
let cleanups: Array<() => void> = [];

function installManualIO() {
  ioCallbacks = [];
  (globalThis as unknown as { IntersectionObserver: unknown }).IntersectionObserver = function (
    cb: (entries: unknown[]) => void,
  ) {
    return {
      observe: () => {
        ioCallbacks.push(cb as never);
      },
      disconnect: vi.fn(),
      unobserve: vi.fn(),
    };
  };
}

function mount(language: string, opts: { withCm?: boolean; text?: string } = {}) {
  const schema = makeSchema();
  const node = schema.nodes.code_block.create(
    { language },
    schema.text(opts.text ?? "const a = 1;"),
  );
  const doc = schema.nodes.doc.create(null, [node]);
  const state = EditorState.create({ doc, selection: TextSelection.create(doc, 1) });
  const root = document.createElement("div");
  document.body.appendChild(root);
  const holder: { nv: CodeBlockNodeView | null } = { nv: null };
  const view = new EditorView(root, {
    state,
    nodeViews: {
      code_block: (n, v, getPos) => {
        const nv = new CodeBlockNodeView(n, v, getPos);
        holder.nv = nv;
        return nv;
      },
    },
  });
  const nv = holder.nv!;
  if (opts.withCm) {
    ioCallbacks[ioCallbacks.length - 1]?.([{ isIntersecting: true, target: nv.dom }]);
    CodeBlockNodeView.flushMountQueueForTests();
  }
  cleanups.push(() => {
    nv.destroy();
    view.destroy();
    root.remove();
  });
  const trigger = nv.dom.querySelector<HTMLButtonElement>(".code-block-lang")!;
  return { nv, view, root, schema, trigger, initialDoc: doc };
}

function openMenu(trigger: HTMLButtonElement): HTMLDivElement {
  trigger.click();
  const menu = document.querySelector<HTMLDivElement>(".code-block-lang-menu");
  expect(menu).not.toBeNull();
  return menu!;
}

function allOptions(menu: ParentNode = document): HTMLButtonElement[] {
  return [...menu.querySelectorAll<HTMLButtonElement>(".code-block-lang-option")];
}

function keydown(target: EventTarget, key: string) {
  target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
}

beforeEach(() => {
  installManualIO();
  CodeBlockNodeView.resetMountQueueForTests();
  vi.spyOn(codeLanguageLoader, "load").mockResolvedValue(undefined);
});

afterEach(() => {
  for (const fn of cleanups.reverse()) fn();
  cleanups = [];
  document.querySelectorAll(".code-block-lang-menu").forEach((el) => el.remove());
  document.body.innerHTML = "";
  CodeBlockNodeView.resetMountQueueForTests();
  vi.restoreAllMocks();
});

describe("#502 resolveCodeBlockLanguage 别名解析", () => {
  it.each([
    ["", "text"],
    ["   ", "text"],
    ["text", "text"],
    ["TEXT", "text"],
    ["txt", "text"],
    ["plaintext", "text"],
    ["plain", "text"],
    ["js", "javascript"],
    ["JS", "javascript"],
    ["jsx", "javascript"],
    ["mjs", "javascript"],
    ["ts", "typescript"],
    ["tsx", "typescript"],
    ["py", "python"],
    ["python3", "python"],
    ["rs", "rust"],
    ["yml", "yaml"],
    ["md", "markdown"],
    ["sh", "shell"],
    ["bash", "shell"],
    ["zsh", "shell"],
    ["c", "cpp"],
    ["c++", "cpp"],
    ["hpp", "cpp"],
    ["golang", "go"],
    ["rb", "ruby"],
    ["scss", "css"],
    ["  JS  ", "javascript"],
    ["zig", "zig"],
    ["Zig", "Zig"],
    ["mermaid", "mermaid"],
  ])("%s → %s", (raw, expected) => {
    expect(resolveCodeBlockLanguage(raw)).toBe(expected);
  });
});

describe("#502 语言触发器：别名显示规范名且不改写节点", () => {
  it.each([
    ["js", "javascript", "js"],
    ["ts", "typescript", "ts"],
    ["py", "python", "py"],
    ["rs", "rust", "rs"],
    ["yml", "yaml", "yml"],
    ["md", "markdown", "md"],
    ["sh", "shell", "sh"],
    ["bash", "shell", "bash"],
    ["c++", "cpp", "c++"],
    ["txt", "text", "txt"],
  ])("围栏 %s 显示 %s（别名小标 %s），打开/复选不产生文档变更", (raw, canonical, alias) => {
    const { view, trigger, initialDoc } = mount(raw);
    expect(trigger.querySelector(".code-block-lang-label")!.textContent).toBe(canonical);
    expect(trigger.querySelector(".code-block-lang-alias")!.textContent).toBe(alias);
    expect(trigger.title).toContain(canonical);
    expect(trigger.title).toContain(alias);
    expect(trigger.getAttribute("aria-label")).toContain(canonical);
    expect(view.state.doc.firstChild!.attrs.language).toBe(raw);

    const dispatchSpy = vi.spyOn(view, "dispatch");
    const menu = openMenu(trigger);
    const selected = menu.querySelector<HTMLButtonElement>(
      '.code-block-lang-option[aria-selected="true"]',
    )!;
    expect(selected.dataset.langOption).toBe(canonical);
    const hint = selected.querySelector(".code-block-lang-option-hint")!.textContent;
    if (canonical === "text") expect(hint).toBe("纯文本");
    else expect(hint).toContain(alias);

    // 点击当前选中项：等价语言，不 dispatch，保留原始别名
    selected.click();
    expect(dispatchSpy).not.toHaveBeenCalled();
    expect(view.state.doc.eq(initialDoc)).toBe(true);
    expect(view.state.doc.firstChild!.attrs.language).toBe(raw);
    expect(document.querySelector(".code-block-lang-menu")).toBeNull();
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
  });

  it("空围栏与 text 围栏显示 text（纯文本），不显示别名小标", () => {
    for (const raw of ["", "text"]) {
      const { view, trigger } = mount(raw);
      expect(trigger.querySelector(".code-block-lang-label")!.textContent).toBe("text");
      expect(trigger.querySelector(".code-block-lang-alias")!.textContent).toBe("");
      expect(trigger.title).toContain("纯文本");
      const menu = openMenu(trigger);
      const selected = menu.querySelector<HTMLButtonElement>(
        '.code-block-lang-option[aria-selected="true"]',
      )!;
      expect(selected.dataset.langOption).toBe("text");
      trigger.click();
      expect(document.querySelector(".code-block-lang-menu")).toBeNull();
      expect(view.state.doc.firstChild!.attrs.language).toBe(raw);
    }
  });

  it("未登记语言（zig）保留原名显示，不回退成 text；可从面板切到内置语言", () => {
    const { view, trigger } = mount("zig");
    expect(trigger.querySelector(".code-block-lang-label")!.textContent).toBe("zig");
    expect(trigger.querySelector(".code-block-lang-alias")!.textContent).toBe("");
    expect(trigger.title).toContain("未内置高亮");

    const dispatchSpy = vi.spyOn(view, "dispatch");
    const menu = openMenu(trigger);
    const groupLabels = [...menu.querySelectorAll(".code-block-lang-group-label")].map(
      (g) => g.textContent,
    );
    expect(groupLabels).toEqual(["当前语言", "常用语言", "其他语言"]);
    const selected = menu.querySelector<HTMLButtonElement>(
      '.code-block-lang-option[aria-selected="true"]',
    )!;
    expect(selected.dataset.langOption).toBe("zig");
    expect(selected.querySelector(".code-block-lang-option-hint")!.textContent).toBe("未内置高亮");
    expect(dispatchSpy).not.toHaveBeenCalled();

    menu.querySelector<HTMLButtonElement>('[data-lang-option="python"]')!.click();
    expect(dispatchSpy).toHaveBeenCalledTimes(1);
    expect(view.state.doc.firstChild!.attrs.language).toBe("python");
    expect(trigger.querySelector(".code-block-lang-label")!.textContent).toBe("python");
    expect(trigger.querySelector(".code-block-lang-alias")!.textContent).toBe("");
    expect(document.querySelector(".code-block-lang-menu")).toBeNull();
  });
});

describe("#502 语言切换：节点属性 / 显示 / 高亮一致", () => {
  it("从 js 别名切到 python：写回规范名并加载新语言高亮", () => {
    const { view, trigger } = mount("js", { withCm: true });
    const loader = vi.mocked(codeLanguageLoader.load);
    expect(loader).toHaveBeenCalledWith("js");

    const dispatchSpy = vi.spyOn(view, "dispatch");
    const menu = openMenu(trigger);
    menu.querySelector<HTMLButtonElement>('[data-lang-option="python"]')!.click();

    expect(dispatchSpy).toHaveBeenCalledTimes(1);
    expect(view.state.doc.firstChild!.attrs.language).toBe("python");
    expect(trigger.querySelector(".code-block-lang-label")!.textContent).toBe("python");
    expect(trigger.querySelector(".code-block-lang-alias")!.textContent).toBe("");
    expect(loader).toHaveBeenLastCalledWith("python");
  });

  it("外部更新节点 language（如撤销/源码同步）：显示同步为规范名，不产生额外 dispatch", () => {
    const { view, trigger } = mount("js", { withCm: true });
    const loader = vi.mocked(codeLanguageLoader.load);
    const callsBefore = loader.mock.calls.length;
    const dispatchSpy = vi.spyOn(view, "dispatch");

    view.dispatch(view.state.tr.setNodeAttribute(0, "language", "ts"));

    expect(dispatchSpy).toHaveBeenCalledTimes(1);
    expect(view.state.doc.firstChild!.attrs.language).toBe("ts");
    expect(trigger.querySelector(".code-block-lang-label")!.textContent).toBe("typescript");
    expect(trigger.querySelector(".code-block-lang-alias")!.textContent).toBe("ts");
    expect(loader).toHaveBeenLastCalledWith("ts");
    expect(loader.mock.calls.length).toBeGreaterThan(callsBefore);
  });
});

describe("#502 自定义语言面板：分组、ARIA 与键盘交互", () => {
  it("常用语言置顶（text 首位），其他语言字母序；ARIA 契约完整", () => {
    const { trigger } = mount("js");
    expect(trigger.getAttribute("aria-haspopup")).toBe("listbox");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");

    const menu = openMenu(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(trigger.getAttribute("aria-controls")).toBe(menu.id);
    expect(menu.getAttribute("role")).toBe("listbox");
    expect(menu.getAttribute("aria-label")).toBe("选择代码语言");

    const groups = [...menu.querySelectorAll<HTMLElement>(".code-block-lang-group")];
    expect(groups.map((g) => g.getAttribute("aria-label"))).toEqual(["常用语言", "其他语言"]);
    expect(allOptions(menu).map((o) => o.dataset.langOption)).toEqual([
      "text",
      "javascript",
      "typescript",
      "python",
      "json",
      "html",
      "css",
      "shell",
      "sql",
      "yaml",
      "markdown",
      "go",
      "rust",
      "java",
      "cpp",
      "diff",
      "dockerfile",
      "ruby",
      "toml",
      "xml",
    ]);

    const jsOpt = menu.querySelector<HTMLButtonElement>('[data-lang-option="javascript"]')!;
    expect(jsOpt.getAttribute("aria-selected")).toBe("true");
    expect(jsOpt.querySelector(".code-block-lang-option-hint")!.textContent).toBe(
      "js · jsx · mjs · cjs",
    );
    expect(jsOpt.querySelector(".code-block-lang-option-check svg")).not.toBeNull();
    const pyOpt = menu.querySelector<HTMLButtonElement>('[data-lang-option="python"]')!;
    expect(pyOpt.getAttribute("aria-selected")).toBe("false");
    expect(pyOpt.querySelector(".code-block-lang-option-check svg")).toBeNull();
    expect(
      menu.querySelector('[data-lang-option="text"] .code-block-lang-option-hint')!.textContent,
    ).toBe("纯文本");
  });

  it("键盘：ArrowDown 打开并聚焦选中项，方向键/Home/End 移动，Enter 选中，Esc/Tab 关闭并归还焦点", () => {
    const { view, trigger } = mount("js");
    trigger.focus();
    keydown(trigger, "ArrowDown");
    expect(document.querySelector(".code-block-lang-menu")).not.toBeNull();
    expect((document.activeElement as HTMLElement).dataset.langOption).toBe("javascript");

    keydown(document.activeElement!, "ArrowDown");
    expect((document.activeElement as HTMLElement).dataset.langOption).toBe("typescript");
    keydown(document.activeElement!, "End");
    expect((document.activeElement as HTMLElement).dataset.langOption).toBe("xml");
    keydown(document.activeElement!, "Home");
    expect((document.activeElement as HTMLElement).dataset.langOption).toBe("text");
    keydown(document.activeElement!, "ArrowDown");
    expect((document.activeElement as HTMLElement).dataset.langOption).toBe("javascript");
    keydown(document.activeElement!, "ArrowDown");
    expect((document.activeElement as HTMLElement).dataset.langOption).toBe("typescript");

    const dispatchSpy = vi.spyOn(view, "dispatch");
    keydown(document.activeElement!, "Enter");
    expect(dispatchSpy).toHaveBeenCalledTimes(1);
    expect(view.state.doc.firstChild!.attrs.language).toBe("typescript");
    expect(document.querySelector(".code-block-lang-menu")).toBeNull();
    expect(document.activeElement).toBe(trigger);

    openMenu(trigger);
    keydown(document.activeElement!, "Escape");
    expect(document.querySelector(".code-block-lang-menu")).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(dispatchSpy).toHaveBeenCalledTimes(1);

    openMenu(trigger);
    const tabEvent = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
    document.activeElement!.dispatchEvent(tabEvent);
    expect(tabEvent.defaultPrevented).toBe(false);
    expect(document.querySelector(".code-block-lang-menu")).toBeNull();
    expect(document.activeElement).toBe(trigger);

    openMenu(trigger);
    const shiftTabEvent = new KeyboardEvent("keydown", {
      key: "Tab",
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    document.activeElement!.dispatchEvent(shiftTabEvent);
    expect(shiftTabEvent.defaultPrevented).toBe(false);
    expect(document.querySelector(".code-block-lang-menu")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("点击外部关闭；多实例只保留一个面板；destroy 清理面板与监听", () => {
    const a = mount("js");
    const b = mount("python");
    const menuA = openMenu(a.trigger);
    expect(menuA.isConnected).toBe(true);

    const menuB = openMenu(b.trigger);
    expect(document.querySelectorAll(".code-block-lang-menu")).toHaveLength(1);
    expect(menuA.isConnected).toBe(false);
    expect(a.trigger.getAttribute("aria-expanded")).toBe("false");
    expect(b.trigger.getAttribute("aria-expanded")).toBe("true");
    expect(menuB.isConnected).toBe(true);

    document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    expect(document.querySelector(".code-block-lang-menu")).toBeNull();
    expect(b.trigger.getAttribute("aria-expanded")).toBe("false");

    openMenu(b.trigger);
    expect(document.querySelector(".code-block-lang-menu")).not.toBeNull();
    b.nv.destroy();
    expect(document.querySelector(".code-block-lang-menu")).toBeNull();
    expect(b.trigger.getAttribute("aria-expanded")).toBe("false");
  });

  it("焦点意外落到 body（如点击面板空白/分组标题）后，方向键与 Esc 仍可操作面板", () => {
    const { trigger } = mount("js");
    openMenu(trigger);
    (document.activeElement as HTMLElement).blur();
    expect(document.activeElement).toBe(document.body);

    keydown(document.body, "ArrowDown");
    expect((document.activeElement as HTMLElement).dataset.langOption).toBe("text");
    keydown(document.activeElement!, "ArrowDown");
    expect((document.activeElement as HTMLElement).dataset.langOption).toBe("javascript");

    (document.activeElement as HTMLElement).blur();
    keydown(document.body, "Escape");
    expect(document.querySelector(".code-block-lang-menu")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("编辑区滚动或窗口尺寸变化时关闭面板（面板自身滚动不关闭）", () => {
    const { trigger } = mount("js");
    openMenu(trigger);
    const menu = document.querySelector<HTMLDivElement>(".code-block-lang-menu")!;
    menu.dispatchEvent(new Event("scroll"));
    expect(document.querySelector(".code-block-lang-menu")).not.toBeNull();

    document.dispatchEvent(new Event("scroll"));
    expect(document.querySelector(".code-block-lang-menu")).toBeNull();

    openMenu(trigger);
    window.dispatchEvent(new Event("resize"));
    expect(document.querySelector(".code-block-lang-menu")).toBeNull();
  });
});

describe("#502 语言面板样式契约（墨纸 · 青瓷 token）", () => {
  const css = readFileSync(resolve(process.cwd(), "src/App.css"), "utf8");

  it("面板背景/边框/焦点环走 --bg-subtle / --border / --ring，触发器保留 --radius-sm", () => {
    expect(css).toMatch(
      /\.code-block-lang-menu\s*\{[\s\S]*?background:\s*var\(--bg-subtle\)/,
    );
    expect(css).toMatch(
      /\.code-block-lang-menu\s*\{[\s\S]*?border:\s*1px solid var\(--border\)/,
    );
    expect(css).toMatch(
      /\.code-block-lang-option:focus-visible\s*\{[\s\S]*?box-shadow:\s*var\(--ring\)/,
    );
    expect(css).toMatch(
      /\.editor-scroll \.milkdown \.code-block-lang\s*\{[\s\S]*?border-radius:\s*var\(--radius-sm\)/,
    );
  });
});
