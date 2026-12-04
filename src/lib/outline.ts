// 大纲标题解析
// 从 Markdown / ProseMirror 文档中提取带层级的标题。
// 源码模式和导出共用 Markdown 解析器；普通编辑器面板读取 ProseMirror 节点。

import type { Node as ProseMirrorNode } from "@milkdown/kit/prose/model";
import { perfProbeEnd, perfProbeStart } from "./perf-probe";
import { slugify } from "./slug";

export { slugify };

export interface EditorOutlineHeading {
  /** 标题在渲染文档中的顺序 */
  index: number;
  /** 标题层级 1-6 */
  level: number;
  /** ProseMirror 渲染后的可见文本或 Markdown 纯文本 */
  text: string;
  /** 标题节点在 ProseMirror 文档中的位置或 Markdown 字符 offset */
  pos: number;
  /** Milkdown 为标题生成的节点 id（Markdown 模式下为 null） */
  nodeId: string | null;
  /** React 列表使用的唯一标识 */
  id: string;
  /** 在 Markdown 源文本中的行号（1-based，源码模式可用） */
  line?: number;
}

export interface EditorOutlineSnapshot {
  headings: EditorOutlineHeading[];
  activeIndex: number | null;
}

export const EMPTY_EDITOR_OUTLINE: EditorOutlineSnapshot = {
  headings: [],
  activeIndex: null,
};

export interface OutlineHeading {
  /** 标题层级 1-6 */
  level: number;
  /** 标题的可见文本（去除 Markdown 行内语法、# 前缀和尾部标记） */
  text: string;
  /** 标题行的 Markdown 原文（不含 # 前缀与尾部标记），导出「原始标题结构」用 */
  raw: string;
  /** 在原文中的字符偏移（用于定位） */
  offset: number;
  /** 唯一 id（用于跳转匹配） */
  id: string;
}

/** 提取标题在编辑器中呈现的文字；图片节点使用 alt 作为大纲文本。 */
function getEditorHeadingText(node: ProseMirrorNode): string {
  let text = "";
  node.descendants((child) => {
    if (child.isText) {
      text += child.text ?? "";
      return false;
    }
    if (child.type.name === "image") {
      if (typeof child.attrs.alt === "string") text += child.attrs.alt;
      return false;
    }
    if (child.type.name === "hardbreak") {
      text += " ";
      return false;
    }
    return true;
  });
  return text.trim();
}

/**
 * 从 ProseMirror 文档提取渲染后的标题。
 *
 * 面板、跳转和高亮必须共用该数据源，避免 `[Foo](bar)` 等 Markdown
 * 原文与渲染文本不同，导致 slug 与重复次数错位。
 */
export function extractEditorOutline(
  doc: ProseMirrorNode,
): EditorOutlineHeading[] {
  const headings: EditorOutlineHeading[] = [];

  doc.descendants((node, pos) => {
    if (node.type.name !== "heading") return true;

    const text = getEditorHeadingText(node);
    if (!text) return false;

    const rawLevel = Number(node.attrs.level);
    const level =
      Number.isInteger(rawLevel) && rawLevel >= 1 && rawLevel <= 6
        ? rawLevel
        : 1;
    const nodeId =
      typeof node.attrs.id === "string" && node.attrs.id
        ? node.attrs.id
        : null;
    const index = headings.length;
    headings.push({
      index,
      level,
      text,
      pos,
      nodeId,
      id: `h-${index}-${nodeId ?? slugify(text)}`,
    });

    return false;
  });

  return headings;
}

/** 根据标题节点 id 定位；文档刚更新、id 变化时回退到渲染顺序。 */
export function findEditorHeadingPos(
  doc: ProseMirrorNode,
  target: EditorOutlineHeading,
): number | null {
  const currentNode = doc.nodeAt(target.pos);
  if (currentNode?.type.name === "heading") {
    const currentId =
      typeof currentNode.attrs.id === "string" && currentNode.attrs.id
        ? currentNode.attrs.id
        : null;
    if (
      (target.nodeId && currentId === target.nodeId) ||
      (!target.nodeId &&
        getEditorHeadingText(currentNode) === target.text &&
        Number(currentNode.attrs.level) === target.level)
    ) {
      return target.pos;
    }
  }

  const headings = extractEditorOutline(doc);
  if (target.nodeId) {
    const matched = headings.find(
      (heading) => heading.nodeId === target.nodeId,
    );
    if (matched) return matched.pos;
  }
  return headings[target.index]?.pos ?? null;
}

/**
 * 查找选区之前最近的标题序号。
 * 用二分查找定位最后一个 pos <= selectionHead 的标题，O(log n)。
 * 输入 headings 必须按 pos 升序（extractEditorOutline 自然保证）。
 */
export function findActiveHeadingIndex(
  headings: readonly EditorOutlineHeading[],
  selectionHead: number,
): number | null {
  const n = headings.length;
  if (n === 0) return null;
  // 快速短路：选区已超过最后一个标题
  if (selectionHead >= headings[n - 1].pos) return headings[n - 1].index;
  // 选区在第一个标题之前
  if (selectionHead < headings[0].pos) return null;
  // 二分：找最大的 i 使 headings[i].pos <= selectionHead
  let lo = 0;
  let hi = n - 1;
  let activeIndex = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (headings[mid].pos <= selectionHead) {
      activeIndex = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return headings[activeIndex].index;
}

/**
 * 根据当前可见行号（1-based）确定当前大纲激活项的 index。
 * 二分查找最大的 i 使 headings[i].line <= targetLine。
 */
export function findActiveMarkdownHeadingIndexByLine(
  headings: EditorOutlineHeading[],
  targetLine: number,
): number | null {
  const n = headings.length;
  if (n === 0) return null;
  const firstLine = headings[0].line ?? 1;
  if (targetLine < firstLine) return null;
  const lastLine = headings[n - 1].line ?? 1;
  if (targetLine >= lastLine) return headings[n - 1].index;

  let lo = 0;
  let hi = n - 1;
  let activeIndex = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const line = headings[mid].line ?? 1;
    if (line <= targetLine) {
      activeIndex = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return headings[activeIndex].index;
}


/**
 * 判断两份源码大纲的可见结构是否一致（忽略 pos/id 等派生字段）。
 *
 * 源码模式防抖重算后用它决定是否向 store 发布：结构没变时复用旧数组，
 * OutlinePanel 的 OutlineItem memo 才不会因每键新建标题对象而整表重渲染。
 */
export function isSameMarkdownOutline(
  a: readonly EditorOutlineHeading[],
  b: readonly EditorOutlineHeading[],
): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i];
    const right = b[i];
    if (
      left.level !== right.level ||
      left.text !== right.text ||
      (left.line ?? 1) !== (right.line ?? 1)
    ) {
      return false;
    }
  }
  return true;
}

/**
 * 在 Markdown 源文本中寻找对应大纲标题的字符 offset。
 * 支持按 index、level、text 精确匹配，自动排除代码块与 frontmatter。
 */
export function findSourceModeHeadingOffset(
  markdown: string,
  target: EditorOutlineHeading,
): number | null {
  const headings = extractMarkdownOutline(markdown);
  if (headings.length === 0) return null;

  // 1. 尝试完全匹配 index + text + level
  if (
    target.index < headings.length &&
    headings[target.index].text === target.text &&
    headings[target.index].level === target.level
  ) {
    return headings[target.index].pos;
  }

  // 2. 若索引发生变动（例如编辑中），按 text + level 寻找匹配项
  const match = headings.find(
    (h) => h.text === target.text && h.level === target.level,
  );
  if (match) return match.pos;

  // 3. 兜底：仅按 text 匹配
  const textMatch = headings.find((h) => h.text === target.text);
  if (textMatch) return textMatch.pos;

  return null;
}

