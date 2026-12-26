/**
 * #306 §C1/§C2/§4.2：选择器三分类前缀收敛（结构化改写，禁止正则改选择器）。
 *
 * A. 可加前缀：`#write h1` / `.md-fences` / 裸标签 `table` → `.editor-scroll .milkdown …`
 * B. 根级收敛：`html` / `body` / `:root` / 裸 `*` / `#write` / 文档根别名类
 *    → 剥离根级 compound 后整体收敛为 `.editor-scroll .milkdown`
 * C. 丢弃：CM5/CM 类（G1）、Typora 窗口级 UI 标识（Epic 非目标）、原生嵌套 `&`（降级）
 * D. #477 代码块外壳分流：主体命中 `.md-fences` / `.code-block` 的普通选择器走 `shell`
 *    分支（由 rewrite.ts 只保留白名单 `--code-block-*` token）；外壳伪元素规则整条丢弃
 *
 * 不变量 I1（G6）：A/B 两类的输出前缀**恒为 2 段** `.editor-scroll .milkdown`，
 * 绝不产出 `.editor-scroll .milkdown .editor .ProseMirror` 这种 3–4 段形态。
 */
import selectorParser from "postcss-selector-parser";
import type { ThemeDiagnostic } from "./types";

/** 编辑区内容前缀（与基线 `App.css:419` 起的形态一致，G6-I1） */
export const EDITOR_PREFIX = ".editor-scroll .milkdown";

/**
 * Typora 文档级类名 → 本应用等价类名（依据：真实 DOM 探针；见兼容性矩阵「映射依据」列）。
 * 只登记「本应用确有对应节点」的类；无对应的类保持原样（前缀后不命中，登记为降级）。
 */
export const DOC_CLASS_MAP: Readonly<Record<string, string>> = {
  "md-fences": "code-block",
  "md-lang": "code-block-lang",
  "md-inline-math": "math-inline",
  "md-math-block": "math-display",
  "mathjax-block": "math-display",
  "md-mathjax-midline": "math-display",
  "md-diagram-panel": "mermaid-block",
  "md-diagram": "mermaid-block",
  "md-toc": "toc-block",
  "md-meta-block": "frontmatter-block",
  "md-image": "milkdown-image-wrap",
  "md-alert": "callout-block",
  "md-footnote": "footnote-ref",
};

/** Typora 文档级类名 → 本应用**属性**选择器（本应用该节点没有类名）。 */
export const DOC_CLASS_ATTR_MAP: Readonly<Record<string, { attr: string; value: string }>> = {
  "md-task-list-item": { attr: "data-item-type", value: "task" },
};

/** Typora 标签 → 本应用等价标签（`tt` 是 Typora 时代的行内代码写法）。 */
export const TAG_MAP: Readonly<Record<string, string>> = {
  tt: "code",
};

/** 文档根别名（B 类）：剥离后整体收敛为编辑区前缀。 */
const ROOT_ALIAS_CLASSES = new Set([
  "typora-export",
  "enable-diagrams",
  "typora-node",
  "html-for-mac",
  "mac-seamless-mode",
  "typora-sourceview-on",
]);
const ROOT_ALIAS_TAGS = new Set(["html", "body"]);
const ROOT_ALIAS_IDS = new Set(["write"]);

/**
 * Typora 窗口级 UI 标识（Epic 明确非目标：不实现窗口级 UI 皮肤）。
 * 命中即丢弃整条选择器并登记（这些规则在本应用 DOM 里不可能有对应节点）。
 */
const UI_ID_PATTERNS: readonly RegExp[] = [
  /^typora-/,
  /^top-titlebar$/,
  /^megamenu-/,
  /^recent-file-panel/,
  /^toc-dropmenu$/,
  /^md-searchpanel/,
  /^md-notification/,
  /^spell-check-panel/,
  /^file-info-/,
  /^sidebar-/,
  /^footer-/,
  /^ty-/,
  /^w-(full|pin|unpin)$/,
  /^toggle-sourceview-btn$/,
  /^info-panel-/,
];
const UI_CLASS_PATTERNS: readonly RegExp[] = [
  /^btn/,
  /^dropdown/,
  /^file-(list|node|library)/,
  /^megamenu/,
  /^outline/,
  /^sidebar-/,
  /^typora-/,
  /^ty-/,
  /^modal-/,
  /^mac-/,
  /^context-menu/,
  /^ty-table-edit$/,
  /^code-tooltip$/,
  /^auto-suggest/,
  /^export-detail$/,
  /^pin-outline$/,
  /^nav-group/,
  /^anchor$/,
  /^md-(focus|focus-container|rawblock|rawblock-control|rawblock-container|rawblock-tooltip|rawblock-on-edit)$/,
  /^on-focus-mode$/,
  /^task-list$/,
];

/** 命中即丢弃（分类 C）：CM5/CM 类（G1：语法高亮归 codeBlockTheme，主题不得越权）。 */
const CM_CLASS_PATTERN = /^(cm-|CodeMirror)/;

/**
 * #477：代码块外壳（`.md-fences` → `.code-block`）及其内部布局节点归应用设计体系统一所有。
 * 主体命中这些类的选择器只允许承载白名单 `--code-block-*` 自定义属性 token（由 rewrite.ts 过滤声明），
 * 伪元素规则整条丢弃（lapis `.md-fences:before` 曾在卡片内顶部撑出空行）。
 * - `.code-block` 直写同样识别：第三方主题不能绕过 `.md-fences` 映射直接改外壳；
 * - 内部布局节点（语言栏 `.md-lang`/`.code-block-lang`、工具栏 `.code-block-toolbar`、CM 宿主
 *   `.code-block-cm`、复制按钮 `.code-block-copy` 等）一并隔离：主题不得隐藏/改坏工具栏与宿主布局；
 * - 经后代/子代组合子锚定到外壳子树的规则（如 `.md-fences .md-lang` / `.md-fences div`）同样按外壳隔离；
 *   `+` / `~` 兄弟组合子不算外壳祖先。
 */
