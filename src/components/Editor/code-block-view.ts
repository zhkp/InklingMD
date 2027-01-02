import { EditorView, lineNumbers, drawSelection, keymap, highlightActiveLine, highlightSpecialChars } from "@codemirror/view";
import type { ViewUpdate } from "@codemirror/view";
import { EditorState, Compartment } from "@codemirror/state";
import { LanguageDescription, LanguageSupport, StreamLanguage, bracketMatching, indentOnInput } from "@codemirror/language";
import { indentWithTab } from "@codemirror/commands";
import { codeThemeExt, sharedCodeMirrorBaseTheme as baseTheme } from "../../lib/codemirror-shared";
import type { NodeView } from "@milkdown/kit/prose/view";
import { TextSelection } from "@milkdown/kit/prose/state";
import { exitCode } from "@milkdown/kit/prose/commands";
import { undo, redo } from "@milkdown/kit/prose/history";
import { $view } from "@milkdown/kit/utils";
import { codeBlockSchema } from "@milkdown/kit/preset/commonmark";
import type { Node } from "@milkdown/kit/prose/model";
import type { EditorView as PMView } from "@milkdown/kit/prose/view";
import { createMermaidView } from "./mermaid-view";
import { useSettings, type CodeBlockTheme } from "../../store/settings";
import { createSvgIcon } from "../icon-dom";
import { copyPlainText } from "../../lib/clipboard";
import { useUI } from "../../store/ui";

/** #473 代码块复制按钮状态机计时（单测直接引用） */
export const CODE_BLOCK_COPY_TIMINGS = {
  copiedMs: 1200,
  failedMs: 2000,
} as const;

/**
 * 代码块支持的语言列表。
 * 常用语言用独立包（动态 import），其余用 legacy-modes（StreamLanguage）。
 * 未匹配的语言退化为纯文本。
 */
const codeLanguages: LanguageDescription[] = [
  LanguageDescription.of({ name: "javascript", alias: ["js", "jsx", "mjs", "cjs"], load: async () => (await import("@codemirror/lang-javascript")).javascript({ jsx: true }) }),
  LanguageDescription.of({ name: "typescript", alias: ["ts", "tsx", "mts", "cts"], load: async () => (await import("@codemirror/lang-javascript")).javascript({ typescript: true, jsx: true }) }),
  LanguageDescription.of({ name: "python", alias: ["py", "python3"], load: async () => (await import("@codemirror/lang-python")).python() }),
  LanguageDescription.of({ name: "rust", alias: ["rs"], load: async () => (await import("@codemirror/lang-rust")).rust() }),
  LanguageDescription.of({ name: "cpp", alias: ["c", "c++", "h", "hpp", "cc", "cxx"], load: async () => (await import("@codemirror/lang-cpp")).cpp() }),
  LanguageDescription.of({ name: "java", alias: [], load: async () => (await import("@codemirror/lang-java")).java() }),
  LanguageDescription.of({ name: "html", alias: ["htm"], load: async () => (await import("@codemirror/lang-html")).html() }),
  LanguageDescription.of({ name: "css", alias: ["scss"], load: async () => (await import("@codemirror/lang-css")).css() }),
  LanguageDescription.of({ name: "json", alias: [], load: async () => (await import("@codemirror/lang-json")).json() }),
  LanguageDescription.of({ name: "sql", alias: [], load: async () => (await import("@codemirror/lang-sql")).sql() }),
  LanguageDescription.of({ name: "markdown", alias: ["md"], load: async () => (await import("@codemirror/lang-markdown")).markdown() }),
  LanguageDescription.of({ name: "xml", alias: [], load: async () => (await import("@codemirror/lang-xml")).xml() }),
  LanguageDescription.of({ name: "yaml", alias: ["yml"], load: async () => (await import("@codemirror/lang-yaml")).yaml() }),
  // legacy-modes 提供的额外语言
  LanguageDescription.of({ name: "go", alias: ["golang"], load: async () => new LanguageSupport(StreamLanguage.define((await import("@codemirror/legacy-modes/mode/go")).go)) }),
  LanguageDescription.of({ name: "ruby", alias: ["rb"], load: async () => new LanguageSupport(StreamLanguage.define((await import("@codemirror/legacy-modes/mode/ruby")).ruby)) }),
  LanguageDescription.of({ name: "shell", alias: ["sh", "bash", "zsh"], load: async () => new LanguageSupport(StreamLanguage.define((await import("@codemirror/legacy-modes/mode/shell")).shell)) }),
  LanguageDescription.of({ name: "dockerfile", alias: [], load: async () => new LanguageSupport(StreamLanguage.define((await import("@codemirror/legacy-modes/mode/dockerfile")).dockerFile)) }),
  LanguageDescription.of({ name: "diff", alias: [], load: async () => new LanguageSupport(StreamLanguage.define((await import("@codemirror/legacy-modes/mode/diff")).diff)) }),
  LanguageDescription.of({ name: "toml", alias: [], load: async () => new LanguageSupport(StreamLanguage.define((await import("@codemirror/legacy-modes/mode/toml")).toml)) }),
];

/** 纯文本（无高亮）的常见围栏别名：显示层统一归一为 text，节点属性仍保留原文。 */
const TEXT_LANGUAGE_ALIASES = new Set(["txt", "plaintext", "plain"]);

