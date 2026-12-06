// 隐私模式设置（#409 §8.7）：持久化、默认值、投射到草稿通道

import { beforeEach, describe, expect, it, vi } from "vitest";

// 浏览器 / 测试环境：草稿通道与恢复区都不可用，设置本身仍需正确投射到内存开关
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => false }));

import { draftWritesAllowed } from "../../src/lib/draft-journal";
import { initPrivacyMode, useSettings } from "../../src/store/settings";

const STORAGE_KEY = "inkling-settings";

async function flushAsync(): Promise<void> {
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

beforeEach(async () => {
  window.localStorage.clear();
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
