// 保存逻辑：Ctrl/Cmd+S 手动保存 + **按 path 独立防抖**的自动保存（#364）
//
// 旧实现只订阅「活跃 tab 是否 dirty」：保存期间若又有输入，保存完 tab 仍是 dirty，
// 派生值不变 → effect 不重跑 → 该 path 再也不会排下一次保存；同一 path 继续编辑
// 也不会重置 2s。现在订阅键带上 `pathRevs` 的内容版本，任何一次真实编辑都会让
// 该 path 的防抖重新计时。

import { useEffect, useRef, useState } from "react";
import { flushMarkdownPublishersForPath } from "../components/Editor/markdown-publisher";
import { useWorkspace } from "../store/workspace";
import { useExportFeedback } from "../store/exportFeedback";
import { useConflict } from "../store/conflict";
import { getPathRev } from "../store/workspace/shared";

const BASE_AUTOSAVE_DEBOUNCE_MS = 2000;
const MAX_AUTOSAVE_DEBOUNCE_MS = 60000;

/**
 * 挂载后监听：
 * - 全局 Ctrl/Cmd+S → 立即保存当前 tab；
 * - 每个 dirty tab 独立 2s 防抖（指数退避 2s→4s→…→60s），逐个 `saveTab(path, {interactive:false})`。
 *   未命名草稿 / 已删除 / 冲突待处理的 tab 不进调度（非交互 `saveTab` 里也有同样的早退，双保险）。
 */