/** 常用语言置顶顺序（issue #502 下拉面板分组）；未列出的语言按字母序归入「其他语言」。 */
const COMMON_LANGUAGE_ORDER = [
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
] as const;

interface LangChoice {
  value: string;
  hint: string;
  selected: boolean;
}

/**
 * 解析围栏语言别名 → 规范语言名（issue #502）。
 * - 空语言 / text 及其常见别名 → "text"
 * - 已登记语言的名称或别名（忽略大小写与首尾空白）→ 规范名（如 js → javascript）
 * - 未登记语言 → 原样返回（trim 后），绝不回退成 text
 */
export function resolveCodeBlockLanguage(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "text";
  const lower = trimmed.toLowerCase();
  if (lower === "text" || TEXT_LANGUAGE_ALIASES.has(lower)) return "text";
  const desc = codeLanguages.find((l) => l.name === lower || l.alias.includes(lower));
  return desc ? desc.name : trimmed;
}

/** 面板选项右侧的别名提示：LanguageDescription.alias 含规范名自身，展示时剔除 */
function languageAliasHint(desc: LanguageDescription): string {
  return desc.alias.filter((a) => a !== desc.name).join(" · ");
}

/** 根据语言名查找并加载 LanguageSupport */
function loadLanguage(name: string): Promise<LanguageSupport | undefined> {
  const resolved = resolveCodeBlockLanguage(name);
  const desc = codeLanguages.find((l) => l.name === resolved);
  if (!desc) return Promise.resolve(undefined);
  return desc.load();
}

/**
 * 语言加载器入口。抽成可替换对象是为给测试一个接缝：issue #173 的竞态单测
 * 需要精确控制不同语言的 resolve 顺序（A 迟到于 B），真实动态 import 无法
 * 保证顺序。生产路径恒指向 loadLanguage。
 */
export const codeLanguageLoader = {
  load(name: string): Promise<LanguageSupport | undefined> {
    return loadLanguage(name);
  },
};

/** 计算旧/新文本的最小变更区间，用于精准同步 */
function computeChange(oldVal: string, newVal: string) {
  if (oldVal === newVal) return null;
  let start = 0;
  let oldEnd = oldVal.length;
  let newEnd = newVal.length;
  while (start < oldEnd && oldVal.charCodeAt(start) === newVal.charCodeAt(start)) ++start;
  while (oldEnd > start && newEnd > start && oldVal.charCodeAt(oldEnd - 1) === newVal.charCodeAt(newEnd - 1)) {
    oldEnd--;
    newEnd--;
  }
  return { from: start, to: oldEnd, text: newVal.slice(start, newEnd) };
}

/**
 * 代码块的 ProseMirror NodeView：内嵌 CodeMirror 6 编辑器，
 * 提供语法高亮、行号、语言切换，并把编辑同步回 ProseMirror 文档。
 *
 * 性能：CodeMirror 实例延迟到代码块进入视口时才创建（IntersectionObserver），
 * 大量代码块文档下避免一次性初始化上百个编辑器实例。
 */
export class CodeBlockNodeView implements NodeView {
  dom: HTMLElement;
  cm: EditorView | null = null;
  private node: Node;
  private view: PMView;
  private getPos: () => number | undefined;
  private langConf = new Compartment();
  private readOnlyConf = new Compartment();
  private themeConf = new Compartment();
  private updating = false;
  private languageName = "";
  /**
   * 语言加载请求序号（issue #173）：updateLanguage 每次发起新请求自增。
   * resolve 时若序号已不是最新，说明期间又切换过语言，结果过期，直接丢弃。
   */
  private langLoadSeq = 0;
  private currentTheme: CodeBlockTheme;
  private unsub: () => void;
  private io: IntersectionObserver | null = null;
  private cmHost: HTMLElement;
  /** #502 语言选择器触发器（自定义 listbox，显示规范名 + 原始别名小标） */
  private langTrigger: HTMLButtonElement;
  private langLabel!: HTMLSpanElement;
  private langAlias!: HTMLSpanElement;
  private langMenu: HTMLDivElement | null = null;
  private langMenuId: string;
  /** 节点当前原始 language 属性（可能为别名，显示层不改写它） */
  private nodeLanguage: string;
  /** #473 一键复制按钮（内容源始终是 ProseMirror 节点，不依赖 CodeMirror 是否已挂载） */
  private copyButton: HTMLButtonElement;
  private copyLive: HTMLSpanElement;
  private copyState: "idle" | "copied" | "failed" = "idle";
  private copyTimer: number | null = null;
  /** 复制请求序号：连点时只认最后一次结果，卸载后忽略在途结果 */
  private copySeq = 0;
  private destroyed = false;
  // 懒挂载占位（v2.3.4）：CodeMirror 创建前用纯文本 <pre> 占位，
  // 与 CM 同字体/行高/最大高度（见 App.css .code-block-placeholder），
  // 挂载前后高度差接近 0——此前挂载前 cmHost 为空（高度≈0），
  // 挂载后撑开数百 px，打开大文档时首屏逐块挂载产生连续布局跳变（窗口抖动）
  private placeholder: HTMLPreElement;

