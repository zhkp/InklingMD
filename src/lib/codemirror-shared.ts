// CodeMirror 6 共享主题与扩展工厂
// 供代码块 NodeView 与源代码模式编辑器复用

import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
} from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import {
  bracketMatching,
  HighlightStyle,
  indentOnInput,
  syntaxHighlighting,
} from "@codemirror/language";
import type { Extension } from "@codemirror/state";
import {
  drawSelection,
  EditorView,
  highlightActiveLine,
  highlightSpecialChars,
  keymap,
  lineNumbers,
  type KeyBinding,
} from "@codemirror/view";
import { tags } from "@lezer/highlight";
import { replaceNext, search, searchKeymap } from "@codemirror/search";
import type { CodeBlockTheme } from "../store/settings";
import { namedGroupReplacementSupport } from "./source-mode-search";

/**
 * 与 App.css `.code-block-placeholder` 保持一致的等宽字体族。
 * 两处必须同步修改：占位文本在 CodeMirror 挂载前渲染，字体不同会造成可见跳变。
 */
export const MONO_FONT_FAMILY =
  '"SFMono-Regular", "Cascadia Mono", "Cascadia Code", "SF Mono", Consolas, "Liberation Mono", Menlo, monospace';

/**
 * CM 宿主主题工厂（#310 评审阻塞项 1）。
 *
 * 为什么这些声明必须由 CM theme（style-mod 运行时注入）承载、不能写在 App.css：
 * CodeMirror 的样式由 style-mod 在运行时以「未分层」<style> 注入到 <head> 首位
 * （`node_modules/style-mod/src/style-mod.js:100,136-138`）。按级联层规则，同源普通
 * 声明中未分层恒胜分层——与特异性无关。所以 #224 把 18 个样式入口放进 @layer base
 * 之后，App.css 里任何 `.cm-*` 覆盖规则都会**必然失效**（字体、行号栏底色/颜色/右边框
 * 全部反转）。故 CM 宿主的一切外观只允许经由本主题交付。
 *
 * 为什么部分选择器要自提特异性（`&.cm-editor …`）：
 * CM 把主题模块按 `styleModules.concat(baseTheme).reverse()` 挂载，同特异性规则的
 * 先后由**扩展数组位置**决定：数组里越靠前的主题越后挂载、优先级越高。宿主主题与
 * 高亮主题（当前只含 HighlightStyle，不再挂 oneDarkTheme）都经此路径挂载；把行号栏、
 * 编辑器文字色、光标提升到更高特异性（`&.cm-editor …`）后，无论将来是否重新引入
 * 带 `&`/`.cm-gutters` 规则的高亮主题，应用 token 都保持权威：
 * - 行号栏：`&.cm-editor .cm-gutters`（0-3-0）压过 baseTheme `&light/&dark .cm-gutters`；
 * - 编辑器文字色（#313）：`&.cm-editor`（0-2-0）压过 baseTheme `&` 与高亮主题 `&`；
 * - 光标：`&.cm-editor .cm-cursor`（0-3-0）压过 baseTheme 的 `.cm-cursor`。
 * 其余交互样式（选区 / 面板 / 搜索命中）统一由下方 `cmAppearanceTheme` 显式交付，
 * 颜色全部走 `--cm-*` token。
 *
 * 颜色一律走 `--code-block-*` 元素级 token + 兜底：代码块宿主（`.code-block` 上定义了
 * 这些 token）取主题配色；源代码模式 / frontmatter 等无该 token 的宿主自动回退全局值。
 */
