// 批量「保留副本」的登记生命周期（#409 §7.2 / PR #452 评审阻塞项 2）
//
// 用真实 draft-journal + 注入 IO 验证：中途失败时已写出的 pinned 副本必须仍被存活
// tab 管理（保存能清掉、继续编辑写回同一文件）；关闭后只对已不在 openTabs 的 path
// 释放登记，仍打开的 tab 保留 path→草稿键。

import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import type { OpenTab } from "../../src/store/workspace";

const files = new Map<string, string>();
/** 第 N 次正文写失败（null = 全部成功）：用来构造「前一份成功、后一份失败」 */
let failWriteAt: number | null = null;
let writeCount = 0;
let failRemove = false;
/** 非 null 时下一次写卡在这里：模拟「已经进入 IO 的在途写」 */
let writeGate: Promise<void> | null = null;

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
  __setDraftMaxBytes,
  __setJournalIo,
  __setNoticeSink,
  clearDraft,
  DRAFT_DEBOUNCE_MS,
  drainDraftWrites,
  lastDraftWriteOk,
  lastDraftWriteOutcome,
  releaseKeptDraftRegistrations,
  scheduleDraft,
  syncDraftQuotaState,
  writeDraftNow,
} from "../../src/lib/draft-journal";
import { __resetJournalHealth, countDraftlessTabs } from "../../src/lib/exit-session";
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

function makeIo() {
  return {
    appDataDir: async () => "/appdata",
    writeTextFile: async (path: string, content: string) => {
      writeCount += 1;
      if (failWriteAt !== null && writeCount === failWriteAt) throw new Error("disk full");
      if (writeGate) await writeGate;
      files.set(path, content);
    },
    // 与真实 `delete_path` 一致：路径不存在时抛错（force 清理的容错分支靠这个语义）
    removeFile: async (path: string) => {
      if (failRemove) throw new Error("EBUSY: 删除失败");
      if (!files.has(path)) throw new Error("路径不存在");
      files.delete(path);
    },
    readFile: async (path: string) => {
      const value = files.get(path);
      if (value === undefined) throw new Error("not found");
      return value;
    },
  };
}

beforeEach(() => {
  files.clear();
  failWriteAt = null;
  writeCount = 0;
  failRemove = false;
  writeGate = null;
  // 单条上限是模块级状态：用例中段改小后若断言失败，不能让它污染后续用例
  __setDraftMaxBytes(null);
  __resetSession("main");
  __setJournalIo(makeIo());
  __setNoticeSink(null);
  useWorkspace.setState({ openTabs: [], activeTabPath: null } as never);
  __resetJournalHealth();
});

