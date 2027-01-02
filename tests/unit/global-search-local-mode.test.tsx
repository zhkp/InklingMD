// 全局搜索：单文件/无文件夹模式本地搜索 + 一键打开所在文件夹 + 对话式引导（#500）
//
// 覆盖真实副作用：
// - 单文件模式搜索已打开标签页（含未保存）与最近文件，不调用工作区磁盘扫描、不再报「未打开工作区」；
// - 一键「打开所在文件夹并搜索」直接 openWorkspace(当前文件父目录)（不走目录选择器），
//   打开后侧边栏可见并沿用当前查询自动重搜；
// - 打开失败给出可行动提示且保留本地结果，可重试；
// - 无任何文件时回退到「打开文件夹…」选择流程；
// - 模态 ARIA / 可访问名称 / 焦点陷阱 / 快速打开切换 / 友好错误提示
//   （focus-visible 焦点环与 reduced-motion 动效由 E2E 用真实 computed style 覆盖）。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { GlobalSearchPanel } from "../../src/components/GlobalSearch/GlobalSearchPanel";
import { ExportFeedbackDialog } from "../../src/components/Export/ExportFeedbackDialog";
import { ShortcutsHelp } from "../../src/components/Shortcuts/ShortcutsHelp";
import { useWorkspace, type OpenTab, type WorkspaceState } from "../../src/store/workspace";
import { useUI } from "../../src/store/ui";
import { useExportFeedback } from "../../src/store/exportFeedback";
import * as fsApi from "../../src/lib/fs";
import * as openEntries from "../../src/lib/openEntries";

function tab(path: string, content: string, extra: Partial<OpenTab> = {}): OpenTab {
  return {
    path,
    content,
    dirty: false,
    lastSavedAt: null,
    cursorPos: null,
    scrollTop: null,
    ...extra,
  };
}

const originalOpenFile = useWorkspace.getState().openFile;

function resetWorkspace(overrides: Partial<WorkspaceState> = {}) {
  useWorkspace.setState({
    rootPath: null,
    workspaceMode: null,
    tree: null,
    workspaceLoading: false,
    openTabs: [],
    activeTabPath: null,
    currentFile: null,
    currentContent: "",
    dirty: false,
    recentFiles: [],
    bookmarks: [],
    expandedDirs: new Set(),
    loadedDirs: new Set(),
    loadingDirs: new Set(),
    directoryErrors: new Map(),
    openingFiles: new Set(),
    fileOpenErrors: new Map(),
    openFile: originalOpenFile,
    ...overrides,
  });
}

