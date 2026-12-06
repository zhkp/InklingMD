// closeTab / 批量关闭的 keepDraft 分支（#409 §7.2 close-keep-draft）
//
// store 层的语义：`keepDraft: true`（单关）与 `keepDraftPaths`（批量）**只保护实际
// 写成功副本的 path**——其余关闭的 tab 仍按「丢弃」清草稿与 cursor。

import { beforeEach, describe, expect, it, vi } from "vitest";

const { clearDraftMock, clearCursorMock } = vi.hoisted(() => ({
  clearDraftMock: vi.fn(async () => {}),
  clearCursorMock: vi.fn(async () => true),
}));

vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => true,
  convertFileSrc: (path: string) => path,
}));
vi.mock("../../src/lib/fs", () => ({
  readDocument: vi.fn(),
  fileStat: vi.fn(),
  fileMtime: vi.fn(),
  readTextFile: vi.fn(),
  writeTextFile: vi.fn(),
}));
vi.mock("../../src/lib/draft-journal", () => ({
  clearDraft: clearDraftMock,
  scheduleDraft: vi.fn(),
}));
vi.mock("../../src/lib/cursor-checkpoint", () => ({
  clearCursorCheckpoints: clearCursorMock,
  scheduleCursorCheckpoint: vi.fn(),
}));
vi.mock("../../src/components/Editor/markdown-publisher", () => ({
  flushAllMarkdownPublishers: vi.fn(),
  flushMarkdownPublishersForPath: vi.fn(),
}));

import { useWorkspace, type OpenTab } from "../../src/store/workspace";

function tab(path: string, overrides: Partial<OpenTab> = {}): OpenTab {
  return {
    path,
    content: "未保存内容",
    dirty: true,
    isUntitled: false,
    lastSavedAt: null,
    diskContent: "",
    diskStat: { mtimeUs: 1, size: 0 },
    cursorPos: null,
    scrollTop: null,
    ...overrides,
  } as OpenTab;
}

beforeEach(() => {
  clearDraftMock.mockClear();
  clearCursorMock.mockClear();
  useWorkspace.setState({ openTabs: [], activeTabPath: null } as never);
});

