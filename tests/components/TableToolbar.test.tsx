// TableToolbar（格式工具栏）组件测试（#499 重构）
// 覆盖：
// 1. 行内格式按钮（加粗/斜体/删除线/行内代码）：快捷键 title、aria-pressed 激活态、不可用态
// 2. 标题 / 列表 / 任务 / 引用 / 代码按钮：激活态、可逆切换命令、禁用态
// 3. 插入菜单：低频块收纳、删除当前块（非主行）+ 撤销提示、键盘可达、Esc 归还焦点、点击外部关闭
// 4. 表格上下文：非表格时网格选择器；表格内切换为「表格操作」菜单（行/列/对齐/删除表格）
// 5. 既有表格命令契约（删行/删列/删除表格顺序、列表首段退出列表、分片水合补齐）

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, within } from "@testing-library/react";
import { Schema } from "@milkdown/kit/prose/model";
import { EditorState, TextSelection } from "@milkdown/kit/prose/state";
import { EditorView } from "@milkdown/kit/prose/view";
import { TableToolbar } from "../../src/components/Editor/TableToolbar";
import {
  DEFAULT_TOOLBAR_CONTEXT,
  type ToolbarContext,
} from "../../src/components/Editor/toolbar-context";
import { useUI } from "../../src/store/ui";
import {
  exitListIfNeeded,
  isFirstBlockInListItem,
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
} from "../../src/components/Editor/block-commands";
import { toggleInlineFormat } from "../../src/components/Editor/inline-commands";
import {
  hasActiveHydration,
  startDocHydration,
} from "../../src/components/Editor/tab-editor-cache";

// mock block-commands，避免引入完整 Milkdown 链
vi.mock("../../src/components/Editor/block-commands", () => ({
  toggleHeading: vi.fn(),
  wrapBulletList: vi.fn(),
  wrapOrderedList: vi.fn(),
  toggleTaskList: vi.fn(),
  toggleBlockquote: vi.fn(),
  toggleCodeBlock: vi.fn(),
  insertHr: vi.fn(),
  insertMathBlock: vi.fn(),
  insertInlineMath: vi.fn(),
  turnIntoMermaid: vi.fn(),
  insertCallout: vi.fn(),
  insertToc: vi.fn(),
  insertFrontmatter: vi.fn(),
  deleteCurrentBlock: vi.fn(() => "代码块"),
  deleteBlockLabel: vi.fn(() => null),
  exitListIfNeeded: vi.fn(),
  isFirstBlockInListItem: vi.fn(() => false),
}));

vi.mock("../../src/components/Editor/inline-commands", () => ({
  toggleInlineFormat: vi.fn(),
}));

// mock @milkdown/kit/preset/gfm 的命令 key（避免引入实际 Milkdown runtime）
vi.mock("@milkdown/kit/preset/gfm", () => ({
  insertTableCommand: { key: "insertTable" },
  addRowBeforeCommand: { key: "addRowBefore" },
  addRowAfterCommand: { key: "addRowAfter" },
  addColBeforeCommand: { key: "addColBefore" },
  addColAfterCommand: { key: "addColAfter" },
  deleteSelectedCellsCommand: { key: "deleteSelectedCells" },
  setAlignCommand: { key: "setAlign" },
  selectTableCommand: { key: "selectTable" },
}));

// mock @milkdown/kit/prose/tables 的 deleteColumn / deleteRow，捕获调用
const { deleteColumnMock, deleteRowMock } = vi.hoisted(() => ({
  deleteColumnMock: vi.fn(),
  deleteRowMock: vi.fn(),
}));
vi.mock("@milkdown/kit/prose/tables", () => ({
  deleteColumn: deleteColumnMock,
  deleteRow: deleteRowMock,
}));

// mock @milkdown/kit/core 的 commandsCtx / editorViewCtx 为可控引用
const { commandsCtxMock, editorViewCtxMock } = vi.hoisted(() => ({
  commandsCtxMock: { __id: "commandsCtx" },
  editorViewCtxMock: { __id: "editorViewCtx" },
}));
vi.mock("@milkdown/kit/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@milkdown/kit/core")>();
  return {
    ...actual,
    commandsCtx: commandsCtxMock,
    editorViewCtx: editorViewCtxMock,
  };
});

function makeFakeEditor(viewOverride?: unknown) {
  const view = (viewOverride ?? {
    state: { selection: { from: 0, to: 0 } },
    dispatch: vi.fn(),
    focus: vi.fn(),
  }) as {
    state: { selection: { from: number; to: number } };
    dispatch: ReturnType<typeof vi.fn>;
    focus: ReturnType<typeof vi.fn>;
  };
  const commandsCalls: string[] = [];
  const editor = {
    action: vi.fn((cb: (ctx: unknown) => void) => {
      cb({
        get: (key: unknown) => {
          if (key === commandsCtxMock) {
            return { call: (k: unknown) => commandsCalls.push(k as string) };
          }
          if (key === editorViewCtxMock) {
            return view;
          }
          return undefined;
        },
      });
    }),
  };
  return { editor, view, commandsCalls };
}

