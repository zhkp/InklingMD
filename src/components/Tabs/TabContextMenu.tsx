// 标签页右键菜单
// 在标签页上右键时弹出：关闭/关闭其他/关闭右侧/全部关闭/复制路径
// 关闭未保存文件时弹确认，避免数据丢失

import { useEffect } from "react";
import { useWorkspace, type OpenTab } from "../../store/workspace";
import { flushMarkdownPublishersForPath } from "../Editor/markdown-publisher";
import { openInNewWindow } from "../../lib/newWindow";
import { askConfirmation, showMessage } from "../../lib/dialogs";
import { useContextMenuClamping } from "../../hooks/useContextMenuClamping";
import { useMenuA11y } from "../../hooks/useMenuA11y";
import { baseName } from "../../lib/path-utils";
import {
  closeTabWithConfirm,
  closingBatchDrifted,
  keepCopiesForClose,
  notifyCloseBusy,
  planKeptDraftRelease,
  tryBeginCloseDecision,
} from "../../lib/close-tab";
import { draftWritesAllowed, releaseKeptDraftRegistrations } from "../../lib/draft-journal";
import "./TabContextMenu.css";

/** 没有 path 需要跳过清理：复用同一个空集合，避免每次批量关闭都分配 */
const NO_KEPT_PATHS: ReadonlySet<string> = new Set();

interface TabContextMenuProps {
  /** 右键的目标 tab */
  tab: OpenTab;
  /** 菜单屏幕坐标 */
  x: number;
  y: number;
  onClose: () => void;
}

