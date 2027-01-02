// 源码模式查找/替换面板（issue #501）
//
// 背景：@codemirror/search 默认 SearchPanel 是英文原生小面板（Find / next /
// previous / all / match case / regexp / by word / Replace / replace all），与
// 应用其余部分的中文化及「墨纸 · 青瓷」面板/输入框体系割裂。
//
// 方案：通过 search({ createPanel }) 提供自有面板（保留 CM 的查找状态机与全部
// 命令，仅替换面板 DOM）：
// - 全中文文案 + 可访问名称；选项使用带 tooltip 的紧凑标签（Aa / .* / 整词）；
// - 与富文本 SearchPanel 对齐的浮动卡片布局（查找行 + 可折叠替换行），
//   按钮热区 28px（满足 ≥28px 点击目标）、键盘焦点环走 --ring；
// - 匹配计数（当前/总数）、正则非法时温和 inline 文案提示（只给提示文字，不把输入框变红闪烁）；
// - Ctrl+F 开关查找面板（再按关闭并回焦编辑器），Ctrl+R 展开替换行；Esc 关闭并把焦点还给编辑器；
// - 样式由 codemirror-shared.ts 的 CM 主题注入（S17：App.css 无法覆盖 CM 类）。

import {
  closeSearchPanel,
  findNext,
  findPrevious,
  getSearchQuery,
  openSearchPanel,
  replaceAll,
  replaceNext,
  searchPanelOpen,
  SearchQuery,
  selectMatches,
  setSearchQuery,
} from "@codemirror/search";
import type { EditorState } from "@codemirror/state";
import { runScopeHandlers } from "@codemirror/view";
import type { EditorView, Panel, ViewUpdate } from "@codemirror/view";
import { createSvgIcon } from "../components/icon-dom";
import { isOpenModalBlocking } from "./modal-guard";

/** CM 内置短语中文化（搜索公告、跳转行对话框等 phrase() 查表） */
export const SOURCE_SEARCH_PHRASES: Record<string, string> = {
  Find: "查找",
  Replace: "替换",
  replace: "替换",
  "replace all": "全部替换",
  next: "下一个",
  previous: "上一个",
  all: "全部选中",
  "match case": "区分大小写",
  regexp: "正则表达式",
  "by word": "整词匹配",
  close: "关闭",
  "Go to line": "跳转到行",
  go: "跳转",
  "current match": "当前匹配",
  "on line": "所在行",
  "replaced match on line $": "已替换第 $ 行的匹配",
  "replaced $ matches": "已替换 $ 处匹配",
};

/** 计数上限：超长文档 / 宽泛正则下避免在输入路径上做无界全量匹配 */
const MAX_MATCHES = 9999;
/** 每个编辑器当前打开的查找面板（CM search 内部 createSearchPanel 未导出，getPanel 无法按引用匹配，故按实例登记） */
const activePanels = new WeakMap<EditorView, SourceSearchPanel>();
/** 匹配计数防抖（与富文本 SearchPanel 的 120ms 保持接近手感） */
const COUNT_DEBOUNCE_MS = 100;
/** 替换结果提示停留时长 */
const NOTICE_TIMEOUT_MS = 2200;

interface MatchRange {
  from: number;
  to: number;
  /** 与 CM SearchCursor 对齐：非正则忽略大小写时 NFKD 展开字符可能为 false（replaceAll 不替换） */
  precise: boolean;
}

/** 查询规格是否变化（当前 @codemirror/search 的 eq 已含 test，但不含 literal，这里补齐） */
function querySpecChanged(a: SearchQuery, b: SearchQuery): boolean {
  return !a.eq(b) || a.literal !== b.literal;
}

/** 影响匹配集合（计数/高亮）的查询字段；replace 不参与 */
function sameMatchFields(a: SearchQuery, b: SearchQuery): boolean {
  return (
    a.search === b.search &&
    a.caseSensitive === b.caseSensitive &&
    a.regexp === b.regexp &&
    a.wholeWord === b.wholeWord &&
    a.literal === b.literal &&
    a.test === b.test
  );
}

function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string> = {},
  children: (Node | string)[] = [],
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (key === "class") el.className = value;
    else el.setAttribute(key, value);
  }
  for (const child of children) el.append(child);
  return el;
}

