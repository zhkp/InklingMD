// 格式工具栏（#499 重构）：
// - 第一层：行内格式（加粗/斜体/删除线/行内代码）+ 标题 + 列表/引用/代码块；
// - 低频技术块（分割线/公式/Mermaid/提示框/目录/元数据）收纳进「插入」菜单，斜杠菜单保持快捷补全；
// - 破坏性操作「删除当前块」不再常驻主行，收进插入菜单底部「当前块」分组，执行后给撤销提示；
// - 表格上下文不再追加 10 个按钮撑高工具栏：光标在表格内时「表格」按钮切换为「表格操作」菜单，
//   宽度与高度保持不变（零布局跳动）；
// - 单行固定高度、不换行；窄宽度由 CSS 容器查询收成图标按钮（保持高度不变）。
import {
  useEffect,
  useRef,
  useState,
  type FocusEvent as ReactFocusEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";
import type { CmdKey, Editor } from "@milkdown/kit/core";
import type { EditorView } from "@milkdown/kit/prose/view";
import { commandsCtx, editorViewCtx } from "@milkdown/kit/core";
import {
  insertTableCommand,
  addRowBeforeCommand,
  addRowAfterCommand,
  addColBeforeCommand,
  addColAfterCommand,
  deleteSelectedCellsCommand,
  setAlignCommand,
  selectTableCommand,
} from "@milkdown/kit/preset/gfm";
import { deleteColumn, deleteRow } from "@milkdown/kit/prose/tables";
import { flushActiveHydration } from "./tab-editor-cache";
import {
  toggleHeading,
  wrapBulletList,
  wrapOrderedList,
  toggleTaskList,
  toggleBlockquote,
  toggleCodeBlock,
  insertHr,
  insertMathBlock,
  insertInlineMath,
  turnIntoMermaid,
  insertCallout,
  insertToc,
  insertFrontmatter,
  deleteCurrentBlock,
  deleteBlockLabel,
  exitListIfNeeded,
  isFirstBlockInListItem,
} from "./block-commands";
import { toggleInlineFormat } from "./inline-commands";
import type { ToolbarContext } from "./toolbar-context";
import { useMenuA11y } from "../../hooks/useMenuA11y";
import { useUI } from "../../store/ui";
import {
  IconAlignCenter,
  IconAlignLeft,
  IconAlignRight,
  IconArrowDownToLine,
  IconArrowLeftToLine,
  IconArrowRightToLine,
  IconArrowUpToLine,
  IconBold,
  IconBraces,
  IconChevronDown,
  IconCode,
  IconEraser,
  IconHeading1,
  IconHeading2,
  IconHeading3,
  IconItalic,
  IconList,
  IconListOrdered,
  IconListTree,
  IconMessageSquare,
  IconMinus,
  IconPlus,
  IconQuote,
  IconSigma,
  IconSquareCheck,
  IconStrikethrough,
  IconSuperscript,
  IconTable,
  IconTrash2,
  IconWorkflow,
} from "../icons";
import "./TableToolbar.css";

interface TableToolbarProps {
  getEditor: () => Editor | undefined;
  context: ToolbarContext;
}

/** 网格选择器最大尺寸 */
const GRID = 8;

type Align = "left" | "center" | "right";
type OpenMenu = "table" | "insert" | null;

/** 阻止按钮抢占编辑器焦点：鼠标点击工具栏时选区保持可见，frontmatter 等内嵌编辑器也不丢焦点 */
const keepFocus = (e: ReactMouseEvent) => e.preventDefault();

export function TableToolbar({ getEditor, context }: TableToolbarProps) {
  const [openMenu, setOpenMenu] = useState<OpenMenu>(null);
  const [hover, setHover] = useState({ row: 1, col: 1 });
  // 打开插入菜单时按与 deleteCurrentBlock 同一口径解析出的删除目标名称（含 DOM 回退），
  // 菜单提示与执行后的撤销文案共用，避免提示与真实删除对象不一致
  const [deleteHint, setDeleteHint] = useState<string | null>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const insertGroupRef = useRef<HTMLDivElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const tableBtnRef = useRef<HTMLButtonElement>(null);
  const insertBtnRef = useRef<HTMLButtonElement>(null);
  // 打开菜单前的活动元素：菜单会把焦点移入菜单项，删除当前块需要它保留 frontmatter 的 DOM 回退定位
  const activeElementRef = useRef<Element | null>(null);
  // 表格浮层打开时的模式（true=表格操作菜单 / false=插入表格网格选择器）：
  // 以打开瞬间的上下文为唯一事实源，避免打开期间光标进出表格导致浮层内容被替换
  const tableMenuOpenedInTableRef = useRef(false);

  const showPicker = openMenu === "table" && !tableMenuOpenedInTableRef.current;
  const isMenuOpen =
    openMenu === "insert" || (openMenu === "table" && tableMenuOpenedInTableRef.current);

  // 菜单键盘导航（方向键 / Home / End）
  useMenuA11y({ ref: popoverRef, enabled: isMenuOpen });

  // 打开 / 切换菜单后聚焦首个可用菜单项（含鼠标打开，符合菜单交互惯例；键盘可达）
  useEffect(() => {
    if (!isMenuOpen) return;
    const first = popoverRef.current?.querySelector<HTMLElement>(
      '[role="menuitem"]:not([disabled])',
    );
    first?.focus();
  }, [openMenu, isMenuOpen]);

  // 点击触发器与浮层之外的区域关闭
  useEffect(() => {
    if (!openMenu) return;
    const handler = (e: MouseEvent) => {
      if (insertGroupRef.current?.contains(e.target as Node)) return;
      setOpenMenu(null);
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [openMenu]);

  // Esc 关闭并归还焦点到触发按钮；捕获阶段拦截，避免禅模式下 Esc 同时退出禅模式。
  // 若更高层应用模态已打开（带 data-titlebar-overlay 的 role=dialog / 设置遮罩，例如菜单打开时
  // 按 Mod+/ 唤起快捷键帮助），Esc 归模态处理：只收起本菜单、不拦截事件。
  // 限定在应用浮层内查询，避免文档里的用户 HTML（<div role="dialog">）被误判为模态。
  useEffect(() => {
    if (!openMenu) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      const higherModalOpen =
        document.querySelector(
          '[data-titlebar-overlay] [role="dialog"], [role="dialog"][data-titlebar-overlay], .settings-backdrop[data-titlebar-overlay]',
        ) !== null;
      if (higherModalOpen) {
        setOpenMenu(null);
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      const trigger = openMenu === "table" ? tableBtnRef.current : insertBtnRef.current;
      setOpenMenu(null);
      trigger?.focus();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [openMenu]);

  // 活动目标编辑器切换（主/分屏切换、源码模式切换导致 getEditor 身份变化）时收起浮层并清空捕获，
  // 避免菜单仍显示旧目标的删除提示/把命令落到另一个编辑器
  const prevGetEditorRef = useRef(getEditor);
  useEffect(() => {
    if (prevGetEditorRef.current === getEditor) return;
    prevGetEditorRef.current = getEditor;
    setOpenMenu(null);
    setDeleteHint(null);
    activeElementRef.current = null;
  }, [getEditor]);

  // 插入菜单打开期间选区/文档上下文变化（水合补齐、外部重载等）时重算删除提示，
  // 保证菜单提示始终与点击删除时的实际目标一致
  useEffect(() => {
    if (openMenu !== "insert") return;
    const editor = getEditor();
    if (!editor) {
      setDeleteHint(null);
      return;
    }
    let label: string | null = null;
    editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      flushActiveHydration(view);
      label = deleteBlockLabel(view, activeElementRef.current);
    });
    setDeleteHint(label);
  }, [openMenu, context, getEditor]);

  // 菜单打开时焦点离开工具组（Tab 离开 / 快捷键唤起模态）即收起菜单，避免残留浮层抢 Esc。
  // relatedTarget 为 null（菜单内容切换导致旧菜单项被卸载）时不关闭，避免打断菜单切换。
  const handleGroupBlur = (e: ReactFocusEvent<HTMLDivElement>) => {
    if (!isMenuOpen) return;
    const next = e.relatedTarget as Node | null;
    if (!next || e.currentTarget.contains(next)) return;
    setOpenMenu(null);
  };

  // 表格浮层打开期间上下文与打开模式不再一致（光标进出表格）时直接收起，
  // 不把网格选择器原地替换成表格操作菜单（反之亦然）
  useEffect(() => {
    if (openMenu !== "table") return;
    if (tableMenuOpenedInTableRef.current !== context.inTable) setOpenMenu(null);
  }, [openMenu, context.inTable]);

  /** 调用 Milkdown 命令并重新聚焦编辑器 */
  const callCmd = <T,>(key: CmdKey<T>, payload?: T) => {
    const editor = getEditor();
    if (!editor) return;
    editor.action((ctx) => {
      // 工具栏在 view.dom 之外，交互监听覆盖不到：命令前先补齐本编辑器水合，
      // 否则命令只改已挂载前缀，随后 publisher 会把截断文档发布出去（#431 评审）。
      flushActiveHydration(ctx.get(editorViewCtx));
      ctx.get(commandsCtx).call(key, payload as T);
      ctx.get(editorViewCtx).focus();
    });
  };

  /** 用 EditorView 执行块级插入/转换命令 */
  const withView = (fn: (view: EditorView) => void) => {
    const editor = getEditor();
    if (!editor) return;
    editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      flushActiveHydration(view);
      fn(view);
    });
  };

  const insertTable = (row: number, col: number) => {
    const editor = getEditor();
    if (!editor) return;
    editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      flushActiveHydration(view);
      // 仅列表项首个子节点必须先退出：list_item 不允许 table 作为第一个子节点，
      // 否则 insertTableCommand 会抛 "invalid content for node list_item"；第二段起可原地插入
      if (isFirstBlockInListItem(view)) exitListIfNeeded(view);
      const commands = ctx.get(commandsCtx);
      commands.call(insertTableCommand.key, { row, col });
      view.focus();
    });
    setOpenMenu(null);
  };

  // 删除整张表格：先全选表格再删除
  const deleteTable = () => {
    const editor = getEditor();
    if (!editor) return;
    editor.action((ctx) => {
      flushActiveHydration(ctx.get(editorViewCtx));
      const commands = ctx.get(commandsCtx);
      commands.call(selectTableCommand.key);
      commands.call(deleteSelectedCellsCommand.key);
      ctx.get(editorViewCtx).focus();
    });
  };

  // 删除当前列：直接用 prosemirror-tables 的 deleteColumn
  // 无需先选中列（CellSelection），基于光标所在列位置删除
  const deleteCol = () => {
    const editor = getEditor();
    if (!editor) return;
    editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      flushActiveHydration(view);
      deleteColumn(view.state, view.dispatch.bind(view));
      view.focus();
    });
  };

  // 删除当前行：直接用 prosemirror-tables 的 deleteRow
  // 无需先选中行（CellSelection），基于光标所在行位置删除
  const deleteRow_ = () => {
    const editor = getEditor();
    if (!editor) return;
    editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      flushActiveHydration(view);
      deleteRow(view.state, view.dispatch.bind(view));
      view.focus();
    });
  };

  const setAlign = (a: Align) => callCmd(setAlignCommand.key, a);

  /** 切换浮层：打开前记录活动元素，供删除当前块保留内嵌编辑器焦点回退 */
  const toggleMenu = (next: Exclude<OpenMenu, null>) => {
    if (openMenu === next) {
      // 再次点击同一触发按钮收起：焦点归还触发按钮（菜单项即将卸载，不能停在 body）
      setOpenMenu(null);
      (next === "table" ? tableBtnRef : insertBtnRef).current?.focus();
      return;
    }
    // 仅在焦点不在工具栏/菜单内时更新捕获值：Esc 归还焦点到触发按钮、
    // 菜单间互切时不能把原先的编辑器/内嵌 CodeMirror 活动元素冲掉
    const active = document.activeElement;
    if (!active || !toolbarRef.current?.contains(active)) {
      activeElementRef.current = active;
    }
    if (next === "table") tableMenuOpenedInTableRef.current = context.inTable;
    if (next === "insert") {
      // 与 deleteCurrentBlock 同口径解析删除目标名称（含 activeElement 的 DOM 回退），
      // 菜单打开时就把真实目标显示给用户，而不是用可能陈旧的 selection 推导值；
      // 先补齐在途水合，避免大文档首片 selection 让提示与实际删除目标不一致
      const editor = getEditor();
      let label: string | null = null;
      if (editor) {
        const activeEl = activeElementRef.current;
        editor.action((ctx) => {
          const view = ctx.get(editorViewCtx);
          flushActiveHydration(view);
          label = deleteBlockLabel(view, activeEl);
        });
      }
      setDeleteHint(label);
    }
    setOpenMenu(next);
  };

  /** 执行菜单动作并收起菜单 */
  const runAndClose = (fn: () => void) => {
    setOpenMenu(null);
    fn();
  };

  /** 删除当前块（收在插入菜单底部，执行后给可撤销的非阻塞提示） */
  const handleDeleteBlock = () => {
    const activeEl = activeElementRef.current;
    setOpenMenu(null);
    const editor = getEditor();
    if (!editor) return;
    let deletedLabel: string | null = null;
    editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      flushActiveHydration(view);
      deletedLabel = deleteCurrentBlock(view, activeEl);
    });
    if (deletedLabel) {
      // 用实际删除目标生成提示：DOM 回退路径（frontmatter 内嵌编辑器聚焦）可能与陈旧 selection 不同
      useUI.getState().showNotice(`已删除${deletedLabel}（Ctrl/Cmd+Z 可撤销）`);
    } else {
      // 未删除（无目标块）时也把焦点还给编辑器，避免停在已卸载的菜单项上
      editor.action((ctx) => ctx.get(editorViewCtx).focus());
    }
  };

  const inlineDisabled = !context.canFormatInline;
  // 块级操作禁用态（#523 复审）：表格单元格仅容纳一个段落、原子节点选中/顶层选区
  // 无法替换块类型，按钮与菜单项显式禁用并给出上下文提示，避免可点击但静默空操作
  const headingDisabled = !context.canToggleHeading;
  const codeDisabled = !context.canToggleCodeBlock;
  const insertBlockDisabled = !context.canInsertBlock;
  const inlineMathDisabled = !context.canInsertInlineMath;
  const insertBlockHint = context.inTable ? "表格内不可用" : "当前上下文不可用";

  return (
    <div className="table-toolbar" role="toolbar" aria-label="格式工具栏" ref={toolbarRef}>
      {/* 行内格式组：最高频操作放在最左侧，点击不抢焦点保持选区可见 */}
      <div className="tt-group" role="group" aria-label="行内格式">
        <button
          type="button"
          className={`tt-btn tt-icon-only tt-format${context.strong ? " tt-active" : ""}`}
          title="加粗 (Ctrl/Cmd+B)"
          aria-label="加粗"
          aria-pressed={context.strong}
          aria-disabled={inlineDisabled || undefined}
          onMouseDown={keepFocus}
          onClick={() => {
            if (inlineDisabled) return;
            withView((v) => toggleInlineFormat(v, "strong"));
          }}
        >
          <IconBold size={16} />
        </button>
        <button
          type="button"
          className={`tt-btn tt-icon-only tt-format${context.emphasis ? " tt-active" : ""}`}
          title="斜体 (Ctrl/Cmd+I)"
          aria-label="斜体"
          aria-pressed={context.emphasis}
          aria-disabled={inlineDisabled || undefined}
          onMouseDown={keepFocus}
          onClick={() => {
            if (inlineDisabled) return;
            withView((v) => toggleInlineFormat(v, "emphasis"));
          }}
        >
          <IconItalic size={16} />
        </button>
        <button
          type="button"
          className={`tt-btn tt-icon-only tt-format${context.strike ? " tt-active" : ""}`}
          title="删除线 (Ctrl/Cmd+Alt+X)"
          aria-label="删除线"
          aria-pressed={context.strike}
          aria-disabled={inlineDisabled || undefined}
          onMouseDown={keepFocus}
          onClick={() => {
            if (inlineDisabled) return;
            withView((v) => toggleInlineFormat(v, "strike_through"));
          }}
        >
          <IconStrikethrough size={16} />
        </button>
        <button
          type="button"
          className={`tt-btn tt-icon-only tt-format${context.inlineCode ? " tt-active" : ""}`}
          title="行内代码 (Ctrl/Cmd+E)"
          aria-label="行内代码"
          aria-pressed={context.inlineCode}
          aria-disabled={inlineDisabled || undefined}
          onMouseDown={keepFocus}
          onClick={() => {
            if (inlineDisabled) return;
            withView((v) => toggleInlineFormat(v, "inlineCode"));
          }}
        >
          <IconCode size={16} />
        </button>
      </div>

      <span className="tt-sep" aria-hidden="true" />

      {/* 标题组：点击已激活的级别可转回普通段落 */}
      <div className="tt-group" role="group" aria-label="标题">
        <button
          type="button"
          className={`tt-btn tt-icon-only${context.headingLevel === 1 ? " tt-active" : ""}`}
          onClick={() => {
            if (headingDisabled) return;
            withView((v) => toggleHeading(v, 1));
          }}
          title="标题 1"
          aria-label="标题 1"
          aria-pressed={context.headingLevel === 1}
          aria-disabled={headingDisabled || undefined}
          onMouseDown={keepFocus}
        >
          <IconHeading1 size={16} />
        </button>
        <button
          type="button"
          className={`tt-btn tt-icon-only${context.headingLevel === 2 ? " tt-active" : ""}`}
          onClick={() => {
            if (headingDisabled) return;
            withView((v) => toggleHeading(v, 2));
          }}
          title="标题 2"
          aria-label="标题 2"
          aria-pressed={context.headingLevel === 2}
          aria-disabled={headingDisabled || undefined}
          onMouseDown={keepFocus}
        >
          <IconHeading2 size={16} />
        </button>
        <button
          type="button"
          className={`tt-btn tt-icon-only${context.headingLevel === 3 ? " tt-active" : ""}`}
          onClick={() => {
            if (headingDisabled) return;
            withView((v) => toggleHeading(v, 3));
          }}
          title="标题 3"
          aria-label="标题 3"
          aria-pressed={context.headingLevel === 3}
          aria-disabled={headingDisabled || undefined}
          onMouseDown={keepFocus}
        >
          <IconHeading3 size={16} />
        </button>
      </div>

      <span className="tt-sep" aria-hidden="true" />

      {/* 列表 / 块类型组：无序/有序可互相转换；任务列表三态可逆切换 */}
      <div className="tt-group" role="group" aria-label="列表与块">
        <button
          type="button"
          className={`tt-btn${context.inBulletList ? " tt-active" : ""}`}
          onClick={() => {
            if (!context.canWrapList) return;
            withView(wrapBulletList);
          }}
          title="无序列表"
          aria-pressed={context.inBulletList}
          aria-disabled={!context.canWrapList || undefined}
          onMouseDown={keepFocus}
        >
          <IconList size={15} />
          <span className="tt-btn-label">无序</span>
        </button>
        <button
          type="button"
          className={`tt-btn${context.inOrderedList ? " tt-active" : ""}`}
          onClick={() => {
            if (!context.canWrapList) return;
            withView(wrapOrderedList);
          }}
          title="有序列表"
          aria-pressed={context.inOrderedList}
          aria-disabled={!context.canWrapList || undefined}
          onMouseDown={keepFocus}
        >
          <IconListOrdered size={15} />
          <span className="tt-btn-label">有序</span>
        </button>
        <button
          type="button"
          className={`tt-btn tt-icon-only${context.taskItem ? " tt-active" : ""}`}
          onClick={() => {
            if (!context.canWrapList) return;
            withView(toggleTaskList);
          }}
          title="任务列表（输入 - [ ] 空格也可创建）"
          aria-label="任务列表"
          aria-pressed={context.taskItem}
          aria-disabled={!context.canWrapList || undefined}
          onMouseDown={keepFocus}
        >
          <IconSquareCheck size={16} />
        </button>
        <button
          type="button"
          className={`tt-btn${context.inBlockquote ? " tt-active" : ""}`}
          onClick={() => {
            if (!context.canWrapQuote) return;
            withView(toggleBlockquote);
          }}
          title="引用块"
          aria-pressed={context.inBlockquote}
          aria-disabled={!context.canWrapQuote || undefined}
          onMouseDown={keepFocus}
        >
          <IconQuote size={15} />
          <span className="tt-btn-label">引用</span>
        </button>
        <button
          type="button"
          className={`tt-btn${context.inCodeBlock ? " tt-active" : ""}`}
          onClick={() => {
            if (codeDisabled) return;
            withView(toggleCodeBlock);
          }}
          title="代码块"
          aria-pressed={context.inCodeBlock}
          aria-disabled={codeDisabled || undefined}
          onMouseDown={keepFocus}
        >
          <IconCode size={15} />
          <span className="tt-btn-label">代码</span>
        </button>
      </div>

      <span className="tt-sep" aria-hidden="true" />

      {/* 插入组：表格按钮在表格内切换为「表格操作」菜单，宽度不变；「插入」菜单收纳低频块与删除当前块 */}
      <div
        className="tt-group tt-insert-group"
        ref={insertGroupRef}
        onBlur={handleGroupBlur}
      >
        <button
          ref={tableBtnRef}
          type="button"
          className={`tt-btn tt-icon-only tt-has-caret${context.inTable ? " tt-active" : ""}`}
          onClick={() => toggleMenu("table")}
          onMouseDown={keepFocus}
          title={context.inTable ? "表格操作" : "插入表格"}
          aria-label={context.inTable ? "表格操作" : "插入表格"}
          aria-haspopup={context.inTable ? "menu" : undefined}
          aria-expanded={openMenu === "table"}
        >
          <IconTable size={16} />
          <IconChevronDown size={10} className="tt-caret" />
        </button>
        <button
          ref={insertBtnRef}
          type="button"
          className={`tt-btn tt-has-caret${openMenu === "insert" ? " tt-active" : ""}`}
          onClick={() => toggleMenu("insert")}
          onMouseDown={keepFocus}
          title="插入或更多操作"
          aria-haspopup="menu"
          aria-expanded={openMenu === "insert"}
        >
          <IconPlus size={15} />
          <span className="tt-btn-label">插入</span>
          <IconChevronDown size={10} className="tt-caret" />
        </button>

        {openMenu && (
          <div
            ref={popoverRef}
            className={`tt-popover${showPicker ? " table-picker" : " tt-menu"}`}
            role={isMenuOpen ? "menu" : undefined}
            aria-label={
              openMenu === "insert" ? "插入" : isMenuOpen ? "表格操作" : undefined
            }
            data-titlebar-overlay=""
          >
            {showPicker && (
              <>
                <div className="picker-grid">
                  {Array.from({ length: GRID }).map((_, r) =>
                    Array.from({ length: GRID }).map((__, c) => (
                      <button
                        type="button"
                        key={`${r}-${c}`}
                        className={`picker-cell ${r < hover.row && c < hover.col ? "active" : ""}`}
                        aria-label={`${r + 1} 行 ${c + 1} 列`}
                        onMouseDown={keepFocus}
                        onMouseEnter={() => setHover({ row: r + 1, col: c + 1 })}
                        onClick={() => insertTable(r + 1, c + 1)}
                      />
                    )),
                  )}
                </div>
                <div className="picker-label">
                  {hover.row} 行 × {hover.col} 列
                </div>
              </>
            )}

            {openMenu === "table" && !showPicker && (
              <>
                <div className="tt-menu-label" aria-hidden="true">
                  行
                </div>
                <button
                  type="button"
                  role="menuitem"
                  className="tt-menu-item"
                  onMouseDown={keepFocus}
                  onClick={() => runAndClose(() => callCmd(addRowBeforeCommand.key))}
                >
                  <IconArrowUpToLine size={15} />
                  在上方插入行
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="tt-menu-item"
                  onMouseDown={keepFocus}
                  onClick={() => runAndClose(() => callCmd(addRowAfterCommand.key))}
                >
                  <IconArrowDownToLine size={15} />
                  在下方插入行
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="tt-menu-item tt-danger"
                  onMouseDown={keepFocus}
                  onClick={() => runAndClose(deleteRow_)}
                >
                  <IconTrash2 size={15} />
                  删除当前行
                </button>

                <div className="tt-menu-label" aria-hidden="true">
                  列
                </div>
                <button
                  type="button"
                  role="menuitem"
                  className="tt-menu-item"
                  onMouseDown={keepFocus}
                  onClick={() => runAndClose(() => callCmd(addColBeforeCommand.key))}
                >
                  <IconArrowLeftToLine size={15} />
                  在左侧插入列
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="tt-menu-item"
                  onMouseDown={keepFocus}
                  onClick={() => runAndClose(() => callCmd(addColAfterCommand.key))}
                >
                  <IconArrowRightToLine size={15} />
                  在右侧插入列
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="tt-menu-item tt-danger"
                  onMouseDown={keepFocus}
                  onClick={() => runAndClose(deleteCol)}
                >
                  <IconTrash2 size={15} />
                  删除当前列
                </button>

                <div className="tt-menu-label" aria-hidden="true">
                  对齐
                </div>
                <button
                  type="button"
                  role="menuitem"
                  className="tt-menu-item"
                  onMouseDown={keepFocus}
                  onClick={() => runAndClose(() => setAlign("left"))}
                >
                  <IconAlignLeft size={15} />
                  左对齐
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="tt-menu-item"
                  onMouseDown={keepFocus}
                  onClick={() => runAndClose(() => setAlign("center"))}
                >
                  <IconAlignCenter size={15} />
                  居中
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="tt-menu-item"
                  onMouseDown={keepFocus}
                  onClick={() => runAndClose(() => setAlign("right"))}
                >
                  <IconAlignRight size={15} />
                  右对齐
                </button>

                <div className="tt-menu-sep" role="separator" />
                <button
                  type="button"
                  role="menuitem"
                  className="tt-menu-item tt-danger"
                  onMouseDown={keepFocus}
                  onClick={() => runAndClose(deleteTable)}
                >
                  <IconTrash2 size={15} />
                  删除整张表格
                </button>
              </>
            )}

            {openMenu === "insert" && (
              <>
                <div className="tt-menu-label" aria-hidden="true">
                  插入块
                </div>
                <button
                  type="button"
                  role="menuitem"
                  className="tt-menu-item"
                  disabled={insertBlockDisabled}
                  onMouseDown={keepFocus}
                  onClick={() => {
                    if (insertBlockDisabled) return;
                    runAndClose(() => withView(insertHr));
                  }}
                >
                  <IconMinus size={15} />
                  分割线
                  {insertBlockDisabled && (
                    <span className="tt-menu-item-hint">{insertBlockHint}</span>
                  )}
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="tt-menu-item"
                  disabled={insertBlockDisabled}
                  onMouseDown={keepFocus}
                  onClick={() => {
                    if (insertBlockDisabled) return;
                    runAndClose(() => withView(insertMathBlock));
                  }}
                >
                  <IconSigma size={15} />
                  块级公式
                  {insertBlockDisabled && (
                    <span className="tt-menu-item-hint">{insertBlockHint}</span>
                  )}
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="tt-menu-item"
                  disabled={inlineMathDisabled}
                  onMouseDown={keepFocus}
                  onClick={() => {
                    if (inlineMathDisabled) return;
                    runAndClose(() => withView(insertInlineMath));
                  }}
                >
                  <IconSuperscript size={15} />
                  行内公式
                  {inlineMathDisabled && (
                    <span className="tt-menu-item-hint">{insertBlockHint}</span>
                  )}
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="tt-menu-item"
                  disabled={codeDisabled}
                  onMouseDown={keepFocus}
                  onClick={() => {
                    if (codeDisabled) return;
                    runAndClose(() => withView(turnIntoMermaid));
                  }}
                >
                  <IconWorkflow size={15} />
                  Mermaid 图表
                  {codeDisabled && (
                    <span className="tt-menu-item-hint">{insertBlockHint}</span>
                  )}
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="tt-menu-item"
                  disabled={insertBlockDisabled}
                  onMouseDown={keepFocus}
                  onClick={() => {
                    if (insertBlockDisabled) return;
                    runAndClose(() => withView((v) => insertCallout(v, "note")));
                  }}
                >
                  <IconMessageSquare size={15} />
                  提示框
                  {insertBlockDisabled && (
                    <span className="tt-menu-item-hint">{insertBlockHint}</span>
                  )}
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="tt-menu-item"
                  disabled={insertBlockDisabled}
                  onMouseDown={keepFocus}
                  onClick={() => {
                    if (insertBlockDisabled) return;
                    runAndClose(() => withView(insertToc));
                  }}
                >
                  <IconListTree size={15} />
                  目录 [TOC]
                  {insertBlockDisabled && (
                    <span className="tt-menu-item-hint">{insertBlockHint}</span>
                  )}
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="tt-menu-item"
                  disabled={context.hasFrontmatter}
                  onMouseDown={keepFocus}
                  onClick={() => {
                    if (context.hasFrontmatter) return;
                    runAndClose(() => withView(insertFrontmatter));
                  }}
                >
                  <IconBraces size={15} />
                  YAML Front Matter
                  {context.hasFrontmatter && <span className="tt-menu-item-hint">已有</span>}
                </button>

                <div className="tt-menu-sep" role="separator" />
                <div className="tt-menu-label" aria-hidden="true">
                  当前块
                </div>
                <button
                  type="button"
                  role="menuitem"
                  className="tt-menu-item tt-danger"
                  onMouseDown={keepFocus}
                  onClick={handleDeleteBlock}
                >
                  <IconEraser size={15} />
                  删除当前块
                  <span className="tt-menu-item-hint">
                    {deleteHint ?? context.blockLabel}
                  </span>
                </button>
                <div className="tt-menu-hint">提示：在空行输入 / 可快速插入任意块</div>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