const ctx = (patch: Partial<ToolbarContext> = {}): ToolbarContext => ({
  ...DEFAULT_TOOLBAR_CONTEXT,
  canFormatInline: true,
  canWrapList: true,
  canToggleHeading: true,
  canToggleCodeBlock: true,
  canInsertBlock: true,
  canInsertInlineMath: true,
  canWrapQuote: true,
  ...patch,
});

function renderToolbar(
  patch: Partial<ToolbarContext> = {},
  getEditor: () => unknown = () => makeFakeEditor().editor,
) {
  return render(<TableToolbar getEditor={getEditor as never} context={ctx(patch)} />);
}

/** 打开「插入」菜单 */
function openInsertMenu() {
  fireEvent.click(screen.getByRole("button", { name: "插入" }));
  return screen.getByRole("menu", { name: "插入" });
}

beforeEach(() => {
  vi.clearAllMocks();
  useUI.getState().dismissNotice();
  vi.mocked(deleteCurrentBlock).mockReturnValue("代码块");
  vi.mocked(deleteBlockLabel).mockReturnValue(null);
  vi.mocked(isFirstBlockInListItem).mockReturnValue(false);
});

describe("TableToolbar × 行内格式（#499）", () => {
  it("渲染加粗/斜体/删除线/行内代码按钮，title 带快捷键提示，点击调用对应 mark 切换", () => {
    const { editor, view } = makeFakeEditor();
    renderToolbar({}, () => editor);

    const bold = screen.getByRole("button", { name: "加粗" });
    const italic = screen.getByRole("button", { name: "斜体" });
    const strike = screen.getByRole("button", { name: "删除线" });
    const code = screen.getByRole("button", { name: "行内代码" });

    expect(bold).toHaveAttribute("title", "加粗 (Ctrl/Cmd+B)");
    expect(italic).toHaveAttribute("title", "斜体 (Ctrl/Cmd+I)");
    expect(strike).toHaveAttribute("title", "删除线 (Ctrl/Cmd+Alt+X)");
    expect(code).toHaveAttribute("title", "行内代码 (Ctrl/Cmd+E)");
    expect(bold).toHaveAttribute("aria-pressed", "false");

    fireEvent.click(bold);
    fireEvent.click(italic);
    fireEvent.click(strike);
    fireEvent.click(code);
    expect(vi.mocked(toggleInlineFormat).mock.calls).toEqual([
      [view, "strong"],
      [view, "emphasis"],
      [view, "strike_through"],
      [view, "inlineCode"],
    ]);
  });

  it("激活态：aria-pressed 与 tt-active 跟随上下文", () => {
    renderToolbar({ strong: true, inlineCode: true });
    const bold = screen.getByRole("button", { name: "加粗" });
    const code = screen.getByRole("button", { name: "行内代码" });
    const italic = screen.getByRole("button", { name: "斜体" });
    expect(bold).toHaveAttribute("aria-pressed", "true");
    expect(bold.className).toContain("tt-active");
    expect(code).toHaveAttribute("aria-pressed", "true");
    expect(italic).toHaveAttribute("aria-pressed", "false");
    expect(italic.className).not.toContain("tt-active");
  });

  it("不可用态（代码块等）：aria-disabled=true，点击不执行命令", () => {
    renderToolbar({ canFormatInline: false });
    const bold = screen.getByRole("button", { name: "加粗" });
    expect(bold).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(bold);
    expect(toggleInlineFormat).not.toHaveBeenCalled();
  });
});

