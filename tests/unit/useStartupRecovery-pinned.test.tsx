// 启动恢复弹窗的文案口径（#409 §7.2）
//
// 「关闭时显式保留」的副本会跨正常退出存活；若仍用「上次未正常退出」的文案，
// 每次正常启动都会用崩溃口径打扰用户，还会让「丢弃」看起来像在丢崩溃残留。

import { renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  beginSession: vi.fn(async () => ({ cleanExit: false })),
  findRecoverableDrafts: vi.fn(async () => [] as Array<Record<string, unknown>>),
  cleanupExpiredDrafts: vi.fn(async () => 0),
  applyRecovery: vi.fn(async () => ({ restoredPaths: [] as string[] })),
  discardDrafts: vi.fn(async () => 0),
  markDraftsHandled: vi.fn(async () => {}),
  message: vi.fn(async (..._args: unknown[]) => "稍后"),
  takePortableMigration: vi.fn(async () => null),
  newWindowPath: vi.fn((): string | null => null),
}));

vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ message: mocks.message }));
vi.mock("../../src/lib/session-recovery", () => ({
  applyRecovery: mocks.applyRecovery,
  beginSession: mocks.beginSession,
  cleanupExpiredDrafts: mocks.cleanupExpiredDrafts,
  discardDrafts: mocks.discardDrafts,
  findRecoverableDrafts: mocks.findRecoverableDrafts,
  markDraftsHandled: mocks.markDraftsHandled,
}));
vi.mock("../../src/lib/appDataRoot", () => ({
  portableMigrationMessage: () => ({ text: "", kind: "info" }),
  takePortableMigration: mocks.takePortableMigration,
}));
vi.mock("../../src/lib/newWindow", () => ({
  getNewWindowFilePath: mocks.newWindowPath,
}));

import { useStartupRecovery } from "../../src/lib/useStartupRecovery";

function draft(title: string, pinned: boolean) {
  return {
    draftId: title,
    sessionId: "s1",
    tabPath: `/w/${title}`,
    isUntitled: false,
    title,
    content: "内容",
    pinned,
    updatedAt: 1,
  };
}

beforeEach(() => {
  mocks.message.mockClear().mockResolvedValue("稍后");
  mocks.findRecoverableDrafts.mockReset().mockResolvedValue([]);
  mocks.beginSession.mockClear();
  mocks.newWindowPath.mockReset().mockReturnValue(null);
});

describe("#409 启动恢复弹窗文案", () => {
  it("只有保留副本时不说「上次未正常退出」", async () => {
    mocks.findRecoverableDrafts.mockResolvedValue([draft("kept.md", true)]);
    renderHook(() => useStartupRecovery());

    await waitFor(() => expect(mocks.message).toHaveBeenCalled());
    const [text, options] = mocks.message.mock.calls[0];
    expect(String(text)).toContain("保留的恢复副本");
    expect(String(text)).not.toContain("未正常退出");
    expect((options as { title?: string }).title).toBe("保留的恢复副本");
  });

  it("「在新窗口打开」派生的窗口不弹恢复提示（不能让它列/丢主窗口的副本）", async () => {
    mocks.newWindowPath.mockReturnValue("/w/opened.md");
    mocks.findRecoverableDrafts.mockResolvedValue([draft("kept.md", true)]);
    renderHook(() => useStartupRecovery());

    // 会话标记照写（该窗口仍要有崩溃检测），但绝不弹全局恢复弹窗
    await waitFor(() => expect(mocks.beginSession).toHaveBeenCalled());
    await waitFor(() => expect(mocks.cleanupExpiredDrafts).toHaveBeenCalled());
    expect(mocks.message).not.toHaveBeenCalled();
  });

  it("混合场景仍按崩溃口径提示（并列出保留副本）", async () => {
    mocks.findRecoverableDrafts.mockResolvedValue([
      draft("kept.md", true),
      draft("crash.md", false),
    ]);
    renderHook(() => useStartupRecovery());

    await waitFor(() => expect(mocks.message).toHaveBeenCalled());
    const [text] = mocks.message.mock.calls[0];
    expect(String(text)).toContain("上次未正常退出");
    expect(String(text)).toContain("kept.md");
    expect(String(text)).toContain("crash.md");
  });
});