  // ---- #212 懒挂载批次化（静态共享） ----
  // IO 回调常在快速滚动中成批触发（rootMargin 200px 预载窗口一帧内进入
  // 多个代码块），同帧连续 initCodeMirror（每个 10~20ms，trace 实测 6 批
  // 共 119ms）造成 25~75ms 滚动帧尖刺。改为入队 + drainer：滚动进行中
  //（250ms 内有 scroll 事件）让位，停歇后每帧最多挂载 1 个实例，把批量
  // 挂载成本摊到停歇后的多帧（占位 <pre> 等高，视觉无跳变）。
  /** 待挂载队列 */
  private static mountQueue: CodeBlockNodeView[] = [];
  /** 消费循环是否在途（一个循环逐帧消化整个队列） */
  private static drainScheduled = false;
  /** 最近一次滚动时间（document capture 监听，所有滚动容器可见） */
  private static lastScrollAt = 0;
  private static scrollMarkInstalled = false;
  /** #502：同一时间只允许一个语言面板打开（沿用 #184 图片右键菜单单例约定） */
  private static activeLangMenuOwner: CodeBlockNodeView | null = null;
  private static langMenuSeq = 0;

  private static ensureScrollMark(): void {
    if (CodeBlockNodeView.scrollMarkInstalled) return;
    CodeBlockNodeView.scrollMarkInstalled = true;
    // scroll 不冒泡但可被捕获：capture 监听接住任意容器的滚动事件
    document.addEventListener(
      "scroll",
      () => {
        CodeBlockNodeView.lastScrollAt = performance.now();
      },
      { passive: true, capture: true },
    );
  }

  /** 启动（或复用在途的）队列消费循环 */
  private static scheduleMountDrain(): void {
    if (CodeBlockNodeView.drainScheduled) return;
    CodeBlockNodeView.drainScheduled = true;
    CodeBlockNodeView.pumpMountQueue();
  }

  private static pumpMountQueue(): void {
    const queue = CodeBlockNodeView.mountQueue;
    if (queue.length === 0) {
      CodeBlockNodeView.drainScheduled = false;
      return;
    }
    // 滚动进行中让位（同 mermaid-view 空闲预渲染的让位策略）
    if (performance.now() - CodeBlockNodeView.lastScrollAt < 250) {
      setTimeout(() => CodeBlockNodeView.pumpMountQueue(), 100);
      return;
    }
    const item = queue.shift();
    // 队列等待期间节点可能已被移除（编辑/切文档）： isConnected 守卫跳过
    if (item && item.dom.isConnected && !item.cm) item.initCodeMirror();
    if (queue.length > 0) {
      requestAnimationFrame(() => CodeBlockNodeView.pumpMountQueue());
    } else {
      CodeBlockNodeView.drainScheduled = false;
    }
  }

  /**
   * @internal 测试接缝：同步清空挂载队列（绕过 rAF/滚动让位调度，也不做
   * isConnected 守卫——单测直接构造 NodeView 时 dom 未经过 PM 挂载流程）。
   * 生产代码不得调用——真实挂载必须走 scheduleMountDrain 的批次调度，
   * 其 isConnected 守卫用于跳过等待期间已被移除的节点。
   */
  static flushMountQueueForTests(): void {
    const queue = CodeBlockNodeView.mountQueue;
    while (queue.length > 0) {
      const item = queue.shift()!;
      if (!item.cm) item.initCodeMirror();
    }
  }

  /** @internal 测试接缝：清空队列并复位调度状态（用例间隔离） */
  static resetMountQueueForTests(): void {
    CodeBlockNodeView.mountQueue.length = 0;
    CodeBlockNodeView.drainScheduled = false;
  }

  constructor(node: Node, view: PMView, getPos: () => number | undefined) {
    this.node = node;
    this.nodeLanguage = node.attrs.language ?? "";
    this.langMenuId = `code-block-lang-menu-${++CodeBlockNodeView.langMenuSeq}`;
    this.view = view;
    this.getPos = getPos;
    this.currentTheme = useSettings.getState().codeBlockTheme;

    this.dom = document.createElement("div");
    this.dom.className = "code-block";
    this.dom.dataset.codeTheme = this.currentTheme;

    // 顶部工具栏：语言选择
    const toolbar = document.createElement("div");
    toolbar.className = "code-block-toolbar";
    this.langTrigger = this.buildLangTrigger();
    this.syncLangTrigger();
    toolbar.appendChild(this.langTrigger);
    this.copyButton = this.buildCopyButton();
    this.copyLive = document.createElement("span");
    this.copyLive.className = "code-block-copy-live";
    this.copyLive.setAttribute("role", "status");
    this.copyLive.setAttribute("aria-live", "polite");
    toolbar.appendChild(this.copyButton);
    toolbar.appendChild(this.copyLive);
    this.dom.appendChild(toolbar);

    // CodeMirror 宿主
    this.cmHost = document.createElement("div");
    this.cmHost.className = "code-block-cm";
    this.dom.appendChild(this.cmHost);

    // 纯文本占位：保证未挂载时高度即接近最终高度
    this.placeholder = document.createElement("pre");
    this.placeholder.className = "code-block-placeholder";
    this.placeholder.textContent = node.textContent;
    this.cmHost.appendChild(this.placeholder);

    // 视口懒挂载：先尝试同步创建（若已在视口或 IO 不可用），
    // 否则注册 IntersectionObserver，进入视口时入队由 drainer 批次挂载。
    if (typeof IntersectionObserver === "undefined") {
      this.initCodeMirror();
    } else {
      this.io = new IntersectionObserver(
        (entries) => {
          for (const e of entries) {
            if (e.isIntersecting && !this.cm) {
              this.io?.disconnect();
              this.io = null;
              // #212：只入队不立即挂载，见类头「懒挂载批次化」注释
              CodeBlockNodeView.ensureScrollMark();
              CodeBlockNodeView.mountQueue.push(this);
              CodeBlockNodeView.scheduleMountDrain();
            }
          }
        },
        { rootMargin: "200px" },
      );
      this.io.observe(this.dom);
    }

    // 监听代码块主题切换，实时重配 CodeMirror 主题（实例未创建时仅记录，创建时生效）
    this.unsub = useSettings.subscribe((s) => {
      if (s.codeBlockTheme === this.currentTheme) return;
      this.currentTheme = s.codeBlockTheme;
      this.dom.dataset.codeTheme = s.codeBlockTheme;
      if (this.cm) {
        this.cm.dispatch({
          effects: this.themeConf.reconfigure(codeThemeExt(s.codeBlockTheme)),
        });
      }
    });
  }

