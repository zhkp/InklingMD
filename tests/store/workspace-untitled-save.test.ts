import { beforeEach, describe, expect, it, vi } from "vitest";
import type { OpenTab } from "../../src/store/workspace";

const { isTauriMock, saveMock, askMock, writeTextFileMock, readTextFileMock, fileMtimeMock, fileStatMock } = vi.hoisted(() => ({
  isTauriMock: vi.fn(() => true),
  saveMock: vi.fn(),
  askMock: vi.fn(),
  writeTextFileMock: vi.fn(),
  readTextFileMock: vi.fn(),
  fileMtimeMock: vi.fn(),
  fileStatMock: vi.fn(),
}));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: isTauriMock }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ save: saveMock, ask: askMock }));
vi.mock("../../src/lib/fs", () => ({
  writeTextFile: writeTextFileMock,
  readTextFile: readTextFileMock,
  fileMtime: fileMtimeMock,
  // #362：写盘成功后用 fileStat 登记成对基线（diskStat + 由它换算的 diskMtime）
  fileStat: fileStatMock,
}));

import { useWorkspace } from "../../src/store/workspace";
import { ask } from "@tauri-apps/plugin-dialog";

const untitledPath = "untitled-testing";
function untitled(content = "draft"): OpenTab {
  return {
    path: untitledPath,
    content,
    dirty: true,
    isUntitled: true,
    lastSavedAt: null,
    cursorPos: null,
    scrollTop: null,
  };
}

function reset(content = "draft") {
  useWorkspace.setState({
    openTabs: [untitled(content)],
    activeTabPath: untitledPath,
    currentFile: untitledPath,
    currentContent: content,
    dirty: true,
    saving: false,
    saveError: null,
    recentFiles: [],
  });
}

describe("saveCurrent untitled first-save migration", () => {
  beforeEach(() => {
    saveMock.mockReset().mockResolvedValue("/docs/saved.md");
    writeTextFileMock.mockReset().mockResolvedValue(undefined);
    fileMtimeMock.mockReset().mockResolvedValue(1_234);
    fileStatMock.mockReset().mockResolvedValue({ mtimeUs: 1_234_000, size: 5 });
    isTauriMock.mockReturnValue(true);
    localStorage.clear();
    reset();
  });

  it("writes the selected path and migrates all active tab mirrors", async () => {
    await useWorkspace.getState().saveCurrent();
    expect(writeTextFileMock).toHaveBeenCalledWith("/docs/saved.md", "draft");
    const state = useWorkspace.getState();
    expect(state.activeTabPath).toBe("/docs/saved.md");
    expect(state.currentFile).toBe("/docs/saved.md");
    expect(state.openTabs[0]).toMatchObject({
      path: "/docs/saved.md", isUntitled: false, dirty: false, diskMtime: 1_234,
    });
    expect(state.recentFiles).toContain("/docs/saved.md");
  });

  it("keeps the untitled tab dirty when the dialog is cancelled", async () => {
    saveMock.mockResolvedValue(null);
    await useWorkspace.getState().saveCurrent();
    expect(writeTextFileMock).not.toHaveBeenCalled();
    expect(useWorkspace.getState().openTabs[0]).toMatchObject({
      path: untitledPath, isUntitled: true, dirty: true,
    });
  });

  it("can retry after a write failure", async () => {
    writeTextFileMock.mockRejectedValueOnce(new Error("permission denied"));
    await useWorkspace.getState().saveCurrent();
    expect(useWorkspace.getState().saveError).toBe("permission denied");
    expect(useWorkspace.getState().openTabs[0].isUntitled).toBe(true);
    await useWorkspace.getState().saveCurrent();
    expect(writeTextFileMock).toHaveBeenCalledTimes(2);
    expect(useWorkspace.getState().activeTabPath).toBe("/docs/saved.md");
  });

  it("keeps later edits dirty while the first write is pending", async () => {
    let release!: () => void;
    writeTextFileMock.mockImplementationOnce(() => new Promise<void>((resolve) => { release = resolve; }));
    const saving = useWorkspace.getState().saveCurrent();
    await vi.waitFor(() => expect(writeTextFileMock).toHaveBeenCalled());
    useWorkspace.getState().setContent("draft plus later edit");
    release();
    await saving;
    expect(useWorkspace.getState().currentContent).toBe("draft plus later edit");
    expect(useWorkspace.getState().dirty).toBe(true);
  });

  it("does not open a dialog during non-interactive auto-save", async () => {
    await useWorkspace.getState().saveCurrent({ interactive: false });
    expect(saveMock).not.toHaveBeenCalled();
    expect(writeTextFileMock).not.toHaveBeenCalled();
    expect(useWorkspace.getState().dirty).toBe(true);
  });
});