/**
 * 可见文本清洗的位图标记，取代早期的字符串占位符方案。
 *
 * 早期实现把行内代码与转义字符替换成 `\u0000N\u0000` 占位符，占位符既不是标点也不是空白，
 * 强调的 flanking 判定（`collectDelimiterRuns`）会把它们当成「词内字符」，于是紧贴受保护片段
 * 的定界符拿到与渲染器相反的判定：`` 见*`code`*示例 `` 在编辑器里 `*` 可见，大纲却把它删掉了。
 *
 * 位图方案下标记只决定「该位置能否参与语法判定」：强调的 flanking 始终读**原文相邻字符**，
 * 与渲染器在同一份源码上判定；链接配对在**原文同坐标的影子串**上做（仅把 syntax 位换成
 * `SYNTAX_SHADOW_CHAR`，让代码段/转义字符里的 `[`、`(`、空白不参与配对）。
 */
interface VisibleTextMasks {
  /** 该位置属于行内代码或反斜杠转义出来的字面量：字符保留在可见文本里，但不参与语法判定 */
  syntax: Uint8Array;
  /**
   * 该位置不进入可见文本：语法符号本身（`*`、`` ` ``、`[]()`、`\` 等），
   * 以及行内代码按 CommonMark 规则被剥掉的首尾各一个空格。
   */
  drop: Uint8Array;
}

/** 链接扫描用的影子字符串填充字符：替换掉语法屏蔽位，避免代码段里的 `[` / `(` 参与配对 */
const SYNTAX_SHADOW_CHAR = "\u0001";