const CODE_BLOCK_SHELL_CLASSES = new Set([
  "md-fences",
  "code-block",
  "md-lang",
  "code-block-lang",
  "code-block-toolbar",
  "code-block-cm",
  "code-block-copy",
  "code-block-copy-icons",
  "code-block-copy-icon",
  "code-block-copy-live",
  "code-block-placeholder",
]);

/** 输出层零特异性排除条件需覆盖的全部应用壳类（宿主 + 内部布局节点） */
const SHELL_APP_CLASSES = [
  "code-block",
  "code-block-toolbar",
  "code-block-lang",
  "code-block-cm",
  "code-block-copy",
  "code-block-copy-icons",
  "code-block-copy-icon",
  "code-block-copy-live",
  "code-block-placeholder",
] as const;

/** 普通分支追加的零特异性完整外壳排除（宿主 + 内部布局节点 + 壳内后代子树） */
const SHELL_EXCLUSION_SELECTOR = `:where(:not(${SHELL_APP_CLASSES.map((c) => `.${c}`).join(", ")}, .code-block *))`;

/** 外壳内部布局节点的真实标签（语言栏/复制按钮/占位 pre/图标 svg 与 CM 子节点等） */
const SHELL_INTERNAL_TAGS = new Set([
  "select",
  "button",
  "pre",
  "span",
  "option",
  "svg",
  "path",
  "polyline",
  "line",
  "circle",
  "rect",
  "polygon",
  "br",
  "img",
]);

/** 已知只属于非外壳节点的应用类（DOC_CLASS_MAP 目标值 + 编辑区结构类） */
const KNOWN_NON_SHELL_APP_CLASSES = new Set<string>([
  "editor-scroll",
  "milkdown",
  "editor",
  "ProseMirror",
  ...Object.values(DOC_CLASS_MAP).filter((v) => !CODE_BLOCK_SHELL_CLASSES.has(v)),
]);

type ShellSubjectMatch = "none" | "shell" | "shell-pseudo";

const PSEUDO_FUNCS = new Set([":is", ":not", ":where", ":has", ":matches"]);

const makeDiag = (
  kind: ThemeDiagnostic["kind"],
  target: string,
  reason: string,
): ThemeDiagnostic => ({ kind, target, reason });

/** 单个 compound 的判定结果。 */
interface LeadingStripResult {
  /** 需要剥离的根级前缀节点数（含其后的 combinator） */
  strippedRoots: number;
  /** 被丢弃的根级附加条件（如 `body.typora-export` 里的 `.typora-export` 之外的杂项） */
  droppedExtras: string[];
  /** 需要**随根一起搬到前缀上**的 `:has()` 条件（`#write:has(> table)`，见 §4.3） */
  carriedHas: string[];
  /** 剥离后紧接着的是 `>` 直系子组合子（需要按 §4.3 做「真实内容根」翻译） */
  directChildAfterRoot: boolean;
}

/**
 * 判断一个 compound 是否「纯根级别名」。`#write:has(> table)` 里的 `:has()` 不阻止判定，
 * 而是作为「根的条件」被搬到前缀上（`carriedHas`）。
 * 必须实际存在根锚点（`#write` / `html` / `body` / `:root` / 根别名类）才算根级：
 * 裸 `:has(...)`（以及 `*:has(...)`）只是「有某子元素的任意节点」这一内容条件，不是文档根，
 * 否则会被连同根一起剥掉并残留组合子（#489）。
 * 注意：裸 `*` 只在**整条选择器仅此一个 compound** 时才算根级别名（分类 B）；
 * `#write *` 这类「后代通配」必须保留 `*`，否则语义从「所有后代」退化为「仅容器本身」。
 */
function leadingCompoundIsRoot(
  nodes: selectorParser.Node[],
  soleCompound: boolean,
): { isRoot: boolean; hasPseudos: selectorParser.Pseudo[] } {
  const hasPseudos: selectorParser.Pseudo[] = [];
  if (nodes.length === 0) return { isRoot: false, hasPseudos };
  let isRoot = true;
  let hasAnchor = false;
  for (const node of nodes) {
    if (node.type === "tag") {
      if (ROOT_ALIAS_TAGS.has(node.value.toLowerCase())) hasAnchor = true;
      else isRoot = false;
    } else if (node.type === "id") {
      if (ROOT_ALIAS_IDS.has(node.value)) hasAnchor = true;
      else isRoot = false;
    } else if (node.type === "universal") {
      // `*` 只在整条选择器仅此一个 compound 且仅此一个节点时单独作为根锚点；
      // 但 `*:root` 这类组合中已有真实根锚点时，通配符不应反过来否定根判定
      if (!soleCompound) isRoot = false;
      else if (nodes.length === 1) hasAnchor = true;
    } else if (node.type === "pseudo") {
      // CSS 伪类名 ASCII 大小写不敏感：:root / :has 判定统一按小写比较
      const pseudoValue = node.value.toLowerCase();
      if (pseudoValue === ":root") {
        hasAnchor = true;
        continue;
      }
      if (pseudoValue === ":has") hasPseudos.push(node as selectorParser.Pseudo);
      else isRoot = false;
    } else if (node.type === "class") {
      if (ROOT_ALIAS_CLASSES.has(node.value)) hasAnchor = true;
      else isRoot = false;
    } else {
      isRoot = false;
    }
  }
  return { isRoot: isRoot && hasAnchor, hasPseudos };
}