describe("#498 空白未命名草稿的交互保存（Codex 评审 P2）", () => {
  function resetBlankDraft() {
    useWorkspace.setState({
      openTabs: [{ ...untitled(""), dirty: false }],
      activeTabPath: untitledPath,
      currentFile: untitledPath,
      currentContent: "",
      dirty: false,
      saving: false,
      saveError: null,
      recentFiles: [],
    });
  }

  beforeEach(() => {
    saveMock.mockReset().mockResolvedValue("/docs/saved.md");
    askMock.mockReset();
    writeTextFileMock.mockReset().mockResolvedValue(undefined);
    fileMtimeMock.mockReset().mockResolvedValue(1_234);
    fileStatMock.mockReset().mockResolvedValue({ mtimeUs: 1_234_000, size: 0 });
    isTauriMock.mockReturnValue(true);
    localStorage.clear();
    resetBlankDraft();
  });

  it("dirty=false 的空白草稿按 Ctrl+S / 点击保存提示：仍弹另存为并落盘 0 字节文件", async () => {
    await useWorkspace.getState().saveCurrent();

    expect(saveMock).toHaveBeenCalledWith({
      defaultPath: "未命名.md",
      filters: [{ name: "Markdown", extensions: ["md", "markdown"] }],
    });
    expect(writeTextFileMock).toHaveBeenCalledWith("/docs/saved.md", "");
    const state = useWorkspace.getState();
    expect(state.activeTabPath).toBe("/docs/saved.md");
    expect(state.currentFile).toBe("/docs/saved.md");
    expect(state.openTabs[0]).toMatchObject({
      path: "/docs/saved.md",
      isUntitled: false,
      dirty: false,
      content: "",
    });
    expect(state.saving).toBe(false);
    expect(state.saveError).toBeNull();
  });

  it("空白草稿取消另存为：保持未命名草稿、saving 复位且不写盘", async () => {
    saveMock.mockResolvedValue(null);

    await useWorkspace.getState().saveCurrent();

    expect(writeTextFileMock).not.toHaveBeenCalled();
    const state = useWorkspace.getState();
    expect(state.openTabs[0]).toMatchObject({
      path: untitledPath,
      isUntitled: true,
      dirty: false,
    });
    expect(state.saving).toBe(false);
    expect(state.currentFile).toBe(untitledPath);
  });

  it("空白草稿的非交互保存仍跳过（不弹另存为、不写盘）", async () => {
    await useWorkspace.getState().saveCurrent({ interactive: false });

    expect(saveMock).not.toHaveBeenCalled();
    expect(writeTextFileMock).not.toHaveBeenCalled();
    expect(useWorkspace.getState().openTabs[0]).toMatchObject({
      path: untitledPath,
      isUntitled: true,
    });
  });

  it("普通干净文件（非草稿）的交互保存仍被 clean-tab 守卫拦截（不放宽范围）", async () => {
    useWorkspace.setState({
      openTabs: [
        {
          path: "/docs/clean.md",
          content: "# 已保存",
          dirty: false,
          isUntitled: false,
          lastSavedAt: Date.now(),
          cursorPos: null,
          scrollTop: null,
        },
      ],
      activeTabPath: "/docs/clean.md",
      currentFile: "/docs/clean.md",
      currentContent: "# 已保存",
      dirty: false,
      saving: false,
      saveError: null,
    });

    await useWorkspace.getState().saveCurrent();

    expect(saveMock).not.toHaveBeenCalled();
    expect(writeTextFileMock).not.toHaveBeenCalled();
  });
});