function makeIconButton(
  name: string,
  icon: "arrowUp" | "arrowDown" | "x",
  label: string,
  hint: string,
): HTMLButtonElement {
  const btn = h(
    "button",
    {
      class: "cm-search-icon-btn",
      name,
      type: "button",
      title: `${label}（${hint}）`,
      "aria-label": label,
    },
    [createSvgIcon(icon, 14)],
  );
  return btn;
}

function makeFlag(name: string, text: string, label: string): {
  label: HTMLLabelElement;
  input: HTMLInputElement;
} {
  const input = h("input", {
    type: "checkbox",
    name,
    "aria-label": label,
  });
  const span = h("span", { "aria-hidden": "true" }, [text]);
  const labelEl = h("label", { class: "cm-search-flag", title: label }, [input, span]);
  return { label: labelEl, input };
}

/** 源码模式查找/替换面板（同时兼容 CodeMirror 默认面板的 name/class 约定） */
class SourceSearchPanel implements Panel {
  readonly dom: HTMLElement;
  readonly top = true;

  private readonly view: EditorView;
  private query: SearchQuery;

  private readonly searchInput: HTMLInputElement;
  private readonly replaceInput: HTMLInputElement;
  private readonly replaceRow: HTMLElement;
  private readonly toggleBtn: HTMLButtonElement;
  private readonly countEl: HTMLElement;
  private readonly hintEl: HTMLElement;
  private readonly flags: { label: HTMLLabelElement; input: HTMLInputElement }[] = [];

  private replaceVisible = false;
  private matches: MatchRange[] | null = null;
  private matchesTruncated = false;
  private pendingCount: ReturnType<typeof setTimeout> | null = null;
  private noticeText: string | null = null;
  private noticeTimer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;
  private groupEl: HTMLElement | null = null;

  constructor(view: EditorView) {
    this.view = view;
    this.query = getSearchQuery(view.state);
    activePanels.set(view, this);

    this.searchInput = h("input", {
      class: "cm-textfield cm-search-input",
      type: "text",
      name: "search",
      placeholder: "查找",
      "aria-label": "查找",
      "main-field": "true",
      autocomplete: "off",
      spellcheck: "false",
    });
    this.replaceInput = h("input", {
      class: "cm-textfield cm-search-replace",
      type: "text",
      name: "replace",
      placeholder: "替换",
      "aria-label": "替换",
      autocomplete: "off",
      spellcheck: "false",
    });

    const caseFlag = makeFlag("case", "Aa", "区分大小写");
    const regexpFlag = makeFlag("re", ".*", "正则表达式");
    const wordFlag = makeFlag("word", "整词", "整词匹配");
    this.flags.push(caseFlag, regexpFlag, wordFlag);

    this.toggleBtn = h(
      "button",
      {
        class: "cm-search-icon-btn cm-search-toggle",
        type: "button",
        title: "显示替换",
        "aria-label": "显示替换",
        "aria-expanded": "false",
      },
      [createSvgIcon("chevronRight", 14)],
    );

    this.countEl = h("span", {
      class: "cm-search-count",
      "aria-live": "polite",
    });

    const prevBtn = makeIconButton("prev", "arrowUp", "上一个", "Shift+Enter");
    const nextBtn = makeIconButton("next", "arrowDown", "下一个", "Enter");
    const selectBtn = h(
      "button",
      {
        class: "cm-search-btn cm-search-select-btn",
        name: "select",
        type: "button",
        title: "全部选中（选中所有匹配）",
        "aria-label": "全选",
      },
      ["全选"],
    );
    const closeBtn = makeIconButton("close", "x", "关闭", "Esc");

    // 主行分为「搜索主体」与「选项/操作」两个 flex 组：宽卡片单行展示；
    // 分屏/窄编辑区时操作组整体换到第二行，避免输入框被压成一条缝或关闭按钮溢出。
    const primaryGroup = h("div", { class: "cm-search-primary" }, [
      this.toggleBtn,
      this.searchInput,
      this.countEl,
    ]);
    const toolsGroup = h("div", { class: "cm-search-tools" }, [
      caseFlag.label,
      regexpFlag.label,
      wordFlag.label,
      selectBtn,
      prevBtn,
      nextBtn,
      closeBtn,
    ]);
    const mainRow = h("div", { class: "cm-search-row cm-search-row-main" }, [
      primaryGroup,
      toolsGroup,
    ]);

    const replaceBtn = h("button", {
      class: "cm-search-btn",
      type: "button",
      name: "replace",
      title: "替换当前匹配（Enter）",
      "aria-label": "替换",
    });
    replaceBtn.textContent = "替换";
    const replaceAllBtn = h("button", {
      class: "cm-search-btn cm-search-btn-primary",
      type: "button",
      name: "replaceAll",
      title: "全部替换",
      "aria-label": "全部替换",
    });
    replaceAllBtn.textContent = "全部替换";

    this.replaceRow = h(
      "div",
      { class: "cm-search-row cm-search-row-replace", style: "display: none" },
      [h("span", { class: "cm-search-spacer" }), this.replaceInput, replaceBtn, replaceAllBtn],
    );

    this.hintEl = h("div", {
      class: "cm-search-hint",
      role: "status",
      "aria-live": "polite",
      style: "display: none",
    });

    const shortcuts = h(
      "div",
      { class: "cm-search-shortcuts", "aria-hidden": "true" },
      [
        h("kbd", {}, ["Enter"]),
        h("span", {}, ["下一个"]),
        h("kbd", {}, ["Shift+Enter"]),
        h("span", {}, ["上一个"]),
        h("kbd", {}, ["Esc"]),
        h("span", {}, ["关闭"]),
      ],
    );

    this.dom = h(
      "div",
      { class: "cm-search", role: "search", "aria-label": "查找与替换" },
      [mainRow, this.replaceRow, this.hintEl, shortcuts],
    );

    this.toggleBtn.addEventListener("click", this.onToggleReplace);
    this.searchInput.addEventListener("input", this.commit);
    this.replaceInput.addEventListener("input", this.commit);
    for (const flag of this.flags) {
      flag.input.addEventListener("change", () => {
        this.syncFlag(flag);
        this.commit();
      });
    }
    prevBtn.addEventListener("click", this.findPrev);
    nextBtn.addEventListener("click", this.findNext);
    selectBtn.addEventListener("click", this.selectAllMatches);
    replaceBtn.addEventListener("click", this.replaceCurrent);
    replaceAllBtn.addEventListener("click", this.replaceAllMatches);
    closeBtn.addEventListener("click", this.close);
    this.dom.addEventListener("keydown", this.onKeydown);

    this.syncControls();
    this.renderHint();
  }