/** 把节点列表按 compound 分组（不含 combinator）。 */
function splitNodeCompounds(nodes: selectorParser.Node[]): {
  compounds: selectorParser.Node[][];
  combinators: selectorParser.Combinator[];
} {
  const compounds: selectorParser.Node[][] = [[]];
  const combinators: selectorParser.Combinator[] = [];
  for (const node of nodes) {
    if (node.type === "combinator") {
      combinators.push(node);
      compounds.push([]);
    } else {
      compounds[compounds.length - 1].push(node);
    }
  }
  return { compounds, combinators };
}

/** 把选择器按 compound 分组（不含 combinator）。 */
function splitCompounds(sel: selectorParser.Selector): {
  compounds: selectorParser.Node[][];
  combinators: selectorParser.Combinator[];
} {
  return splitNodeCompounds(sel.nodes);
}

const LEGACY_PSEUDO_ELEMENTS = new Set([":before", ":after", ":first-line", ":first-letter"]);

/** postcss-selector-parser 的 pseudo.value 含冒号（`:before` / `::before`），大小写不敏感 */
function isPseudoElementNode(node: selectorParser.Node): boolean {
  if (node.type !== "pseudo") return false;
  const value = (node as selectorParser.Pseudo).value.toLowerCase();
  return value.startsWith("::") || LEGACY_PSEUDO_ELEMENTS.has(value);
}

const SHELL_FUNC_PSEUDOS = new Set([":is", ":where", ":matches"]);
const NTH_OF_PSEUDOS = new Set([":nth-child", ":nth-last-child"]);

/** 从 `:nth-child(An+B of S)` 的内层 selector AST 里取出 `of` 之后的选择器节点 */
function nthOfSuffixNodes(inner: selectorParser.Selector): selectorParser.Node[] | null {
  for (let i = 0; i < inner.nodes.length; i++) {
    const node = inner.nodes[i];
    if (node.type === "tag" && node.value.toLowerCase() === "of") {
      let j = i + 1;
      while (j < inner.nodes.length && inner.nodes[j].type === "combinator") j++;
      return inner.nodes.slice(j);
    }
  }
  return null;
}

/**
 * compound 是否命中代码块外壳：直接类名 `.md-fences` / `.code-block`，或 `:is()/:where()/:matches()`
 * 主体参数里的等价形态（`:not()` / `:has()` 不改变主体身份，不参与判定）；`:nth-child(... of S)` /
 * `:nth-last-child(... of S)` 的 `of S` 决定主体是否命中，同样纳入；其他带选择器参数的伪类
 * （`:host()` / `::slotted()` 等）按内层主体保守判定。
 * 内层带伪元素（如 `:is(.md-fences:before, code)`）同样判为 `shell-pseudo`。
 * 不设深度上限：必须与 `applyDocMapping` 的 `sel.walk()` 覆盖同样深度，否则深层嵌套会
 * fail-open（`.md-fences` 被映射成 `.code-block` 却走 normal 分支，外壳结构声明泄漏）。
 */
function nodeTargetsCodeBlockShell(node: selectorParser.Node): ShellSubjectMatch {
  if (node.type === "class") {
    return CODE_BLOCK_SHELL_CLASSES.has(node.value) ? "shell" : "none";
  }
  if (node.type === "pseudo") {
    const pseudo = node as selectorParser.Pseudo;
    if (!pseudo.nodes) return "none";
    const name = pseudo.value.toLowerCase();
    if (SHELL_FUNC_PSEUDOS.has(name)) {
      let match: ShellSubjectMatch = "none";
      for (const inner of pseudo.nodes) {
        if (inner.type !== "selector") continue;
        const innerMatch = subjectTargetsCodeBlockShell(inner);
        if (innerMatch === "shell-pseudo") return "shell-pseudo";
        if (innerMatch === "shell") match = "shell";
      }
      return match;
    }
    if (NTH_OF_PSEUDOS.has(name)) {
      let sawOf = false;
      let match: ShellSubjectMatch = "none";
      for (const inner of pseudo.nodes) {
        if (inner.type !== "selector") continue;
        const suffix = nthOfSuffixNodes(inner);
        if (!suffix) continue;
        sawOf = true;
        const suffixMatch = nodesTargetCodeBlockShell(suffix);
        if (suffixMatch === "shell-pseudo") return "shell-pseudo";
        if (suffixMatch === "shell") match = "shell";
      }
      if (!sawOf) return "none";
      // 逗号分隔的 of 选择器列表：后续内层 selector 即 S 的其余项
      for (const inner of pseudo.nodes) {
        if (inner.type !== "selector") continue;
        if (nthOfSuffixNodes(inner)) continue;
        const innerMatch = subjectTargetsCodeBlockShell(inner);
        if (innerMatch === "shell-pseudo") return "shell-pseudo";
        if (innerMatch === "shell") match = "shell";
      }
      return match;
    }
    // `:not()` / `:has()` 等 PSEUDO_FUNCS 不改变主体是否命中外壳；其余带参数伪类保守判定
    if (!PSEUDO_FUNCS.has(name)) {
      let match: ShellSubjectMatch = "none";
      for (const inner of pseudo.nodes) {
        if (inner.type !== "selector") continue;
        const innerMatch = subjectTargetsCodeBlockShell(inner);
        if (innerMatch === "shell-pseudo") return "shell-pseudo";
        if (innerMatch === "shell") match = "shell";
      }
      return match;
    }
  }
  return "none";
}

