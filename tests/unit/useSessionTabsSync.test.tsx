// session.tabs 同步 hook（#409 项 4）：防抖、卸载清定时器、hidden 立即刷

import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  trackSessionTabs: vi.fn(),
  writeSessionTabsSnapshot: vi.fn(async () => true),
}));

vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true }));
vi.mock("../../src/lib/session-tabs", () => ({
  trackSessionTabs: mocks.trackSessionTabs,
  writeSessionTabsSnapshot: mocks.writeSessionTabsSnapshot,
}));

import { SESSION_TABS_DEBOUNCE_MS, useSessionTabsSync } from "../../src/lib/useSessionTabsSync";
import { useWorkspace } from "../../src/store/workspace";

beforeEach(() => {
  vi.useFakeTimers();
  mocks.trackSessionTabs.mockClear();
  mocks.writeSessionTabsSnapshot.mockClear();
  useWorkspace.setState({ openTabs: [], activeTabPath: null } as never);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("#409 session.tabs 同步 hook", () => {
  it("挂载后调度一次写；防抖窗口内多次变化只写一次", async () => {
    renderHook(() => useSessionTabsSync());

    // 挂载即排一次（空账也要落，方便退出一致）
    act(() => {
      useWorkspace.setState({ openTabs: [{ path: "/w/a.md" }] } as never);
      useWorkspace.setState({ openTabs: [{ path: "/w/a.md" }, { path: "/w/b.md" }] } as never);
    });
    expect(mocks.writeSessionTabsSnapshot).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(SESSION_TABS_DEBOUNCE_MS);
    });

    // 挂载 + 两次变化合并成一次（挂载那次被后续 schedule 覆盖，只留最后一次）
    expect(mocks.writeSessionTabsSnapshot).toHaveBeenCalledTimes(1);
  });

  it("卸载后清掉定时器，不再写盘", async () => {
    const { unmount } = renderHook(() => useSessionTabsSync());
    unmount();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(SESSION_TABS_DEBOUNCE_MS * 2);
    });

    expect(mocks.writeSessionTabsSnapshot).not.toHaveBeenCalled();
  });

  it("页面 hidden 立即刷账，不等防抖窗口", () => {
    renderHook(() => useSessionTabsSync());

    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => "hidden",
    });
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });

    expect(mocks.writeSessionTabsSnapshot).toHaveBeenCalledTimes(1);
  });
});
