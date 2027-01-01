// callout 提示框
// 支持 GFM 风格的 callout 语法：
//   > [!NOTE]
//   > 内容
//   > [!WARNING]
//   > 内容
//   > [!TIP]
//   > 内容
//   > [!IMPORTANT]
//   > 内容
// remark 插件识别 blockquote 首行的 [!TYPE] 标记，转换为 callout 节点；
// 渲染时根据 type 应用不同图标和配色；序列化时还原为 `> [!TYPE]` 语法。
// 普通 blockquote（无 [!TYPE] 标记）不受影响，仍走 commonmark 的 blockquote。

import { $nodeSchema, $remark, $view } from "@milkdown/kit/utils";
import type { NodeView, NodeViewConstructor } from "@milkdown/kit/prose/view";
import type { Node } from "@milkdown/kit/prose/model";
import type { EditorView as PMView } from "@milkdown/kit/prose/view";

/** 支持的 callout 类型 */
export type CalloutType = "note" | "warning" | "tip" | "important";

/** 类型元数据：图标 + 标题 + CSS class */
const CALLOUT_META: Record<CalloutType, { icon: string; title: string; cls: string }> = {
  note: { icon: "ℹ️", title: "注意", cls: "callout-note" },
  warning: { icon: "⚠️", title: "警告", cls: "callout-warning" },
  tip: { icon: "💡", title: "技巧", cls: "callout-tip" },
  important: { icon: "❗", title: "重要", cls: "callout-important" },
};

/** 把字符串规范化为 callout 类型，无法识别时返回 null */
function parseCalloutType(raw: string): CalloutType | null {
  const t = raw.trim().toLowerCase();
  if (t === "note" || t === "info") return "note";
  if (t === "warning" || t === "caution") return "warning";
  if (t === "tip" || t === "hint") return "tip";
  if (t === "important") return "important";
  return null;
}

/** 仅接受合法 `[!WORD]` 标记，DOM 解析/复制粘贴时非法值回退空串 */
function normalizeCalloutMarker(raw: string | null): string {
  return typeof raw === "string" && /^\[!\w+\]$/.test(raw) ? raw : "";
}

/**
 * callout 块节点。
 * - group: block
 * - content: block+（允许内部放任意块，如段落、列表、代码块）
 * - isolating: true，避免回车时 callout 标记被破坏
 */
export const calloutSchema = $nodeSchema("callout", () => ({
  group: "block",
  content: "block+",
  defining: true,
  isolating: true,
  attrs: {
    calloutType: { default: "note", validate: "string" },
    /** 原文里的 `[!TYPE]` 标记（保留大小写/别名，如 `[!TIP]` / `[!Hint]`）（#497） */
    marker: { default: "", validate: "string" },
  },
  parseDOM: [
    {
      tag: "div[data-callout]",
      getAttrs: (dom: HTMLElement) => ({
        calloutType: (dom.getAttribute("data-callout-type") ?? "note") as CalloutType,
        marker: normalizeCalloutMarker(dom.getAttribute("data-callout-marker")),
      }),
    },
  ],
  toDOM: (node: Node) => {
    const t = (node.attrs.calloutType as CalloutType) ?? "note";
    const meta = CALLOUT_META[t] ?? CALLOUT_META.note;
    return [
      "div",
      {
        class: `callout-block ${meta.cls}`,
        "data-callout": "",
        "data-callout-type": t,
        // 复制/粘贴走 DOMSerializer→DOMParser，marker 必须随 DOM 传递（#497）
        "data-callout-marker":
          typeof node.attrs.marker === "string" ? node.attrs.marker : "",
      },
      0,
    ];
  },
  parseMarkdown: {
    match: (node) => node.type === "callout",
    runner: (state, node, type) => {
      const t = parseCalloutType((node.calloutType as string) ?? "note") ?? "note";
      const marker = typeof node.marker === "string" ? node.marker : "";
      state.openNode(type, { calloutType: t, marker });
      state.next(node.children);
      state.closeNode();
    },
  },
  toMarkdown: {
    match: (node) => node.type.name === "callout",
    runner: (state, node) => {
      const t = (node.attrs.calloutType as CalloutType) ?? "note";
      // 优先使用解析时保留的原始标记（大小写/别名原样）；新建的 callout 用大写规范写法
      const marker =
        typeof node.attrs.marker === "string" && /^\[!\w+\]$/.test(node.attrs.marker)
          ? node.attrs.marker
          : `[!${t.toUpperCase()}]`;
      // 序列化为 blockquote + 首行 `[!TYPE]`（Obsidian/GitHub 通用写法，不转义）。
      // 首段非空时把标记合并进同一段落并用换行分隔，避免原实现把标记单独放一段后
      // 多出 `>` 空引用行（#497）。
      // 首段为空（空 callout）或首块不是段落时必须让 marker 独占一段，且**不能**
      // 把 blockquote 设成 spread:false：那会把 callout 内列表/表格/引用/段落之间
      // 的块间空行全部压掉，重解析会吞并后续块甚至丢列表（#497 复审）。
      state.openNode("blockquote");
      const first = node.firstChild;
      if (first && first.type.name === "paragraph" && first.content.size > 0) {
        state.openNode("paragraph");
        state.addNode("text", undefined, `${marker}\n`, { raw: true });
        state.next(first.content);
        state.closeNode();
        for (let i = 1; i < node.childCount; i++) state.next(node.child(i));
      } else {
        state.openNode("paragraph");
        state.addNode("text", undefined, marker, { raw: true });
        state.closeNode();
        for (let i = 0; i < node.childCount; i++) {
          const child = node.child(i);
          // 空首段已被 marker 段吸收，不再输出空段落（否则产生多余 `>` 空行）
          if (i === 0 && child.type.name === "paragraph") continue;
          state.next(child);
        }
      }
      state.closeNode();
    },
  },
}));