/** 单个 compound 命中代码块外壳的判定（含伪元素标记） */
function compoundTargetsCodeBlockShell(compound: selectorParser.Node[]): ShellSubjectMatch {
  let match: ShellSubjectMatch = "none";
  for (const node of compound) {
    const nodeMatch = nodeTargetsCodeBlockShell(node);
    if (nodeMatch === "shell-pseudo") return "shell-pseudo";
    if (nodeMatch === "shell") match = "shell";
  }
  if (match === "shell" && compound.some(isPseudoElementNode)) return "shell-pseudo";
  return match;
}

/** 判定节点列表的主体是否命中代码块外壳；主体未命中但经后代/子代锚定到外壳子树同样算命中 */
function nodesTargetCodeBlockShell(nodes: selectorParser.Node[]): ShellSubjectMatch {
  const { compounds, combinators } = splitNodeCompounds(nodes);
  const subject = compounds[compounds.length - 1] ?? [];
  let match = compoundTargetsCodeBlockShell(subject);
  if (match === "none" && compounds.length > 1) {
    for (let i = 0; i < compounds.length - 1; i++) {
      const ancestorMatch = compoundTargetsCodeBlockShell(compounds[i]);
      if (ancestorMatch === "none") continue;
      const combinator = combinators[i];
      // 只有后代 / 子代组合子把主体锚定在外壳子树内；兄弟组合子（`,` 并列外的 + / ~）不算
      if (combinator && (combinator.value === " " || combinator.value === ">")) {
        match = ancestorMatch === "shell-pseudo" ? "shell" : ancestorMatch;
        break;
      }
    }
  }
  if (match === "shell" && subject.some(isPseudoElementNode)) return "shell-pseudo";
  return match;
}

/** 判定选择器主体（最后一个 compound）是否命中代码块外壳，以及是否带伪元素。 */
function subjectTargetsCodeBlockShell(sel: selectorParser.Selector): ShellSubjectMatch {
  return nodesTargetCodeBlockShell(sel.nodes);
}

/**
 * #477 外壳判据（供测试与 scripts/theme-compat-report.ts 产物不变量复用唯一实现）：
 * 选择器列表中是否存在命中代码块外壳宿主/内部布局节点，或经后代/子代锚定外壳子树的选择器。
 */
export function isCodeBlockShellSelector(selectorList: string): boolean {
  let hit = false;
  selectorParser((root) => {
    for (const sel of root.nodes) {
      if (sel.type === "selector" && subjectTargetsCodeBlockShell(sel) !== "none") {
        hit = true;
        break;
      }
    }
  }).processSync(selectorList);
  return hit;
}

/** 单个 compound 是否可能命中外壳宿主/内部布局节点（任一节点证明不可能即整 compound 安全） */
function compoundMayHitShell(compound: selectorParser.Node[]): boolean {
  let possible = false;
  for (const node of compound) {
    if (node.type === "class") {
      if (CODE_BLOCK_SHELL_CLASSES.has(node.value)) return true;
      if (KNOWN_NON_SHELL_APP_CLASSES.has(node.value)) return false;
      possible = true;
    } else if (node.type === "tag") {
      const tag = node.value.toLowerCase();
      if (tag === "div" || SHELL_INTERNAL_TAGS.has(tag)) possible = true;
      else return false;
    } else if (node.type === "universal") {
      return true;
    } else if (node.type === "id") {
      return false;
    } else if (node.type === "attribute") {
      if (node.attribute === "data-code-theme") return true;
      const isMappedAttr = Object.values(DOC_CLASS_ATTR_MAP).some(
        (spec) =>
          spec.attr.toLowerCase() === node.attribute.toLowerCase() && node.value === spec.value,
      );
      if (isMappedAttr) return false;
      possible = true;
    } else if (node.type === "pseudo") {
      const pseudo = node as selectorParser.Pseudo;
      if (isPseudoElementNode(pseudo)) continue;
      const name = pseudo.value.toLowerCase();
      if (name === ":root") return false;
      if (SHELL_FUNC_PSEUDOS.has(name) && pseudo.nodes) {
        const inner = pseudo.nodes.filter(
          (n): n is selectorParser.Selector => n.type === "selector",
        );
        if (inner.length > 0 && inner.every((s) => !selectorMayHitShell(s))) return false;
        return true;
      }
      possible = true;
    }
  }
  return possible;
}

/** 改写后的普通选择器主体是否仍可能命中外壳宿主/内部布局节点 */
function selectorMayHitShell(sel: selectorParser.Selector): boolean {
  const { compounds } = splitCompounds(sel);
  const subject = compounds[compounds.length - 1] ?? [];
  return compoundMayHitShell(subject);
}

/** 普通分支主体追加零特异性完整外壳排除（插在伪元素之前，保持 CSS 合法） */
function appendShellExclusionToRewrittenSelector(sel: selectorParser.Selector): void {
  const parsed = selectorParser().astSync(SHELL_EXCLUSION_SELECTOR).first;
  if (!parsed) return;
  const { compounds } = splitCompounds(sel);
  const subject = compounds[compounds.length - 1] ?? [];
  const pseudoElement = subject.find((node) => isPseudoElementNode(node)) ?? null;
  for (const node of parsed.nodes.map((n) => n.clone())) {
    node.spaces = { ...node.spaces, before: "", after: "" };
    const insertion = node as selectorParser.Pseudo;
    if (pseudoElement) sel.insertBefore(pseudoElement as selectorParser.Pseudo, insertion);
    else sel.append(insertion);
  }
}