function cmHostTheme(
  fontFamily: string,
  rootExtra: Record<string, string> = {},
): Extension {
  return EditorView.theme({
    "&": {
      fontSize: "0.85rem",
      backgroundColor: "transparent",
      ...rootExtra,
    },
    // 代码块容器底色（App.css `.code-block` 提供 --code-block-bg）；
    // 无该 token 的宿主（源代码模式）保持透明
    "&.cm-editor": {
      backgroundColor: "var(--code-block-bg, transparent)",
      // 编辑器文字色（#313）：必须与底色同在 0-2-0 —— 见上方注释。
      // 双宿主复用：代码块内有 --code-block-* 元素级作用域；源代码模式下无，
      // 回退到全局 --text（故最内层 hex 已随 #223 回退值清理移除）
      color: "var(--code-block-text, var(--text))",
    },
    "&.cm-editor .cm-scroller": {
      fontFamily,
      lineHeight: "1.5",
      overflow: "auto",
    },
    // 行号栏：底色 / 文字色 / 右边框在迁移前都是应用级覆盖（#223 令牌落点），
    // 必须压过任意代码高亮主题
    "&.cm-editor .cm-gutters": {
      backgroundColor: "var(--code-block-gutter-bg, transparent)",
      color: "var(--code-block-muted, var(--text-muted))",
      border: "none",
      borderRight: "1px solid var(--code-block-gutter-border, var(--border))",
    },
    ".cm-content": {
      padding: "0.4rem 0",
      // caret（文本插入符）**有意不在此声明**（#325）：CodeMirror 的 base theme 在只读/非编辑态
      // 给 `.cm-content { caretColor: transparent !important }`（`& :focus` 另给 `initial !important`），
      // 靠特异性赢不了 `!important` —— 保留一条永不生效的声明比删掉更误导。caret 归 CodeMirror 自己。
    },
    // 光标边框（#325）：与编辑器文字色（#313）同一竞争关系 —— baseTheme 的
    // `.cm-cursor, .cm-dropCursor { borderLeftColor }` 为 0-1-0，且高亮主题历史上也带同款规则。
    // 提升到 `&.cm-editor …`（0-3-0）之后 token 才真正权威；同一 token 在 App.css 的
    // `.code-block-lang:focus` 上早已生效。
    "&.cm-editor .cm-cursor, &.cm-editor .cm-dropCursor": {
      borderLeftColor: "var(--code-block-focus, var(--accent))",
    },
  });
}

/**
 * 所有 CodeMirror 宿主共享的「基础交互外观」主题（选区 / 搜索面板 / 搜索命中 / 当前行 / 括号匹配）。
 *
 * 为什么必须显式声明（#472 评审阻塞项 1）：
 * - 移除 oneDarkTheme 后 CM 不再有 dark facet，baseTheme 会落回 `&light` 的选区色
 *   `#d7d4f0` 与浅色面板 `#f5f5f5` 黑字。墨夜代码块（#1f211d 底）与暗色源码模式
 *   （#121715 底）上选中文字与选区底对比度仅约 1.0:1，几乎不可读；
 * - 这些类由 style-mod 以未分层样式注入，App.css 无法覆盖（S17），只能经
 *   EditorView.theme 交付。颜色全部走 `--cm-*` token：代码块按 `data-code-theme`
 *   局部覆盖，源码模式 / frontmatter 随应用 `data-theme` 自动切换；
 * - 选择器提升到 `&.cm-editor …`：压过 baseTheme 的 `&light/&dark .cm-*`
 *   （未分层样式之间靠特异性与挂载顺序决胜）。
 */
