// #365 / #378 崩溃恢复：检测 → 恢复 / 丢弃 → TTL 清理
//
// 这一层的失败模式都是「拿错东西覆盖用户已改好的文件」，所以恢复语义类断言都落在
// 文件系统状态与恢复出来的 tab 属性上（dirty / 无磁盘基线），不看调用次数；
// 唯一例外是 #409 的默认 IO 接线用例：它必须断言「真实命令被谁以什么参数调用」，
// 因为那条链路要证的正是 listDirFiles → 判龄 → deletePath 的接线本身。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// #404：应用数据根走 `app_data_root` 命令（便携模式下不再是 Roaming AppData）；
// 便携迁移报告由 `take_portable_migration` 一次性取走（默认没有迁移）
const portable = vi.hoisted(() => ({ migration: null as null | Record<string, unknown> }));
vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => true,
  invoke: async (cmd: string) => {
    if (cmd === "app_data_root") return "/appdata";
    if (cmd === "take_portable_migration") return portable.migration;
    return null;
  },
}));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ label: "main" }),
}));
vi.mock("../../src/components/Editor/markdown-publisher", () => ({
  flushAllMarkdownPublishers: vi.fn(),
  flushMarkdownPublishersForPath: vi.fn(),
}));

// `applyRecovery` 对「有路径的草稿」会读一次当前磁盘基线，避免保存时静默覆盖
const {
  readDocumentMock,
  saveDocumentMock,
  readTextFileMock,
  readRecoveryFileMock,
  listDirFilesMock,
  deletePathMock,
} = vi.hoisted(() => ({
  readDocumentMock: vi.fn(),
  readTextFileMock: vi.fn(async (_path: string) => "基线"),
  readRecoveryFileMock: vi.fn(async (_path: string) => "基线"),
  listDirFilesMock: vi.fn(async (_dirPath: string) => [] as Array<{
    name: string;
    isDir: boolean;
    size: number;
    mtimeUs: number;
  }>),
  deletePathMock: vi.fn(async (_path: string) => undefined),
  saveDocumentMock: vi.fn(async (_p: string, content: string) => ({
    kind: "written" as const,
    stat: { mtimeUs: 9_000, size: content.length },
    foreignWrite: false,
  })),
}));
vi.mock("../../src/lib/fs", () => ({
  readDocument: readDocumentMock,
  saveDocument: saveDocumentMock,
  readTextFile: readTextFileMock,
  readRecoveryFile: readRecoveryFileMock,
  listDirFiles: listDirFilesMock,
  deletePath: deletePathMock,
  fileMtime: vi.fn(async () => 5),
  fileStat: vi.fn(async () => ({ mtimeUs: 5_000, size: 4 })),
  writeTextFile: vi.fn(async () => undefined),
  writeRecoveryFile: vi.fn(async () => undefined),
}));
const { messageMock } = vi.hoisted(() => ({ messageMock: vi.fn() }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ message: messageMock, ask: vi.fn(), save: vi.fn() }));

import {
  __setRecoveryIo,
  DRAFT_TTL_MS,
  applyRecovery,
  beginSession,
  cleanupExpiredDrafts,
  cleanupOrphanTemps,
  discardDrafts,
  enforceDraftQuota,
  findRecoverableDrafts,
  listDrafts,
  listDraftsForUi,
  markDraftsHandled,
  purgeWindowDrafts,
  readSessionMarker,
} from "../../src/lib/session-recovery";
import {
  __setDraftTotalBytes,
  __setJournalIo,
  __setNoticeSink,
  clearDraft,
  currentSessionId,
  draftFileKey,
  lastDraftWriteOk,
  __draftQuotaSaturated,
  setDraftWritesEnabled,
  writeDraftNow,
} from "../../src/lib/draft-journal";
import {
  __resetCursorCheckpoint,
  __setCursorIo,
  flushCursorCheckpoint,
  scheduleCursorCheckpoint,
} from "../../src/lib/cursor-checkpoint";
import {
  __resetJournalHealth,
  countDraftlessTabs,
  flushAllDrafts,
  journalHealth,
} from "../../src/lib/exit-session";
import { useWorkspace, type OpenTab } from "../../src/store/workspace";
import { withPathLock } from "../../src/store/workspace/shared";

const SESSION = "/appdata/recovery/main/session.json";
const DRAFTS = "/appdata/recovery/main/drafts";

const files = new Map<string, string>();
/** 已发生的目录枚举次数：断言「在途写未落定前 purge 不得开始枚举」 */
let listDirCalls = 0;
/** 文件 mtime（微秒）：模拟旧归档缺 archivedAt 时用磁盘时间判龄 */
const fileMtimeUs = new Map<string, number>();
let failDelete = false;
/** 只让指定前缀的删除失败：用于「草稿删不掉、归档仍可删」的场景 */
let failDeleteOnlyPrefix: string | null = null;

function draftFile(path: string): string {
  const key = Buffer.from(path, "utf8")
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  return `${DRAFTS}/${key}.json`;
}

function seedDraft(
  tabPath: string,
  opts: {
    content?: string;
    updatedAt?: number;
    pinned?: boolean;
    isUntitled?: boolean;
    sessionId?: string;
  } = {},
): string {
  const file = draftFile(tabPath);
  files.set(
    file,
    JSON.stringify({
      version: 1,
      draftId: file,
      sessionId: opts.sessionId ?? "s1",
      tabPath,
      isUntitled: !!opts.isUntitled,
      title: tabPath.split("/").pop(),
      content: opts.content ?? "未保存内容",
      pinned: !!opts.pinned,
      updatedAt: opts.updatedAt ?? Date.now(),
    }),
  );
  return file;
}

/** 恢复建 tab 用的快照对象（与 openTabWithSnapshot 入参同形） */
function snapshotTab(path: string, content = "恢复内容"): OpenTab {
  return {
    path,
    docId: `doc-${path}`,
    content,
    dirty: true,
    isUntitled: false,
    lastSavedAt: null,
    cursorPos: null,
    scrollTop: null,
    diskContent: "",
    diskStat: { mtimeUs: 0, size: 0 },
    diskMtime: 0,
    recovered: true,
  } as OpenTab;
}

beforeEach(() => {
  files.clear();
  listDirCalls = 0;
  fileMtimeUs.clear();
  failDelete = false;
  failDeleteOnlyPrefix = null;
  portable.migration = null;
  __setDraftTotalBytes(null);
  readDocumentMock
    .mockReset()
    .mockResolvedValue({ content: "磁盘内容", stat: { mtimeUs: 5_000, size: 4 } });
  readTextFileMock.mockReset().mockResolvedValue("磁盘内容");
  readRecoveryFileMock.mockReset().mockResolvedValue("磁盘内容");
  listDirFilesMock.mockReset().mockResolvedValue([]);
  deletePathMock.mockReset().mockResolvedValue(undefined);
  saveDocumentMock.mockClear();
  __setRecoveryIo({
    appDataDir: async () => "/appdata",
    readTextFile: async (path) => {
      const v = files.get(path);
      if (v === undefined) throw new Error("not found");
      return v;
    },
    writeTextFile: async (path, content) => {
      files.set(path, content);
    },
    listDir: async (path, options) => {
      listDirCalls += 1;
      // 与真实 `list_dir_files` 一致：同时给出子目录（isDir）与当前层文件，
      // 且**只有显式 includeTemps 才列出临时文件**（原子写崩溃残留）。
      // 总量配额要跨窗口统计，必须能列出 `recovery/` 下的 label 目录。
      const prefix = path.endsWith("/") ? path : `${path}/`;
      const dirs = new Set<string>();
      const names = new Set<string>();
      for (const key of files.keys()) {
        if (!key.startsWith(prefix)) continue;
        const rest = key.slice(prefix.length);
        const slash = rest.indexOf("/");
        if (slash === -1) names.add(rest);
        else dirs.add(rest.slice(0, slash));
      }
      const includeTemps = options?.includeTemps === true;
      return [
        ...[...dirs].map((name) => ({ name, isDir: true, size: 0 })),
        ...[...names]
          .filter((name) => includeTemps || !(name.startsWith(".") && name.includes(".tmp.")))
          .map((name) => {
            const content = files.get(`${prefix}${name}`) ?? "";
            return {
              name,
              isDir: false,
              size: new TextEncoder().encode(content).length,
              mtimeUs: fileMtimeUs.get(`${prefix}${name}`),
            };
          }),
      ];
    },
    deletePath: async (path) => {
      const targeted = failDeleteOnlyPrefix !== null && path.startsWith(failDeleteOnlyPrefix);
      if (failDelete || targeted) throw new Error("EIO: 删除失败");
      files.delete(path);
    },
  });
  useWorkspace.setState({ openTabs: [], activeTabPath: null, dirty: false } as never);
  // 隐私模式与退出健康度是模块级状态：逐条用例复位，避免顺序依赖
  setDraftWritesEnabled(true);
  __resetJournalHealth();
});

afterEach(() => {
  __setJournalIo(null);
  __setNoticeSink(null);
});