describe("TableToolbar × 块级切换（#499）", () => {
  it("标题按钮：aria-pressed 反映当前级别，点击调用 toggleHeading", () => {
    const { editor, view } = makeFakeEditor();
    renderToolbar({ headingLevel: 2 }, () => editor);
    const h2 = screen.getByRole("button", { name: "标题 2" });
    expect(h2).toHaveAttribute("aria-pressed", "true");
    expect(h2.className).toContain("tt-active");
    fireEvent.click(screen.getByRole("button", { name: "标题 1" }));
    fireEvent.click(h2);
    expect(vi.mocked(toggleHeading).mock.calls).toEqual([
      [view, 1],
      [view, 2],
    ]);
  });

  it("列表/任务按钮：激活态、命令与禁用态", () => {
    const { editor, view } = makeFakeEditor();
    renderToolbar({ inBulletList: true, taskItem: true }, () => editor);

    expect(screen.getByRole("button", { name: "无序" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "有序" })).toHaveAttribute("aria-pressed", "false");
    const taskBtn = screen.getByRole("button", { name: "任务列表" });
    expect(taskBtn).toHaveAttribute("aria-pressed", "true");
    expect(taskBtn).toHaveAttribute("title", "任务列表（输入 - [ ] 空格也可创建）");

    fireEvent.click(screen.getByRole("button", { name: "无序" }));
    fireEvent.click(screen.getByRole("button", { name: "有序" }));
    fireEvent.click(taskBtn);
    expect(vi.mocked(wrapBulletList).mock.calls).toEqual([[view]]);
    expect(vi.mocked(wrapOrderedList).mock.calls).toEqual([[view]]);
    expect(vi.mocked(toggleTaskList).mock.calls).toEqual([[view]]);
  });

  it("canWrapList=false（代码块/表格单元格等）：列表与任务按钮禁用且不执行命令", () => {
    renderToolbar({ canWrapList: false });
    for (const name of ["无序", "有序", "任务列表"]) {
      const btn = screen.getByRole("button", { name });
      expect(btn).toHaveAttribute("aria-disabled", "true");
      fireEvent.click(btn);
    }
    expect(wrapBulletList).not.toHaveBeenCalled();
    expect(wrapOrderedList).not.toHaveBeenCalled();
    expect(toggleTaskList).not.toHaveBeenCalled();
  });

  it("引用/代码按钮：激活态与可逆切换命令", () => {
    const { editor, view } = makeFakeEditor();
    renderToolbar({ inBlockquote: true, inCodeBlock: true }, () => editor);
    const quote = screen.getByRole("button", { name: "引用" });
    const code = screen.getByRole("button", { name: "代码" });
    expect(quote).toHaveAttribute("aria-pressed", "true");
    expect(code).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(quote);
    fireEvent.click(code);
    expect(vi.mocked(toggleBlockquote).mock.calls).toEqual([[view]]);
    expect(vi.mocked(toggleCodeBlock).mock.calls).toEqual([[view]]);
  });

  it("canWrapQuote=false 时引用按钮禁用且点击不执行", () => {
    renderToolbar({ canWrapQuote: false });
    const quote = screen.getByRole("button", { name: "引用" });
    expect(quote).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(quote);
    expect(toggleBlockquote).not.toHaveBeenCalled();
  });

  it("canToggleHeading=false（表格单元格/原子选中）：三个标题按钮禁用且点击不执行", () => {
    renderToolbar({ canToggleHeading: false });
    for (const name of ["标题 1", "标题 2", "标题 3"]) {
      const btn = screen.getByRole("button", { name });
      expect(btn).toHaveAttribute("aria-disabled", "true");
      fireEvent.click(btn);
    }
    expect(toggleHeading).not.toHaveBeenCalled();
  });

  it("canToggleCodeBlock=false（表格单元格/原子选中）：代码按钮禁用且点击不执行", () => {
    renderToolbar({ canToggleCodeBlock: false });
    const code = screen.getByRole("button", { name: "代码" });
    expect(code).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(code);
    expect(toggleCodeBlock).not.toHaveBeenCalled();
  });
});

