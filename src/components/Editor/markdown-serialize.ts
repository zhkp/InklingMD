// 写盘前的文档规整（#268 / #272）
//
// 背景：Milkdown 的 list_item schema 是 `paragraph block*`——列表项**必须**以段落开头。
// 所以「首块是子列表」的列表项（中间态 Markdown `- - a` / `- 3. a`，源自 HTML
// `<ul><li><ul><li>a</li></ul></li></ul>`）解析后，一定带一个 schema 补出来的空段落：
// `bullet_list > list_item > [paragraph(空), sub_list]`。它不代表用户的任何内容。
//
// 而 Milkdown 的 paragraph 序列化器会把「不是文档末尾的空段落」写成字面 `<br />`
// （preset-commonmark 的 remark-preserve-empty-line 行为），于是这个补出来的空段落
// 被当成用户手写的空行落进源码：
//
//   `- - a`  →  粘贴后保存一次  →  "* <br />\n\n  * a\n"
//
// 两处危害：① 用户的 Markdown 源文件里出现原始 HTML 标签 `<br />`（源码模式可见）；
// ② 序列化插进去的空行让该列表项重开后变成松散项（list_item.spread false → true）。
//
// 修复（#268）：序列化前把这种「结构占位空段落」剔除。判据是「空段落 + 它是 list_item
// 的首个子节点 + 该列表项后面还有别的块」——此时空段落只能是 schema 补出来的占位（用户
// 无内容可对应）。重新解析同一份 Markdown 时 schema 会把它补回来，因此文本与结构无损。
//
// 为什么必须是「后面还有块」这个附加条件：唯一子节点就是空段落时，它代表的是
// 「空列表项」（裸标记 `-`）**本身的内容**，剔除后 mdast listItem 会变成没有 `children`
// 字段的空节点，mdast-util-gfm-task-list-item 的 `node.children[0]` 直接抛
// `Cannot read properties of undefined`（实测）。那种形态由下面的第二条规则处理。
//
// 修复（#272）：空列表项（裸标记 `-`，唯一子节点是空段落）反过来是**不能删段落**的，
// 但它同样会被写成 `* <br />`。这里改成「保留段落、换掉段落内容」：给段落塞一个
// **空值 html 锚点**（`html` 节点 attr `value: ""`），它在 mdast 里是 `{ type: "html" }`、
// 序列化出零长度字符串——于是段落渲染为空、列表项只剩裸标记 `*`（有序为 `1.`）。
//
//   `-`  →  保存  →  "*\n"
//
// 选 html 空值节点而不是「删段落」或塞可见字符的原因：
// - 删段落会让 mdast listItem 没有 `children`（见上），且 schema `paragraph block*` 本也
//   不允许空列表项；
// - 塞任何可见字符都会污染用户源码；
// - `html` 是 schema 里唯一「可以是原子 inline 节点、又能序列化成零长度」的类型。
//
// 修复（#284）：任务列表项（`checked` 为布尔）的空段落形态**不能**用上面的空值锚点——
// 任务列表项同样会被写成 `* [ ] <br />`，而 mdast 侧靠
// `value.replace(/^(?:[*+-]|\d+\.)([\r\n]| {1,3})/, …)` 把 `[ ] ` 插到裸标记之后：
// 空值锚点让段落渲染成空串、列表项只剩裸标记 `*`（后面既不是换行也不是空格）→ 正则匹配
// 不上 → checkbox 整块丢失（实测 `* [ ] <br />` → `*`，比保留 `<br />` 更糟）。
// 换成**非空**锚点 `<!-- -->` 即可：列表项值是 `* <!-- -->` → 正则命中 → 输出
// `* [ ] <!-- -->`，checkbox 保住；注释在渲染侧不可见（见 TASK_ITEM_ANCHOR）。
// 普通（非任务）空列表项继续用空值锚点，保持裸标记输出不变。
//
// 想验证「这个空段落是 schema 补的、不是用户写的」：任何 Markdown 形态都无法让
// list_item 以子列表开头而不被补空段落——`- - a` 与 `-\n  - a` 解析结果完全相同（实测），
// 所以修复点只能在序列化侧，转换器（html-to-markdown.ts）的输出无需改动。
//
// 注：上面与下方引用的 `* <br />` / `* * a` 是 #268/#272/#284/#286 当时的实测输出
// 记录；#497 之后无序列表沿用原文 marker（默认 `-`）、紧凑项不再在块间多插空行，
// 具体以当前测试断言为准。

