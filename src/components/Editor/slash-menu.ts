// 斜杠菜单（Slash Menu）
// 在空行或行首输入 `/` 弹出块类型选择菜单，键盘上下导航，回车插入。
// 后续输入的文字作为过滤词模糊匹配命令名。
// 仅在普通段落（非代码块/非frontmatter）内触发。
// 浮层用纯 DOM 渲染，避免 React portal 跨层依赖。
// 状态从文档/选区直接推导（active/query/anchorPos），selectedIndex 单独维护。

import { Plugin, PluginKey, NodeSelection } from "@milkdown/kit/prose/state";
import type { EditorView } from "@milkdown/kit/prose/view";
import { ICON_GLYPHS, type IconGlyphName } from "../icon-data";

/** 插件状态 */
export interface SlashState {
  active: boolean;
  /** `/` 字符所在位置 */
  anchorPos: number;
  /** `/` 之后的过滤词 */
  query: string;
  /** 当前选中的命令索引（相对于过滤后的列表） */
  selectedIndex: number;
}

export interface SlashCommand {
  label: string;
  keywords: string;
  /** 线性 SVG 图标 id（几何数据见 src/components/icon-data.ts，与工具栏共用同一套） */
  icon: IconGlyphName;
  run: (view: EditorView, anchorPos: number) => void;
}

export const slashKey = new PluginKey<SlashState>("inkling-slash-menu");

const initialState: SlashState = {
  active: false,
  anchorPos: -1,
  query: "",
  selectedIndex: 0,
};

/** 判断光标是否在不应触发的节点内 */
export function isInForbiddenNode(view: EditorView): boolean {
  const { $head } = view.state.selection;
  for (let d = $head.depth; d > 0; d--) {
    const name = $head.node(d).type.name;
    if (
      name === "code_block" ||
      name === "frontmatter" ||
      name === "math_display" ||
      name === "math_inline" ||
      name === "toc" ||
      name === "callout"
    ) {
      return true;
    }
  }
  return false;
}

/** 计算光标前是否符合斜杠触发条件 */
export function detectSlash(view: EditorView): { anchorPos: number; query: string } | null {
  const { selection } = view.state;
  if (!selection.empty) return null;
  if (isInForbiddenNode(view)) return null;
  const $head = selection.$head;
  if ($head.parent.type.name !== "paragraph") return null;
  const textBefore = $head.parent.textContent.slice(0, $head.parentOffset);
  const m = /^\/(\S*)$/.exec(textBefore);
  if (!m) return null;
  return { anchorPos: $head.start() - 1, query: m[1] };
}

/** 从文档推导状态（不依赖 selectedIndex） */
export function deriveState(view: EditorView, prev: SlashState): SlashState {
  const detected = detectSlash(view);
  if (!detected) {
    return { ...initialState };
  }
  // query 变化时重置选中索引
  const selectedIndex = detected.query === prev.query ? prev.selectedIndex : 0;
  return {
    active: true,
    anchorPos: detected.anchorPos,
    query: detected.query,
    selectedIndex,
  };
}

export function matchCommand(cmd: SlashCommand, query: string): boolean {
  if (!query) return true;
  const q = query.toLowerCase();
  return (
    cmd.label.toLowerCase().includes(q) ||
    cmd.keywords.toLowerCase().includes(q)
  );
}