describe("#365 崩溃检测", () => {
  it("上次正常退出（cleanExit:true）→ 不提示、不返回草稿", async () => {
    files.set(SESSION, JSON.stringify({ version: 1, cleanExit: true }));
    seedDraft("/w/a.md");

    expect(await findRecoverableDrafts()).toEqual([]);
  });

  it("正常退出也返回 pinned 副本（关闭时显式保留的内容不能消失）", async () => {
    files.set(SESSION, JSON.stringify({ version: 1, cleanExit: true }));
    seedDraft("/w/kept.md", { content: "留一份", pinned: true });
    // 同目录下还有一份非 pinned 的崩溃残留：正常退出后不该再打扰用户
    seedDraft("/w/crash.md", { content: "旧的" });

    const drafts = await findRecoverableDrafts();

    expect(drafts.map((d) => d.tabPath)).toEqual(["/w/kept.md"]);
    expect(drafts[0].pinned).toBe(true);
  });

  it("恢复未命名保留副本后编辑并保存成功：原副本文件被清掉（不留永远清不掉的 pinned）", async () => {
    // 未命名 tab 的键在 base 后带随机后缀：模拟上一会话保留下来的一份
    const base = draftFile("untitled-9").split("/").pop()!.replace(/\.json$/, "");
    const key = `${base}-abc123`;
    const file = `${DRAFTS}/${key}.json`;
    files.set(
      file,
      JSON.stringify({
        version: 1,
        draftId: key,
        sessionId: "s-old",
        tabPath: "untitled-9",
        isUntitled: true,
        title: "未命名 9",
        content: "保留的旧内容",
        pinned: true,
        updatedAt: 1,
      }),
    );
    __setJournalIo({
      appDataDir: async () => "/appdata",
      writeTextFile: async (path, content) => {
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

    expect((await applyRecovery(await listDrafts())).restored).toBe(1);

    // 恢复后编辑必须写回**同一文件**（键被 adopt），否则原副本永远清不掉
    expect(await writeDraftNow({ path: "untitled-9", isUntitled: true, content: "改过的内容" })).toBe(
      true,
    );
    expect(JSON.parse(files.get(file)!)).toMatchObject({
      content: "改过的内容",
      pinned: true,
    });

    await clearDraft("untitled-9", { force: true });
    expect(files.has(file)).toBe(false);
    expect([...files.keys()].filter((k) => k.startsWith(`${DRAFTS}/`))).toHaveLength(0);
  });

  it("恢复后不编辑直接保存：保留副本同样被清掉（journaled 不能是唯一判据）", async () => {
    const base = draftFile("untitled-8").split("/").pop()!.replace(/\.json$/, "");
    const key = `${base}-noedit1`;
    const file = `${DRAFTS}/${key}.json`;
    files.set(
      file,
      JSON.stringify({
        version: 1,
        draftId: key,
        sessionId: "s-old",
        tabPath: "untitled-8",
        isUntitled: true,
        title: "未命名 8",
        content: "保留的旧内容",
        pinned: true,
        updatedAt: 1,
      }),
    );
    __setJournalIo({
      appDataDir: async () => "/appdata",
      writeTextFile: async (path, content) => {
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

    await applyRecovery(await listDrafts());

    // 用户没编辑，直接 Ctrl+S：内容已落盘，副本应被清掉
    await clearDraft("untitled-8", { force: true });
    expect(files.has(file)).toBe(false);
  });

  it("恢复其它窗口 label 的副本：收编到当前 label，保存成功两个目录都不再有它", async () => {
    files.set(SESSION, JSON.stringify({ version: 1, cleanExit: true }));
    const key = `${draftFile("/w/b.md").split("/").pop()!.replace(/\.json$/, "")}-foreign1`;
    const foreignFile = `/appdata/recovery/other/drafts/${key}.json`;
    const foreignContent = JSON.stringify({
      version: 1,
      draftId: key,
      sessionId: "s-other",
      tabPath: "/w/b.md",
      isUntitled: false,
      title: "b.md",
      content: "副窗口保留的内容",
      pinned: true,
      updatedAt: 1,
    });
    files.set(foreignFile, foreignContent);
    __setJournalIo({
      appDataDir: async () => "/appdata",
      writeTextFile: async (path, content) => {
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

    const drafts = await findRecoverableDrafts();
    const foreign = drafts.find((d) => d.tabPath === "/w/b.md")!;
    await applyRecovery([foreign]);

    // 收编：内容搬到当前 label（同键），源文件删除
    expect(files.has(foreignFile)).toBe(false);
    expect(files.get(`${DRAFTS}/${key}.json`)).toBe(foreignContent);

    await clearDraft("/w/b.md", { force: true });
    expect([...files.keys()].filter((k) => k.endsWith(`${key}.json`))).toHaveLength(0);
  });

  it("副窗口保留的副本：正常退出也能看到，且能按来源 label 丢弃", async () => {
    files.set(SESSION, JSON.stringify({ version: 1, cleanExit: true }));
    const key = draftFile("/w/b.md").split("/").pop()!;
    const otherPath = `/appdata/recovery/other/drafts/${key}`;
    files.set(
      otherPath,
      JSON.stringify({
        version: 1,
        draftId: key,
        sessionId: "s-other",
        tabPath: "/w/b.md",
        isUntitled: false,
        title: "b.md",
        content: "副窗口保留的内容",
        pinned: true,
        updatedAt: 5,
      }),
    );

    const drafts = await findRecoverableDrafts();
    const kept = drafts.find((d) => d.tabPath === "/w/b.md");

    // 主窗口看不到它 = 用户永远找不回，却照样占着 32MB
    expect(kept?.pinned).toBe(true);
    expect(kept?.windowLabel).toBe("other");

    expect(await discardDrafts([kept!])).toBe(1);
    // 删的是 other 窗口目录下那份，不是主窗口同名文件
    expect(files.has(otherPath)).toBe(false);
  });

  it("别的窗口的非 pinned 残留不会混进主窗口的恢复列表", async () => {
    files.set(SESSION, JSON.stringify({ version: 1, cleanExit: true }));
    const key = draftFile("/w/c.md").split("/").pop()!;
    files.set(
      `/appdata/recovery/other/drafts/${key}`,
      JSON.stringify({
        version: 1,
        draftId: key,
        sessionId: "s-other",
        tabPath: "/w/c.md",
        isUntitled: false,
        title: "c.md",
        content: "旧的",
        pinned: false,
        updatedAt: 5,
      }),
    );

    expect(await findRecoverableDrafts()).toEqual([]);
  });

  it("上次非正常退出 → 返回草稿（含正文与 title），按 updatedAt 倒序", async () => {
    files.set(SESSION, JSON.stringify({ version: 1, cleanExit: false }));
    seedDraft("/w/old.md", { content: "旧", updatedAt: 1_000 });
    seedDraft("/w/new.md", { content: "新", updatedAt: 2_000 });

    const drafts = await findRecoverableDrafts();

    expect(drafts.map((d) => d.tabPath)).toEqual(["/w/new.md", "/w/old.md"]);
    expect(drafts[0].content).toBe("新");
    expect(drafts[0].title).toBe("new.md");
  });

  it("标记文件不存在 / 损坏 → 不提示（不猜测）", async () => {
    seedDraft("/w/a.md");
    expect(await readSessionMarker()).toBeNull();
    expect(await findRecoverableDrafts()).toEqual([]);

    files.set(SESSION, "{ 坏 json");
    expect(await readSessionMarker()).toBeNull();
  });

  it("真实启动顺序：上次正常退出 + 残留草稿 → 不提示（beginSession 不得覆盖判断依据）", async () => {
    files.set(SESSION, JSON.stringify({ version: 1, cleanExit: true }));
    seedDraft("/w/leftover.md", { updatedAt: 1_000 });

    // 真实顺序：beginSession() 会把标记改写成 false，所以调用方必须用它返回的旧标记
    const previous = await beginSession();
    expect(previous?.cleanExit).toBe(true);
    expect(await findRecoverableDrafts(previous)).toEqual([]);
    // 反证：若不传旧标记（读到的已是 false），就会误报
    expect((await findRecoverableDrafts()).length).toBe(1);
  });

  it("beginSession 先落 cleanExit:false（进程被杀下次才有提示）", async () => {
    await beginSession(1_234);

    const marker = JSON.parse(files.get(SESSION)!);
    expect(marker.cleanExit).toBe(false);
    expect(marker.windowLabel).toBe("main");
  });
});

describe("#365 恢复与丢弃", () => {
  it("applyRecovery 恢复成 dirty tab，并带上当前磁盘基线（否则保存会静默覆盖）", async () => {
    files.set(SESSION, JSON.stringify({ version: 1, cleanExit: false }));
    // 显式 updatedAt：缺省用 Date.now() 时两条可能同毫秒，跨毫秒会让顺序翻转（曾偶发红）
    seedDraft("/w/a.md", { content: "崩溃前的内容", updatedAt: 2_000 });
    seedDraft("untitled-1", { content: "草稿正文", isUntitled: true, updatedAt: 1_000 });

    const drafts = await listDrafts();
    const restored = await applyRecovery(drafts);

    expect(restored.restored).toBe(2);
    expect(restored.restoredPaths).toEqual(["/w/a.md", "untitled-1"]);
    const state = useWorkspace.getState();
    expect(state.openTabs.map((t) => t.path)).toEqual(["/w/a.md", "untitled-1"]);
    expect(state.openTabs[0].content).toBe("崩溃前的内容");
    expect(state.openTabs[0].dirty).toBe(true);
    // 有路径的 tab 必须带当前磁盘基线：空白线会让 saveTab 的一致性预检永远判「没冲突」
    expect(state.openTabs[0].diskContent).toBe("磁盘内容");
    expect(state.openTabs[0].diskStat).toEqual({ mtimeUs: 5_000, size: 4 });
    expect(state.openTabs[0].diskMtime).toBe(5);
    // 无标题草稿没有磁盘基线
    expect(state.openTabs[1].isUntitled).toBe(true);
    expect(state.openTabs[1].diskStat).toBeUndefined();
    expect(state.activeTabPath).toBe("/w/a.md");
  });

  it("已打开的干净 tab：草稿内容合并进来（不新建重复 tab）", async () => {
    files.set(SESSION, JSON.stringify({ version: 1, cleanExit: false }));
    const draftFile = seedDraft("/w/a.md", { content: "草稿" });
    useWorkspace.setState({
      openTabs: [{ path: "/w/a.md", content: "上次磁盘内容", dirty: false }],
      activeTabPath: "/w/a.md",
    } as never);

    const restored = await applyRecovery(await listDrafts());

    expect(restored.restored).toBe(0);
    expect(restored.restoredPaths).toEqual(["/w/a.md"]);
    const state = useWorkspace.getState();
    expect(state.openTabs).toHaveLength(1);
    expect(state.openTabs[0].content).toBe("草稿");
    expect(state.openTabs[0].dirty).toBe(true);
    // 合并后 content 只在编辑器里（未保存），草稿文件必须留着
    expect(files.has(draftFile)).toBe(true);
  });

  it("合并进已打开的干净 tab 时也恢复光标；本次会话已有光标则不覆盖", async () => {
    files.set(SESSION, JSON.stringify({ version: 1, cleanExit: false }));
    seedDraft("/w/open.md", { content: "草稿", updatedAt: 1_000 });
    __setCursorIo({
      appDataDir: async () => "/appdata",
      readRecoveryFile: async () =>
        JSON.stringify({
          version: 1,
          tabs: { "/w/open.md": { pos: 9, scrollTop: 7, updatedAt: 1 } },
        }),
      writeTextFile: async () => undefined,
    });
    useWorkspace.setState({
      openTabs: [
        { path: "/w/open.md", content: "磁盘", dirty: false, cursorPos: null, scrollTop: null },
      ],
      activeTabPath: "/w/open.md",
    } as never);

    await applyRecovery(await listDrafts());
    const merged = useWorkspace.getState().openTabs[0];
    expect(merged.content).toBe("草稿");
    expect(merged.cursorPos).toBe(9);
    expect(merged.scrollTop).toBe(7);

    // 第二次：本次会话已设过视口位置，不能被上次会话的 checkpoint 覆盖
    useWorkspace.setState({
      openTabs: [
        { path: "/w/open.md", content: "磁盘", dirty: false, cursorPos: 42, scrollTop: 11 },
      ],
    } as never);
    await applyRecovery(await listDrafts());
    expect(useWorkspace.getState().openTabs[0].cursorPos).toBe(42);

    __setCursorIo(null);
    __resetCursorCheckpoint();
  });

  it("同一批里同时有合并与新建：合并结果不能被随后的 setState 回滚", async () => {
    files.set(SESSION, JSON.stringify({ version: 1, cleanExit: false }));
    seedDraft("/w/open.md", { content: "合并进来的内容", updatedAt: 3_000 });
    seedDraft("/w/new.md", { content: "新 tab 内容", updatedAt: 2_000 });
    useWorkspace.setState({
      openTabs: [{ path: "/w/open.md", content: "上次磁盘内容", dirty: false }],
      activeTabPath: "/w/open.md",
    } as never);

    await applyRecovery(await listDrafts());

    const tabs = useWorkspace.getState().openTabs;
    expect(tabs).toHaveLength(2);
    const openTab = tabs.find((t) => t.path === "/w/open.md")!;
    expect(openTab.content).toBe("合并进来的内容");
    expect(openTab.dirty).toBe(true);
    expect(tabs.some((t) => t.path === "/w/new.md")).toBe(true);
  });

  it("已打开的 tab 有本地修改：不覆盖用户内容，草稿保留", async () => {
    files.set(SESSION, JSON.stringify({ version: 1, cleanExit: false }));
    const draftFile = seedDraft("/w/a.md", { content: "草稿" });
    useWorkspace.setState({
      openTabs: [{ path: "/w/a.md", content: "当前编辑中", dirty: true }],
      activeTabPath: "/w/a.md",
    } as never);

    const restored = await applyRecovery(await listDrafts());

    expect(restored.restored).toBe(0);
    expect(useWorkspace.getState().openTabs[0].content).toBe("当前编辑中");
    expect(files.has(draftFile)).toBe(true);
  });

  it("文件已被删除的草稿：恢复后没有磁盘基线（保存会被 mustExist 拒，不会复活）", async () => {
    files.set(SESSION, JSON.stringify({ version: 1, cleanExit: false }));
    seedDraft("/w/gone.md", { updatedAt: 1_000 });
    readDocumentMock.mockRejectedValueOnce(new Error("not found"));

    await applyRecovery(await listDrafts());

    const restored = useWorkspace.getState().openTabs[0];
    expect(restored.path).toBe("/w/gone.md");
    expect(restored.diskStat).toBeUndefined();
    expect(restored.diskContent).toBeUndefined();
  });

  it("discardDrafts 真删文件", async () => {
    const file = seedDraft("/w/a.md");
    const drafts = await listDrafts();

    const deleted = await discardDrafts(drafts);

    expect(deleted).toBe(1);
    expect(files.has(file)).toBe(false);
  });
});

describe("#365 恢复出的 tab 必须保留磁盘换行风格", () => {
  it("CRLF 文件恢复后保存：写盘内容仍含 \\r\\n（否则整份文件被改成 LF）", async () => {
    const crlf = "第一行\r\n第二行\r\n";
    files.set(SESSION, JSON.stringify({ version: 1, cleanExit: false }));
    seedDraft("/w/a.md", { content: "第一行\r\n第二行\r\n崩溃新增", updatedAt: Date.now() });
    readDocumentMock.mockResolvedValue({ content: crlf, stat: { mtimeUs: 5_000, size: crlf.length } });
    // 写前比对读到的磁盘内容必须与基线一致，否则会走冲突询问而不是直接写
    readTextFileMock.mockResolvedValue(crlf);

    await applyRecovery(await listDrafts());

    const tab = useWorkspace.getState().openTabs[0];
    expect(tab.eol).toBe("crlf");
    expect(tab.finalNewline).toBe(true);

    await useWorkspace.getState().saveTab("/w/a.md", { interactive: true });

    const written = saveDocumentMock.mock.calls.at(-1)?.[1] as string;
    expect(written).toContain("\r\n");
    expect(written.includes("\n") && !written.includes("\r\n")).toBe(false);
  });
});

describe("#365 恢复出来的内容不能被自动保存立刻写盘", () => {
  it("恢复后 3s 内不排自动保存；用户编辑一次之后才回到调度", async () => {
    files.set(SESSION, JSON.stringify({ version: 1, cleanExit: false }));
    seedDraft("/w/a.md", { content: "崩溃前的内容", updatedAt: Date.now() });
    await applyRecovery(await listDrafts());

    // 只看「调度器有没有排这次保存」：真的走 saveTab 会牵扯写前预检与冲突弹窗，
    // 那是 save-receipt 用例的职责，这里只需证明 recovered 被跳过
    const saveTabMock = vi.fn(async () => undefined);
    useWorkspace.setState({ saveTab: saveTabMock as never });

    vi.useFakeTimers();
    try {
      const { renderHook } = await import("@testing-library/react");
      const { useAutoSave } = await import("../../src/lib/useAutoSave");
      renderHook(() => useAutoSave());

      await vi.advanceTimersByTimeAsync(3_000);
      // 基线是「恢复时刻的磁盘内容」：自动写盘会静默覆盖停机期间的外部修改
      expect(saveTabMock).not.toHaveBeenCalled();

      // 用户真的动手了：标记失效，2s 后正常自动保存
      useWorkspace.getState().setContent("恢复了并继续编辑");
      await vi.advanceTimersByTimeAsync(2_100);
      expect(saveTabMock).toHaveBeenCalledTimes(1);
      expect(useWorkspace.getState().openTabs[0].recovered).toBe(false);
    } finally {
      // 断言失败也必须还原，否则假定时器会污染后续用例（上一版就是这样连累 4 条）
      vi.useRealTimers();
    }
  });
});

describe("#378 崩溃重启链路（注入 IO 的端到端模拟）", () => {
  it("上次异常退出 → 重启 → 命名/未命名/后台 dirty 草稿都恢复，光标随 checkpoint 回来，草稿不删", async () => {
    // 光标 checkpoint 与草稿正文分文件存；这里用同一份内存文件系统模拟真实重启后的磁盘
    __setCursorIo({
      appDataDir: async () => "/appdata",
      readRecoveryFile: async (path) => files.get(path) ?? "",
      writeTextFile: async (path, content) => {
        files.set(path, content);
      },
    });
    // 走**真实的写入侧**：节流登记 → 立即 flush，而不是手工播种 JSON
    scheduleCursorCheckpoint("/w/named.md", 12, 80, 1);
    scheduleCursorCheckpoint("untitled-1", 3, 0, 1);
    expect(await flushCursorCheckpoint()).toBe(true);
    files.set(
      SESSION,
      JSON.stringify({ version: 1, sessionId: "s-crashed", startedAt: 1_000, cleanExit: false }),
    );
    const named = seedDraft("/w/named.md", {
      content: "命名文档正文",
      updatedAt: 1_100,
      sessionId: "s-crashed",
    });
    const untitled = seedDraft("untitled-1", {
      content: "未命名草稿正文",
      updatedAt: 1_200,
      sessionId: "s-crashed",
      isUntitled: true,
    });
    const background = seedDraft("/w/background.md", {
      content: "后台 tab 的改动",
      updatedAt: 1_300,
      sessionId: "s-crashed",
    });

    // 重启：先读旧标记再写新标记，随后用旧标记筛选草稿并恢复
    const previous = await beginSession(2_000);
    const recoverable = await findRecoverableDrafts(previous);
    expect(recoverable).toHaveLength(3);

    const result = await applyRecovery(recoverable);
    expect(result.restored).toBe(3);

    const tabs = useWorkspace.getState().openTabs;
    expect(tabs.map((t) => t.path).sort()).toEqual(
      ["/w/named.md", "/w/background.md", "untitled-1"].sort(),
    );
    const namedTab = tabs.find((t) => t.path === "/w/named.md")!;
    expect(namedTab.content).toBe("命名文档正文");
    expect(namedTab.cursorPos).toBe(12);
    expect(namedTab.scrollTop).toBe(80);
    expect(namedTab.recovered).toBe(true);
    expect(tabs.find((t) => t.path === "untitled-1")!.isUntitled).toBe(true);
    expect(tabs.find((t) => t.path === "untitled-1")!.cursorPos).toBe(3);
    expect(tabs.find((t) => t.path === "/w/background.md")!.content).toBe("后台 tab 的改动");

    // 恢复不删草稿：内容此刻只落在编辑器里（下一次编辑前不会有新副本）
    expect(files.has(named)).toBe(true);
    expect(files.has(untitled)).toBe(true);
    expect(files.has(background)).toBe(true);

    // 全局 IO / pending / timer 不能泄漏给本文件后续用例
    __setCursorIo(null);
    __resetCursorCheckpoint();
  });
});

describe("#365 会话归档与「已处理」的会话维度", () => {
  function seedCrashed(startedAt: number, data: Record<string, unknown>): void {
    files.set(
      `/appdata/recovery/main/crashed-${startedAt}.json`,
      JSON.stringify({
        version: 1,
        sessionId: "s-old",
        windowLabel: "main",
        startedAt,
        archivedAt: startedAt + 1,
        cleanExit: false,
        draftPaths: [],
        handledDraftIds: [],
        fullyHandled: false,
        ...data,
      }),
    );
  }

  it("上次非正常退出：归档 crashed-<startedAt>.json，draftPaths 只收该会话的草稿", async () => {
    files.set(
      SESSION,
      JSON.stringify({ version: 1, sessionId: "s-old", startedAt: 1_111, cleanExit: false }),
    );
    seedDraft("/w/a.md", { updatedAt: 1_000, sessionId: "s-old" });
    seedDraft("/w/b.md", { updatedAt: 1_000, sessionId: "s-other" });

    await beginSession(2_222);

    const archived = JSON.parse(files.get("/appdata/recovery/main/crashed-1111.json")!);
    expect(archived.sessionId).toBe("s-old");
    expect(archived.draftPaths).toEqual(["/w/a.md"]);
    expect(archived.fullyHandled).toBe(false);
  });

  it("同一次运行（sessionId 相同）不会自我归档：StrictMode 双跑不产生假归档", async () => {
    // 第一次：没有旧标记
    expect(await beginSession(1_000)).toBeNull();

    // 第二次读到的是自己刚写的标记（sessionId 相同）→ 不归档、不误报
    const previous = await beginSession(1_050);
    expect(previous?.sessionId).toBe(currentSessionId());
    expect(previous?.cleanExit).toBe(false);

    const archives = [...files.keys()].filter((k) => k.includes("crashed-"));
    expect(archives).toEqual([]);
  });

  it("markDraftsHandled 只写匹配 sessionId 的归档，并按 draftPaths 判定 fullyHandled", async () => {
    seedCrashed(10, { sessionId: "s-old", draftPaths: ["/w/a.md", "/w/b.md"] });
    seedCrashed(20, { sessionId: "s-other", draftPaths: ["/w/a.md"] });
    const otherBefore = files.get("/appdata/recovery/main/crashed-20.json")!;

    await markDraftsHandled([{ sessionId: "s-old", tabPath: "/w/a.md" }]);

    const mine = JSON.parse(files.get("/appdata/recovery/main/crashed-10.json")!);
    expect(mine.handledDraftIds).toEqual(["/w/a.md"]);
    expect(mine.fullyHandled).toBe(false); // /w/b.md 还没处理
    // 别的会话不受影响
    expect(files.get("/appdata/recovery/main/crashed-20.json")).toBe(otherBefore);
  });

  it("TTL：已处理的删、未处理的留、本次会话的留、pinned 留、孤儿留", async () => {
    const now = 10 * DRAFT_TTL_MS;
    const old = now - DRAFT_TTL_MS - 1;
    const handledFile = seedDraft("/w/handled.md", { updatedAt: old, sessionId: "s-old" });
    const unhandledFile = seedDraft("/w/unhandled.md", { updatedAt: old, sessionId: "s-old" });
    const currentFile = seedDraft("/w/current.md", {
      updatedAt: old,
      sessionId: currentSessionId(),
    });
    const orphanFile = seedDraft("/w/orphan.md", { updatedAt: old, sessionId: "s-vanished" });
    const pinnedFile = seedDraft("/w/pinned.md", {
      updatedAt: old,
      sessionId: "s-old",
      pinned: true,
    });
    seedCrashed(1_000, {
      sessionId: "s-old",
      draftPaths: ["/w/handled.md", "/w/unhandled.md", "/w/pinned.md"],
      // pinned 这条也标了 handled：能留下来只能是因为 pinned 豁免
      handledDraftIds: ["/w/handled.md", "/w/pinned.md"],
    });

    const removed = await cleanupExpiredDrafts(now);

    expect(removed).toBe(1);
    expect(files.has(handledFile)).toBe(false);
    // 未处理的崩溃副本永不自动清；无归档的（归档写失败/旧残留）同样只留不删
    expect(files.has(unhandledFile)).toBe(true);
    expect(files.has(orphanFile)).toBe(true);
    // 本次会话的草稿永不自动清
    expect(files.has(currentFile)).toBe(true);
    expect(files.has(pinnedFile)).toBe(true);
  });

  it("跨会话：旧归档里处理过的同路径，不能授权删除新会话的草稿", async () => {
    const old = 10 * DRAFT_TTL_MS - DRAFT_TTL_MS - 1;
    // 旧归档说处理过 /w/a.md
    seedCrashed(1_000, {
      sessionId: "s-old",
      draftPaths: ["/w/a.md"],
      handledDraftIds: ["/w/a.md"],
    });
    // 磁盘上这份 /w/a.md 属于另一个**已归档但未处理**的会话
    seedCrashed(2_000, { sessionId: "s-new", draftPaths: ["/w/a.md"], handledDraftIds: [] });
    const fresh = seedDraft("/w/a.md", { updatedAt: old, sessionId: "s-new" });

    const removed = await cleanupExpiredDrafts(10 * DRAFT_TTL_MS);

    expect(removed).toBe(0);
    expect(files.has(fresh)).toBe(true);
  });
});

describe("#365 启动入口（useStartupRecovery）", () => {
  it("选择「恢复」：tab 恢复出来，但草稿**不删**（恢复本身不消费副本）", async () => {
    files.set(SESSION, JSON.stringify({ version: 1, cleanExit: false }));
    // 用当前时间：否则收尾的 TTL 清理会把它当过期草稿删掉，测不到「恢复不删」
    const draftFile = seedDraft("/w/a.md", { content: "崩溃前", updatedAt: Date.now() });
    messageMock.mockReset().mockResolvedValue("恢复");

    const { renderHook, waitFor } = await import("@testing-library/react");
    const { useStartupRecovery } = await import("../../src/lib/useStartupRecovery");
    renderHook(() => useStartupRecovery());

    await waitFor(() => expect(useWorkspace.getState().openTabs.length).toBe(1));
    expect(useWorkspace.getState().openTabs[0].content).toBe("崩溃前");
    // 恢复出来的 tab 在下一次编辑前不会产生新草稿；此时崩溃就等于没有副本，
    // 所以草稿必须留到「保存成功」或 TTL 清理
    expect(files.has(draftFile)).toBe(true);
  });

  it("恢复一份超过 TTL 的草稿后，收尾的 TTL 清理不能删它", async () => {
    files.set(SESSION, JSON.stringify({ version: 1, cleanExit: false }));
    // 8 天前写的草稿：正常会被 TTL 清掉，但用户刚恢复它，内容此刻只在编辑器里
    const old = seedDraft("/w/old.md", {
      content: "八天前的内容",
      updatedAt: Date.now() - DRAFT_TTL_MS - 1_000,
    });
    messageMock.mockReset().mockResolvedValue("恢复");

    const { renderHook, waitFor } = await import("@testing-library/react");
    const { useStartupRecovery } = await import("../../src/lib/useStartupRecovery");
    renderHook(() => useStartupRecovery());

    await waitFor(() => expect(useWorkspace.getState().openTabs.length).toBe(1));
    expect(files.has(old)).toBe(true);
  });

  it("平台回传 Yes / No 也要能走恢复 / 丢弃（自定义按钮的既有约定）", async () => {
    files.set(SESSION, JSON.stringify({ version: 1, cleanExit: false }));
    const draftFile = seedDraft("/w/a.md", { updatedAt: Date.now() });
    messageMock.mockReset().mockResolvedValue("Yes");

    const { renderHook, waitFor } = await import("@testing-library/react");
    const { useStartupRecovery } = await import("../../src/lib/useStartupRecovery");
    renderHook(() => useStartupRecovery());

    await waitFor(() => expect(useWorkspace.getState().openTabs.length).toBe(1));
    expect(files.has(draftFile)).toBe(true);
  });

  it("选择「丢弃」：草稿真被删掉", async () => {
    files.set(SESSION, JSON.stringify({ version: 1, cleanExit: false }));
    const draftFile = seedDraft("/w/a.md", { updatedAt: 5_000 });
    messageMock.mockReset().mockResolvedValue("丢弃");

    const { renderHook, waitFor } = await import("@testing-library/react");
    const { useStartupRecovery } = await import("../../src/lib/useStartupRecovery");
    renderHook(() => useStartupRecovery());

    await waitFor(() => expect(files.has(draftFile)).toBe(false));
    expect(useWorkspace.getState().openTabs).toHaveLength(0);
  });

  it("#404 便携迁移结果必须可见：弹窗列出复制/跳过/失败，而非静默搬走", async () => {
    files.set(SESSION, JSON.stringify({ version: 1, cleanExit: true }));
    portable.migration = {
      from: "C:/Users/x/AppData/Roaming/com.inklingmd.editor",
      to: "D:/Portable/InklingMD/data",
      copied: ["themes"],
      failed: ["recovery: 复制失败 磁盘已满"],
      skipped: ["themes/link.css: 符号链接，未迁移"],
      warnings: [],
    };
    messageMock.mockReset().mockResolvedValue(undefined);

    const { renderHook, waitFor } = await import("@testing-library/react");
    const { useStartupRecovery } = await import("../../src/lib/useStartupRecovery");
    renderHook(() => useStartupRecovery());

    await waitFor(() => expect(messageMock).toHaveBeenCalled());
    const call = messageMock.mock.calls.find(
      (c) => (c[1] as { title?: string } | undefined)?.title === "便携模式数据迁移",
    );
    expect(call, "迁移必须弹出「便携模式数据迁移」提示").toBeTruthy();
    const text = String(call?.[0]);
    expect(text).toContain("D:/Portable/InklingMD/data");
    expect(text).toContain("themes");
    // 失败项用 error 语气呈现：用户要知道哪些数据没搬过来
    expect((call?.[1] as { kind?: string }).kind).toBe("error");
    expect(text).toContain("磁盘已满");
  });

  it("#404 会话标记必须先于迁移弹窗落盘（弹窗挂着时崩溃仍能提示恢复）", async () => {
    // 迁移弹窗是模态的，会挂住后续 await：若 beginSession 在它后面，
    // 用户不点弹窗就崩溃，本次会话没有 cleanExit:false，下次启动不会提示恢复
    files.set(SESSION, JSON.stringify({ version: 1, cleanExit: true }));
    portable.migration = {
      from: "C:/Roaming/com.inklingmd.editor",
      to: "D:/Portable/InklingMD/data",
      copied: ["themes"],
      failed: [],
      skipped: [],
      warnings: [],
    };
    let cleanExitFalseAtDialogTime: boolean | null = null;
    messageMock.mockReset().mockImplementation(async () => {
      const marker = files.get(SESSION);
      cleanExitFalseAtDialogTime =
        marker !== undefined && JSON.parse(marker).cleanExit === false;
      return undefined;
    });

    const { renderHook, waitFor } = await import("@testing-library/react");
    const { useStartupRecovery } = await import("../../src/lib/useStartupRecovery");
    renderHook(() => useStartupRecovery());

    await waitFor(() => expect(messageMock).toHaveBeenCalled());
    expect(cleanExitFalseAtDialogTime).toBe(true);
  });
});

describe("#365 TTL 清理", () => {
  it("已处理 + 超 7 天才清；近期与 pinned 一律保留", async () => {
    const now = 10 * DRAFT_TTL_MS;
    const old = now - DRAFT_TTL_MS - 1;
    const handledFile = seedDraft("/w/handled.md", { updatedAt: old, sessionId: "s0" });
    const recentFile = seedDraft("/w/recent.md", { updatedAt: now - 1_000, sessionId: "s0" });
    const pinnedFile = seedDraft("/w/pinned.md", {
      updatedAt: old,
      sessionId: "s0",
      pinned: true,
    });
    files.set(
      "/appdata/recovery/main/crashed-1.json",
      JSON.stringify({
        version: 1,
        sessionId: "s0",
        windowLabel: "main",
        startedAt: 1,
        archivedAt: 2,
        cleanExit: false,
        draftPaths: ["/w/handled.md", "/w/pinned.md"],
        handledDraftIds: ["/w/handled.md", "/w/pinned.md"],
        fullyHandled: false,
      }),
    );

    const removed = await cleanupExpiredDrafts(now);

    expect(removed).toBe(1);
    expect(files.has(handledFile)).toBe(false);
    expect(files.has(recentFile)).toBe(true);
    // 同样标了 handled 且超期，能留下只因 pinned
    expect(files.has(pinnedFile)).toBe(true);
  });

  it("孤儿判定：归档的 tab 账证明该 tab 会话结束时已关闭 → 超期后回收；账里有的保留", async () => {
    const now = 10 * DRAFT_TTL_MS;
    const old = now - DRAFT_TTL_MS - 1;
    // 会话结束时只开着 /w/open.md；/w/closed.md 是关闭 tab 后残留的副本
    const closedFile = seedDraft("/w/closed.md", { updatedAt: old, sessionId: "s0" });
    const openFile = seedDraft("/w/open.md", { updatedAt: old, sessionId: "s0" });
    files.set(
      "/appdata/recovery/main/crashed-1.json",
      JSON.stringify({
        version: 1,
        sessionId: "s0",
        windowLabel: "main",
        startedAt: 1,
        archivedAt: 2,
        cleanExit: false,
        draftPaths: ["/w/open.md", "/w/closed.md"],
        handledDraftIds: [],
        fullyHandled: false,
        tabs: [{ path: "/w/open.md", isUntitled: false, dirty: true, lastAccess: 1 }],
        tabsSavedAt: now,
      }),
    );

    expect(await cleanupExpiredDrafts(now)).toBe(1);
    expect(files.has(closedFile)).toBe(false);
    // 会话结束时还开着的 tab：内容可能只在草稿里，不能当孤儿删
    expect(files.has(openFile)).toBe(true);
  });

  it("归档没有 tab 账（旧版本）：一律不判孤儿", async () => {
    const now = 10 * DRAFT_TTL_MS;
    const old = now - DRAFT_TTL_MS - 1;
    const file = seedDraft("/w/legacy.md", { updatedAt: old, sessionId: "s0" });
    files.set(
      "/appdata/recovery/main/crashed-1.json",
      JSON.stringify({
        version: 1,
        sessionId: "s0",
        windowLabel: "main",
        startedAt: 1,
        archivedAt: 2,
        cleanExit: false,
        draftPaths: ["/w/legacy.md"],
        handledDraftIds: [],
        fullyHandled: false,
      }),
    );

    expect(await cleanupExpiredDrafts(now)).toBe(0);
    expect(files.has(file)).toBe(true);
  });

  it("账比草稿旧（防抖窗口内新开 tab 被漏记）：不判孤儿", async () => {
    const now = 10 * DRAFT_TTL_MS;
    const old = now - DRAFT_TTL_MS - 1;
    const file = seedDraft("/w/late.md", { updatedAt: old, sessionId: "s0" });
    files.set(
      "/appdata/recovery/main/crashed-1.json",
      JSON.stringify({
        version: 1,
        sessionId: "s0",
        windowLabel: "main",
        startedAt: 1,
        archivedAt: 2,
        cleanExit: false,
        draftPaths: ["/w/late.md"],
        handledDraftIds: [],
        fullyHandled: false,
        // 账里没有它，但账的写入时刻早于草稿：说明这 1s 内刚开过 tab，不能当「已关闭」
        tabs: [],
        tabsSavedAt: old - 1,
      }),
    );

    expect(await cleanupExpiredDrafts(now)).toBe(0);
    expect(files.has(file)).toBe(true);
  });

  it("改名：账里是同一份文档的新路径（docId 相同）→ 旧路径草稿不当孤儿", async () => {
    const now = 10 * DRAFT_TTL_MS;
    const old = now - DRAFT_TTL_MS - 1;
    const file = seedDraft("/w/old-name.md", { updatedAt: old, sessionId: "s0" });
    // 草稿带 docId：改名只换 path
    const draft = JSON.parse(files.get(file)!);
    files.set(file, JSON.stringify({ ...draft, docId: "doc-a" }));
    files.set(
      "/appdata/recovery/main/crashed-1.json",
      JSON.stringify({
        version: 1,
        sessionId: "s0",
        windowLabel: "main",
        startedAt: 1,
        archivedAt: 2,
        cleanExit: false,
        draftPaths: ["/w/old-name.md"],
        handledDraftIds: [],
        fullyHandled: false,
        tabs: [
          { path: "/w/new-name.md", docId: "doc-a", isUntitled: false, dirty: true, lastAccess: 1 },
        ],
        tabsSavedAt: now,
      }),
    );

    expect(await cleanupExpiredDrafts(now)).toBe(0);
    expect(files.has(file)).toBe(true);
  });

  it("tab 账含坏条目：整份作废，不删任何草稿", async () => {
    const now = 10 * DRAFT_TTL_MS;
    const old = now - DRAFT_TTL_MS - 1;
    const file = seedDraft("/w/a.md", { updatedAt: old, sessionId: "s0" });
    files.set(
      "/appdata/recovery/main/crashed-1.json",
      JSON.stringify({
        version: 1,
        sessionId: "s0",
        windowLabel: "main",
        startedAt: 1,
        archivedAt: 2,
        cleanExit: false,
        draftPaths: ["/w/a.md"],
        handledDraftIds: [],
        fullyHandled: false,
        // 一条坏条目 → 不能退化成「权威空账」
        tabs: [{ path: "/w/b.md" }, { dirty: true }],
        tabsSavedAt: now,
      }),
    );

    expect(await cleanupExpiredDrafts(now)).toBe(0);
    expect(files.has(file)).toBe(true);
  });

  it("隐私清理：删掉当前窗口全部副本（含 pinned），其它窗口不动", async () => {
    const normal = seedDraft("/w/a.md");
    const pinned = seedDraft("/w/p.md", { pinned: true });
    // 原子写崩溃留下的临时文件里同样是正文：隐私清理必须一并带走
    const temp = `${DRAFTS}/.abc.json.tmp.123`;
    files.set(temp, "临时正文");
    const otherFile = "/appdata/recovery/other/drafts/keep.json";
    files.set(
      otherFile,
      JSON.stringify({
        version: 1,
        draftId: "keep",
        sessionId: "s-other",
        tabPath: "/w/o.md",
        isUntitled: false,
        title: "o.md",
        content: "别人的内容",
        pinned: false,
        updatedAt: 1,
      }),
    );

    // 生产契约：purge 只在隐私通道关闭（不写盘）时调用；通道重新打开即应放弃
    setDraftWritesEnabled(false);
    expect((await purgeWindowDrafts()).deleted).toBe(3);

    expect(files.has(normal)).toBe(false);
    expect(files.has(pinned)).toBe(false);
    expect(files.has(temp)).toBe(false);
    // 其它窗口有自己的设置与目录，不在本窗口「不写盘」承诺范围内
    expect(files.has(otherFile)).toBe(true);
  });

  it("孤儿 temp 分级清理：超 TTL 删除，TTL 内与草稿不动", async () => {
    const now = 10 * DRAFT_TTL_MS;
    const oldTemp = `${DRAFTS}/.old.json.tmp.123`;
    const freshTemp = `${DRAFTS}/.fresh.json.tmp.456`;
    const draft = seedDraft("/w/a.md", { updatedAt: now });
    files.set(oldTemp, "陈旧临时正文");
    // 真实 `list_dir_files` 用微秒 mtime；超过 7 天才是无主
    fileMtimeUs.set(oldTemp, (now - DRAFT_TTL_MS - 1_000) * 1000);
    files.set(freshTemp, "可能仍在写的临时正文");
    fileMtimeUs.set(freshTemp, now * 1000);

    expect(await cleanupOrphanTemps(now)).toBe(1);

    expect(files.has(oldTemp)).toBe(false);
    // TTL 内保留：可能是本窗口或别的窗口正在写的那一次
    expect(files.has(freshTemp)).toBe(true);
    expect(files.has(draft)).toBe(true);
  });

  it("cleanupExpiredDrafts 顺带清超 TTL 的孤儿 temp（生产触发链）", async () => {
    const now = 10 * DRAFT_TTL_MS;
    const oldTemp = `${DRAFTS}/.old.json.tmp.123`;
    const freshTemp = `${DRAFTS}/.fresh.json.tmp.456`;
    files.set(oldTemp, "陈旧临时正文");
    fileMtimeUs.set(oldTemp, (now - DRAFT_TTL_MS - 1_000) * 1000);
    files.set(freshTemp, "可能仍在写的临时正文");
    fileMtimeUs.set(freshTemp, now * 1000);

    // 启动清理路径（cleanupExpiredDrafts 末尾）必须真的走到孤儿 temp 扫描：
    // 去掉那句调用，超 TTL 的临时文件会留在盘上
    await cleanupExpiredDrafts(now);

    expect(files.has(oldTemp)).toBe(false);
    expect(files.has(freshTemp)).toBe(true);
  });

  it("路径锁（#409 §4.3）：同 path 并发建 tab 只成功一次，抛错后锁释放", async () => {
    const store = useWorkspace.getState();
    const results = await Promise.all([
      withPathLock("/w/lock.md", async () => store.openTabWithSnapshot(snapshotTab("/w/lock.md"))),
      withPathLock("/w/lock.md", async () => store.openTabWithSnapshot(snapshotTab("/w/lock.md"))),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(useWorkspace.getState().openTabs.filter((t) => t.path === "/w/lock.md")).toHaveLength(1);

    // 前一笔记抛错时锁也必须释放，否则该 path 的打开会永久挂住
    await expect(
      withPathLock("/w/boom.md", async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    await expect(
      withPathLock("/w/boom.md", async () => "next"),
    ).resolves.toBe("next");
  });

  it("合并分支走同一把 path 锁：在途建 tab 未释放前，applyRecovery 不会插进去改内容", async () => {
    seedDraft("/w/serial.md", { content: "草稿里的内容" });
    useWorkspace.setState({
      openTabs: [{ ...snapshotTab("/w/serial.md", "编辑器里的内容"), dirty: false }],
      activeTabPath: "/w/serial.md",
    } as never);
    const draft = {
      draftId: draftFile("/w/serial.md"),
      sessionId: "s1",
      tabPath: "/w/serial.md",
      isUntitled: false,
      title: "serial.md",
      content: "草稿里的内容",
      pinned: false,
      updatedAt: Date.now(),
    };
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const holding = withPathLock("/w/serial.md", () => gate);

    let settled = false;
    const pending = applyRecovery([draft]).then((r) => {
      settled = true;
      return r;
    });

    await new Promise((resolve) => setTimeout(resolve, 0));
    // 锁未释放：合并必须还在排队，不能先把草稿内容写进 tab
    expect(settled).toBe(false);
    expect(useWorkspace.getState().openTabs[0].content).toBe("编辑器里的内容");

    release();
    await holding;
    const result = await pending;
    expect(result.restored).toBe(0);
    expect(result.restoredPaths).toEqual(["/w/serial.md"]);
    const tabs = useWorkspace.getState().openTabs.filter((t) => t.path === "/w/serial.md");
    expect(tabs).toHaveLength(1);
    expect(tabs[0].content).toBe("草稿里的内容");
    expect(tabs[0].dirty).toBe(true);
  });

  it("applyRecovery 锁内读盘未完成时，并发建 tab 必须等锁释放（生产路径）", async () => {
    seedDraft("/w/locked.md", { content: "草稿正文" });
    let releaseRead!: () => void;
    let readEntered!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseRead = resolve;
    });
    const entered = new Promise<void>((resolve) => {
      readEntered = resolve;
    });
    readDocumentMock.mockImplementationOnce(async () => {
      readEntered();
      await gate;
      return { content: "磁盘内容", stat: { mtimeUs: 5_000, size: 4 } };
    });
    const draft = {
      draftId: draftFile("/w/locked.md"),
      sessionId: "s1",
      tabPath: "/w/locked.md",
      isUntitled: false,
      title: "locked.md",
      content: "草稿正文",
      pinned: false,
      updatedAt: Date.now(),
    };

    const recovering = applyRecovery([draft]);
    await entered;

    // 模拟并发 openFile：生产里 ensureTab 在同一把 path 锁内建 tab
    const competing = withPathLock("/w/locked.md", async () =>
      useWorkspace.getState().openTabWithSnapshot(snapshotTab("/w/locked.md", "并发内容")),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    // 恢复的临界区（读盘 → 建 tab）未结束：并发建 tab 不得插入
    expect(useWorkspace.getState().openTabs).toHaveLength(0);

    releaseRead();
    const result = await recovering;
    await expect(competing).resolves.toBe(false);

    expect(result.restored).toBe(1);
    const tabs = useWorkspace.getState().openTabs.filter((t) => t.path === "/w/locked.md");
    expect(tabs).toHaveLength(1);
    expect(tabs[0].content).toBe("草稿正文");
    expect(tabs[0].dirty).toBe(true);
  });

  it("恢复过程中关闭已建 tab：结束激活不指向已关闭的 tab", async () => {
    const one = "/w/one.md";
    const two = "/w/two.md";
    seedDraft(one, { content: "一号草稿" });
    seedDraft(two, { content: "二号草稿" });
    const drafts = [one, two].map((path) => ({
      draftId: draftFile(path),
      sessionId: "s1",
      tabPath: path,
      isUntitled: false,
      title: path.slice(path.lastIndexOf("/") + 1),
      content: path === one ? "一号草稿" : "二号草稿",
      pinned: false,
      updatedAt: Date.now(),
    }));
    let releaseSecond!: () => void;
    let secondRead!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseSecond = resolve;
    });
    const entered = new Promise<void>((resolve) => {
      secondRead = resolve;
    });
    readDocumentMock.mockImplementation(async (path: string) => {
      if (path === two) {
        secondRead();
        await gate;
      }
      return { content: "磁盘内容", stat: { mtimeUs: 5_000, size: 4 } };
    });

    const recovering = applyRecovery(drafts);
    await entered;
    // 第一个恢复 tab 已出现在标签栏，用户在恢复结束前把它关掉
    expect(useWorkspace.getState().openTabs.map((t) => t.path)).toEqual([one]);
    useWorkspace.getState().closeTab(one);
    releaseSecond();

    const result = await recovering;
    expect(result.restored).toBe(2);
    const state = useWorkspace.getState();
    expect(state.openTabs.map((t) => t.path)).toEqual([two]);
    // 不能激活已关闭的 one：否则 saveTab 找不到目标会静默 return
    expect(state.activeTabPath).toBe(two);
    expect(state.currentFile).toBe(two);
    expect(state.currentContent).toBe("二号草稿");
  });

  it("applyRecovery 对同一已打开 path 走合并分支，不会建出重复 tab", async () => {
    seedDraft("/w/dup.md", { content: "草稿正文" });
    useWorkspace.setState({
      openTabs: [{ ...snapshotTab("/w/dup.md", "旧内容"), dirty: false }],
      activeTabPath: "/w/dup.md",
    } as never);
    const draft = {
      draftId: draftFile("/w/dup.md"),
      sessionId: "s1",
      tabPath: "/w/dup.md",
      isUntitled: false,
      title: "dup.md",
      content: "草稿正文",
      pinned: false,
      updatedAt: Date.now(),
    };

    const result = await applyRecovery([draft]);
    expect(result.restored).toBe(0);
    expect(result.restoredPaths).toEqual(["/w/dup.md"]);
    const tabs = useWorkspace.getState().openTabs.filter((t) => t.path === "/w/dup.md");
    expect(tabs).toHaveLength(1);
    expect(tabs[0].content).toBe("草稿正文");
    expect(tabs[0].dirty).toBe(true);
  });

  it("归档带上上一会话的 tab 账（孤儿判定的证据来源）", async () => {
    const tabs = [{ path: "/w/a.md", isUntitled: false, dirty: true, lastAccess: 1 }];
    files.set(
      SESSION,
      JSON.stringify({
        version: 1,
        sessionId: "s-prev",
        startedAt: 5,
        cleanExit: false,
        tabs,
      }),
    );

    await beginSession(9_000);

    const archived = JSON.parse(files.get("/appdata/recovery/main/crashed-5.json")!);
    expect(archived.tabs).toEqual(tabs);
  });
});

describe("#409 §8.7 隐私模式：不把正文写到磁盘", () => {
  it("恢复其它窗口的 pinned 副本：不复制、不删源、不登记盘上副本", async () => {
    const key = `${draftFile("/w/privacy.md").split("/").pop()!.replace(/\.json$/, "")}-foreign`;
    const foreignFile = `/appdata/recovery/other/drafts/${key}.json`;
    const foreignContent = JSON.stringify({
      version: 1,
      draftId: key,
      sessionId: "s-other",
      tabPath: "/w/privacy.md",
      isUntitled: false,
      title: "privacy.md",
      content: "其它窗口的敏感正文",
      pinned: true,
      updatedAt: 1,
    });
    files.set(foreignFile, foreignContent);

    setDraftWritesEnabled(false);
    const drafts = await listDraftsForUi();
    expect(drafts).toHaveLength(1);

    expect(await applyRecovery(drafts)).toMatchObject({ restored: 1 });

    // 当前窗口不得出现任何正文文件（收编会复制一份过来）
    expect([...files.keys()].filter((k) => k.startsWith(`${DRAFTS}/`))).toHaveLength(0);
    // 源文件原样保留（收编成功会把源删走）
    expect(files.get(foreignFile)).toBe(foreignContent);
    // 恢复出的 tab 没有可信副本：退出确认必须如实提示
    expect(lastDraftWriteOk.get("/w/privacy.md")).toBe(false);
  });

  it("清理先等待在途写落定：放行后盘上无草稿", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered!: () => void;
    const enteredP = new Promise<void>((resolve) => {
      entered = resolve;
    });
    __setJournalIo({
      appDataDir: async () => "/appdata",
      writeTextFile: async (path, content) => {
        entered();
        await gate;
        files.set(path, content);
      },
      removeFile: async (path) => {
        files.delete(path);
      },
    });

    const writing = writeDraftNow({
      path: "/w/inflight.md",
      isUntitled: false,
      content: "在途正文",
    });
    await enteredP;
    // 写已越过隐私守卫、卡在 IO 上：现在开启隐私并清理
    setDraftWritesEnabled(false);
    const listedBeforePurge = listDirCalls;
    let settled = false;
    const purge = purgeWindowDrafts().then((result) => {
      settled = true;
      return result;
    });
    // 给清理足够的调度机会：若没有 drain，它会在放行前就枚举目录、删空返回
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(settled).toBe(false);
    expect(listDirCalls).toBe(listedBeforePurge);

    release();
    expect(await writing).toBe(true);
    expect(await purge).toEqual({ deleted: 1, failed: 0, unknown: false });

    expect([...files.keys()].filter((k) => k.startsWith(`${DRAFTS}/`))).toHaveLength(0);
    expect(lastDraftWriteOk.get("/w/inflight.md")).not.toBe(true);
  });

  it("跨窗口收编也在写链里：在途复制未落定前清理不会返回", async () => {
    const key = `${draftFile("/w/adopt.md").split("/").pop()!.replace(/\.json$/, "")}-foreign2`;
    const foreignFile = `/appdata/recovery/other/drafts/${key}.json`;
    files.set(
      foreignFile,
      JSON.stringify({
        version: 1,
        draftId: key,
        sessionId: "s-other",
        tabPath: "/w/adopt.md",
        isUntitled: false,
        title: "adopt.md",
        content: "其它窗口的正文",
        pinned: true,
        updatedAt: 1,
      }),
    );
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered!: () => void;
    const enteredP = new Promise<void>((resolve) => {
      entered = resolve;
    });
    __setJournalIo({
      appDataDir: async () => "/appdata",
      writeTextFile: async (path, content) => {
        entered();
        await gate;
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

    const recovering = applyRecovery(await listDraftsForUi());
    await enteredP;
    setDraftWritesEnabled(false);
    const listedBeforePurge = listDirCalls;
    let settled = false;
    const purge = purgeWindowDrafts().then((result) => {
      settled = true;
      return result;
    });
    // 在途复制未落定前不得开始枚举 / 删除：否则复制会在清理之后落盘
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(settled).toBe(false);
    expect(listDirCalls).toBe(listedBeforePurge);

    release();
    await recovering;
    expect((await purge).deleted).toBe(1);
    // 收编复制出来、落在当前窗口的那份被清理掉；源文件因隐私已开启而保留
    expect([...files.keys()].filter((k) => k.startsWith(`${DRAFTS}/`))).toHaveLength(0);
    expect(files.has(foreignFile)).toBe(true);
  });

  it("部分删除失败：逐条告警、上报失败条数，已删成功的登记同步清掉", async () => {
    __setNoticeSink(() => {});
    __setJournalIo({
      appDataDir: async () => "/appdata",
      writeTextFile: async (path, content) => {
        files.set(path, content);
      },
      removeFile: async (path) => {
        files.delete(path);
      },
    });
    expect(
      await writeDraftNow({ path: "/w/freed.md", isUntitled: false, content: "已删" }),
    ).toBe(true);
    expect(
      await writeDraftNow({ path: "/w/locked.md", isUntitled: false, content: "锁定" }),
    ).toBe(true);
    expect(lastDraftWriteOk.get("/w/freed.md")).toBe(true);
    expect(lastDraftWriteOk.get("/w/locked.md")).toBe(true);

    const freedFile = draftFile("/w/freed.md");
    const lockedFile = draftFile("/w/locked.md");
    failDeleteOnlyPrefix = lockedFile;
    setDraftWritesEnabled(false);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(await purgeWindowDrafts()).toEqual({ deleted: 1, failed: 1, unknown: false });
      expect(files.has(freedFile)).toBe(false);
      expect(files.has(lockedFile)).toBe(true);
      // 已删成功的登记必须清掉：否则退出确认会凭一条历史 true 放行
      expect(lastDraftWriteOk.get("/w/freed.md")).not.toBe(true);
      // 删不掉的保留登记：故障解除后保存仍能把它清掉
      expect(lastDraftWriteOk.get("/w/locked.md")).toBe(true);
      expect(
        warn.mock.calls.some((args) => String(args[0]).includes("隐私清理")),
      ).toBe(true);
    } finally {
      warn.mockRestore();
    }

    failDeleteOnlyPrefix = null;
    await clearDraft("/w/locked.md", { force: true });
    expect(files.has(lockedFile)).toBe(false);
  });

  it("收编复制期间开启隐私：源文件保留，只清掉当前窗口副本", async () => {
    const key = `${draftFile("/w/mid.md").split("/").pop()!.replace(/\.json$/, "")}-foreign3`;
    const foreignFile = `/appdata/recovery/other/drafts/${key}.json`;
    const foreignContent = JSON.stringify({
      version: 1,
      draftId: key,
      sessionId: "s-other",
      tabPath: "/w/mid.md",
      isUntitled: false,
      title: "mid.md",
      content: "源正文",
      pinned: true,
      updatedAt: 1,
    });
    files.set(foreignFile, foreignContent);
    __setJournalIo({
      appDataDir: async () => "/appdata",
      writeTextFile: async (path, content) => {
        files.set(path, content);
        // 复制落盘的同时打开隐私开关：随后那次「删源文件」必须被拒绝
        setDraftWritesEnabled(false);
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

    await applyRecovery(await listDraftsForUi());

    expect(files.get(foreignFile)).toBe(foreignContent);
    // 当前窗口那份复制由隐私清理删掉，盘上只剩源文件
    expect((await purgeWindowDrafts()).deleted).toBe(1);
    expect(files.get(foreignFile)).toBe(foreignContent);
    expect([...files.keys()].filter((k) => k.startsWith(`${DRAFTS}/`))).toHaveLength(0);
  });

  it("清理期间关闭隐私：本次清理放弃，不删关闭后新写的草稿", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered!: () => void;
    const enteredP = new Promise<void>((resolve) => {
      entered = resolve;
    });
    __setJournalIo({
      appDataDir: async () => "/appdata",
      writeTextFile: async (path, content) => {
        entered();
        await gate;
        files.set(path, content);
      },
      removeFile: async (path) => {
        files.delete(path);
      },
    });

    const inflight = writeDraftNow({
      path: "/w/inflight.md",
      isUntitled: false,
      content: "在途正文",
    });
    await enteredP;
    // 开启隐私：purge 卡在等待这条已越过守卫的在途写
    setDraftWritesEnabled(false);
    const listedBeforePurge = listDirCalls;
    const purge = purgeWindowDrafts();
    // 让 purge 先跑起来、进入 drain 等待：随后关闭隐私必须能被「drain 之后」的复核看到
    await new Promise((resolve) => setTimeout(resolve, 0));
    // 清理尚未结束，用户关闭隐私；随后新写的草稿不能被这次清理带走
    setDraftWritesEnabled(true);
    release();
    expect(await inflight).toBe(true);
    expect(
      await writeDraftNow({ path: "/w/after.md", isUntitled: false, content: "关闭后新写" }),
    ).toBe(true);

    expect(await purge).toEqual({ deleted: 0, failed: 0, unknown: false });
    // drain 之后就应该发现通道已打开并放弃：不得再枚举目录
    expect(listDirCalls).toBe(listedBeforePurge);
    expect(files.has(draftFile("/w/after.md"))).toBe(true);
    expect(files.has(draftFile("/w/inflight.md"))).toBe(true);
    // 放弃清理时不得清登记 / 改配额：新副本仍按「有副本」记账
    expect(lastDraftWriteOk.get("/w/after.md")).toBe(true);
  });

  it("删除过程中关闭隐私：立即中止，已删副本清登记、剩余副本保留", async () => {
    __setJournalIo({
      appDataDir: async () => "/appdata",
      writeTextFile: async (path, content) => {
        files.set(path, content);
      },
      removeFile: async (path) => {
        files.delete(path);
      },
    });
    expect(await writeDraftNow({ path: "/w/one.md", isUntitled: false, content: "一" })).toBe(true);
    expect(await writeDraftNow({ path: "/w/two.md", isUntitled: false, content: "二" })).toBe(true);
    const oneFile = draftFile("/w/one.md");
    const twoFile = draftFile("/w/two.md");
    setDraftWritesEnabled(false);
    let deletes = 0;
    __setRecoveryIo({
      appDataDir: async () => "/appdata",
      readTextFile: async () => {
        throw new Error("unused");
      },
      writeTextFile: async () => undefined,
      listDir: async (path) =>
        path.endsWith("/drafts")
          ? [...files.keys()]
              .filter((key) => key.startsWith(`${DRAFTS}/`))
              .map((key) => ({ name: key.slice(DRAFTS.length + 1), isDir: false, size: 1 }))
          : [],
      deletePath: async (path) => {
        files.delete(path);
        deletes += 1;
        // 第一份删完后用户关闭隐私：剩下的副本不能再删
        if (deletes === 1) setDraftWritesEnabled(true);
      },
    });

    expect(await purgeWindowDrafts()).toEqual({ deleted: 1, failed: 0, unknown: false });
    const remaining = [oneFile, twoFile].filter((file) => files.has(file));
    expect(remaining).toHaveLength(1);
    const keptPath = remaining[0] === oneFile ? "/w/one.md" : "/w/two.md";
    const deletedPath = keptPath === "/w/one.md" ? "/w/two.md" : "/w/one.md";
    // 已删副本的登记同步清掉；未删副本仍按「有副本」记账
    expect(lastDraftWriteOk.get(deletedPath)).not.toBe(true);
    expect(lastDraftWriteOk.get(keptPath)).toBe(true);
  });

  it("删除在途时关闭隐私并写同名副本：新正文不被在途删除带走", async () => {
    __setJournalIo({
      appDataDir: async () => "/appdata",
      writeTextFile: async (path, content) => {
        files.set(path, content);
      },
      removeFile: async (path) => {
        files.delete(path);
      },
    });
    expect(
      await writeDraftNow({ path: "/w/race.md", isUntitled: false, content: "旧正文" }),
    ).toBe(true);
    const raceFile = draftFile("/w/race.md");
    setDraftWritesEnabled(false);
    let lateWrite: Promise<boolean> | null = null;
    let writeDone = false;
    let writeCompletedBeforeDelete = true;
    let recoveryListCalls = 0;
    __setRecoveryIo({
      appDataDir: async () => "/appdata",
      readTextFile: async () => {
        throw new Error("unused");
      },
      writeTextFile: async () => undefined,
      listDir: async (path) => {
        recoveryListCalls += 1;
        return path.endsWith("/drafts")
          ? [...files.keys()]
              .filter((key) => key.startsWith(`${DRAFTS}/`))
              .map((key) => ({ name: key.slice(DRAFTS.length + 1), isDir: false, size: 1 }))
          : [];
      },
      deletePath: async (path) => {
        // 删除在途时打开草稿通道并写同名副本：写盘必须等这次删除落定后再落笔
        setDraftWritesEnabled(true);
        lateWrite = writeDraftNow({ path: "/w/race.md", isUntitled: false, content: "新正文" });
        void lateWrite.then(
          () => {
            writeDone = true;
          },
          () => {
            writeDone = true;
          },
        );
        // 只让出一个宏任务：等待期间的写只经过微任务，有屏障时不可能已经完成
        await new Promise((resolve) => setTimeout(resolve, 0));
        writeCompletedBeforeDelete = writeDone;
        files.delete(path);
      },
    });

    expect(await purgeWindowDrafts()).toEqual({ deleted: 1, failed: 0, unknown: false });
    expect(writeCompletedBeforeDelete).toBe(false);
    // 末次删除后也要复核：中止时不进入配额重算（只发生一次枚举）
    expect(recoveryListCalls).toBe(1);
    expect(lateWrite).not.toBeNull();
    expect(await lateWrite!).toBe(true);
    // 新内容落在删除之后：同名文件被重建，不能丢
    expect(files.get(raceFile)).toContain("新正文");
    expect(lastDraftWriteOk.get("/w/race.md")).toBe(true);
  });

  it("删除在途时关闭隐私并重写未命名副本：键登记不丢，保存仍能清掉", async () => {
    __setJournalIo({
      appDataDir: async () => "/appdata",
      writeTextFile: async (path, content) => {
        files.set(path, content);
      },
      removeFile: async (path) => {
        files.delete(path);
      },
    });
    expect(await writeDraftNow({ path: "untitled-1", isUntitled: true, content: "旧正文" })).toBe(
      true,
    );
    const draftPath = [...files.keys()].find((key) => key.startsWith(`${DRAFTS}/`))!;
    setDraftWritesEnabled(false);
    let lateWrite: Promise<boolean> | null = null;
    __setRecoveryIo({
      appDataDir: async () => "/appdata",
      readTextFile: async () => {
        throw new Error("unused");
      },
      writeTextFile: async () => undefined,
      listDir: async (path) =>
        path.endsWith("/drafts")
          ? [...files.keys()]
              .filter((key) => key.startsWith(`${DRAFTS}/`))
              .map((key) => ({ name: key.slice(DRAFTS.length + 1), isDir: false, size: 1 }))
          : [],
      deletePath: async (path) => {
        setDraftWritesEnabled(true);
        lateWrite = writeDraftNow({ path: "untitled-1", isUntitled: true, content: "新正文" });
        await new Promise((resolve) => setTimeout(resolve, 0));
        files.delete(path);
      },
    });

    expect(await purgeWindowDrafts()).toEqual({ deleted: 1, failed: 0, unknown: false });
    expect(lateWrite).not.toBeNull();
    expect(await lateWrite!).toBe(true);
    // 新内容必须写回同一份未命名副本（键被重新登记），而不是另起新键
    expect(JSON.parse(files.get(draftPath)!).content).toBe("新正文");

    // 保存成功必须能清掉它；键丢失时会按 base 键删错文件、留下孤儿副本
    await clearDraft("untitled-1", { force: true });
    expect(files.has(draftPath)).toBe(false);
  });

  it("枚举失败：报告 unknown，不谎称已清空", async () => {
    __setRecoveryIo({
      appDataDir: async () => {
        throw new Error("EACCES: appdata 不可读");
      },
      readTextFile: async () => {
        throw new Error("not found");
      },
      writeTextFile: async () => undefined,
      listDir: async () => [],
      deletePath: async () => undefined,
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    setDraftWritesEnabled(false);
    try {
      expect(await purgeWindowDrafts()).toEqual({ deleted: 0, failed: 0, unknown: true });
    } finally {
      warn.mockRestore();
    }
  });

  it("清理后重新核算配额：饱和态解除，通道恢复后新文档首次写盘成功", async () => {
    __setDraftTotalBytes(1_024);
    seedDraft("/w/big.md", { content: "x".repeat(2_000) });
    await enforceDraftQuota();
    expect(__draftQuotaSaturated()).toBe(true);

    setDraftWritesEnabled(false);
    expect((await purgeWindowDrafts()).deleted).toBe(1);
    // 目录刚被清空：不能继续沿用旧的饱和态拒绝新文档
    expect(__draftQuotaSaturated()).toBe(false);

    __setJournalIo({
      appDataDir: async () => "/appdata",
      writeTextFile: async (path, content) => {
        files.set(path, content);
      },
      removeFile: async (path) => {
        files.delete(path);
      },
    });
    setDraftWritesEnabled(true);
    expect(
      await writeDraftNow({ path: "/w/new.md", isUntitled: false, content: "新正文" }),
    ).toBe(true);
  });

  it("退出确认：全部 dirty tab 计为无副本，正文一个字节都没落盘", async () => {
    __setNoticeSink(() => {});
    useWorkspace.setState({
      openTabs: [
        { path: "/w/a.md", content: "A", dirty: true, isUntitled: false },
        { path: "/w/b.md", content: "B", dirty: true, isUntitled: false },
      ],
      activeTabPath: "/w/a.md",
    } as never);
    setDraftWritesEnabled(false);

    await flushAllDrafts({ durability: "sync" });

    expect(journalHealth).toBe("degraded");
    expect(countDraftlessTabs(["/w/a.md", "/w/b.md"])).toBe(2);
    expect([...files.keys()].filter((k) => k.startsWith(`${DRAFTS}/`))).toHaveLength(0);
  });
});

describe("#409 旧 crashed 归档回收", () => {
  const NOW = 10 * DRAFT_TTL_MS;
  const OLD = NOW - DRAFT_TTL_MS - 1;

  function crashed(name: string, data: Record<string, unknown> = {}): string {
    const file = `/appdata/recovery/main/${name}`;
    files.set(
      file,
      JSON.stringify({
        version: 1,
        sessionId: "s-archived",
        windowLabel: "main",
        startedAt: OLD,
        archivedAt: OLD,
        cleanExit: false,
        draftPaths: [],
        handledDraftIds: [],
        fullyHandled: true,
        // 手工播种默认「枚举可信」：回收要求归档自证枚举完整 + 残留检查通过，
        // 与 draftPaths 是否为空无关
        draftsEnumerated: true,
        ...data,
      }),
    );
    return file;
  }

  it("fullyHandled 且超 7 天的归档被回收，返回值只统计草稿删除数", async () => {
    const archive = crashed("crashed-old.json", {
      sessionId: "s-handled",
      draftPaths: ["/w/a.md"],
      handledDraftIds: ["/w/a.md"],
    });
    const draft = seedDraft("/w/a.md", { updatedAt: OLD, sessionId: "s-handled" });

    expect(await cleanupExpiredDrafts(NOW)).toBe(1);
    expect(files.has(draft)).toBe(false);
    expect(files.has(archive)).toBe(false);
  });

  it("写入侧：beginSession 归档空草稿会话时写出 draftsEnumerated=true + fullyHandled=true，超期后归档真被回收", async () => {
    files.set(
      SESSION,
      JSON.stringify({ version: 1, sessionId: "s-empty", startedAt: 1_111, cleanExit: false }),
    );
    const archivedAt = 5_000;

    await beginSession(archivedAt);

    const archive = "/appdata/recovery/main/crashed-1111.json";
    const archived = JSON.parse(files.get(archive)!);
    // 回收的必要条件：它必须由归档链路自己写出来（该位为 false 则回收彻底失效），
    // 而不是用例手工播种的字段
    expect(archived.draftsEnumerated).toBe(true);
    expect(archived.fullyHandled).toBe(true);

    expect(await cleanupExpiredDrafts(archivedAt + DRAFT_TTL_MS + 1)).toBe(0);
    expect(files.has(archive)).toBe(false);
  });

  it("写入侧到回收全链路：beginSession 归档 1 份草稿 → 丢弃并记账 → 超期清理删草稿与归档", async () => {
    files.set(
      SESSION,
      JSON.stringify({ version: 1, sessionId: "s-one", startedAt: 1_111, cleanExit: false }),
    );
    const draftPath = "/w/a.md";
    const draftPathFile = seedDraft(draftPath, { updatedAt: 4_000, sessionId: "s-one" });
    const archivedAt = 5_000;

    await beginSession(archivedAt);

    const archive = "/appdata/recovery/main/crashed-1111.json";
    let archived = JSON.parse(files.get(archive)!);
    expect(archived.draftsEnumerated).toBe(true);
    expect(archived.draftPaths).toEqual([draftPath]);
    expect(archived.fullyHandled).toBe(false);

    // 与设置面板「丢弃」一致：先 discardDrafts 删文件，再 markDraftsHandled 按会话记账
    const drafts = await listDrafts();
    expect(drafts.map((d) => d.tabPath)).toEqual([draftPath]);
    expect(await discardDrafts(drafts)).toBe(1);
    // 归因明确：文件是「丢弃」删的，后面的清理只负责回收账本
    expect(files.has(draftPathFile)).toBe(false);
    await markDraftsHandled([{ sessionId: "s-one", tabPath: draftPath }]);

    archived = JSON.parse(files.get(archive)!);
    expect(archived.fullyHandled).toBe(true);

    expect(await cleanupExpiredDrafts(archivedAt + DRAFT_TTL_MS + 1)).toBe(0);
    expect(files.has(draftPathFile)).toBe(false);
    expect(files.has(archive)).toBe(false);
  });

  it("fullyHandled=false 的归档即使超期也保留（已处理账本不能丢）", async () => {
    const archive = crashed("crashed-pending.json", { fullyHandled: false });

    await cleanupExpiredDrafts(NOW);

    expect(files.has(archive)).toBe(true);
  });

  it("归档未满 7 天不回收", async () => {
    const archive = crashed("crashed-recent.json", {
      archivedAt: NOW - DRAFT_TTL_MS + 1_000,
    });

    await cleanupExpiredDrafts(NOW);

    expect(files.has(archive)).toBe(true);
  });

  it("archivedAt 缺失时用文件 mtime 判龄（元数据透传的真实消费者）", async () => {
    const archive = crashed("crashed-legacy.json", { archivedAt: 0 });
    fileMtimeUs.set(archive, OLD * 1000); // 微秒 → 毫秒

    await cleanupExpiredDrafts(NOW);

    expect(files.has(archive)).toBe(false);
  });

  it("archivedAt 与 mtime 都缺失时保留，不把时间戳 0 误判成 7 天前", async () => {
    const archive = crashed("crashed-unknown.json", { archivedAt: 0 });

    await cleanupExpiredDrafts(NOW);

    expect(files.has(archive)).toBe(true);
  });

  function expectWarnMessage(warn: ReturnType<typeof vi.spyOn>, substring: string): void {
    expect(
      warn.mock.calls.some((args) => String(args[0]).includes(substring)),
      `预期 console.warn 首参数包含 "${substring}"，实际记录：${JSON.stringify(warn.mock.calls)}`,
    ).toBe(true);
  }

  it("删除失败不抛错、归档保留到下次，且不静默吞错", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const archive = crashed("crashed-io.json");
    failDelete = true;

    try {
      await expect(cleanupExpiredDrafts(NOW)).resolves.toBe(0);
      expect(files.has(archive)).toBe(true);
      expectWarnMessage(warn, "旧归档删除失败");
    } finally {
      warn.mockRestore();
    }
  });

  it("草稿清理与归档回收互不干扰：未处理的草稿与对应归档都保留", async () => {
    const archive = crashed("crashed-unhandled.json", {
      sessionId: "s-pending",
      draftPaths: ["/w/b.md"],
      handledDraftIds: [],
      fullyHandled: false,
    });
    const draft = seedDraft("/w/b.md", { updatedAt: OLD, sessionId: "s-pending" });

    expect(await cleanupExpiredDrafts(NOW)).toBe(0);
    expect(files.has(draft)).toBe(true);
    expect(files.has(archive)).toBe(true);
  });

  it("该会话的草稿删除失败时，归档保留到下次清理", async () => {
    const archive = crashed("crashed-keep.json", {
      sessionId: "s-failed",
      draftPaths: ["/w/a.md"],
      handledDraftIds: ["/w/a.md"],
    });
    const draft = seedDraft("/w/a.md", { updatedAt: OLD, sessionId: "s-failed" });
    failDeleteOnlyPrefix = `${DRAFTS}/`;

    expect(await cleanupExpiredDrafts(NOW)).toBe(0); // 删失败：removed 不计
    expect(files.has(draft)).toBe(true);
    // 账本必须留着：删了这份草稿就再没有会话归属，永远不会被清理
    expect(files.has(archive)).toBe(true);
  });

  it("本次刚恢复（exclude）的草稿仍在磁盘时，归档不被回收", async () => {
    const archive = crashed("crashed-excluded.json", {
      sessionId: "s-restored",
      draftPaths: ["/w/a.md"],
      handledDraftIds: ["/w/a.md"],
    });
    const draft = seedDraft("/w/a.md", { updatedAt: OLD, sessionId: "s-restored" });

    expect(
      await cleanupExpiredDrafts(NOW, undefined, { exclude: new Set(["/w/a.md"]) }),
    ).toBe(0);
    expect(files.has(draft)).toBe(true);
    expect(files.has(archive)).toBe(true);
  });

  it("pinned 草稿仍在磁盘时，归档不被回收", async () => {
    const archive = crashed("crashed-pinned.json", {
      sessionId: "s-pinned",
      draftPaths: ["/w/a.md"],
      handledDraftIds: ["/w/a.md"],
    });
    const draft = seedDraft("/w/a.md", {
      updatedAt: OLD,
      sessionId: "s-pinned",
      pinned: true,
    });

    expect(await cleanupExpiredDrafts(NOW)).toBe(0);
    expect(files.has(draft)).toBe(true);
    expect(files.has(archive)).toBe(true);
  });

  it("草稿目录列不出来时跳过归档回收，不抛错", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const archive = crashed("crashed-unlistable.json");
    __setRecoveryIo({
      appDataDir: async () => "/appdata",
      readTextFile: async (path) => {
        const v = files.get(path);
        if (v === undefined) throw new Error("not found");
        return v;
      },
      writeTextFile: async (path, content) => {
        files.set(path, content);
      },
      listDir: async (path) => {
        if (path.endsWith("/drafts")) throw new Error("EIO: 目录不可读");
        const prefix = path.endsWith("/") ? path : `${path}/`;
        const names = new Set<string>();
        for (const key of files.keys()) {
          if (key.startsWith(prefix)) names.add(key.slice(prefix.length));
        }
        return [...names].map((name) => ({ name, isDir: false }));
      },
      deletePath: async (path) => {
        files.delete(path);
      },
    });

    try {
      await expect(cleanupExpiredDrafts(NOW)).resolves.toBe(0);
      expect(files.has(archive)).toBe(true);
      // 必须命中归档回收自身的跳过告警，而非 cleanupExpiredDrafts 开头 listDrafts() 的前置告警
      expectWarnMessage(warn, "跳过旧归档回收");
    } finally {
      warn.mockRestore();
    }
  });

  it("恢复区目录列不出来时不抛错、不回收任何归档，并留下「读取恢复区目录失败」告警", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const archive = crashed("crashed-recovery-unreadable.json");
    __setRecoveryIo({
      appDataDir: async () => "/appdata",
      readTextFile: async (path) => {
        const v = files.get(path);
        if (v === undefined) throw new Error("not found");
        return v;
      },
      writeTextFile: async (path, content) => {
        files.set(path, content);
      },
      listDir: async (path) => {
        // 只让恢复区目录本身不可读：草稿目录照常可列，才能确证是 crashedFiles() 的失败分支
        if (path === "/appdata/recovery/main") throw new Error("EIO: 恢复区不可读");
        const prefix = path.endsWith("/") ? path : `${path}/`;
        const names = new Set<string>();
        for (const key of files.keys()) {
          if (key.startsWith(prefix)) names.add(key.slice(prefix.length));
        }
        return [...names].map((name) => ({ name, isDir: false }));
      },
      deletePath: async (path) => {
        files.delete(path);
      },
    });

    try {
      await expect(cleanupExpiredDrafts(NOW)).resolves.toBe(0);
      // 本次看不到任何账本 → 一条归档都不许删，否则对应草稿会永久失去归属
      expect(files.has(archive)).toBe(true);
      expectWarnMessage(warn, "读取恢复区目录失败");
    } finally {
      warn.mockRestore();
    }
  });

  it("归档时草稿目录列不出来 → 不宣称已处理完，超期也不回收账本", async () => {
    files.set(
      SESSION,
      JSON.stringify({ version: 1, sessionId: "s-old", startedAt: 1_111, cleanExit: false }),
    );
    const draft = seedDraft("/w/a.md", { updatedAt: OLD, sessionId: "s-old" });
    __setRecoveryIo({
      appDataDir: async () => "/appdata",
      readTextFile: async (path) => {
        const v = files.get(path);
        if (v === undefined) throw new Error("not found");
        return v;
      },
      writeTextFile: async (path, content) => {
        files.set(path, content);
      },
      listDir: async (path) => {
        if (path.endsWith("/drafts")) throw new Error("EIO: 目录不可读");
        const prefix = path.endsWith("/") ? path : `${path}/`;
        const names = new Set<string>();
        for (const key of files.keys()) {
          if (key.startsWith(prefix)) names.add(key.slice(prefix.length));
        }
        return [...names].map((name) => ({ name, isDir: false }));
      },
      deletePath: async (path) => {
        files.delete(path);
      },
    });

    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await beginSession(2_222);

      const archive = "/appdata/recovery/main/crashed-1111.json";
      const archived = JSON.parse(files.get(archive)!);
      expect(archived.draftsEnumerated).toBe(false);
      expect(archived.fullyHandled).toBe(false);
      // 归档侧不能静默：这份账本会永久不可回收，需要诊断线索
      expectWarnMessage(warn, "读取草稿目录失败");

      warn.mockClear();
      await cleanupExpiredDrafts(NOW);
      // 那次枚举失败，谁也不知道还有没有草稿：账本与草稿都必须留着；
      // 此处 archived.fullyHandled 为 false 未进归档回收分支，告警来自 cleanupExpiredDrafts 开头的 listDrafts()
      expect(files.has(archive)).toBe(true);
      expect(files.has(draft)).toBe(true);
      expectWarnMessage(warn, "读取草稿目录失败");
    } finally {
      warn.mockRestore();
    }
  });

  it("旧归档缺 draftsEnumerated 且 draftPaths 为空时保守保留", async () => {
    const archive = crashed("crashed-legacy-empty.json", {
      draftPaths: [],
      draftsEnumerated: undefined,
    });

    await cleanupExpiredDrafts(NOW);

    expect(files.has(archive)).toBe(true);
  });

  it("旧归档缺 draftsEnumerated 时，即使 draftPaths 非空且已处理、列出的草稿已删也不回收", async () => {
    const archive = crashed("crashed-legacy-handled.json", {
      sessionId: "s-old",
      draftPaths: ["/w/a.md"],
      handledDraftIds: ["/w/a.md"],
      draftsEnumerated: undefined,
    });
    const handled = seedDraft("/w/a.md", { updatedAt: OLD, sessionId: "s-old" });
    // 旧版 listDrafts() 读不出来就静默跳过：这条不在 draftPaths 里，但确实属于同一会话
    const missed = seedDraft("/w/b.md", { updatedAt: OLD, sessionId: "s-old" });

    // 列出的那条照常清掉（它确实被用户处理过）
    expect(await cleanupExpiredDrafts(NOW)).toBe(1);
    expect(files.has(handled)).toBe(false);
    // 但账本必须留着：删了它就没人知道 /w/b.md 属于哪个会话，会永久留在 !crash 分支
    expect(files.has(missed)).toBe(true);
    expect(files.has(archive)).toBe(true);
  });

  it("归档里的 draftPaths 无法映射为文件名时不抛错、也不回收", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const archive = crashed("crashed-bad-path.json", {
      draftPaths: ["\ud800"],
      handledDraftIds: ["\ud800"],
    });

    try {
      await expect(cleanupExpiredDrafts(NOW)).resolves.toBe(0);
      expect(files.has(archive)).toBe(true);
      expectWarnMessage(warn, "无法映射为文件名");
    } finally {
      warn.mockRestore();
    }
  });

  it("归档声明枚举失败且 draftPaths 为空时，即使 fullyHandled 也不回收", async () => {
    const archive = crashed("crashed-enum-failed.json", {
      sessionId: "s-enum",
      draftPaths: [],
      draftsEnumerated: false,
      fullyHandled: true,
    });
    const draft = seedDraft("/w/x.md", { updatedAt: OLD, sessionId: "s-enum" });

    await cleanupExpiredDrafts(NOW);

    // 空 draftPaths 无法证明「该会话没有草稿」：账本留着，草稿也留着
    expect(files.has(archive)).toBe(true);
    expect(files.has(draft)).toBe(true);
  });

  it("归档时有草稿读不出来 → 不宣称已处理完，账本不回收", async () => {
    files.set(
      SESSION,
      JSON.stringify({ version: 1, sessionId: "s-old", startedAt: 1_111, cleanExit: false }),
    );
    const draft = seedDraft("/w/a.md", { updatedAt: OLD, sessionId: "s-old" });
    files.set(draft, "{ 坏 JSON");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await beginSession(2_222);
      const archive = "/appdata/recovery/main/crashed-1111.json";
      const archived = JSON.parse(files.get(archive)!);
      expect(archived.draftsEnumerated).toBe(false);
      expect(archived.fullyHandled).toBe(false);
      expectWarnMessage(warn, "草稿读取/解析失败");

      warn.mockClear();
      await cleanupExpiredDrafts(NOW);
      expect(files.has(archive)).toBe(true);
      expect(files.has(draft)).toBe(true);
      // 归档 fullyHandled 为 false 未进回收分支；告警来自 cleanupExpiredDrafts 开头重读损坏草稿
      expectWarnMessage(warn, "草稿读取/解析失败");
    } finally {
      warn.mockRestore();
    }
  });

  it("部分枚举失败（1 份可读 / 1 份读失败）→ 处理完可读份后 fullyHandled 仍为 false 且超期不回收账本", async () => {
    files.set(
      SESSION,
      JSON.stringify({
        version: 1,
        sessionId: "s-partial",
        startedAt: OLD - 10,
        cleanExit: false,
      }),
    );
    const aDraftFile = seedDraft("/w/a.md", {
      content: "可读草稿",
      updatedAt: OLD,
      sessionId: "s-partial",
    });
    const bDraftFile = seedDraft("/w/b.md", {
      content: "暂时锁住的草稿",
      updatedAt: OLD,
      sessionId: "s-partial",
    });

    // 仅在首次读取 b.md 草稿时模拟瞬时文件锁失败，之后恢复可读
    let lockBOnce = true;
    __setRecoveryIo({
      appDataDir: async () => "/appdata",
      readTextFile: async (path) => {
        if (lockBOnce && path === bDraftFile) {
          lockBOnce = false;
          throw new Error("EBUSY: 瞬时文件锁");
        }
        const v = files.get(path);
        if (v === undefined) throw new Error("not found");
        return v;
      },
      writeTextFile: async (path, content) => {
        files.set(path, content);
      },
      listDir: async (path) => {
        const prefix = path.endsWith("/") ? path : `${path}/`;
        const names = new Set<string>();
        for (const key of files.keys()) {
          if (key.startsWith(prefix)) names.add(key.slice(prefix.length));
        }
        return [...names].map((name) => ({
          name,
          isDir: false,
          mtimeUs: fileMtimeUs.get(`${prefix}${name}`),
        }));
      },
      deletePath: async (path) => {
        files.delete(path);
      },
    });

    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await beginSession(OLD);
      const archive = `/appdata/recovery/main/crashed-${OLD - 10}.json`;
      const archivedAfterBegin = JSON.parse(files.get(archive)!);
      expect(archivedAfterBegin.draftPaths).toEqual(["/w/a.md"]);
      expect(archivedAfterBegin.draftsEnumerated).toBe(false);
      expect(archivedAfterBegin.fullyHandled).toBe(false);
      expectWarnMessage(warn, "草稿读取/解析失败");

      // 用户随后只丢弃并标记处理完归档已知的那份 /w/a.md
      const aDraft = (await listDrafts()).find((d) => d.tabPath === "/w/a.md")!;
      expect(aDraft).toBeTruthy();
      await discardDrafts([aDraft]);
      await markDraftsHandled([aDraft]);

      const archivedAfterHandled = JSON.parse(files.get(archive)!);
      expect(archivedAfterHandled.handledDraftIds).toEqual(["/w/a.md"]);
      // 归档时漏掉过 b.md：绝不能把 fullyHandled 改成 true
      expect(archivedAfterHandled.fullyHandled).toBe(false);

      // 超 7 天后清理：a.md 已删，b.md 仍在磁盘，归档账本必须保留
      await cleanupExpiredDrafts(NOW);
      expect(files.has(aDraftFile)).toBe(false);
      expect(files.has(bDraftFile)).toBe(true);
      expect(files.has(archive)).toBe(true);
    } finally {
      warn.mockRestore();
    }
  });

  it("draftPaths 非空但 draftsEnumerated=false 的归档，即使 fullyHandled=true 且草稿已不在磁盘也不回收", async () => {
    const archive = crashed("crashed-partial-enum.json", {
      sessionId: "s-partial-flag",
      draftPaths: ["/w/a.md"],
      handledDraftIds: ["/w/a.md"],
      draftsEnumerated: false,
      fullyHandled: true,
    });

    await cleanupExpiredDrafts(NOW);

    expect(files.has(archive)).toBe(true);
  });

  it("缺 sessionId 的旧草稿仍可恢复与丢弃，但归档写出 draftsEnumerated=false 且超期不误删草稿与账本", async () => {
    const prevMarker = { version: 1, sessionId: "s-old", startedAt: OLD - 10, cleanExit: false };
    files.set(SESSION, JSON.stringify(prevMarker));
    const draftMissing = draftFile("/w/legacy-no-session.md");
    files.set(
      draftMissing,
      JSON.stringify({
        version: 1,
        draftId: "legacy-x",
        tabPath: "/w/legacy-no-session.md",
        content: "旧版未保存正文",
        updatedAt: OLD,
      }),
    );
    const draftEmpty = draftFile("/w/legacy-empty-session.md");
    files.set(
      draftEmpty,
      JSON.stringify({
        version: 1,
        draftId: "legacy-y",
        sessionId: "",
        tabPath: "/w/legacy-empty-session.md",
        content: "空会话旧正文",
        updatedAt: OLD - 1,
      }),
    );

    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      // (a) listDrafts 与 findRecoverableDrafts 仍可返回正文供恢复或手动丢弃
      const listed = await listDrafts();
      expect(listed).toHaveLength(2);
      expect(listed[0]).toMatchObject({
        tabPath: "/w/legacy-no-session.md",
        content: "旧版未保存正文",
        sessionId: "",
      });
      expect(listed[1]).toMatchObject({
        tabPath: "/w/legacy-empty-session.md",
        content: "空会话旧正文",
        sessionId: "",
      });
      const recoverable = await findRecoverableDrafts(prevMarker);
      expect(recoverable).toHaveLength(2);
      expect(recoverable.map((d) => d.content)).toEqual(["旧版未保存正文", "空会话旧正文"]);
      expectWarnMessage(warn, "缺少 sessionId");

      // 「仍可恢复」要落到真实恢复链路，而不只是能列出来
      const restored = await applyRecovery(recoverable);
      expect(restored.restored).toBe(2);
      expect(useWorkspace.getState().openTabs.map((t) => t.content)).toEqual([
        "旧版未保存正文",
        "空会话旧正文",
      ]);
      // 恢复不消费副本
      expect(files.has(draftMissing)).toBe(true);
      expect(files.has(draftEmpty)).toBe(true);
      useWorkspace.setState({ openTabs: [], activeTabPath: null, dirty: false } as never);

      // (b) beginSession 写出的归档 draftsEnumerated=false, fullyHandled=false 且带告警
      warn.mockClear();
      await beginSession(OLD);
      const archive = `/appdata/recovery/main/crashed-${OLD - 10}.json`;
      const archived = JSON.parse(files.get(archive)!);
      expect(archived.draftsEnumerated).toBe(false);
      expect(archived.fullyHandled).toBe(false);
      expectWarnMessage(warn, "缺少 sessionId");

      // (c) 超 7 天后 cleanupExpiredDrafts 既不误删旧草稿也不回收归档
      warn.mockClear();
      await cleanupExpiredDrafts(NOW);
      expect(files.has(draftMissing)).toBe(true);
      expect(files.has(draftEmpty)).toBe(true);
      expect(files.has(archive)).toBe(true);
      expectWarnMessage(warn, "缺少 sessionId");

      // 用户通过面板/恢复弹窗手动丢弃时仍可真实删掉该旧草稿
      await expect(discardDrafts(listed)).resolves.toBe(2);
      expect(files.has(draftMissing)).toBe(false);
      expect(files.has(draftEmpty)).toBe(false);
    } finally {
      warn.mockRestore();
    }
  });

  it("仅缺 content 或 tabPath 的损坏草稿才会被跳过、告警并标 draftsEnumerated=false", async () => {
    files.set(
      SESSION,
      JSON.stringify({ version: 1, sessionId: "s-old", startedAt: OLD - 10, cleanExit: false }),
    );
    files.set(
      draftFile("/w/missing-content.md"),
      JSON.stringify({
        version: 1,
        draftId: "broken-1",
        sessionId: "s-old",
        tabPath: "/w/missing-content.md",
        updatedAt: OLD,
      }),
    );
    files.set(
      draftFile("/w/missing-tabpath.md"),
      JSON.stringify({
        version: 1,
        draftId: "broken-2",
        sessionId: "s-old",
        content: "有正文但没有路径",
        updatedAt: OLD,
      }),
    );

    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(await listDrafts()).toEqual([]);
      // 两条都要各自告警：缺 content 与缺 tabPath 是同一分支的两种输入
      expect(
        warn.mock.calls.filter((args) => String(args[0]).includes("缺少正文或路径")),
      ).toHaveLength(2);

      warn.mockClear();
      await beginSession(OLD);
      const archive = `/appdata/recovery/main/crashed-${OLD - 10}.json`;
      const archived = JSON.parse(files.get(archive)!);
      expect(archived.draftsEnumerated).toBe(false);
      expect(archived.fullyHandled).toBe(false);
      expectWarnMessage(warn, "缺少正文或路径");
    } finally {
      warn.mockRestore();
    }
  });

  it("面板丢弃缺 sessionId 的草稿：discardDrafts + markDraftsHandled 组合真的删文件且不写坏账本", async () => {
    // 与 SettingsPanel 的 onDiscard 一致：先 discardDrafts 再 markDraftsHandled
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const archive = crashed("crashed-other-session.json", {
      sessionId: "s-other",
      draftPaths: ["/w/keep.md"],
      handledDraftIds: [],
      fullyHandled: false,
      draftsEnumerated: true,
    });
    const archiveBefore = files.get(archive)!;
    const legacy = draftFile("/w/legacy-panel.md");
    files.set(
      legacy,
      JSON.stringify({
        version: 1,
        draftId: "legacy-panel",
        tabPath: "/w/legacy-panel.md",
        content: "面板里丢弃的旧草稿",
        updatedAt: OLD,
      }),
    );

    const selected = await listDrafts();
    expect(selected).toHaveLength(1);
    expect(selected[0].sessionId).toBe("");

    try {
      await expect(discardDrafts(selected)).resolves.toBe(1);
      await expect(markDraftsHandled(selected)).resolves.toBeUndefined();

      // 文件真的删掉了；空 sessionId 无从归属，不能把别人的归档写坏
      expect(files.has(legacy)).toBe(false);
      expect(files.get(archive)).toBe(archiveBefore);
      expect(await listDrafts()).toEqual([]);
    } finally {
      warn.mockRestore();
    }
  });

  it("坏归档不会静默：损坏 JSON 与缺 sessionId 的归档各留一条告警且不抛错", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const corrupt = "/appdata/recovery/main/crashed-corrupt.json";
    const noSession = "/appdata/recovery/main/crashed-no-session.json";
    files.set(corrupt, "{ 半截 JSON");
    files.set(noSession, JSON.stringify({ version: 1, draftPaths: [], fullyHandled: true }));

    try {
      await expect(cleanupExpiredDrafts(NOW)).resolves.toBe(0);
      expectWarnMessage(warn, "归档读取/解析失败");
      expectWarnMessage(warn, "归档缺少 sessionId");
      // 读不懂的归档一律保留，不能因为解析失败就当成「没有账本」删掉
      expect(files.has(corrupt)).toBe(true);
      expect(files.has(noSession)).toBe(true);
    } finally {
      warn.mockRestore();
    }
  });

  it("归档 draftPaths 非数组（配合 fullyHandled=true, draftsEnumerated=true）时不抛错、告警且不回收", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const archiveNull = crashed("crashed-non-array-null.json", {
      draftPaths: null as unknown as string[],
      fullyHandled: true,
      draftsEnumerated: true,
    });
    const archiveObj = crashed("crashed-non-array-obj.json", {
      draftPaths: { bad: 1 } as unknown as string[],
      fullyHandled: true,
      draftsEnumerated: true,
    });

    try {
      await expect(cleanupExpiredDrafts(NOW)).resolves.toBe(0);
      expect(files.has(archiveNull)).toBe(true);
      expect(files.has(archiveObj)).toBe(true);
      expectWarnMessage(warn, "draftPaths 非数组");
      expect(
        warn.mock.calls.filter((args) => String(args[0]).includes("draftPaths 非数组")),
      ).toHaveLength(2);
    } finally {
      warn.mockRestore();
    }
  });

  it("归档 draftPaths 含非字符串元素（[null] / [123]）时不抛错、告警且不回收", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const archiveNull = crashed("crashed-elem-null.json", {
      draftPaths: [null] as unknown as string[],
      handledDraftIds: [],
      fullyHandled: true,
      draftsEnumerated: true,
    });
    const archiveNum = crashed("crashed-elem-num.json", {
      draftPaths: [123] as unknown as string[],
      handledDraftIds: [],
      fullyHandled: true,
      draftsEnumerated: true,
    });

    try {
      await expect(cleanupExpiredDrafts(NOW)).resolves.toBe(0);
      expect(files.has(archiveNull)).toBe(true);
      expect(files.has(archiveNum)).toBe(true);
      expectWarnMessage(warn, "无法映射为文件名");
      expect(
        warn.mock.calls.filter((args) => String(args[0]).includes("无法映射为文件名")),
      ).toHaveLength(2);
    } finally {
      warn.mockRestore();
    }
  });

  it("默认 IO（defaultIo.listDir）必须把 listDirFiles 的 mtimeUs 透传给旧归档判龄删除", async () => {
    const archive = "/appdata/recovery/main/crashed-default-io.json";
    const archiveBody = JSON.stringify({
      version: 1,
      sessionId: "s-default-io",
      windowLabel: "main",
      startedAt: OLD,
      archivedAt: 0,
      cleanExit: false,
      draftPaths: [],
      handledDraftIds: [],
      fullyHandled: true,
      draftsEnumerated: true,
    });
    listDirFilesMock.mockImplementation(async (dir: string) => {
      if (dir === "/appdata/recovery/main") {
        return [
          {
            name: "crashed-default-io.json",
            isDir: false,
            size: archiveBody.length,
            mtimeUs: OLD * 1000,
          },
        ];
      }
      return [];
    });
    readRecoveryFileMock.mockImplementation(async (path: string) => {
      if (path === archive) return archiveBody;
      throw new Error("not found");
    });

    __setRecoveryIo(null);
    try {
      await expect(cleanupExpiredDrafts(NOW)).resolves.toBe(0);
      expect(deletePathMock).toHaveBeenCalledTimes(1);
      expect(deletePathMock).toHaveBeenCalledWith(archive);
      // 恢复区读取必须走专用通道：草稿正文 10MB + 信封会超过文档通道的 10MB 护栏
      expect(readRecoveryFileMock).toHaveBeenCalled();
      expect(readTextFileMock).not.toHaveBeenCalled();
    } finally {
      __setRecoveryIo(null);
    }
  });

  it("默认 IO：孤儿 temp 扫描 / 隐私清理要求 includeTemps=true，普通草稿枚举为 false", async () => {
    const tempName = ".old.json.tmp.123";
    const tempFile = `${DRAFTS}/${tempName}`;
    listDirFilesMock.mockResolvedValue([]);
    __setRecoveryIo(null);
    try {
      // 普通草稿枚举：临时文件必须被过滤，否则会被当成草稿解析
      await listDrafts();
      expect(listDirFilesMock).toHaveBeenCalledWith(DRAFTS, false);

      // 孤儿 temp 扫描：显式要求列出临时文件，并按 mtime 删掉超 TTL 的
      listDirFilesMock.mockClear();
      deletePathMock.mockClear();
      listDirFilesMock.mockImplementation(async (dir: string) =>
        dir === DRAFTS
          ? [
              {
                name: tempName,
                isDir: false,
                size: 4,
                mtimeUs: (NOW - DRAFT_TTL_MS - 1_000) * 1000,
              },
            ]
          : [],
      );
      await expect(cleanupOrphanTemps(NOW)).resolves.toBe(1);
      expect(listDirFilesMock).toHaveBeenCalledWith(DRAFTS, true);
      expect(deletePathMock).toHaveBeenCalledWith(tempFile);

      // 隐私清理：临时文件里同样是正文，必须一并列出并删除
      listDirFilesMock.mockClear();
      deletePathMock.mockClear();
      setDraftWritesEnabled(false);
      listDirFilesMock.mockImplementation(async (dir: string) =>
        dir === DRAFTS
          ? [{ name: tempName, isDir: false, size: 4, mtimeUs: NOW * 1000 }]
          : [],
      );
      await purgeWindowDrafts();
      expect(listDirFilesMock).toHaveBeenCalledWith(DRAFTS, true);
      expect(deletePathMock).toHaveBeenCalledWith(tempFile);
    } finally {
      setDraftWritesEnabled(true);
      __setRecoveryIo(null);
    }
  });
});

describe("#409 桌面总量配额（32MB / 按最近写入时间 LRU）", () => {
  function archive(name: string, sessionId: string, handled: string[]): void {
    files.set(
      `/appdata/recovery/main/${name}`,
      JSON.stringify({
        version: 1,
        sessionId,
        windowLabel: "main",
        startedAt: 1_000,
        archivedAt: 1_000,
        cleanExit: false,
        draftPaths: handled,
        handledDraftIds: handled,
        fullyHandled: true,
        draftsEnumerated: true,
      }),
    );
  }

  function bytesOf(tabPath: string): number {
    return new TextEncoder().encode(files.get(draftFile(tabPath))!).length;
  }

  /** 写入侧（draft-journal）的 io 也落到同一份内存文件表：饱和态断言要能真的拦写 */
  function installJournalIoOnFiles(): void {
    __setJournalIo({
      writeTextFile: async (path, content) => {
        files.set(path, content);
      },
      appDataDir: async () => "/appdata",
      removeFile: async (path) => {
        files.delete(path);
      },
    });
  }

  /** 用一份「统计读取次数」的 io 覆盖默认实现（配额检查不该读正文） */
  function installCountingIo(): { reads: number } {
    const state = { reads: 0 };
    __setRecoveryIo({
      appDataDir: async () => "/appdata",
      readTextFile: async (path) => {
        state.reads += 1;
        const value = files.get(path);
        if (value === undefined) throw new Error("not found");
        return value;
      },
      writeTextFile: async (path, content) => {
        files.set(path, content);
      },
      listDir: async (path) => {
        const prefix = path.endsWith("/") ? path : `${path}/`;
        return [...files.keys()]
          .filter((key) => key.startsWith(prefix))
          .map((key) => ({
            name: key.slice(prefix.length),
            isDir: false,
            size: new TextEncoder().encode(files.get(key) ?? "").length,
          }));
      },
      deletePath: async (path) => {
        files.delete(path);
      },
    });
    return state;
  }

  it("总量超过上限：按最近写入时间淘汰最久未动的已处理副本，只删到回到上限内", async () => {
    archive("crashed-1000.json", "s-old", ["/w/a.md", "/w/b.md"]);
    seedDraft("/w/a.md", { sessionId: "s-old", content: "a".repeat(600), updatedAt: 100 });
    seedDraft("/w/b.md", { sessionId: "s-old", content: "b".repeat(600), updatedAt: 200 });
    // 只超 1 字节：删掉最老的一份就应该收手
    __setDraftTotalBytes(bytesOf("/w/a.md") + bytesOf("/w/b.md") - 1);

    expect(await enforceDraftQuota()).toBe(1);
    expect(files.has(draftFile("/w/a.md"))).toBe(false);
    expect(files.has(draftFile("/w/b.md"))).toBe(true);
    // 淘汰后回到上限内：不能误置饱和态，否则新文档会被无故停止建副本
    expect(__draftQuotaSaturated()).toBe(false);
  });

  it("总量恰好等于上限：一份都不删，且不读正文（边界判据 + 早返回）", async () => {
    archive("crashed-1000.json", "s-old", ["/w/a.md", "/w/b.md"]);
    seedDraft("/w/a.md", { sessionId: "s-old", content: "a".repeat(600), updatedAt: 100 });
    seedDraft("/w/b.md", { sessionId: "s-old", content: "b".repeat(600), updatedAt: 200 });
    __setDraftTotalBytes(bytesOf("/w/a.md") + bytesOf("/w/b.md"));
    const counter = installCountingIo();

    expect(await enforceDraftQuota()).toBe(0);
    expect(files.has(draftFile("/w/a.md"))).toBe(true);
    expect(files.has(draftFile("/w/b.md"))).toBe(true);
    // 上界判据若写成 `total < limit`，这里会先读草稿再逐条判，reads 立刻不为 0
    expect(counter.reads).toBe(0);
  });

  it("三份候选：删到刚好等于上限即停，不多删一份", async () => {
    archive("crashed-1000.json", "s-old", ["/w/a.md", "/w/b.md", "/w/c.md"]);
    seedDraft("/w/a.md", { sessionId: "s-old", content: "a".repeat(400), updatedAt: 100 });
    seedDraft("/w/b.md", { sessionId: "s-old", content: "b".repeat(400), updatedAt: 200 });
    seedDraft("/w/c.md", { sessionId: "s-old", content: "c".repeat(400), updatedAt: 300 });
    // 删掉最老的一份后总量恰好等于上限（a 与 b/c 等长）
    __setDraftTotalBytes(bytesOf("/w/b.md") + bytesOf("/w/c.md"));

    expect(await enforceDraftQuota()).toBe(1);
    expect(files.has(draftFile("/w/a.md"))).toBe(false);
    expect(files.has(draftFile("/w/b.md"))).toBe(true);
    expect(files.has(draftFile("/w/c.md"))).toBe(true);
  });

  it("多窗口：总量按所有 label 求和，旧窗口的已处理副本也在预算内", async () => {
    // main 窗口：a（较新）
    seedDraft("/w/a.md", { sessionId: "s-main", content: "a".repeat(600), updatedAt: 200 });
    archive("crashed-1000.json", "s-main", ["/w/a.md"]);

    // 另一个窗口（label=other）：b（较旧），归档也在它自己的目录下
    const bKey = draftFile("/w/b.md").split("/").pop()!;
    const bFile = `/appdata/recovery/other/drafts/${bKey}`;
    const bPayload = JSON.stringify({
      version: 1,
      draftId: bKey,
      sessionId: "s-other",
      tabPath: "/w/b.md",
      isUntitled: false,
      title: "b.md",
      content: "b".repeat(600),
      pinned: false,
      updatedAt: 100,
    });
    files.set(bFile, bPayload);
    files.set(
      "/appdata/recovery/other/crashed-2000.json",
      JSON.stringify({
        version: 1,
        sessionId: "s-other",
        windowLabel: "other",
        startedAt: 2_000,
        archivedAt: 2_000,
        cleanExit: false,
        draftPaths: ["/w/b.md"],
        handledDraftIds: ["/w/b.md"],
        fullyHandled: true,
        draftsEnumerated: true,
      }),
    );

    // 只算当前窗口时 600 ≤ 上限，一份都不会删；跨窗口求和后超 1 字节
    const bBytes = new TextEncoder().encode(bPayload).length;
    __setDraftTotalBytes(bytesOf("/w/a.md") + bBytes - 1);

    expect(await enforceDraftQuota()).toBe(1);
    // 更旧的 other 窗口副本被淘汰；main 那份留下
    expect(files.has(bFile)).toBe(false);
    expect(files.has(draftFile("/w/a.md"))).toBe(true);
  });

  it("按 updatedAt 判先后：写入更早的副本先被淘汰", async () => {
    archive("crashed-1000.json", "s-old", ["/w/a.md", "/w/b.md"]);
    seedDraft("/w/a.md", { sessionId: "s-old", content: "a".repeat(600), updatedAt: 100 });
    seedDraft("/w/b.md", { sessionId: "s-old", content: "b".repeat(600), updatedAt: 300 });
    __setDraftTotalBytes(bytesOf("/w/a.md") + bytesOf("/w/b.md") - 1);

    expect(await enforceDraftQuota()).toBe(1);
    expect(files.has(draftFile("/w/a.md"))).toBe(false);
    expect(files.has(draftFile("/w/b.md"))).toBe(true);
  });

  it("白名单：本次会话 / 未 handled / pinned / 无归档，一律不淘汰", async () => {
    // pinned 必须同时满足「已 handled」才可能进候选，否则它只是被 handled 过滤挡住，
    // 删掉 pinned 白名单也不会红
    archive("crashed-1000.json", "s-old", ["/w/handled.md", "/w/pinned.md"]);
    // 当前会话：即使归档里也列了它，也不能删
    archive("crashed-2000.json", currentSessionId(), ["/w/current.md"]);
    seedDraft("/w/handled.md", { sessionId: "s-old", content: "h".repeat(400), updatedAt: 1 });
    seedDraft("/w/current.md", { sessionId: currentSessionId(), content: "c".repeat(400) });
    seedDraft("/w/unhandled.md", { sessionId: "s-old", content: "u".repeat(400) });
    seedDraft("/w/pinned.md", {
      sessionId: "s-old",
      content: "p".repeat(400),
      pinned: true,
    });
    seedDraft("/w/orphan.md", { sessionId: "s-ghost", content: "o".repeat(400) });
    __setDraftTotalBytes(1); // 总量远超上限，但候选只有 /w/handled.md

    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(await enforceDraftQuota()).toBe(1);
      // 本次会话那条必须在候选过滤就被拦住；若走到删除前复核，会打出「已被重写」
      expect(warn.mock.calls.some((c) => String(c[0]).includes("已被重写"))).toBe(false);
    } finally {
      warn.mockRestore();
    }
    expect(files.has(draftFile("/w/handled.md"))).toBe(false);
    for (const keep of ["/w/current.md", "/w/unhandled.md", "/w/pinned.md", "/w/orphan.md"]) {
      expect(files.has(draftFile(keep))).toBe(true);
    }
  });

  it("枚举不完整（有草稿缺 sessionId）时整轮跳过，不凭残数据淘汰", async () => {
    archive("crashed-1000.json", "s-old", ["/w/a.md"]);
    seedDraft("/w/a.md", { sessionId: "s-old", content: "a".repeat(600), updatedAt: 1 });
    // 缺 sessionId → 本次枚举不可信
    files.set(
      draftFile("/w/legacy.md"),
      JSON.stringify({
        version: 1,
        draftId: "legacy",
        tabPath: "/w/legacy.md",
        content: "l".repeat(600),
        updatedAt: 1,
      }),
    );
    __setDraftTotalBytes(1);

    expect(await enforceDraftQuota()).toBe(0);
    expect(files.has(draftFile("/w/a.md"))).toBe(true);
  });

  it("删除失败不抛错、保留副本并告警，其它副本照常处理", async () => {
    archive("crashed-1000.json", "s-old", ["/w/a.md", "/w/b.md"]);
    seedDraft("/w/a.md", { sessionId: "s-old", content: "a".repeat(600), updatedAt: 100 });
    seedDraft("/w/b.md", { sessionId: "s-old", content: "b".repeat(600), updatedAt: 200 });
    __setDraftTotalBytes(bytesOf("/w/a.md") + bytesOf("/w/b.md") - 1);
    failDeleteOnlyPrefix = draftFile("/w/a.md");

    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(await enforceDraftQuota()).toBe(1);
      // 最老的那份删不掉 → 继续删下一份，而不是整轮失败
      expect(files.has(draftFile("/w/a.md"))).toBe(true);
      expect(files.has(draftFile("/w/b.md"))).toBe(false);
      expect(warn.mock.calls.some((c) => String(c[0]).includes("草稿淘汰失败"))).toBe(true);
    } finally {
      warn.mockRestore();
    }
  });

  it("没超上限时只列两次目录（恢复区根 + 草稿目录），不读任何草稿正文", async () => {
    archive("crashed-1000.json", "s-old", ["/w/a.md"]);
    seedDraft("/w/a.md", { sessionId: "s-old", content: "a".repeat(10), updatedAt: 1 });

    // 用 io 调用次数判断：没超上限就只该列两次目录（恢复区根 + 当前 label 的
    // drafts/），且不逐条读正文
    let reads = 0;
    let listDirCalls = 0;
    __setRecoveryIo({
      appDataDir: async () => "/appdata",
      readTextFile: async (path) => {
        reads += 1;
        return files.get(path) ?? "";
      },
      writeTextFile: async (path, content) => {
        files.set(path, content);
      },
      listDir: async (path) => {
        listDirCalls += 1;
        const prefix = path.endsWith("/") ? path : `${path}/`;
        return [...files.keys()]
          .filter((k) => k.startsWith(prefix))
          .map((k) => ({
            name: k.slice(prefix.length),
            isDir: false,
            size: new TextEncoder().encode(files.get(k) ?? "").length,
          }));
      },
      deletePath: async (path) => {
        files.delete(path);
      },
    });

    expect(await enforceDraftQuota()).toBe(0);
    // 恢复区根 + 当前窗口的 drafts：两个窗口时也只多一次根目录列取
    expect(listDirCalls).toBe(2);
    expect(reads).toBe(0);
  });

  it("候选在快照之后被本次会话重写成同名文件：不删（跨会话共用文件名）", async () => {
    archive("crashed-1000.json", "s-old", ["/w/a.md"]);
    seedDraft("/w/a.md", { sessionId: "s-old", content: "a".repeat(600), updatedAt: 1 });
    __setDraftTotalBytes(1);

    const current = currentSessionId();
    let rewrote = false;
    const list = async (path: string) => {
      const prefix = path.endsWith("/") ? path : `${path}/`;
      return [...files.keys()]
        .filter((key) => key.startsWith(prefix))
        .map((key) => ({
          name: key.slice(prefix.length),
          isDir: false,
          size: new TextEncoder().encode(files.get(key) ?? "").length,
        }));
    };
    __setRecoveryIo({
      appDataDir: async () => "/appdata",
      readTextFile: async (path) => {
        // 归档读取在候选快照之后、删除之前：此刻防抖写把同名草稿换成当前会话的新副本
        if (!rewrote && path.includes("crashed-")) {
          rewrote = true;
          files.set(
            draftFile("/w/a.md"),
            JSON.stringify({
              version: 1,
              draftId: "rewritten",
              sessionId: current,
              tabPath: "/w/a.md",
              isUntitled: false,
              title: "a.md",
              content: "新内容",
              pinned: false,
              updatedAt: 9_000,
            }),
          );
        }
        const value = files.get(path);
        if (value === undefined) throw new Error("not found");
        return value;
      },
      writeTextFile: async (path, content) => {
        files.set(path, content);
      },
      listDir: list,
      deletePath: async (path) => {
        files.delete(path);
      },
    });

    expect(await enforceDraftQuota()).toBe(0);
    expect(files.has(draftFile("/w/a.md"))).toBe(true);
  });

  it("某条草稿缺 size：该条既不计入总量也不算候选，不会因为「删了不减总量」多删", async () => {
    archive("crashed-1000.json", "s-old", ["/w/a.md", "/w/b.md"]);
    // 缺 size 的那条排更老：兜成 0 时它会先被删（总量不减）→ 再删 a，多删一份
    seedDraft("/w/a.md", { sessionId: "s-old", content: "a".repeat(600), updatedAt: 2 });
    seedDraft("/w/b.md", { sessionId: "s-old", content: "b".repeat(600), updatedAt: 1 });
    __setDraftTotalBytes(300); // 只有 a 计入总量时才会超
    const noSizeKey = `${draftFile("/w/b.md").split("/").pop()}`;
    __setRecoveryIo({
      appDataDir: async () => "/appdata",
      readTextFile: async (path) => files.get(path) ?? "",
      writeTextFile: async (path, content) => {
        files.set(path, content);
      },
      listDir: async (path) => {
        const prefix = path.endsWith("/") ? path : `${path}/`;
        return [...files.keys()]
          .filter((key) => key.startsWith(prefix))
          .map((key) => {
            const name = key.slice(prefix.length);
            // b 的 size 缺失：兜成 0 会让它成为「删了却不减总量」的候选，进而多删 a
            return name === noSizeKey
              ? { name, isDir: false }
              : { name, isDir: false, size: new TextEncoder().encode(files.get(key) ?? "").length };
          });
      },
      deletePath: async (path) => {
        files.delete(path);
      },
    });

    expect(await enforceDraftQuota()).toBe(1);
    expect(files.has(draftFile("/w/a.md"))).toBe(false);
    expect(files.has(draftFile("/w/b.md"))).toBe(true);
  });

  it("候选被**别的窗口**重写：按快照会话比对，一律不删（不是只比本窗口 sessionId）", async () => {
    archive("crashed-1000.json", "s-old", ["/w/a.md"]);
    seedDraft("/w/a.md", { sessionId: "s-old", content: "a".repeat(600), updatedAt: 1 });
    __setDraftTotalBytes(1);

    let rewrote = false;
    __setRecoveryIo({
      appDataDir: async () => "/appdata",
      readTextFile: async (path) => {
        // 归档读取发生在候选快照之后、删除之前：此刻另一个窗口把同名草稿写成它的活副本
        if (!rewrote && path.includes("crashed-")) {
          rewrote = true;
          files.set(
            draftFile("/w/a.md"),
            JSON.stringify({
              version: 1,
              draftId: "rewritten",
              sessionId: "s-other-window",
              tabPath: "/w/a.md",
              isUntitled: false,
              title: "a.md",
              content: "别的窗口正在编辑",
              pinned: false,
              updatedAt: 9_000,
            }),
          );
        }
        const value = files.get(path);
        if (value === undefined) throw new Error("not found");
        return value;
      },
      writeTextFile: async (path, content) => {
        files.set(path, content);
      },
      listDir: async (path) => {
        const prefix = path.endsWith("/") ? path : `${path}/`;
        const dirs = new Set<string>();
        const names = new Set<string>();
        for (const key of files.keys()) {
          if (!key.startsWith(prefix)) continue;
          const rest = key.slice(prefix.length);
          const slash = rest.indexOf("/");
          if (slash === -1) names.add(rest);
          else dirs.add(rest.slice(0, slash));
        }
        return [
          ...[...dirs].map((name) => ({ name, isDir: true, size: 0 })),
          ...[...names].map((name) => ({
            name,
            isDir: false,
            size: new TextEncoder().encode(files.get(`${prefix}${name}`) ?? "").length,
          })),
        ];
      },
      deletePath: async (path) => {
        files.delete(path);
      },
    });

    expect(await enforceDraftQuota()).toBe(0);
    expect(files.has(draftFile("/w/a.md"))).toBe(true);
  });

  it("某个窗口枚举不完整时它的字节不再占预算：别的窗口不会因此被多删", async () => {
    // main：a 可枚举、可淘汰
    archive("crashed-1000.json", "s-old", ["/w/a.md"]);
    seedDraft("/w/a.md", { sessionId: "s-old", content: "a".repeat(600), updatedAt: 1 });

    // other：一条旧版草稿（缺 sessionId）→ 该窗口枚举不完整、没有候选
    const legacyKey = draftFile("/w/legacy.md").split("/").pop()!;
    files.set(
      `/appdata/recovery/other/drafts/${legacyKey}`,
      JSON.stringify({
        version: 1,
        draftId: "legacy",
        tabPath: "/w/legacy.md",
        content: "l".repeat(600),
        updatedAt: 1,
      }),
    );
    // 上限刚好容得下 main 那份：other 的字节若仍占预算，a 就会被删掉
    __setDraftTotalBytes(bytesOf("/w/a.md") + 1);

    expect(await enforceDraftQuota()).toBe(0);
    expect(files.has(draftFile("/w/a.md"))).toBe(true);
  });

  it("淘汰后总量仍超上限（候选删不掉）：置饱和态，新文档停止新增", async () => {
    installJournalIoOnFiles();
    __setNoticeSink(() => {});
    archive("crashed-1000.json", "s-old", ["/w/old.md"]);
    seedDraft("/w/old.md", { sessionId: "s-old", content: "o".repeat(600), updatedAt: 1 });
    // 当前会话的副本不可淘汰；上限 = current 字节 + 1 → 删掉 old 才回到上限内，
    // 删不掉则必然超出（饱和断言才真正证明「删除失败把总量留在上限外」）
    expect(
      await writeDraftNow({ path: "/w/current.md", isUntitled: false, content: "c".repeat(600) }),
    ).toBe(true);
    __setDraftTotalBytes(bytesOf("/w/current.md") + 1);
    failDeleteOnlyPrefix = draftFile("/w/old.md");

    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(await enforceDraftQuota()).toBe(0);
    } finally {
      warn.mockRestore();
    }
    // 删不掉候选 → 总量仍超上限 → 饱和
    expect(files.has(draftFile("/w/old.md"))).toBe(true);
    expect(__draftQuotaSaturated()).toBe(true);

    expect(await writeDraftNow({ path: "/w/new.md", isUntitled: false, content: "n" })).toBe(false);
    expect(files.has(draftFile("/w/new.md"))).toBe(false);
  });

  it("总量回到上限内：下一轮配额检查解除饱和态", async () => {
    const draft = seedDraft("/w/current.md", {
      sessionId: currentSessionId(),
      content: "c".repeat(600),
    });
    __setDraftTotalBytes(1);
    expect(await enforceDraftQuota()).toBe(0);
    expect(__draftQuotaSaturated()).toBe(true);

    // 用户保存后副本被清掉（不能靠改上限来解除：`__setDraftTotalBytes` 会重置判定）
    files.delete(draft);
    expect(await enforceDraftQuota()).toBe(0);
    expect(__draftQuotaSaturated()).toBe(false);
  });

  it("other 窗口枚举不完整：其已知字节仍计入饱和判据，首次检查即饱和（淘汰预算侧由跨窗口用例覆盖）", async () => {
    installJournalIoOnFiles();
    __setNoticeSink(() => {});
    // other 窗口一条缺 sessionId 的旧草稿：字节已知（首轮 size），但无法归属会话
    const legacyKey = draftFileKey("/w/legacy.md");
    files.set(
      `/appdata/recovery/other/drafts/${legacyKey}.json`,
      JSON.stringify({
        version: 1,
        draftId: "legacy",
        tabPath: "/w/legacy.md",
        content: "l".repeat(1_500),
        updatedAt: 1,
      }),
    );
    __setDraftTotalBytes(1_000); // 真实占用（legacy 字节）超过上限

    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(await enforceDraftQuota()).toBe(0);
    } finally {
      warn.mockRestore();
    }

    // 从未饱和过的进程也必须饱和：二轮扣掉的只是「淘汰预算」，盘上字节仍然超限
    expect(__draftQuotaSaturated()).toBe(true);
    expect(await writeDraftNow({ path: "/w/new.md", isUntitled: false, content: "x" })).toBe(false);
    expect(files.has(draftFile("/w/new.md"))).toBe(false);
  });

  it("窗口目录列不出来（字节完全未知）：不据此解除已饱和态", async () => {
    installJournalIoOnFiles();
    __setNoticeSink(() => {});
    __setDraftTotalBytes(1_000);
    expect(
      await writeDraftNow({ path: "/w/current.md", isUntitled: false, content: "a".repeat(900) }),
    ).toBe(true);
    // 本次会话副本不可淘汰且超限 → 饱和
    useWorkspace.setState({
      openTabs: [
        {
          path: "/w/current.md",
          content: "a".repeat(900),
          dirty: true,
          isUntitled: false,
          lastSavedAt: null,
          diskContent: "",
          diskStat: { mtimeUs: 1_000, size: 0 },
          cursorPos: null,
          scrollTop: null,
        },
      ],
    } as never);
    await flushAllDrafts({ durability: "sync" });
    expect(__draftQuotaSaturated()).toBe(true);

    // 用户保存：副本清掉；other 窗口存在，但它的 drafts 目录列不出来（字节完全未知）
    await clearDraft("/w/current.md");
    files.set(`/appdata/recovery/other/drafts/${draftFileKey("/w/x.md")}.json`, "{}");
    __setRecoveryIo({
      appDataDir: async () => "/appdata",
      readTextFile: async (path) => {
        const v = files.get(path);
        if (v === undefined) throw new Error("not found");
        return v;
      },
      writeTextFile: async (path, content) => {
        files.set(path, content);
      },
      listDir: async (path) => {
        if (path.endsWith("other/drafts")) throw new Error("EACCES: other 窗口目录不可读");
        const prefix = path.endsWith("/") ? path : `${path}/`;
        const dirs = new Set<string>();
        const names = new Set<string>();
        for (const key of files.keys()) {
          if (!key.startsWith(prefix)) continue;
          const rest = key.slice(prefix.length);
          const slash = rest.indexOf("/");
          if (slash === -1) names.add(rest);
          else dirs.add(rest.slice(0, slash));
        }
        return [
          ...[...dirs].map((name) => ({ name, isDir: true, size: 0 })),
          ...[...names].map((name) => ({
            name,
            isDir: false,
            size: new TextEncoder().encode(files.get(`${prefix}${name}`) ?? "").length,
          })),
        ];
      },
      deletePath: async (path) => {
        files.delete(path);
      },
    });

    // 首轮 total = 0（别的字节完全未知）→ 早返回；未知字节不能解除饱和
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(await enforceDraftQuota()).toBe(0);
    } finally {
      warn.mockRestore();
    }
    expect(__draftQuotaSaturated()).toBe(true);
    expect(await writeDraftNow({ path: "/w/new.md", isUntitled: false, content: "x" })).toBe(false);
  });
});