// 计划稳定输出（#497）：
//
// 序列化链路里有两类与「只要用户没改，文件就别变」直接冲突的规范化：
//
// 1. `[!TIP]` / `[TOC]` 被 remark-stringify 的 `text` handler 当成普通文本
//    转义成 `\[!Tip\]` / `\[TOC\]`，外部工具（Typora / GitHub）不再识别；
// 2. 列表：preset 的 `bullet_list` / `list_item` toMarkdown 把 `spread` 原样当
//    字符串传给 mdast，mdast-util-to-markdown 只认布尔 spread（字符串 "false"
//    被当成真值 → 每项之间多出空行，紧凑列表被拆散）；bullet 标记又被统一成 `*`，
//    用户原文的 `-` / `+` 风格丢失。
//
// 修正分三层（全部由 `configureMarkdownFidelity` / 本文件导出的 schema / remark
// 插件在 Editor.tsx 与测试夹具统一装配）：
// - 解析侧：remark 插件在 mdast `list` 上记下原文 bullet 标记（mdast 自身不保留），
//   `bullet_list` 扩展 schema 改为存 `marker` attr，`spread` 序列化时还原为布尔；
// - 序列化侧：`list_item` 扩展 schema 同样把 spread 还原为布尔；自定义 remark
//   stringify handler 对 `raw` 文本原样输出、对无序列表按 `marker` 选 bullet；
// - 写盘预规整：`normalizeListPlaceholders` 处理占位空段落/空列表项。

import { Fragment, type Node as PMNode, type NodeType } from "@milkdown/kit/prose/model";
import { remarkStringifyOptionsCtx } from "@milkdown/kit/core";
import type { Ctx } from "@milkdown/kit/ctx";
import { $remark } from "@milkdown/kit/utils";
import { bulletListSchema } from "@milkdown/kit/preset/commonmark";
import { extendListItemSchemaForTask } from "@milkdown/kit/preset/gfm";

/** 新建/缺省无序列表的 bullet 标记（与 GFM 文档主流风格一致） */
const DEFAULT_BULLET_MARKER = "-";

type BulletMarker = "-" | "*" | "+";

function normalizeBulletMarker(marker: unknown): BulletMarker | undefined {
  return marker === "-" || marker === "*" || marker === "+"
    ? marker
    : undefined;
}

/** mdast 侧与 markdown 保真相关的字段（只声明用到的子集，避免引入 mdast 类型依赖） */
interface MdastLikeNode {
  type?: string;
  value?: string;
  raw?: boolean;
  ordered?: boolean;
  marker?: string;
  children?: MdastLikeNode[];
  [key: string]: unknown;
}

interface MdastStringifyStateLike {
  enter: (name: string) => () => void;
  options: {
    bullet?: string;
    bulletOther?: string;
    bulletOrdered?: string;
    rule?: string;
  };
  stack: string[];
  indexStack: number[];
  bulletCurrent?: string;
  bulletLastUsed?: string;
  containerFlow: (node: MdastLikeNode, info?: unknown) => string;
  safe: (value: string, info?: unknown) => string;
}

type MdastHandler = (
  node: MdastLikeNode,
  parent: MdastLikeNode | undefined,
  state: MdastStringifyStateLike,
  info: Record<string, unknown>,
) => string;

/**
 * 从源码偏移处读取该无序列表的原始 bullet 标记。
 * mdast position 通常直接指向 marker 字符；通用地跳过最多 3 个前导空格/制表符
 * （CommonMark 允许 0-3 个前导空格），遇到其它字符或行尾即判为不可识别。
 */