export function TabContextMenu({ tab, x, y, onClose }: TabContextMenuProps) {
  const closeTabs = useWorkspace((s) => s.closeTabs);
  const openTabs = useWorkspace((s) => s.openTabs);
  const splitOpen = useWorkspace((s) => s.splitOpen);
  const splitFile = useWorkspace((s) => s.splitFile);
  const currentFile = useWorkspace((s) => s.currentFile);

  const ref = useContextMenuClamping<HTMLDivElement>({ x, y });
  // #188：打开即聚焦首项 + 方向键导航
  useMenuA11y({ ref, enabled: true, focusFirstOnOpen: true });

  // 点击外部或 Esc 关闭
  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("mousedown", onDocClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDocClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  /** 关闭前先 flush **将被关闭的文档**并读取最新 tab 状态，
   *  否则窗口内关闭会静默丢弃未发布编辑（PR #34）。
   *  只按路径 flush：分屏/其他 tab 的待发编辑与本次关闭无关（#431 评审 B7）。 */
  const freshTabs = (paths: string[]) => {
    for (const path of paths) flushMarkdownPublishersForPath(path);
    return useWorkspace.getState().openTabs;
  };

  /** 批量关闭整体进入关闭决策互斥区：已有单关 / 另一批在跑时直接拒绝并提示 */
  const withCloseDecision = async (run: () => Promise<void>): Promise<void> => {
    const release = tryBeginCloseDecision();
    if (!release) {
      await notifyCloseBusy();
      return;
    }
    try {
      await run();
    } finally {
      release();
    }
  };

  /** 关闭单个：未保存时进入「保存 / 丢弃 / 取消 + 可选保留副本」决策 */
  const handleClose = async (t: OpenTab) => {
    await closeTabWithConfirm(t.path, t.docId);
    onClose();
  };

  /**
   * 批量关闭的「保留副本」步骤（#409 §7.2）：一次询问 → 按序为每个 dirty tab 立即写
   * pinned 副本 → 全部成功才真正关闭；任一失败则整批不关（不能承诺没落盘的副本）。
   * 只让**实际写成功副本的 path** 跳过清理：干净 tab 仍要清草稿与 cursor。
   * 关闭集合在确认时冻结；写盘期间新开 / 关闭 / 重排 tab，或编辑 / 保存了将被关闭的
   * tab，都取消整批关闭，不能按旧决定继续关（#452 复审阻塞项 2）。
   * 隐私模式下不提供这个选项（写副本等于违背「不把正文写到磁盘」）。
   */
  const closeBatch = async (
    closingPaths: string[],
    close: (confirmedPaths: readonly string[], keepDraftPaths: ReadonlySet<string>) => void,
  ): Promise<void> => {
    const frozenTabs = useWorkspace.getState().openTabs;
    const snapshot = {
      paths: frozenTabs.map((t) => t.path),
      closing: new Map(
        closingPaths.flatMap((path) => {
          const tab = frozenTabs.find((t) => t.path === path);
          return tab ? [[path, { content: tab.content, dirty: tab.dirty }] as const] : [];
        }),
      ),
    };
    const dirtyPaths = closingPaths.filter((path) =>
      frozenTabs.some((t) => t.path === path && t.dirty),
    );
    if (dirtyPaths.length > 0 && draftWritesAllowed()) {
      let keep = false;
      try {
        keep = await askConfirmation(
          `要为这 ${dirtyPaths.length} 个未保存标签页保留恢复副本吗？保留后可在「设置 → 恢复未保存内容」里找回。`,
          { title: "保留恢复副本", kind: "warning" },
        );
      } catch {
        keep = false;
      }
      if (keep) {
        const result = await keepCopiesForClose(dirtyPaths);
        if (!result.ok) {
          await showMessage(
            "无法建立恢复副本（可能已超过恢复空间上限或写盘失败），标签页未关闭。",
            { kind: "error", title: "关闭失败" },
          );
          return;
        }
        // 写盘是异步的：先把待发编辑刷进 store，再复核窗口是否仍与确认时一致
        for (const path of closingPaths) flushMarkdownPublishersForPath(path);
        if (closingBatchDrifted(snapshot, useWorkspace.getState().openTabs)) {
          await showMessage(
            "保留副本期间标签页有新的改动或已关闭，已取消关闭，请重试。",
            { kind: "warning", title: "关闭已取消" },
          );
          return;
        }
        close(closingPaths, result.keptPaths);
        // 只对**关闭后已不在 openTabs 里**的 kept path 释放登记（以实际状态为准，
        // 不信任 close 的返回值）：仍打开的 tab 必须保留 path→草稿键
        const { released, stillOpen } = planKeptDraftRelease(
          result.keptPaths,
          useWorkspace.getState().openTabs,
        );
        if (released.size > 0) releaseKeptDraftRegistrations(released);
        if (stillOpen.size > 0) {
          await showMessage(
            "部分标签页未能关闭，已保留恢复副本与标签页的关联。",
            { kind: "warning", title: "关闭未完全完成" },
          );
        }
        onClose();
        return;
      }
    }
    close(closingPaths, NO_KEPT_PATHS);
    onClose();
  };

  /** 关闭其他，未保存的逐个确认 */
  const handleCloseOthers = async () => {
    await withCloseDecision(async () => {
      const before = useWorkspace.getState().openTabs;
      // 菜单打开期间锚点 tab 可能被程序化关闭：此时必须整批 no-op，
      // 否则 `filter` 会得到「除锚点外的全部」，退化成关闭全部
      if (!before.some((t) => t.path === tab.path)) {
        onClose();
        return;
      }
      const closing = before.filter((t) => t.path !== tab.path).map((t) => t.path);
      const tabs = freshTabs(closing);
      const others = tabs.filter((t) => t.path !== tab.path);
      for (const t of others) {
        if (t.dirty) {
          const ok = await askConfirmation(
            `「${baseName(t.path)}」有未保存的修改，确定关闭吗？`,
            { title: "未保存修改确认", kind: "warning" },
          );
          if (!ok) return;
        }
      }
      await closeBatch(closing, (confirmedPaths, keepDraftPaths) =>
        closeTabs(confirmedPaths, { keepDraftPaths }),
      );
    });
  };

  /** 关闭右侧，未保存的逐个确认 */
  const handleCloseToRight = async () => {
    await withCloseDecision(async () => {
      const before = useWorkspace.getState().openTabs;
      const idx = before.findIndex((t) => t.path === tab.path);
      // 锚点已消失时 `slice(idx + 1)` 会从 0 开始，退化成关闭全部：必须整批 no-op
      if (idx === -1) {
        onClose();
        return;
      }
      const closing = before.slice(idx + 1).map((t) => t.path);
      const tabs = freshTabs(closing);
      const rights = tabs.slice(idx + 1);
      for (const t of rights) {
        if (t.dirty) {
          const ok = await askConfirmation(
            `「${baseName(t.path)}」有未保存的修改，确定关闭吗？`,
            { title: "未保存修改确认", kind: "warning" },
          );
          if (!ok) return;
        }
      }
      await closeBatch(closing, (confirmedPaths, keepDraftPaths) =>
        closeTabs(confirmedPaths, { keepDraftPaths }),
      );
    });
  };

  /** 关闭全部，未保存的逐个确认 */
  const handleCloseAll = async () => {
    await withCloseDecision(async () => {
      const before = useWorkspace.getState().openTabs;
      const closing = before.map((x) => x.path);
      for (const t of freshTabs(closing)) {
        if (t.dirty) {
          const ok = await askConfirmation(
            `「${baseName(t.path)}」有未保存的修改，确定关闭吗？`,
            { title: "未保存修改确认", kind: "warning" },
          );
          if (!ok) return;
        }
      }
      await closeBatch(closing, (confirmedPaths, keepDraftPaths) =>
        closeTabs(confirmedPaths, { keepDraftPaths }),
      );
    });
  };

  /** 复制文件路径到剪贴板 */
  const handleCopyPath = async () => {
    try {
      await navigator.clipboard.writeText(tab.path);
    } catch {
      // 忽略剪贴板权限失败
    }
    onClose();
  };

  /** 在分屏面板打开此 tab 作为对照 */
  const handleSplitOpen = () => {
    // 不允许把当前主文件再分屏（无对照意义）
    if (tab.path === currentFile) {
      onClose();
      return;
    }
    void splitOpen(tab.path);
    onClose();
  };

  /** 在新窗口打开此文件（桌面端创建独立窗口；浏览器回退忽略） */
  const handleOpenInNewWindow = async () => {
    const ok = await openInNewWindow(tab.path);
    if (!ok) {
      // 浏览器端无多窗口能力，提示用户
      await showMessage("多窗口仅在桌面端可用", { kind: "info" });
    }
    onClose();
  };

  const idx = openTabs.findIndex((t) => t.path === tab.path);
  const hasRight = idx < openTabs.length - 1;
  // 分屏菜单项可用性：当前主文件不可分屏；若已分屏且分屏的就是此 tab，则禁用
  const canSplit = tab.path !== currentFile && splitFile !== tab.path;

  // 计算菜单位置，避免溢出视口
  const style: React.CSSProperties = {
    left: x,
    top: y,
  };

  return (
    <div className="tab-context-backdrop" data-titlebar-overlay="">
      <div
        ref={ref}
        className="tab-context-menu"
        style={style}
        role="menu"
      >
        <button className="tab-context-item" role="menuitem" onClick={() => handleClose(tab)}>
          关闭
        </button>
        <button
          className="tab-context-item" role="menuitem"
          onClick={handleCloseOthers}
          disabled={openTabs.length <= 1}
        >
          关闭其他
        </button>
        <button
          className="tab-context-item" role="menuitem"
          onClick={handleCloseToRight}
          disabled={!hasRight}
        >
          关闭右侧
        </button>
        <button className="tab-context-item" role="menuitem" onClick={handleCloseAll}>
          全部关闭
        </button>
        <div className="tab-context-sep" />
        <button
          className="tab-context-item" role="menuitem"
          onClick={handleSplitOpen}
          disabled={!canSplit}
          title={canSplit ? "在右侧分屏面板打开此文件作为对照" : "当前主文件或已在分屏中"}
        >
          在分屏打开
        </button>
        <button
          className="tab-context-item" role="menuitem"
          onClick={() => void handleOpenInNewWindow()}
        >
          在新窗口打开
        </button>
        <button className="tab-context-item" role="menuitem" onClick={handleCopyPath}>
          复制路径
        </button>
      </div>
    </div>
  );
}

export default TabContextMenu;