/** 剥离前导根级 compound（含 `#write`/`html`/`body`/`:root`/根别名类）。 */
function stripLeadingRoots(sel: selectorParser.Selector): LeadingStripResult {
  const { compounds, combinators } = splitCompounds(sel);
  const soleCompound = compounds.length === 1;
  let idx = 0;
  const droppedExtras: string[] = [];
  const carriedHas: string[] = [];
  while (idx < compounds.length) {
    const info = leadingCompoundIsRoot(compounds[idx], soleCompound);
    if (!info.isRoot) break;
    for (const p of info.hasPseudos) carriedHas.push(p.toString());
    idx += 1;
  }
  if (idx === 0) {
    // 混合形态（如 `body.custom h1`）：首个 compound 含根别名但不纯 → 仍收敛，附加条件登记丢弃
    const first = compounds[0];
    const aliasNodes = first.filter((n) => leadingCompoundIsRoot([n], false).isRoot);
    if (aliasNodes.length > 0) {
      for (const n of first) {
        if (n.type === "pseudo") {
          const value = (n as selectorParser.Pseudo).value.toLowerCase();
          if (value === ":has") carriedHas.push(n.toString());
          else if (!aliasNodes.includes(n) && value !== ":root") droppedExtras.push(n.toString());
          continue;
        }
        if (!aliasNodes.includes(n)) droppedExtras.push(n.toString());
      }
      idx = 1;
    }
  }
  if (idx === 0) {
    return { strippedRoots: 0, droppedExtras: [], carriedHas: [], directChildAfterRoot: false };
  }
  // 剥离后紧接的是 `>` 吗？（`#write > h1`；见 §4.3 的真实内容根翻译）
  const directChildAfterRoot = idx < compounds.length && combinators[idx - 1]?.value === ">";
  // 整条选择器的 compound 全是根级（`html > body` / `body > #write`）：连同中间组合子一并移除，
  // 否则残留组合子会产出 `前缀 >` 这类非法选择器（#489）
  if (idx === compounds.length) {
    for (const node of [...sel.nodes]) node.remove();
    return { strippedRoots: idx, droppedExtras, carriedHas, directChildAfterRoot: false };
  }
  // 只删 compound 自身：其后的 combinator（`>` / `+` / ` `）语义属于「前缀 → 文档元素」，必须保留
  for (let i = 0; i < idx; i++) {
    for (const node of compounds[i]) node.remove();
  }
  // 剥离多个根级 compound 会留下连续 combinator（`html body h1` → `␣␣h1`）→ 只保留最后一个
  let lead: selectorParser.Node | undefined = sel.first;
  while (
    lead &&
    lead.type === "combinator" &&
    lead.next() &&
    lead.next()!.type === "combinator"
  ) {
    const next: selectorParser.Node | undefined = lead.next() ?? undefined;
    lead.remove();
    lead = next;
  }
  // 末尾无后续 compound 的悬空组合子（如 `#write > h1 >`）→ 移除，保证产物是合法选择器
  const trailing = [...sel.nodes];
  for (let i = trailing.length - 1; i >= 0; i--) {
    if (trailing[i].type !== "combinator") break;
    trailing[i].remove();
  }
  return { strippedRoots: idx, droppedExtras, carriedHas, directChildAfterRoot };
}

/**
 * 只查映射表的自有键：普通对象会沿原型链命中 `Object.prototype` 上的同名属性
 * （`.constructor` / `.toString` / `.hasOwnProperty` / `constructor` 标签等），
 * 导致合法选择器被改写成 `Object() { [native code] }` 这类非法选择器。
 */
function lookupOwn<T>(map: Readonly<Record<string, T>>, key: string): T | undefined {
  return Object.prototype.hasOwnProperty.call(map, key) ? map[key] : undefined;
}

/** 按 DOC_CLASS_MAP / DOC_CLASS_ATTR_MAP / TAG_MAP 改写 compound 内的类名与标签。 */
function applyDocMapping(sel: selectorParser.Selector): void {
  sel.walk((node) => {
    if (node.type === "class") {
      const mapped = lookupOwn(DOC_CLASS_MAP, node.value);
      if (mapped !== undefined) {
        node.replaceWith(selectorParser.className({ value: mapped }));
        return;
      }
      const spec = lookupOwn(DOC_CLASS_ATTR_MAP, node.value);
      if (spec !== undefined) {
        node.replaceWith(
          selectorParser.attribute({
            attribute: spec.attr,
            operator: "=",
            value: spec.value,
            quoteMark: null,
            raws: { value: spec.value },
          }),
        );
      }
    } else if (node.type === "tag") {
      const mapped = lookupOwn(TAG_MAP, node.value.toLowerCase());
      if (mapped !== undefined) node.value = mapped;
    }
  });
}

/**
 * §4.3 直系子翻译：Typora 的 `#write` **就是内容块的父亲**；本应用 `.milkdown` 与内容块之间
 * 还有内容根（真实 DOM：`div.milkdown > div.ProseMirror.editor > h1`）。
 * 故把「紧随剥离后根名的 `>`」翻译为 `> * >` =「内容根的直系子」：
 * - 保持「一层」语义（不扩散到更深的同名元素）；
 * - 不会误命中内容根本身（`.milkdown > div` 会打到 `.ProseMirror`）。
 * 仅改组合子结构，**不增加 class/attr/id 计数**（G6-I1 的「前缀恒 2 段」仍然成立）。
 */