function readBulletMarkerAt(source: string, offset: number): BulletMarker | undefined {
  for (let i = offset, guard = 0; i < source.length && guard < 4; i++, guard++) {
    const ch = source[i];
    if (ch === "\n" || ch === "\r") return undefined;
    if (ch === "-" || ch === "*" || ch === "+") return ch;
    if (ch !== " " && ch !== "\t") return undefined;
  }
  return undefined;
}

function remarkBulletMarkerTransformer() {
  return (tree: unknown, file?: { value?: unknown }) => {
    const source = typeof file?.value === "string" ? file.value : "";
    if (!source) return;
    const walk = (node: unknown) => {
      if (!node || typeof node !== "object") return;
      const current = node as {
        type?: string;
        ordered?: boolean;
        marker?: string;
        position?: { start?: { offset?: number } };
        children?: unknown[];
      };
      if (current.type === "list" && !current.ordered) {
        const offset = current.position?.start?.offset;
        if (typeof offset === "number") {
          const marker = readBulletMarkerAt(source, offset);
          if (marker) current.marker = marker;
        }
      }
      if (Array.isArray(current.children)) {
        for (const child of current.children) walk(child);
      }
    };
    walk(tree);
  };
}

/**
 * remark 插件：解析前记下每个无序列表的原始 bullet 标记（`-` / `*` / `+`）。
 * remark-stringify 默认把 bullet 统一成 `*`（或 options.bullet），mdast list 节点本身
 * 不保留 marker；只有解析时从源码位置补上，序列化才能沿用用户原文风格（#497）。
 */
export const remarkBulletMarkerPlugin = $remark(
  "remarkBulletMarker",
  () => remarkBulletMarkerTransformer,
);

/** 把 PM 的 spread attr（parse 侧存的是 "true"/"false" 字符串或布尔）还原成 mdast 认的布尔 */
function spreadToBoolean(value: unknown): boolean {
  return value === true || value === "true";
}

/**
 * bullet_list 扩展 schema（#497）：
 * - 新增 `marker` attr 保存原始 bullet 标记（默认 `-`）；
 * - toMarkdown 把 spread 还原为布尔、把 marker 传给自定义 list handler。
 */
export const bulletListMarkerSchema = bulletListSchema.extendSchema((prev) => (ctx) => {
  const base = prev(ctx);
  return {
    ...base,
    attrs: {
      ...base.attrs,
      marker: { default: DEFAULT_BULLET_MARKER, validate: "string" },
    },
    parseDOM: [
      {
        tag: "ul",
        getAttrs: (dom: HTMLElement) => ({
          spread: dom instanceof HTMLElement && dom.dataset.spread === "true",
          // 复制/粘贴走 DOMSerializer→DOMParser，marker 随 data-marker 传递（#497）
          marker:
            normalizeBulletMarker(
              dom instanceof HTMLElement ? dom.getAttribute("data-marker") : null,
            ) ?? DEFAULT_BULLET_MARKER,
        }),
      },
    ],
    toDOM: (node) => {
      const marker = normalizeBulletMarker(node.attrs.marker) ?? DEFAULT_BULLET_MARKER;
      const spec = base.toDOM?.(node);
      if (!Array.isArray(spec)) return spec ?? ["ul", { "data-marker": marker }, 0];
      const attrs =
        spec[1] && typeof spec[1] === "object"
          ? { ...(spec[1] as Record<string, unknown>), "data-marker": marker }
          : { "data-marker": marker };
      return [spec[0], attrs, ...spec.slice(2)];
    },
    parseMarkdown: {
      match: ({ type, ordered }) => type === "list" && !ordered,
      runner: (state, node, type) => {
        const nodeMarker = (node as { marker?: unknown }).marker;
        const spread = node.spread != null ? `${node.spread}` : "false";
        const marker = normalizeBulletMarker(nodeMarker) ?? DEFAULT_BULLET_MARKER;
        state.openNode(type, { spread, marker }).next(node.children).closeNode();
      },
    },
    toMarkdown: {
      match: (node) => node.type.name === "bullet_list",
      runner: (state, node) => {
        const marker = normalizeBulletMarker(node.attrs.marker) ?? DEFAULT_BULLET_MARKER;
        state
          .openNode("list", undefined, {
            ordered: false,
            spread: spreadToBoolean(node.attrs.spread),
            marker,
          })
          .next(node.content)
          .closeNode();
      },
    },
  };
});