  mount(): void {
    this.groupEl = this.dom.parentElement;
    this.groupEl?.classList.add("cm-ink-search-panels");
    this.setReplaceVisible(this.replaceVisible);
    this.syncFlagVisuals();
    this.renderHint();
    this.invalidateMatches();
    this.animateIn();
    this.focusSearch();
    this.view.dom.addEventListener("keydown", this.onEscapeCapture, true);
  }

  update(update: ViewUpdate): void {
    if (this.disposed) return;
    const previous = this.query;
    const next = getSearchQuery(update.state);
    const queryChanged = querySpecChanged(previous, next);
    if (queryChanged) {
      this.clearNotice();
      this.setQuery(next);
      this.renderHint();
    }
    if (update.docChanged || (queryChanged && !sameMatchFields(previous, next))) {
      this.invalidateMatches();
    } else if (update.selectionSet) {
      this.renderCount();
    }
  }

  destroy(): void {
    this.disposed = true;
    this.view.dom.removeEventListener("keydown", this.onEscapeCapture, true);
    if (this.pendingCount) clearTimeout(this.pendingCount);
    if (this.noticeTimer) clearTimeout(this.noticeTimer);
    this.pendingCount = null;
    this.noticeTimer = null;
    this.groupEl?.classList.remove("cm-ink-search-panels");
    this.groupEl = null;
    if (activePanels.get(this.view) === this) activePanels.delete(this.view);
  }

  /** 展开替换行（Ctrl+R 入口；面板上的展开/收起按钮由 onToggleReplace 直接切换） */
  expandReplace(): void {
    this.setReplaceVisible(true);
  }

  focusSearch(): void {
    this.searchInput.focus();
    this.searchInput.select();
  }

  focusReplace(): void {
    this.replaceInput.focus();
    this.replaceInput.select();
  }

  isSearchFocused(): boolean {
    return this.dom.ownerDocument.activeElement === this.searchInput;
  }