describe("GlobalSearchPanel 无文件夹/单文件模式（#500）", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useUI.setState({ sidebarVisible: true });
    useExportFeedback.getState().dismissPdf();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    useExportFeedback.getState().dismissPdf();
  });

  it("单文件模式搜索已打开标签页（含未保存）与最近文件，不扫描工作区、不报「未打开工作区」", async () => {
    resetWorkspace({
      workspaceMode: "file",
      rootPath: "/docs",
      openTabs: [
        tab("/docs/draft.md", "# 草稿\n\n刚写下的 needle 关键词。\n", { dirty: true }),
        tab("/docs/clean.md", "# 干净文件\n\n干净文件里的 needle 内容。\n"),
      ],
      activeTabPath: "/docs/draft.md",
      currentFile: "/docs/draft.md",
      recentFiles: [
        "/docs/draft.md",
        "/docs/clean.md",
        "/docs/recent.md",
        "/docs/gone.md",
      ],
    });
    const searchMock = vi
      .spyOn(fsApi, "searchInWorkspace")
      .mockResolvedValue({ hits: [], truncated: false });
    const readMock = vi
      .spyOn(fsApi, "readTextFile")
      .mockImplementation(async (p: string) => {
        if (p === "/docs/recent.md") {
          return "# 最近\n\n最近文件里的 needle 内容。\n";
        }
        throw new Error("文件不存在");
      });

    const { container } = render(
      <GlobalSearchPanel getEditor={() => undefined} onClose={() => {}} />,
    );

    const input = screen.getByPlaceholderText("搜索已打开与最近文件…");
    expect(screen.getByText("当前未打开文件夹")).toBeTruthy();
    expect(screen.getByText("已打开与最近文件")).toBeTruthy();
    expect(screen.queryByText("未打开工作区")).toBeNull();

    fireEvent.change(input, { target: { value: "needle" } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });

    expect(searchMock).not.toHaveBeenCalled();
    expect(readMock).toHaveBeenCalledTimes(2);
    expect(readMock).toHaveBeenCalledWith("/docs/recent.md");
    expect(readMock).toHaveBeenCalledWith("/docs/gone.md");

    expect(container.textContent).toContain("刚写下的");
    expect(container.textContent).toContain("干净文件里的");
    expect(container.textContent).toContain("最近文件里的");
    expect(screen.queryByText("未打开工作区")).toBeNull();

    // 只有 dirty 标签页带「未保存」；干净标签页与最近文件不带
    expect(screen.getAllByText("未保存")).toHaveLength(1);
    expect(screen.getByText("draft.md").closest(".gs-group")?.textContent).toContain("未保存");
    expect(screen.getByText("clean.md").closest(".gs-group")?.textContent).not.toContain("未保存");
    expect(screen.getByText("3 个文件，3 处匹配")).toBeTruthy();
    expect(
      screen.getByText(/1 个最近文件已不存在或无法读取，已跳过/),
    ).toBeTruthy();
  });

  it("一键「打开所在文件夹并搜索」：直接打开当前文件父目录、显示侧边栏并沿用查询自动重搜", async () => {
    resetWorkspace({
      workspaceMode: "file",
      rootPath: "/docs",
      openTabs: [
        tab("/docs/guide.md", "# 指南\n\n本地 needle 命中。\n", { dirty: true }),
      ],
      activeTabPath: "/docs/guide.md",
      currentFile: "/docs/guide.md",
      recentFiles: [],
    });
    useUI.setState({ sidebarVisible: false });
    const searchMock = vi.spyOn(fsApi, "searchInWorkspace").mockResolvedValue({
      hits: [
        {
          path: "/docs/other.md",
          line: 2,
          column: 1,
          preview: "工作区里的 needle 命中",
        },
      ],
      truncated: false,
    });
    const listDirMock = vi.spyOn(fsApi, "listDir").mockResolvedValue({
      name: "docs",
      path: "/docs",
      is_dir: true,
      children: [
        { name: "guide.md", path: "/docs/guide.md", is_dir: false, children: [] },
      ],
    });
    const pickerSpy = vi
      .spyOn(openEntries, "openWorkspaceEntry")
      .mockResolvedValue(undefined);

    const { container } = render(
      <GlobalSearchPanel getEditor={() => undefined} onClose={() => {}} />,
    );
    fireEvent.change(screen.getByPlaceholderText("搜索已打开与最近文件…"), {
      target: { value: "needle" },
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(container.textContent).toContain("本地");
    expect(searchMock).not.toHaveBeenCalled();

    const button = screen.getByRole("button", { name: "打开所在文件夹并搜索" });
    expect(button.getAttribute("title")).toBe("打开所在文件夹：/docs");
    await act(async () => {
      fireEvent.click(button);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(listDirMock).toHaveBeenCalledWith("/docs");
    expect(pickerSpy).not.toHaveBeenCalled();
    expect(useWorkspace.getState().workspaceMode).toBe("folder");
    expect(useWorkspace.getState().rootPath).toBe("/docs");
    expect(useUI.getState().sidebarVisible).toBe(true);

    // 状态变化触发重新搜索：保留查询，自动改走工作区磁盘搜索
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(searchMock).toHaveBeenCalledWith("/docs", "needle", false, false);
    expect(container.textContent).toContain("工作区里的");
    expect(screen.queryByText("当前未打开文件夹")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "打开所在文件夹并搜索" }),
    ).toBeNull();
    expect(screen.getByPlaceholderText("在工作区搜索…")).toBeTruthy();
    // 引导卡按钮卸载后焦点回到搜索框，不落到 body
    expect(document.activeElement).toBe(
      screen.getByRole("textbox", { name: "搜索关键词" }),
    );
  });

  it("未命名草稿的「打开所在文件夹」取最近真实文件目录，不信任可能过期的 rootPath", () => {
    resetWorkspace({
      workspaceMode: "file",
      // 旧文件父目录（单文件模式 openFile 打开其他目录文件不会更新 rootPath）
      rootPath: "/docs",
      openTabs: [
        tab("/docs/a.md", "a"),
        tab("/other/b.md", "b"),
        tab("untitled-1", "草稿", { isUntitled: true, dirty: true }),
      ],
      activeTabPath: "untitled-1",
      currentFile: "untitled-1",
      recentFiles: ["/other/b.md", "/docs/a.md"],
    });
    render(<GlobalSearchPanel getEditor={() => undefined} onClose={() => {}} />);

    const button = screen.getByRole("button", { name: "打开所在文件夹并搜索" });
    expect(button.getAttribute("title")).toBe("打开所在文件夹：/other");
  });

  it("无工作区时新建未命名草稿：仍用最近真实文件目录提供一键打开所在文件夹", () => {
    resetWorkspace({
      workspaceMode: null,
      rootPath: null,
      openTabs: [tab("untitled-1", "草稿内容", { isUntitled: true, dirty: true })],
      activeTabPath: "untitled-1",
      currentFile: "untitled-1",
      recentFiles: ["/notes/plan.md"],
    });
    render(<GlobalSearchPanel getEditor={() => undefined} onClose={() => {}} />);

    const button = screen.getByRole("button", { name: "打开所在文件夹并搜索" });
    expect(button.getAttribute("title")).toBe("打开所在文件夹：/notes");
    expect(screen.getByText(/正在搜索 1 个已打开标签页与 1 个最近文件/)).toBeTruthy();
  });

  it("打开文件夹失败时给出可行动的提示并保留本地结果，重试成功后恢复", async () => {
    resetWorkspace({
      workspaceMode: "file",
      rootPath: "/docs",
      openTabs: [
        tab("/docs/guide.md", "# 指南\n\n本地 needle 命中。\n", { dirty: true }),
      ],
      activeTabPath: "/docs/guide.md",
      currentFile: "/docs/guide.md",
      recentFiles: [],
    });
    vi.spyOn(fsApi, "searchInWorkspace").mockResolvedValue({
      hits: [],
      truncated: false,
    });
    const listDirMock = vi
      .spyOn(fsApi, "listDir")
      .mockRejectedValueOnce(new Error("permission denied"))
      .mockResolvedValue({
        name: "docs",
        path: "/docs",
        is_dir: true,
        children: [],
      });

    const { container } = render(
      <GlobalSearchPanel getEditor={() => undefined} onClose={() => {}} />,
    );
    fireEvent.change(screen.getByPlaceholderText("搜索已打开与最近文件…"), {
      target: { value: "needle" },
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(container.textContent).toContain("本地 needle 命中");

    fireEvent.click(screen.getByRole("button", { name: "打开所在文件夹并搜索" }));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("无法打开文件夹");
    expect(alert.textContent).toContain("permission denied");
    expect(alert.textContent).toContain("你仍可以搜索已打开与最近的文件");
    expect(useWorkspace.getState().workspaceMode).toBe("file");
    // 本地结果仍在、按钮恢复可点以便重试
    expect(container.textContent).toContain("本地 needle 命中");
    const retryButton = screen.getByRole("button", { name: "打开所在文件夹并搜索" });
    expect(retryButton).toBeEnabled();

    await act(async () => {
      fireEvent.click(retryButton);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(listDirMock).toHaveBeenCalledTimes(2);
    expect(useWorkspace.getState().workspaceMode).toBe("folder");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("没有任何已打开文件时提供「打开文件夹…」选择器入口，输入关键词也不报错", async () => {
    resetWorkspace();
    const pickerSpy = vi
      .spyOn(openEntries, "openWorkspaceEntry")
      .mockResolvedValue(undefined);

    render(<GlobalSearchPanel getEditor={() => undefined} onClose={() => {}} />);
    expect(screen.getByText("当前未打开文件夹")).toBeTruthy();
    expect(screen.getByText(/还没有打开文件/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "打开所在文件夹并搜索" })).toBeNull();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "打开文件夹…" }));
      await Promise.resolve();
    });
    expect(pickerSpy).toHaveBeenCalledTimes(1);

    fireEvent.change(screen.getByPlaceholderText("搜索已打开与最近文件…"), {
      target: { value: "needle" },
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(screen.queryByText("未打开工作区")).toBeNull();
    expect(screen.getByText("未找到匹配内容")).toBeTruthy();
    expect(screen.getByText(/还没有可搜索的文件/)).toBeTruthy();
  });

  it("模态 ARIA、可访问名称、焦点陷阱与页脚快速打开切换入口", () => {
    resetWorkspace({ workspaceMode: "folder", rootPath: "/docs" });
    const onOpenQuickOpen = vi.fn();
    render(
      <GlobalSearchPanel
        getEditor={() => undefined}
        onClose={() => {}}
        onOpenQuickOpen={onOpenQuickOpen}
      />,
    );

    const dialog = screen.getByRole("dialog");
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(dialog.getAttribute("aria-label")).toBe("全局搜索");

    const input = screen.getByRole("textbox", { name: "搜索关键词" });
    expect(document.activeElement).toBe(input);
    expect(screen.getByRole("checkbox", { name: "区分大小写" })).toBeTruthy();
    expect(screen.getByRole("checkbox", { name: "正则表达式" })).toBeTruthy();
    const close = screen.getByRole("button", { name: "关闭 (Esc)" });
    expect(close.tagName).toBe("BUTTON");

    const quick = screen.getByRole("button", { name: /快速打开文件/ });
    fireEvent.click(quick);
    expect(onOpenQuickOpen).toHaveBeenCalledTimes(1);

    // Tab 被限制在面板内：最后一项 → 第一项；Shift+Tab 反向环绕
    quick.focus();
    fireEvent.keyDown(quick, { key: "Tab" });
    expect(document.activeElement).toBe(input);
    input.focus();
    fireEvent.keyDown(input, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(quick);
    // 面板内全局快捷键互斥（操作提示仅说明关闭后按 Ctrl+P），按钮不声明 aria-keyshortcuts
    expect(quick.getAttribute("aria-keyshortcuts")).toBeNull();
  });

  it("输入法组字期间不触发面板命令：Enter/方向键/Esc 不生效，组字结束后恢复", async () => {
    const openFileMock = vi.fn().mockResolvedValue(undefined);
    resetWorkspace({
      workspaceMode: "file",
      rootPath: "/docs",
      openTabs: [
        tab("/docs/a.md", "needle A\n", { dirty: true }),
        tab("/docs/b.md", "needle B\n", { dirty: true }),
      ],
      activeTabPath: "/docs/a.md",
      currentFile: "/docs/a.md",
      recentFiles: [],
      openFile: openFileMock,
    });
    const onClose = vi.fn();
    const { container } = render(
      <GlobalSearchPanel getEditor={() => undefined} onClose={onClose} />,
    );
    const input = screen.getByPlaceholderText("搜索已打开与最近文件…");
    fireEvent.change(input, { target: { value: "needle" } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    const hitButtons = Array.from(
      container.querySelectorAll<HTMLButtonElement>(".gs-hit"),
    );
    expect(hitButtons).toHaveLength(2);
    expect(hitButtons[0].className).toContain("gs-hit-active");

    // 组字中按 Enter：确认候选，不打开命中也不关面板
    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    expect(openFileMock).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();

    // 组字中方向键：候选选择，不移动高亮
    fireEvent.keyDown(input, { key: "ArrowDown", isComposing: true });
    expect(hitButtons[0].className).toContain("gs-hit-active");
    expect(hitButtons[1].className).not.toContain("gs-hit-active");

    // 组字中 Esc：取消候选，不关闭面板
    fireEvent.keyDown(window, { key: "Escape", isComposing: true });
    expect(onClose).not.toHaveBeenCalled();

    // 组字结束后的同一按键仍是面板命令
    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter" });
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(openFileMock).toHaveBeenCalledWith("/docs/a.md");
    expect(onClose).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
  });

  it("工作区搜索的正则错误转换为有指导性的提示", async () => {
    resetWorkspace({ workspaceMode: "folder", rootPath: "/docs" });
    vi.spyOn(fsApi, "searchInWorkspace").mockRejectedValue(
      new Error("正则编译失败: regex parse error"),
    );

    render(<GlobalSearchPanel getEditor={() => undefined} onClose={() => {}} />);
    fireEvent.click(screen.getByTitle("正则表达式").querySelector("input")!);
    fireEvent.change(screen.getByPlaceholderText("在工作区搜索…"), {
      target: { value: "(" },
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });

    expect(
      screen.getByText("正则表达式无效：请检查括号、方括号与转义写法后重试。"),
    ).toBeTruthy();
    expect(screen.queryByText(/^正则编译失败/)).toBeNull();
  });

  it("本地搜索的非法正则在检索前拦下并给出写法指导", async () => {
    resetWorkspace({
      workspaceMode: "file",
      rootPath: "/docs",
      openTabs: [tab("/docs/a.md", "needle\n")],
      activeTabPath: "/docs/a.md",
      currentFile: "/docs/a.md",
    });
    const readMock = vi.spyOn(fsApi, "readTextFile");

    render(<GlobalSearchPanel getEditor={() => undefined} onClose={() => {}} />);
    fireEvent.click(screen.getByTitle("正则表达式").querySelector("input")!);
    fireEvent.change(screen.getByPlaceholderText("搜索已打开与最近文件…"), {
      target: { value: "(" },
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });

    expect(
      screen.getByText("正则表达式无效：请检查括号、方括号与转义写法后重试。"),
    ).toBeTruthy();
    expect(readMock).not.toHaveBeenCalled();
  });

  it("点击命中打开失败时在面板内提示，不静默无反馈", async () => {
    resetWorkspace({
      workspaceMode: "file",
      rootPath: "/docs",
      openTabs: [tab("/docs/a.md", "needle 命中\n", { dirty: true })],
      activeTabPath: "/docs/a.md",
      currentFile: "/docs/a.md",
      recentFiles: ["/docs/removed.md"],
    });
    vi.spyOn(fsApi, "readTextFile").mockResolvedValue("needle 在最近文件中\n");
    vi.spyOn(fsApi, "readDocument").mockRejectedValue({
      code: "notFound",
      message: "文件不存在: /docs/removed.md",
    });

    render(<GlobalSearchPanel getEditor={() => undefined} onClose={() => {}} />);
    fireEvent.change(screen.getByPlaceholderText("搜索已打开与最近文件…"), {
      target: { value: "needle" },
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });

    // 点击「最近文件」命中：openFile 尝试读盘失败
    const removedGroup = screen.getByText("removed.md").closest(".gs-group")!;
    const hitButton = removedGroup.querySelector<HTMLButtonElement>(".gs-hit")!;
    await act(async () => {
      fireEvent.click(hitButton);
      await Promise.resolve();
      await Promise.resolve();
    });

    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("无法打开「removed.md」");
    expect(alert.textContent).toContain("文件不存在: /docs/removed.md");
    // 结果列表保留，用户可重试或改选其他命中
    expect(screen.getByText("a.md")).toBeTruthy();
    expect(screen.getByText("removed.md")).toBeTruthy();
  });

  it("点击命中成功时关闭面板，把编辑权交还编辑器", async () => {
    const openFileMock = vi.fn().mockResolvedValue(undefined);
    resetWorkspace({
      workspaceMode: "file",
      rootPath: "/docs",
      openTabs: [tab("/docs/a.md", "needle 命中\n", { dirty: true })],
      activeTabPath: "/docs/a.md",
      currentFile: "/docs/a.md",
      recentFiles: [],
      openFile: openFileMock,
    });
    const onClose = vi.fn();
    render(<GlobalSearchPanel getEditor={() => undefined} onClose={onClose} />);
    fireEvent.change(screen.getByPlaceholderText("搜索已打开与最近文件…"), {
      target: { value: "needle" },
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });

    const group = screen.getByText("a.md").closest(".gs-group")!;
    const hitButton = group.querySelector<HTMLButtonElement>(".gs-hit")!;
    await act(async () => {
      fireEvent.click(hitButton);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(openFileMock).toHaveBeenCalledWith("/docs/a.md");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("在途打开文件期间关闭面板：迟到解析不得再调用 onClose（不误关新模态）", async () => {
    let resolveOpen!: () => void;
    const openFileMock = vi.fn().mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveOpen = resolve;
        }),
    );
    resetWorkspace({
      workspaceMode: "file",
      rootPath: "/docs",
      openTabs: [tab("/docs/a.md", "needle 命中\n", { dirty: true })],
      activeTabPath: "/docs/a.md",
      currentFile: "/docs/a.md",
      recentFiles: [],
      openFile: openFileMock,
    });
    const onClose = vi.fn();
    const { unmount } = render(
      <GlobalSearchPanel getEditor={() => undefined} onClose={onClose} />,
    );
    fireEvent.change(screen.getByPlaceholderText("搜索已打开与最近文件…"), {
      target: { value: "needle" },
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });

    const group = screen.getByText("a.md").closest(".gs-group")!;
    fireEvent.click(group.querySelector<HTMLButtonElement>(".gs-hit")!);
    await act(async () => {
      await Promise.resolve();
    });
    // 用户按 Esc / 切模态关闭面板后，在途的 openFile 才解析
    unmount();
    await act(async () => {
      resolveOpen();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(onClose).not.toHaveBeenCalled();
  });

  it("跳转后 200ms 内又打开其他模态时，不抢焦点也不移动选区", async () => {
    const openFileMock = vi.fn().mockResolvedValue(undefined);
    resetWorkspace({
      workspaceMode: "file",
      rootPath: "/docs",
      openTabs: [tab("/docs/a.md", "needle 命中\n", { dirty: true })],
      activeTabPath: "/docs/a.md",
      currentFile: "/docs/a.md",
      recentFiles: [],
      openFile: openFileMock,
    });
    const onClose = vi.fn();
    let modalOpen = false;
    const getEditor = vi.fn().mockReturnValue(undefined);
    render(
      <GlobalSearchPanel
        getEditor={getEditor}
        onClose={onClose}
        isAnyModalOpen={() => modalOpen}
      />,
    );
    fireEvent.change(screen.getByPlaceholderText("搜索已打开与最近文件…"), {
      target: { value: "needle" },
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    const group = screen.getByText("a.md").closest(".gs-group")!;
    await act(async () => {
      fireEvent.click(group.querySelector<HTMLButtonElement>(".gs-hit")!);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(onClose).toHaveBeenCalledTimes(1);

    // 200ms 定位定时器到点前用户打开了 QuickOpen 等其他模态
    modalOpen = true;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(getEditor).not.toHaveBeenCalled();
  });

  it("连续点击两条命中：只允许最后一次跳转生效，迟到的旧续体不得再次 onClose", async () => {
    let resolveA!: () => void;
    const openFileMock = vi.fn().mockImplementation((path: string) => {
      if (path === "/docs/a.md") {
        return new Promise<void>((resolve) => {
          resolveA = resolve;
        });
      }
      useWorkspace.setState({
        currentFile: "/docs/b.md",
        activeTabPath: "/docs/b.md",
      });
      return Promise.resolve();
    });
    resetWorkspace({
      workspaceMode: "file",
      rootPath: "/docs",
      openTabs: [
        tab("/docs/a.md", "needle A\n", { dirty: true }),
        tab("/docs/b.md", "needle B\n", { dirty: true }),
      ],
      activeTabPath: "/docs/a.md",
      currentFile: "/docs/a.md",
      recentFiles: [],
      openFile: openFileMock,
    });
    const onClose = vi.fn();
    render(<GlobalSearchPanel getEditor={() => undefined} onClose={onClose} />);
    fireEvent.change(screen.getByPlaceholderText("搜索已打开与最近文件…"), {
      target: { value: "needle" },
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });

    const hitA = screen
      .getByText("a.md")
      .closest(".gs-group")!
      .querySelector<HTMLButtonElement>(".gs-hit")!;
    const hitB = screen
      .getByText("b.md")
      .closest(".gs-group")!
      .querySelector<HTMLButtonElement>(".gs-hit")!;
    fireEvent.click(hitA);
    await act(async () => {
      await Promise.resolve();
    });
    await act(async () => {
      fireEvent.click(hitB);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(onClose).toHaveBeenCalledTimes(1);

    // A 的延迟续体迟到：jumpSeq 已推进，不得再次 onClose
    await act(async () => {
      resolveA();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(onClose).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
  });

  it("更高层阻断模态（冲突确认）不被搜索 inert、不被抢焦点，Esc 让位", () => {
    const onClose = vi.fn();
    const { container } = render(
      <>
        <button type="button">背景按钮</button>
        <GlobalSearchPanel
          getEditor={() => undefined}
          onClose={onClose}
        />
        <div
          role="dialog"
          aria-modal="true"
          aria-label="文件冲突"
          className="conflict-overlay"
        >
          <button type="button">继续编辑</button>
        </div>
      </>,
    );

    const conflict = container.querySelector(".conflict-overlay")!;
    expect(conflict.hasAttribute("inert")).toBe(false);
    expect(conflict.hasAttribute("aria-hidden")).toBe(false);

    const conflictBtn = screen.getByRole("button", { name: "继续编辑" });
    conflictBtn.focus();
    expect(document.activeElement).toBe(conflictBtn);

    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
  });

  it("PDF 导出反馈弹窗（内层 role=dialog）作为兄弟挂载时不被搜索 inert", () => {
    useExportFeedback.getState().beginPdf("正在整理版式…");
    const { container } = render(
      <>
        <GlobalSearchPanel getEditor={() => undefined} onClose={() => {}} />
        <ExportFeedbackDialog />
      </>,
    );

    const feedbackDialog = container.querySelector(
      '[role="dialog"][aria-modal="true"].export-feedback-dialog',
    );
    expect(feedbackDialog).toBeTruthy();
    const feedbackRoot = feedbackDialog!.parentElement!;
    expect(feedbackRoot.hasAttribute("inert")).toBe(false);
    expect(feedbackRoot.getAttribute("aria-hidden")).toBeNull();
  });

  it("本地搜索区分 Rust 写法不支持与语法错误，给出不误导的指导", async () => {
    resetWorkspace({
      workspaceMode: "file",
      rootPath: "/docs",
      openTabs: [tab("/docs/a.md", "needle 中文内容\n")],
      activeTabPath: "/docs/a.md",
      currentFile: "/docs/a.md",
    });
    render(<GlobalSearchPanel getEditor={() => undefined} onClose={() => {}} />);
    fireEvent.click(screen.getByTitle("正则表达式").querySelector("input")!);
    const input = screen.getByPlaceholderText("搜索已打开与最近文件…");

    // Rust 内联标志写法：JS 无法编译，但应提示「本地不支持」而不是语法错误
    fireEvent.change(input, { target: { value: "(?i)needle" } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(screen.getByText("该正则暂不支持本地搜索")).toBeTruthy();
    expect(screen.getByText(/该正则在本地搜索中不受支持/)).toBeTruthy();
    expect(
      screen.queryByText("正则表达式无效：请检查括号、方括号与转义写法后重试。"),
    ).toBeNull();
    expect(screen.queryByText("未找到匹配内容")).toBeNull();
    // 未执行检索时不得同时播报「无匹配结果」
    expect(screen.queryByText("无匹配结果")).toBeNull();

    // JS 可编译但 bufferSearch 判为不支持的 Rust 构造（\p{...}）：同样给出不支持说明
    fireEvent.change(input, { target: { value: "\\p{Han}" } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(screen.getByText("该正则暂不支持本地搜索")).toBeTruthy();
    expect(screen.queryByText("未找到匹配内容")).toBeNull();
    expect(screen.queryByText("无匹配结果")).toBeNull();

    // 清空输入：旧的不支持状态不得与「输入关键词开始搜索」空态同时闪现
    fireEvent.change(input, { target: { value: "" } });
    expect(screen.queryByText("该正则暂不支持本地搜索")).toBeNull();
    expect(screen.getByText("输入关键词开始搜索")).toBeTruthy();
  });

  it("混合 ASCII 与中文来源的 \\w+ 搜索：命中保留，部分未检索只显示警告不渲染空态块", async () => {
    resetWorkspace({
      workspaceMode: "file",
      rootPath: "/docs",
      openTabs: [
        tab("/docs/ascii.md", "needle\n"),
        tab("/docs/zh.md", "中文内容\n"),
      ],
      activeTabPath: "/docs/ascii.md",
      currentFile: "/docs/ascii.md",
    });
    const { container } = render(
      <GlobalSearchPanel getEditor={() => undefined} onClose={() => {}} />,
    );
    fireEvent.click(screen.getByTitle("正则表达式").querySelector("input")!);
    fireEvent.change(screen.getByPlaceholderText("搜索已打开与最近文件…"), {
      target: { value: "\\w+" },
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });

    expect(container.textContent).toContain("ascii.md");
    expect(container.textContent).toContain("needle");
    expect(screen.getByText(/部分含非 ASCII 内容的文件未检索/)).toBeTruthy();
    expect(screen.queryByText("该正则暂不支持本地搜索")).toBeNull();
    expect(screen.queryByText("未找到匹配内容")).toBeNull();
  });

  it("纯中文来源 + \\w+：说明非 ASCII 语义限制，不误报语法不支持或「无匹配结果」", async () => {
    resetWorkspace({
      workspaceMode: "file",
      rootPath: "/docs",
      openTabs: [tab("/docs/zh.md", "中文内容\n")],
      activeTabPath: "/docs/zh.md",
      currentFile: "/docs/zh.md",
    });
    render(<GlobalSearchPanel getEditor={() => undefined} onClose={() => {}} />);
    fireEvent.click(screen.getByTitle("正则表达式").querySelector("input")!);
    fireEvent.change(screen.getByPlaceholderText("搜索已打开与最近文件…"), {
      target: { value: "\\w+" },
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });

    expect(screen.getByText("含非 ASCII 内容的文件未检索")).toBeTruthy();
    expect(
      screen.getByText(/含非 ASCII 内容的文件未检索（本地正则引擎限制）/),
    ).toBeTruthy();
    expect(screen.queryByText("该正则暂不支持本地搜索")).toBeNull();
    expect(screen.queryByText(/该正则在本地搜索中不受支持/)).toBeNull();
    expect(screen.queryByText("无匹配结果")).toBeNull();
  });

  it("混合来源 + \\d+ 零命中：显示无匹配结果与局部未检索警告，不算「暂不支持」", async () => {
    resetWorkspace({
      workspaceMode: "file",
      rootPath: "/docs",
      openTabs: [tab("/docs/ascii.md", "abc\n"), tab("/docs/zh.md", "中文内容\n")],
      activeTabPath: "/docs/ascii.md",
      currentFile: "/docs/ascii.md",
    });
    render(<GlobalSearchPanel getEditor={() => undefined} onClose={() => {}} />);
    fireEvent.click(screen.getByTitle("正则表达式").querySelector("input")!);
    fireEvent.change(screen.getByPlaceholderText("搜索已打开与最近文件…"), {
      target: { value: "\\d+" },
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });

    expect(screen.getByText("无匹配结果")).toBeTruthy();
    expect(screen.getByText(/部分含非 ASCII 内容的文件未检索/)).toBeTruthy();
    expect(screen.getByText(/已搜索 1 个文件/)).toBeTruthy();
    expect(screen.queryByText("该正则暂不支持本地搜索")).toBeNull();
    expect(screen.queryByText("含非 ASCII 内容的文件未检索")).toBeNull();
  });

  it("aria-modal 落地：背景 inert/aria-hidden、关闭后还原并归还焦点、body 上按 Tab 被拉回", async () => {
    function Harness() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            背景按钮
          </button>
          {open && (
            <GlobalSearchPanel
              getEditor={() => undefined}
              onClose={() => setOpen(false)}
            />
          )}
        </>
      );
    }
    const { container } = render(<Harness />);
    const bg = screen.getByRole("button", { name: "背景按钮" });
    bg.focus();
    fireEvent.click(bg);

    const dialog = screen.getByRole("dialog");
    expect(bg.getAttribute("inert")).toBe("");
    expect(bg.getAttribute("aria-hidden")).toBe("true");

    const late = document.createElement("button");
    late.textContent = "后挂载背景按钮";
    container.appendChild(late);
    await act(async () => {
      await Promise.resolve();
    });
    expect(late.getAttribute("inert")).toBe("");
    expect(late.getAttribute("aria-hidden")).toBe("true");

    // 焦点落到 body 时按 Tab：拉回面板内第一可聚焦控件（搜索框），不会逃到背景
    const input = screen.getByRole("textbox", { name: "搜索关键词" });
    (document.activeElement as HTMLElement).blur();
    expect(document.activeElement).toBe(document.body);
    fireEvent.keyDown(document.body, { key: "Tab" });
    expect(document.activeElement).toBe(input);

    // Shift+Tab 同样从背景拉回面板内最后一项
    (document.activeElement as HTMLElement).blur();
    fireEvent.keyDown(document.body, { key: "Tab", shiftKey: true });
    expect(dialog.contains(document.activeElement)).toBe(true);

    // 后台抢焦点（focusin）会被拉回面板内
    bg.focus();
    expect(dialog.contains(document.activeElement)).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "关闭 (Esc)" }));
    expect(bg.hasAttribute("inert")).toBe(false);
    expect(bg.hasAttribute("aria-hidden")).toBe(false);
    expect(late.hasAttribute("inert")).toBe(false);
    expect(document.activeElement).toBe(bg);
  });

  it("快捷键帮助文案与单文件模式真实能力对齐", () => {
    render(<ShortcutsHelp onClose={() => {}} />);
    const body = document.body.textContent ?? "";
    expect(body).toContain(
      "全局搜索（工作区；未打开文件夹时搜索已打开与最近文件）",
    );
    expect(body).toContain("快速打开文件（当前工作区或已打开与最近文件）");
  });
});
