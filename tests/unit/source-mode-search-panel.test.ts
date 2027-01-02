// 源码模式查找/替换面板（issue #501）：
// 全中文文案与可访问名称、Ctrl+F/Ctrl+R 展开语义、匹配计数、正则非法 inline 提示、
// 按钮交互（展开/全选/替换/全部替换）、IME 组合态、提示清理与 Esc 关闭回焦编辑器。
// 全部使用真实 CM EditorView + 真实查找状态机 + 真实 DOM 事件。

import { describe, it, expect, afterEach, vi } from "vitest";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import {
  SearchQuery,
  getSearchQuery,
  openSearchPanel,
  searchPanelOpen,
  setSearchQuery,
} from "@codemirror/search";
import { createSourceModeExtensions } from "../../src/lib/codemirror-shared";
import {
  closeSourceModeSearch,
  isSourceModeSearchOpen,
  openSourceModeSearch,
} from "../../src/lib/source-mode-search-panel";
import {
  closeSourceModeSearchPanel,
  isSourceModeSearchPanelOpen,
  registerSourceModeSearchPanel,
  unregisterSourceModeSearchPanel,
} from "../../src/lib/source-mode-search";
import { setOpenModalProbe } from "../../src/lib/modal-guard";

const views: EditorView[] = [];

function makeView(doc: string): EditorView {
  const view = new EditorView({
    state: EditorState.create({
      doc,
      extensions: createSourceModeExtensions({ codeBlockTheme: "none", dark: false }),
    }),
  });
  document.body.appendChild(view.dom);
  views.push(view);
  return view;
}

function panelOf(view: EditorView): HTMLElement {
  const panel = view.dom.querySelector(".cm-search") as HTMLElement | null;
  expect(panel, "源码模式查找面板未挂载").not.toBeNull();
  return panel!;
}

function queryOf<T extends Element>(panel: HTMLElement, selector: string): T {
  const el = panel.querySelector(selector) as T | null;
  expect(el, `面板缺少 ${selector}`).not.toBeNull();
  return el!;
}

function typeInto(input: HTMLInputElement, value: string): void {
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

function toggleBox(input: HTMLInputElement, checked: boolean): void {
  input.checked = checked;
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

function pressKey(target: Element, key: string, init: KeyboardEventInit = {}): void {
  target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, ...init }));
}

/** 真实浏览器的 Shift+Mod+g 形态：key="G" 且 keyCode=71（CM 靠 keyCode 还原 base 键名） */
function shiftModGEvent(): KeyboardEvent {
  const ev = new KeyboardEvent("keydown", {
    key: "G",
    ctrlKey: true,
    shiftKey: true,
    bubbles: true,
    cancelable: true,
  });
  Object.defineProperty(ev, "keyCode", { value: 71 });
  return ev;
}

async function expectCount(countEl: HTMLElement, expected: string): Promise<void> {
  await vi.waitFor(() => expect(countEl.textContent).toBe(expected), {
    timeout: 1500,
    interval: 20,
  });
}

afterEach(() => {
  setOpenModalProbe(null);
  for (const view of views.splice(0)) view.destroy();
  document.body.innerHTML = "";
});