/**
 * 紧凑列表项中两个相邻块之间能否只用一个换行（spread=false）分隔。
 * CommonMark/GFM 里不少块不能打断段落/会被懒续行吞并：例如
 * - `paragraph → paragraph` 强制空行；
 * - `paragraph → ordered_list(start !== 1)` 有序列表不能打断段落；
 * - `bullet_list/blockquote/table → paragraph` 后续段落会被并入前一个块；
 * - `paragraph → hr` 可能被解析成 setext 标题。
 * 只有确认安全的相邻组合才保留紧凑，其余提升为 loose（#497 复审）。
 */
function isSafeTightAdjacent(prev: PMNode, next: PMNode): boolean {
  const prevName = prev.type.name;
  const nextName = next.type.name;
  if (prevName === "paragraph") {
    if (nextName === "bullet_list" || nextName === "ordered_list") {
      // 空列表项不能打断段落（CommonMark 规则），有序列表还要求起始编号为 1
      const firstItem = next.firstChild;
      const firstBlock = firstItem?.firstChild;
      if (!firstItem || !firstBlock) return false;
      const nonEmptyFirstItem =
        firstBlock.type.name === "paragraph"
          ? firstBlock.content.size > 0
          : true;
      if (!nonEmptyFirstItem) return false;
      if (nextName === "ordered_list") {
        return ((next.attrs.order as number | undefined) ?? 1) === 1;
      }
      return true;
    }
    return (
      nextName === "code_block" ||
      nextName === "blockquote" ||
      nextName === "heading" ||
      nextName === "table"
    );
  }
  // 围栏代码块 / ATX 标题自身以明确边界结束，后续块紧随其后仍可正确分隔
  return prevName === "code_block" || prevName === "heading";
}

/** 列表项内是否存在不能安全紧凑相邻的块对（存在则必须输出 loose） */
function hasUnsafeTightAdjacency(node: PMNode): boolean {
  let prev: PMNode | null = null;
  let unsafe = false;
  node.forEach((child) => {
    if (prev && !isSafeTightAdjacent(prev, child)) unsafe = true;
    prev = child;
  });
  return unsafe;
}

/**
 * list_item 扩展 schema（#497）：在 gfm 任务项扩展基础上，把 toMarkdown 的
 * spread 统一还原为布尔（字符串 "false" 是 truthy，会被 mdast-util-to-markdown
 * 当成松散项处理）。同时把无法安全紧凑相邻的块对提升为 loose，避免重解析改变块归属。
 */
export const listItemSpreadSchema = extendListItemSchemaForTask.extendSchema((prev) => (ctx) => {
  const base = prev(ctx);
  return {
    ...base,
    toMarkdown: {
      match: (node) => node.type.name === "list_item",
      runner: (state, node) => {
        const spread =
          spreadToBoolean(node.attrs.spread) || hasUnsafeTightAdjacency(node);
        const checked = node.attrs.checked;
        if (typeof checked === "boolean") {
          state.openNode("listItem", undefined, {
            label: node.attrs.label,
            listType: node.attrs.listType,
            spread,
            checked,
          });
        } else {
          state.openNode("listItem", undefined, { spread });
        }
        state.next(node.content).closeNode();
      },
    },
  };
});

/** raw 文本（`[TOC]` / callout 标记）：原样输出，不经过 remark-stringify 的转义 */
function createTextHandler(fallback?: MdastHandler): MdastHandler {
  return (node, parent, state, info) => {
    if (node.raw === true && typeof node.value === "string") return node.value;
    if (fallback) return fallback(node, parent, state, info);
    if (typeof node.value !== "string") return "";
    if (/^[^*_\\]*\s+$/.test(node.value)) return node.value;
    return state.safe(node.value, { ...info, encode: [] });
  };
}

/**
 * 自定义 mdast list handler（#497）：默认 handler 的 bullet 只能来自全局 options，
 * 无法按节点还原原文 marker。这里沿用 mdast-util-to-markdown 的 bullet 冲突/转义
 * 规则，只在无序列表且节点带有合法 marker 时优先使用 node.marker。
 */
