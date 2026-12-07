// #365 复审要求的「能证伪」断言（默认 IO / 窗口隔离 / 无标题 / 重载清草稿）
//
// 这些点此前的用例全都绕过了：注入内存 IO 就测不到真实命令名；只调 flushAllDrafts
// 就测不到退出链路；windowLabel 里写死 "main" 也没人断言过。

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { OpenTab } from "../../src/store/workspace";

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));

vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => true,
  invoke: invokeMock,
}));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ label: "inkling-test" }),
}));
vi.mock("../../src/components/Editor/markdown-publisher", () => ({
  flushAllMarkdownPublishers: vi.fn(),
  flushMarkdownPublishersForPath: vi.fn(),
}));
vi.mock("../../src/lib/fs", () => ({
  writeTextFile: vi.fn(async () => undefined),
  // 草稿现在走恢复区专用通道；这里把它转成 invoke 以便断言真实命令名
  writeRecoveryFile: vi.fn(async (path: string, content: string, durability?: string) => {
    await invokeMock("write_recovery_file", { path, content, durability });
  }),
  listDirFiles: vi.fn(async () => []),
  readTextFile: vi.fn(async () => "基线"),
  readDocument: vi.fn(async () => ({ content: "磁盘内容", stat: { mtimeUs: 5_000, size: 4 } })),
  fileStat: vi.fn(async () => ({ mtimeUs: 5_000, size: 4 })),
  fileMtime: vi.fn(async () => 5),
  deletePath: vi.fn(),
  saveDocument: vi.fn(async (_path: string, content: string) => ({
    kind: "written",
    stat: { mtimeUs: 9_000, size: content.length },
    foreignWrite: false,
  })),
}));

import {
  __resetSession,
  __setJournalIo,
  clearDraft,
  draftFileKey,
  ensureWindowLabel,
  writeDraftNow,
} from "../../src/lib/draft-journal";
import {
  __resetJournalHealth,
  flushAllDrafts,
  markCleanExit,
  markUncleanExit,
} from "../../src/lib/exit-session";
import { useWorkspace } from "../../src/store/workspace";
import { writeTextFile } from "../../src/lib/fs";

function tab(path: string, extra: Partial<OpenTab> = {}): OpenTab {
  return {
    path,
    content: "# 正文",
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

beforeEach(() => {
  // #404：应用数据根由 `app_data_root` 解析（便携模式下不是 Roaming），其余命令默认成功
  invokeMock.mockReset().mockImplementation(async (cmd: string) => {
    if (cmd === "app_data_root") return "/appdata";
    return undefined;
  });
  // session.json 走 `fs.writeTextFile`（不是 journal IO），断言要看这个 mock
  vi.mocked(writeTextFile).mockClear();
  __resetJournalHealth();
  __setJournalIo(null); // 用默认 IO：这才是生产走的那条
  __resetSession();
  useWorkspace.setState({ openTabs: [], activeTabPath: null } as never);
});

describe("#365 默认 IO 的命令名", () => {
  it("写草稿用 write_recovery_file，删草稿用 delete_path（写错命令名会静默失败）", async () => {
    const written = await writeDraftNow({ path: "/w/a.md", isUntitled: false, content: "x" });
    expect(written).toBe(true);
    expect(invokeMock).toHaveBeenCalledWith(
      "write_recovery_file",
      expect.objectContaining({ path: expect.stringContaining("/drafts/") }),
    );

    await clearDraft("/w/a.md");

    expect(invokeMock).toHaveBeenCalledWith(
      "delete_path",
      expect.objectContaining({ path: expect.stringContaining("/drafts/") }),
    );
  });

  it("删除失败时不清记账：下一次 clearDraft 仍会重试", async () => {
    await writeDraftNow({ path: "/w/a.md", isUntitled: false, content: "x" });
    // 只让 delete_path 失败：一次性 mock 会先被 app_data_root 吃掉（#404）
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === "app_data_root") return "/appdata";
      if (cmd === "delete_path") throw new Error("locked");
      return undefined;
    });

    await clearDraft("/w/a.md"); // 第一次：失败
    invokeMock.mockImplementation(async (cmd: string) =>
      cmd === "app_data_root" ? "/appdata" : undefined,
    );
    await clearDraft("/w/a.md"); // 第二次：必须真的再发一次 delete_path

    const deleteCalls = invokeMock.mock.calls.filter((c) => c[0] === "delete_path");
    expect(deleteCalls).toHaveLength(2);
  });
});