/** 创建命令列表 */
export function buildCommands(view: EditorView): SlashCommand[] {
  const schema = view.state.schema;
  const cmds: SlashCommand[] = [];

  /**
   * 在当前光标处插入一个块节点：
   * - 若当前段落为空（无文本），直接替换该段落为目标节点，避免多出空行
   * - 否则在当前块之后插入，并把光标移到新节点后
   * 删除 `/` 与过滤词的动作已由调用方在传入的 tr 上完成。
   */
  const insertBlockAtCursor = (
    tr: import("@milkdown/kit/prose/state").Transaction,
    node: import("@milkdown/kit/prose/model").Node,
  ) => {
    const $from = tr.selection.$from;
    const parent = $from.parent;
    // 当前在空段落内：直接替换
    if (parent.type.name === "paragraph" && parent.content.size === 0) {
      const start = $from.before($from.depth);
      tr.replaceWith(start, start + parent.nodeSize, node);
    } else {
      // 非空：插到当前块之后
      const pos = $from.after($from.depth);
      tr.insert(pos, node);
    }
  };

  // 标题 1-3
  for (let level = 1; level <= 3; level++) {
    const lv = level;
    cmds.push({
      label: `标题 ${lv}`,
      keywords: `heading h${lv} 标题`,
      icon: level === 1 ? "heading1" : level === 2 ? "heading2" : "heading3",
      run: (v, anchor) => {
        const headingType = schema.nodes.heading;
        if (!headingType) return;
        const sel = v.state.selection;
        const tr = v.state.tr.deleteRange(anchor, sel.from);
        // anchor 即段落节点位置（$head.start()-1），直接用它；
        // 不能用 $pos.before()，文档第一个节点时会抛 "there is no position before the top-level node"
        tr.setNodeMarkup(anchor, headingType, { level: lv });
        v.dispatch(tr);
        v.focus();
      },
    });
  }

  // 无序列表
  if (schema.nodes.bullet_list) {
    cmds.push({
      label: "无序列表",
      keywords: "bullet list ul 无序列表 列表",
      icon: "list",
      run: (v, anchor) => {
        const tr = v.state.tr.deleteRange(anchor, v.state.selection.from);
        const range = tr.selection.$from.blockRange(tr.selection.$to);
        // bullet_list 的 content 是 list_item+，必须同时包 list_item 这一层，
        // 否则 paragraph 直接进 bullet_list 会报 "content does not fit in gap"
        if (range) tr.wrap(range, [{ type: schema.nodes.bullet_list }, { type: schema.nodes.list_item }]);
        v.dispatch(tr.scrollIntoView());
        v.focus();
      },
    });
  }

  // 有序列表
  if (schema.nodes.ordered_list) {
    cmds.push({
      label: "有序列表",
      keywords: "ordered list ol 有序列表 编号",
      icon: "listOrdered",
      run: (v, anchor) => {
        const tr = v.state.tr.deleteRange(anchor, v.state.selection.from);
        const range = tr.selection.$from.blockRange(tr.selection.$to);
        // ordered_list 的 content 是 list_item+，同上需包两层
        if (range) tr.wrap(range, [{ type: schema.nodes.ordered_list }, { type: schema.nodes.list_item }]);
        v.dispatch(tr.scrollIntoView());
        v.focus();
      },
    });
  }

  // 引用块
  if (schema.nodes.blockquote) {
    cmds.push({
      label: "引用块",
      keywords: "quote blockquote 引用",
      icon: "quote",
      run: (v, anchor) => {
        const tr = v.state.tr.deleteRange(anchor, v.state.selection.from);
        const range = tr.selection.$from.blockRange(tr.selection.$to);
        if (range) tr.wrap(range, [{ type: schema.nodes.blockquote }]);
        v.dispatch(tr.scrollIntoView());
        v.focus();
      },
    });
  }

  // 代码块
  if (schema.nodes.code_block) {
    cmds.push({
      label: "代码块",
      keywords: "code codeblock 代码",
      icon: "code",
      run: (v, anchor) => {
        const tr = v.state.tr.deleteRange(anchor, v.state.selection.from);
        tr.setNodeMarkup(anchor, schema.nodes.code_block, { language: "text" });
        v.dispatch(tr);
        v.focus();
      },
    });
  }

  // 分割线
  if (schema.nodes.hr) {
    cmds.push({
      label: "分割线",
      keywords: "hr divider 分割线 横线",
      icon: "minus",
      run: (v, anchor) => {
        const tr = v.state.tr.deleteRange(anchor, v.state.selection.from);
        insertBlockAtCursor(tr, schema.nodes.hr.create());
        v.dispatch(tr.scrollIntoView());
        v.focus();
      },
    });
  }

  // 表格
  if (schema.nodes.table) {
    cmds.push({
      label: "表格",
      keywords: "table 表格",
      icon: "table",
      run: (v, anchor) => {
        const tr = v.state.tr.deleteRange(anchor, v.state.selection.from);
        const cell = schema.nodes.table_cell;
        const header = schema.nodes.table_header;
        const row = schema.nodes.table_row;
        // GFM 把 table_row 拆成两种节点：表头行 table_header_row（content: (table_header)*）
        // 与普通行 table_row（content: (table_cell)*）；table 的 content 要求
        // 「table_header_row table_row+」。若把 table_header 塞进 table_row，
        // 会触发 "invalid content for node table_row" 导致列宽调整等操作报错。
        const headerRow = schema.nodes.table_header_row;
        if (!cell || !header || !row || !headerRow) {
          v.dispatch(tr);
          v.focus();
          return;
        }
        // table_cell / table_header 的 contentSpec 是 paragraph（恰好一个），
        // 不能直接塞 text node，否则节点结构非法会导致 cell 无法编辑。
        const makeHeaderRow = () =>
          headerRow.create(null, [
            header.create(null, schema.nodes.paragraph.create()),
            header.create(null, schema.nodes.paragraph.create()),
          ]);
        const makeBodyRow = () =>
          row.create(null, [
            cell.create(null, schema.nodes.paragraph.create()),
            cell.create(null, schema.nodes.paragraph.create()),
          ]);
        const table = schema.nodes.table.create(null, [makeHeaderRow(), makeBodyRow()]);
        insertBlockAtCursor(tr, table);
        v.dispatch(tr.scrollIntoView());
        v.focus();
      },
    });
  }

  // 块级公式
  if (schema.nodes.math_display) {
    cmds.push({
      label: "块级公式",
      keywords: "math formula 公式 display",
      icon: "sigma",
      run: (v, anchor) => {
        const tr = v.state.tr.deleteRange(anchor, v.state.selection.from);
        const node = schema.nodes.math_display.create();
        let nodePos: number;
        // 复制 insertBlockAtCursor 的位置计算逻辑，记录插入位置以便后续选中
        const $from = tr.selection.$from;
        const parent = $from.parent;
        if (parent.type.name === "paragraph" && parent.content.size === 0) {
          const start = $from.before($from.depth);
          tr.replaceWith(start, start + parent.nodeSize, node);
          nodePos = start;
        } else {
          const pos = $from.after($from.depth);
          tr.insert(pos, node);
          nodePos = pos;
        }
        v.dispatch(tr.scrollIntoView());
        // 插入后自动选中并触发双击进入编辑模式（atom 节点空值无可视区域）
        requestAnimationFrame(() => {
          try {
            const sel = NodeSelection.create(v.state.doc, nodePos);
            v.dispatch(v.state.tr.setSelection(sel));
            const dom = v.nodeDOM(nodePos) as HTMLElement | null;
            if (dom) {
              dom.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
            }
          } catch {
            // 位置无效时静默失败
          }
        });
        v.focus();
      },
    });
  }

  // 行内公式
  if (schema.nodes.math_inline) {
    cmds.push({
      label: "行内公式",
      keywords: "math formula 公式 inline 行内",
      icon: "superscript",
      run: (v, anchor) => {
        const tr = v.state.tr.deleteRange(anchor, v.state.selection.from);
        const node = schema.nodes.math_inline.create();
        const pos = tr.selection.from;
        tr.insert(pos, node);
        v.dispatch(tr.scrollIntoView());
        // 插入后自动选中并触发双击进入编辑模式
        requestAnimationFrame(() => {
          try {
            const sel = NodeSelection.create(v.state.doc, pos);
            v.dispatch(v.state.tr.setSelection(sel));
            const dom = v.nodeDOM(pos) as HTMLElement | null;
            if (dom) {
              dom.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
            }
          } catch {
            // 位置无效时静默失败
          }
        });
        v.focus();
      },
    });
  }

  // Mermaid 图表
  if (schema.nodes.code_block) {
    cmds.push({
      label: "Mermaid 图表",
      keywords: "mermaid diagram 图表 流程图",
      icon: "workflow",
      run: (v, anchor) => {
        const tr = v.state.tr.deleteRange(anchor, v.state.selection.from);
        tr.setNodeMarkup(anchor, schema.nodes.code_block, { language: "mermaid" });
        v.dispatch(tr);
        v.focus();
      },
    });
  }

  // callout（四种类型）
  if (schema.nodes.callout) {
    const calloutTypes: Array<{ t: "note" | "warning" | "tip" | "important"; label: string; kw: string }> = [
      { t: "note", label: "提示框：注意", kw: "callout note 提示 注意 info" },
      { t: "warning", label: "提示框：警告", kw: "callout warning 提示 警告 caution" },
      { t: "tip", label: "提示框：技巧", kw: "callout tip 提示 技巧 hint" },
      { t: "important", label: "提示框：重要", kw: "callout important 提示 重要" },
    ];
    for (const ct of calloutTypes) {
      cmds.push({
        label: ct.label,
        keywords: ct.kw,
        icon: "messageSquare",
        run: (v, anchor) => {
          const tr = v.state.tr.deleteRange(anchor, v.state.selection.from);
          const callout = schema.nodes.callout.create(
            { calloutType: ct.t },
            schema.nodes.paragraph.create(),
          );
          insertBlockAtCursor(tr, callout);
          v.dispatch(tr.scrollIntoView());
          v.focus();
        },
      });
    }
  }

  // [TOC] 目录
  if (schema.nodes.toc) {
    cmds.push({
      label: "目录 [TOC]",
      keywords: "toc 目录 contents",
      icon: "listTree",
      run: (v, anchor) => {
        const tr = v.state.tr.deleteRange(anchor, v.state.selection.from);
        insertBlockAtCursor(tr, schema.nodes.toc.create());
        v.dispatch(tr.scrollIntoView());
        v.focus();
      },
    });
  }

  // YAML Front Matter
  if (schema.nodes.frontmatter) {
    cmds.push({
      label: "YAML Front Matter",
      keywords: "frontmatter yaml 元数据",
      icon: "braces",
      run: (v, anchor) => {
        v.dispatch(v.state.tr.deleteRange(anchor, v.state.selection.from));
        const doc = v.state.doc;
        if (doc.firstChild?.type.name === "frontmatter") {
          v.focus();
          return;
        }
        const fm = schema.nodes.frontmatter.create({ value: "title: \ndate: " });
        v.dispatch(v.state.tr.insert(0, fm));
        v.focus();
      },
    });
  }

  return cmds;
}

