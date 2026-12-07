// `session.tabs` 元数据写入（#409 项 4）
//
// 断言落在**真实写出的 session.json** 上：顺序（tabOrder）、dirty、docId、lastAccess
// 缺一个，后续孤儿判定就会拿错账。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  files: new Map<string, string>(),
  /** 可控闸门：内容含该子串的写会先等这个 Promise（用来构造「真正在途」的写） */
  gateFor: null as string | null,
  gate: null as Promise<void> | null,
  failWrite: false,
}));

vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => true,
  invoke: async (cmd: string) => (cmd === "app_data_root" ? "/appdata" : null),
}));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ label: "main" }) }));
vi.mock("../../src/lib/fs", () => ({
  writeRecoveryFile: async (path: string, content: string) => {
    if (h.failWrite) throw new Error("disk full");
    if (h.gate && h.gateFor && content.includes(h.gateFor)) {
      const gate = h.gate;
      h.gate = null; // 只闸第一次
      await gate;
    }
    h.files.set(path, content);
  },
  readRecoveryFile: async (path: string) => {
    const value = h.files.get(path);
    if (value === undefined) throw new Error("not found");
    return value;
  },
  listDirFiles: async () => [],
  deletePath: async (path: string) => {
    h.files.delete(path);
  },
  writeTextFile: async () => undefined,
  readTextFile: async () => "",
  readDocument: vi.fn(async () => ({ content: "", stat: { mtimeUs: 0, size: 0 } })),
  saveDocument: vi.fn(),
  fileMtime: vi.fn(async () => 0),
  fileStat: vi.fn(async () => ({ mtimeUs: 0, size: 0 })),
}));

import {
  __resetCursorCheckpoint,
  flushCursorCheckpoint,
  readCursorCheckpoint,
  scheduleCursorCheckpoint,
} from "../../src/lib/cursor-checkpoint";
import { __setJournalIo, currentSessionId } from "../../src/lib/draft-journal";
import { markCleanExit, markUncleanExit } from "../../src/lib/exit-session";
import {
  __resetSessionMarkerWrites,
  __setRecoveryIo,
  updateSessionTabs,
} from "../../src/lib/session-recovery";
import {
  __resetSessionTabs,
  snapshotSessionTabs,
  trackSessionTabs,
} from "../../src/lib/session-tabs";
import { useWorkspace, type OpenTab } from "../../src/store/workspace";

const SESSION = "/appdata/recovery/main/session.json";

function tab(overrides: Partial<OpenTab> & { path: string }): OpenTab {
  return {
    content: "",
    dirty: false,
    lastSavedAt: null,
    cursorPos: null,
    scrollTop: null,
    ...overrides,
  } as OpenTab;
}

beforeEach(() => {
  h.files.clear();
  h.gateFor = null;
  h.gate = null;
  h.failWrite = false;
  // 退出标志与写入链是模块级状态：不复位会让后续用例的 update 直接被拒，
  // 「并发写」用例实际测到的是标志拦截而不是链串行
  __resetSessionMarkerWrites();
  __setRecoveryIo(null);
  __setJournalIo({
    writeTextFile: async () => undefined,
    appDataDir: async () => "/appdata",
    removeFile: async () => undefined,
  });
  __resetSessionTabs();
  __resetCursorCheckpoint();
  useWorkspace.setState({ openTabs: [], activeTabPath: null } as never);
});

afterEach(() => {
  __setJournalIo(null);
  __setRecoveryIo(null);
});

