// 批量「保留副本」的登记生命周期（#409 §7.2 / PR #452 评审阻塞项 2）
//
// 用真实 draft-journal + 注入 IO 验证：中途失败时已写出的 pinned 副本必须仍被存活
// tab 管理（保存能清掉、继续编辑写回同一文件）；整批成功关闭后才释放登记。

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { OpenTab } from "../../src/store/workspace";

const files = new Map<string, string>();
/** 第 N 次正文写失败（null = 全部成功）：用来构造「前一份成功、后一份失败」 */
let failWriteAt: number | null = null;
let writeCount = 0;

vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => true,
  invoke: async (cmd: string) => (cmd === "app_data_root" ? "/appdata" : null),
}));
vi.mock("../../src/lib/fs", () => ({
  readDocument: vi.fn(),
  fileStat: vi.fn(),
  fileMtime: vi.fn(),
  readTextFile: vi.fn(),
  writeTextFile: vi.fn(),
}));
vi.mock("../../src/lib/dialogs", () => ({
  askCloseUnsaved: vi.fn(),
  askConfirmation: vi.fn(),
  showMessage: vi.fn(),
}));
vi.mock("../../src/components/Editor/markdown-publisher", () => ({
  flushMarkdownPublishersForPath: vi.fn(),
  flushAllMarkdownPublishers: vi.fn(),
}));

import { keepCopiesForClose } from "../../src/lib/close-tab";
import {
  __resetSession,
  __setJournalIo,
  clearDraft,
  releaseKeptDraftRegistrations,
  writeDraftNow,
} from "../../src/lib/draft-journal";
import { useWorkspace } from "../../src/store/workspace";

const DRAFT_DIR = "/appdata/recovery/main/drafts";

function tab(path: string, extra: Partial<OpenTab> = {}): OpenTab {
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
    ...extra,
  } as OpenTab;
}

function draftFiles(): string[] {
  return [...files.keys()].filter((path) => path.startsWith(`${DRAFT_DIR}/`));
}

beforeEach(() => {
  files.clear();
  failWriteAt = null;
  writeCount = 0;
  __resetSession("main");
  __setJournalIo({
    appDataDir: async () => "/appdata",
    writeTextFile: async (path, content) => {
      writeCount += 1;
      if (failWriteAt !== null && writeCount === failWriteAt) throw new Error("disk full");
      files.set(path, content);
    },
    removeFile: async (path) => {
      files.delete(path);
    },
    readFile: async (path) => {
      const value = files.get(path);
      if (value === undefined) throw new Error("not found");
      return value;
    },
  });
  useWorkspace.setState({ openTabs: [], activeTabPath: null } as never);
});

describe("#409 批量保留副本：失败不释放登记", () => {
  it("untitled 先写成功、后续写失败：返回失败；随后保存（clearDraft force）仍能清掉那份 pinned 副本", async () => {
    useWorkspace.setState({
      openTabs: [tab("untitled-1", { isUntitled: true, content: "A" }), tab("/w/b.md", { content: "B" })],
      activeTabPath: "untitled-1",
    } as never);
    failWriteAt = 2;

    await expect(keepCopiesForClose(["untitled-1", "/w/b.md"])).resolves.toEqual({ ok: false });

    // 调用方不会关闭任何 tab（副本没全部落盘）；untitled tab 仍在
    expect(useWorkspace.getState().openTabs.map((t) => t.path)).toEqual(["untitled-1", "/w/b.md"]);
    const kept = draftFiles();
    expect(kept).toHaveLength(1);
    expect(JSON.parse(files.get(kept[0])!)).toMatchObject({ pinned: true, content: "A" });

    // 保存成功后的清理必须删得掉：登记若被提前释放，键会退回 base（无随机后缀），
    // 这份副本就永远留在「保留的副本」里
    await clearDraft("untitled-1", { force: true });
    expect(files.has(kept[0])).toBe(false);
  });
});

describe("#409 批量保留副本：整批成功后才释放登记", () => {
  it("释放后复用 untitled-1 的新文档写新键，不覆盖保留副本", async () => {
    useWorkspace.setState({
      openTabs: [tab("untitled-1", { isUntitled: true, content: "旧内容" })],
      activeTabPath: "untitled-1",
    } as never);

    const result = await keepCopiesForClose(["untitled-1"]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const kept = draftFiles();
    expect(kept).toHaveLength(1);

    // 整批关闭成功后调用方收尾：释放 path→草稿键 / pinned 登记
    releaseKeptDraftRegistrations(result.keptPaths);

    expect(await writeDraftNow({ path: "untitled-1", isUntitled: true, content: "新内容" })).toBe(true);
    expect(JSON.parse(files.get(kept[0])!)).toMatchObject({
      pinned: true,
      content: "旧内容",
    });
    // 新文档必须写新文件，不能覆写用户保留的那份副本
    expect(draftFiles()).toHaveLength(2);
  });
});
