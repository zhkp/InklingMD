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
import { closeTabWithConfirm, keepCopiesForClose } from "../../lib/close-tab";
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
  const closeOthers = useWorkspace((s) => s.closeOthers);
  const closeToRight = useWorkspace((s) => s.closeToRight);
  const closeAll = useWorkspace((s) => s.closeAll);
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

  /** 关闭单个：未保存时进入「保存 / 丢弃 / 取消 + 可选保留副本」决策 */
  const handleClose = async (t: OpenTab) => {
    await closeTabWithConfirm(t.path);
    onClose();
  };

  /**
   * 批量关闭的「保留副本」步骤（#409 §7.2）：一次询问 → 按序为每个 dirty tab 立即写
   * pinned 副本 → 全部成功才真正关闭；任一失败则整批不关（不能承诺没落盘的副本）。
   * 只让**实际写成功副本的 path** 跳过清理：干净 tab 仍要清草稿与 cursor。
   * 隐私模式下不提供这个选项（写副本等于违背「不把正文写到磁盘」）。
   */
  const closeBatch = async (
    closingPaths: string[],
    close: (keepDraftPaths: ReadonlySet<string>) => void,
  ): Promise<void> => {
    const dirtyPaths = closingPaths.filter((path) =>
      useWorkspace.getState().openTabs.some((t) => t.path === path && t.dirty),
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
        close(result.keptPaths);
        // 整批关闭成功后才释放 path→草稿键 / pinned 登记：失败时 tab 还开着，
        // 必须让它后续的自动写 / 保存继续管理已写出的副本（#452 评审阻塞项 2）
        releaseKeptDraftRegistrations(result.keptPaths);
        onClose();
        return;
      }
    }
    close(NO_KEPT_PATHS);
    onClose();
  };

  /** 关闭其他，未保存的逐个确认 */
  const handleCloseOthers = async () => {
    const before = useWorkspace.getState().openTabs;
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
    await closeBatch(closing, (keepDraftPaths) => closeOthers(tab.path, { keepDraftPaths }));
  };

  /** 关闭右侧，未保存的逐个确认 */
  const handleCloseToRight = async () => {
    const before = useWorkspace.getState().openTabs;
    const idx = before.findIndex((t) => t.path === tab.path);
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
    await closeBatch(closing, (keepDraftPaths) => closeToRight(tab.path, { keepDraftPaths }));
  };

  /** 关闭全部，未保存的逐个确认 */
  const handleCloseAll = async () => {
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
    await closeBatch(closing, (keepDraftPaths) => closeAll({ keepDraftPaths }));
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
    <div className="tab-context-backdrop">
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