  isReplaceFocused(): boolean {
    return this.dom.ownerDocument.activeElement === this.replaceInput;
  }

  private onToggleReplace = (): void => {
    this.setReplaceVisible(!this.replaceVisible);
  };

  private setReplaceVisible(visible: boolean): void {
    this.replaceVisible = visible;
    this.replaceRow.style.display = visible ? "flex" : "none";
    this.toggleBtn.classList.toggle("cm-search-toggle-open", visible);
    const label = visible ? "隐藏替换" : "显示替换";
    this.toggleBtn.title = label;
    this.toggleBtn.setAttribute("aria-label", label);
    this.toggleBtn.setAttribute("aria-expanded", String(visible));
  }

  /**
   * 捕获阶段统一处理 Escape：
   * - 无遮挡式模态且焦点在面板或编辑器内容区时，关闭查找面板并阻断冒泡，
   *   避免禅模式下同一次 Esc 既关面板又退出禅模式；面板关闭后不安装此监听，
   *   编辑器原有的 Escape（simplifySelection）与全局禅模式行为保持不变。
   * - 遮挡式模态打开时不关闭后台面板、不阻断冒泡，让 Esc 交给顶层模态；
   *   仅焦点在内容区时 preventDefault，阻止 CM 默认 keymap 折叠后台选区。
   * - IME 组合态 Esc 只拦冒泡（不关面板），遮挡式模态打开时不拦，同样交还模态。
   */
  private onEscapeCapture = (e: KeyboardEvent): void => {
    if (e.key !== "Escape") return;
    const target = e.target as Node | null;
    // 遮挡式模态打开时让 Esc 冒泡给顶层模态关闭，不关闭后台查找面板；
    // 焦点仍在后台内容区时只阻止 CM 默认 keymap（simplifySelection）折叠后台选区
    if (isOpenModalBlocking()) {
      if (
        target &&
        (this.view.contentDOM === target || this.view.contentDOM.contains(target)) &&
        !e.isComposing &&
        e.keyCode !== 229
      ) {
        e.preventDefault();
      }
      return;
    }
    // 只接管查找面板自身与编辑器内容区的 Esc：同一 view.dom 下的「跳转到行」对话框
    // 等其它面板需要自己消费 Esc，不能被这里抢先关闭查找面板并抢走焦点。
    if (!target) return;
    const inPanel = this.dom === target || this.dom.contains(target);
    const inContent =
      this.view.contentDOM === target || this.view.contentDOM.contains(target);
    if (!inPanel && !inContent) return;
    if (!searchPanelOpen(this.view.state)) return;
    if (e.isComposing || e.keyCode === 229) {
      // 组合态 Esc 只取消 IME 候选：不 preventDefault，但也不得冒泡去触发
      // 全局禅模式退出等快捷键
      e.stopPropagation();
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    // closeSearchPanel 会在焦点位于面板内时回焦编辑器；焦点已在内容区时不打扰选区
    rememberClosedQuery(this.view);
    closeSearchPanel(this.view);
  };

  private onKeydown = (e: KeyboardEvent): void => {
    // 面板内 Ctrl/Cmd+F/R 由本面板自己处理：不把事件交给 CM 的 Mod-f（会按选区重播种
    // 查找词并丢掉替换词），也避免与全局快捷键重复路由。放在 IME 判断之前：组合态
    // 下的组合键也要被面板消费，不能冒泡到 window 全局快捷键。
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey) {
      const key = e.key.toLowerCase();
      if (key === "f") {
        e.preventDefault();
        e.stopPropagation();
        // 查找面板内的 Ctrl/Cmd+F 与全局开关语义一致：再次按关闭并回焦编辑器
        // （经 toggleSourceModeSearch 保存查询/替换词，再按 Ctrl+F 打开时恢复）
        toggleSourceModeSearch(this.view);
        return;
      }
      if (key === "r") {
        e.preventDefault();
        e.stopPropagation();
        openSourceModeSearch(this.view, { replace: true });
        return;
      }
    }
    // 输入法组合态（中文/日文等）：Enter/Esc 归 IME 确认/取消候选，不触发查找导航或
    // 关闭；Esc 也不得冒泡给全局处理器（避免组合态取消候选同时退出禅模式）。
    // 遮挡式模态打开时例外：Esc 必须冒泡给模态自己关闭。
    if (e.isComposing || e.keyCode === 229) {
      if (e.key === "Escape" && !isOpenModalBlocking()) e.stopPropagation();
      return;
    }
    // 复用 CM 的 search-panel scope（F3/Mod-g 查找导航等），与默认面板一致；
    // Escape 由 view.dom 捕获阶段统一处理（面板/内容区焦点都能先关面板）。
    if (runScopeHandlers(this.view, e, "search-panel")) {
      e.preventDefault();
      return;
    }
    if (e.key !== "Enter") return;
    if (e.target === this.searchInput) {
      e.preventDefault();
      if (e.shiftKey) this.findPrev();
      else this.findNext();
    } else if (e.target === this.replaceInput) {
      e.preventDefault();
      this.replaceCurrent();
    }
  };