  /** 创建 CodeMirror 实例并同步当前节点内容/语言 */
  private initCodeMirror() {
    if (this.cm) return;
    this.cm = new EditorView({
      doc: this.node.textContent,
      extensions: [
        this.themeConf.of(codeThemeExt(this.currentTheme)),
        this.readOnlyConf.of(EditorState.readOnly.of(!this.view.editable)),
        lineNumbers(),
        drawSelection(),
        highlightSpecialChars(),
        highlightActiveLine(),
        bracketMatching(),
        indentOnInput(),
        keymap.of(this.buildKeymap()),
        this.langConf.of([]),
        baseTheme,
        EditorView.updateListener.of((u) => this.forwardUpdate(u)),
      ],
    });
    this.cmHost.appendChild(this.cm.dom);
    // 高度已由 CM 精确接管，移除占位
    this.placeholder.remove();
    this.updateLanguage(this.node.attrs.language ?? "");
  }

  /** 构建工具栏复制按钮（图标 + 无障碍 live 区在外部；24×24 ghost 按钮） */
  private buildCopyButton(): HTMLButtonElement {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "code-block-copy";
    btn.dataset.copyState = "idle";
    btn.title = "复制代码";
    btn.setAttribute("aria-label", "复制代码");
    const icons = document.createElement("span");
    icons.className = "code-block-copy-icons";
    icons.setAttribute("aria-hidden", "true");
    const copyIcon = document.createElement("span");
    copyIcon.className = "code-block-copy-icon code-block-copy-icon--copy";
    copyIcon.appendChild(createSvgIcon("copy", 14));
    const checkIcon = document.createElement("span");
    checkIcon.className = "code-block-copy-icon code-block-copy-icon--check";
    checkIcon.appendChild(createSvgIcon("check", 14));
    icons.appendChild(copyIcon);
    icons.appendChild(checkIcon);
    btn.appendChild(icons);
    btn.addEventListener("click", this.handleCopyClick);
    this.syncCopyDisabled(btn);
    return btn;
  }

  /** 空代码块：aria-disabled="true"（不写空串、不出现「已复制」） */
  private syncCopyDisabled(btn: HTMLButtonElement = this.copyButton): void {
    if (!this.node.textContent) btn.setAttribute("aria-disabled", "true");
    else btn.removeAttribute("aria-disabled");
  }

  /** 点击复制：内容永远取自 ProseMirror 节点（含 CM 未挂载 / 只读 / 分屏第二实例） */
  private handleCopyClick = () => {
    const text = this.node.textContent;
    if (!text) return;
    const seq = ++this.copySeq;
    void copyPlainText(text).then((ok) => {
      if (this.destroyed || seq !== this.copySeq) return;
      if (ok) {
        this.setCopyState("copied");
        return;
      }
      this.setCopyState("failed");
      useUI.getState().showNotice("复制失败，请手动选择代码复制");
    });
  };

  private setCopyState(state: "idle" | "copied" | "failed"): void {
    if (this.copyTimer != null) {
      window.clearTimeout(this.copyTimer);
      this.copyTimer = null;
    }
    this.copyState = state;
    this.copyButton.dataset.copyState = state;
    if (state === "idle") {
      this.copyButton.title = "复制代码";
      this.copyLive.textContent = "";
      return;
    }
    if (state === "copied") {
      this.copyButton.title = "已复制";
      this.copyLive.textContent = "已复制";
      this.copyTimer = window.setTimeout(() => {
        this.copyTimer = null;
        if (!this.destroyed && this.copyState === "copied") this.setCopyState("idle");
      }, CODE_BLOCK_COPY_TIMINGS.copiedMs);
      return;
    }
    this.copyButton.title = "复制失败";
    // 失败反馈由 showNotice（role="status"）播报；live 区留空避免读屏连续播报两条
    this.copyLive.textContent = "";
    this.copyTimer = window.setTimeout(() => {
      this.copyTimer = null;
      if (!this.destroyed && this.copyState === "failed") this.setCopyState("idle");
    }, CODE_BLOCK_COPY_TIMINGS.failedMs);
  }