interface SlashViewHandle {
  dom: HTMLDivElement;
  list: HTMLDivElement;
  items: HTMLDivElement[];
}

/** 按 icon-data 几何数据构建线性 SVG 图标（不拼 HTML 字符串，避免 innerHTML 注入面） */
function createSvgIcon(name: IconGlyphName): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "15");
  svg.setAttribute("height", "15");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  for (const node of ICON_GLYPHS[name]) {
    const el = document.createElementNS(ns, node.tag);
    for (const [attr, value] of Object.entries(node.attrs)) {
      el.setAttribute(attr, String(value));
    }
    svg.appendChild(el);
  }
  return svg;
}

function renderPopup(
  handle: SlashViewHandle,
  commands: SlashCommand[],
  selectedIndex: number,
  onPick: (cmd: SlashCommand) => void,
  onHover: (index: number) => void,
): void {
  while (handle.list.firstChild) handle.list.removeChild(handle.list.firstChild);
  handle.items = [];

  commands.forEach((cmd, idx) => {
    const item = document.createElement("div");
    item.className = `slash-item${idx === selectedIndex ? " slash-item-active" : ""}`;

    const icon = document.createElement("span");
    icon.className = "slash-icon";
    icon.appendChild(createSvgIcon(cmd.icon));

    const label = document.createElement("span");
    label.className = "slash-label";
    label.textContent = cmd.label;

    item.appendChild(icon);
    item.appendChild(label);
    item.addEventListener("mouseenter", () => onHover(idx));
    item.addEventListener("mousedown", (e) => {
      e.preventDefault();
      onPick(cmd);
    });

    handle.list.appendChild(item);
    handle.items.push(item);
  });

  // 滚动选中项到可视区
  const activeEl = handle.items[selectedIndex];
  if (activeEl) {
    activeEl.scrollIntoView({ block: "nearest" });
  }
}

