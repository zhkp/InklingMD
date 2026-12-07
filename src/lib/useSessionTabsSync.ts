// `session.tabs` 元数据的节流同步（#409 项 4）
//
// store 每次输入都会触发订阅：每次按键写一次 `session.json` 既浪费也可能与退出写交错，
// 因此按 1s 防抖合并；退出那一刻由 `markCleanExit` / `markUncleanExit` 同步补一份终态。

import { useEffect } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { trackSessionTabs, writeSessionTabsSnapshot } from "./session-tabs";
import { useWorkspace } from "../store/workspace";

export const SESSION_TABS_DEBOUNCE_MS = 1_000;

export function useSessionTabsSync(): void {
  useEffect(() => {
    if (!isTauri()) return;
    let timer: number | undefined;
    const flush = () => {
      if (timer !== undefined) {
        window.clearTimeout(timer);
        timer = undefined;
      }
      // 写失败只影响孤儿判定（多留不少删），不打扰用户
      void writeSessionTabsSnapshot();
    };
    const schedule = () => {
      if (timer !== undefined) window.clearTimeout(timer);
      timer = window.setTimeout(flush, SESSION_TABS_DEBOUNCE_MS);
    };

    trackSessionTabs(useWorkspace.getState());
    schedule();
    const unsubscribe = useWorkspace.subscribe((state) => {
      trackSessionTabs(state);
      schedule();
    });
    // 设计 §8.2：页面隐藏 / 卸载时立即刷一次账。草稿在 blur / hidden 已经是 sync 落盘，
    // 账若还停在 1s 之前，就会出现「草稿在、账里没这个 tab」→ 误判孤儿
    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") flush();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("beforeunload", flush);
    return () => {
      unsubscribe();
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("beforeunload", flush);
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, []);
}
