// #365 草稿日志：写 / 清 / 退出 flush / 单条配额门禁 + 提示
//
// 这一层的失败模式都是「静默丢内容」，所以断言必须落在**写出去的文件内容**、
// **失败/超限时的健康度与写盘结果**上，而不是只看调用次数。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OpenTab } from "../../src/store/workspace";

const files = new Map<string, string>();
const writes: Array<{ path: string; options?: { durability?: string; createParents?: boolean } }> = [];
let failWrite = false;
let failRemove = false;

// #404：应用数据根由 `app_data_root` 命令解析（便携模式可能不是 Roaming），
// 这里按真实命令名应答；继续 mock `@tauri-apps/api/path` 会掩盖这条链路
vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => true,
  invoke: async (cmd: string) => (cmd === "app_data_root" ? "/appdata" : null),
}));

vi.mock("../../src/lib/fs", () => ({
  writeTextFile: vi.fn(async (path: string, content: string, options?: { durability?: string }) => {
    if (failWrite) throw new Error("disk full");
    files.set(path, content);
    writes.push({ path, options });
  }),
  // 会话标记现在走恢复区通道（`write_recovery_file`）：同一个内存文件表，便于断言
  writeRecoveryFile: vi.fn(async (path: string, content: string, durability?: string) => {
    if (failWrite) throw new Error("disk full");
    files.set(path, content);
    writes.push({ path, options: { durability } });
  }),
}));

import { writeTextFile } from "../../src/lib/fs";
import {
  __resetSession,
  __setDraftMaxBytes,
  __setDraftTotalBytes,
  __setJournalIo,
  __setNoticeSink,
  adoptDraft,
  clearDraft,
  keepDraftOnClose,
  currentSessionId,
  draftFileKey,
  __draftQuotaSaturated,
  lastDraftWriteOk,
  lastDraftWriteOutcome,
  scheduleDraft,
  writeDraftNow,
  DRAFT_DEBOUNCE_MS,
  DRAFT_MAX_BYTES,
} from "../../src/lib/draft-journal";
import {
  __resetJournalHealth,
  countDraftlessTabs,
  flushAllDrafts,
  journalHealth,
  markCleanExit,
  markUncleanExit,
} from "../../src/lib/exit-session";
import { __setRecoveryIo } from "../../src/lib/session-recovery";
import { useWorkspace } from "../../src/store/workspace";
import {
  __resetCursorCheckpoint,
  __setCursorIo,
  scheduleCursorCheckpoint,
} from "../../src/lib/cursor-checkpoint";

function tab(path: string, extra: Partial<OpenTab> = {}): OpenTab {
  return {
    path,
    content: "# 未保存内容",
    dirty: true,
    isUntitled: false,
    lastSavedAt: null,
    diskContent: "",
    diskStat: { mtimeUs: 1_000, size: 0 },
    cursorPos: null,
    scrollTop: null,
    ...extra,
  };
}

const DRAFT_DIR = "/appdata/recovery/main/drafts";