function insertContentRootLevel(sel: selectorParser.Selector): boolean {
  const lead = sel.first;
  if (!lead || lead.type !== "combinator" || lead.value !== ">") return false;
  lead.spaces = { before: lead.spaces?.before ?? " ", after: " " };
  const star = selectorParser.universal({ value: "*" });
  star.spaces = { before: "", after: "" };
  const gt = selectorParser.combinator({ value: ">" });
  gt.spaces = { before: " ", after: " " };
  const next = lead.next();
  if (next) next.spaces = { ...next.spaces, before: "" };
  sel.insertAfter(lead, star);
  sel.insertAfter(star, gt);
  return true;
}

/** 在 selector 最前面插入 `prefix`（含空格 combinator；`carriedPseudos` 追加到最后一个 compound）。 */
function prependPrefix(
  sel: selectorParser.Selector,
  prefix: string,
  carriedPseudos: readonly string[] = [],
  /**
   * 由**根级 compound** 搬运上来的 `:has()` 伪类节点（出参）。
   * 只有这些 `:has()` 的「主体」才是内容根，才允许做 §4.3 的 `> * >` 翻译
   * ；挂在内容块上的 `:has(> X)`（如 `p:has(> img)`）在内容根之下**与 Typora 同构**，
   * 多出来的那一层只存在于「文档根 → 顶层块」之间 → 加了翻译反而变成不命中。
   */
  rootCarriedHas?: Set<selectorParser.Pseudo>,
): void {
  const parsed = selectorParser().astSync(prefix + carriedPseudos.join(""));
  const prefixNodes = parsed.first ? parsed.first.nodes.map((n) => n.clone()) : [];
  const anchor = sel.first ?? null;
  if (!anchor) {
    for (const node of prefixNodes) {
      sel.append(node);
      if (rootCarriedHas && node.type === "pseudo" && node.value.toLowerCase() === ":has") {
        rootCarriedHas.add(node as selectorParser.Pseudo);
      }
    }
    return;
  }
  // 锚点原有的前导空白有两类来源，要区别对待：
  // ① 选择器列表里 `, ` 之后的那个空格（列表的**非首项**）→ 转移给前缀，避免双空格；
  // ② 前缀自身或函数首参残留的空白 → 清掉（否则出现 `:is( .editor-…` 这种脏输出）。
  const leadingSpace = anchor.spaces?.before ?? "";
  const isFirstInList = !sel.prev();
  for (const node of prefixNodes) {
    sel.insertBefore(anchor, node as selectorParser.ClassName);
    if (rootCarriedHas && node.type === "pseudo" && node.value.toLowerCase() === ":has") {
      rootCarriedHas.add(node as selectorParser.Pseudo);
    }
  }
  if (anchor.type === "combinator") {
    // 剥离根级 compound 后，剩下的第一个节点可能就是 combinator（如 `#write > h1`）：
    // 不再插入空格组合子（两个组合子相邻会让 stringify 吞掉 `>`），保留其自带空白即可。
    anchor.spaces = { ...anchor.spaces, before: leadingSpace || " " };
    return;
  }
  if (!isFirstInList && leadingSpace && prefixNodes.length > 0) {
    prefixNodes[0].spaces = { ...prefixNodes[0].spaces, before: leadingSpace };
  }
  anchor.spaces = { ...anchor.spaces, before: "" };
  sel.insertBefore(anchor, selectorParser.combinator({ value: " " }));
}

type ForbiddenMatch = { kind: "cm" | "ui"; token: string } | null;

function forbiddenFromClass(value: string): ForbiddenMatch {
  if (CM_CLASS_PATTERN.test(value)) return { kind: "cm", token: `.${value}` };
  // 根级别名（.typora-export 等）不是 UI 标识：它们属于分类 B 的收敛对象
  if (ROOT_ALIAS_CLASSES.has(value)) return null;
  const ui = UI_CLASS_PATTERNS.find((re) => re.test(value));
  return ui ? { kind: "ui", token: `.${value}` } : null;
}

function forbiddenFromId(value: string): ForbiddenMatch {
  const ui = UI_ID_PATTERNS.find((re) => re.test(value));
  return ui ? { kind: "ui", token: `#${value}` } : null;
}

/** 深度扫描任意嵌套节点里的 CM 类 / UI 标识（含其他函数式伪类的选择器参数） */
function findForbiddenInNodes(nodes: selectorParser.Node[] | undefined): ForbiddenMatch {
  if (!nodes) return null;
  for (const node of nodes) {
    if (node.type === "class") {
      const found = forbiddenFromClass(node.value);
      if (found) return found;
    } else if (node.type === "id") {
      const found = forbiddenFromId(node.value);
      if (found) return found;
    } else if (node.type === "selector") {
      const found = findForbiddenInNodes(node.nodes);
      if (found) return found;
    } else if (node.type === "pseudo") {
      const found = findForbiddenInNodes((node as selectorParser.Pseudo).nodes);
      if (found) return found;
    }
  }
  return null;
}

/**
 * 判定选择器**本层**是否含 CM 类 / UI 标识；命中即整条丢弃。
 * 标准选择器伪类（`:is/:not/:where/:has/:matches`）的内层由 rewritePseudos 逐参数递归处理；
 * 其他函数式伪类（`:nth-child(An+B of S)` / `:host()` / `::slotted()` 等）的参数不会被递归改写，
 * 这里直接深扫其参数 —— 否则 `.cm-*` / UI 标识会静默漏进产物（G1 契约）。
 */