  private close = (): void => {
    rememberClosedQuery(this.view);
    closeSearchPanel(this.view);
    // closeSearchPanel 仅在焦点位于面板内时回焦编辑器；从外部触发也保证回焦
    this.view.focus();
  };

  /** 查询无效（空搜索 / 非法正则）时不调用 CM 命令：其内部会回退 openSearchPanel 并按选区重播种 */
  private isQueryExecutable(): boolean {
    return this.query.search.length > 0 && this.query.valid;
  }

  private findNext = (): void => {
    if (isOpenModalBlocking()) return;
    if (!this.isQueryExecutable()) return;
    findNext(this.view);
  };

  private findPrev = (): void => {
    if (isOpenModalBlocking()) return;
    if (!this.isQueryExecutable()) return;
    findPrevious(this.view);
  };

  private selectAllMatches = (): void => {
    if (isOpenModalBlocking()) return;
    if (!this.isQueryExecutable()) return;
    selectMatches(this.view);
  };

  private replaceCurrent = (): void => {
    if (isOpenModalBlocking()) return;
    if (!this.isQueryExecutable()) return;
    replaceNext(this.view);
  };

  private commit = (): void => {
    const previous = this.query;
    const next = new SearchQuery({
      search: this.searchInput.value,
      caseSensitive: this.flags[0].input.checked,
      regexp: this.flags[1].input.checked,
      wholeWord: this.flags[2].input.checked,
      replace: this.replaceInput.value,
      literal: previous.literal,
      test: previous.test,
    });
    if (!querySpecChanged(previous, next)) return;
    const matchingChanged = !sameMatchFields(previous, next);
    this.query = next;
    this.view.dispatch({ effects: setSearchQuery.of(next) });
    this.clearNotice();
    this.renderHint();
    // 只改替换串不影响匹配集合：不清空计数、不重扫全文
    if (matchingChanged) this.invalidateMatches();
  };

  private replaceAllMatches = (): void => {
    if (isOpenModalBlocking()) return;
    const query = this.query;
    if (!query.search) {
      this.clearNotice();
      this.renderHint();
      return;
    }
    if (this.isInvalidRegex()) {
      this.clearNotice();
      this.renderHint();
      this.searchInput.focus();
      return;
    }
    const collected =
      this.matches !== null
        ? { matches: this.matches, truncated: this.matchesTruncated }
        : this.collectMatches(this.view.state);
    // 与 CM replaceAll 的口径一致：只统计 precise 匹配（非 precise 不会写入文档）
    const preciseTotal = collected.matches.reduce(
      (n, m) => n + (m.precise ? 1 : 0),
      0,
    );
    const changed = replaceAll(this.view);
    if (!changed) {
      this.showNotice("未找到可替换内容");
      return;
    }
    const label = collected.truncated ? `${preciseTotal}+` : String(preciseTotal);
    this.showNotice(`已替换 ${label} 处`);
  };

  private clearNotice(): void {
    if (this.noticeTimer) clearTimeout(this.noticeTimer);
    this.noticeTimer = null;
    this.noticeText = null;
  }

  private showNotice(text: string): void {
    this.clearNotice();
    this.noticeText = text;
    this.noticeTimer = setTimeout(() => {
      this.noticeTimer = null;
      this.noticeText = null;
      this.renderHint();
    }, NOTICE_TIMEOUT_MS);
    this.renderHint();
  }

  private setQuery(next: SearchQuery): void {
    this.query = next;
    this.syncControls();
    this.syncFlagVisuals();
  }