  /** 构建语言选择触发器（issue #502：自定义 listbox，替代原生 select 的别名失配与系统色面板） */
  private buildLangTrigger(): HTMLButtonElement {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "code-block-lang";
    btn.setAttribute("aria-haspopup", "listbox");
    btn.setAttribute("aria-expanded", "false");
    this.langLabel = document.createElement("span");
    this.langLabel.className = "code-block-lang-label";
    this.langAlias = document.createElement("span");
    this.langAlias.className = "code-block-lang-alias";
    const caret = document.createElement("span");
    caret.className = "code-block-lang-caret";
    caret.setAttribute("aria-hidden", "true");
    caret.appendChild(createSvgIcon("chevronDown", 12));
    btn.append(this.langLabel, this.langAlias, caret);
    btn.addEventListener("click", this.handleLangTriggerClick);
    btn.addEventListener("keydown", this.handleLangTriggerKeyDown);
    return btn;
  }

  /**
   * 把节点原始 language 同步到触发器显示（issue #502）。
   * 显示规范语言名（如 js → javascript），原始别名作为小标/title 提示；
   * 仅同步显示，不 dispatch 任何文档变更，保留源码围栏原样。
   */
  private syncLangTrigger(): void {
    const raw = this.nodeLanguage;
    const trimmedRaw = raw.trim();
    const resolved = resolveCodeBlockLanguage(raw);
    const known = resolved === "text" || codeLanguages.some((l) => l.name === resolved);
    const lowerRaw = trimmedRaw.toLowerCase();
    const alias = known && trimmedRaw !== "" && lowerRaw !== resolved ? trimmedRaw : "";
    this.langLabel.textContent = resolved;
    this.langAlias.textContent = alias;
    let label = `代码语言：${resolved}`;
    if (alias) label += `（原始围栏：${alias}）`;
    else if (!known) label += "（未内置高亮，保留原样）";
    else if (resolved === "text") label += "（纯文本）";
    this.langTrigger.title = label;
    this.langTrigger.setAttribute("aria-label", label);
  }

  private handleLangTriggerClick = () => {
    if (this.langMenu) {
      this.closeLangMenu(true);
      return;
    }
    this.openLangMenu("selected");
  };