function findForbidden(sel: selectorParser.Selector): ForbiddenMatch {
  let found: ForbiddenMatch = null;
  for (const node of sel.nodes) {
    if (found) break;
    if (node.type === "class") {
      found = forbiddenFromClass(node.value);
    } else if (node.type === "id") {
      found = forbiddenFromId(node.value);
    } else if (node.type === "pseudo") {
      const pseudo = node as selectorParser.Pseudo;
      if (!PSEUDO_FUNCS.has(pseudo.value.toLowerCase()) && pseudo.nodes) {
        found = findForbiddenInNodes(pseudo.nodes);
      }
    }
  }
  return found;
}

/**
 * 递归处理 `:is()/:not()/:where()/:has()` 内层参数（§C2：加在**每个内层参数**上）。
 * 返回 false 表示「内层参数被清空」→ 调用方必须丢弃整条选择器：
 * `:not()` 变成空函数是非法 CSS，且 `:is()` 失去全部参数会让规则语义反转。
 */
function rewritePseudos(
  sel: selectorParser.Selector,
  report: (d: ThemeDiagnostic) => void,
  rootCarriedHas: ReadonlySet<selectorParser.Pseudo> = new Set(),
): boolean {
  let ok = true;
  // 只遍历**本层**直接挂载的伪类节点：内层选择器由 rewriteSelectorNode 递归处理。
  // 旧实现用 sel.walkPseudos 会把嵌套伪类在内层递归之外再遍历一遍 → 嵌套 :is() 组合爆炸
  // （12 层耗时超过单测超时，且是未受信主题 CSS 的可被利用路径），此处收敛为线性。
  // 不设深度截断：任意深度的内层选择器都必须继续走 findForbidden / 映射 / 前缀（G1 契约）；
  // 递归深度由 postcss-selector-parser 自身的 MAX_NESTING_DEPTH 兜底。
  const pseudos: selectorParser.Pseudo[] = [];
  for (const node of sel.nodes) {
    if (
      node.type === "pseudo" &&
      PSEUDO_FUNCS.has((node as selectorParser.Pseudo).value.toLowerCase()) &&
      (node as selectorParser.Pseudo).nodes
    ) {
      pseudos.push(node as selectorParser.Pseudo);
    }
  }
  for (const pseudo of pseudos) {
    if (!pseudo.nodes) continue;
    // `:has()` 的内层是**相对选择器**（相对主体元素匹配）→ 不加前缀；
    // `:is()/:not()/:where()` 的内层是绝对选择器 → 逐个加前缀（§C2）。
    const relative = pseudo.value.toLowerCase() === ":has";
    // 只有主体 = 内容根的 `:has()`（由根级 compound 搬运而来）才做 §4.3 直系子翻译。
    const translateRootLevel = rootCarriedHas.has(pseudo);
    for (const inner of [...pseudo.nodes]) {
      if (inner.type !== "selector") continue;
      // 内层参数不参与外壳分流：外壳命中已由外层主体判定；外层若命中外壳，整条会进 shell 分流
      const verdict = rewriteSelectorNode(
        inner,
        report,
        relative,
        translateRootLevel,
        rootCarriedHas,
        false,
      );
      if (verdict === "drop" || verdict === "shell-pseudo") inner.remove();
    }
    const remaining = pseudo.nodes.filter((n) => n.type === "selector");
    if (remaining.length === 0) {
      report(
        makeDiag(
          "dropped-selector",
          sel.toString().trim(),
          `${pseudo.value}() 内层参数全部不可映射 → 丢弃整条选择器（保留空函数会产生非法/反转语义）`,
        ),
      );
      ok = false;
    }
  }
  return ok;
}

type SelectorVerdict = "keep" | "shell" | "shell-pseudo" | "drop";

/** 改写单个复合选择器；返回判定结果（会就地修改 AST）。
 * `relative = true`：`:has()` 的内层参数（相对选择器）——不加前缀、不剥根。
 * `translateRootLevel = true`：仅当该 `:has()` 主体是内容根（由根级 compound 搬运而来）时，
 * 内层的 `> X` 才翻译为 `> * > X`；主体是内容块时 DOM 与 Typora 同构，保持原样。
 * `classifyShell = true`：顶层选择器需判定主体是否命中代码块外壳（#477）。 */
