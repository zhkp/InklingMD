// closeTab 的 keepDraft 分支（#409 §7.2 close-keep-draft）
//
// store 层的语义只有一条：`keepDraft: true` 时**不能**再清副本——
// 那份 pinned 副本正是用户刚要求保留的内容。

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

function tab(path: string): OpenTab {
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

  it("批量关闭传 keepDraft：保留刚写好的副本，不清草稿与 cursor", () => {
    useWorkspace.setState({
      openTabs: [tab("/w/a.md"), tab("/w/b.md"), tab("/w/keep.md")],
      activeTabPath: "/w/a.md",
    } as never);

    useWorkspace.getState().closeOthers("/w/keep.md", { keepDraft: true });

    // 调用方（TabContextMenu）刚为 a/b 写过 pinned 副本：这里清掉就等于删副本
    expect(clearDraftMock).not.toHaveBeenCalled();
    expect(clearCursorMock).not.toHaveBeenCalled();
    expect(useWorkspace.getState().openTabs.map((t) => t.path)).toEqual(["/w/keep.md"]);
  });

  it("closeToRight / closeAll 的 keepDraft 同样保留副本", () => {
    useWorkspace.setState({
      openTabs: [tab("/w/a.md"), tab("/w/b.md")],
      activeTabPath: "/w/a.md",
    } as never);
    useWorkspace.getState().closeToRight("/w/a.md", { keepDraft: true });
    expect(clearDraftMock).not.toHaveBeenCalled();
    expect(clearCursorMock).not.toHaveBeenCalled();

    useWorkspace.setState({
      openTabs: [tab("/w/a.md"), tab("/w/b.md")],
      activeTabPath: "/w/a.md",
    } as never);
    useWorkspace.getState().closeAll({ keepDraft: true });
    expect(clearDraftMock).not.toHaveBeenCalled();
    expect(clearCursorMock).not.toHaveBeenCalled();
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