export const cmAppearanceTheme: Extension = EditorView.theme({
  "&.cm-editor .cm-selectionBackground, &.cm-editor.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, &.cm-editor .cm-content ::selection":
    {
      backgroundColor: "var(--cm-selection-bg)",
    },
  "&.cm-editor .cm-panels": {
    backgroundColor: "var(--cm-panel-bg)",
    color: "var(--cm-panel-fg)",
    borderColor: "var(--cm-panel-border)",
  },
  "&.cm-editor .cm-panels.cm-panels-top": {
    borderBottom: "1px solid var(--cm-panel-border)",
  },
  "&.cm-editor .cm-panels.cm-panels-bottom": {
    borderTop: "1px solid var(--cm-panel-border)",
  },
  "&.cm-editor .cm-textfield": {
    backgroundColor: "var(--cm-panel-bg)",
    color: "var(--cm-panel-fg)",
    border: "1px solid var(--cm-panel-border)",
  },
  "&.cm-editor .cm-button": {
    backgroundColor: "var(--cm-panel-bg)",
    backgroundImage: "none",
    color: "var(--cm-panel-fg)",
    border: "1px solid var(--cm-panel-border)",
  },
  "&.cm-editor .cm-searchMatch": {
    backgroundColor: "var(--cm-search-match-bg)",
    outline: "1px solid var(--cm-search-match-selected-bg)",
  },
  "&.cm-editor .cm-searchMatch.cm-searchMatch-selected": {
    backgroundColor: "var(--cm-search-match-selected-bg)",
    color: "var(--cm-search-match-selected-fg)",
  },
  "&.cm-editor .cm-selectionMatch": {
    backgroundColor: "var(--cm-selection-bg)",
  },
  "&.cm-editor.cm-focused .cm-matchingBracket, &.cm-editor.cm-focused .cm-nonmatchingBracket": {
    backgroundColor: "var(--cm-selection-bg)",
  },
  "&.cm-editor .cm-activeLine": {
    backgroundColor: "var(--cm-active-line-bg)",
  },
  "&.cm-editor .cm-activeLineGutter": {
    backgroundColor: "var(--cm-active-line-bg)",
  },
  "&.cm-editor .cm-foldPlaceholder": {
    backgroundColor: "transparent",
    border: "1px solid var(--cm-panel-border)",
    color: "var(--cm-fold-placeholder-fg)",
  },
});

/** 代码块宿主的共享基础主题（交互外观 + 等宽字体） */
export const sharedCodeMirrorBaseTheme: Extension = [
  cmAppearanceTheme,
  cmHostTheme(MONO_FONT_FAMILY),
];

/**
 * 源代码模式宿主主题：字体跟随 `--editor-font`（#223 新增的字体落点，供 #306 主题字体映射）。
 * `height: 100%` 原为 App.css `.source-mode-cm-host .cm-editor`，随本批迁入以保持
 * 「应用样式全在层内」。
 */
export const sourceModeCodeMirrorTheme: Extension = [
  cmAppearanceTheme,
  cmHostTheme("var(--editor-font)", { height: "100%" }),
];

/**
 * 统一的语法高亮色板（「墨纸 · 青瓷」）：按 @lezer/highlight 的语法 tag 语义显式分组
 * （不再按 oneDark 的字面色值反推 token —— 那会把 number 映射成 type、让 --syntax-property
 * 零消费），每组只引用 --syntax-* CSS 变量：
 * - 代码块：`--syntax-*` 由 `.code-block[data-code-theme="oneDark"|"light"]` 局部覆盖，
 *   分别给出墨夜（暖炭底）与纸页（暖纸底）两套色板，与应用明暗主题解耦；
 * - 源码模式 / frontmatter：没有局部覆盖，直接继承 :root 的 `--syntax-*`，
 *   随应用明暗主题自动切换（浅色纸面用深色墨字、暗色墨底用浅色字）。
 */
export const inkSyntaxHighlightStyle = HighlightStyle.define([
  {
    tag: [
      tags.keyword,
      tags.controlKeyword,
      tags.definitionKeyword,
      tags.moduleKeyword,
      tags.operatorKeyword,
    ],
    color: "var(--syntax-keyword)",
  },
  {
    tag: [
      tags.name,
      tags.deleted,
      tags.character,
      tags.macroName,
      tags.definition(tags.name),
      tags.labelName,
    ],
    color: "var(--syntax-name)",
  },
  { tag: tags.propertyName, color: "var(--syntax-property)" },
  {
    tag: [tags.function(tags.variableName), tags.standard(tags.name)],
    color: "var(--syntax-function)",
  },
  {
    tag: [tags.string, tags.inserted, tags.processingInstruction],
    color: "var(--syntax-string)",
  },
  {
    tag: [
      tags.number,
      tags.atom,
      tags.bool,
      tags.color,
      tags.constant(tags.name),
      tags.special(tags.variableName),
    ],
    color: "var(--syntax-number)",
  },
  { tag: [tags.meta, tags.comment], color: "var(--syntax-comment)" },
  {
    tag: [
      tags.operator,
      tags.url,
      tags.escape,
      tags.regexp,
      tags.link,
      tags.special(tags.string),
    ],
    color: "var(--syntax-operator)",
  },
  {
    tag: [
      tags.typeName,
      tags.className,
      tags.changed,
      tags.annotation,
      tags.modifier,
      tags.self,
      tags.namespace,
    ],
    color: "var(--syntax-type)",
  },
  { tag: tags.invalid, color: "var(--syntax-invalid)" },
  { tag: tags.heading, color: "var(--syntax-keyword)", fontWeight: "bold" },
  { tag: tags.strong, fontWeight: "bold" },
  { tag: tags.emphasis, fontStyle: "italic" },
  { tag: tags.strikethrough, textDecoration: "line-through" },
  { tag: tags.link, textDecoration: "underline" },
]);