function renderList(
  node: MdastLikeNode,
  parent: MdastLikeNode | undefined,
  state: MdastStringifyStateLike,
  info: Record<string, unknown>,
  initialBullet: string,
): string {
  const exit = state.enter("list");
  const bulletCurrent = state.bulletCurrent;
  let bullet = initialBullet;
  const bulletOther = node.ordered
    ? bullet === "."
      ? ")"
      : "."
    : (state.options.bulletOther ?? (bullet === "*" ? "-" : "*"));
  let useDifferentMarker = Boolean(
    parent && state.bulletLastUsed && bullet === state.bulletLastUsed,
  );

  if (!node.ordered) {
    const firstListItem = node.children?.[0];
    if (
      (bullet === "*" || bullet === "-") &&
      firstListItem &&
      (!firstListItem.children || !firstListItem.children[0]) &&
      state.stack[state.stack.length - 1] === "list" &&
      state.stack[state.stack.length - 2] === "listItem" &&
      state.stack[state.stack.length - 3] === "list" &&
      state.stack[state.stack.length - 4] === "listItem" &&
      state.indexStack[state.indexStack.length - 1] === 0 &&
      state.indexStack[state.indexStack.length - 2] === 0 &&
      state.indexStack[state.indexStack.length - 3] === 0
    ) {
      useDifferentMarker = true;
    }
    const rule = state.options.rule || "*";
    if (rule === bullet && firstListItem) {
      for (const item of node.children ?? []) {
        if (
          item?.type === "listItem" &&
          item.children?.[0] &&
          item.children[0].type === "thematicBreak"
        ) {
          useDifferentMarker = true;
          break;
        }
      }
    }
  }

  if (useDifferentMarker) bullet = bulletOther;
  state.bulletCurrent = bullet;
  const value = state.containerFlow(node, info);
  state.bulletLastUsed = bullet;
  state.bulletCurrent = bulletCurrent;
  exit();
  return value;
}

function createListHandler(): MdastHandler {
  return (node, parent, state, info) => {
    if (node.ordered) {
      const bullet = state.options.bulletOrdered || ".";
      return renderList(node, parent, state, info, bullet === ")" ? ")" : ".");
    }
    const marker =
      normalizeBulletMarker(node.marker) ??
      normalizeBulletMarker(state.options.bullet) ??
      "*";
    return renderList(node, parent, state, info, marker);
  };
}

/**
 * 在 Milkdown 编辑器 config 中装配（#497）：与 `remarkBulletMarkerPlugin`、
 * `bulletListMarkerSchema`、`listItemSpreadSchema` 一起使用，保证解析/序列化
 * 往返不丢失 callout/TOC 原文语法与列表紧凑/标记风格。
 */
export function configureMarkdownFidelity(ctx: Ctx): void {
  ctx.update(remarkStringifyOptionsCtx, (options) => {
    const current = (options ?? {}) as {
      handlers?: Record<string, MdastHandler | undefined>;
      [key: string]: unknown;
    };
    const prevHandlers = current.handlers ?? {};
    return {
      ...current,
      handlers: {
        ...prevHandlers,
        text: createTextHandler(prevHandlers.text),
        list: createListHandler(),
      },
    } as unknown as typeof options;
  });
}

/** list_item 首部、且其后还有块的空段落 = schema 补出来的结构占位段落（#268） */
function hasPlaceholderParagraph(node: PMNode): boolean {
  return (
    node.type.name === "list_item" &&
    node.childCount > 1 &&
    node.firstChild !== null &&
    node.firstChild.type.name === "paragraph" &&
    node.firstChild.content.size === 0
  );
}

/** 唯一子节点是空段落的 list_item = 空列表项（裸标记 `-`）（#272） */
function isEmptyListItem(node: PMNode): boolean {
  return (
    node.type.name === "list_item" &&
    node.childCount === 1 &&
    node.firstChild !== null &&
    node.firstChild.type.name === "paragraph" &&
    node.firstChild.content.size === 0
  );
}