describe("#409 关闭标签页：keepDraft", () => {
  it("普通关闭仍然清掉草稿，并释放该 path 的内存登记", () => {
    useWorkspace.setState({ openTabs: [tab("/w/a.md")], activeTabPath: "/w/a.md" } as never);

    useWorkspace.getState().closeTab("/w/a.md");

    // releaseOnKeep：副本被 pinned 保护留下时必须释放登记，否则 `untitled-N` 被复用时
    // 新文档会拿着旧键覆写用户保留的副本
    expect(clearDraftMock).toHaveBeenCalledWith("/w/a.md", { releaseOnKeep: true });
    // #409 项 6：关闭即撤掉该 path 的 cursor checkpoint（否则反复开关文档留下死条目）
    expect(clearCursorMock).toHaveBeenCalledWith(["/w/a.md"]);
    expect(useWorkspace.getState().openTabs).toHaveLength(0);
  });

  it("keepDraft 关闭不清副本，tab 照常移出", () => {
    useWorkspace.setState({ openTabs: [tab("/w/a.md")], activeTabPath: "/w/a.md" } as never);

    useWorkspace.getState().closeTab("/w/a.md", { keepDraft: true });

    expect(clearDraftMock).not.toHaveBeenCalled();
    // 保留副本的 path 不撤 cursor：用户可能靠副本找回位置
    expect(clearCursorMock).not.toHaveBeenCalled();
    expect(useWorkspace.getState().openTabs).toHaveLength(0);
    expect(useWorkspace.getState().activeTabPath).toBeNull();
  });

  it("批量关闭按「丢弃」清草稿与 cursor：不留会被孤儿规则回收的副本", () => {
    useWorkspace.setState({
      openTabs: [tab("/w/a.md"), tab("/w/b.md"), tab("/w/keep.md")],
      activeTabPath: "/w/a.md",
    } as never);

    useWorkspace.getState().closeOthers("/w/keep.md");

    expect(clearDraftMock).toHaveBeenCalledWith("/w/a.md", { releaseOnKeep: true });
    expect(clearDraftMock).toHaveBeenCalledWith("/w/b.md", { releaseOnKeep: true });
    // 保留的那个 tab 不能动
    expect(clearDraftMock).not.toHaveBeenCalledWith("/w/keep.md", expect.anything());
    expect(clearCursorMock).toHaveBeenCalledWith(["/w/a.md"]);
    expect(clearCursorMock).toHaveBeenCalledWith(["/w/b.md"]);
    expect(useWorkspace.getState().openTabs.map((t) => t.path)).toEqual(["/w/keep.md"]);
  });

  it("closeAll 同样逐个清草稿与 cursor", () => {
    useWorkspace.setState({
      openTabs: [tab("/w/a.md"), tab("/w/b.md")],
      activeTabPath: "/w/a.md",
    } as never);

    useWorkspace.getState().closeAll();

    expect(clearDraftMock).toHaveBeenCalledTimes(2);
    expect(clearCursorMock).toHaveBeenCalledTimes(2);
    expect(useWorkspace.getState().openTabs).toHaveLength(0);
  });

  it("closeOthers 混合批次：只跳过写成功副本的 dirty path，干净 tab 仍清草稿与 cursor", () => {
    useWorkspace.setState({
      openTabs: [
        tab("/w/a.md", { dirty: true }),
        // 干净 tab 也可能带着 `pinned:false` 草稿（same-as-write 对齐后 dirty 归 false）：
        // 它没写副本，必须按「关闭即清理」处理，否则会留下孤儿草稿与 cursor 死条目
        tab("/w/b.md", { dirty: false }),
        tab("/w/keep.md", { dirty: false }),
      ],
      activeTabPath: "/w/a.md",
    } as never);

    useWorkspace.getState().closeOthers("/w/keep.md", {
      keepDraftPaths: new Set(["/w/a.md"]),
    });

    // a 的 pinned 副本由调用方刚写好：不能清
    expect(clearDraftMock).not.toHaveBeenCalledWith("/w/a.md", expect.anything());
    expect(clearCursorMock).not.toHaveBeenCalledWith(["/w/a.md"]);
    // b 不在保留集合里：草稿与 cursor 都必须清
    expect(clearDraftMock).toHaveBeenCalledWith("/w/b.md", { releaseOnKeep: true });
    expect(clearCursorMock).toHaveBeenCalledWith(["/w/b.md"]);
    expect(useWorkspace.getState().openTabs.map((t) => t.path)).toEqual(["/w/keep.md"]);
  });

  it("closeToRight 混合批次：写成功副本的 path 跳过，干净 tab 仍清理", () => {
    useWorkspace.setState({
      openTabs: [
        tab("/w/a.md", { dirty: false }),
        tab("/w/b.md", { dirty: true }),
        tab("/w/c.md", { dirty: false }),
      ],
      activeTabPath: "/w/a.md",
    } as never);

    useWorkspace.getState().closeToRight("/w/a.md", {
      keepDraftPaths: new Set(["/w/b.md"]),
    });

    expect(clearDraftMock).not.toHaveBeenCalledWith("/w/b.md", expect.anything());
    expect(clearCursorMock).not.toHaveBeenCalledWith(["/w/b.md"]);
    expect(clearDraftMock).toHaveBeenCalledWith("/w/c.md", { releaseOnKeep: true });
    expect(clearCursorMock).toHaveBeenCalledWith(["/w/c.md"]);
    expect(useWorkspace.getState().openTabs.map((t) => t.path)).toEqual(["/w/a.md"]);
  });

  it("closeAll 混合批次：写成功副本的 path 跳过，干净 tab 仍清理", () => {
    useWorkspace.setState({
      openTabs: [tab("/w/a.md", { dirty: true }), tab("/w/b.md", { dirty: false })],
      activeTabPath: "/w/a.md",
    } as never);

    useWorkspace.getState().closeAll({ keepDraftPaths: new Set(["/w/a.md"]) });

    expect(clearDraftMock).not.toHaveBeenCalledWith("/w/a.md", expect.anything());
    expect(clearCursorMock).not.toHaveBeenCalledWith(["/w/a.md"]);
    expect(clearDraftMock).toHaveBeenCalledWith("/w/b.md", { releaseOnKeep: true });
    expect(clearCursorMock).toHaveBeenCalledWith(["/w/b.md"]);
    expect(useWorkspace.getState().openTabs).toHaveLength(0);
  });

  it("closeTabs 只关闭确认时冻结的 path：之后新开的 tab 不被静默关闭", () => {
    useWorkspace.setState({
      // a / b 是确认时冻结的集合；c 是异步写副本期间新开的（未确认、也未写副本）
      openTabs: [tab("/w/a.md"), tab("/w/b.md"), tab("/w/c.md")],
      activeTabPath: "/w/a.md",
    } as never);

    const closed = useWorkspace.getState().closeTabs(["/w/a.md", "/w/b.md"], {
      keepDraftPaths: new Set(["/w/b.md"]),
    });

    expect(closed).toEqual(["/w/a.md", "/w/b.md"]);
    expect(useWorkspace.getState().openTabs.map((t) => t.path)).toEqual(["/w/c.md"]);
    // a 不保留：清草稿与 cursor；b 有刚写好的副本：跳过
    expect(clearDraftMock).toHaveBeenCalledWith("/w/a.md", { releaseOnKeep: true });
    expect(clearCursorMock).toHaveBeenCalledWith(["/w/a.md"]);
    expect(clearDraftMock).not.toHaveBeenCalledWith("/w/b.md", expect.anything());
    expect(clearCursorMock).not.toHaveBeenCalledWith(["/w/b.md"]);
    expect(clearDraftMock).not.toHaveBeenCalledWith("/w/c.md", expect.anything());
  });

  it("closeTabs 跳过已不存在的 path，返回实际关闭集合", () => {
    useWorkspace.setState({
      openTabs: [tab("/w/a.md")],
      activeTabPath: "/w/a.md",
    } as never);

    const closed = useWorkspace.getState().closeTabs(["/w/gone.md", "/w/a.md"]);

    expect(closed).toEqual(["/w/a.md"]);
    expect(useWorkspace.getState().openTabs).toHaveLength(0);
  });

  it("closeToRight 只清关点右侧：左侧与关点不动，右侧逐个清草稿与 cursor", () => {
    useWorkspace.setState({
      openTabs: [tab("/w/a.md"), tab("/w/b.md"), tab("/w/c.md")],
      activeTabPath: "/w/c.md",
    } as never);

    useWorkspace.getState().closeToRight("/w/a.md");

    // 右侧两份必须精确清到（写错关点边界会删掉不该删的副本）
    expect(clearDraftMock).toHaveBeenCalledWith("/w/b.md", { releaseOnKeep: true });
    expect(clearDraftMock).toHaveBeenCalledWith("/w/c.md", { releaseOnKeep: true });
    expect(clearCursorMock).toHaveBeenCalledWith(["/w/b.md"]);
    expect(clearCursorMock).toHaveBeenCalledWith(["/w/c.md"]);
    // 关点本身及其左侧一律不动
    expect(clearDraftMock).not.toHaveBeenCalledWith("/w/a.md", expect.anything());
    expect(clearCursorMock).not.toHaveBeenCalledWith(["/w/a.md"]);
    expect(useWorkspace.getState().openTabs.map((t) => t.path)).toEqual(["/w/a.md"]);
  });

  it("closeToRight 关点在最右：没有任何要关闭的 tab，零清理调用", () => {
    useWorkspace.setState({
      openTabs: [tab("/w/a.md"), tab("/w/b.md"), tab("/w/c.md")],
      activeTabPath: "/w/c.md",
    } as never);

    useWorkspace.getState().closeToRight("/w/c.md");

    expect(clearDraftMock).not.toHaveBeenCalled();
    expect(clearCursorMock).not.toHaveBeenCalled();
    expect(useWorkspace.getState().openTabs).toHaveLength(3);
  });
});