export function useAutoSave() {
  const saveTab = useWorkspace((s) => s.saveTab);

  // 订阅键：path + 内容版本 + dirty/saving/deleted/conflict/untitled。
  // 带 rev 是必须的：保存期间的新输入不改变 dirty 派生值，只有 rev 会变。
  const saveKey = useWorkspace((s) =>
    s.openTabs
      .map(
        (t) =>
          // 不带 `saving`：保存开始/结束都会改变它，会让 effect 重跑并提前重排一次，
        // 把「失败后退避 4s」打回 2s（退避测试正是靠这条）
          // `lastSavedAt` 必须进键：Ctrl+S 保存期间继续输入时 rev/dirty 都不再变化，
          // 只有「保存完成」这个信号能唤醒调度，否则该 path 落定后不再排任何定时器
          `${t.path}#${getPathRev(t.path)}#${t.dirty ? 1 : 0}` +
          `${t.deletedOnDisk ? 1 : 0}${t.conflictPending ? 1 : 0}${t.isUntitled ? 1 : 0}` +
          `#${t.lastSavedAt ?? 0}`,
      )
      .join("|"),
  );

  // 连续失败次数：按 path 维护（issue #149），一个文件的失败退避不拖慢其它文件
  const failCountRef = useRef<Map<string, number>>(new Map());
  /** 每个 path 当前挂着的定时器 */
  const timersRef = useRef<Map<string, number>>(new Map());
  /** 每个 path 上次调度时的内容版本：rev 没变就不重置它的防抖 */
  const seenRevRef = useRef<Map<string, number>>(new Map());
  // 递增后重跑 effect，把「失败后按退避重排」这件事交给同一段调度逻辑
  const [retryRevision, setRetryRevision] = useState(0);

  // 手动保存快捷键
  useEffect(() => {
    function onKeydown(e: KeyboardEvent) {
      const mod = e.ctrlKey || e.metaKey;
      // 排除 Alt/Shift，避免与 Ctrl/Cmd+Alt+S（源代码模式）等组合键冲突
      if (mod && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "s") {
        e.preventDefault();
        // #495 复审：PDF 导出反馈弹窗忙碌期间是模态态，手动保存让位（避免在
        // 整理/打印途中改动文件并诱发冲突弹窗叠在遮罩之下）
        if (useExportFeedback.getState().pdf.phase !== "idle") return;
        // #500 复审：文件冲突确认弹窗打开期间手动保存同样让位（避免在遮罩后
        // 继续覆盖/再弹冲突确认）
        if (useConflict.getState().conflict !== null) return;
        const activePath = useWorkspace.getState().activeTabPath;
        if (!activePath) return;
        // 先 flush 防抖窗口内的序列化，再保存，否则可能保存旧内容。
        // 只 flush 被保存的文档：分屏停在别的文件时，它的待发编辑不该在这里被同步
        // 全文序列化（#431 评审——保存路径残留的无作用域 flush 会抵消本 PR 的收敛）
        flushMarkdownPublishersForPath(activePath);
        void saveTab(activePath, { interactive: true });
      }
    }
    window.addEventListener("keydown", onKeydown);
    return () => window.removeEventListener("keydown", onKeydown);
  }, [saveTab]);

  // 按 path 独立调度
  useEffect(() => {
    const clearTimer = (path: string) => {
      const timer = timersRef.current.get(path);
      if (timer !== undefined) window.clearTimeout(timer);
      timersRef.current.delete(path);
    };

    const schedule = (path: string) => {
      const fails = failCountRef.current.get(path) ?? 0;
      const delay =
        fails === 0
          ? BASE_AUTOSAVE_DEBOUNCE_MS
          : Math.min(MAX_AUTOSAVE_DEBOUNCE_MS, BASE_AUTOSAVE_DEBOUNCE_MS * Math.pow(2, fails));

      const timer = window.setTimeout(async () => {
        timersRef.current.delete(path);
        // 定时器到点时可能又有新输入：与手动保存同样先 flush，避免保存旧内容（PR #34 review）。
        // 同样按 path 收敛，别顺带把分屏大文档的全文同步序列化（#431 评审）
        flushMarkdownPublishersForPath(path);
        try {
          await saveTab(path, { interactive: false });
          const tab = useWorkspace.getState().openTabs.find((t) => t.path === path);
          if (!tab) {
            // tab 已关闭：清理退避与版本记忆
            failCountRef.current.delete(path);
            seenRevRef.current.delete(path);
            return;
          }
          if (!tab.dirty && !tab.conflictPending) {
            failCountRef.current.delete(path);
            return;
          }
          // 仍是 dirty（保存期间又编辑了 / 写盘失败）：按退避再排一次
          if (tab.conflictPending || tab.deletedOnDisk) return; // 交给用户处理，不空转
          // 只有**真失败**才升级退避：成功但保存期间又有输入（仍 dirty）时保持 2s 基线，
          // 否则连续打字会把该 path 的自动保存一路放大到 60s
          if (tab.saveError) {
            failCountRef.current.set(path, Math.min((failCountRef.current.get(path) ?? 0) + 1, 6));
          }
          setRetryRevision((revision) => revision + 1);
        } catch {
          failCountRef.current.set(path, Math.min((failCountRef.current.get(path) ?? 0) + 1, 6));
          setRetryRevision((revision) => revision + 1);
        }
      }, delay);

      timersRef.current.set(path, timer);
    };

    const state = useWorkspace.getState();
    for (const tab of state.openTabs) {
      // 未命名草稿（交互另存为才有意义）、已删除、冲突待处理：不进调度
      // 恢复/合并出来的 tab 在用户动手之前不自动保存：基线是恢复时刻的磁盘内容，
      // 直接写盘会把停机期间的外部修改静默覆盖
      if (tab.recovered) continue;
      if (!tab.dirty || tab.saving || tab.isUntitled) continue;
      if (tab.deletedOnDisk || tab.conflictPending) continue;

      const rev = getPathRev(tab.path);
      if (seenRevRef.current.get(tab.path) === rev && timersRef.current.has(tab.path)) {
        continue; // 内容版本没变：保留已有防抖，不重置
      }
      seenRevRef.current.set(tab.path, rev);
      clearTimer(tab.path);
      schedule(tab.path);
    }

    // 不再 dirty / 已关闭的 path：撤掉定时器
    for (const path of [...timersRef.current.keys()]) {
      const tab = state.openTabs.find((t) => t.path === path);
      if (!tab || !tab.dirty || tab.saving || tab.deletedOnDisk || tab.conflictPending) {
        clearTimer(path);
      }
    }

    // 注意：**不能**在这里清空全部定时器。effect 每次重跑（任何 tab 的 rev 变化）都会
    // 执行 cleanup，清空会让所有 path 的防抖一起重来 —— A 里连续输入会把 B 的保存
    // 无限推迟（饥饿）。这里只做「不再符合条件的 path」的清理（见上方循环）。
  }, [saveKey, retryRevision, saveTab]);

  // 卸载时清空所有定时器（单独一个 effect，只跑一次 cleanup）
  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      for (const timer of timers.values()) window.clearTimeout(timer);
      timers.clear();
    };
  }, []);
}