/** 墨夜代码块 / 暗色源码模式使用的 dark facet（EditorView.theme 的 { dark: true }） */
const inkDarkFacet: Extension = EditorView.theme({}, { dark: true });

/** 高亮样式扩展（none 主题不启用语法高亮）；具体色板由容器上的 --syntax-* 局部变量切换 */
function syntaxHighlightExt(name: CodeBlockTheme): Extension[] {
  return name === "none" ? [] : [syntaxHighlighting(inkSyntaxHighlightStyle)];
}

/** 根据代码块主题名返回 CodeMirror 扩展（含墨夜 dark facet） */
export function codeThemeExt(name: CodeBlockTheme): Extension[] {
  switch (name) {
    case "oneDark":
      // 墨夜是独立于应用主题的暗色代码主题 → 必须带 dark facet（面板输入框/按钮等 &dark 规则）
      return [inkDarkFacet, ...syntaxHighlightExt(name)];
    case "light":
      return syntaxHighlightExt(name);
    case "none":
      return [];
  }
}

/** 源码模式用的 GFM Markdown 语言支持 */
export function createMarkdownLanguageSupport() {
  return markdown();
}

export interface SourceModeExtensionOpts {
  codeBlockTheme: CodeBlockTheme;
  /** 应用当前明暗（data-theme=dark）→ 为源码模式提供 CM dark facet（选区/面板等基础规则） */
  dark?: boolean;
  /** 是否只读（fallback 不用这个函数） */
  readOnly?: boolean;
  /** 是否启用浏览器拼写检查 */
  spellcheck?: boolean;
}

/**
 * defaultKeymap 提供标准导航/编辑键（Ctrl+Home/End、方向键、词移动等）；
 * 此前仅绑定 historyKeymap + indentWithTab，源码模式下这些键全部无效。
 *
 * 过滤与应用级全局快捷键冲突的绑定（issue #136 review 补盲点）：
 * CM keymap 命中后只 preventDefault、不 stopPropagation，事件继续冒泡到
 * window 级全局处理器造成双重触发。
 * - "Mod-/"（toggleComment）与全局 showShortcuts（默认 mod+/）冲突
 * - "Ctrl-n"（cursorLineDown）与硬编码 Ctrl+N 新建草稿冲突；
 *   defaultKeymap 里它是内嵌 emacsStyleKeymap 的 mac 变体（仅 mac: "Ctrl-n"，
 *   无 key: "Ctrl-n"），因此 b.key 过滤不命中、需按 mac 过滤才生效，
 *   否则 macOS 上 mac 变体仍会命中（b.key 过滤为无害死代码，保留以防依赖升级）
 * - "Ctrl-p"（cursorLineUp，shift 变体为 selectLineUp）与全局 quickOpen
 *   （默认 mod+p，#228）冲突：同属内嵌 emacsStyleKeymap，此处是 key: "Ctrl-p"
 *   的常规变体；不过滤则源码模式下 Ctrl+P 会「先上移一行、再弹出快速打开」。
 *   两个变体一起过滤，故 mod+p 与 mod+shift+p 都不再被 CM 占用。
 * 过滤后应用级语义在两种模式下一致（帮助面板 / 新建草稿 / 快速打开）。
 */
const sourceModeDefaultKeymap = defaultKeymap.filter(
  (b) =>
    b.key !== "Mod-/" &&
    b.key !== "Ctrl-n" &&
    b.mac !== "Ctrl-n" &&
    b.key !== "Ctrl-p" &&
    b.mac !== "Ctrl-p",
);