describe("#409 草稿身份（docId）", () => {
  it("编辑防抖写出的草稿带上 docId（改名后孤儿判定靠它认同一份文档）", async () => {
    vi.useFakeTimers();
    try {
      useWorkspace.setState({
        openTabs: [tab("/w/a.md", { docId: "doc-a", content: "" })],
        activeTabPath: "/w/a.md",
      } as never);
      useWorkspace.getState().setContent("改过的正文");
      await vi.advanceTimersByTimeAsync(1_500);

      const call = invokeMock.mock.calls.filter((c) => c[0] === "write_recovery_file").pop();
      const payload = JSON.parse(String((call?.[1] as { content?: string })?.content));
      expect(payload.docId).toBe("doc-a");
      expect(payload.content).toBe("改过的正文");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("#365 多窗口隔离", () => {
  it("窗口 label 来自 getCurrentWindow()，草稿落在 recovery/<label>/ 下", async () => {
    await ensureWindowLabel();
    const ok = await writeDraftNow({ path: "/w/a.md", isUntitled: false, content: "x" });
    expect(ok).toBe(true);

    const writeCall = invokeMock.mock.calls.find((c) => c[0] === "write_recovery_file");
    expect(String(writeCall?.[1]?.path)).toContain("/recovery/inkling-test/drafts/");
  });

  it("两个不同 label 各写自己的 session.json（草稿隔离不等于标记隔离）", async () => {
    const files = new Map<string, string>();
    const memIo = {
      writeTextFile: async (path: string, content: string) => {
        files.set(path, content);
      },
      appDataDir: async () => "/appdata",
      removeFile: async (path: string) => {
        files.delete(path);
      },
    };
    __setJournalIo(memIo);

    __resetSession("inkling-a");
    useWorkspace.setState({ openTabs: [tab("/w/a.md")] } as never);
    await flushAllDrafts({ durability: "sync" });
    await markUncleanExit();

    __resetSession("inkling-b");
    __setJournalIo(memIo);
    useWorkspace.setState({ openTabs: [tab("/w/b.md")] } as never);
    await flushAllDrafts({ durability: "sync" });
    await markUncleanExit();

    const sessionCalls = invokeMock.mock.calls.filter(
      (c) => c[0] === "write_recovery_file" && String(c[1]?.path).endsWith("/session.json"),
    );
    const byPath = new Map(
      sessionCalls.map((c) => [String(c[1].path), JSON.parse(String(c[1].content))]),
    );
    // 两个 window 的标记各写各的文件，不互相覆盖
    expect(byPath.get("/appdata/recovery/inkling-a/session.json")?.windowLabel).toBe("inkling-a");
    expect(byPath.get("/appdata/recovery/inkling-b/session.json")?.windowLabel).toBe("inkling-b");
  });

  it("干净退出（没有任何 dirty tab）也要落在自己的 label 目录，不能写回 main", async () => {
    // 这条锁的是真实回归：干净路径不写草稿 → 没人初始化 label → 标记落到 recovery/main
    const files = new Map<string, string>();
    __setJournalIo({
      writeTextFile: async (path, content) => {
        files.set(path, content);
      },
      appDataDir: async () => "/appdata",
      removeFile: async (path) => {
        files.delete(path);
      },
    });
    __resetSession(); // 不注入 label：必须由 getCurrentWindow().label 提供（mock = inkling-test）
    useWorkspace.setState({ openTabs: [tab("/w/a.md", { dirty: false })] } as never);

    await markCleanExit();

    const paths = invokeMock.mock.calls
      .filter((c) => c[0] === "write_recovery_file" && String(c[1]?.path).endsWith("/session.json"))
      .map((c) => String(c[1].path));
    expect(paths).toContain("/appdata/recovery/inkling-test/session.json");
    expect(paths).not.toContain("/appdata/recovery/main/session.json");
  });
});

describe("#365 草稿元信息与清理时机", () => {
  it("无标题草稿写出 isUntitled:true（写死 false 会让 5b 当成有路径的文档恢复）", async () => {
    const files = new Map<string, string>();
    __setJournalIo({
      writeTextFile: async (path, content) => {
        files.set(path, content);
      },
      appDataDir: async () => "/appdata",
      removeFile: async (path) => {
        files.delete(path);
      },
    });
    __resetSession("main");

    useWorkspace.setState({
      openTabs: [tab("untitled-1", { isUntitled: true, content: "草稿正文" })],
      activeTabPath: "untitled-1",
    } as never);
    // 走真实的 setContent（生产入口），不是直接调 scheduleDraft
    useWorkspace.getState().setContent("草稿正文 2");

    await flushAllDrafts({ durability: "sync" });

    // 未命名 tab 的草稿键在 base 后带随机后缀（与可复用的 `untitled-N` 解耦）
    const key = draftFileKey("untitled-1");
    const file = [...files.keys()].find(
      (k) => k.startsWith("/appdata/recovery/main/drafts/") && k.slice(k.lastIndexOf("/") + 1).startsWith(`${key}-`),
    );
    expect(file).toBeDefined();
    const draft = JSON.parse(files.get(file!)!);
    expect(draft.isUntitled).toBe(true);
    expect(draft.content).toBe("草稿正文 2");
  });

  it("保存期间又有输入：草稿必须保留，且内容是新的那份", async () => {
    const files = new Map<string, string>();
    __setJournalIo({
      writeTextFile: async (path, content) => {
        files.set(path, content);
      },
      appDataDir: async () => "/appdata",
      removeFile: async (path) => {
        files.delete(path);
      },
    });
    __resetSession("main");

    const DOC = "/w/a.md";
    useWorkspace.setState({
      openTabs: [tab(DOC, { diskContent: "基线", diskMtime: 5 })],
      activeTabPath: DOC,
      currentFile: DOC,
      currentContent: "# 正文",
      dirty: true,
    } as never);
    await flushAllDrafts({ durability: "sync" });
    const draftFile = `/appdata/recovery/main/drafts/${draftFileKey(DOC)}.json`;

    let release!: (v: unknown) => void;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    const { saveDocument } = await import("../../src/lib/fs");
    vi.mocked(saveDocument).mockReturnValueOnce(gate as never);

    const saving = useWorkspace.getState().saveTab(DOC, { interactive: true });
    // 保存挂起期间又敲了字
    useWorkspace.getState().setContent("# 保存期间的新输入");
    release({ kind: "written", stat: { mtimeUs: 9_000, size: 12 }, foreignWrite: false });
    await saving;

    // 那次保存写下去的是旧内容 → 不能删草稿，否则这段新输入没有任何崩溃副本
    await flushAllDrafts({ durability: "sync" });
    expect(files.has(draftFile)).toBe(true);
    expect(JSON.parse(files.get(draftFile)!).content).toBe("# 保存期间的新输入");
  });

  it("保存成功后清掉草稿（内容已落盘，副本没有价值）", async () => {
    const files = new Map<string, string>();
    __setJournalIo({
      writeTextFile: async (path, content) => {
        files.set(path, content);
      },
      appDataDir: async () => "/appdata",
      removeFile: async (path) => {
        files.delete(path);
      },
    });
    __resetSession("main");

    const DOC = "/w/a.md";
    useWorkspace.setState({
      openTabs: [tab(DOC, { diskContent: "基线", diskMtime: 5 })],
      activeTabPath: DOC,
      currentFile: DOC,
      currentContent: "# 正文",
      dirty: true,
    } as never);
    await flushAllDrafts({ durability: "sync" });
    const draftFile = `/appdata/recovery/main/drafts/${draftFileKey(DOC)}.json`;
    expect(files.has(draftFile)).toBe(true);

    await useWorkspace.getState().saveTab(DOC, { interactive: true });

    expect(files.has(draftFile)).toBe(false);
    expect(useWorkspace.getState().openTabs[0].dirty).toBe(false);
  });

  it("reloadFile（用户选择丢弃本地修改）后草稿被删除，不会给出「可恢复」的假提示", async () => {
    const files = new Map<string, string>();
    __setJournalIo({
      writeTextFile: async (path, content) => {
        files.set(path, content);
      },
      appDataDir: async () => "/appdata",
      removeFile: async (path) => {
        files.delete(path);
      },
    });
    __resetSession("main");

    const DOC = "/w/a.md";
    useWorkspace.setState({
      openTabs: [tab(DOC)], // dirty
      activeTabPath: DOC,
      currentFile: DOC,
      currentContent: "# 正文",
    } as never);
    await flushAllDrafts({ durability: "sync" });
    const draftFile = `/appdata/recovery/main/drafts/${draftFileKey(DOC)}.json`;
    expect(files.has(draftFile)).toBe(true);

    await useWorkspace.getState().reloadFile(DOC);

    expect(files.has(draftFile)).toBe(false);
    expect(useWorkspace.getState().openTabs[0].dirty).toBe(false);
  });
});