  private syncControls(): void {
    const q = this.query;
    if (this.searchInput.value !== q.search) this.searchInput.value = q.search;
    if (this.replaceInput.value !== q.replace) this.replaceInput.value = q.replace;
    this.flags[0].input.checked = q.caseSensitive;
    this.flags[1].input.checked = q.regexp;
    this.flags[2].input.checked = q.wholeWord;
  }

  private syncFlag(flag: { label: HTMLLabelElement; input: HTMLInputElement }): void {
    flag.label.classList.toggle("cm-search-flag-on", flag.input.checked);
  }

  private syncFlagVisuals(): void {
    for (const flag of this.flags) this.syncFlag(flag);
  }

  private isInvalidRegex(): boolean {
    return this.query.search.length > 0 && !this.query.valid;
  }

  private renderHint(): void {
    if (this.isInvalidRegex()) {
      this.hintEl.textContent = "正则表达式无效，请检查括号或转义符号";
      this.hintEl.classList.add("cm-search-hint-error");
      this.hintEl.style.display = "block";
      this.searchInput.setAttribute("aria-invalid", "true");
      return;
    }
    this.searchInput.removeAttribute("aria-invalid");
    if (this.noticeText) {
      this.hintEl.textContent = this.noticeText;
      this.hintEl.classList.remove("cm-search-hint-error");
      this.hintEl.style.display = "block";
      return;
    }
    this.hintEl.textContent = "";
    this.hintEl.classList.remove("cm-search-hint-error");
    this.hintEl.style.display = "none";
  }

  private invalidateMatches(): void {
    this.matches = null;
    this.matchesTruncated = false;
    this.renderCount();
    this.scheduleCount();
  }

  private scheduleCount(): void {
    if (this.pendingCount) clearTimeout(this.pendingCount);
    this.pendingCount = setTimeout(() => {
      this.pendingCount = null;
      if (this.disposed) return;
      const { matches, truncated } = this.collectMatches(this.view.state);
      this.matches = matches;
      this.matchesTruncated = truncated;
      this.renderCount();
    }, COUNT_DEBOUNCE_MS);
  }

  private collectMatches(state: EditorState): {
    matches: MatchRange[];
    truncated: boolean;
  } {
    const matches: MatchRange[] = [];
    if (!this.query.search || this.isInvalidRegex()) {
      return { matches, truncated: false };
    }
    const cursor = this.query.getCursor(state);
    for (let next = cursor.next(); !next.done; next = cursor.next()) {
      // 达到上限后再发现第 MAX_MATCHES+1 个匹配才标记截断，恰好 9999 个不误报「+」
      if (matches.length >= MAX_MATCHES) {
        return { matches, truncated: true };
      }
      const precise = (next.value as { precise?: boolean }).precise !== false;
      matches.push({ from: next.value.from, to: next.value.to, precise });
    }
    return { matches, truncated: false };
  }

  private renderCount(): void {
    if (!this.query.search || this.isInvalidRegex()) {
      this.countEl.textContent = "";
      return;
    }
    if (this.matches === null) {
      this.countEl.textContent = "…";
      return;
    }
    const total = this.matches.length;
    if (total === 0) {
      this.countEl.textContent = "无结果";
      return;
    }
    const totalLabel = this.matchesTruncated ? `${total}+` : String(total);
    const sel = this.view.state.selection.main;
    const index = this.matches.findIndex((m) => m.from === sel.from && m.to === sel.to);
    this.countEl.textContent =
      index >= 0 ? `${index + 1}/${totalLabel}` : `${totalLabel} 处`;
  }

  private animateIn(): void {
    const win = this.dom.ownerDocument.defaultView;
    const reduceMotion =
      typeof win?.matchMedia === "function" &&
      win.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduceMotion) return;
    if (typeof this.dom.animate !== "function") return;
    this.dom.animate(
      [
        { opacity: 0, transform: "translateY(-4px)" },
        { opacity: 1, transform: "translateY(0)" },
      ],
      { duration: 140, easing: "cubic-bezier(0.2, 0.7, 0.2, 1)" },
    );
  }
}

/**
 * 供 search({ createPanel }) 使用的构造函数。
 * 注意：CM 的 showPanel 登记的是其内部未导出的 createSearchPanel 包装函数，
 * getPanel 无法用本函数引用检索到面板，应用侧统一经 activePanels 获取实例。
 */