function positionPopup(handle: SlashViewHandle, view: EditorView): void {
  const coords = view.coordsAtPos(view.state.selection.$head.pos);
  const rect = handle.dom.getBoundingClientRect();
  let left = coords.left;
  let top = coords.bottom + 4;
  if (left + rect.width > window.innerWidth - 8) {
    left = window.innerWidth - rect.width - 8;
  }
  if (top + rect.height > window.innerHeight - 8) {
    top = coords.top - rect.height - 4;
  }
  handle.dom.style.left = `${Math.max(8, left)}px`;
  handle.dom.style.top = `${Math.max(8, top)}px`;
}

/** 斜杠菜单 ProseMirror 插件 */
export function slashMenuPlugin(): Plugin {
  let handle: SlashViewHandle | null = null;
  let currentCommands: SlashCommand[] = [];

  const ensureHandle = (onPick: (cmd: SlashCommand) => void, onHover: (index: number) => void): SlashViewHandle => {
    if (handle && handle.dom.isConnected) return handle;
    const dom = document.createElement("div");
    dom.className = "slash-popup";
    dom.style.display = "none";
    const list = document.createElement("div");
    list.className = "slash-list";
    dom.appendChild(list);
    document.body.appendChild(dom);
    handle = { dom, list, items: [] };
    // 存回调以便复用
    (dom as HTMLDivElement & { _pick?: (c: SlashCommand) => void; _hover?: (i: number) => void })._pick = onPick;
    (dom as HTMLDivElement & { _pick?: (c: SlashCommand) => void; _hover?: (i: number) => void })._hover = onHover;
    return handle;
  };

  const showPopup = (view: EditorView, commands: SlashCommand[], selectedIndex: number, onPick: (c: SlashCommand) => void, onHover: (i: number) => void) => {
    const h = ensureHandle(onPick, onHover);
    renderPopup(h, commands, selectedIndex, onPick, onHover);
    positionPopup(h, view);
    h.dom.style.display = "block";
  };

  const hidePopup = () => {
    if (handle) handle.dom.style.display = "none";
  };

  return new Plugin<SlashState>({
    key: slashKey,
    state: {
      init: () => initialState,
      apply: (tr, value, _oldState, newState) => {
        // 处理 setMeta 单独更新 selectedIndex（不改变文档/选区）
        const meta = tr.getMeta(slashKey) as { selectedIndex?: number } | undefined;
        if (meta && typeof meta.selectedIndex === "number" && !tr.docChanged && !tr.selectionSet) {
          return { ...value, selectedIndex: meta.selectedIndex };
        }
        // 选区/文档变化时重新推导状态
        if (tr.docChanged || tr.selectionSet || !value.active) {
          // 构造一个临时 view-like 对象读取 state（deriveState 只用到 state.selection）
          const fakeView = { state: newState } as unknown as EditorView;
          const derived = deriveState(fakeView, value);
          return derived;
        }
        return value;
      },
    },
    view: (view: EditorView) => {
      const onPick = (cmd: SlashCommand) => {
        const st = slashKey.getState(view.state);
        if (!st || !st.active) return;
        cmd.run(view, st.anchorPos);
        hidePopup();
        // 触发一次空 tr 让状态重新推导为关闭
        view.dispatch(view.state.tr.scrollIntoView());
      };
      const onHover = (index: number) => {
        const st = slashKey.getState(view.state);
        if (!st || !st.active) return;
        const filtered = currentCommands.filter((c) => matchCommand(c, st.query));
        if (handle) renderPopup(handle, filtered, index, onPick, onHover);
        // 用 setMeta 更新 selectedIndex（不触发文档变化）
        view.dispatch(view.state.tr.setMeta(slashKey, { selectedIndex: index }));
      };

      return {
        update: (v: EditorView) => {
          const st = slashKey.getState(v.state);
          if (!st || !st.active) {
            hidePopup();
            return;
          }
          if (currentCommands.length === 0) {
            currentCommands = buildCommands(v);
          }
          const filtered = currentCommands.filter((c) => matchCommand(c, st.query));
          if (filtered.length === 0) {
            hidePopup();
            return;
          }
          let sel = st.selectedIndex;
          if (sel >= filtered.length) sel = 0;
          showPopup(v, filtered, sel, onPick, onHover);
        },
        destroy: () => {
          hidePopup();
          if (handle) {
            handle.dom.remove();
            handle = null;
          }
          currentCommands = [];
        },
      };
    },
    props: {
      handleKeyDown: (view, event) => {
        const st = slashKey.getState(view.state);
        if (!st || !st.active) return false;
        const key = event.key;
        if (key === "ArrowDown" || key === "ArrowUp") {
          event.preventDefault();
          const filtered = currentCommands.filter((c) => matchCommand(c, st.query));
          if (filtered.length === 0) return true;
          let idx = st.selectedIndex;
          if (key === "ArrowDown") idx = (idx + 1) % filtered.length;
          else idx = (idx - 1 + filtered.length) % filtered.length;
          view.dispatch(view.state.tr.setMeta(slashKey, { selectedIndex: idx }));
          if (handle) renderPopup(handle, filtered, idx, (c) => { void c; }, () => {});
          return true;
        }
        if (key === "Enter") {
          event.preventDefault();
          const filtered = currentCommands.filter((c) => matchCommand(c, st.query));
          if (filtered.length === 0) return true;
          const cmd = filtered[st.selectedIndex] ?? filtered[0];
          cmd.run(view, st.anchorPos);
          hidePopup();
          view.dispatch(view.state.tr.scrollIntoView());
          return true;
        }
        if (key === "Escape") {
          event.preventDefault();
          // 删除触发的 "/" 与已输入过滤词：从 anchorPos 开始删除到当前光标 from，
          // 不会误删 anchorPos 之前的文本内容
          const { from } = view.state.selection;
          const deleteFrom = typeof st.anchorPos === "number" && st.anchorPos >= 0
            ? st.anchorPos
            : view.state.selection.$head.start();
          view.dispatch(view.state.tr.deleteRange(deleteFrom, from));
          return true;
        }
        return false;
      },
    },
  });
}