/** 任务列表项（GFM `[ ]` / `[x]`）：空段落形态要用非空锚点，见 TASK_ITEM_ANCHOR（#284） */
function isTaskListItem(node: PMNode): boolean {
  return typeof node.attrs.checked === "boolean";
}

/**
 * 任务列表项空段落的**非空**锚点（#284）。
 *
 * 为什么不能空：见文件头「修复（#284）」——空值锚点会让 mdast 侧的任务项正则匹配不上，
 * checkbox 整块丢失。
 * 为什么用 `<!-- -->`：与 #249 / #264 / #266 / #273 同一个锚点，html-view 的白名单遍历
 * 只保留文本与元素节点、注释被丢弃，在编辑器里不产生可见字符（往返 parse → serialize 幂等）。
 */
const TASK_ITEM_ANCHOR = "<!-- -->";

/**
 * 把空列表项的段落内容换成 html 锚点，让它序列化成零长度（普通项）或纯注释（任务项）。
 *
 * 锚点只在写盘副本上存在，编辑器里的文档仍是原来的空段落，因此不影响编辑态。
 */
function anchorEmptyListItem(node: PMNode, htmlType: NodeType, anchor: string): PMNode {
  const paragraph = node.firstChild!;
  return node.copy(
    Fragment.fromArray([
      paragraph.type.create(paragraph.attrs, Fragment.fromArray([htmlType.create({ value: anchor })])),
    ]),
  );
}

function rebuild(node: PMNode, htmlType: NodeType | undefined): PMNode {
  if (node.isLeaf || node.childCount === 0) return node;

  if (htmlType && isEmptyListItem(node)) {
    // 任务项必须用非空锚点，否则 checkbox 会在 mdast 侧的正则里丢掉（#284）
    return anchorEmptyListItem(node, htmlType, isTaskListItem(node) ? TASK_ITEM_ANCHOR : "");
  }

  const children: PMNode[] = [];
  node.forEach((child, _offset, index) => {
    if (index === 0 && hasPlaceholderParagraph(node)) {
      // 任务项的首部空段落**不能**剔除（#286）：GFM 的 checkbox 前缀要求 listItem.children[0]
      // 是段落（mdast-util-gfm-task-list-item 的 checkable 判据），剔除后前缀整块丢失——
      // 实测 `* [ ] <br />\n  * 子项` 保存成 `* * 子项`，勾选项永久退化成普通列表。
      // 改成给空段落填 TASK_ITEM_ANCHOR（非空）：段落保留、标记有处依附，checkbox 不再丢。
      if (htmlType && isTaskListItem(node)) {
        const paragraph = node.firstChild!;
        children.push(
          paragraph.type.create(
            paragraph.attrs,
            Fragment.fromArray([htmlType.create({ value: TASK_ITEM_ANCHOR })]),
          ),
        );
        return;
      }
      return;
    }
    children.push(rebuild(child, htmlType));
  });
  return node.copy(Fragment.fromArray(children));
}

/**
 * 写盘前的列表项规整：
 * 1. 剔除列表项首部的结构占位空段落（#268），避免字面 `<br />` 与意外的松散项；
 *    **任务项除外**——剔除会让 GFM 的 checkbox 前缀失去可依附的段落而整块丢失，
 *    故任务项保留段落并填非空锚点（#286）；
 * 2. 空列表项改写成 html 锚点，避免裸标记被写成 `* <br />`（#272）：
 *    普通项用空值锚点序列化成裸标记，任务项用非空锚点保住 checkbox（#284）。
 *
 * 文档里没有这两种形态时原样返回**同一个** doc 实例（不做任何重建），
 * 避免给「每次保存/防抖序列化都要跑一遍」的路径增加无谓开销。
 */
export function normalizeListPlaceholders(doc: PMNode): PMNode {
  const htmlType = doc.type.schema?.nodes?.html;
  let found = false;
  doc.descendants((node) => {
    if (found) return false;
    if (hasPlaceholderParagraph(node) || (htmlType && isEmptyListItem(node))) {
      found = true;
    }
    return !found;
  });
  return found ? rebuild(doc, htmlType) : doc;
}