function rewriteSelectorNode(
  sel: selectorParser.Selector,
  report: (d: ThemeDiagnostic) => void,
  relative = false,
  translateRootLevel = false,
  rootCarriedHas: ReadonlySet<selectorParser.Pseudo> = new Set(),
  classifyShell = true,
): SelectorVerdict {
  const original = sel.toString().trim();

  if (original.includes("&")) {
    report(
      makeDiag(
        "dropped-selector",
        original,
        "原生嵌套（`&`）：本层不展开 → 丢弃（§C2 既定降级）",
      ),
    );
    return "drop";
  }

  const forbidden = findForbidden(sel);
  if (forbidden?.kind === "cm") {
    report(
      makeDiag(
        "dropped-selector",
        original,
        `含代码编辑器类 ${forbidden.token}（G1）：语法高亮归 codeBlockTheme，主题 .cm-*/.CodeMirror-* 一律丢弃`,
      ),
    );
    return "drop";
  }
  if (forbidden?.kind === "ui") {
    report(
      makeDiag(
        "dropped-selector",
        original,
        `含 Typora 窗口级 UI 标识 ${forbidden.token}（Epic 非目标：不实现窗口级 UI 皮肤）`,
      ),
    );
    return "drop";
  }

  if (relative) {
    applyDocMapping(sel);
    // 只有「主体 = 内容根」（由根级 compound 搬运上来的 `:has()`）才做 §4.3 翻译：
    // 内容根之下的 DOM 与 Typora 同构，无条件加 `> * >` 会把「命中」变成「不命中」。
    if (translateRootLevel && insertContentRootLevel(sel)) {
      report(
        makeDiag(
          "scoped-root",
          `:has(${original})`,
          "§4.3 直系子翻译（仅当 `:has()` 主体为内容根，即由根级 compound 搬运而来）：`> X` → `> * > X`；非根主体的 `:has()` 内层按原样（与 Typora 同构）",
        ),
      );
    }
    return rewritePseudos(sel, report, rootCarriedHas) ? "keep" : "drop";
  }

  // #477：主体命中 .md-fences → .code-block 外壳的选择器分流；伪元素装饰规则直接丢弃
  // （lapis 的 .md-fences:before 曾在卡片内部顶部撑出空行）
  const shellMatch = classifyShell ? subjectTargetsCodeBlockShell(sel) : "none";
  if (shellMatch === "shell-pseudo") {
    report(
      makeDiag(
        "dropped-selector",
        original,
        "命中代码块外壳 `.code-block` 的伪元素规则（如 `.md-fences:before`）→ 丢弃：代码块外壳与装饰归应用设计体系所有（#477）",
      ),
    );
    return "shell-pseudo";
  }

  const strip = stripLeadingRoots(sel);
  if (strip.strippedRoots > 0 && strip.droppedExtras.length > 0) {
    report(
      makeDiag(
        "scoped-root",
        original,
        `根级复合条件 ${strip.droppedExtras.join("")} 在本应用无对应 → 丢弃该条件，仅保留编辑区收敛`,
      ),
    );
  } else if (strip.strippedRoots > 0) {
    report(
      makeDiag("scoped-root", original, "根级选择器收敛到编辑区容器 `.editor-scroll .milkdown`（2 段）"),
    );
  }

  applyDocMapping(sel);
  if (strip.directChildAfterRoot && insertContentRootLevel(sel)) {
    report(
      makeDiag(
        "scoped-root",
        original,
        "§4.3 直系子翻译：`#write > X` → `前缀 > * > X`（本应用 `.milkdown` 与内容块之间隔着内容根 `.ProseMirror`）→ 命中内容根的直系子，且不再误命中内容根本身",
      ),
    );
  }
  // 搬过来的 `:has()` 内层由 rewritePseudos 的相对分支处理；只有**搬运来的**那些
  // （主体 = 内容根）才做 §4.3 翻译 —— 用集合精确标记，避免误伤 `p:has(> img)`。
  const carriedSet = new Set<selectorParser.Pseudo>();
  prependPrefix(sel, EDITOR_PREFIX, strip.carriedHas, carriedSet);
  if (!rewritePseudos(sel, report, carriedSet)) return "drop";
  return shellMatch === "shell" ? "shell" : "keep";
}

export interface RewrittenSelectorList {
  /** 非外壳选择器的改写结果；`null` 表示没有可保留的普通选择器 */
  normal: string | null;
  /** 主体命中代码块外壳（`.md-fences` → `.code-block`）的选择器；仅允许承载白名单 `--code-block-*` token */
  shell: string | null;
}

/**
 * #477：按「是否命中代码块外壳」分流改写选择器列表。
 * - `normal`：普通选择器，由 rewrite.ts 走原有声明处置；
 * - `shell`：主体命中 `.code-block` 外壳的普通选择器（不含伪元素），rewrite.ts 只保留白名单 `--code-block-*` token；
 * - 外壳伪元素选择器（`.md-fences:before` 等）在改写阶段直接丢弃并登记。
 */
export function rewriteSelectorListSplit(
  selectorList: string,
  onDiagnostic?: (d: ThemeDiagnostic) => void,
): RewrittenSelectorList {
  const report = onDiagnostic ?? (() => {});
  let keptNormal = 0;
  let reported = false;
  const trackReport = (d: ThemeDiagnostic) => {
    reported = true;
    report(d);
  };
  const shellSelectors: string[] = [];
  let output = "";
  try {
    output = selectorParser((root) => {
      const selectors = root.nodes.filter(
        (n): n is selectorParser.Selector => n.type === "selector",
      );
      for (const sel of selectors) {
        const verdict = rewriteSelectorNode(sel, trackReport);
        if (verdict === "keep") {
          // 改写后的普通选择器若仍可能命中外壳宿主或内部布局节点（如 `div` / `*` / `.active` /
          // `img` 等），追加零特异性完整外壳排除条件：不抬高特异性、不翻转主题内部层叠，
          // 也不让普通规则落到外壳宿主/内部布局节点或其子树。
          if (selectorMayHitShell(sel)) appendShellExclusionToRewrittenSelector(sel);
          keptNormal += 1;
        } else if (verdict === "shell") {
          shellSelectors.push(sel.toString().trim());
          sel.remove();
        } else {
          sel.remove();
        }
      }
    }).processSync(selectorList);
  } catch (error) {
    report(
      makeDiag(
        "dropped-selector",
        selectorList,
        `选择器解析失败（${(error as Error).message}）→ 丢弃该规则（§C2/§C7 降级）`,
      ),
    );
    return { normal: null, shell: null };
  }
  const normal = keptNormal > 0 && output.trim() ? output.trim() : null;
  const shell = shellSelectors.length > 0 ? shellSelectors.join(", ") : null;
  if (normal === null && shell === null && !reported) {
    report(makeDiag("dropped-selector", selectorList, "全部选择器均不可映射 → 丢弃该规则"));
  }
  return { normal, shell };
}