  private handleLangTriggerKeyDown = (e: KeyboardEvent) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      // 菜单已打开时交给 document 上的菜单键盘处理（焦点可能因点击面板空白处落在 body）
      if (this.langMenu) return;
      e.preventDefault();
      e.stopPropagation();
      this.openLangMenu(e.key === "ArrowDown" ? "selected" : "last");
    } else if (e.key === "Escape" && this.langMenu) {
      e.preventDefault();
      e.stopPropagation();
      this.closeLangMenu(true);
    }
  };

  /** 构建下拉分组：当前未知语言（如有）→ 常用语言（text 置顶 + 常用度顺序）→ 其他语言（字母序） */
  private buildLangGroups(): { label: string; choices: LangChoice[] }[] {
    const current = resolveCodeBlockLanguage(this.nodeLanguage);
    const raw = this.nodeLanguage.trim();
    const known = current === "text" || codeLanguages.some((l) => l.name === current);
    const groups: { label: string; choices: LangChoice[] }[] = [];
    if (raw !== "" && !known) {
      groups.push({
        label: "当前语言",
        choices: [{ value: raw, hint: "未内置高亮", selected: true }],
      });
    }
    const commonNames = new Set<string>(COMMON_LANGUAGE_ORDER);
    const commonChoices: LangChoice[] = [
      { value: "text", hint: "纯文本", selected: current === "text" },
    ];
    for (const name of COMMON_LANGUAGE_ORDER) {
      const desc = codeLanguages.find((l) => l.name === name);
      if (!desc) continue;
      commonChoices.push({
        value: desc.name,
        hint: languageAliasHint(desc),
        selected: current === desc.name,
      });
    }
    groups.push({ label: "常用语言", choices: commonChoices });
    const otherChoices = codeLanguages
      .filter((l) => !commonNames.has(l.name))
      .map((desc) => ({
        value: desc.name,
        hint: languageAliasHint(desc),
        selected: current === desc.name,
      }))
      .sort((a, b) => (a.value < b.value ? -1 : a.value > b.value ? 1 : 0));
    if (otherChoices.length > 0) {
      groups.push({ label: "其他语言", choices: otherChoices });
    }
    return groups;
  }

  private buildLangGroup(label: string, choices: LangChoice[]): HTMLDivElement {
    const group = document.createElement("div");
    group.className = "code-block-lang-group";
    group.setAttribute("role", "group");
    group.setAttribute("aria-label", label);
    const heading = document.createElement("div");
    heading.className = "code-block-lang-group-label";
    heading.setAttribute("aria-hidden", "true");
    heading.textContent = label;
    group.appendChild(heading);
    for (const choice of choices) {
      const option = document.createElement("button");
      option.type = "button";
      option.className = "code-block-lang-option";
      option.setAttribute("role", "option");
      option.setAttribute("aria-selected", choice.selected ? "true" : "false");
      option.dataset.langOption = choice.value;
      option.tabIndex = -1;
      const name = document.createElement("span");
      name.className = "code-block-lang-option-name";
      name.textContent = choice.value;
      const meta = document.createElement("span");
      meta.className = "code-block-lang-option-meta";
      const hint = document.createElement("span");
      hint.className = "code-block-lang-option-hint";
      hint.textContent = choice.hint;
      const check = document.createElement("span");
      check.className = "code-block-lang-option-check";
      check.setAttribute("aria-hidden", "true");
      if (choice.selected) check.appendChild(createSvgIcon("check", 13));
      meta.append(hint, check);
      option.append(name, meta);
      option.addEventListener("click", () => this.selectLanguage(choice.value));
      group.appendChild(option);
    }
    return group;
  }

  /** 打开语言面板（挂到 body 并 fixed 定位，避免被代码块/编辑区 overflow 裁切） */
  private openLangMenu(focusTarget: "selected" | "last"): void {
    if (this.langMenu || this.destroyed) return;
    const owner = CodeBlockNodeView.activeLangMenuOwner;
    if (owner && owner !== this) owner.closeLangMenu(false);
    const menu = document.createElement("div");
    menu.className = "code-block-lang-menu";
    menu.id = this.langMenuId;
    menu.setAttribute("role", "listbox");
    menu.setAttribute("aria-label", "选择代码语言");
    // Windows 标题栏命中区据此识别浮层（同 #184 图片右键菜单 / #188 菜单系统）
    menu.setAttribute("data-titlebar-overlay", "");
    for (const group of this.buildLangGroups()) {
      menu.appendChild(this.buildLangGroup(group.label, group.choices));
    }
    document.body.appendChild(menu);
    this.langMenu = menu;
    CodeBlockNodeView.activeLangMenuOwner = this;
    this.langTrigger.setAttribute("aria-expanded", "true");
    this.langTrigger.setAttribute("aria-controls", menu.id);
    this.positionLangMenu(menu);
    document.addEventListener("mousedown", this.handleLangDocMouseDown);
    // 键盘监听挂 document：点击面板空白/分组标题后焦点可能落到 body，
    // 挂在菜单上会导致方向键 / Esc 失效（面板仍开着却无法键盘操作）。
    document.addEventListener("keydown", this.handleLangMenuKeyDown);
    window.addEventListener("resize", this.handleLangViewportChange);
    document.addEventListener("scroll", this.handleLangViewportChange, true);
    const options = this.getLangOptions();
    const target =
      focusTarget === "last"
        ? options[options.length - 1]
        : options.find((o) => o.getAttribute("aria-selected") === "true") ?? options[0];
    if (target) {
      target.focus({ preventScroll: true });
      if (typeof target.scrollIntoView === "function") target.scrollIntoView({ block: "nearest" });
    }
  }

  private positionLangMenu(menu: HTMLElement): void {
    const triggerRect = this.langTrigger.getBoundingClientRect();
    // 入场动画 menu-in 首帧带 translateY(-6px) scale(0.97)：getBoundingClientRect 会返回
    // 缩放后的临时尺寸，导致视口边界钳制失准（底/右越界）。测量前临时停用动画，
    // 读取未变换的精确布局尺寸，定位后再恢复动画（同一任务内无中间绘制）。
    const animation = menu.style.animation;
    menu.style.animation = "none";
    const menuRect = menu.getBoundingClientRect();
    const menuWidth = menuRect.width;
    const menuHeight = menuRect.height;
    const margin = 8;
    const gap = 6;
    let left = triggerRect.left;
    if (left + menuWidth > window.innerWidth - margin) {
      left = Math.max(margin, window.innerWidth - margin - menuWidth);
    }
    let top = triggerRect.bottom + gap;
    if (top + menuHeight > window.innerHeight - margin) {
      const above = triggerRect.top - gap - menuHeight;
      top = above >= margin ? above : Math.max(margin, window.innerHeight - margin - menuHeight);
    }
    // 向下取整避免亚像素舍入把底/右边推过 8px 安全边距
    menu.style.left = `${Math.floor(left)}px`;
    menu.style.top = `${Math.floor(top)}px`;
    menu.style.animation = animation;
  }

  private getLangOptions(): HTMLButtonElement[] {
    if (!this.langMenu) return [];
    return [...this.langMenu.querySelectorAll<HTMLButtonElement>(".code-block-lang-option")];
  }

  private selectLanguage(value: string): void {
    const current = resolveCodeBlockLanguage(this.nodeLanguage);
    this.closeLangMenu(true);
    // 选中与当前等价（如 js 围栏命中 javascript 选项）：不 dispatch，保留源码别名
    if (value === current) return;
    const pos = this.getPos();
    if (pos == null) return;
    this.view.dispatch(this.view.state.tr.setNodeAttribute(pos, "language", value));
  }

  private handleLangMenuKeyDown = (e: KeyboardEvent) => {
    if (e.isComposing) return;
    // 焦点仍在触发器上时，Enter/Space 交给按钮原生 click（切换面板开合）
    if (e.target === this.langTrigger && (e.key === "Enter" || e.key === " ")) return;
    const options = this.getLangOptions();
    if (options.length === 0) return;
    const currentIndex = options.indexOf(document.activeElement as HTMLButtonElement);
    const focusAt = (index: number) => {
      const target = options[(index + options.length) % options.length];
      if (!target) return;
      target.focus({ preventScroll: true });
      if (typeof target.scrollIntoView === "function") target.scrollIntoView({ block: "nearest" });
    };
    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        e.stopPropagation();
        focusAt(currentIndex < 0 ? 0 : currentIndex + 1);
        break;
      case "ArrowUp":
        e.preventDefault();
        e.stopPropagation();
        focusAt(currentIndex < 0 ? options.length - 1 : currentIndex - 1);
        break;
      case "Home":
        e.preventDefault();
        e.stopPropagation();
        focusAt(0);
        break;
      case "End":
        e.preventDefault();
        e.stopPropagation();
        focusAt(options.length - 1);
        break;
      case "Enter":
      case " ": {
        e.preventDefault();
        e.stopPropagation();
        const value = options[currentIndex]?.dataset.langOption;
        if (value != null) this.selectLanguage(value);
        break;
      }
      case "Escape":
        e.preventDefault();
        e.stopPropagation();
        this.closeLangMenu(true);
        break;
      case "Tab":
        // 只关闭面板并归还焦点到触发器，不拦截 Tab 默认行为：
        // 浏览器会从触发器继续把焦点移到下一个/上一个控件（如复制按钮），
        // 避免焦点被困在语言选择器内。
        this.closeLangMenu(true);
        break;
      default:
        break;
    }
  };

  private handleLangDocMouseDown = (e: MouseEvent) => {
    const menu = this.langMenu;
    if (!menu) return;
    const target = e.target;
    if (target instanceof window.Node && (menu.contains(target) || this.langTrigger.contains(target))) {
      return;
    }
    this.closeLangMenu(false);
  };

  private handleLangViewportChange = (e?: Event) => {
    const menu = this.langMenu;
    if (!menu) return;
    if (e && e.type === "scroll" && e.target instanceof window.Node && menu.contains(e.target)) {
      return;
    }
    this.closeLangMenu(false);
  };

  private closeLangMenu(restoreFocus: boolean): void {
    const menu = this.langMenu;
    if (!menu) return;
    this.langMenu = null;
    document.removeEventListener("mousedown", this.handleLangDocMouseDown);
    document.removeEventListener("keydown", this.handleLangMenuKeyDown);
    window.removeEventListener("resize", this.handleLangViewportChange);
    document.removeEventListener("scroll", this.handleLangViewportChange, true);
    menu.remove();
    this.langTrigger.setAttribute("aria-expanded", "false");
    this.langTrigger.removeAttribute("aria-controls");
    if (CodeBlockNodeView.activeLangMenuOwner === this) {
      CodeBlockNodeView.activeLangMenuOwner = null;
    }
    if (restoreFocus && !this.destroyed) this.langTrigger.focus();
  }

  /** CodeMirror 内的快捷键：方向键逃离代码块、撤销重做转发到 ProseMirror */
  private buildKeymap() {
    const view = this.view;
    return [
      { key: "ArrowUp", run: () => this.maybeEscape("line", -1) },
      { key: "ArrowLeft", run: () => this.maybeEscape("char", -1) },
      { key: "ArrowDown", run: () => this.maybeEscape("line", 1) },
      { key: "ArrowRight", run: () => this.maybeEscape("char", 1) },
      {
        key: "Mod-Enter",
        run: () => {
          if (!exitCode(view.state, view.dispatch)) return false;
          view.focus();
          return true;
        },
      },
      { key: "Mod-z", run: () => undo(view.state, view.dispatch) },
      { key: "Shift-Mod-z", run: () => redo(view.state, view.dispatch) },
      { key: "Mod-y", run: () => redo(view.state, view.dispatch) },
      indentWithTab,
    ];
  }

  /** 光标在代码块边界时，逃离到外部 ProseMirror 文档 */
  private maybeEscape(unit: "line" | "char", dir: number): boolean {
    // keymap 仅在 CodeMirror 获焦时触发，此时实例必已创建；防御性判空
    if (!this.cm) return false;
    const { state } = this.cm;
    const main = state.selection.main;
    if (!main.empty) return false;
    let from = main.from;
    let to = main.to;
    if (unit === "line") {
      const line = state.doc.lineAt(main.head);
      from = line.from;
      to = line.to;
    }
    if (dir < 0 ? from > 0 : to < state.doc.length) return false;
    const pos = this.getPos();
    if (pos == null) return false;
    const targetPos = pos + (dir < 0 ? 0 : this.node.nodeSize);
    const selection = TextSelection.near(this.view.state.doc.resolve(targetPos), dir);
    this.view.dispatch(this.view.state.tr.setSelection(selection).scrollIntoView());
    this.view.focus();
    return true;
  }

  /** CodeMirror 变更同步到 ProseMirror */
  private forwardUpdate = (update: ViewUpdate) => {
    if (this.updating || !this.cm || !this.cm.hasFocus) return;
    let offset = (this.getPos() ?? 0) + 1;
    const { main } = update.state.selection;
    const selFrom = offset + main.from;
    const selTo = offset + main.to;
    const pmSel = this.view.state.selection;
    if (update.docChanged || pmSel.from !== selFrom || pmSel.to !== selTo) {
      const tr = this.view.state.tr;
      update.changes.iterChanges((fromA, toA, fromB, toB, inserted) => {
        if (inserted.length) tr.replaceWith(offset + fromA, offset + toA, this.view.state.schema.text(inserted.toString()));
        else tr.delete(offset + fromA, offset + toA);
        offset += toB - fromB - (toA - fromA);
      });
      tr.setSelection(TextSelection.create(tr.doc, selFrom, selTo));
      this.view.dispatch(tr);
    }
  };

  /** 加载并切换语言高亮 */
  private updateLanguage(language: string) {
    if (language === this.languageName) return;
    this.languageName = language;
    const seq = ++this.langLoadSeq;
    codeLanguageLoader.load(language).then((support) => {
      // issue #173：A→B 快速切换时，若 A 的加载晚于 B 完成（动态 import 时序
      // 不确定），这里发现 seq 已过期，不得用 A 的高亮覆盖节点当前标注的 B，
      // 否则高亮语言与节点 language 属性不一致。
      if (seq !== this.langLoadSeq) return;
      // 实例可能尚未创建（视口外），languageName 已更新，创建时会用最新值
      if (this.cm) {
        this.cm.dispatch({ effects: this.langConf.reconfigure(support ? [support] : []) });
      }
    }).catch(console.error);
  }

  /** ProseMirror 节点变更同步到 CodeMirror */
  update(node: Node): boolean {
    if (node.type !== this.node.type) return false;
    this.node = node;
    const nextLanguage = node.attrs.language ?? "";
    if (nextLanguage !== this.nodeLanguage) {
      this.nodeLanguage = nextLanguage;
      this.closeLangMenu(false);
      this.syncLangTrigger();
    }
    this.syncCopyDisabled();
    if (!node.textContent && this.copyState !== "idle") this.setCopyState("idle");
    // CodeMirror 未创建（视口外）：同步占位文本保证高度正确，待进入
    // 视口创建时从 node 取最新内容
    if (!this.cm) {
      this.placeholder.textContent = node.textContent;
      return true;
    }
    if (this.updating) return true;
    // 同步语言
    if (nextLanguage !== this.languageName) this.updateLanguage(nextLanguage);
    // 同步只读状态
    if (this.view.editable === this.cm.state.readOnly) {
      this.cm.dispatch({
        effects: this.readOnlyConf.reconfigure(EditorState.readOnly.of(!this.view.editable)),
      });
    }
    // 同步文本
    const change = computeChange(this.cm.state.doc.toString(), node.textContent);
    if (change) {
      this.updating = true;
      // scrollIntoView:false —— 外部受控更新（大纲跳转/全局替换）不应抢占视口滚动，
      // 仅 CM 持有焦点时才滚动到选区
      this.cm.dispatch({ changes: { from: change.from, to: change.to, insert: change.text }, scrollIntoView: false });
      this.updating = false;
    }
    return true;
  }

  setSelection(anchor: number, head: number) {
    if (!this.cm) return;
    const pos = this.getPos();
    if (pos == null) return;
    // PM 传入的 anchor/head 是文档绝对位置，需减去 code_block 起始位置 +1
    // （+1 是因为 code_block 节点本身占 1 个位置，文本内容从 pos+1 开始）
    // 与 forwardUpdate 的 offset = getPos()+1 严格互逆
    const docLen = this.cm.state.doc.length;
    const localAnchor = Math.max(0, Math.min(anchor - pos - 1, docLen));
    const localHead = Math.max(0, Math.min(head - pos - 1, docLen));
    this.cm.focus();
    this.updating = true;
    this.cm.dispatch({ selection: { anchor: localAnchor, head: localHead } });
    this.updating = false;
  }

  selectNode() {
    if (!this.cm) return;
    this.cm.focus();
    // NodeSelection 选中整个代码块时，清空 CM 内残留的文本选区避免视觉不一致
    this.updating = true;
    this.cm.dispatch({ selection: { anchor: 0, head: 0 } });
    this.updating = false;
  }

  deselectNode() {}

  stopEvent() {
    return true;
  }

  ignoreMutation() {
    return true;
  }

  destroy() {
    this.destroyed = true;
    this.copySeq += 1;
    this.closeLangMenu(false);
    if (this.copyTimer != null) {
      window.clearTimeout(this.copyTimer);
      this.copyTimer = null;
    }
    this.langTrigger.removeEventListener("click", this.handleLangTriggerClick);
    this.langTrigger.removeEventListener("keydown", this.handleLangTriggerKeyDown);
    this.copyButton.removeEventListener("click", this.handleCopyClick);
    // #212：从挂载队列移除（视口已进入但尚未被 drainer 消费就被销毁）
    const queue = CodeBlockNodeView.mountQueue;
    const idx = queue.indexOf(this);
    if (idx >= 0) queue.splice(idx, 1);
    this.unsub();
    this.io?.disconnect();
    this.io = null;
    this.cm?.destroy();
    this.cm = null;
  }
}

/**
 * 代码块 NodeView 插件：用 CodeMirror 替换默认渲染。
 * 语言为 mermaid 的代码块走 Mermaid 图表渲染，其余走 CodeMirror 高亮。
 */
export const codeBlockView = $view(codeBlockSchema.node, () => (node, view, getPos) => {
  if (node.attrs.language === "mermaid") {
    return createMermaidView(node, view, getPos);
  }
  return new CodeBlockNodeView(node, view, getPos);
});
