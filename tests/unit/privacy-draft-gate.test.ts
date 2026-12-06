// 隐私模式（#409 §8.7）：不把正文写到磁盘时，草稿通道必须完全关闭

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ label: "main" }) }));

import {
  __resetSession,
  __setJournalIo,
  clearOnDiskDraftSnapshot,
  DRAFT_DEBOUNCE_MS,
  draftWritesAllowed,
  keepDraftOnClose,
  lastDraftWriteOutcome,
  scheduleDraft,
  setDraftWritesEnabled,
  writeDraftNow,
} from "../../src/lib/draft-journal";

const files = new Map<string, string>();

beforeEach(() => {
  files.clear();
  vi.useFakeTimers();
  __resetSession("main");
  __setJournalIo({
    appDataDir: async () => "/appdata",
    writeTextFile: async (path, content) => {
      files.set(path, content);
    },
    removeFile: async (path) => {
      files.delete(path);
    },
  });
});

afterEach(() => {
  __setJournalIo(null);
  vi.useRealTimers();
});

describe("#409 隐私模式：草稿通道关闭", () => {
  it("关闭后编辑防抖写不再落盘，writeDraftNow 返回 false 且 outcome 为 privacy", async () => {
    setDraftWritesEnabled(false);
    expect(draftWritesAllowed()).toBe(false);

    scheduleDraft({ path: "/w/a.md", isUntitled: false, content: "敏感正文" });
    await vi.advanceTimersByTimeAsync(DRAFT_DEBOUNCE_MS + 100);

    const written = await writeDraftNow({ path: "/w/a.md", isUntitled: false, content: "敏感正文" });

    expect(written).toBe(false);
    expect(lastDraftWriteOutcome.get("/w/a.md")).toBe("privacy");
    expect(files.size).toBe(0);
  });

  it("隐私模式下「保留副本」直接失败，不产生任何文件", async () => {
    setDraftWritesEnabled(false);
    const ok = await keepDraftOnClose({
      path: "/w/kept.md",
      isUntitled: false,
      content: "不该落盘",
    });
    expect(ok).toBe(false);
    expect(files.size).toBe(0);
  });

  it("重新开启后写盘恢复；清理过的旧键不会让新内容写回旧文件", async () => {
    const ok = await writeDraftNow({ path: "untitled-1", isUntitled: true, content: "旧正文" });
    expect(ok).toBe(true);
    const oldFile = [...files.keys()][0];

    // 模拟隐私清理：文件被删、内存登记被丢
    setDraftWritesEnabled(false);
    files.clear();
    clearOnDiskDraftSnapshot();
    setDraftWritesEnabled(true);

    expect(await writeDraftNow({ path: "untitled-1", isUntitled: true, content: "新正文" })).toBe(true);
    const newFile = [...files.keys()][0];
    // 未命名草稿的键带随机后缀：旧键被丢弃后不会再写回同一份（已删的）文件
    expect(newFile).not.toBe(oldFile);
    expect(JSON.parse(files.get(newFile)!).content).toBe("新正文");
  });
});