describe("TableToolbar × 插入菜单与删除当前块（#499）", () => {
  it("删除当前块不再常驻主行：主行无删除按钮；低频块也不在 DOM 中", () => {
    renderToolbar();
    expect(screen.queryByRole("button", { name: /删除当前块|删除块/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "块级公式" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Mermaid 图表" })).toBeNull();
    expect(screen.queryByRole("button", { name: "YAML Front Matter" })).toBeNull();
    expect(screen.queryByRole("button", { name: "分割线" })).toBeNull();
  });

  it("打开插入菜单：带浮层标记、role=menu，低频块齐全，点击调用对应块命令", () => {
    const { editor, view } = makeFakeEditor();
    renderToolbar({ blockLabel: "段落" }, () => editor);
    const menu = openInsertMenu();
    expect(menu).toHaveAttribute("data-titlebar-overlay", "");

    const items = within(menu).getAllByRole("menuitem");
    expect(items.map((el) => el.textContent?.trim())).toEqual([
      "分割线",
      "块级公式",
      "行内公式",
      "Mermaid 图表",
      "提示框",
      "目录 [TOC]",
      "YAML Front Matter",
      "删除当前块段落",
    ]);

    // 逐项点击（每项点击后菜单关闭，需重新打开）
    const clickItem = (name: string) => {
      if (!screen.queryByRole("menu", { name: "插入" })) openInsertMenu();
      fireEvent.click(screen.getByRole("menuitem", { name }));
    };
    clickItem("分割线");
    clickItem("块级公式");
    clickItem("行内公式");
    clickItem("Mermaid 图表");
    clickItem("提示框");
    clickItem("目录 [TOC]");
    clickItem("YAML Front Matter");

    expect(vi.mocked(insertHr).mock.calls).toEqual([[view]]);
    expect(vi.mocked(insertMathBlock).mock.calls).toEqual([[view]]);
    expect(vi.mocked(insertInlineMath).mock.calls).toEqual([[view]]);
    expect(vi.mocked(turnIntoMermaid).mock.calls).toEqual([[view]]);
    expect(vi.mocked(insertCallout).mock.calls).toEqual([[view, "note"]]);
    expect(vi.mocked(insertToc).mock.calls).toEqual([[view]]);
    expect(vi.mocked(insertFrontmatter).mock.calls).toEqual([[view]]);
  });

  it("表格单元格内（canInsertBlock/canToggleCodeBlock=false）：块级插入项与 Mermaid 禁用并提示，行内公式仍可用", () => {
    const { editor } = makeFakeEditor();
    renderToolbar(
      { inTable: true, canInsertBlock: false, canToggleCodeBlock: false },
      () => editor,
    );
    const menu = openInsertMenu();
    for (const name of [/分割线/, /块级公式/, /提示框/, /目录 \[TOC\]/, /Mermaid 图表/]) {
      const item = within(menu).getByRole("menuitem", { name });
      expect(item).toBeDisabled();
      expect(item.textContent).toContain("表格内不可用");
      fireEvent.click(item);
    }
    expect(insertHr).not.toHaveBeenCalled();
    expect(insertMathBlock).not.toHaveBeenCalled();
    expect(insertCallout).not.toHaveBeenCalled();
    expect(insertToc).not.toHaveBeenCalled();
    expect(turnIntoMermaid).not.toHaveBeenCalled();

    const inlineMath = within(menu).getByRole("menuitem", { name: "行内公式" });
    expect(inlineMath).not.toBeDisabled();
    fireEvent.click(inlineMath);
    expect(vi.mocked(insertInlineMath).mock.calls).toEqual([[expect.anything()]]);
  });

  it("非表格上下文禁用（原子节点选中/代码块）：提示「当前上下文不可用」，行内公式禁用", () => {
    const { editor } = makeFakeEditor();
    renderToolbar(
      {
        canInsertBlock: false,
        canToggleCodeBlock: false,
        canInsertInlineMath: false,
      },
      () => editor,
    );
    const menu = openInsertMenu();
    const item = within(menu).getByRole("menuitem", { name: /分割线/ });
    expect(item).toBeDisabled();
    expect(item.textContent).toContain("当前上下文不可用");
    const inlineMath = within(menu).getByRole("menuitem", { name: /行内公式/ });
    expect(inlineMath).toBeDisabled();
    expect(inlineMath.textContent).toContain("当前上下文不可用");
    fireEvent.click(inlineMath);
    expect(insertInlineMath).not.toHaveBeenCalled();
  });

  it("已有 frontmatter 时 YAML Front Matter 菜单项禁用并提示「已有」", () => {
    const { editor } = makeFakeEditor();
    renderToolbar({ hasFrontmatter: true }, () => editor);
    const menu = openInsertMenu();
    const item = within(menu).getByRole("menuitem", { name: /YAML Front Matter/ });
    expect(item).toBeDisabled();
    expect(item.textContent).toContain("已有");
    fireEvent.click(item);
    expect(insertFrontmatter).not.toHaveBeenCalled();
  });

  it("删除当前块：菜单项显示当前块名称，点击调用 deleteCurrentBlock 并弹出可撤销提示", () => {
    const { editor, view } = makeFakeEditor();
    renderToolbar({ blockLabel: "代码块" }, () => editor);
    const menu = openInsertMenu();
    const del = within(menu).getByRole("menuitem", { name: /删除当前块/ });
    expect(del.textContent).toContain("代码块");
    expect(del.className).toContain("tt-danger");

    fireEvent.click(del);
    expect(vi.mocked(deleteCurrentBlock).mock.calls).toHaveLength(1);
    expect(vi.mocked(deleteCurrentBlock).mock.calls[0][0]).toBe(view);
    expect(useUI.getState().notice?.text).toBe("已删除代码块（Ctrl/Cmd+Z 可撤销）");
    expect(screen.queryByRole("menu", { name: "插入" })).toBeNull();
  });

  it("deleteCurrentBlock 返回 null（无可删块）时不弹提示", () => {
    vi.mocked(deleteCurrentBlock).mockReturnValue(null);
    const { editor } = makeFakeEditor();
    renderToolbar({}, () => editor);
    openInsertMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: /删除当前块/ }));
    expect(useUI.getState().notice).toBeNull();
  });

  it("撤销提示与菜单提示都用实际删除目标名称（DOM 回退删除元数据时不被陈旧 selection 的段落标签带偏）", () => {
    vi.mocked(deleteBlockLabel).mockReturnValue("元数据");
    vi.mocked(deleteCurrentBlock).mockReturnValue("元数据");
    const { editor } = makeFakeEditor();
    renderToolbar({ blockLabel: "段落" }, () => editor);
    const menu = openInsertMenu();
    const del = within(menu).getByRole("menuitem", { name: /删除当前块/ });
    // 打开菜单时已按同一口径解析出真实目标，而不是沿用 context.blockLabel 的「段落」
    expect(del.textContent).toContain("元数据");
    expect(del.textContent).not.toContain("段落");
    fireEvent.click(del);
    expect(useUI.getState().notice?.text).toBe("已删除元数据（Ctrl/Cmd+Z 可撤销）");
  });

  it("删除当前块传入打开菜单前捕获的活动元素；Esc 归还焦点或菜单互切后不被工具栏元素覆盖", () => {
    const editorEl = document.createElement("button");
    editorEl.textContent = "editor-active";
    document.body.appendChild(editorEl);
    editorEl.focus();
    expect(document.activeElement).toBe(editorEl);

    const { editor } = makeFakeEditor();
    renderToolbar({ inTable: true }, () => editor);
    const insertTrigger = screen.getByRole("button", { name: "插入" });

    // 第一次打开：捕获编辑器活动元素
    fireEvent.click(insertTrigger);
    expect(document.activeElement).not.toBe(editorEl);
    // Esc 关闭：焦点归还触发按钮（位于工具栏内）
    fireEvent.keyDown(document.activeElement as Element, { key: "Escape" });
    expect(document.activeElement).toBe(insertTrigger);
    // 再次打开：活动元素是工具栏触发按钮，不得覆盖此前捕获的编辑器元素
    fireEvent.click(insertTrigger);
    // 菜单互切：插入 → 表格操作 → 插入
    fireEvent.click(screen.getByRole("button", { name: "表格操作" }));
    expect(screen.getByRole("menu", { name: "表格操作" })).toBeInTheDocument();
    fireEvent.click(insertTrigger);
    expect(screen.getByRole("menu", { name: "插入" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("menuitem", { name: /删除当前块/ }));

    expect(vi.mocked(deleteCurrentBlock).mock.calls).toHaveLength(1);
    expect(vi.mocked(deleteCurrentBlock).mock.calls[0][1]).toBe(editorEl);
    editorEl.remove();
  });

  it("菜单键盘可达：打开聚焦首项，方向键移动，Home/End，Esc 关闭并归还焦点且不冒泡", () => {
    const { editor } = makeFakeEditor();
    renderToolbar({}, () => editor);
    const trigger = screen.getByRole("button", { name: "插入" });
    fireEvent.click(trigger);
    const menu = screen.getByRole("menu", { name: "插入" });

    const first = within(menu).getByRole("menuitem", { name: "分割线" });
    const second = within(menu).getByRole("menuitem", { name: "块级公式" });
    expect(document.activeElement).toBe(first);

    fireEvent.keyDown(first, { key: "ArrowDown" });
    expect(document.activeElement).toBe(second);
    fireEvent.keyDown(second, { key: "Home" });
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(first, { key: "End" });
    const items = within(menu).getAllByRole("menuitem");
    expect(document.activeElement).toBe(items[items.length - 1]);

    // Esc：关闭菜单、焦点回到触发按钮、且不冒泡到 window 上的全局监听（禅模式 Esc 退出）
    const onWindowKey = vi.fn();
    window.addEventListener("keydown", onWindowKey);
    fireEvent.keyDown(document.activeElement as Element, { key: "Escape" });
    window.removeEventListener("keydown", onWindowKey);
    expect(screen.queryByRole("menu", { name: "插入" })).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(onWindowKey).not.toHaveBeenCalled();
  });

  it("点击外部关闭菜单", () => {
    renderToolbar();
    openInsertMenu();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole("menu", { name: "插入" })).toBeNull();
  });

  it("再次点击触发按钮收起菜单并把焦点归还触发按钮", () => {
    renderToolbar();
    const trigger = screen.getByRole("button", { name: "插入" });
    fireEvent.click(trigger);
    expect(screen.getByRole("menu", { name: "插入" })).toBeInTheDocument();
    expect(document.activeElement).not.toBe(trigger);

    fireEvent.click(trigger);
    expect(screen.queryByRole("menu", { name: "插入" })).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("菜单间直接切换：从插入菜单点到表格菜单不丢失菜单与焦点", () => {
    const { editor } = makeFakeEditor();
    renderToolbar({ inTable: true }, () => editor);
    openInsertMenu();
    fireEvent.click(screen.getByRole("button", { name: "表格操作" }));
    const tableMenu = screen.getByRole("menu", { name: "表格操作" });
    expect(tableMenu).toBeInTheDocument();
    expect(document.activeElement).toBe(
      within(tableMenu).getByRole("menuitem", { name: "在上方插入行" }),
    );
  });

  it("焦点离开工具组（如唤起模态）时收起菜单", () => {
    renderToolbar();
    openInsertMenu();
    const outside = document.createElement("button");
    document.body.appendChild(outside);
    fireEvent.blur(document.activeElement as Element, { relatedTarget: outside });
    expect(screen.queryByRole("menu", { name: "插入" })).toBeNull();
    outside.remove();
  });

  it("Esc：存在更高层模态（role=dialog，即使未取焦点）时让出 Esc；非模态浮层仍拦截", () => {
    renderToolbar();
    // 非模态浮层（斜杠菜单标记），焦点仍在工具栏菜单内：Esc 仍由本菜单拦截
    const slashPopup = document.createElement("div");
    slashPopup.setAttribute("data-titlebar-overlay", "");
    document.body.appendChild(slashPopup);
    openInsertMenu();
    const onWindowKey = vi.fn();
    window.addEventListener("keydown", onWindowKey);
    fireEvent.keyDown(document.activeElement as Element, { key: "Escape" });
    expect(onWindowKey).not.toHaveBeenCalled();
    expect(screen.queryByRole("menu", { name: "插入" })).toBeNull();
    window.removeEventListener("keydown", onWindowKey);
    slashPopup.remove();

    // 更高层模态（role=dialog，未移动焦点——如快捷键唤起的帮助弹窗）：
    // 菜单仍打开时按 Esc：只收起本菜单、不拦截事件，让模态收到 Esc
    const modal = document.createElement("div");
    modal.setAttribute("role", "dialog");
    modal.setAttribute("data-titlebar-overlay", "");
    document.body.appendChild(modal);
    openInsertMenu();
    expect(screen.getByRole("menu", { name: "插入" })).toBeInTheDocument();
    const onWindowKey2 = vi.fn();
    window.addEventListener("keydown", onWindowKey2);
    const notPrevented = fireEvent.keyDown(document.activeElement as Element, { key: "Escape" });
    window.removeEventListener("keydown", onWindowKey2);
    expect(onWindowKey2).toHaveBeenCalledTimes(1);
    expect(notPrevented).toBe(true);
    expect(screen.queryByRole("menu", { name: "插入" })).toBeNull();
    modal.remove();
  });

  it("editor 不存在时点击插入菜单项 / 删除当前块不抛错，删除提示回退到 context.blockLabel", () => {
    renderToolbar({ blockLabel: "段落" }, () => undefined);
    expect(() => {
      openInsertMenu();
      const del = screen.getByRole("menuitem", { name: /删除当前块/ });
      expect(del.textContent).toContain("段落");
      fireEvent.click(screen.getByRole("menuitem", { name: "分割线" }));
      openInsertMenu();
      fireEvent.click(screen.getByRole("menuitem", { name: /删除当前块/ }));
    }).not.toThrow();
  });

  it("活动目标编辑器切换（getEditor 身份变化）时收起菜单并清空捕获的活动元素", () => {
    const editorA = makeFakeEditor().editor;
    const editorB = makeFakeEditor().editor;
    const external = document.createElement("button");
    document.body.appendChild(external);
    external.focus();
    vi.mocked(deleteBlockLabel).mockReturnValue("元数据");

    const { rerender } = renderToolbar({}, () => editorA);
    openInsertMenu();
    // 首次打开：捕获的活动元素是编辑器外的焦点元素
    expect(vi.mocked(deleteBlockLabel).mock.calls.at(-1)?.[1]).toBe(external);
    expect(screen.getByRole("menu", { name: "插入" })).toBeInTheDocument();

    rerender(<TableToolbar getEditor={(() => editorB) as never} context={ctx()} />);
    expect(screen.queryByRole("menu", { name: "插入" })).toBeNull();
    // 目标切换 effect 已清空捕获的活动元素：同一提交里的重算调用收到 null（未清空则仍是 external）
    expect(vi.mocked(deleteBlockLabel).mock.calls.at(-1)?.[1]).toBeNull();

    // 目标切换后重开菜单：不再沿用旧目标的 external
    openInsertMenu();
    expect(vi.mocked(deleteBlockLabel).mock.calls.at(-1)?.[1]).not.toBe(external);
    external.remove();
  });

  it("文档内用户 HTML 的 role=dialog（无应用浮层标记）不被当作模态，Esc 仍由菜单拦截", () => {
    renderToolbar();
    const editorHtml = document.createElement("div");
    editorHtml.className = "ProseMirror";
    const fakeDialog = document.createElement("div");
    fakeDialog.setAttribute("role", "dialog");
    editorHtml.appendChild(fakeDialog);
    document.body.appendChild(editorHtml);

    openInsertMenu();
    const onWindowKey = vi.fn();
    window.addEventListener("keydown", onWindowKey);
    fireEvent.keyDown(document.activeElement as Element, { key: "Escape" });
    window.removeEventListener("keydown", onWindowKey);
    expect(onWindowKey).not.toHaveBeenCalled();
    expect(screen.queryByRole("menu", { name: "插入" })).toBeNull();
    editorHtml.remove();
  });
});

describe("TableToolbar × 表格上下文（#499）", () => {
  it("非表格：表格按钮为「插入表格」，打开网格选择器（64 格 + 浮层标记），点击外部关闭", () => {
    const { editor } = makeFakeEditor();
    renderToolbar({ inTable: false }, () => editor);
    const trigger = screen.getByRole("button", { name: "插入表格" });
    expect(trigger).toHaveAttribute("title", "插入表格");
    fireEvent.click(trigger);

    const picker = document.querySelector(".table-picker");
    expect(picker).not.toBeNull();
    expect(picker).toHaveAttribute("data-titlebar-overlay", "");
    expect(document.querySelectorAll(".picker-cell")).toHaveLength(64);

    fireEvent.mouseDown(document.body);
    expect(document.querySelector(".table-picker")).toBeNull();
  });

  it("网格选择器打开期间光标进入表格：收起浮层而不是原地变成「表格操作」菜单", () => {
    const { editor } = makeFakeEditor();
    // 复用同一 getEditor 引用：只让 context.inTable 变化，真实锚定表格模式失配 effect
    const getEditor = () => editor;
    const { rerender } = render(
      <TableToolbar getEditor={getEditor as never} context={ctx({ inTable: false })} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "插入表格" }));
    expect(document.querySelector(".table-picker")).not.toBeNull();

    rerender(<TableToolbar getEditor={getEditor as never} context={ctx({ inTable: true })} />);
    expect(document.querySelector(".table-picker")).toBeNull();
    expect(screen.queryByRole("menu", { name: "表格操作" })).toBeNull();
  });

  it("表格操作菜单打开期间光标离开表格：自动收起菜单", () => {
    const { editor } = makeFakeEditor();
    const getEditor = () => editor;
    const { rerender } = render(
      <TableToolbar getEditor={getEditor as never} context={ctx({ inTable: true })} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "表格操作" }));
    expect(screen.getByRole("menu", { name: "表格操作" })).toBeInTheDocument();

    rerender(<TableToolbar getEditor={getEditor as never} context={ctx({ inTable: false })} />);
    expect(screen.queryByRole("menu", { name: "表格操作" })).toBeNull();
    expect(document.querySelector(".table-picker")).toBeNull();
  });

  it("插入表格仅在列表项首段退出列表（第二段起原地插入）", () => {
    vi.mocked(isFirstBlockInListItem)
      .mockReturnValueOnce(true)
      .mockReturnValueOnce(false);
    const { editor, commandsCalls } = makeFakeEditor();
    renderToolbar({}, () => editor);
    const pick = () => {
      fireEvent.click(screen.getByRole("button", { name: "插入表格" }));
      fireEvent.click(document.querySelector(".picker-cell")!);
    };
    pick();
    expect(exitListIfNeeded).toHaveBeenCalledTimes(1);
    pick();
    expect(exitListIfNeeded).toHaveBeenCalledTimes(1);
    expect(commandsCalls).toEqual(["insertTable", "insertTable"]);
  });

  it("表格内：表格按钮切换为「表格操作」菜单，不直接平铺 10 个按钮", () => {
    const { editor } = makeFakeEditor();
    renderToolbar({ inTable: true }, () => editor);
    expect(screen.queryByRole("button", { name: "插入表格" })).toBeNull();
    expect(screen.queryByRole("button", { name: "在下方插入行" })).toBeNull();
    const trigger = screen.getByRole("button", { name: "表格操作" });
    expect(trigger).toHaveAttribute("title", "表格操作");
    expect(trigger.className).toContain("tt-active");

    fireEvent.click(trigger);
    const menu = screen.getByRole("menu", { name: "表格操作" });
    expect(menu).toHaveAttribute("data-titlebar-overlay", "");
    expect(within(menu).getAllByRole("menuitem").map((el) => el.textContent?.trim())).toEqual([
      "在上方插入行",
      "在下方插入行",
      "删除当前行",
      "在左侧插入列",
      "在右侧插入列",
      "删除当前列",
      "左对齐",
      "居中",
      "右对齐",
      "删除整张表格",
    ]);
  });

  it("表格操作菜单：行列增删 / 对齐 / 删除表格调用对应命令", () => {
    const { editor, view, commandsCalls } = makeFakeEditor();
    renderToolbar({ inTable: true }, () => editor);
    const clickItem = (name: string) => {
      if (!screen.queryByRole("menu", { name: "表格操作" })) {
        fireEvent.click(screen.getByRole("button", { name: "表格操作" }));
      }
      fireEvent.click(screen.getByRole("menuitem", { name }));
    };
    clickItem("在上方插入行");
    clickItem("在下方插入行");
    clickItem("在左侧插入列");
    clickItem("在右侧插入列");
    clickItem("左对齐");
    clickItem("居中");
    clickItem("右对齐");
    expect(commandsCalls).toEqual([
      "addRowBefore",
      "addRowAfter",
      "addColBefore",
      "addColAfter",
      "setAlign",
      "setAlign",
      "setAlign",
    ]);

    clickItem("删除当前列");
    expect(deleteColumnMock).toHaveBeenCalledTimes(1);
    expect(deleteColumnMock.mock.calls[0][0]).toBe(view.state);
    expect(typeof deleteColumnMock.mock.calls[0][1]).toBe("function");

    clickItem("删除当前行");
    expect(deleteRowMock).toHaveBeenCalledTimes(1);
    expect(deleteRowMock.mock.calls[0][0]).toBe(view.state);
    expect(view.focus).toHaveBeenCalled();

    clickItem("删除整张表格");
    expect(commandsCalls.slice(-2)).toEqual(["selectTable", "deleteSelectedCells"]);
  });

  it("editor 不存在时点击删列 / 删行 / 删除表格不抛错（无操作）", () => {
    renderToolbar({ inTable: true }, () => undefined);
    expect(() => {
      fireEvent.click(screen.getByRole("button", { name: "表格操作" }));
      fireEvent.click(screen.getByRole("menuitem", { name: "删除当前列" }));
      fireEvent.click(screen.getByRole("button", { name: "表格操作" }));
      fireEvent.click(screen.getByRole("menuitem", { name: "删除当前行" }));
      fireEvent.click(screen.getByRole("button", { name: "表格操作" }));
      fireEvent.click(screen.getByRole("menuitem", { name: "删除整张表格" }));
    }).not.toThrow();
    expect(deleteColumnMock).not.toHaveBeenCalled();
    expect(deleteRowMock).not.toHaveBeenCalled();
  });
});

