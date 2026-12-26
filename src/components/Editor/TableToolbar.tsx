import { useEffect, useRef, useState } from "react";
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
  turnIntoHeading,
  wrapBulletList,
  wrapOrderedList,
  wrapBlockquote,
  turnIntoCodeBlock,
  insertHr,
  insertMathBlock,
  insertInlineMath,
  turnIntoMermaid,
  insertCallout,
  insertToc,
  insertFrontmatter,
  deleteCurrentBlock,
  exitListIfNeeded,
  isFirstBlockInListItem,
} from "./block-commands";
import {
  IconAlignCenter,
  IconAlignLeft,
  IconAlignRight,
  IconArrowDownToLine,
  IconArrowLeftToLine,
  IconArrowRightToLine,
  IconArrowUpToLine,
  IconBraces,
  IconCode,
  IconEraser,
  IconHeading1,
  IconHeading2,
  IconHeading3,
  IconList,
  IconListOrdered,
  IconListTree,
  IconMessageSquare,
  IconMinus,
  IconQuote,
  IconSigma,
  IconSuperscript,
  IconTable,
  IconTrash2,
  IconWorkflow,
} from "../icons";
import "./TableToolbar.css";

interface TableToolbarProps {
  getEditor: () => Editor | undefined;
  inTable: boolean;
}

/** 网格选择器最大尺寸 */
const GRID = 8;

type Align = "left" | "center" | "right";

