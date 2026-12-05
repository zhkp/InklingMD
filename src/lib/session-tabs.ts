// `session.tabs` 元数据（#409 项 4，写入侧）
//
// 恢复区 `session.json` 除了「上次是否正常退出」，还要如实记下本次会话打开了哪些 tab、
// 顺序、是否 dirty、文档身份与最近激活时间——这些是后续「孤儿 draft 判定」（§8.3）与
// cursor 正常退出清理（§8.3）的唯一依据。
//
// 本片只负责**把这份元数据写对**，不据此删除任何东西：读侧的孤儿判定留给下一片，
// 避免在「先把账记准」之前动删除逻辑。

import { isTauri } from "@tauri-apps/api/core";
import { currentSessionStartedAt } from "./draft-journal";
import { updateSessionTabs } from "./session-recovery";
import { useWorkspace } from "../store/workspace";

export interface SessionTab {
  path: string;
  docId?: string;
  isUntitled: boolean;
  dirty: boolean;
  /**
   * 最近一次**成为激活 tab** 的时间（ms）。
   *
   * 不按「正文是否变化」更新：store 每次输入都会触发订阅，逐键比较整篇正文在大文档下
   * 代价过高。对孤儿判定的用途（哪些 tab 最近被用过）来说，激活时间已经足够。
   */
  lastAccess: number;
}

/** path → 最近激活时间；tab 关闭时同步移除 */
const accessTimes = new Map<string, number>();
let lastActivePath: string | null = null;

/**
 * store 订阅回调：维护激活时间。
 *
 * 只做三件事：清掉已关闭 path、给新出现的 tab 记时间、激活切换时把新激活的 tab 推新。
 */
export function trackSessionTabs(
  state: { openTabs: Array<{ path: string }>; activeTabPath: string | null },
  now = Date.now(),
): void {
  const alive = new Set(state.openTabs.map((tab) => tab.path));
  for (const path of [...accessTimes.keys()]) {
    if (!alive.has(path)) accessTimes.delete(path);
  }
  for (const tab of state.openTabs) {
    if (!accessTimes.has(tab.path)) accessTimes.set(tab.path, now);
  }
  if (state.activeTabPath && state.activeTabPath !== lastActivePath) {
    accessTimes.set(state.activeTabPath, now);
  }
  lastActivePath = state.activeTabPath;
}

/** 当前 tab 列表的元数据快照（顺序 = `openTabs` 顺序，即 tabOrder） */
export function snapshotSessionTabs(now = Date.now()): SessionTab[] {
  const state = useWorkspace.getState();
  const startedAt = currentSessionStartedAt();
  return state.openTabs.map((tab) => ({
    path: tab.path,
    // 运行期身份：另存为会换 path 但不换 docId，孤儿判定不能只按 path 认人
    ...(tab.docId ? { docId: tab.docId } : {}),
    isUntitled: !!tab.isUntitled,
    dirty: !!tab.dirty,
    lastAccess: accessTimes.get(tab.path) ?? startedAt ?? now,
  }));
}

/** 把当前快照写进会话标记（非 Tauri / 无本会话标记时返回 false，不抛） */
export async function writeSessionTabsSnapshot(): Promise<boolean> {
  if (!isTauri()) return false;
  return updateSessionTabs(snapshotSessionTabs());
}

/** 仅供测试：重置激活时间追踪 */
export function __resetSessionTabs(): void {
  accessTimes.clear();
  lastActivePath = null;
}