/** 源代码模式 CodeMirror 扩展组合 */
export function createSourceModeExtensions(opts: SourceModeExtensionOpts): Extension[] {
  const exts: Extension[] = [
    lineNumbers(),
    highlightSpecialChars(),
    drawSelection(),
    highlightActiveLine(),
    bracketMatching(),
    indentOnInput(),
    history(),
    keymap.of([...sourceModeDefaultKeymap, ...historyKeymap, indentWithTab]),
    // 内置查找替换（issue #29）：源码模式下 Ctrl+F / Ctrl+R 使用 CM 面板，
    // 与 WYSIWYG 的 SearchPanel 互斥（App.tsx 在源码模式把快捷键路由到这里）。
    // 新版 @codemirror/search 已把替换框内建进搜索面板，Mod-r 用 replaceNext
    // （未选中匹配时打开面板，选中匹配时逐个替换）。
    search({ top: true }),
    // 替换引用口径与 WYSIWYG 对齐（issue #428）：上游只展开 `$n`/`$&`/`$$`，
    // 这里补上 `$<name>`，面板按钮 / Mod-r / 全部替换共用同一套展开规则。
    namedGroupReplacementSupport(),
    keymap.of([...searchKeymap, { key: "Mod-r", run: replaceNext }]),
    // 源码模式用带 --editor-font 的宿主主题；顺序无所谓（见 cmHostTheme 注释）
    sourceModeCodeMirrorTheme,
    createMarkdownLanguageSupport(),
    EditorView.lineWrapping,
  ];
  // 源码模式的语法高亮跟随代码块主题开关（none 关闭），但 UI 明暗跟随应用主题（dark facet）
  exts.push(...syntaxHighlightExt(opts.codeBlockTheme));
  if (opts.dark) exts.push(inkDarkFacet);
  if (opts.readOnly) {
    exts.push(EditorView.editable.of(false));
  }
  if (opts.spellcheck) {
    exts.push(EditorView.contentAttributes.of({ spellcheck: "true" }));
  }
  return exts;
}

/**
 * 把 CM 键位记法转成应用绑定格式（如 "Mod-Shift-z" → "mod+shift+z"）。
 * 无 Ctrl/Cmd 修饰键的组合（如 "Alt-A"、"F3"）不在自定义捕获范围内，返回 null。
 */
export function cmKeyToBinding(key: string | undefined): string | null {
  if (!key) return null;
  const parts = key.split("-").map((p) => p.toLowerCase());
  const hasMod = parts.some((p) => p === "mod" || p === "cmd" || p === "ctrl");
  if (!hasMod) return null;
  const hasShift = parts.includes("shift");
  const hasAlt = parts.includes("alt");
  const main = parts[parts.length - 1];
  if (["mod", "cmd", "ctrl", "shift", "alt"].includes(main)) return null;
  const out = ["mod"];
  if (hasShift) out.push("shift");
  if (hasAlt) out.push("alt");
  out.push(main);
  return out.join("+");
}

/**
 * 源码模式下 CM 内建 keymap 实际处理的全部 mod 组合（应用绑定格式）。
 * 供快捷键自定义的冲突检测使用：这些组合已被源码编辑器占用，把应用级
 * 快捷键绑到上面会在源码模式双重触发（issue #136 review 补盲点）。
 * 数据直接从启用的 keymap 数组派生，避免手工维护清单漂移。
 */
export function getSourceModeConflictBindings(): string[] {
  const out: string[] = [];
  const bindings: KeyBinding[] = [
    ...sourceModeDefaultKeymap,
    ...historyKeymap,
    ...searchKeymap,
    { key: "Mod-r" },
  ];
  for (const b of bindings) {
    for (const variant of [b.key, b.mac, b.win, b.linux]) {
      if (!variant) continue;
      // KeyBinding.shift 隐式追加一条 Shift- 前缀绑定
      const keys = b.shift ? [variant, `Shift-${variant}`] : [variant];
      for (const k of keys) {
        const binding = cmKeyToBinding(k);
        if (binding && !out.includes(binding)) out.push(binding);
      }
    }
  }
  return out;
}