export function TableToolbar({ getEditor, inTable }: TableToolbarProps) {
  const [pickerOpen, setPickerOpen] = useState(false);
  const [hover, setHover] = useState({ row: 1, col: 1 });
  const pickerRef = useRef<HTMLDivElement>(null);

  // 点击外部关闭网格选择器
  useEffect(() => {
    if (!pickerOpen) return;
    const handler = (e: MouseEvent) => {
      if (pickerRef.current && !pickerRef.current.contains(e.target as Node)) {
        setPickerOpen(false);
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [pickerOpen]);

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
    setPickerOpen(false);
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

  return (
    <div className="table-toolbar">
      {/* 块插入按钮组：图标统一为线性 SVG（与斜杠菜单同一套几何数据） */}
      <div className="tt-group">
        <button
          className="tt-btn tt-icon-only"
          onClick={() => withView((v) => turnIntoHeading(v, 1))}
          title="标题 1"
          aria-label="标题 1"
        >
          <IconHeading1 size={16} />
        </button>
        <button
          className="tt-btn tt-icon-only"
          onClick={() => withView((v) => turnIntoHeading(v, 2))}
          title="标题 2"
          aria-label="标题 2"
        >
          <IconHeading2 size={16} />
        </button>
        <button
          className="tt-btn tt-icon-only"
          onClick={() => withView((v) => turnIntoHeading(v, 3))}
          title="标题 3"
          aria-label="标题 3"
        >
          <IconHeading3 size={16} />
        </button>
      </div>

      <span className="tt-sep" />

      <div className="tt-group">
        <button className="tt-btn" onClick={() => withView(wrapBulletList)} title="无序列表">
          <IconList size={15} /> 无序
        </button>
        <button className="tt-btn" onClick={() => withView(wrapOrderedList)} title="有序列表">
          <IconListOrdered size={15} /> 有序
        </button>
        <button className="tt-btn" onClick={() => withView(wrapBlockquote)} title="引用块">
          <IconQuote size={15} /> 引用
        </button>
        <button className="tt-btn" onClick={() => withView(turnIntoCodeBlock)} title="代码块">
          <IconCode size={15} /> 代码
        </button>
      </div>

      <span className="tt-sep" />

      <div className="tt-group">
        <button
          className="tt-btn tt-icon-only"
          onClick={() => withView(insertHr)}
          title="分割线"
          aria-label="分割线"
        >
          <IconMinus size={16} />
        </button>
        <div className="tt-group tt-has-picker">
          <button
            className="tt-btn"
            onClick={() => setPickerOpen((v) => !v)}
            title="插入表格"
          >
            <IconTable size={15} /> 表格
          </button>
          {pickerOpen && (
            <div className="table-picker" ref={pickerRef} data-titlebar-overlay="">
              <div className="picker-grid">
                {Array.from({ length: GRID }).map((_, r) =>
                  Array.from({ length: GRID }).map((__, c) => (
                    <button
                      key={`${r}-${c}`}
                      className={`picker-cell ${r < hover.row && c < hover.col ? "active" : ""}`}
                      onMouseEnter={() => setHover({ row: r + 1, col: c + 1 })}
                      onClick={() => insertTable(r + 1, c + 1)}
                    />
                  ))
                )}
              </div>
              <div className="picker-label">
                {hover.row} 行 × {hover.col} 列
              </div>
            </div>
          )}
        </div>
        <button className="tt-btn" onClick={() => withView(insertMathBlock)} title="块级公式">
          <IconSigma size={15} /> 公式
        </button>
        <button className="tt-btn" onClick={() => withView(insertInlineMath)} title="行内公式">
          <IconSuperscript size={15} /> 行内
        </button>
        <button className="tt-btn" onClick={() => withView(turnIntoMermaid)} title="Mermaid 图表">
          <IconWorkflow size={15} /> Mermaid
        </button>
      </div>

      <span className="tt-sep" />

      <div className="tt-group">
        <button className="tt-btn" onClick={() => withView((v) => insertCallout(v, "note"))} title="提示框（注意）">
          <IconMessageSquare size={15} /> 提示框
        </button>
        <button className="tt-btn" onClick={() => withView(insertToc)} title="目录 [TOC]">
          <IconListTree size={15} /> 目录
        </button>
        <button className="tt-btn" onClick={() => withView(insertFrontmatter)} title="YAML Front Matter">
          <IconBraces size={15} /> 元数据
        </button>
      </div>

      <span className="tt-sep" />

      <div className="tt-group">
        <button
          className="tt-btn tt-danger"
          // 阻止按钮抢占焦点：frontmatter 的 CodeMirror 获得焦点时，
          // deleteCurrentBlock 需要读 document.activeElement 反查所属 atom 块，
          // 若按钮抢走焦点，activeElement 会变成按钮本身，导致反查失败、误删别处。
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => withView(deleteCurrentBlock)}
          title="删除光标所在的整个块（引用/代码块/图表/提示框/元数据等）"
        >
          <IconEraser size={15} /> 删除块
        </button>
      </div>

      {inTable && (
        <>
          <span className="tt-sep" />

          <div className="tt-group">
            <button className="tt-btn" onClick={() => callCmd(addRowBeforeCommand.key)} title="在上方插入行">
              <IconArrowUpToLine size={15} /> 上行
            </button>
            <button className="tt-btn" onClick={() => callCmd(addRowAfterCommand.key)} title="在下方插入行">
              <IconArrowDownToLine size={15} /> 下行
            </button>
            <button className="tt-btn tt-danger" onClick={deleteRow_} title="删除当前行">
              <IconTrash2 size={15} /> 删行
            </button>
          </div>

          <span className="tt-sep" />

          <div className="tt-group">
            <button className="tt-btn" onClick={() => callCmd(addColBeforeCommand.key)} title="在左侧插入列">
              <IconArrowLeftToLine size={15} /> 左列
            </button>
            <button className="tt-btn" onClick={() => callCmd(addColAfterCommand.key)} title="在右侧插入列">
              <IconArrowRightToLine size={15} /> 右列
            </button>
            <button className="tt-btn tt-danger" onClick={deleteCol} title="删除当前列">
              <IconTrash2 size={15} /> 删列
            </button>
          </div>

          <span className="tt-sep" />

          <div className="tt-group">
            <button
              className="tt-btn tt-icon-only"
              onClick={() => setAlign("left")}
              title="左对齐"
              aria-label="左对齐"
            >
              <IconAlignLeft size={16} />
            </button>
            <button
              className="tt-btn tt-icon-only"
              onClick={() => setAlign("center")}
              title="居中"
              aria-label="居中"
            >
              <IconAlignCenter size={16} />
            </button>
            <button
              className="tt-btn tt-icon-only"
              onClick={() => setAlign("right")}
              title="右对齐"
              aria-label="右对齐"
            >
              <IconAlignRight size={16} />
            </button>
          </div>

          <span className="tt-sep" />

          <div className="tt-group">
            <button className="tt-btn tt-danger" onClick={deleteTable} title="删除整张表格">
              <IconTrash2 size={15} /> 删除表格
            </button>
          </div>
        </>
      )}
    </div>
  );
}