describe("源码模式查找/替换面板（#501）", () => {
  it("Ctrl+F 面板全中文、可访问名称完整，初始仅显示查找行", () => {
    const view = makeView("alpha beta alpha");
    openSourceModeSearch(view, { replace: false });
    const panel = panelOf(view);

    expect(view.dom.querySelector(".cm-ink-search-panels")).not.toBeNull();
    expect(panel.getAttribute("role")).toBe("search");

    const searchInput = queryOf<HTMLInputElement>(panel, 'input[name="search"]');
    const replaceInput = queryOf<HTMLInputElement>(panel, 'input[name="replace"]');
    expect(searchInput.placeholder).toBe("查找");
    expect(searchInput.getAttribute("aria-label")).toBe("查找");
    expect(replaceInput.placeholder).toBe("替换");
    expect(replaceInput.getAttribute("aria-label")).toBe("替换");

    expect(queryOf(panel, 'button[name="next"]').getAttribute("aria-label")).toBe("下一个");
    expect(queryOf(panel, 'button[name="prev"]').getAttribute("aria-label")).toBe("上一个");
    expect(queryOf(panel, 'button[name="select"]').getAttribute("aria-label")).toBe("全选");
    expect(queryOf(panel, 'button[name="select"]').textContent).toBe("全选");
    expect(queryOf(panel, 'button[name="close"]').getAttribute("aria-label")).toBe("关闭");
    expect(queryOf(panel, 'button[name="replace"]').textContent).toBe("替换");
    expect(queryOf(panel, 'button[name="replaceAll"]').textContent).toBe("全部替换");

    const flags = [...panel.querySelectorAll(".cm-search-flag")].map((el) => el.textContent);
    expect(flags).toEqual(["Aa", ".*", "整词"]);
    expect(queryOf(panel, 'input[name="case"]').getAttribute("aria-label")).toBe("区分大小写");
    expect(queryOf(panel, 'input[name="re"]').getAttribute("aria-label")).toBe("正则表达式");
    expect(queryOf(panel, 'input[name="word"]').getAttribute("aria-label")).toBe("整词匹配");

    // 初始仅查找行：不出现任何英文按钮文案
    const replaceRow = queryOf<HTMLElement>(panel, ".cm-search-row-replace");
    expect(replaceRow.style.display).toBe("none");
    expect(panel.textContent ?? "").not.toMatch(
      /\b(Find|Replace|next|previous|all|match case|regexp|by word|replace all)\b/i,
    );
    expect(panel.textContent).toContain("Enter");
    expect(panel.textContent).toContain("Esc");
    expect(document.activeElement).toBe(searchInput);

    // CM 内置 phrase() 已中文化：源码模式实际可达的搜索公告 / 跳转行对话框 + $ 模板替换
    expect(view.state.phrase("current match")).toBe("当前匹配");
    expect(view.state.phrase("on line")).toBe("所在行");
    expect(view.state.phrase("Go to line")).toBe("跳转到行");
    expect(view.state.phrase("go")).toBe("跳转");
    expect(view.state.phrase("replaced match on line $", 12)).toBe("已替换第 12 行的匹配");
    expect(view.state.phrase("replaced $ matches", 3)).toBe("已替换 3 处匹配");
    expect(
      `${view.state.phrase("current match")}. alpha ${view.state.phrase("on line")} 1.`,
    ).toBe("当前匹配. alpha 所在行 1.");
  });

  it("Ctrl+R 展开/聚焦替换框；Ctrl+F 为开关语义（再按关闭回焦，重开恢复查询/替换词）", () => {
    const view = makeView("alpha beta alpha");
    openSourceModeSearch(view, { replace: true });
    let panel = panelOf(view);
    expect(queryOf<HTMLElement>(panel, ".cm-search-row-replace").style.display).toBe("flex");
    let searchInput = queryOf<HTMLInputElement>(panel, 'input[name="search"]');
    expect(document.activeElement).toBe(searchInput);
    const toggle = queryOf<HTMLButtonElement>(panel, ".cm-search-toggle");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(toggle.classList.contains("cm-search-toggle-open")).toBe(true);

    // 关闭后用已有查找词再按 Ctrl+R：直接聚焦替换框
    view.destroy();
    views.length = 0;
    document.body.innerHTML = "";
    const view2 = makeView("alpha beta alpha");
    view2.dispatch({
      effects: setSearchQuery.of(new SearchQuery({ search: "alpha", replace: "REPL" })),
    });
    openSourceModeSearch(view2, { replace: true });
    panel = panelOf(view2);
    searchInput = queryOf<HTMLInputElement>(panel, 'input[name="search"]');
    const replaceInput = queryOf<HTMLInputElement>(panel, 'input[name="replace"]');
    expect(getSearchQuery(view2.state).search).toBe("alpha");
    expect(document.activeElement).toBe(replaceInput);
    // CM keymap 与全局快捷键双触发：焦点仍停在替换框，且不重置编辑选区
    replaceInput.setSelectionRange(1, 3);
    openSourceModeSearch(view2, { replace: true });
    expect(document.activeElement).toBe(replaceInput);
    expect(replaceInput.selectionStart).toBe(1);
    expect(replaceInput.selectionEnd).toBe(3);

    // Ctrl+F 在面板内（替换框上）：第一次按关闭面板并回焦编辑器，不丢查询/替换词
    // 选区特意设为 "beta"（≠ 已保存查找词 alpha），重开若被选区重播种会立刻暴露
    view2.dispatch({ selection: { anchor: 6, head: 10 } });
    pressKey(replaceInput, "f", { ctrlKey: true });
    expect(searchPanelOpen(view2.state)).toBe(false);
    expect(view2.dom.querySelector(".cm-search")).toBeNull();
    expect(getSearchQuery(view2.state).search).toBe("alpha");
    expect(getSearchQuery(view2.state).replace).toBe("REPL");
    expect(document.activeElement).toBe(view2.contentDOM);

    // 编辑器内容区的 Ctrl+F 走源码模式 keymap（openSourceFind）：重新打开并恢复
    // 查找/替换词（不按非空选区重播种、不清空 replace），焦点回到查找框
    const keydown = new KeyboardEvent("keydown", {
      key: "f",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    view2.contentDOM.dispatchEvent(keydown);
    expect(keydown.defaultPrevented).toBe(true);
    expect(searchPanelOpen(view2.state)).toBe(true);
    const reopened = panelOf(view2);
    const reopenedSearch = queryOf<HTMLInputElement>(reopened, 'input[name="search"]');
    const reopenedReplace = queryOf<HTMLInputElement>(reopened, 'input[name="replace"]');
    expect(getSearchQuery(view2.state).search).toBe("alpha");
    expect(getSearchQuery(view2.state).replace).toBe("REPL");
    expect(reopenedSearch.value).toBe("alpha");
    expect(reopenedReplace.value).toBe("REPL");
    expect(document.activeElement).toBe(reopenedSearch);

    // 再按一次 Ctrl+F（焦点在内容区）：关闭面板并回焦编辑器
    const closeKeydown = new KeyboardEvent("keydown", {
      key: "f",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    view2.contentDOM.dispatchEvent(closeKeydown);
    expect(closeKeydown.defaultPrevented).toBe(true);
    expect(searchPanelOpen(view2.state)).toBe(false);
    expect(view2.dom.querySelector(".cm-search")).toBeNull();
    expect(document.activeElement).toBe(view2.contentDOM);

    // 开关关闭后改用 Ctrl+R 重开（CM keymap Mod-r）：同样恢复查询/替换词，
    // 展开替换行并聚焦替换框（不再被非空选区 "beta" 重播种）
    const replaceKeydown = new KeyboardEvent("keydown", {
      key: "r",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    view2.contentDOM.dispatchEvent(replaceKeydown);
    expect(replaceKeydown.defaultPrevented).toBe(true);
    expect(searchPanelOpen(view2.state)).toBe(true);
    const reopenedByReplace = panelOf(view2);
    const restoredSearch = queryOf<HTMLInputElement>(reopenedByReplace, 'input[name="search"]');
    const restoredReplace = queryOf<HTMLInputElement>(reopenedByReplace, 'input[name="replace"]');
    expect(queryOf<HTMLElement>(reopenedByReplace, ".cm-search-row-replace").style.display).toBe("flex");
    expect(getSearchQuery(view2.state).search).toBe("alpha");
    expect(getSearchQuery(view2.state).replace).toBe("REPL");
    expect(restoredSearch.value).toBe("alpha");
    expect(restoredReplace.value).toBe("REPL");
    expect(document.activeElement).toBe(restoredReplace);
  });

  it("Ctrl+F 关闭时查找词为空：重开不恢复旧记录，也不保留被清空的词", () => {
    const view = makeView("alpha beta alpha");
    openSourceModeSearch(view, { replace: false });
    const panel = panelOf(view);
    const searchInput = queryOf<HTMLInputElement>(panel, 'input[name="search"]');
    typeInto(searchInput, "alpha");
    expect(getSearchQuery(view.state).search).toBe("alpha");
    // 先经开关关闭留下旧记录（rememberClosedQuery / closedQuery = alpha）
    pressKey(searchInput, "f", { ctrlKey: true });
    expect(searchPanelOpen(view.state)).toBe(false);

    // 绕过恢复入口直接经 CM openSearchPanel 重开（旧记录仍在），再清空查找词
    openSearchPanel(view);
    const reopenedPanel = panelOf(view);
    const reopenedInput = queryOf<HTMLInputElement>(reopenedPanel, 'input[name="search"]');
    typeInto(reopenedInput, "");
    expect(getSearchQuery(view.state).search).toBe("");

    // 空查询关闭必须删掉旧记录：否则下次重开会把旧记录 alpha 恢复出来
    pressKey(reopenedInput, "f", { ctrlKey: true });
    expect(searchPanelOpen(view.state)).toBe(false);
    expect(document.activeElement).toBe(view.contentDOM);

    const keydown = new KeyboardEvent("keydown", {
      key: "f",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    view.contentDOM.dispatchEvent(keydown);
    expect(keydown.defaultPrevented).toBe(true);
    expect(searchPanelOpen(view.state)).toBe(true);
    const reopened = panelOf(view);
    expect(getSearchQuery(view.state).search).toBe("");
    expect(queryOf<HTMLInputElement>(reopened, 'input[name="search"]').value).toBe("");
    expect(document.activeElement).toBe(queryOf<HTMLInputElement>(reopened, 'input[name="search"]'));
  });

  it("仅填写替换词时 Ctrl+F 关闭再重开仍保留替换词（非空选区也不会重播种丢替换词）", () => {
    const view = makeView("alpha beta alpha");
    openSourceModeSearch(view, { replace: true });
    const panel = panelOf(view);
    const replaceInput = queryOf<HTMLInputElement>(panel, 'input[name="replace"]');
    typeInto(replaceInput, "DONE");
    expect(getSearchQuery(view.state).search).toBe("");
    expect(getSearchQuery(view.state).replace).toBe("DONE");
    // 选区设为 "beta"（非空）：若关闭时未因 replace 非空而保存，
    // 重开时 defaultQuery 会把查找词重播种成 beta 并丢掉 DONE
    view.dispatch({ selection: { anchor: 6, head: 10 } });
    expect(view.state.selection.main.from).toBe(6);
    pressKey(replaceInput, "f", { ctrlKey: true });
    expect(searchPanelOpen(view.state)).toBe(false);
    expect(document.activeElement).toBe(view.contentDOM);

    const replaceKeydown = new KeyboardEvent("keydown", {
      key: "r",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    view.contentDOM.dispatchEvent(replaceKeydown);
    expect(replaceKeydown.defaultPrevented).toBe(true);
    const reopened = panelOf(view);
    expect(getSearchQuery(view.state).search).toBe("");
    expect(getSearchQuery(view.state).replace).toBe("DONE");
    expect(queryOf<HTMLInputElement>(reopened, 'input[name="replace"]').value).toBe("DONE");
    // 查找词为空时按既有语义聚焦查找框
    expect(document.activeElement).toBe(queryOf<HTMLInputElement>(reopened, 'input[name="search"]'));
  });

  it("Esc 关闭同样记住查询/替换词：重开恢复且不被非空选区重播种", () => {
    const view = makeView("alpha beta alpha");
    openSourceModeSearch(view, { replace: true });
    let panel = panelOf(view);
    const searchInput = queryOf<HTMLInputElement>(panel, 'input[name="search"]');
    const replaceInput = queryOf<HTMLInputElement>(panel, 'input[name="replace"]');
    typeInto(searchInput, "alpha");
    typeInto(replaceInput, "REPL");
    // 非空选区 beta：若无记录，重开会按选区重播种并丢 replace
    view.dispatch({ selection: { anchor: 6, head: 10 } });
    expect(view.state.selection.main.from).toBe(6);
    pressKey(searchInput, "Escape");
    expect(searchPanelOpen(view.state)).toBe(false);

    const keydown = new KeyboardEvent("keydown", {
      key: "f",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    view.contentDOM.dispatchEvent(keydown);
    expect(keydown.defaultPrevented).toBe(true);
    expect(searchPanelOpen(view.state)).toBe(true);
    panel = panelOf(view);
    expect(getSearchQuery(view.state).search).toBe("alpha");
    expect(getSearchQuery(view.state).replace).toBe("REPL");
    expect(queryOf<HTMLInputElement>(panel, 'input[name="search"]').value).toBe("alpha");
    expect(queryOf<HTMLInputElement>(panel, 'input[name="replace"]').value).toBe("REPL");
  });

  it("源码查找面板状态/关闭路由：isSourceModeSearchOpen、closeSourceModeSearch 与注册表", () => {
    const view = makeView("alpha beta alpha");
    expect(isSourceModeSearchOpen(view)).toBe(false);
    openSourceModeSearch(view, { replace: true });
    let panel = panelOf(view);
    typeInto(queryOf(panel, 'input[name="search"]'), "alpha");
    typeInto(queryOf(panel, 'input[name="replace"]'), "REPL");
    view.dispatch({ selection: { anchor: 6, head: 10 } });
    expect(isSourceModeSearchOpen(view)).toBe(true);

    registerSourceModeSearchPanel("/docs/src.md", {
      isOpen: () => isSourceModeSearchOpen(view),
      close: () => closeSourceModeSearch(view),
    });
    try {
      expect(isSourceModeSearchPanelOpen("/docs/src.md")).toBe(true);
      expect(isSourceModeSearchPanelOpen("/docs/other.md")).toBe(false);
      expect(isSourceModeSearchPanelOpen(null)).toBe(false);

      // 关闭：面板消失、焦点回编辑器，并记住查询/替换词
      expect(closeSourceModeSearchPanel("/docs/src.md")).toBe(true);
      expect(isSourceModeSearchOpen(view)).toBe(false);
      expect(view.dom.querySelector(".cm-search")).toBeNull();
      expect(view.hasFocus).toBe(true);
      // 面板已关闭时再次调用返回 false 且无副作用
      expect(closeSourceModeSearchPanel("/docs/src.md")).toBe(false);

      // 重开经内容区 Ctrl+F：恢复查询/替换词（非空选区 beta 不重播种）
      const keydown = new KeyboardEvent("keydown", {
        key: "f",
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      });
      view.contentDOM.dispatchEvent(keydown);
      expect(keydown.defaultPrevented).toBe(true);
      expect(isSourceModeSearchOpen(view)).toBe(true);
      panel = panelOf(view);
      expect(getSearchQuery(view.state).search).toBe("alpha");
      expect(getSearchQuery(view.state).replace).toBe("REPL");
      expect(queryOf<HTMLInputElement>(panel, 'input[name="search"]').value).toBe("alpha");
      expect(queryOf<HTMLInputElement>(panel, 'input[name="replace"]').value).toBe("REPL");

      // 遮挡式模态让位：面板仍打开时关闭路由返回 false，且不会关掉后台面板
      setOpenModalProbe(() => true);
      try {
        expect(closeSourceModeSearchPanel("/docs/src.md")).toBe(false);
        expect(isSourceModeSearchOpen(view)).toBe(true);
        expect(isSourceModeSearchPanelOpen("/docs/src.md")).toBe(true);
      } finally {
        setOpenModalProbe(null);
      }
    } finally {
      unregisterSourceModeSearchPanel("/docs/src.md");
    }
    expect(isSourceModeSearchPanelOpen("/docs/src.md")).toBe(false);
  });

  it("遮挡式模态打开时源码查找入口与面板动作让位，Esc 交还顶层模态", () => {
    const view = makeView("alpha beta alpha");
    openSourceModeSearch(view, { replace: true });
    const panel = panelOf(view);
    const searchInput = queryOf<HTMLInputElement>(panel, 'input[name="search"]');
    typeInto(searchInput, "alpha");
    expect(searchPanelOpen(view.state)).toBe(true);
    view.dispatch({ selection: { anchor: 0, head: 5 } });
    const beforeFrom = view.state.selection.main.from;
    const beforeTo = view.state.selection.main.to;
    const beforeDoc = view.state.doc.toString();
    expect(beforeFrom).toBe(0);
    expect(beforeTo).toBe(5);

    const windowEscapes: KeyboardEvent[] = [];
    const onWindowKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") windowEscapes.push(e);
    };
    window.addEventListener("keydown", onWindowKey);
    setOpenModalProbe(() => true);
    try {
      // 面板内 Ctrl+F / Ctrl+R 不得切换或重开后台面板
      pressKey(searchInput, "f", { ctrlKey: true });
      pressKey(searchInput, "r", { ctrlKey: true });
      expect(searchPanelOpen(view.state)).toBe(true);

      // 面板内 Esc 不关闭后台面板，也不拦截（模态自己的 Esc 才应生效）
      const esc = new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      });
      searchInput.dispatchEvent(esc);
      expect(esc.defaultPrevented).toBe(false);
      expect(searchPanelOpen(view.state)).toBe(true);
      expect(windowEscapes.length).toBe(1);

      // IME 组合态 Esc 在模态打开时同样必须冒泡给模态（不被面板吞掉）
      const imeEsc = new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      });
      Object.defineProperty(imeEsc, "isComposing", { value: true });
      searchInput.dispatchEvent(imeEsc);
      expect(imeEsc.defaultPrevented).toBe(false);
      expect(searchPanelOpen(view.state)).toBe(true);
      expect(windowEscapes.length).toBe(2);

      // 内容区 Esc 冒泡给模态，同时阻止 CM 默认 keymap 折叠后台选区
      const contentEsc = new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      });
      view.contentDOM.dispatchEvent(contentEsc);
      expect(windowEscapes.length).toBe(3);
      expect(searchPanelOpen(view.state)).toBe(true);
      expect(view.state.selection.main.from).toBe(0);
      expect(view.state.selection.main.to).toBe(5);

      // 面板 Enter / Shift+Enter / 按钮均不导航或改动后台文档/选区
      pressKey(searchInput, "Enter");
      pressKey(searchInput, "Enter", { shiftKey: true });
      queryOf<HTMLButtonElement>(panel, 'button[name="prev"]').click();
      queryOf<HTMLButtonElement>(panel, 'button[name="select"]').click();
      queryOf<HTMLButtonElement>(panel, 'button[name="replace"]').click();
      queryOf<HTMLButtonElement>(panel, 'button[name="replaceAll"]').click();
      expect(view.state.selection.main.from).toBe(0);
      expect(view.state.selection.main.to).toBe(5);
      expect(view.state.doc.toString()).toBe(beforeDoc);
      expect(queryOf<HTMLElement>(panel, ".cm-search-hint").textContent).toBe("");

      // 内容区 Mod-f / Mod-r 消费按键但不改动面板状态
      for (const key of ["f", "r"]) {
        const ev = new KeyboardEvent("keydown", {
          key,
          ctrlKey: true,
          bubbles: true,
          cancelable: true,
        });
        view.contentDOM.dispatchEvent(ev);
        expect(ev.defaultPrevented).toBe(true);
      }
      // F3 / Shift+F3 / Mod-g / Shift+Mod-g 同样不移动后台选区
      const navEvents = [
        new KeyboardEvent("keydown", { key: "F3", bubbles: true, cancelable: true }),
        new KeyboardEvent("keydown", { key: "F3", shiftKey: true, bubbles: true, cancelable: true }),
        new KeyboardEvent("keydown", { key: "g", ctrlKey: true, bubbles: true, cancelable: true }),
        shiftModGEvent(),
      ];
      for (const ev of navEvents) {
        view.contentDOM.dispatchEvent(ev);
        expect(ev.defaultPrevented).toBe(true);
      }
      expect(searchPanelOpen(view.state)).toBe(true);
      expect(view.state.selection.main.from).toBe(0);
      expect(view.state.selection.main.to).toBe(5);
      expect(view.state.doc.toString()).toBe(beforeDoc);
    } finally {
      setOpenModalProbe(null);
      window.removeEventListener("keydown", onWindowKey);
    }
  });

  it("面板已关闭且模态打开时：内容区 Mod-f / Mod-r / F3 / Mod-g 均消费按键但不打开面板也不移动选区", () => {
    const view = makeView("alpha beta alpha");
    view.dispatch({
      effects: setSearchQuery.of(new SearchQuery({ search: "alpha" })),
      selection: { anchor: 0, head: 5 },
    });
    const beforeDoc = view.state.doc.toString();
    expect(view.state.selection.main.from).toBe(0);
    expect(view.state.selection.main.to).toBe(5);
    setOpenModalProbe(() => true);
    try {
      for (const key of ["f", "r"]) {
        const ev = new KeyboardEvent("keydown", {
          key,
          ctrlKey: true,
          bubbles: true,
          cancelable: true,
        });
        view.contentDOM.dispatchEvent(ev);
        expect(ev.defaultPrevented).toBe(true);
      }
      const navEvents = [
        new KeyboardEvent("keydown", { key: "F3", bubbles: true, cancelable: true }),
        new KeyboardEvent("keydown", { key: "F3", shiftKey: true, bubbles: true, cancelable: true }),
        new KeyboardEvent("keydown", { key: "g", ctrlKey: true, bubbles: true, cancelable: true }),
        shiftModGEvent(),
      ];
      for (const ev of navEvents) {
        view.contentDOM.dispatchEvent(ev);
        expect(ev.defaultPrevented).toBe(true);
      }
      expect(searchPanelOpen(view.state)).toBe(false);
      expect(view.state.selection.main.from).toBe(0);
      expect(view.state.selection.main.to).toBe(5);
      expect(view.state.doc.toString()).toBe(beforeDoc);
    } finally {
      setOpenModalProbe(null);
    }
  });

  it("匹配计数、上下切换、选项切换、全部替换、提示清理与正则非法提示", async () => {
    const view = makeView("alpha beta alpha\nALPHA");
    openSourceModeSearch(view, { replace: true });
    const panel = panelOf(view);
    const searchInput = queryOf<HTMLInputElement>(panel, 'input[name="search"]');
    const replaceInput = queryOf<HTMLInputElement>(panel, 'input[name="replace"]');
    const countEl = queryOf<HTMLElement>(panel, ".cm-search-count");
    const hintEl = queryOf<HTMLElement>(panel, ".cm-search-hint");

    typeInto(searchInput, "alpha");
    // 默认不区分大小写：alpha / alpha / ALPHA
    await expectCount(countEl, "3 处");

    // 只改替换串不重算匹配，计数不闪「…」
    typeInto(replaceInput, "Z");
    expect(countEl.textContent).toBe("3 处");

    pressKey(searchInput, "Enter");
    await expectCount(countEl, "1/3");
    expect(view.state.selection.main.from).toBe(0);
    pressKey(searchInput, "Enter");
    await expectCount(countEl, "2/3");
    pressKey(searchInput, "Enter", { shiftKey: true });
    await expectCount(countEl, "1/3");

    // 切换「区分大小写」后命中数变为 2
    const caseBox = queryOf<HTMLInputElement>(panel, 'input[name="case"]');
    toggleBox(caseBox, true);
    expect(getSearchQuery(view.state).caseSensitive).toBe(true);
    // 当前选区仍落在第一个匹配上，因此显示序号/总数
    await expectCount(countEl, "1/2");
    expect((caseBox.closest(".cm-search-flag") as HTMLElement).classList.contains("cm-search-flag-on")).toBe(
      true,
    );

    // 全部替换（真实按钮路径）并给出 inline 结果提示
    typeInto(replaceInput, "X");
    queryOf<HTMLButtonElement>(panel, 'button[name="replaceAll"]').click();
    expect(view.state.doc.toString()).toBe("X beta X\nALPHA");
    expect(hintEl.style.display).toBe("block");
    expect(hintEl.classList.contains("cm-search-hint-error")).toBe(false);
    expect(hintEl.textContent).toBe("已替换 2 处");

    // 修改查找词后旧替换提示立即清除
    typeInto(searchInput, "beta");
    expect(hintEl.style.display).toBe("none");
    expect(hintEl.textContent).toBe("");
    await expectCount(countEl, "1 处");

    // 非法正则：温和 inline 提示，不抛出、计数清空
    typeInto(searchInput, "(");
    const regexpBox = queryOf<HTMLInputElement>(panel, 'input[name="re"]');
    toggleBox(regexpBox, true);
    expect(getSearchQuery(view.state).valid).toBe(false);
    expect(hintEl.textContent).toBe("正则表达式无效，请检查括号或转义符号");
    expect(hintEl.classList.contains("cm-search-hint-error")).toBe(true);
    expect(searchInput.getAttribute("aria-invalid")).toBe("true");
    expect(countEl.textContent).toBe("");

    // 修正正则后错误提示消失，旧「已替换」提示不会复活
    typeInto(searchInput, "beta");
    expect(searchInput.hasAttribute("aria-invalid")).toBe(false);
    expect(hintEl.style.display).toBe("none");
    await expectCount(countEl, "1 处");

    // 关闭并回焦编辑器
    pressKey(searchInput, "Escape");
    expect(view.dom.querySelector(".cm-search")).toBeNull();
    expect(searchPanelOpen(view.state)).toBe(false);
    expect(view.hasFocus).toBe(true);
  });

  it("展开/收起按钮、全选、单个替换、IME 组合态与替换框 Esc 关闭", async () => {
    const view = makeView("alpha beta alpha");
    openSourceModeSearch(view, { replace: false });
    const panel = panelOf(view);
    const replaceRow = queryOf<HTMLElement>(panel, ".cm-search-row-replace");
    const toggle = queryOf<HTMLButtonElement>(panel, ".cm-search-toggle");

    toggle.click();
    expect(replaceRow.style.display).toBe("flex");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(toggle.getAttribute("aria-label")).toBe("隐藏替换");
    toggle.click();
    expect(replaceRow.style.display).toBe("none");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.getAttribute("aria-label")).toBe("显示替换");
    toggle.click();

    const searchInput = queryOf<HTMLInputElement>(panel, 'input[name="search"]');
    const replaceInput = queryOf<HTMLInputElement>(panel, 'input[name="replace"]');
    typeInto(searchInput, "alpha");

    // IME 组合态：Enter/Esc 不触发查找导航或关闭面板，Esc 也不得冒泡到 window
    let windowSawComposingEscape = false;
    const onWindow = (e: KeyboardEvent) => {
      if (e.key === "Escape") windowSawComposingEscape = true;
    };
    window.addEventListener("keydown", onWindow);
    try {
      pressKey(searchInput, "Enter", { isComposing: true });
      expect(view.state.selection.main.empty).toBe(true);
      pressKey(searchInput, "Escape", { isComposing: true });
    } finally {
      window.removeEventListener("keydown", onWindow);
    }
    expect(windowSawComposingEscape).toBe(false);
    expect(searchPanelOpen(view.state)).toBe(true);
    expect(panel.isConnected).toBe(true);

    // 单次替换：先选中当前匹配，再点「替换」按钮（真实按钮路径）
    pressKey(searchInput, "Enter");
    expect(view.state.selection.main.from).toBe(0);
    typeInto(replaceInput, "X");
    queryOf<HTMLButtonElement>(panel, 'button[name="replace"]').click();
    expect(view.state.doc.toString()).toBe("X beta alpha");

    // 全选按钮选中全部（剩余 1 个 alpha）
    queryOf<HTMLButtonElement>(panel, 'button[name="select"]').click();
    expect(view.state.selection.ranges.length).toBe(1);
    expect(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to)).toBe(
      "alpha",
    );

    // 替换框内 Esc 关闭并回焦编辑器
    pressKey(replaceInput, "Escape");
    expect(view.dom.querySelector(".cm-search")).toBeNull();
    expect(searchPanelOpen(view.state)).toBe(false);
    expect(view.hasFocus).toBe(true);
  });

  it("替换提示超时自动消失，且在面板销毁后不再回写", async () => {
    const view = makeView("alpha beta alpha");
    openSourceModeSearch(view, { replace: true });
    const panel = panelOf(view);
    const searchInput = queryOf<HTMLInputElement>(panel, 'input[name="search"]');
    const replaceInput = queryOf<HTMLInputElement>(panel, 'input[name="replace"]');
    const hintEl = queryOf<HTMLElement>(panel, ".cm-search-hint");

    typeInto(searchInput, "alpha");
    typeInto(replaceInput, "X");
    vi.useFakeTimers();
    try {
      queryOf<HTMLButtonElement>(panel, 'button[name="replaceAll"]').click();
      expect(hintEl.textContent).toBe("已替换 2 处");
      vi.advanceTimersByTime(2300);
      expect(hintEl.style.display).toBe("none");
      expect(hintEl.textContent).toBe("");
    } finally {
      vi.useRealTimers();
    }

    // 有效查找词可再次全部替换并给出提示
    typeInto(searchInput, "beta");
    typeInto(replaceInput, "Y");
    queryOf<HTMLButtonElement>(panel, 'button[name="replaceAll"]').click();
    expect(hintEl.textContent).toBe("已替换 1 处");
    // 外部 setSearchQuery（非输入框 commit 路径）改查询也要清掉旧提示
    view.dispatch({
      effects: setSearchQuery.of(new SearchQuery({ search: "Y", replace: "Q" })),
    });
    expect(hintEl.style.display).toBe("none");
    expect(hintEl.textContent).toBe("");
    // 空查找点击全部替换：不残留旧提示，也不重播种
    typeInto(searchInput, "");
    expect(hintEl.style.display).toBe("none");
    queryOf<HTMLButtonElement>(panel, 'button[name="replaceAll"]').click();
    expect(hintEl.style.display).toBe("none");
    expect(getSearchQuery(view.state).search).toBe("");
    expect(getSearchQuery(view.state).replace).toBe("Q");

    // 面板销毁后提示定时器被清理：推进时间不抛错、不向已断开 DOM 回写
    typeInto(searchInput, "Y");
    typeInto(replaceInput, "Z");
    vi.useFakeTimers();
    try {
      queryOf<HTMLButtonElement>(panel, 'button[name="replaceAll"]').click();
      expect(hintEl.textContent).toBe("已替换 1 处");
      view.destroy();
      views.length = 0;
      vi.advanceTimersByTime(3000);
      expect(panel.isConnected).toBe(false);
      expect(hintEl.textContent).toBe("已替换 1 处");
    } finally {
      vi.useRealTimers();
    }
  });

  it("匹配上限边界：恰好 9999 不标 +，10000 显示 9999+ 且替换提示一致", async () => {
    const view9 = makeView("a ".repeat(9999));
    openSourceModeSearch(view9, { replace: true });
    const panel9 = panelOf(view9);
    typeInto(queryOf<HTMLInputElement>(panel9, 'input[name="search"]'), "a");
    await expectCount(queryOf<HTMLElement>(panel9, ".cm-search-count"), "9999 处");

    const view10 = makeView("a ".repeat(10000));
    openSourceModeSearch(view10, { replace: true });
    const panel10 = panelOf(view10);
    typeInto(queryOf<HTMLInputElement>(panel10, 'input[name="search"]'), "a");
    await expectCount(queryOf<HTMLElement>(panel10, ".cm-search-count"), "9999+ 处");
    queryOf<HTMLButtonElement>(panel10, 'button[name="replaceAll"]').click();
    expect(queryOf<HTMLElement>(panel10, ".cm-search-hint").textContent).toBe("已替换 9999+ 处");
    expect(view10.state.doc.toString().includes("a")).toBe(false);
  });

  it("编辑器内容区焦点下 Esc 优先关闭查找面板（非空选区也不会先折叠），并阻断冒泡", () => {
    const view = makeView("alpha beta alpha");
    openSourceModeSearch(view, { replace: true });
    const panel = panelOf(view);
    const searchInput = queryOf<HTMLInputElement>(panel, 'input[name="search"]');
    typeInto(searchInput, "alpha");
    view.dispatch({ selection: { anchor: 0, head: 5 } });
    // 模拟焦点离开面板回到编辑器内容区（happy-dom 直接 focus 会触发其选区观察器竞态，
    // 这里 blur 即可让 closeSearchPanel 不走额外回焦路径）
    (document.activeElement as HTMLElement | null)?.blur();
    expect(view.state.selection.main.from).toBe(0);
    expect(view.state.selection.main.to).toBe(5);

    const event = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    let windowSawEscape = false;
    const onWindow = (e: KeyboardEvent) => {
      if (e.key === "Escape") windowSawEscape = true;
    };
    window.addEventListener("keydown", onWindow);
    try {
      view.contentDOM.dispatchEvent(event);
    } finally {
      window.removeEventListener("keydown", onWindow);
    }
    expect(event.defaultPrevented).toBe(true);
    expect(windowSawEscape).toBe(false);
    expect(searchPanelOpen(view.state)).toBe(false);
    expect(view.dom.querySelector(".cm-search")).toBeNull();
    // 非空选区不得被 simplifySelection 先折叠
    expect(view.state.selection.main.from).toBe(0);
    expect(view.state.selection.main.to).toBe(5);
  });

  it("查找面板打开时，其它面板/对话框内的 Esc 不被捕获监听抢先消费", () => {
    const view = makeView("alpha beta alpha");
    openSourceModeSearch(view, { replace: false });
    expect(searchPanelOpen(view.state)).toBe(true);
    const dialogInput = document.createElement("input");
    view.dom.appendChild(dialogInput);
    const event = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    dialogInput.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
    expect(searchPanelOpen(view.state)).toBe(true);
    expect(view.dom.querySelector(".cm-search")).not.toBeNull();

    // 内容区 IME 组合态 Esc：不关闭面板、不 preventDefault，但阻断冒泡
    let windowSaw = false;
    const onWindow = (e: KeyboardEvent) => {
      if (e.key === "Escape") windowSaw = true;
    };
    window.addEventListener("keydown", onWindow);
    const composing = new KeyboardEvent("keydown", {
      key: "Escape",
      isComposing: true,
      bubbles: true,
      cancelable: true,
    });
    try {
      view.contentDOM.dispatchEvent(composing);
    } finally {
      window.removeEventListener("keydown", onWindow);
    }
    expect(composing.defaultPrevented).toBe(false);
    expect(windowSaw).toBe(false);
    expect(searchPanelOpen(view.state)).toBe(true);
  });

  it("无效查询（空/非法正则）下导航与替换命令不回退 CM openSearchPanel 重播种查询", () => {
    const view = makeView("alpha beta alpha");
    openSourceModeSearch(view, { replace: true });
    const panel = panelOf(view);
    const searchInput = queryOf<HTMLInputElement>(panel, 'input[name="search"]');
    const replaceInput = queryOf<HTMLInputElement>(panel, 'input[name="replace"]');
    // 编辑器存在非空选区：若回退 openSearchPanel，defaultQuery 会用它覆盖 search 并清空 replace
    view.dispatch({ selection: { anchor: 0, head: 5 } });
    typeInto(replaceInput, "KEEP");

    // 空查找：next / prev / select / replace 按钮与 F3 都不得重播种
    queryOf<HTMLButtonElement>(panel, 'button[name="next"]').click();
    queryOf<HTMLButtonElement>(panel, 'button[name="prev"]').click();
    queryOf<HTMLButtonElement>(panel, 'button[name="select"]').click();
    queryOf<HTMLButtonElement>(panel, 'button[name="replace"]').click();
    expect(getSearchQuery(view.state).search).toBe("");
    expect(getSearchQuery(view.state).replace).toBe("KEEP");

    // 非法正则：Enter（replaceInput）/ F3 / 按钮路径同样不得重播种
    typeInto(searchInput, "(");
    const regexpBox = queryOf<HTMLInputElement>(panel, 'input[name="re"]');
    toggleBox(regexpBox, true);
    expect(getSearchQuery(view.state).valid).toBe(false);
    view.dispatch({ selection: { anchor: 0, head: 5 } });
    replaceInput.focus();
    pressKey(replaceInput, "Enter");
    pressKey(searchInput, "F3");
    queryOf<HTMLButtonElement>(panel, 'button[name="next"]').click();
    queryOf<HTMLButtonElement>(panel, 'button[name="prev"]').click();
    queryOf<HTMLButtonElement>(panel, 'button[name="select"]').click();
    queryOf<HTMLButtonElement>(panel, 'button[name="replace"]').click();
    queryOf<HTMLButtonElement>(panel, 'button[name="replaceAll"]').click();
    expect(getSearchQuery(view.state).search).toBe("(");
    expect(getSearchQuery(view.state).replace).toBe("KEEP");
    expect(view.state.doc.toString()).toBe("alpha beta alpha");
    const hintEl = queryOf<HTMLElement>(panel, ".cm-search-hint");
    expect(hintEl.classList.contains("cm-search-hint-error")).toBe(true);
    expect(document.activeElement).toBe(searchInput);
    expect(searchPanelOpen(view.state)).toBe(true);
  });

  it("面板未打开且查询无效时 F3 仍打开查找面板（保留 CM 回退语义）", () => {
    const view = makeView("alpha beta alpha");
    expect(searchPanelOpen(view.state)).toBe(false);
    const event = new KeyboardEvent("keydown", {
      key: "F3",
      bubbles: true,
      cancelable: true,
    });
    view.contentDOM.dispatchEvent(event);
    expect(searchPanelOpen(view.state)).toBe(true);
    const panel = panelOf(view);
    expect(document.activeElement).toBe(queryOf<HTMLInputElement>(panel, 'input[name="search"]'));
  });

  it("prefers-reduced-motion 下不播放入场动画，常规下仅用 opacity/transform", () => {
    const originalMatchMedia = window.matchMedia;
    const proto = HTMLElement.prototype as unknown as { animate?: unknown };
    const originalAnimate = proto.animate;
    const animate = vi.fn();
    proto.animate = animate;
    const fakeMatchMedia = (matches: boolean) =>
      vi.fn(() => ({
        matches,
        media: "",
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      })) as unknown as typeof window.matchMedia;
    try {
      window.matchMedia = fakeMatchMedia(true);
      const reduceView = makeView("alpha");
      openSourceModeSearch(reduceView, { replace: false });
      expect(panelOf(reduceView)).not.toBeNull();
      expect(animate).not.toHaveBeenCalled();

      window.matchMedia = fakeMatchMedia(false);
      const normalView = makeView("alpha");
      openSourceModeSearch(normalView, { replace: false });
      expect(animate).toHaveBeenCalledTimes(1);
      const [frames, options] = animate.mock.calls[0] as [
        Array<Record<string, unknown>>,
        Record<string, unknown>,
      ];
      for (const frame of frames) {
        for (const key of Object.keys(frame)) {
          expect(["opacity", "transform"]).toContain(key);
        }
      }
      expect(options).toMatchObject({ duration: 140 });
      expect(frames[0]).toEqual({ opacity: 0, transform: "translateY(-4px)" });
    } finally {
      window.matchMedia = originalMatchMedia;
      if (originalAnimate === undefined) delete proto.animate;
      else proto.animate = originalAnimate;
    }
  });
});
