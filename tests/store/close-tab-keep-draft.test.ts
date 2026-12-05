// closeTab 的 keepDraft 分支（#409 §7.2 close-keep-draft）
//
// store 层的语义只有一条：`keepDraft: true` 时**不能**再清副本——
// 那份 pinned 副本正是用户刚要求保留的内容。

import { beforeEach, describe, expect, it, vi } from "vitest";

const { clearDraftMock } = vi.hoisted(() => ({ clearDraftMock: vi.fn(async () => {}) }));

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
  useWorkspace.setState({ openTabs: [], activeTabPath: null } as never);
});

describe("#409 关闭标签页：keepDraft", () => {
  it("普通关闭仍然清掉草稿，并释放该 path 的内存登记", () => {
    useWorkspace.setState({ openTabs: [tab("/w/a.md")], activeTabPath: "/w/a.md" } as never);

    useWorkspace.getState().closeTab("/w/a.md");

    // releaseOnKeep：副本被 pinned 保护留下时必须释放登记，否则 `untitled-N` 被复用时
    // 新文档会拿着旧键覆写用户保留的副本
    expect(clearDraftMock).toHaveBeenCalledWith("/w/a.md", { releaseOnKeep: true });
    expect(useWorkspace.getState().openTabs).toHaveLength(0);
  });

  it("keepDraft 关闭不清副本，tab 照常移出", () => {
    useWorkspace.setState({ openTabs: [tab("/w/a.md")], activeTabPath: "/w/a.md" } as never);

    useWorkspace.getState().closeTab("/w/a.md", { keepDraft: true });

    expect(clearDraftMock).not.toHaveBeenCalled();
    expect(useWorkspace.getState().openTabs).toHaveLength(0);
    expect(useWorkspace.getState().activeTabPath).toBeNull();
  });
});