describe("saveCurrent 另存为到已打开路径的合并 (#150)", () => {
  function existingTab(dirty: boolean): OpenTab {
    return {
      path: "/docs/saved.md",
      content: "# 已打开文件的旧内容",
      dirty,
      isUntitled: false,
      lastSavedAt: dirty ? null : Date.now(),
      diskContent: "# 已打开文件的旧内容",
      // 与 beforeEach 的 fileMtime 基线一致：命中 mtime 快速路径，
      // 常规合并用例不触发外部修改冲突确认
      diskMtime: 1_234,
      cursorPos: null,
      scrollTop: null,
    };
  }

  function resetWithExisting(dirty: boolean) {
    useWorkspace.setState({
      openTabs: [existingTab(dirty), untitled("draft")],
      activeTabPath: untitledPath,
      currentFile: untitledPath,
      currentContent: "draft",
      dirty: true,
      saving: false,
      saveError: null,
      recentFiles: [],
    });
  }

  beforeEach(() => {
    saveMock.mockReset().mockResolvedValue("/docs/saved.md");
    askMock.mockReset();
    writeTextFileMock.mockReset().mockResolvedValue(undefined);
    fileMtimeMock.mockReset().mockResolvedValue(1_234);
    isTauriMock.mockReturnValue(true);
    localStorage.clear();
  });

  it("目标路径已在干净 tab 打开：合并为一个 tab，草稿关闭，不产生重复", async () => {
    resetWithExisting(false);
    await useWorkspace.getState().saveCurrent();

    expect(writeTextFileMock).toHaveBeenCalledWith("/docs/saved.md", "draft");
    const state = useWorkspace.getState();
    const samePathTabs = state.openTabs.filter((t) => t.path === "/docs/saved.md");
    expect(samePathTabs).toHaveLength(1); // 关键：不再出现两个同 path tab
    expect(state.openTabs.some((t) => t.path === untitledPath)).toBe(false); // 草稿已关闭
    expect(state.activeTabPath).toBe("/docs/saved.md");
    expect(samePathTabs[0]).toMatchObject({
      content: "draft",
      dirty: false,
      diskContent: "draft",
      diskMtime: 1_234,
    });
    expect(state.recentFiles).toContain("/docs/saved.md");
  });

  it("目标 tab 有未保存内容：先弹确认，拒绝则双方原样保留", async () => {
    vi.mocked(ask).mockResolvedValueOnce(false);
    resetWithExisting(true);
    await useWorkspace.getState().saveCurrent();

    expect(ask).toHaveBeenCalledWith(
      expect.stringContaining("saved.md"),
      expect.objectContaining({ kind: "warning" }),
    );
    expect(writeTextFileMock).not.toHaveBeenCalled();
    const state = useWorkspace.getState();
    expect(state.openTabs).toHaveLength(2); // 两个 tab 都保留
    expect(state.openTabs.find((t) => t.path === untitledPath)).toMatchObject({
      isUntitled: true,
      dirty: true,
      saving: false,
    });
    expect(state.openTabs.find((t) => t.path === "/docs/saved.md")).toMatchObject({
      content: "# 已打开文件的旧内容",
      dirty: true,
    });
    expect(state.activeTabPath).toBe(untitledPath); // 焦点回到草稿
  });

  it("目标 tab 有未保存内容：确认后覆盖合并", async () => {
    vi.mocked(ask).mockResolvedValueOnce(true);
    resetWithExisting(true);
    await useWorkspace.getState().saveCurrent();

    expect(writeTextFileMock).toHaveBeenCalledWith("/docs/saved.md", "draft");
    const state = useWorkspace.getState();
    expect(state.openTabs.filter((t) => t.path === "/docs/saved.md")).toHaveLength(1);
    expect(state.openTabs.some((t) => t.path === untitledPath)).toBe(false);
    expect(state.activeTabPath).toBe("/docs/saved.md");
    expect(state.openTabs[0]).toMatchObject({ content: "draft", dirty: false });
  });

  it("写盘窗口期用户切走：不抢占激活态、内容镜像不被踩（issue #148 模式）", async () => {
    const tabC: OpenTab = {
      path: "/docs/c.md",
      content: "# C 的内容",
      dirty: false,
      isUntitled: false,
      lastSavedAt: Date.now(),
      diskContent: "# C 的内容",
      diskMtime: 1_234,
      cursorPos: null,
      scrollTop: null,
    };
    useWorkspace.setState({
      openTabs: [existingTab(false), tabC, untitled("draft")],
      activeTabPath: untitledPath,
      currentFile: untitledPath,
      currentContent: "draft",
      dirty: true,
      saving: false,
      saveError: null,
      recentFiles: [],
    });
    let release!: () => void;
    writeTextFileMock.mockImplementationOnce(
      () => new Promise<void>((resolve) => { release = resolve; }),
    );

    const saving = useWorkspace.getState().saveCurrent();
    await vi.waitFor(() => expect(writeTextFileMock).toHaveBeenCalled());
    // 写盘窗口期用户切到 tab C（对话框期间 webview 仍可交互）
    useWorkspace.getState().switchTab("/docs/c.md");
    release();
    await saving;

    const state = useWorkspace.getState();
    // 用户选择被保留：不拽回合并 tab，顶层镜像来自实际活跃的 C
    expect(state.activeTabPath).toBe("/docs/c.md");
    expect(state.currentFile).toBe("/docs/c.md");
    expect(state.currentContent).toBe("# C 的内容");
    // 合并本身完成：目标已更新、草稿已关闭
    expect(state.openTabs.find((t) => t.path === "/docs/saved.md")).toMatchObject({
      content: "draft",
      dirty: false,
    });
    expect(state.openTabs.some((t) => t.path === untitledPath)).toBe(false);
  });

  it("外部修改过目标文件：合并前弹冲突确认，拒绝则不写盘、双方保留", async () => {
    fileMtimeMock.mockResolvedValue(9_999); // 与目标基线 1_234 不一致 → 走全文比对
    readTextFileMock.mockResolvedValue("# 外部程序修改后的内容");
    vi.mocked(ask).mockResolvedValueOnce(false);
    resetWithExisting(false);

    await useWorkspace.getState().saveCurrent();

    expect(ask).toHaveBeenCalledWith(
      expect.stringContaining("外部程序修改"),
      expect.objectContaining({ kind: "warning" }),
    );
    expect(writeTextFileMock).not.toHaveBeenCalled();
    const state = useWorkspace.getState();
    expect(state.openTabs).toHaveLength(2); // 草稿与目标都保留
    expect(state.activeTabPath).toBe(untitledPath);
    expect(state.openTabs.find((t) => t.path === untitledPath)).toMatchObject({ dirty: true });
  });

  it("外部修改过目标文件：确认覆盖后正常合并", async () => {
    fileMtimeMock.mockResolvedValue(9_999);
    readTextFileMock.mockResolvedValue("# 外部程序修改后的内容");
    vi.mocked(ask).mockResolvedValueOnce(true);
    resetWithExisting(false);

    await useWorkspace.getState().saveCurrent();

    expect(writeTextFileMock).toHaveBeenCalledWith("/docs/saved.md", "draft");
    const state = useWorkspace.getState();
    expect(state.openTabs.filter((t) => t.path === "/docs/saved.md")).toHaveLength(1);
    expect(state.openTabs.some((t) => t.path === untitledPath)).toBe(false);
    expect(state.activeTabPath).toBe("/docs/saved.md");
  });

  it("目标 tab 在写盘窗口期被关闭：草稿改名承接路径，激活态不损坏", async () => {
    resetWithExisting(false);
    let release!: () => void;
    writeTextFileMock.mockImplementationOnce(
      () => new Promise<void>((resolve) => { release = resolve; }),
    );

    const saving = useWorkspace.getState().saveCurrent();
    await vi.waitFor(() => expect(writeTextFileMock).toHaveBeenCalled());
    // 窗口期用户关闭了目标 tab（干净，无确认）
    useWorkspace.getState().closeTab("/docs/saved.md");
    release();
    await saving;

    const state = useWorkspace.getState();
    // 草稿承接已保存的路径（回退改名语义），激活态不指向不存在的 tab
    expect(state.openTabs).toHaveLength(1);
    expect(state.activeTabPath).toBe("/docs/saved.md");
    expect(state.openTabs[0]).toMatchObject({
      path: "/docs/saved.md",
      isUntitled: false,
      content: "draft",
      dirty: false,
    });
  });

  it("写盘窗口期目标 tab 有新编辑：保留编辑并保持 dirty，只更新磁盘基线", async () => {
    resetWithExisting(false);
    let release!: () => void;
    writeTextFileMock.mockImplementationOnce(
      () => new Promise<void>((resolve) => { release = resolve; }),
    );

    const saving = useWorkspace.getState().saveCurrent();
    await vi.waitFor(() => expect(writeTextFileMock).toHaveBeenCalled());
    // 窗口期用户切到目标 tab 输入了新内容（setContentFor 会标记 dirty）
    useWorkspace.getState().setContentFor("/docs/saved.md", "# 窗口期新编辑");
    release();
    await saving;

    const state = useWorkspace.getState();
    const target = state.openTabs.find((t) => t.path === "/docs/saved.md")!;
    // 关键断言：用户在编辑器里的新内容没有被草稿内容覆盖
    expect(target.content).toBe("# 窗口期新编辑");
    // 保持 dirty：后续自动保存会把这份编辑落盘，不静默丢失
    expect(target.dirty).toBe(true);
    // 磁盘基线如实更新为已写入的草稿内容
    expect(target.diskContent).toBe("draft");
    expect(target.diskMtime).toBe(1_234);
    expect(target.conflictPending).toBe(false);
    // 合并本身完成：草稿已关闭
    expect(state.openTabs.some((t) => t.path === untitledPath)).toBe(false);
    expect(state.openTabs).toHaveLength(1);
  });

  it("分屏正展示合并目标：合并后关闭分屏（对照已无意义，避免主/分屏同文件）", async () => {
    resetWithExisting(false);
    useWorkspace.setState({
      splitFile: "/docs/saved.md",
      splitContent: "# 已打开文件的旧内容",
    });

    await useWorkspace.getState().saveCurrent();

    const state = useWorkspace.getState();
    expect(state.splitFile).toBeNull();
    expect(state.splitContent).toBe("");
    expect(state.openTabs.filter((t) => t.path === "/docs/saved.md")).toHaveLength(1);
    expect(state.activeTabPath).toBe("/docs/saved.md");
  });

  it("草稿转正后刷新所在目录：文件树与 Quick Open 索引一起更新（#228 评审 P3-4）", async () => {
    reset();
    // 只有工作区模式才会真的刷新（单文件模式 refreshTree 自身会跳过）
    const refreshSpy = vi.fn().mockResolvedValue(undefined);
    useWorkspace.setState({
      workspaceMode: "folder",
      rootPath: "/docs",
      refreshTree: refreshSpy,
    });

    await useWorkspace.getState().saveCurrent();

    // 只失效索引会形成「Quick Open 搜得到、文件树看不到」的新不一致，
    // 所以必须走 refreshTree —— 它同时是索引的失效点
    expect(refreshSpy).toHaveBeenCalledTimes(1);
    expect(refreshSpy).toHaveBeenCalledWith("/docs");

    // 普通（非草稿）保存不涉及新文件，不应触发刷新
    refreshSpy.mockClear();
    useWorkspace.setState({
      openTabs: [
        {
          path: "/docs/saved.md",
          content: "x",
          dirty: true,
          lastSavedAt: null,
          cursorPos: null,
          scrollTop: null,
        },
      ],
      activeTabPath: "/docs/saved.md",
      currentFile: "/docs/saved.md",
      currentContent: "x",
    });
    await useWorkspace.getState().saveCurrent();
    expect(refreshSpy).not.toHaveBeenCalled();
  });
});