export function createSourceSearchPanel(view: EditorView): SourceSearchPanel {
  return new SourceSearchPanel(view);
}

/** 面板关闭时保存的查询（Ctrl+F 开关 / Esc / 关闭按钮共用），重开时恢复，避免选区重播种丢失替换串 */
const closedQuery = new WeakMap<EditorView, SearchQuery>();

/**
 * 关闭面板前记住查找/替换词：Ctrl/Cmd+F 开关、Esc 与关闭按钮是同一套语义——
 * 重开（Ctrl+F / Ctrl+R / 关闭按钮后重开）都能恢复，不被非空选区重播种覆盖。
 */
function rememberClosedQuery(view: EditorView): void {
  const query = getSearchQuery(view.state);
  if (query.search || query.replace) closedQuery.set(view, query);
  else closedQuery.delete(view);
}

/**
 * 打开源码模式查找面板；opts.replace 为真时展开替换行。
 * - 首次打开借 CM openSearchPanel 按选区初始化查询并挂载面板；面板已打开时不再调用
 *   它（避免按当前选区重播种并丢失 replace），只负责聚焦；
 * - 若面板上一次关闭（Ctrl/Cmd+F 开关、Esc 或关闭按钮）留下了查询记录，这里先恢复
 *   查找/替换词再聚焦：无论从 Ctrl+F、Ctrl+R 还是 F3 兜底重开，都不会被非空选区重播种覆盖；
 * - 遮挡式模态打开时直接让位（CodeMirror keymap / 面板内 keydown 不经过 window 全局守卫）；
 * - Ctrl+R 展开替换行；若已有查找词直接聚焦替换框，否则聚焦查找框；
 *   焦点已在替换框中（重复按 Ctrl+R / CM keymap 与全局快捷键双触发）时不重置选区。
 */
export function openSourceModeSearch(
  view: EditorView,
  opts: { replace?: boolean } = {},
): void {
  if (isOpenModalBlocking()) return;
  const saved = closedQuery.get(view);
  const wasOpen = searchPanelOpen(view.state);
  // 面板已打开时一律不再调 CM 的 openSearchPanel：它在「焦点不在查找框」时会用
  // 当前选区重新播种查询（defaultQuery 不保留 replace，还会把选区文字覆盖查找词）。
  // 仅在首次打开时借它挂载面板并按选区初始化查询。
  if (!wasOpen) {
    openSearchPanel(view);
  }
  const panel = activePanels.get(view) ?? null;
  if (!panel) return;
  if (saved) {
    closedQuery.delete(view);
    if (saved.search || saved.replace) {
      view.dispatch({ effects: setSearchQuery.of(saved) });
    }
  }
  if (opts.replace) {
    panel.expandReplace();
    if (panel.isReplaceFocused()) return;
    if (getSearchQuery(view.state).search) {
      panel.focusReplace();
      return;
    }
    if (!panel.isSearchFocused()) panel.focusSearch();
    return;
  }
  panel.focusSearch();
}

/** 当前编辑器的源码查找面板是否打开（供 App / 全局快捷键路由查询） */
export function isSourceModeSearchOpen(view: EditorView): boolean {
  return searchPanelOpen(view.state);
}

/**
 * 关闭已打开的源码查找面板：记忆查询/替换词并回焦编辑器。
 * 遮挡式模态让位或无面板时返回 false；成功关闭返回 true。
 * 供禅模式 window Esc（焦点可能在 view.dom 外）与 Ctrl/Cmd+F 开关共用。
 */
export function closeSourceModeSearch(view: EditorView): boolean {
  if (isOpenModalBlocking()) return false;
  if (!searchPanelOpen(view.state)) return false;
  rememberClosedQuery(view);
  closeSearchPanel(view);
  view.focus();
  return true;
}

/**
 * 源码模式 Ctrl/Cmd+F 的开关入口：面板已打开则记住查询/替换词后关闭并回焦编辑器；
 * 未打开则经 openSourceModeSearch 打开（有开关关闭留下的记录时恢复后聚焦查找框）。
 */
export function toggleSourceModeSearch(view: EditorView): void {
  if (isOpenModalBlocking()) return;
  if (searchPanelOpen(view.state)) {
    closeSourceModeSearch(view);
    return;
  }
  openSourceModeSearch(view, { replace: false });
}