/**
 * remark 插件：识别 blockquote 首行的 [!TYPE] 标记，转为 callout 节点。
 * 支持两种写法：
 *   1. [!TYPE] 独占首行（序列化往返格式）：
 *        > [!NOTE]
 *        > 内容
 *   2. [!TYPE] 后紧跟内容（Obsidian 常见写法）：
 *        > [!NOTE] 内容
 * 只从首个文本节点读取标记，其余行内节点（加粗/链接等）原样保留为 callout
 * 首段内容（#497：旧实现把所有子节点拼成纯文本，会丢失第一行的行内格式）。
 * 无法识别的类型或无 [!TYPE] 标记的 blockquote 保持原样。
 */
function remarkCalloutTransformer() {
  return (tree: { children?: unknown[] }) => {
    if (!tree || !Array.isArray(tree.children)) return;
    tree.children = tree.children.map((child) => {
      if (typeof child !== "object" || child === null) return child;
      const c = child as { type?: string; children?: unknown[] };
      if (c.type !== "blockquote" || !Array.isArray(c.children)) return child;
      const first = c.children[0] as
        | {
            type?: string;
            children?: Array<{
              type?: string;
              value?: string;
              [key: string]: unknown;
            }>;
          }
        | undefined;
      if (!first || first.type !== "paragraph" || !Array.isArray(first.children)) {
        return child;
      }
      const firstText = first.children[0];
      if (!firstText || firstText.type !== "text" || typeof firstText.value !== "string") {
        return child;
      }
      // 首段以 [!TYPE] 开头即匹配（兼容独占行与后跟内容两种写法）
      const m = /^\[!(\w+)\]/.exec(firstText.value);
      if (!m) return child;
      const t = parseCalloutType(m[1]);
      if (!t) return child;
      // 标记之后同一行/下一行的剩余文本（去首尾空白）作为 callout 首段内容
      const afterSameLine = firstText.value
        .slice(m[0].length)
        .replace(/^[ \t]+/, "")
        .replace(/^\r?\n[ \t]*/, "");
      const restInline = first.children.slice(1);
      // 标记独占首行时，解析器会把紧跟的行分隔（break/softbreak）也塞进首段；
      // 它不是内容，直接丢弃，否则 callout 内容开头会多出一个硬换行（#497）。
      let inlineStart = 0;
      if (!afterSameLine) {
        while (inlineStart < restInline.length) {
          const t = restInline[inlineStart]?.type;
          if (t === "break" || t === "softbreak") inlineStart++;
          else break;
        }
      }
      const firstParagraphChildren: Array<Record<string, unknown>> = [];
      if (afterSameLine) {
        firstParagraphChildren.push({ type: "text", value: afterSameLine });
      }
      for (const cc of restInline.slice(inlineStart)) {
        firstParagraphChildren.push(cc as Record<string, unknown>);
      }
      const rest = c.children.slice(1);
      if (firstParagraphChildren.length > 0) {
        while (
          firstParagraphChildren[0]?.type === "text" &&
          typeof firstParagraphChildren[0].value === "string" &&
          (firstParagraphChildren[0].value as string).trim() === ""
        ) {
          firstParagraphChildren.shift();
        }
        if (firstParagraphChildren.length > 0) {
          rest.unshift({ type: "paragraph", children: firstParagraphChildren });
        }
      }
      return {
        type: "callout",
        calloutType: t,
        marker: m[0],
        children: rest.length > 0 ? rest : [{ type: "paragraph", children: [] }],
      };
    });
  };
}

export const remarkCalloutPlugin = $remark("remarkCallout", () => remarkCalloutTransformer);

/** callout 节点视图：渲染带图标和标题的提示框 */
function createCalloutView(): NodeViewConstructor {
  return (node: Node, _view: PMView): NodeView => {
    const t = (node.attrs.calloutType as CalloutType) ?? "note";
    const meta = CALLOUT_META[t] ?? CALLOUT_META.note;

    const dom = document.createElement("div");
    dom.className = `callout-block ${meta.cls}`;
    dom.setAttribute("data-callout", "");
    dom.setAttribute("data-callout-type", t);

    const header = document.createElement("div");
    header.className = "callout-header";
    header.contentEditable = "false";

    const icon = document.createElement("span");
    icon.className = "callout-icon";
    icon.textContent = meta.icon;

    const title = document.createElement("span");
    title.className = "callout-title";
    title.textContent = meta.title;

    header.appendChild(icon);
    header.appendChild(title);
    dom.appendChild(header);

    // 内容容器：ProseMirror 会把子节点渲染到这里
    const content = document.createElement("div");
    content.className = "callout-content";
    dom.appendChild(content);

    return {
      dom,
      contentDOM: content,
      // calloutType 变化时更新头部
      update: (newNode: Node) => {
        if (newNode.type !== node.type) return false;
        const newT = (newNode.attrs.calloutType as CalloutType) ?? "note";
        if (newT === t) return true;
        const newMeta = CALLOUT_META[newT] ?? CALLOUT_META.note;
        dom.className = `callout-block ${newMeta.cls}`;
        dom.setAttribute("data-callout-type", newT);
        icon.textContent = newMeta.icon;
        title.textContent = newMeta.title;
        return true;
      },
      ignoreMutation: (m) => {
        // 头部非 contentDOM 的变更忽略
        if (m.type === "attributes") return true;
        return false;
      },
    };
  };
}

export const calloutView = $view(calloutSchema.node, () => createCalloutView());
