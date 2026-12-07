// 隐私模式设置（#409 §8.7）：持久化、默认值、投射到草稿通道

import { beforeEach, describe, expect, it, vi } from "vitest";

// 浏览器 / 测试环境：草稿通道与恢复区都不可用，设置本身仍需正确投射到内存开关
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => false }));

// 隐私清理走 session-recovery：这里用可替换结果验证「清理失败必须可见」
const purgeMock = vi.hoisted(() => ({
  result: { deleted: 0, failed: 0, unknown: false } as {
    deleted: number;
    failed: number;
    unknown: boolean;
  },
  reject: false,
}));
vi.mock("../../src/lib/session-recovery", () => ({
  purgeWindowDrafts: async () => {
    if (purgeMock.reject) throw new Error("EIO: purge failed");
    return purgeMock.result;
  },
}));

import { draftWritesAllowed } from "../../src/lib/draft-journal";
import { initPrivacyMode, useSettings } from "../../src/store/settings";
import { useUI } from "../../src/store/ui";

const STORAGE_KEY = "inkling-settings";

async function flushAsync(): Promise<void> {
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

beforeEach(async () => {
  window.localStorage.clear();
  purgeMock.result = { deleted: 0, failed: 0, unknown: false };
  purgeMock.reject = false;
  useUI.getState().dismissNotice();
  useSettings.getState().reset();
  await flushAsync();
  await initPrivacyMode();
});

describe("#409 隐私模式设置", () => {
  it("默认关闭，草稿通道默认可用", () => {
    expect(useSettings.getState().privacyNoDraftOnDisk).toBe(false);
    expect(draftWritesAllowed()).toBe(true);
  });

  it("开启后持久化并关闭草稿通道；关闭后恢复", async () => {
    useSettings.getState().setPrivacyNoDraftOnDisk(true);
    await flushAsync();

    expect(useSettings.getState().privacyNoDraftOnDisk).toBe(true);
    expect(draftWritesAllowed()).toBe(false);
    expect(JSON.parse(window.localStorage.getItem(STORAGE_KEY)!).privacyNoDraftOnDisk).toBe(true);

    useSettings.getState().setPrivacyNoDraftOnDisk(false);
    await flushAsync();

    expect(draftWritesAllowed()).toBe(true);
    expect(JSON.parse(window.localStorage.getItem(STORAGE_KEY)!).privacyNoDraftOnDisk).toBe(false);
  });

  it("清理失败：可见提示失败条数，不谎报已清空", async () => {
    purgeMock.result = { deleted: 1, failed: 2, unknown: false };

    useSettings.getState().setPrivacyNoDraftOnDisk(true);
    await flushAsync();

    expect(useSettings.getState().privacyNoDraftOnDisk).toBe(true);
    expect(draftWritesAllowed()).toBe(false);
    expect(useUI.getState().notice?.text).toContain("2 份恢复副本未能删除");
  });

  it("无法确认清理结果：可见提示重试，不谎称已清空", async () => {
    purgeMock.result = { deleted: 0, failed: 0, unknown: true };

    useSettings.getState().setPrivacyNoDraftOnDisk(true);
    await flushAsync();

    expect(useUI.getState().notice?.text).toContain("无法确认恢复副本是否已清除");
  });

  it("清理异常：可见提示失败，不静默", async () => {
    purgeMock.reject = true;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      useSettings.getState().setPrivacyNoDraftOnDisk(true);
      await flushAsync();

      expect(draftWritesAllowed()).toBe(false);
      expect(useUI.getState().notice?.text).toContain("清除恢复副本失败");
    } finally {
      warn.mockRestore();
    }
  });

  it("持久化里的非法值（非布尔）按默认关闭处理", async () => {
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ privacyNoDraftOnDisk: "yes" }),
    );
    vi.resetModules();

    const fresh = await import("../../src/store/settings");
    expect(fresh.useSettings.getState().privacyNoDraftOnDisk).toBe(false);
  });
});