/** 同一份内存文件表上的 journal IO（重装一次 = 模拟一次进程重启，内存态清零） */
function makeIo() {
  return {
    writeTextFile: async (
      path: string,
      content: string,
      options?: { durability?: "sync" | "none"; createParents?: boolean },
    ) => {
      if (failWrite) throw new Error("disk full");
      files.set(path, content);
      writes.push({ path, options });
    },
    appDataDir: async () => "/appdata",
    removeFile: async (path: string) => {
      if (failRemove) throw new Error("EBUSY: 副本被占用");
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
  writes.length = 0;
  failWrite = false;
  failRemove = false;
  vi.mocked(writeTextFile).mockClear();
  __resetSession("main");
  __resetJournalHealth();
  __setJournalIo(makeIo());
  useWorkspace.setState({ openTabs: [], activeTabPath: null } as never);
});

afterEach(() => {
  __setJournalIo(null);
  __setRecoveryIo(null);
  __setCursorIo(null);
  __resetCursorCheckpoint();
  vi.useRealTimers();
});

describe("#378 光标 flush 失败不参与内容副本判定", () => {
  it("光标 checkpoint 写失败、草稿成功 → 仍视为有恢复副本", async () => {
    __setCursorIo({
      appDataDir: async () => "/appdata",
      readRecoveryFile: async () => "",
      writeTextFile: async () => {
        throw new Error("EIO: cursor.json 写失败");
      },
    });
    scheduleCursorCheckpoint("/w/a.md", 4, 40, 1);
    useWorkspace.setState({ openTabs: [tab("/w/a.md")], activeTabPath: "/w/a.md" } as never);

    await flushAllDrafts({ durability: "sync" });

    // 断言落在真实副作用上：草稿正文确实落在恢复区，退出确认不该说「永久丢失」
    const draft = `${DRAFT_DIR}/${draftFileKey("/w/a.md")}.json`;
    expect(JSON.parse(files.get(draft)!).content).toBe("# 未保存内容");
    expect(journalHealth).toBe("healthy");
    expect(countDraftlessTabs(["/w/a.md"])).toBe(0);

    __setCursorIo(null);
    __resetCursorCheckpoint();
  });
});

describe("#365 草稿日志", () => {
  it("writeDraftNow 写出可解析的 DraftFile（含正文、tabPath、sessionId）", async () => {
    const ok = await writeDraftNow({ path: "/w/a.md", isUntitled: false, content: "正文 v1" });
    expect(ok).toBe(true);

    const file = `${DRAFT_DIR}/${draftFileKey("/w/a.md")}.json`;
    const draft = JSON.parse(files.get(file)!);
    expect(draft).toMatchObject({
      version: 1,
      tabPath: "/w/a.md",
      content: "正文 v1",
      isUntitled: false,
      pinned: false,
    });
    expect(draft.sessionId).toBeTruthy();
    // 总量 LRU 的排序键：每次落盘都要刷新写入时间
    expect(draft.updatedAt).toBeGreaterThan(0);
    // 平时不付 fsync：退出时才 Sync
    expect(writes.at(-1)?.options?.durability).toBe("none");
    expect(writes.at(-1)?.options?.createParents).toBe(true);
  });

  it("路径无法编码时只返回 false，不让 flushAllDrafts 整体 reject", async () => {
    await expect(
      writeDraftNow({ path: "\ud800", isUntitled: false, content: "x" }),
    ).resolves.toBe(false);
    expect(files.size).toBe(0);

    // 聚合点也必须只是「有一条没写成」，不能让退出 flush 整体 reject
    useWorkspace.setState({ openTabs: [tab("\ud800")] } as never);
    await expect(flushAllDrafts({ durability: "sync" })).resolves.toBeUndefined();
    expect(journalHealth).toBe("degraded");
    expect(countDraftlessTabs(["\ud800"])).toBe(1);
  });

  it("scheduleDraft 按 1.2s 防抖：连续输入只写最后一次", async () => {
    vi.useFakeTimers();
    scheduleDraft({ path: "/w/a.md", isUntitled: false, content: "v1" });
    vi.advanceTimersByTime(600);
    scheduleDraft({ path: "/w/a.md", isUntitled: false, content: "v2" });
    vi.advanceTimersByTime(DRAFT_DEBOUNCE_MS - 1);
    expect(files.size).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    // 定时器回调里有 await，给它一个 microtask 轮次
    await Promise.resolve();
    await Promise.resolve();
    expect(JSON.parse(files.get(`${DRAFT_DIR}/${draftFileKey("/w/a.md")}.json`)!).content).toBe("v2");
  });

  it("clearDraft 删掉已经写出的草稿", async () => {
    await writeDraftNow({ path: "/w/a.md", isUntitled: false, content: "x" });
    const file = `${DRAFT_DIR}/${draftFileKey("/w/a.md")}.json`;
    expect(files.has(file)).toBe(true);

    await clearDraft("/w/a.md");

    expect(files.has(file)).toBe(false);
  });

  it("flushAllDrafts：只写 dirty tab，用 Sync，并把结果记进健康度", async () => {
    useWorkspace.setState({
      openTabs: [tab("/w/a.md"), tab("/w/b.md", { dirty: false, content: "已保存" })],
    } as never);

    await flushAllDrafts({ durability: "sync" });

    const aKey = draftFileKey("/w/a.md");
    const bKey = draftFileKey("/w/b.md");
    expect(files.has(`${DRAFT_DIR}/${aKey}.json`)).toBe(true);
    expect(files.has(`${DRAFT_DIR}/${bKey}.json`)).toBe(false);
    expect(writes.at(-1)?.options?.durability).toBe("sync");
    expect(journalHealth).toBe("healthy");
    expect(countDraftlessTabs(["/w/a.md"])).toBe(0);
  });

  it("flushAllDrafts 写失败 → health 降级，不再承诺「有恢复副本」", async () => {
    useWorkspace.setState({ openTabs: [tab("/w/a.md")] } as never);
    failWrite = true;

    await flushAllDrafts({ durability: "sync" });

    expect(journalHealth).toBe("degraded");
    expect(countDraftlessTabs(["/w/a.md"])).toBe(1);
  });

  it("草稿写失败降级后，下一次全部写成功即恢复 healthy", async () => {
    useWorkspace.setState({ openTabs: [tab("/w/a.md")] } as never);
    failWrite = true;
    await flushAllDrafts({ durability: "sync" });
    expect(journalHealth).toBe("degraded");
    expect(countDraftlessTabs(["/w/a.md"])).toBe(1);

    failWrite = false;
    await flushAllDrafts({ durability: "sync" });
    expect(journalHealth).toBe("healthy");
    expect(countDraftlessTabs(["/w/a.md"])).toBe(0);
    const draft = `${DRAFT_DIR}/${draftFileKey("/w/a.md")}.json`;
    expect(JSON.parse(files.get(draft)!).content).toBe("# 未保存内容");
  });

  it("markCleanExit 先清干净 tab 的草稿，再写 cleanExit:true", async () => {
    useWorkspace.setState({
      openTabs: [tab("/w/a.md", { dirty: false }), tab("/w/b.md", { dirty: true })],
    } as never);
    await writeDraftNow({ path: "/w/a.md", isUntitled: false, content: "已保存" });
    await writeDraftNow({ path: "/w/b.md", isUntitled: false, content: "未保存" });

    const ok = await markCleanExit();

    expect(ok).toBe(true);
    // 已保存的 tab 草稿删掉；仍 dirty 的保留（下一次退出流程还要用）
    expect(files.has(`${DRAFT_DIR}/${draftFileKey("/w/a.md")}.json`)).toBe(false);
    expect(files.has(`${DRAFT_DIR}/${draftFileKey("/w/b.md")}.json`)).toBe(true);
    const session = JSON.parse(files.get("/appdata/recovery/main/session.json")!);
    expect(session.cleanExit).toBe(true);
  });

  it("markUncleanExit 只写 cleanExit:false，草稿保留", async () => {
    useWorkspace.setState({ openTabs: [tab("/w/a.md")] } as never);
    await writeDraftNow({ path: "/w/a.md", isUntitled: false, content: "未保存" });

    const ok = await markUncleanExit();

    expect(ok).toBe(true);
    const session = JSON.parse(files.get("/appdata/recovery/main/session.json")!);
    expect(session.cleanExit).toBe(false);
    expect(session.windowLabel).toBe("main");
    expect(files.has(`${DRAFT_DIR}/${draftFileKey("/w/a.md")}.json`)).toBe(true);
  });
});

describe("#409 配额：单条 10MB 上限 + 总量 32MB 淘汰", () => {
  let notices: string[] = [];

  beforeEach(() => {
    notices = [];
    __setNoticeSink((text) => notices.push(text));
  });

  afterEach(() => {
    __setNoticeSink(null);
    __setDraftMaxBytes(null);
    __setDraftTotalBytes(null);
  });

  /** 配额检查走 session-recovery 的 io：与 journal io 共用同一份内存文件表 */
  function installQuotaIo(): void {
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
  }

  function seedDraftFile(
    tabPath: string,
    draft: { sessionId: string; content: string; updatedAt?: number; pinned?: boolean },
  ): void {
    files.set(
      `${DRAFT_DIR}/${draftFileKey(tabPath)}.json`,
      JSON.stringify({
        version: 1,
        draftId: draftFileKey(tabPath),
        tabPath,
        isUntitled: false,
        title: tabPath.split("/").pop(),
        ...draft,
        pinned: !!draft.pinned,
        updatedAt: draft.updatedAt ?? 1_000,
      }),
    );
  }

  it("上限按 UTF-8 字节计：字符数没超但字节数超了也要拒绝", async () => {
    __setDraftMaxBytes(1_024);
    // 400 个汉字 = 400 字符（< 1024），但 UTF-8 是 1200 字节
    const ok = await writeDraftNow({
      path: "/w/a.md",
      isUntitled: false,
      content: "汉".repeat(400),
    });

    expect(ok).toBe(false);
    expect(lastDraftWriteOutcome.get("/w/a.md")).toBe("oversize");
    expect(files.size).toBe(0);
    expect(notices).toHaveLength(1);
  });

  it("上限把 JSON 信封算进去：正文没超、加上路径与时间戳后超了也要拒绝", async () => {
    __setDraftMaxBytes(1_024);
    // 正文 950 字节 < 1024，但 DraftFile 的信封字段会把它推过上限
    const ok = await writeDraftNow({
      path: "/w/envelope.md",
      isUntitled: false,
      content: "a".repeat(950),
    });

    expect(ok).toBe(false);
    expect(lastDraftWriteOutcome.get("/w/envelope.md")).toBe("oversize");
    expect(files.size).toBe(0);
  });

  it("未超限时照常写盘，结果为 ok", async () => {
    __setDraftMaxBytes(1_024);
    expect(
      await writeDraftNow({ path: "/w/a.md", isUntitled: false, content: "短正文" }),
    ).toBe(true);
    expect(lastDraftWriteOutcome.get("/w/a.md")).toBe("ok");
    expect(files.has(`${DRAFT_DIR}/${draftFileKey("/w/a.md")}.json`)).toBe(true);
  });

  it("超过真实 10MB 上限的文档被跳过，且同一条只提示一次", async () => {
    const content = "a".repeat(DRAFT_MAX_BYTES + 1);

    expect(await writeDraftNow({ path: "/w/big.md", isUntitled: false, content })).toBe(false);
    expect(lastDraftWriteOutcome.get("/w/big.md")).toBe("oversize");
    expect(files.size).toBe(0);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain("10 MB");

    // 1.2s 防抖下每次输入都会重试：不能每次都弹提示
    expect(await writeDraftNow({ path: "/w/big.md", isUntitled: false, content })).toBe(false);
    expect(lastDraftWriteOutcome.get("/w/big.md")).toBe("oversize");
    expect(notices).toHaveLength(1);
  });

  it("缩小回上限内写成功后，再次超限要重新提示（否则用户以为副本还在更新）", async () => {
    __setDraftMaxBytes(1_024);
    const big = "汉".repeat(400);

    expect(await writeDraftNow({ path: "/w/a.md", isUntitled: false, content: big })).toBe(false);
    expect(notices).toHaveLength(1);

    expect(await writeDraftNow({ path: "/w/a.md", isUntitled: false, content: "短" })).toBe(true);
    expect(lastDraftWriteOutcome.get("/w/a.md")).toBe("ok");

    expect(await writeDraftNow({ path: "/w/a.md", isUntitled: false, content: big })).toBe(false);
    expect(notices).toHaveLength(2);
  });

  it("超限但盘上仍有旧副本：退出确认不能声称「没有恢复副本」", async () => {
    __setDraftMaxBytes(1_024);
    useWorkspace.setState({ openTabs: [tab("/w/a.md")] } as never);
    await flushAllDrafts({ durability: "sync" });
    expect(countDraftlessTabs(["/w/a.md"])).toBe(0);

    // 同一 tab 内容涨到超限：本次不写盘，但上一份副本是刻意保留的
    useWorkspace.setState({
      openTabs: [tab("/w/a.md", { content: "汉".repeat(400) })],
    } as never);
    await flushAllDrafts({ durability: "sync" });

    expect(lastDraftWriteOutcome.get("/w/a.md")).toBe("oversize");
    expect(files.has(`${DRAFT_DIR}/${draftFileKey("/w/a.md")}.json`)).toBe(true);
    expect(countDraftlessTabs(["/w/a.md"])).toBe(0);
  });

  it("混合场景：超限且无副本的 tab 必须算作缺失（不能因为别的 tab 有副本就放行退出）", async () => {
    __setDraftMaxBytes(1_024);
    useWorkspace.setState({
      openTabs: [tab("/w/big.md", { content: "汉".repeat(400) }), tab("/w/a.md")],
    } as never);

    await flushAllDrafts({ durability: "sync" });

    // health 仍是 healthy（超限不是写盘故障），但逐条判定必须认出 /w/big.md 没有副本
    expect(journalHealth).toBe("healthy");
    expect(files.has(`${DRAFT_DIR}/${draftFileKey("/w/big.md")}.json`)).toBe(false);
    expect(countDraftlessTabs(["/w/big.md", "/w/a.md"])).toBe(1);
    expect(countDraftlessTabs(["/w/a.md"])).toBe(0);
  });

  it("清掉副本后不再声称「有恢复副本」（历史成功记录不能放行退出）", async () => {
    useWorkspace.setState({ openTabs: [tab("/w/a.md")] } as never);
    await flushAllDrafts({ durability: "sync" });
    expect(journalHealth).toBe("healthy");
    expect(countDraftlessTabs(["/w/a.md"])).toBe(0);

    // 保存 / 关闭 tab 会走 clearDraft：文件删了，成功记录也必须一起清
    await clearDraft("/w/a.md");
    expect(files.has(`${DRAFT_DIR}/${draftFileKey("/w/a.md")}.json`)).toBe(false);
    expect(countDraftlessTabs(["/w/a.md"])).toBe(1);
  });

  it("删副本失败时保留提示历史（盘上还有旧副本，不能假装「没有副本」）", async () => {
    __setDraftMaxBytes(1_024);
    const big = "汉".repeat(400);

    expect(await writeDraftNow({ path: "/w/a.md", isUntitled: false, content: "短" })).toBe(true);
    expect(await writeDraftNow({ path: "/w/a.md", isUntitled: false, content: big })).toBe(false);
    expect(notices).toHaveLength(1);

    failRemove = true;
    await clearDraft("/w/a.md");

    // 副本删不掉就还在盘上：仍然算「有副本」，提示也不重新武装
    expect(files.has(`${DRAFT_DIR}/${draftFileKey("/w/a.md")}.json`)).toBe(true);
    expect(countDraftlessTabs(["/w/a.md"])).toBe(0);
    expect(await writeDraftNow({ path: "/w/a.md", isUntitled: false, content: big })).toBe(false);
    expect(notices).toHaveLength(1);
  });

  it("关掉重开同一路径后再次超限要重新提示（clearDraft 也要清提示历史）", async () => {
    __setDraftMaxBytes(1_024);
    const big = "汉".repeat(400);

    expect(await writeDraftNow({ path: "/w/a.md", isUntitled: false, content: big })).toBe(false);
    expect(notices).toHaveLength(1);

    // 关闭 tab：超限路径从未写成功，journaled 里没有它，清理不能因此被跳过
    await clearDraft("/w/a.md");

    expect(await writeDraftNow({ path: "/w/a.md", isUntitled: false, content: big })).toBe(false);
    expect(notices).toHaveLength(2);
  });

  it("文档变大超限时不删掉之前写下的副本（偏旧也好过完全没有）", async () => {
    __setDraftMaxBytes(1_024);
    const file = `${DRAFT_DIR}/${draftFileKey("/w/a.md")}.json`;
    expect(await writeDraftNow({ path: "/w/a.md", isUntitled: false, content: "短" })).toBe(true);

    expect(
      await writeDraftNow({ path: "/w/a.md", isUntitled: false, content: "汉".repeat(400) }),
    ).toBe(false);

    expect(files.has(file)).toBe(true);
    expect(JSON.parse(files.get(file)!).content).toBe("短");
  });

  it("单条超限不算写盘故障：health 不降级，但该 tab 逐条判定仍算「没有副本」", async () => {
    __setDraftMaxBytes(1_024);
    useWorkspace.setState({
      openTabs: [tab("/w/big.md", { content: "汉".repeat(400) }), tab("/w/a.md")],
    } as never);

    await flushAllDrafts({ durability: "sync" });

    expect(journalHealth).toBe("healthy");
    expect(files.has(`${DRAFT_DIR}/${draftFileKey("/w/a.md")}.json`)).toBe(true);
    expect(files.has(`${DRAFT_DIR}/${draftFileKey("/w/big.md")}.json`)).toBe(false);
    expect(countDraftlessTabs(["/w/big.md"])).toBe(1);
    expect(countDraftlessTabs(["/w/a.md"])).toBe(0);
  });

  it("退出 flush 会顺带执行总量淘汰：删掉已处理的旧副本，本会话新副本保留", async () => {
    // 配额走 session-recovery 的 io：这里让它读同一份内存文件表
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

    // 旧会话：用户已处理过 /w/old.md，副本还留在盘上
    const oldKey = draftFileKey("/w/old.md");
    files.set(
      `${DRAFT_DIR}/${oldKey}.json`,
      JSON.stringify({
        version: 1,
        draftId: oldKey,
        sessionId: "s-old",
        tabPath: "/w/old.md",
        isUntitled: false,
        title: "old.md",
        content: "o".repeat(600),
        pinned: false,
        updatedAt: 1_000,
      }),
    );
    files.set(
      "/appdata/recovery/main/crashed-1000.json",
      JSON.stringify({
        version: 1,
        sessionId: "s-old",
        windowLabel: "main",
        startedAt: 1_000,
        archivedAt: 1_000,
        cleanExit: false,
        draftPaths: ["/w/old.md"],
        handledDraftIds: ["/w/old.md"],
        fullyHandled: true,
        draftsEnumerated: true,
      }),
    );
    __setDraftTotalBytes(1); // 强制超限

    useWorkspace.setState({ openTabs: [tab("/w/new.md")] } as never);
    await flushAllDrafts({ durability: "sync" });

    // 旧副本被淘汰；本次会话的新副本必须留着
    expect(files.has(`${DRAFT_DIR}/${oldKey}.json`)).toBe(false);
    expect(files.has(`${DRAFT_DIR}/${draftFileKey("/w/new.md")}.json`)).toBe(true);
  });

  it("没有 dirty tab 时退出/失焦也要校准总量（Ctrl+S 后直接关窗不能跳过配额）", async () => {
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

    const oldKey = draftFileKey("/w/old.md");
    files.set(
      `${DRAFT_DIR}/${oldKey}.json`,
      JSON.stringify({
        version: 1,
        draftId: oldKey,
        sessionId: "s-old",
        tabPath: "/w/old.md",
        isUntitled: false,
        title: "old.md",
        content: "o".repeat(600),
        pinned: false,
        updatedAt: 1_000,
      }),
    );
    files.set(
      "/appdata/recovery/main/crashed-1000.json",
      JSON.stringify({
        version: 1,
        sessionId: "s-old",
        windowLabel: "main",
        startedAt: 1_000,
        archivedAt: 1_000,
        cleanExit: false,
        draftPaths: ["/w/old.md"],
        handledDraftIds: ["/w/old.md"],
        fullyHandled: true,
        draftsEnumerated: true,
      }),
    );
    __setDraftTotalBytes(1);

    // 没有 dirty tab：旧实现会在这里 early return，配额整轮不跑
    useWorkspace.setState({ openTabs: [] } as never);
    await flushAllDrafts({ durability: "sync" });

    expect(files.has(`${DRAFT_DIR}/${oldKey}.json`)).toBe(false);
  });

  it("全部草稿都超限：health 仍 healthy，但确实没有可恢复副本（退出提示仍准确）", async () => {
    __setDraftMaxBytes(1_024);
    useWorkspace.setState({
      openTabs: [tab("/w/big.md", { content: "汉".repeat(400) })],
    } as never);

    await flushAllDrafts({ durability: "sync" });

    expect(journalHealth).toBe("healthy");
    expect(countDraftlessTabs(["/w/big.md"])).toBe(1);
  });

  it("总量饱和（本次会话占满预算、无候选）：新文档不写盘，且只提示一次「已达恢复副本上限」", async () => {
    installQuotaIo();
    __setDraftTotalBytes(1_000);
    const big = "a".repeat(1_500);
    expect(await writeDraftNow({ path: "/w/a.md", isUntitled: false, content: big })).toBe(true);
    useWorkspace.setState({ openTabs: [tab("/w/a.md", { content: big })] } as never);

    // 本次会话的副本不可淘汰 → 淘汰轮没有候选可用，总量仍超上限 → 饱和
    await flushAllDrafts({ durability: "sync" });
    expect(__draftQuotaSaturated()).toBe(true);

    expect(
      await writeDraftNow({ path: "/w/new.md", isUntitled: false, content: "新文档" }),
    ).toBe(false);
    expect(lastDraftWriteOutcome.get("/w/new.md")).toBe("quota");
    expect(files.has(`${DRAFT_DIR}/${draftFileKey("/w/new.md")}.json`)).toBe(false);
    expect(notices.filter((n) => n.includes("已达恢复副本上限"))).toHaveLength(1);

    // 1.2s 防抖下每次输入都会重试：不能每次都弹提示
    expect(
      await writeDraftNow({ path: "/w/new.md", isUntitled: false, content: "新文档" }),
    ).toBe(false);
    expect(notices.filter((n) => n.includes("已达恢复副本上限"))).toHaveLength(1);
  });

  it("总量饱和只拦新文档：盘上已有副本的 tab 仍可刷新（含跨会话遗留副本）", async () => {
    installQuotaIo();
    __setDraftTotalBytes(1_000);
    // 未处理、无归档的崩溃副本：不可淘汰但占预算，也是「盘上已有副本」
    seedDraftFile("/w/restored.md", { sessionId: "s-old", content: "旧副本".repeat(10) });
    const big = "a".repeat(900);
    await writeDraftNow({ path: "/w/a.md", isUntitled: false, content: big });
    useWorkspace.setState({ openTabs: [tab("/w/a.md", { content: big })] } as never);

    await flushAllDrafts({ durability: "sync" });
    expect(__draftQuotaSaturated()).toBe(true);

    // 本次会话写过的那份：刷新允许
    expect(
      await writeDraftNow({ path: "/w/a.md", isUntitled: false, content: `${big}x` }),
    ).toBe(true);
    // 跨会话遗留副本：盘上已有文件，覆盖不算新增
    expect(
      await writeDraftNow({ path: "/w/restored.md", isUntitled: false, content: "继续编辑" }),
    ).toBe(true);
    expect(
      JSON.parse(files.get(`${DRAFT_DIR}/${draftFileKey("/w/restored.md")}.json`)!).sessionId,
    ).toBe(currentSessionId());
    // 新 path 仍被拦
    expect(await writeDraftNow({ path: "/w/new.md", isUntitled: false, content: "x" })).toBe(false);
    expect(lastDraftWriteOutcome.get("/w/new.md")).toBe("quota");
  });

  it("配额回到上限内后恢复新增：清掉副本 → 下一轮检查解除饱和 → 新文档重新落盘", async () => {
    installQuotaIo();
    __setDraftTotalBytes(1_000);
    const big = "a".repeat(1_500);
    await writeDraftNow({ path: "/w/a.md", isUntitled: false, content: big });
    useWorkspace.setState({ openTabs: [tab("/w/a.md", { content: big })] } as never);
    await flushAllDrafts({ durability: "sync" });
    expect(__draftQuotaSaturated()).toBe(true);
    expect(await writeDraftNow({ path: "/w/new.md", isUntitled: false, content: "x" })).toBe(false);

    // 用户保存 / 关闭 tab：副本被清掉，总量回到上限内
    await clearDraft("/w/a.md");
    useWorkspace.setState({ openTabs: [] } as never);
    await flushAllDrafts({ durability: "sync" });
    expect(__draftQuotaSaturated()).toBe(false);

    expect(await writeDraftNow({ path: "/w/new.md", isUntitled: false, content: "x" })).toBe(true);
    expect(files.has(`${DRAFT_DIR}/${draftFileKey("/w/new.md")}.json`)).toBe(true);
  });

  it("饱和提示与单条超限提示各自去重、互不影响", async () => {
    installQuotaIo();
    __setDraftMaxBytes(1_024);
    __setDraftTotalBytes(300);
    const a = "a".repeat(300);
    await writeDraftNow({ path: "/w/a.md", isUntitled: false, content: a });
    useWorkspace.setState({ openTabs: [tab("/w/a.md", { content: a })] } as never);
    await flushAllDrafts({ durability: "sync" });
    expect(__draftQuotaSaturated()).toBe(true);

    // 饱和：新文档被拦，配额提示出一次
    expect(await writeDraftNow({ path: "/w/new.md", isUntitled: false, content: "x" })).toBe(false);
    expect(notices.filter((n) => n.includes("已达恢复副本上限"))).toHaveLength(1);

    // 单条超限：即使处于饱和态也要给出「超 10MB」的提示，两种提示互不吞掉
    const oversize = "汉".repeat(400); // 400 字符 < 1024，UTF-8 1200 字节 > 1024
    expect(
      await writeDraftNow({ path: "/w/big.md", isUntitled: false, content: oversize }),
    ).toBe(false);
    expect(lastDraftWriteOutcome.get("/w/big.md")).toBe("oversize");
    expect(notices.filter((n) => n.includes("10 MB"))).toHaveLength(1);
    expect(notices.filter((n) => n.includes("已达恢复副本上限"))).toHaveLength(1);

    // 各自重试不重复提示
    expect(await writeDraftNow({ path: "/w/new.md", isUntitled: false, content: "x" })).toBe(false);
    expect(
      await writeDraftNow({ path: "/w/big.md", isUntitled: false, content: oversize }),
    ).toBe(false);
    expect(notices).toHaveLength(2);
  });

  it("饱和下退出 flush：新文档被跳过不算写盘故障（health 不降、退出提示准确）", async () => {
    installQuotaIo();
    __setDraftTotalBytes(1_000);
    const big = "a".repeat(1_500);
    await writeDraftNow({ path: "/w/a.md", isUntitled: false, content: big });
    useWorkspace.setState({ openTabs: [tab("/w/a.md", { content: big })] } as never);
    await flushAllDrafts({ durability: "sync" });
    expect(__draftQuotaSaturated()).toBe(true);

    // 新 tab 也 dirty：退出 flush 会尝试为它建副本，但饱和门禁会拦住
    useWorkspace.setState({
      openTabs: [tab("/w/a.md", { content: big }), tab("/w/new.md")],
    } as never);
    await flushAllDrafts({ durability: "sync" });

    expect(lastDraftWriteOutcome.get("/w/new.md")).toBe("quota");
    expect(files.has(`${DRAFT_DIR}/${draftFileKey("/w/new.md")}.json`)).toBe(false);
    // 「主动跳过」不是写盘故障：health 不能降，否则其它有副本的文档会被说成永久丢失
    expect(journalHealth).toBe("healthy");
    // 但它确实没有副本：退出确认必须逐条把它算成缺副本
    expect(lastDraftWriteOk.get("/w/new.md")).toBe(false);
    expect(countDraftlessTabs(["/w/new.md"])).toBe(1);
  });

  it("饱和期间保存后再编辑同一文档：副本已删，不凭过期盘上快照放行", async () => {
    installQuotaIo();
    __setDraftTotalBytes(1_000);
    const big = "a".repeat(1_500);
    await writeDraftNow({ path: "/w/a.md", isUntitled: false, content: big });
    useWorkspace.setState({ openTabs: [tab("/w/a.md", { content: big })] } as never);
    await flushAllDrafts({ durability: "sync" });
    expect(__draftQuotaSaturated()).toBe(true);

    // 用户保存：副本被删，但配额检查还没跑（饱和未解除）
    await clearDraft("/w/a.md");
    expect(files.has(`${DRAFT_DIR}/${draftFileKey("/w/a.md")}.json`)).toBe(false);

    // 盘上已无副本 → 与其它新文档同口径拦截；不能因快照里还留着文件名而放行
    expect(
      await writeDraftNow({ path: "/w/a.md", isUntitled: false, content: "再编辑" }),
    ).toBe(false);
    expect(lastDraftWriteOutcome.get("/w/a.md")).toBe("quota");
    expect(files.has(`${DRAFT_DIR}/${draftFileKey("/w/a.md")}.json`)).toBe(false);
  });

  it("饱和解除后再饱和：配额提示重新武装（同一文档再提示一次）", async () => {
    installQuotaIo();
    __setDraftTotalBytes(1_000);
    const big = "a".repeat(1_500);
    await writeDraftNow({ path: "/w/a.md", isUntitled: false, content: big });
    useWorkspace.setState({ openTabs: [tab("/w/a.md", { content: big })] } as never);
    await flushAllDrafts({ durability: "sync" });
    expect(__draftQuotaSaturated()).toBe(true);

    expect(await writeDraftNow({ path: "/w/new.md", isUntitled: false, content: "x" })).toBe(false);
    expect(notices.filter((n) => n.includes("已达恢复副本上限"))).toHaveLength(1);

    // 保存清掉副本 → 下一轮检查解除饱和，提示历史同时重新武装
    await clearDraft("/w/a.md");
    useWorkspace.setState({ openTabs: [] } as never);
    await flushAllDrafts({ durability: "sync" });
    expect(__draftQuotaSaturated()).toBe(false);

    // 再次占满预算并饱和：用户有权再次被提醒
    await writeDraftNow({ path: "/w/a.md", isUntitled: false, content: big });
    useWorkspace.setState({ openTabs: [tab("/w/a.md", { content: big })] } as never);
    await flushAllDrafts({ durability: "sync" });
    expect(__draftQuotaSaturated()).toBe(true);

    expect(await writeDraftNow({ path: "/w/new.md", isUntitled: false, content: "x" })).toBe(false);
    expect(notices.filter((n) => n.includes("已达恢复副本上限"))).toHaveLength(2);
  });

  it("当前窗口草稿目录列不出来（盘上副本未知）：已有副本的刷新也按新文档拦截", async () => {
    installQuotaIo();
    __setDraftTotalBytes(1_000);
    const big = "a".repeat(1_500);
    await writeDraftNow({ path: "/w/a.md", isUntitled: false, content: big });
    useWorkspace.setState({ openTabs: [tab("/w/a.md", { content: big })] } as never);
    await flushAllDrafts({ durability: "sync" });
    expect(__draftQuotaSaturated()).toBe(true);

    // 跨会话遗留副本：盘上真有文件，但本会话没写过
    seedDraftFile("/w/restored.md", { sessionId: "s-old", content: "旧副本" });
    // 配额检查时当前窗口 drafts 目录列不出来 → 盘上副本集合未知（按无副本处理）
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
        const prefix = path.endsWith("/") ? path : `${path}/`;
        if (path.endsWith("main/drafts") && prefix === `${DRAFT_DIR}/`) {
          throw new Error("EACCES: 当前窗口草稿目录不可读");
        }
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

    useWorkspace.setState({ openTabs: [] } as never);
    await flushAllDrafts({ durability: "sync" });
    expect(__draftQuotaSaturated()).toBe(true);

    // 无法证明盘上有副本 → 与其它新文档同口径拦截
    expect(
      await writeDraftNow({ path: "/w/restored.md", isUntitled: false, content: "继续编辑" }),
    ).toBe(false);
    expect(lastDraftWriteOutcome.get("/w/restored.md")).toBe("quota");
  });
});

describe("#409 关闭保留副本（pinned close-keep-draft）", () => {
  it("keepDraftOnClose 写出 pinned:true 的副本，并同步落盘", async () => {
    expect(
      await keepDraftOnClose({ path: "/w/a.md", isUntitled: false, content: "留一份" }),
    ).toBe(true);

    const file = `${DRAFT_DIR}/${draftFileKey("/w/a.md")}.json`;
    const draft = JSON.parse(files.get(file)!);
    expect(draft.pinned).toBe(true);
    expect(draft.content).toBe("留一份");
    expect(writes.at(-1)?.options?.durability).toBe("sync");
  });

  it("在途的普通防抖写不会覆盖关闭时的 pinned 写（按 path 串行）", async () => {
    let releaseFirst!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let firstCall = true;
    const baseIo = makeIo();
    __setJournalIo({
      ...baseIo,
      writeTextFile: async (path, content, options) => {
        // 第一次普通写卡住：模拟 1.2s 防抖写已在途
        if (firstCall) {
          firstCall = false;
          await gate;
        }
        files.set(path, content);
        writes.push({ path, options });
      },
    });

    const plain = writeDraftNow({ path: "/w/a.md", isUntitled: false, content: "旧内容" });
    // 关闭并保留：必须等前一次写完成后再写 pinned，否则完成顺序可能反过来
    const pinnedWrite = keepDraftOnClose({
      path: "/w/a.md",
      isUntitled: false,
      content: "关闭时内容",
    });
    releaseFirst();
    await Promise.all([plain, pinnedWrite]);

    const draft = JSON.parse(files.get(`${DRAFT_DIR}/${draftFileKey("/w/a.md")}.json`)!);
    expect(draft.pinned).toBe(true);
    expect(draft.content).toBe("关闭时内容");
  });

  it("保留 untitled-1 后新 tab 复用同一路径：不覆盖那份副本，也不继承 pinned", async () => {
    await keepDraftOnClose({ path: "untitled-1", isUntitled: true, content: "用户保留的旧内容" });
    const all = () => [...files.keys()].filter((k) => k.startsWith(`${DRAFT_DIR}/`));
    expect(all()).toHaveLength(1);
    const keptFile = all()[0];
    expect(JSON.parse(files.get(keptFile)!)).toMatchObject({
      pinned: true,
      content: "用户保留的旧内容",
    });

    // 新建 tab 复用 untitled-1，触发普通草稿写
    expect(await writeDraftNow({ path: "untitled-1", isUntitled: true, content: "新草稿内容" })).toBe(
      true,
    );

    // 旧副本原样保留（内容与 pinned 都不变）
    expect(JSON.parse(files.get(keptFile)!)).toMatchObject({
      pinned: true,
      content: "用户保留的旧内容",
    });
    // 新文档写到另一个文件，且不是 pinned
    const after = all();
    expect(after).toHaveLength(2);
    const freshFile = after.find((k) => k !== keptFile)!;
    expect(JSON.parse(files.get(freshFile)!)).toMatchObject({
      pinned: false,
      content: "新草稿内容",
    });
  });

  it("恢复出的保留副本被「丢弃关闭」后，复用同一 untitled 路径不会覆写它", async () => {
    await keepDraftOnClose({ path: "untitled-1", isUntitled: true, content: "用户保留的旧内容" });
    const all = () => [...files.keys()].filter((k) => k.startsWith(`${DRAFT_DIR}/`));
    const keptFile = all()[0];
    const keptId = keptFile.split("/").pop()!.replace(/\.json$/, "");

    // 模拟恢复：把这份副本绑定到同一路径（与 applyRecovery 一致）
    await adoptDraft("untitled-1", keptId, { pinned: true });

    // 用户对该恢复出的 tab 选「丢弃关闭」：store 走非 force 的 clearDraft
    await clearDraft("untitled-1", { releaseOnKeep: true });
    expect(files.has(keptFile)).toBe(true);

    // 新建 tab 复用 untitled-1 并写入
    expect(await writeDraftNow({ path: "untitled-1", isUntitled: true, content: "新文档的内容" })).toBe(
      true,
    );

    // 旧副本内容与 pinned 不变，新内容写在新键上
    expect(JSON.parse(files.get(keptFile)!)).toMatchObject({
      pinned: true,
      content: "用户保留的旧内容",
    });
    expect(all()).toHaveLength(2);
    const freshFile = all().find((k) => k !== keptFile)!;
    expect(JSON.parse(files.get(freshFile)!)).toMatchObject({
      pinned: false,
      content: "新文档的内容",
    });
  });

  it("重启后复用 untitled-2 也不会覆盖上一会话保留的副本", async () => {
    await keepDraftOnClose({ path: "untitled-2", isUntitled: true, content: "上一会话保留" });
    const keptFile = [...files.keys()].find((k) => k.startsWith(`${DRAFT_DIR}/`))!;

    // 模拟重启：内存键映射与 pinned 追踪全部清零
    __setJournalIo(makeIo());
    expect(await writeDraftNow({ path: "untitled-2", isUntitled: true, content: "重启后的新草稿" })).toBe(
      true,
    );

    expect(JSON.parse(files.get(keptFile)!)).toMatchObject({
      pinned: true,
      content: "上一会话保留",
    });
    const drafts = [...files.keys()].filter((k) => k.startsWith(`${DRAFT_DIR}/`));
    expect(drafts).toHaveLength(2);
    const freshFile = drafts.find((k) => k !== keptFile)!;
    expect(JSON.parse(files.get(freshFile)!).pinned).toBe(false);
  });

  it("链忙 + 有待触发定时器：clearDraft 之后副本不会复活", async () => {
    vi.useFakeTimers();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let firstCall = true;
    const baseIo = makeIo();
    __setJournalIo({
      ...baseIo,
      writeTextFile: async (path, content, options) => {
        if (firstCall) {
          firstCall = false;
          await gate;
        }
        files.set(path, content);
        writes.push({ path, options });
      },
    });

    // 在途写占住写链
    const inflight = writeDraftNow({ path: "/w/a.md", isUntitled: false, content: "在途内容" });
    // 关闭前发布器又排了一次防抖写
    scheduleDraft({ path: "/w/a.md", isUntitled: false, content: "关闭前最后内容" });
    // 丢弃：取消防抖必须同步发生，不能等写链空出来
    const cleared = clearDraft("/w/a.md");
    await vi.advanceTimersByTimeAsync(1_500);
    release();
    await Promise.all([inflight, cleared]);
    // 把可能被排在链尾的定时器写也跑完：正确实现里它应已被同步取消，根本不该入链
    await vi.runAllTimersAsync();
    await Promise.resolve();
    await Promise.resolve();

    expect(files.has(`${DRAFT_DIR}/${draftFileKey("/w/a.md")}.json`)).toBe(false);
  });

  it("保留后的副本仍能被保存成功清掉（force：内容已落盘，副本只剩旧内容）", async () => {
    await keepDraftOnClose({ path: "/w/a.md", isUntitled: false, content: "留一份" });
    const file = `${DRAFT_DIR}/${draftFileKey("/w/a.md")}.json`;
    expect(files.has(file)).toBe(true);

    await clearDraft("/w/a.md", { force: true });
    expect(files.has(file)).toBe(false);
  });

  it("显式保留的副本不会被「正常退出清已保存草稿」顺手删掉", async () => {
    await keepDraftOnClose({ path: "/w/a.md", isUntitled: false, content: "留一份" });
    const file = `${DRAFT_DIR}/${draftFileKey("/w/a.md")}.json`;

    // 重开该文件但没编辑 → 关闭窗口时 markCleanExit 会按「已保存 tab」清草稿
    await clearDraft("/w/a.md");

    expect(files.has(file)).toBe(true);
    expect(JSON.parse(files.get(file)!).pinned).toBe(true);
  });

  it("重开同一文件继续编辑：普通写盘不会把 pinned 降级回 false", async () => {
    await keepDraftOnClose({ path: "/w/a.md", isUntitled: false, content: "留一份" });

    // 模拟重启后重开该文件编辑：内存里的 pinned 追踪已清零，只能从盘上读回
    __setJournalIo(makeIo());
    expect(await writeDraftNow({ path: "/w/a.md", isUntitled: false, content: "又改了" })).toBe(true);

    const draft = JSON.parse(files.get(`${DRAFT_DIR}/${draftFileKey("/w/a.md")}.json`)!);
    expect(draft.pinned).toBe(true);
    expect(draft.content).toBe("又改了");
  });

  it("未命名 tab 的草稿标题是「未命名 N」（与标签栏同一口径）", async () => {
    expect(
      await writeDraftNow({ path: "untitled-3", isUntitled: true, content: "草稿" }),
    ).toBe(true);

    // 未命名 tab 的键带随机后缀（与 path 解耦），按目录里唯一那份读取
    const file = [...files.keys()].find(
      (k) => k.startsWith(`${DRAFT_DIR}/`) && k.endsWith(".json"),
    )!;
    expect(JSON.parse(files.get(file)!).title).toBe("未命名 3");
  });

  it("保留会取消该 path 的防抖写，避免 1.2s 后把 pinned 覆盖回 false", async () => {
    vi.useFakeTimers();
    scheduleDraft({ path: "/w/a.md", isUntitled: false, content: "旧的待写内容" });
    expect(
      await keepDraftOnClose({ path: "/w/a.md", isUntitled: false, content: "留一份" }),
    ).toBe(true);

    await vi.advanceTimersByTimeAsync(DRAFT_DEBOUNCE_MS + 10);

    const file = `${DRAFT_DIR}/${draftFileKey("/w/a.md")}.json`;
    const draft = JSON.parse(files.get(file)!);
    expect(draft.pinned).toBe(true);
    expect(draft.content).toBe("留一份");
  });
});