describe("#409 session.tabs 元数据", () => {
  it("快照按设计 tabOrder（激活时间升序，末尾最近）给出 dirty / docId / lastAccess", () => {
    useWorkspace.setState({
      openTabs: [
        tab({ path: "/w/a.md", docId: "doc-a", dirty: true }),
        tab({ path: "untitled-1", isUntitled: true }),
      ],
      activeTabPath: "/w/a.md",
    } as never);
    trackSessionTabs(useWorkspace.getState(), 1_000);

    // 同一时间戳：按 openTabs 顺序稳定排列
    expect(snapshotSessionTabs(2_000)).toEqual([
      { path: "/w/a.md", docId: "doc-a", isUntitled: false, dirty: true, lastAccess: 1_000 },
      { path: "untitled-1", isUntitled: true, dirty: false, lastAccess: 1_000 },
    ]);

    // 切到第二个 tab：它变成「最近使用」，按设计排到**末尾**
    useWorkspace.setState({ activeTabPath: "untitled-1" } as never);
    trackSessionTabs(useWorkspace.getState(), 3_000);
    const afterSwitch = snapshotSessionTabs(4_000);
    expect(afterSwitch.map((t) => t.path)).toEqual(["/w/a.md", "untitled-1"]);
    expect(afterSwitch.map((t) => t.lastAccess)).toEqual([1_000, 3_000]);

    // 关闭第一条：追踪同步移除，不再出现在快照里
    useWorkspace.setState({
      openTabs: [tab({ path: "untitled-1", isUntitled: true })],
    } as never);
    trackSessionTabs(useWorkspace.getState(), 5_000);
    expect(snapshotSessionTabs(6_000).map((t) => t.path)).toEqual(["untitled-1"]);
  });

  it("写 tabs 只更新元数据，保留会话身份与 cleanExit；sessionId 不匹配时拒写", async () => {
    const tabs = [{ path: "/w/a.md", isUntitled: false, dirty: true, lastAccess: 1 }];

    // 上一次运行的标记：当前会话不是它 → 不覆盖别人的账
    h.files.set(
      SESSION,
      JSON.stringify({
        version: 1,
        windowLabel: "main",
        sessionId: "s-old",
        startedAt: 42,
        cleanExit: true,
        savedAt: 42,
      }),
    );
    expect(await updateSessionTabs(tabs)).toBe(false);
    expect(JSON.parse(h.files.get(SESSION)!).tabs).toBeUndefined();

    h.files.set(
      SESSION,
      JSON.stringify({
        version: 1,
        windowLabel: "main",
        sessionId: currentSessionId(),
        startedAt: 42,
        cleanExit: false,
        savedAt: 42,
      }),
    );
    expect(await updateSessionTabs(tabs)).toBe(true);

    const marker = JSON.parse(h.files.get(SESSION)!);
    expect(marker).toMatchObject({
      sessionId: currentSessionId(),
      startedAt: 42,
      cleanExit: false,
      tabs,
    });
    expect(typeof marker.savedAt).toBe("number");
  });

  it("正常退出写入的终态带 tabs（顺序与 isDirty / isUntitled）", async () => {
    h.files.set(
      SESSION,
      JSON.stringify({ version: 1, sessionId: currentSessionId(), startedAt: 42, cleanExit: false }),
    );
    useWorkspace.setState({
      openTabs: [
        tab({ path: "/w/a.md", docId: "doc-a", dirty: false }),
        tab({ path: "untitled-2", isUntitled: true, dirty: true }),
      ],
      activeTabPath: "/w/a.md",
    } as never);
    trackSessionTabs(useWorkspace.getState(), 1_000);

    expect(await markCleanExit()).toBe(true);

    const marker = JSON.parse(h.files.get(SESSION)!);
    expect(marker.cleanExit).toBe(true);
    expect(marker.tabs.map((t: { path: string }) => t.path)).toEqual(["/w/a.md", "untitled-2"]);
    expect(marker.tabs[0]).toMatchObject({ docId: "doc-a", dirty: false, isUntitled: false });
    expect(marker.tabs[1]).toMatchObject({ dirty: true, isUntitled: true });
  });

  it("正常退出清掉已保存 tab 的 cursor checkpoint，dirty tab 的保留", async () => {
    h.files.set(
      SESSION,
      JSON.stringify({ version: 1, sessionId: currentSessionId(), startedAt: 42, cleanExit: false }),
    );
    useWorkspace.setState({
      openTabs: [tab({ path: "/w/a.md" }), tab({ path: "/w/b.md", dirty: true })],
      activeTabPath: "/w/a.md",
    } as never);
    trackSessionTabs(useWorkspace.getState(), 1_000);
    scheduleCursorCheckpoint("/w/a.md", 5, 50, 1_000);
    scheduleCursorCheckpoint("/w/b.md", 9, 90, 1_000);
    expect(await flushCursorCheckpoint()).toBe(true);

    expect(await markCleanExit()).toBe(true);

    // 已保存：下次打开是新读一遍文件，旧光标没有恢复价值
    expect(await readCursorCheckpoint("/w/a.md")).toBeNull();
    // dirty：恢复正文时要连光标一起还原，不能删
    expect(await readCursorCheckpoint("/w/b.md")).toMatchObject({ pos: 9, scrollTop: 90 });
  });

  it("退出与防抖写并发：终态最后落盘（cleanExit=true 且 tabs 是退出时的）", async () => {
    h.files.set(
      SESSION,
      JSON.stringify({ version: 1, sessionId: currentSessionId(), startedAt: 42, cleanExit: false }),
    );
    useWorkspace.setState({
      openTabs: [tab({ path: "/w/a.md", dirty: true })],
      activeTabPath: "/w/a.md",
    } as never);
    trackSessionTabs(useWorkspace.getState(), 1_000);

    // 把防抖写的落盘卡住：它已经通过标志检查、真正在途（只闸第一次写）
    let release!: () => void;
    h.gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    h.gateFor = '"cleanExit":false';
    const inflight = updateSessionTabs(snapshotSessionTabs());
    await new Promise((resolve) => setTimeout(resolve, 0)); // 让链跑到写盘并挂住
    // 此刻退出：终态必须排在在途写之后，不能被它用旧标记覆盖
    const exit = markCleanExit();
    await new Promise((resolve) => setTimeout(resolve, 0)); // 让退出真的走到写盘
    release();
    await Promise.all([inflight, exit]);

    const marker = JSON.parse(h.files.get(SESSION)!);
    expect(marker.cleanExit).toBe(true);
    expect(marker.tabs.map((t: { path: string }) => t.path)).toEqual(["/w/a.md"]);
  });

  it("退出写失败（用户取消退出继续编辑）：恢复写账，后续 tabs 仍会更新", async () => {
    h.files.set(
      SESSION,
      JSON.stringify({ version: 1, sessionId: currentSessionId(), startedAt: 42, cleanExit: false }),
    );
    h.failWrite = true;
    expect(await markUncleanExit()).toBe(false);

    // 用户取消退出、继续编辑：账不能停更
    h.failWrite = false;
    expect(
      await updateSessionTabs([
        { path: "/w/after.md", isUntitled: false, dirty: true, lastAccess: 1 },
      ]),
    ).toBe(true);
    expect(JSON.parse(h.files.get(SESSION)!).tabs[0].path).toBe("/w/after.md");
  });

  it("退出开始后到点的防抖写不再落盘（终态不会被旧标记覆盖）", async () => {
    h.files.set(
      SESSION,
      JSON.stringify({ version: 1, sessionId: currentSessionId(), startedAt: 42, cleanExit: false }),
    );
    useWorkspace.setState({
      openTabs: [tab({ path: "/w/exit.md", dirty: true })],
      activeTabPath: "/w/exit.md",
    } as never);
    trackSessionTabs(useWorkspace.getState(), 1_000);

    expect(await markCleanExit()).toBe(true);
    const before = JSON.parse(h.files.get(SESSION)!);

    // 退出后才到点的防抖写（旧标记 + 旧 tabs）必须被拒绝
    const late = await updateSessionTabs([
      { path: "/w/late.md", isUntitled: false, dirty: true, lastAccess: 1 },
    ]);
    expect(late).toBe(false);

    const after = JSON.parse(h.files.get(SESSION)!);
    expect(after.cleanExit).toBe(true);
    expect(after.tabs).toEqual(before.tabs);
  });

  it("非正常退出写入的终态同样带 tabs，且 cleanExit 为 false", async () => {
    h.files.set(
      SESSION,
      JSON.stringify({ version: 1, sessionId: currentSessionId(), startedAt: 42, cleanExit: false }),
    );
    useWorkspace.setState({
      openTabs: [tab({ path: "/w/b.md", dirty: true })],
      activeTabPath: "/w/b.md",
    } as never);
    trackSessionTabs(useWorkspace.getState(), 1_000);

    expect(await markUncleanExit()).toBe(true);

    const marker = JSON.parse(h.files.get(SESSION)!);
    expect(marker.cleanExit).toBe(false);
    expect(marker.tabs).toHaveLength(1);
    expect(marker.tabs[0]).toMatchObject({ path: "/w/b.md", dirty: true });
  });
});