describe("TableToolbar × 分片水合（#431 评审）", () => {
  it("view 外的表格命令执行前补齐当前 view 的水合", () => {
    const schema = new Schema({
      nodes: {
        doc: { content: "block+" },
        paragraph: {
          group: "block",
          content: "text*",
          toDOM: () => ["p", 0],
          parseDOM: [{ tag: "p" }],
        },
        text: { group: "inline" },
      },
    });
    const fullDoc = schema.nodes.doc.create(
      null,
      Array.from({ length: 40 }, (_, i) =>
        schema.nodes.paragraph.create(null, schema.text(`block-${i}`)),
      ),
    );
    const root = document.createElement("div");
    document.body.append(root);
    const real = new EditorView(root, {
      state: EditorState.create({
        doc: fullDoc,
        selection: TextSelection.create(fullDoc, 1),
      }),
    });
    const task = startDocHydration({
      view: real,
      fullDoc,
      fromCache: true,
      chunkSize: 8,
    });
    expect(hasActiveHydration(real)).toBe(true);

    const { editor, commandsCalls } = makeFakeEditor(real);
    renderToolbar({ inTable: true }, () => editor);
    fireEvent.click(screen.getByRole("button", { name: "表格操作" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "删除整张表格" }));

    // 命令执行前已补齐：不会在截断文档上操作
    expect(hasActiveHydration(real)).toBe(false);
    expect(real.state.doc.childCount).toBe(40);
    expect(commandsCalls).toEqual(["selectTable", "deleteSelectedCells"]);

    task.cancel();
    real.destroy();
  });

  it("大文档水合中打开插入菜单：先补齐水合再解析删除目标提示，不被首片选区带偏", () => {
    const schema = new Schema({
      nodes: {
        doc: { content: "block+" },
        paragraph: {
          group: "block",
          content: "text*",
          toDOM: () => ["p", 0],
          parseDOM: [{ tag: "p" }],
        },
        text: { group: "inline" },
      },
    });
    const fullDoc = schema.nodes.doc.create(
      null,
      Array.from({ length: 40 }, (_, i) =>
        schema.nodes.paragraph.create(null, schema.text(`block-${i}`)),
      ),
    );
    let cachedPos = -1;
    fullDoc.descendants((node, pos) => {
      if (node.isText && node.text === "block-30") cachedPos = pos + node.nodeSize;
      return true;
    });
    expect(cachedPos).toBeGreaterThan(0);

    const root = document.createElement("div");
    document.body.append(root);
    const real = new EditorView(root, {
      state: EditorState.create({
        doc: fullDoc,
        selection: TextSelection.create(fullDoc, 1),
      }),
    });
    const task = startDocHydration({
      view: real,
      fullDoc,
      fromCache: true,
      selection: { anchor: cachedPos, head: cachedPos },
      chunkSize: 8,
    });
    expect(hasActiveHydration(real)).toBe(true);
    expect(real.state.doc.childCount).toBeLessThan(40);

    const hydrationSeen: boolean[] = [];
    vi.mocked(deleteBlockLabel).mockImplementation((view) => {
      hydrationSeen.push(hasActiveHydration(view as EditorView));
      return "段落";
    });
    const { editor } = makeFakeEditor(real);
    // context.blockLabel 是陈旧值「元数据」；菜单应显示解析出的真实目标「段落」
    renderToolbar({ blockLabel: "元数据" }, () => editor);
    fireEvent.click(screen.getByRole("button", { name: "插入" }));

    // 首次解析（toggleMenu 内）与后续重算都必须发生在水合补齐之后
    expect(hydrationSeen.length).toBeGreaterThanOrEqual(1);
    expect(hydrationSeen[0]).toBe(false);
    expect(hydrationSeen.every((v) => v === false)).toBe(true);
    expect(real.state.doc.childCount).toBe(40);
    const del = screen.getByRole("menuitem", { name: /删除当前块/ });
    expect(del.textContent).toContain("段落");
    expect(del.textContent).not.toContain("元数据");

    task.cancel();
    real.destroy();
  });
});