/** CommonMark 允许反斜杠转义的全部 ASCII 标点：`!`–`/`、`:`–`@`、`[`–`` ` ``、`{`–`~` */
const ASCII_PUNCTUATION_CHAR_PATTERN = /[!-/:-@[-`{-~]/;

const WHITESPACE_PATTERN = /\s/u;

/**
 * 强调的「标点」判定，必须与渲染器一致：micromark 的实现是
 * `unicodePunctuation = /\p{P}|\p{S}/u`（**含符号 `\p{S}`**，与 CommonMark 规范正文里
 * 只列 `\p{P}` 不同，micromark 自己的注释也没提符号）。
 * 因此 `a*©*b`、`a*+*b` 在 Milkdown 里不成强调、`*` 原样保留；改成纯 `\p{P}` 会与渲染口径相反。
 */
const PUNCTUATION_PATTERN = /[\p{P}\p{S}]/u;

interface DelimiterRun {
  /** 定界符字符：`*` / `_` / `~` */
  char: string;
  /** 该 run 在文本中的起始下标 */
  start: number;
  /** 该 run 的总长度 */
  length: number;
  /** 还能被消耗的长度 */
  remaining: number;
  /** 已作为开定界符消耗的长度（从 run 末尾往左吃） */
  openUsed: number;
  /** 已作为闭定界符消耗的长度（从 run 头部往右吃） */
  closeUsed: number;
  canOpen: boolean;
  canClose: boolean;
  /** 所属行内作用域（链接文本内部是嵌套作用域，0 为根作用域） */
  segment: number;
}

function isWhitespaceChar(ch: string | undefined): boolean {
  return ch === undefined || WHITESPACE_PATTERN.test(ch);
}

function isPunctuationChar(ch: string | undefined): boolean {
  return ch !== undefined && PUNCTUATION_PATTERN.test(ch);
}

/** micromark 的 attentionMarkers：CommonMark 注册 `*` / `_`，GFM 追加 `~` */
const ATTENTION_MARKER_PATTERN = /[*_~]/;

function isAttentionMarker(ch: string | undefined): boolean {
  return ch !== undefined && ATTENTION_MARKER_PATTERN.test(ch);
}

/**
 * 扫描同名定界符串（run）的长度。
 */
function countRun(raw: string, start: number, char: string): number {
  let end = start;
  while (end < raw.length && raw[end] === char) end += 1;
  return end - start;
}

/**
 * 扫描强调/删除线定界符串，按 CommonMark 的 left/right-flanking 规则判定能否开/闭。
 *
 * 定界符串不完整（`2 ** 3 ** 4`）、两侧有空白（`2 * 3 * 4 = 24`、`A ~~ x ~~ B`）
 * 或词内下划线（`foo_bar_baz`）都不构成「可配对」的定界符，字符必须原样保留。
 *
 * 另需跟随 `micromark` 的 attentionMarkers 规则：`*` / `_`（GFM 追加 `~`）紧邻另一个
 * 强调标记时可以无条件开/闭，`a*~~b~~*c` 才渲染成斜体套删除线、`x*_b*` 才渲染成 `x_b`。
 *
 * flanking 必须看**原文邻居**：渲染器判定时行内代码定界的 `` ` `` 与转义字符都还在原位，
 * `` 见*`code`*示例 `` 的第一个 `*` 后邻是 `` ` ``（标点）因此不能开强调，被删掉就与渲染不一致。
 * 只有「能否作为定界符参与配对」这一层才用位图排除行内代码内容与转义字符。
 */
function collectDelimiterRuns(
  raw: string,
  masks: VisibleTextMasks,
  segments: Int32Array,
): DelimiterRun[] {
  const runs: DelimiterRun[] = [];
  let i = 0;
  while (i < raw.length) {
    const char = raw[i];
    if (
      (char !== "*" && char !== "_" && char !== "~") ||
      masks.syntax[i] === 1 ||
      masks.drop[i] === 1
    ) {
      i += 1;
      continue;
    }
    let length = 0;
    while (
      i + length < raw.length &&
      raw[i + length] === char &&
      masks.syntax[i + length] === 0 &&
      masks.drop[i + length] === 0
    ) {
      length += 1;
    }
    if (length === 0) {
      i += 1;
      continue;
    }
    const end = i + length;
    const before = i > 0 ? raw[i - 1] : undefined;
    const after = end < raw.length ? raw[end] : undefined;
    const beforeIsWhitespace = isWhitespaceChar(before);
    const afterIsWhitespace = isWhitespaceChar(after);
    const beforeIsPunctuation = isPunctuationChar(before);
    const afterIsPunctuation = isPunctuationChar(after);
    const leftFlanking =
      !afterIsWhitespace &&
      (!afterIsPunctuation || beforeIsWhitespace || beforeIsPunctuation);
    const rightFlanking =
      !beforeIsWhitespace &&
      (!beforeIsPunctuation || afterIsWhitespace || afterIsPunctuation);
    // attentionMarkers 放宽：紧邻另一个强调标记（`*` / `_` / GFM 的 `~`）时无条件开/闭
    const openFlanking = leftFlanking || isAttentionMarker(after);
    const closeFlanking = rightFlanking || isAttentionMarker(before);
    // GFM 删除线只认 1~2 个波浪线，3 个及以上按字面量处理
    const supported = char !== "~" || length <= 2;
    if (supported) {
      // 逐字符对齐 micromark：
      // - `*` 用 attention.js 的 open/close（含 attentionMarkers 放宽）；
      // - `_` 额外要求邻居是空白/标点，否则 `foo_bar_baz` 会被当成强调；
      // - `~` 走 gfm-strikethrough 的独立判定，**不做** attentionMarkers 放宽
      //   （`a~中~a` 里的单个 `~` 因此仍是删除线）。
      const beforeIsBoundary = beforeIsWhitespace || beforeIsPunctuation;
      const afterIsBoundary = afterIsWhitespace || afterIsPunctuation;
      let canOpen: boolean;
      let canClose: boolean;
      if (char === "*") {
        canOpen = openFlanking;
        canClose = closeFlanking;
      } else if (char === "_") {
        canOpen = openFlanking && (beforeIsBoundary || !closeFlanking);
        canClose = closeFlanking && (afterIsBoundary || !openFlanking);
      } else {
        canOpen = leftFlanking;
        canClose = rightFlanking;
      }
      if (canOpen || canClose) {
        runs.push({
          char,
          start: i,
          length,
          remaining: length,
          openUsed: 0,
          closeUsed: 0,
          canOpen,
          canClose,
          segment: segments[i],
        });
      }
    }
    i = end;
  }
  return runs;
}

/**
 * 判断这对开/闭定界符串是否必须跳过（继续向更早的开串回溯），按渲染器的两条规则：
 *
 * - CommonMark「rule of three」：可开可闭的串参与配对，且两者剩余长度之和是 3 的倍数、
 *   闭串长度不是 3 的倍数时不成对（`**a*b**` 的 `*b*` 只能当字面量）；
 * - GFM 删除线：开、闭定界符串长度必须完全相等，`~a~~` 这类不等的按字面量保留。
 */
function shouldSkipPair(opener: DelimiterRun, closer: DelimiterRun): boolean {
  if (closer.char === "~" && opener.length !== closer.length) return true;
  if (!opener.canClose && !closer.canOpen) return false;
  if (closer.remaining % 3 === 0) return false;
  return (opener.remaining + closer.remaining) % 3 === 0;
}

/**
 * 给每个字符位置标上所属的行内作用域：链接文本内部是嵌套作用域，取最内层；0 为根作用域。
 *
 * 链接文本是一段独立的 inline 解析范围（CommonMark 的 `stack_bottom` 语义），
 * 里面的定界符不能与外面的配对：`*foo [bar*](/url)` 在编辑器里是 `*foo bar*`，
 * 平铺在整行上配对会把两个可见的 `*` 一起删掉。
 */
function buildLinkTextSegments(
  length: number,
  ranges: ReadonlyArray<readonly [number, number]>,
): Int32Array {
  const segments = new Int32Array(length);
  if (ranges.length === 0) return segments;

  // 外层先入栈（同一起点时长的在前）
  const ordered = [...ranges].sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const stack: Array<{ id: number; end: number }> = [];
  let cursor = 0;
  for (let i = 0; i < length; i += 1) {
    while (stack.length > 0 && stack[stack.length - 1].end <= i) stack.pop();
    while (cursor < ordered.length && ordered[cursor][0] <= i) {
      if (ordered[cursor][1] > i) stack.push({ id: cursor + 1, end: ordered[cursor][1] });
      cursor += 1;
    }
    segments[i] = stack.length > 0 ? stack[stack.length - 1].id : 0;
  }
  return segments;
}

/** 一对已成立的开/闭定界符：`[start, end]` 是用于交叉检测的外沿区间，`positions` 是要删的下标 */
interface ResolvedDelimiterPair {
  char: string;
  start: number;
  end: number;
  positions: number[];
}

/**
 * 对同一作用域内的定界符串配对：闭合优先、就近匹配开定界符，每次只消费 run 的一部分
 * ——这样 `**bold *italic***` 里共享的三连星号也能按「内层先闭合、剩余交给外层」正确拆开。
 */
function resolveDelimiterGroup(runs: DelimiterRun[]): ResolvedDelimiterPair[] {
  const pairs: ResolvedDelimiterPair[] = [];
  const openers: Record<string, number[]> = { "*": [], "_": [], "~": [] };

  // 成立一对后，落在两者之间的开串已经进了该强调内部，不能再与更晚的闭串配对
  // （CommonMark 的交叉定界符规则：`*foo _bar* baz_` → `foo _bar baz_`，只保留先解析的那对）。
  const discardInnerOpeners = (from: number, to: number): void => {
    for (const stack of Object.values(openers)) {
      for (let i = stack.length - 1; i >= 0; i -= 1) {
        const start = runs[stack[i]].start;
        if (start > from && start < to) stack.splice(i, 1);
      }
    }
  };

  runs.forEach((run, index) => {
    if (run.canClose) {
      const stack = openers[run.char];
      let cursor = stack.length - 1;
      while (run.remaining > 0 && cursor >= 0) {
        const opener = runs[stack[cursor]];
        if (shouldSkipPair(opener, run)) {
          // 换更早的开串：被跳过的保留在栈里，可能配给别的闭串
          cursor -= 1;
          continue;
        }
        // 两侧都够 2 个按粗体/删除线消费，否则按斜体消费
        const use = opener.remaining >= 2 && run.remaining >= 2 ? 2 : 1;
        const positions: number[] = [];
        for (let k = 0; k < use; k += 1) {
          positions.push(opener.start + opener.length - opener.openUsed - k - 1);
          positions.push(run.start + run.closeUsed + k);
        }
        pairs.push({
          char: run.char,
          start: Math.min(...positions),
          end: Math.max(...positions),
          positions,
        });
        opener.openUsed += use;
        run.closeUsed += use;
        opener.remaining -= use;
        run.remaining -= use;
        discardInnerOpeners(opener.start, run.start);
        if (opener.remaining <= 0) {
          stack.splice(cursor, 1);
        }
        cursor = stack.length - 1;
      }
    }
    if (run.canOpen && run.remaining > 0) openers[run.char].push(index);
  });

  return pairs;
}

/**
 * 丢掉互相交叉的**不同字符**配对（如 `*a~b*c~d`）：渲染器在不同分隔符的交叉场景里
 * 只保留其中一种配对，但选择规则随实现而变、无法逐例复现；
 * 这里宁可两边都不删——保留定界符只会让大纲多显示一个 `*`，
 * 而猜错方向会把编辑器里可见的字符删掉（PR #434 阻塞项的原始症状）。
 */
function discardCrossingPairs(pairs: ResolvedDelimiterPair[]): ResolvedDelimiterPair[] {
  const dropped = new Array<boolean>(pairs.length).fill(false);
  for (let i = 0; i < pairs.length; i += 1) {
    if (dropped[i]) continue;
    for (let j = i + 1; j < pairs.length; j += 1) {
      if (dropped[j]) continue;
      const a = pairs[i];
      const b = pairs[j];
      if (a.char === b.char) continue;
      const crosses =
        (a.start < b.start && b.start < a.end && a.end < b.end) ||
        (b.start < a.start && a.start < b.end && b.end < a.end);
      if (crosses) {
        dropped[i] = true;
        dropped[j] = true;
        break;
      }
    }
  }
  return pairs.filter((_, index) => !dropped[index]);
}

/**
 * 摘掉强调/删除线的定界符，只保留可见文本。
 *
 * 先在各自的行内作用域内配对（见 `buildLinkTextSegments`），再丢掉交叉配对，最后落地删除标记。
 *
 * 已知偏差（`tests/unit/outline.test.ts` 用双路用例钉住当前输出，方向逐条标注）：
 * - `_@.b\w(a_/[-("`：**多删可见字符**。GFM 的邮箱自动链接字面量会把紧邻前面的 `_`
 *   回溯成邮箱本地部分（`_@.b` 整体进链接），本实现只认尖括号邮箱，这个 `_` 仍参与配对；
 * - `w][](#`©)_w_-(`b`：**双向混合**。micromark 的 label 解析在代码段与裸括号交错时会丢掉
 *   `[]()` 并保留反引号，本实现反过来（保留 `[]()`、删掉反引号）；
 * - `w :[*~w<. *©.-~*`：**双向混合**。同字符 `~` 先成对后，`discardInnerOpeners` 把夹在中间的
 *   `*` 开串丢弃，于是 `*` 配到更外层的 `*`；micromark 的 delimiter stack 在同一位置选择了
 *   更靠内的 `*` 对；
 * - `**#www.a.b/r*s**见`：**多保留定界符**。micromark 在 `**` 紧贴路径处把 URL 边界收得更短
 *   （只到 `…/r`），路径里的 `*` 于是参与配对、把外层 `**` 也一起消化掉，渲染成 `#www.a.b/r*s见`；
 *   本实现把整段路径当字面量（`syntax`），`**` 与路径内的 `*` 都不参与配对，原样保留。
 * 这些形态都只在纯标点 / URL 紧贴标记的串里出现（正常文档无自然入口），逐字复现需要移植
 * micromark 的 label / 自动链接 / 定界符栈三套状态机，代价远大于收益。
 */
function markEmphasisDelimiters(
  raw: string,
  masks: VisibleTextMasks,
  linkTextRanges: ReadonlyArray<readonly [number, number]>,
): void {
  const segments = buildLinkTextSegments(raw.length, linkTextRanges);
  const runs = collectDelimiterRuns(raw, masks, segments);
  if (runs.length === 0) return;

  const groups = new Map<number, DelimiterRun[]>();
  for (const run of runs) {
    const group = groups.get(run.segment);
    if (group) group.push(run);
    else groups.set(run.segment, [run]);
  }

  const pairs: ResolvedDelimiterPair[] = [];
  for (const group of groups.values()) pairs.push(...resolveDelimiterGroup(group));
  for (const pair of discardCrossingPairs(pairs)) {
    for (const position of pair.positions) masks.drop[position] = 1;
  }
}

/**
 * 标出行内代码段：定界符必须是等长的反引号串（`` ``a*b`` `` 用两个反引号），
 * 内容按 CommonMark 规则「首尾各有一个空格时各去掉一个」后按字面量保留。
 *
 * 被反斜杠转义的反引号（`\``）按字面量处理，不能开启代码段。
 */
function markInlineCodeSpans(raw: string, masks: VisibleTextMasks): void {
  let index = 0;
  while (index < raw.length) {
    if (raw[index] !== "`") {
      index += 1;
      continue;
    }
    let backslashes = 0;
    for (let i = index - 1; i >= 0 && raw[i] === "\\"; i -= 1) backslashes += 1;
    if (backslashes % 2 === 1) {
      // 奇数个反斜杠表示该反引号被转义：后面按字面量处理，不开启代码段。
      index += 1;
      continue;
    }
    const fenceLength = countRun(raw, index, "`");
    const contentStart = index + fenceLength;

    let search = contentStart;
    let closeStart = -1;
    while (search < raw.length) {
      if (raw[search] === "`") {
        const run = countRun(raw, search, "`");
        if (run === fenceLength) {
          closeStart = search;
          break;
        }
        search += run;
        continue;
      }
      search += 1;
    }

    if (closeStart < 0) {
      // 没有等长闭合串：反引号按字面量保留
      index = contentStart;
      continue;
    }

    const closeEnd = closeStart + fenceLength;
    // 整段屏蔽语法判定（内容里的 `*` / `[` 都是字面量），定界符本身不进可见文本
    masks.syntax.fill(1, index, closeEnd);
    masks.drop.fill(1, index, contentStart);
    masks.drop.fill(1, closeStart, closeEnd);

    // 首尾各有一个空格且不全为空白时各去掉一个（CommonMark 规则）
    const content = raw.slice(contentStart, closeStart);
    if (
      content.length > 1 &&
      content.startsWith(" ") &&
      content.endsWith(" ") &&
      content.trim() !== ""
    ) {
      masks.drop[contentStart] = 1;
      masks.drop[closeStart - 1] = 1;
    }
    index = closeEnd;
  }
}

/**
 * 标出反斜杠转义出来的字符：`\*`、`\"` 等渲染成字面量，
 * 反斜杠本身不进可见文本，被转义的字符只保留字形、不参与语法判定。
 *
 * 行内代码里的反斜杠是字面量（`` `a\*b` `` 渲染成 `a\*b`），所以跳过语法屏蔽位。
 */
function markEscapedPunctuation(raw: string, masks: VisibleTextMasks): void {
  for (let i = 0; i < raw.length - 1; i += 1) {
    if (raw[i] !== "\\" || masks.syntax[i] === 1) continue;
    if (!ASCII_PUNCTUATION_CHAR_PATTERN.test(raw[i + 1])) continue;
    masks.drop[i] = 1;
    masks.syntax[i + 1] = 1;
    i += 1;
  }
}

/**
 * 单趟扫描出每个开定界符与其配对闭定界符的下标。
 *
 * 链接文本允许嵌套括号（`[![alt](img.png)](url)`），裸链接目标里也允许成对圆括号。
 * 若对每个开符号单独向后找配对，一行里出现大量未闭合开符号时会退化成 O(n²)；
 * 先整体配对后，后续查询都是 O(1)。没有配对成功的开符号不会进入结果表。
 */
function collectPairs(raw: string, openChar: string, closeChar: string): Map<number, number> {
  const pairs = new Map<number, number>();
  const openers: number[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    if (raw[i] === openChar) {
      openers.push(i);
    } else if (raw[i] === closeChar) {
      const open = openers.pop();
      if (open !== undefined) pairs.set(open, i);
    }
  }
  return pairs;
}

/** 从每个位置起下一个指定字符的下标（没有则为 -1），单趟反向预计算。 */
function buildNextIndex(raw: string, char: string): Int32Array {
  const next = new Int32Array(raw.length + 1);
  next[raw.length] = -1;
  for (let i = raw.length - 1; i >= 0; i -= 1) {
    next[i] = raw[i] === char ? i : next[i + 1];
  }
  return next;
}

/** 链接扫描共享的 O(1) 查询表，避免对每个链接候选重复扫描后缀。 */
interface LinkScanContext {
  /** `[` → 配对 `]` */
  bracketPairs: ReadonlyMap<number, number>;
  /** `(` → 配对 `)`（裸目标地址内的嵌套括号） */
  parenPairs: ReadonlyMap<number, number>;
  /** 从下标起下一个 `)`，没有则为 -1 */
  nextCloseParen: Int32Array;
  /** 从下标起下一个 `>`，没有则为 -1 */
  nextCloseAngle: Int32Array;
  /** 从下标起下一个空白，没有则为 -1（裸目标地址不允许空白，含成对括号内部） */
  nextWhitespace: Int32Array;
}

/**
 * 从每个位置起下一个空白字符的下标（没有则为 -1），单趟反向预计算。
 *
 * 这张表必须建在**原文**上：空白不会被转义或行内代码「变成非空白」，
 * `[t]((` + 反引号包住的 `a b` + `))` 里的空格在渲染器眼里同样让裸目标非法。
 */
function buildNextWhitespaceIndex(raw: string): Int32Array {
  const next = new Int32Array(raw.length + 1);
  next[raw.length] = -1;
  for (let i = raw.length - 1; i >= 0; i -= 1) {
    next[i] = isWhitespaceChar(raw[i]) ? i : next[i + 1];
  }
  return next;
}

/**
 * 在 `[start, end)` 内找标题的结束定界符，跳过反斜杠转义
 * （`[guide](url "the \"guide\" page")` 不能被内层的 `\"` 截断）；超出范围返回 -1。
 */
function findTitleEnd(raw: string, start: number, end: number, closeChar: string): number {
  for (let i = start; i < end; i += 1) {
    if (raw[i] === "\\") {
      i += 1;
      continue;
    }
    if (raw[i] === closeChar) return i;
  }
  return -1;
}

/**
 * 找到行内链接目标地址在 `[start, end)` 内的收尾 `)`：目标可以是 `<...>`、
 * 可含成对括号的裸地址，后面还可跟 `"title"` / `'title'` / `(title)`。
 *
 * 后缀里没有 `)` 时直接失败；裸地址里的嵌套括号用预配对表整段跳过，
 * 避免大量未闭合的 `[a](` 候选逐个扫到行尾（O(n²)）。
 */
function findInlineDestinationEnd(
  raw: string,
  start: number,
  end: number,
  scan: LinkScanContext,
): number {
  let index = start;
  while (index < end && isWhitespaceChar(raw[index])) index += 1;
  if (index >= end) return -1;

  const nextCloseParen = scan.nextCloseParen[index];
  if (nextCloseParen < 0 || nextCloseParen >= end) return -1;

  if (raw[index] === "<") {
    const closeAngle = scan.nextCloseAngle[index + 1];
    if (closeAngle < 0 || closeAngle >= end) return -1;
    index = closeAngle + 1;
  } else {
    while (index < end) {
      const char = raw[index];
      // 裸目标里的反斜杠转义整体跳过：`[t](u\)v)` 的目标是 `u)v`，收尾在最后一个 `)`
      if (
        char === "\\" &&
        index + 1 < end &&
        ASCII_PUNCTUATION_CHAR_PATTERN.test(raw[index + 1])
      ) {
        index += 2;
        continue;
      }
      if (isWhitespaceChar(char)) break;
      if (char === ")") return index;
      if (char === "(") {
        const closeParen = scan.parenPairs.get(index);
        if (closeParen === undefined || closeParen >= end) return -1;
        // 裸目标整体不允许空白，成对括号内部也不例外（`[t]((a b))` 不是链接）。
        const whitespace = scan.nextWhitespace[index];
        if (whitespace >= 0 && whitespace < closeParen) return -1;
        index = closeParen + 1;
        continue;
      }
      index += 1;
    }
  }

  while (index < end && isWhitespaceChar(raw[index])) index += 1;
  if (index < end && raw[index] === ")") return index;

  const quote = index < end ? raw[index] : undefined;
  if (quote !== '"' && quote !== "'" && quote !== "(") return -1;
  const closeQuote = findTitleEnd(raw, index + 1, end, quote === "(" ? ")" : quote);
  if (closeQuote < 0) return -1;
  index = closeQuote + 1;
  while (index < end && isWhitespaceChar(raw[index])) index += 1;
  return index < end && raw[index] === ")" ? index : -1;
}

/** CommonMark 规定引用标签最长 999 个字符，超长的文本不可能是定义表里的标签 */
const LINK_LABEL_MAX_LENGTH = 999;

/**
 * 链接引用定义的标签归一化：去首尾空白、合并内部空白、忽略大小写（CommonMark 口径）。
 */
function normalizeLinkLabel(label: string): string {
  return label.trim().replace(/\s+/g, " ").toLowerCase();
}

/**
 * 链接引用定义行 `[label]: destination`（必须有目标地址，否则不是定义）。
 */
const LINK_REFERENCE_DEFINITION_PATTERN = /^ {0,3}\[((?:[^\\[\]]|\\.)+)\]:[ \t]*(?:<[^>\n]*>|\S+)/;

/**
 * 只有 `[label]:` 的定义行。
 */
const LINK_REFERENCE_LABEL_ONLY_PATTERN = /^ {0,3}\[((?:[^\\[\]]|\\.)+)\]:[ \t]*$/;

/**
 * 跨行定义的目标行：目标地址可以写在定义的下一行（`/url`、`<...>`）。
 */
const LINK_REFERENCE_CONTINUATION_PATTERN = /^ {0,3}(?:<[^>\n]*>|\S+)[ \t]*$/;

/**
 * 取一行的链接引用定义标签；`[label]:` 后面没写目标时，允许目标落在下一行。
 */
function matchDefinitionLabel(line: string, nextLine: string | undefined): string | null {
  const single = line.match(LINK_REFERENCE_DEFINITION_PATTERN);
  if (single) return single[1];
  const labelOnly = line.match(LINK_REFERENCE_LABEL_ONLY_PATTERN);
  if (!labelOnly || nextLine === undefined) return null;
  return LINK_REFERENCE_CONTINUATION_PATTERN.test(nextLine) ? labelOnly[1] : null;
}

/**
 * 一个候选链接/图片：方括号已配对，且目标地址（或引用定义）已经解析出结束位置。
 */
interface LinkCandidate {
  /** `[` 的下标 */
  start: number;
  /** 配对 `]` 的下标 */
  textEnd: number;
  /** 整条语法结束位置（含目标/标签），即最后一个语法字符的下标 */
  consumedTo: number;
  /** 是否图片（前导 `!` 未被转义） */
  isImage: boolean;
  /** 落在引用式语法的标签段里时，指向所属候选项的 `start`（否则 undefined） */
  labelOwner?: number;
}

/**
 * 收集全部候选链接/图片（**不写任何标记**）。
 *
 * - 行内链接/图片：目标地址按 Markdown 语法扫描（不是 `[^)]*`），
 *   否则 `[guide](https://example.com/path_(part))` 会在内层 `)` 处截断、多留一个 `)`；
 * - 引用式链接/图片：`[text][ref]`、`[text][]`、`[text]`，只有在 `linkLabels`
 *   里能找到对应定义时才脱壳（定义表由文档整体扫描得到）；
 * - 标签直接取原文切片：`[a\!b]` 与 `[a!b]` 是不同标签，与渲染器一致；
 * - 每个 `[` 都看一眼，嵌套候选（`[![alt](img.png)](url)`）因此都能收到，由调用方裁决；
 * - `scan.bracketPairs` 只含配对成功的 `[`，未闭合的 `[` 查不到对应项。
 */
function collectLinkCandidates(
  raw: string,
  masks: VisibleTextMasks,
  linkLabels: ReadonlySet<string>,
  scan: LinkScanContext,
): LinkCandidate[] {
  const end = raw.length;
  const candidates: LinkCandidate[] = [];
  // 引用式语法（`[text][ref]`、`![alt][img]`）的后半段是**标签**：它算不算独立链接，
  // 取决于所属候选最后成不成立（成立时标签只是语法、不成立时标签是普通文本）。
  // 标签段先收集，扫完再统一给落在里面的候选打 `labelOwner`（第二遍见函数尾）。
  const labelRegions: Array<{ textEnd: number; consumedTo: number; owner: number }> = [];
  let index = 0;
  while (index < end) {
    if (raw[index] !== "[" || masks.syntax[index] === 1 || masks.drop[index] === 1) {
      index += 1;
      continue;
    }
    const textEnd = scan.bracketPairs.get(index);
    if (textEnd === undefined) {
      index += 1;
      continue;
    }
    const after = textEnd + 1 < end ? raw[textEnd + 1] : undefined;
    let consumedTo = -1;

    // `inner` 只在引用式语法里用得到，且标签有 999 字符上限：短式 `[text]` 与折叠引用
    // `[text][]`（标签就是文本区本身）靠 `innerLength` 判，显式引用 `[text][ref]` 靠后半段
    // 标签长度判。超长文本不是合法的引用标签，即使定义表里有同文本定义也不算命中，
    // 直接跳过切片（`"["×15000 + "]"×15000` 这类输入否则合计要做约 2.25 亿字符拷贝）。
    const innerLength = textEnd - index - 1;
    let inner: string | null = null;
    const getInner = (): string => {
      if (inner === null) inner = raw.slice(index + 1, textEnd);
      return inner;
    };
    const hasInnerLabel = (): boolean =>
      innerLength <= LINK_LABEL_MAX_LENGTH && linkLabels.has(normalizeLinkLabel(getInner()));

    if (after === "(") {
      const destEnd = findInlineDestinationEnd(raw, textEnd + 2, end, scan);
      if (destEnd >= 0) consumedTo = destEnd;
      // 行内目标解析失败不使开括号失效：`](` 未完成时 `[x]` 仍可回落短式引用
      // （CommonMark `[foo](not a link)` + `[foo]: /url` → 链接 `foo` + 字面量 `(not a link)`）。
      else if (hasInnerLabel()) consumedTo = textEnd;
    } else if (after === "[") {
      const labelEnd = scan.bracketPairs.get(textEnd + 1);
      if (labelEnd !== undefined) {
        const folded = labelEnd === textEnd + 2;
        const labelLength = folded ? innerLength : labelEnd - textEnd - 2;
        if (labelLength <= LINK_LABEL_MAX_LENGTH) {
          const label = folded ? getInner() : raw.slice(textEnd + 2, labelEnd);
          if (linkLabels.has(normalizeLinkLabel(label))) {
            consumedTo = labelEnd;
            // 标签段整体归入本条引用式语法
            labelRegions.push({ textEnd, consumedTo, owner: index });
          }
        }
      }
    } else if (hasInnerLabel()) {
      consumedTo = textEnd;
    }

    if (consumedTo >= 0) {
      // 图片的前导 `!` 一并摘掉；被转义的字面量 `\!` 是可见字符，不能当图片标记
      const isImage =
        index > 0 &&
        raw[index - 1] === "!" &&
        masks.drop[index - 1] === 0 &&
        masks.syntax[index - 1] === 0;
      candidates.push({ start: index, textEnd, consumedTo, isImage });
    }
    // 继续向内扫描：链接文本里可能还有语法
    index += 1;
  }

  // 第二遍：给落在某个标签段 `[textEnd+1, consumedTo]` 里的候选打 `labelOwner`。
  // 区间必然嵌套或不相交，按 `textEnd` 升序推进 + 栈取「最内层仍生效」的那一个，
  // 整体 O(k log k)；逐字符 `find` 在长文本 + 多标签下会退化成 O(n·k)。
  if (labelRegions.length > 0 && candidates.length > 0) {
    const regions = [...labelRegions].sort(
      (a, b) => a.textEnd - b.textEnd || b.consumedTo - a.consumedTo,
    );
    const active: typeof regions = [];
    let cursor = 0;
    for (const candidate of [...candidates].sort((a, b) => a.start - b.start)) {
      while (cursor < regions.length && regions[cursor].textEnd < candidate.start) {
        active.push(regions[cursor]);
        cursor += 1;
      }
      while (active.length > 0 && active[active.length - 1].consumedTo < candidate.start) {
        active.pop();
      }
      if (active.length > 0) candidate.labelOwner = active[active.length - 1].owner;
    }
  }
  return candidates;
}

/**
 * 由内向外裁决「链接不能套链接」：链接文本里已经有一个成立的**链接**时，外层不再算链接
 * （CommonMark 不允许链接套链接，渲染器把外层当字面量：`[[文档](a.md)](u)` → `[文档](u)`）。
 * 图片可以套在链接里（`[![alt](img.png)](url)`），所以图片不屏蔽外层。
 *
 * 候选区间必然嵌套或不相交（来自括号配对表），所以按 `start` 升序过一遍栈即可：
 * 弹出时结算该候选，成立的链接顺手把「内部已有链接」标到父候选上，整体 O(k)。
 *
 * 判定只看「文本区内有没有成立的链接」，不看它的目标区是否越出外层 `]`：
 * `[[b](x](y))` 里内层 `[b](x](y)` 把外层的 `]` 吃掉，外层同样不成立（渲染器口径 `[b`）。
 */
function resolveNestedLinks(candidates: LinkCandidate[]): LinkCandidate[] {
  const resolved: LinkCandidate[] = [];
  const stack: Array<{ candidate: LinkCandidate; linksAtPush: number }> = [];
  // 已成立的链接计数：入栈时记下当时的计数，出栈时若计数涨了就说明「内部有链接」。
  // 这样一次计数就覆盖了任意深度的嵌套，不必往整条栈上打标记。
  let acceptedLinks = 0;

  const settle = (entry: { candidate: LinkCandidate; linksAtPush: number }): void => {
    const hasInnerLink = acceptedLinks > entry.linksAtPush;
    if (!entry.candidate.isImage && hasInnerLink) return;
    resolved.push(entry.candidate);
    if (!entry.candidate.isImage) acceptedLinks += 1;
  };

  for (const candidate of [...candidates].sort((a, b) => a.start - b.start)) {
    while (stack.length > 0 && stack[stack.length - 1].candidate.textEnd < candidate.start) {
      settle(stack.pop()!);
    }
    stack.push({ candidate, linksAtPush: acceptedLinks });
  }
  while (stack.length > 0) settle(stack.pop()!);
  return resolved;
}

/**
 * 标出链接/图片语法，只留可见文本。
 *
 * 裁决顺序（不能换）：
 * 1. 先只用「独立候选」裁决链接套链接 —— 引用式语法的标签（`![alt][img]` 的 `[img]`）
 *    不参与，否则它会被当成外层链接里的嵌套链接（`[![alt][img]](u)` 会退化成 `[alt](u)`）；
 * 2. 再看那些**所属候选已被拒**的标签：外层不成立时它的标签只是普通文本，
 *    要按独立链接重新裁决（`[[a]][ref]` → `[a]ref`）；
 * 3. 目标地址区 `(textEnd, consumedTo]` 里的候选不是语法（那里不参与行内解析），丢掉。
 *    必须在裁决之后过滤：外层可能因「链接套链接」被拒，那时它的 `(…)` 只是普通文本，
 *    里面的链接要照常成立（`[[a](b)](/x[z](u)/y)` → `[a](/xz/y)`）；
 * 4. 落标记：`[`、`]`、目标/标签段不可见；链接文本区间收进 `linkTextRanges`
 *    （嵌套的行内作用域，强调定界符不能跨过它的边界配对）。
 */
function markLinkSyntax(
  raw: string,
  masks: VisibleTextMasks,
  linkLabels: ReadonlySet<string>,
  scan: LinkScanContext,
  linkTextRanges: Array<[number, number]>,
  linkSyntax: Uint8Array,
): void {
  const candidates = collectLinkCandidates(raw, masks, linkLabels, scan);
  if (candidates.length === 0) return;
  // 链接语法区用差分数组累加，末尾一次前缀和写进 `linkSyntax`（整段都算语法区）。
  const linkSyntaxDelta = new Int32Array(raw.length + 1);

  const resolvedPrimary = resolveNestedLinks(
    candidates.filter((candidate) => candidate.labelOwner === undefined),
  );
  const primaryStarts = new Set(resolvedPrimary.map((candidate) => candidate.start));
  const orphanLabels = candidates.filter(
    (candidate) =>
      candidate.labelOwner !== undefined && !primaryStarts.has(candidate.labelOwner),
  );
  const resolved = resolveNestedLinks([...resolvedPrimary, ...orphanLabels]);

  // 目标区过滤：`candidate.start` 只要落在**某个** `(textEnd, consumedTo]` 里就要丢掉。
  // 「textEnd < start 的候选里 consumedTo 的最大值 ≥ start」与该条件等价，
  // 于是按 textEnd 升序推一个指针、维护前缀最大值即可，O(k log k)。
  const byTextEnd = [...resolved].sort((a, b) => a.textEnd - b.textEnd);
  const accepted: LinkCandidate[] = [];
  let cursor = 0;
  let maxTailEnd = -1;
  for (const candidate of [...resolved].sort((a, b) => a.start - b.start)) {
    while (cursor < byTextEnd.length && byTextEnd[cursor].textEnd < candidate.start) {
      maxTailEnd = Math.max(maxTailEnd, byTextEnd[cursor].consumedTo);
      cursor += 1;
    }
    if (maxTailEnd < candidate.start) accepted.push(candidate);
  }

  accepted.sort((a, b) => a.start - b.start);
  for (const candidate of accepted) {
    if (candidate.isImage) masks.drop[candidate.start - 1] = 1;
    masks.drop[candidate.start] = 1;
    masks.drop[candidate.textEnd] = 1;
    masks.drop.fill(1, candidate.textEnd + 1, candidate.consumedTo + 1);
    // 自动链接的扫描必须在整段链接语法处收尾（不能把 `](官网)` 吞进 URL，也不能把
    // 链接文本里的 `\*` 当链接内容复活）。用差分数组记区间，最后统一前缀和：O(n + k)。
    linkSyntaxDelta[candidate.start] += 1;
    linkSyntaxDelta[candidate.consumedTo + 1] -= 1;
    linkTextRanges.push([candidate.start + 1, candidate.textEnd]);
  }

  let depth = 0;
  for (let i = 0; i < raw.length; i += 1) {
    depth += linkSyntaxDelta[i];
    if (depth > 0) linkSyntax[i] = 1;
  }
}

/** 尖括号自动链接的 URI 形态：`scheme:` 前缀（CommonMark autolink） */
const AUTOLINK_URI_SCHEME_PATTERN = /^[A-Za-z][A-Za-z0-9+.-]{1,31}:/;

/**
 * 尖括号自动链接的 email 形态，按 CommonMark 的 email 正则收紧：
 * 本地部分只允许 `A-Za-z0-9.!#$%&'*+/=?^_`{|}~-`，域名只允许 ASCII 字母数字与连字符，
 * 且每段非空（`*~~]@b.c`、`a@b.` 都不能被当成自动链接，否则会把可见的 `<`/`>` 删掉）。
 */
const AUTOLINK_EMAIL_PATTERN =
  /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/;

/**
 * GFM autolink-literal 规定的「尾部标点不属于链接」集合：`?` `!` `.` `,` `:` `*` `_` `~`。
 * 这些字符必须留在链接之外——否则紧跟 URL 的 `*` / `~` 会被当成链接内部字面量，
 * 编辑器里渲染成强调、大纲里却原样显示定界符（`*详见 https://a.b*`）。
 */
const AUTOLINK_TRAILING_PUNCTUATION = "?!.,:*_~";

/** `www.` 形式的域名允许的字符（GFM：字母数字、`.`、`-`） */
const AUTOLINK_WWW_DOMAIN_CHAR_PATTERN = /[A-Za-z0-9.-]/;

/**
 * 取一个 GFM 裸链接字面量的结束位置（不含尾部不属于链接的字符）；`-1` 表示不是链接。
 *
 * 实测口径（micromark + gfm-autolink-literal，见 `tests/unit/outline.test.ts` 的自动链接用例）：
 * - run **不得跨过链接语法区**（`linkSyntax` 位）：`[https://a.b](官网)` 的 `](官网)`
 *   已经是不可见语法，被 URL 吞进来再撤销 drop 就会跑进可见文本；
 *   但**行内代码/转义**的 drop 位不算边界——`https://a.b/a\*` 里 `\*` 属于链接内容、可见；
 * - **协议形式**（`http://`、`https://`）路径段基本全吃（`*` `~` `[` `]` `(` `` ` `` `\` 都算链接内容），
 *   所以 `# 见 https://a.b/a*b*c` 里的 `*` 不能当定界符；
 * - **`www.` 形式**的域名只吃字母数字 / `.` / `-`，遇到别的字符就结束
 *   （`www.example.com\*` 的 `\*` 落在链接外、按转义渲染成 `*`）；
 * - 两种形式的**域名段**（`/`、`?`、`#` 之前）出现 `_` 时整个自动链接不成立
 *   （`https://a.b_y` 不是链接，但 `https://a.b/x_y` 是），此时返回 `-1`；
 * - 尾部标点（`?` `!` `.` `,` `:` `*` `_` `~`）与不配对的 `)` 不属于链接，
 *   否则紧跟 URL 的 `*` / `~` 会被当成链接内部字面量、强调无法闭合。
 */
function findBareAutolinkEnd(
  raw: string,
  start: number,
  schemeLength: number,
  isWww: boolean,
  masks: VisibleTextMasks,
  linkSyntax: Uint8Array,
): number {
  const end = raw.length;
  // 行内代码/转义的 drop 位一般不算边界（`https://a.b/a\*` 的 `\*` 属于链接内容、可见），
  // 但实测 `www.` 形式紧跟在**非空白、非强调标记**的字符后面时，`\` 交给转义处理：
  // `注意：www.a.b\*` → `注意：www.a.b*`，而 `见 www.a.b\*`（前置空格）与 `*www.a.b\**`
  // （前置强调标记）都渲染成 `...a.b\*`。
  const escapeIsBoundary =
    isWww && start > 0 && !isWhitespaceChar(raw[start - 1]) && !isAttentionMarker(raw[start - 1]);
  const stops = (position: number): boolean =>
    isWhitespaceChar(raw[position]) ||
    raw[position] === "<" ||
    linkSyntax[position] === 1 ||
    (escapeIsBoundary && masks.drop[position] === 1);

  // 域名段（`_` 稍后统一判定）
  let cursor = start + schemeLength;
  if (isWww) {
    while (
      cursor < end &&
      !stops(cursor) &&
      (AUTOLINK_WWW_DOMAIN_CHAR_PATTERN.test(raw[cursor]) ||
        (!escapeIsBoundary && raw[cursor] === "\\"))
    ) {
      cursor += 1;
    }
  } else {
    while (
      cursor < end &&
      !stops(cursor) &&
      raw[cursor] !== "/" &&
      raw[cursor] !== "?" &&
      raw[cursor] !== "#"
    ) {
      cursor += 1;
    }
  }
  const domainEnd = cursor;
  if (isWww && cursor < end && raw[cursor] === "_") return -1;
  // 协议形式全吃；`www.` 形式只在域名后紧跟路径 / 查询 / 锚点时继续吃
  if (!isWww || (cursor < end && !stops(cursor) && "/?#".includes(raw[cursor]))) {
    while (cursor < end && !stops(cursor)) cursor += 1;
  }

  // 尾部标点与不配对的 `)` 都不属于链接，两者要交替裁剪：
  // `https://a.b*).` 先裁 `.`、再裁不配对 `)`、再裁 `*`，否则 `*` 会被挡在链接里。
  // 括号计数一次预扫描 + 增量维护，避免每裁一个 `)` 就把整段重数一遍（那是 O(n²)）。
  let openCount = 0;
  let closeCount = 0;
  for (let i = start; i < cursor; i += 1) {
    if (raw[i] === "(") openCount += 1;
    else if (raw[i] === ")") closeCount += 1;
  }
  while (cursor > start) {
    const last = raw[cursor - 1];
    if (AUTOLINK_TRAILING_PUNCTUATION.includes(last)) {
      cursor -= 1;
      continue;
    }
    if (last === ")" && closeCount > openCount) {
      closeCount -= 1;
      cursor -= 1;
      continue;
    }
    break;
  }

  // GFM 的域名段不允许 `_`：`https://a.b_y` 整条不是自动链接（`https://a.b/x_y` 才是）。
  // 放在裁剪之后判定，`https://a.b_` 这类尾部 `_` 仍能成立为 `https://a.b` 的链接。
  if (raw.slice(start + schemeLength, Math.min(domainEnd, cursor)).includes("_")) return -1;
  return cursor;
}

/**
 * 标出自动链接：`<https://…>` / `<user@host>` 与 GFM 裸链接（`http(s)://`、`www.`）。
 *
 * 自动链接内部是**单个文本 token**，不参与行内解析：`<https://a.b/a*b*c>` 里的 `*`
 * 在编辑器里原样可见，若当成定界符配对就会被删掉。尖括号本身不可见（drop），
 * 内部按字面量保留（syntax）。
 *
 * 裸链接按 GFM 规则裁掉尾部标点与不配对的 `)`（见 `findBareAutolinkEnd`），紧跟在 URL
 * 后面的 `*` / `_` / `~` 仍参与强调配对，`*详见 https://a.b*` 才与渲染口径一致。
 *
 * 必须在链接标记之后跑：`[t](<url>)` 的目标地址已被链接语法吞掉，不能再按自动链接处理。
 */
function markAutolinks(raw: string, masks: VisibleTextMasks, linkSyntax: Uint8Array): void {
  const end = raw.length;
  let index = 0;
  while (index < end) {
    if (masks.syntax[index] === 1 || masks.drop[index] === 1) {
      index += 1;
      continue;
    }

    if (raw[index] === "<") {
      let cursor = index + 1;
      while (
        cursor < end &&
        raw[cursor] !== ">" &&
        raw[cursor] !== "<" &&
        !isWhitespaceChar(raw[cursor])
      ) {
        cursor += 1;
      }
      if (cursor < end && raw[cursor] === ">") {
        const inner = raw.slice(index + 1, cursor);
        if (AUTOLINK_URI_SCHEME_PATTERN.test(inner) || AUTOLINK_EMAIL_PATTERN.test(inner)) {
          masks.drop[index] = 1;
          masks.drop[cursor] = 1;
          for (let i = index + 1; i < cursor; i += 1) masks.syntax[i] = 1;
          // 自动链接内部整段按字面量可见：前面误判成行内代码/转义/链接而写下的 drop 位必须撤销
          masks.drop.fill(0, index + 1, cursor);
          index = cursor + 1;
          continue;
        }
      }
      index += 1;
      continue;
    }

    // GFM 裸链接：只认词首的固定前缀，避免把正文里的片段误当链接
    if (!/[A-Za-z0-9]/.test(raw[index - 1] ?? " ")) {
      const prefix = raw.slice(index, index + 8);
      const schemeLength = prefix.startsWith("https://")
        ? 8
        : prefix.startsWith("http://")
          ? 7
          : prefix.startsWith("www.")
            ? 4
            : 0;
      if (schemeLength > 0) {
        const cursor = findBareAutolinkEnd(
          raw,
          index,
          schemeLength,
          prefix.startsWith("www."),
          masks,
          linkSyntax,
        );
        // 找不到合法域名（`https://*`、`https://a`）：不是链接，按字面量处理
        if (cursor > index + schemeLength) {
          for (let i = index; i < cursor; i += 1) masks.syntax[i] = 1;
          // 链接内容里的转义/行内代码标记要撤销（`https://a.b/a\*` 的 `\*` 是字面量、可见）；
          // 链接语法区已在 findBareAutolinkEnd 里作为边界，不会被这句误清。
          masks.drop.fill(0, index, cursor);
          index = cursor;
          continue;
        }
      }
    }

    index += 1;
  }
}

/**
 * 保留纯文本，与富文本 ProseMirror 渲染的标题文本一致。
 *
 * `linkLabels` 是全文链接引用定义的标签集合：`[text][ref]` / `[text]` 只有在定义存在时才算链接。
 *
 * 全流程在原文坐标上做位图标记（见 `VisibleTextMasks`），不再把受保护片段换成占位符：
 * 强调的 flanking 读原文邻居字符，行内代码内容与转义字符只是「不参与语法判定」。
 */
function cleanMarkdownText(raw: string, linkLabels: ReadonlySet<string>): string {
  const masks: VisibleTextMasks = {
    syntax: new Uint8Array(raw.length),
    drop: new Uint8Array(raw.length),
  };
  // 先标行内代码（内容按字面量渲染），再标转义字符，最后才处理链接/图片，
  // 这样 `\*`、`\[`、代码里的 `[a](b)` 都不会被当成语法。
  markInlineCodeSpans(raw, masks);
  markEscapedPunctuation(raw, masks);

  // 链接配对在「影子字符串」上做：代码段/转义字符里的 `[` / `(` / `)` / `>` 不参与配对。
  // 空白是个例外，必须按原文判定（见 buildNextWhitespaceIndex）。
  let shadow = "";
  for (let i = 0; i < raw.length; i += 1) {
    shadow += masks.syntax[i] === 1 ? SYNTAX_SHADOW_CHAR : raw[i];
  }
  const scan: LinkScanContext = {
    bracketPairs: collectPairs(shadow, "[", "]"),
    parenPairs: collectPairs(shadow, "(", ")"),
    nextCloseParen: buildNextIndex(shadow, ")"),
    nextCloseAngle: buildNextIndex(shadow, ">"),
    nextWhitespace: buildNextWhitespaceIndex(raw),
  };
  const linkTextRanges: Array<[number, number]> = [];
  const linkSyntax = new Uint8Array(raw.length);
  markLinkSyntax(raw, masks, linkLabels, scan, linkTextRanges, linkSyntax);
  markAutolinks(raw, masks, linkSyntax);
  markEmphasisDelimiters(raw, masks, linkTextRanges);

  // 组装可见文本：丢掉语法符号，合并空白（行内代码内容里的空白保持原样）
  let text = "";
  let pendingSpace = false;
  for (let i = 0; i < raw.length; i += 1) {
    if (masks.drop[i] === 1) continue;
    const ch = raw[i];
    if (masks.syntax[i] === 0 && WHITESPACE_PATTERN.test(ch)) {
      pendingSpace = text !== "";
      continue;
    }
    if (pendingSpace) {
      text += " ";
      pendingSpace = false;
    }
    text += ch;
  }
  // 行内代码内容可能自带首尾空白，最终仍要去掉（内容只有空白的标题不算可见标题）
  return text.trim();
}

/**
 * frontmatter 最大扫描行数上限（防止用户首行写了 `---` 却未闭合时导致整篇文档所有标题被吞）。
 * 真实 YAML frontmatter 通常远小于 100 行。
 */
export const MAX_FRONTMATTER_SCAN_LINES = 100;

interface ParsedMarkdownHeading {
  level: number;
  /** 清洗后的可见文本，与编辑器渲染一致，供侧栏与导出目录使用 */
  text: string;
  /** 标题行的 Markdown 原文（不含 `#` 前缀与尾部标记），导出「原始标题结构」使用 */
  raw: string;
  offset: number;
  line: number;
}

/**
 * Markdown 源码大纲的唯一解析入口，统一 frontmatter、围栏和标题文本口径。
 * 返回干净的可见文本，供源码侧栏与导出大纲共同使用；同时保留标题原文供导出骨架使用。
 *
 * 标题文本清洗需要全文的链接引用定义表（`[ref]: url` 可能出现在标题前后任意位置），
 * 所以先收集标题原文与定义，再统一清洗。
 */
function parseMarkdownHeadings(markdown: string): ParsedMarkdownHeading[] {
  const rawHeadings: Array<{ level: number; raw: string; offset: number; line: number }> = [];
  const linkLabels = new Set<string>();
  const lines = markdown.split("\n");
  let offset = 0;
  let inFence: string | null = null;
  let inFrontmatter = false;
  let frontmatterStartLine = -1;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();

    // 文档首部 frontmatter 区域检测
    if (i === 0 && trimmed === "---") {
      inFrontmatter = true;
      frontmatterStartLine = 0;
      offset += line.length + 1;
      continue;
    }
    if (inFrontmatter) {
      if (trimmed === "---" || trimmed === "...") {
        inFrontmatter = false;
        offset += line.length + 1;
        continue;
      }
      if (i - frontmatterStartLine <= MAX_FRONTMATTER_SCAN_LINES) {
        offset += line.length + 1;
        continue;
      }

      // 未闭合 frontmatter 超限时，当前行按普通 Markdown 继续解析。
      inFrontmatter = false;
    }

    // 围栏代码块检测
    const fenceMatch = trimmed.match(/^(`{3,}|~{3,})/);
    if (fenceMatch) {
      const fence = fenceMatch[1];
      if (inFence === null) {
        inFence = fence[0].repeat(fence.length);
      } else if (fence[0] === inFence[0] && fence.length >= inFence.length) {
        inFence = null;
      }
      offset += line.length + 1;
      continue;
    }

    if (inFence === null) {
      const match = trimmed.match(/^(#{1,6})\s+/);
      // 尾部闭合序列必须由空白引出（CommonMark），且只剥一层：
      // `# C#`、`# a\#` 不吃字符；`# #` 剥完为空标题（跳过）；`# # #` 的内容是 `#`。
      const rawText = match
        ? trimmed.slice(match[1].length).replace(/(?:^|\s+)#+$/, "").trim()
        : "";
      if (match && rawText) {
        rawHeadings.push({
          level: match[1].length,
          raw: rawText,
          offset,
          line: i + 1,
        });
      } else if (!match) {
        const label = matchDefinitionLabel(line, lines[i + 1]);
        if (label) linkLabels.add(normalizeLinkLabel(label));
      }
    }

    offset += line.length + 1;
  }

  const headings: ParsedMarkdownHeading[] = [];
  for (const heading of rawHeadings) {
    const text = cleanMarkdownText(heading.raw, linkLabels);
    if (text) {
      headings.push({
        level: heading.level,
        text,
        raw: heading.raw,
        offset: heading.offset,
        line: heading.line,
      });
    }
  }
  return headings;
}

/**
 * 从 Markdown 文本中提取大纲条目（包含 offset、行号 line 等元数据）
 * 供源码模式（Source Mode）下的 OutlinePanel 渲染及同步。
 */
export function extractMarkdownOutline(
  markdown: string,
): EditorOutlineHeading[] {
  const probeStart = perfProbeStart();
  const headings = parseMarkdownHeadings(markdown).map((heading, index) => ({
    index,
    level: heading.level,
    text: heading.text,
    pos: heading.offset,
    nodeId: null,
    id: `h-${index}-${slugify(heading.text)}`,
    line: heading.line,
  }));
  perfProbeEnd("outlineExtract", probeStart);
  return headings;
}

/**
 * 适配为导出使用的偏移字段，解析规则和可见文本与源码侧栏保持一致。
 * `raw` 额外带回标题行的 Markdown 原文，供导出的「原始标题结构」段落还原语法。
 */
export function parseOutline(markdown: string): OutlineHeading[] {
  return parseMarkdownHeadings(markdown).map((heading, index) => ({
    level: heading.level,
    text: heading.text,
    raw: heading.raw,
    offset: heading.offset,
    id: `h-${index}-${slugify(heading.text)}`,
  }));
}