afterEach(() => {
  __setNoticeSink(null);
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

    // 模拟 tab 已关闭：调用方只对已不在 openTabs 的 path 释放登记
    useWorkspace.setState({ openTabs: [], activeTabPath: null } as never);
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

describe("#452 复审阻塞项 1：释放登记必须完整", () => {
  it("释放后复用同一 untitled-1：lastDraftWriteOk / journaled 不残留，超限文档退出确认不被跳过", async () => {
    useWorkspace.setState({
      openTabs: [tab("untitled-1", { isUntitled: true, content: "旧内容" })],
      activeTabPath: "untitled-1",
    } as never);
    const result = await keepCopiesForClose(["untitled-1"]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    releaseKeptDraftRegistrations(result.keptPaths);

    // 退出确认依据的写盘结果表不能再命中复用路径
    expect(lastDraftWriteOk.has("untitled-1")).toBe(false);

    // 复用路径的新文档超限：没有可信副本，退出确认必须计入「无副本」
    __setDraftMaxBytes(64);
    expect(
      await writeDraftNow({ path: "untitled-1", isUntitled: true, content: "x".repeat(200) }),
    ).toBe(false);
    expect(lastDraftWriteOutcome.get("untitled-1")).toBe("oversize");
    expect(countDraftlessTabs(["untitled-1"])).toBe(1);

    // journaled 也必须清掉：饱和门禁不能把复用路径当成「盘上已有副本」放行
    __setDraftMaxBytes(null);
    syncDraftQuotaState({ saturated: true, draftFiles: null });
    expect(await writeDraftNow({ path: "untitled-1", isUntitled: true, content: "y" })).toBe(false);
    expect(lastDraftWriteOutcome.get("untitled-1")).toBe("quota");
  });

  it("force 清理在没有 journaled 登记（文件已不存在）时仍清掉超限提示历史", async () => {
    const notices: string[] = [];
    __setNoticeSink((text) => notices.push(text));
    __setDraftMaxBytes(32);

    // 第一次超限：提示一次（此时该 path 从未写盘，journaled 未命中）
    expect(
      await writeDraftNow({ path: "/w/big.md", isUntitled: false, content: "x".repeat(100) }),
    ).toBe(false);
    expect(notices).toHaveLength(1);

    // 内容已落盘后的 force 清理：盘上没有副本可删（removeFile 抛「路径不存在」），
    // 但提示历史必须清掉，否则同一文件再次超限用户收不到提示
    await clearDraft("/w/big.md", { force: true });
    expect(
      await writeDraftNow({ path: "/w/big.md", isUntitled: false, content: "x".repeat(100) }),
    ).toBe(false);
    expect(notices).toHaveLength(2);
  });

  it("force 清理在写盘删除失败（journaled 已登记）时也重置超限提示历史", async () => {
    const notices: string[] = [];
    __setNoticeSink((text) => notices.push(text));

    // 先成功写一次：journaled / 盘上副本都存在
    expect(await writeDraftNow({ path: "/w/a.md", isUntitled: false, content: "ok" })).toBe(true);
    __setDraftMaxBytes(32);
    expect(
      await writeDraftNow({ path: "/w/a.md", isUntitled: false, content: "x".repeat(100) }),
    ).toBe(false);
    expect(notices).toHaveLength(1);

    // 保存成功后 force 清理，但删除失败（文件被占用）：提示历史仍必须重置
    failRemove = true;
    await clearDraft("/w/a.md", { force: true });
    failRemove = false;

    expect(
      await writeDraftNow({ path: "/w/a.md", isUntitled: false, content: "x".repeat(100) }),
    ).toBe(false);
    expect(notices).toHaveLength(2);
  });
});

describe("#452 复审阻塞项 2：关闭 no-op 时登记保留", () => {
  it("未释放登记时继续编辑写回同一文件，不产生新键孤儿", async () => {
    useWorkspace.setState({
      openTabs: [tab("untitled-1", { isUntitled: true, content: "旧内容" })],
      activeTabPath: "untitled-1",
    } as never);

    const result = await keepCopiesForClose(["untitled-1"]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const kept = draftFiles();
    expect(kept).toHaveLength(1);

    // 模拟关闭 no-op：不调用 releaseKeptDraftRegistrations，tab 仍在编辑
    expect(await writeDraftNow({ path: "untitled-1", isUntitled: true, content: "继续编辑" })).toBe(
      true,
    );

    // 仍写回同一份 pinned 副本，而不是生成无法清理的新键文件
    expect(draftFiles()).toEqual(kept);
    expect(JSON.parse(files.get(kept[0])!)).toMatchObject({
      pinned: true,
      content: "继续编辑",
    });
  });

  it("释放时取消残留防抖写：关闭后不会给 untitled 路径写出新键孤儿", async () => {
    vi.useFakeTimers();
    try {
      useWorkspace.setState({
        openTabs: [tab("untitled-1", { isUntitled: true, content: "旧内容" })],
        activeTabPath: "untitled-1",
      } as never);
      const result = await keepCopiesForClose(["untitled-1"]);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      const kept = draftFiles();
      expect(kept).toHaveLength(1);

      // 写副本期间用户又编辑了同一 tab：重新排了一次防抖写
      scheduleDraft({ path: "untitled-1", isUntitled: true, content: "写盘期间的新编辑" });
      // 关闭后：释放登记必须同时取消这条残留定时器
      releaseKeptDraftRegistrations(result.keptPaths);

      await vi.advanceTimersByTimeAsync(DRAFT_DEBOUNCE_MS + 100);

      // 关闭后不能再给这个路径写出新键草稿（旧副本内容也不该被覆盖）
      expect(draftFiles()).toEqual(kept);
      expect(JSON.parse(files.get(kept[0])!)).toMatchObject({ pinned: true, content: "旧内容" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("释放与在途写串行：写完成后到达的登记不会把释放后的状态加回来", async () => {
    useWorkspace.setState({
      openTabs: [tab("untitled-1", { isUntitled: true, content: "旧内容" })],
      activeTabPath: "untitled-1",
    } as never);
    const result = await keepCopiesForClose(["untitled-1"]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const kept = draftFiles();
    expect(kept).toHaveLength(1);

    // 让下一次写卡在 IO 上：模拟「已经越过防抖、正在落盘」的在途写
    let releaseWrite!: () => void;
    writeGate = new Promise<void>((resolve) => {
      releaseWrite = resolve;
    });
    const inflight = writeDraftNow({
      path: "untitled-1",
      isUntitled: true,
      content: "写盘期间的新编辑",
    });
    // 在途写未落定时释放登记：实现必须把清账排到这条写之后
    releaseKeptDraftRegistrations(result.keptPaths);
    releaseWrite();
    await inflight;
    await drainDraftWrites();

    // 若释放没进写链，在途写完成后的 journaled / lastDraftWriteOk 会把 stale 状态加回来
    expect(lastDraftWriteOk.has("untitled-1")).toBe(false);

    // 复用路径的新文档必须写新键，不能覆写用户保留的旧副本
    expect(await writeDraftNow({ path: "untitled-1", isUntitled: true, content: "新文档" })).toBe(
      true,
    );
    expect(draftFiles()).toHaveLength(2);
    expect(JSON.parse(files.get(kept[0])!)).toMatchObject({ pinned: true });
  });
});
