// 侧边栏外壳：工作区头部 + 新建菜单 + 最近打开 / 书签区块 + 文件树 + 右键菜单挂载
// 渲染与交互细节拆分（issue #50）：
// - 文件树窗口化容器 → WorkspaceFileTree.tsx
// - 树节点行 → FileTreeNode.tsx；右键菜单 → TreeContextMenu.tsx
// - 重命名 / 新建流程 → useRename.ts / useNewItem.ts
// - 最近打开 / 书签区块 → RecentFiles.tsx / Bookmarks.tsx
// 文件树与右键菜单之间通过自定义事件通信，避免 props 层层透传。

import { useEffect, useRef, useState } from "react";
import { useWorkspace } from "../../store/workspace";
import {
  useShortcuts,
  formatBinding,
  formatAriaKeyShortcuts,
} from "../../store/shortcuts";
import { openStandaloneFileEntry, openWorkspaceEntry } from "../../lib/openEntries";
import { useMenuA11y } from "../../hooks/useMenuA11y";
import {
  IconFilePlus,
  IconFileSearch,
  IconFileText,
  IconFolder,
  IconFolderPlus,
  IconPlus,
  IconSearch,
} from "../icons";
import { RecentFiles } from "./RecentFiles";
import { Bookmarks } from "./Bookmarks";
import { DeletedSnapshots } from "./DeletedSnapshots";
import { WorkspaceFileTree } from "./WorkspaceFileTree";
import { TreeContextMenu } from "./TreeContextMenu";
import { TREE_ACTION_EVENT, TREE_MENU_EVENT, type MenuPayload } from "./treeShared";
import "./Sidebar.css";

interface SidebarProps {
  /** 新建未命名草稿（由 App 注入：与 Ctrl/Cmd+N 共用建草稿 + 聚焦编辑区的逻辑，#498） */
  onNewDocument: () => void;
  /** 打开全局搜索面板（App 注入；独立渲染/单测可省略） */
  onOpenGlobalSearch?: () => void;
  /** 打开快速打开面板（App 注入） */
  onOpenQuickOpen?: () => void;
}

export function Sidebar({
  onNewDocument,
  onOpenGlobalSearch,
  onOpenQuickOpen,
}: SidebarProps) {
  const rootPath = useWorkspace((s) => s.rootPath);
  const tree = useWorkspace((s) => s.tree);
  const workspaceLoading = useWorkspace((s) => s.workspaceLoading);
  const recentFiles = useWorkspace((s) => s.recentFiles);
  const bookmarks = useWorkspace((s) => s.bookmarks);
  const activeTabPath = useWorkspace((s) => s.activeTabPath);
  const [menu, setMenu] = useState<MenuPayload | null>(null);
  // #498：头部「+」新建菜单（新建文档 / 新建文件 / 新建文件夹）
  const [newMenuOpen, setNewMenuOpen] = useState(false);
  const newMenuRef = useRef<HTMLDivElement | null>(null);
  const newButtonRef = useRef<HTMLButtonElement | null>(null);
  // 新建文件/文件夹依赖已打开的文件夹工作区（单文件模式没有文件树可落）
  const canCreateInWorkspace = !!tree && !workspaceLoading;
  const quickOpenBinding = useShortcuts((s) => s.getBinding("quickOpen"));
  const quickOpenKeys = formatBinding(quickOpenBinding);
  const searchKeys = formatBinding("mod+shift+f");

  // #188：打开聚焦首项 + 方向键导航
  useMenuA11y({ ref: newMenuRef, enabled: newMenuOpen, focusFirstOnOpen: true });

  // Esc 关闭新建菜单并把焦点还给触发按钮
  useEffect(() => {
    if (!newMenuOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setNewMenuOpen(false);
      newButtonRef.current?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [newMenuOpen]);

  // 菜单打开期间若全局快捷键新建/切换了文档（如菜单上展示的 Ctrl/Cmd+N），
  // 必须收起菜单与全屏遮罩，否则遮罩会挡住编辑区交互（#498 Codex 评审）。
  useEffect(() => {
    setNewMenuOpen(false);
  }, [activeTabPath]);

  // 监听文件树派发的右键事件
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent<MenuPayload>).detail;
      if (detail) setMenu(detail);
    };
    window.addEventListener(TREE_MENU_EVENT, handler);
    return () => window.removeEventListener(TREE_MENU_EVENT, handler);
  }, []);

  /** 在侧栏顶部开始新建：派发事件复用文件树的行内命名流程（Enter 落盘并打开） */
  const startNewInWorkspace = (kind: "file" | "dir") => {
    if (!tree) return;
    setNewMenuOpen(false);
    window.dispatchEvent(
      new CustomEvent(TREE_ACTION_EVENT, {
        detail: { type: "new", parentPath: tree.path, kind },
      }),
    );
  };

  const handleNewDocument = () => {
    setNewMenuOpen(false);
    onNewDocument();
  };

  return (
    <aside className="sidebar">
      <div className="sidebar-header">
        <span className="sidebar-title">
          {rootPath ? rootPath.split(/[\\/]/).pop() : "工作区"}
        </span>
        <div className="sidebar-actions">
          <button
            ref={newButtonRef}
            className="sidebar-btn-icon sidebar-btn-new"
            onClick={() => setNewMenuOpen((open) => !open)}
            title="新建文档、文件或文件夹"
            aria-label="新建"
            aria-haspopup="menu"
            aria-expanded={newMenuOpen}
          >
            <IconPlus size={16} />
          </button>
          <button
            type="button"
            className="sidebar-btn-icon"
            onClick={() => onOpenGlobalSearch?.()}
            title={`全局搜索 (${searchKeys})`}
            aria-label="全局搜索"
            aria-keyshortcuts={formatAriaKeyShortcuts("mod+shift+f")}
          >
            <IconSearch size={16} />
          </button>
          <button
            type="button"
            className="sidebar-btn-icon"
            onClick={() => void openWorkspaceEntry()}
            title="打开文件夹"
            aria-label="打开文件夹"
          >
            <IconFolder size={16} />
          </button>
          <button
            type="button"
            className="sidebar-btn-icon"
            onClick={() => void openStandaloneFileEntry()}
            title="打开 Markdown 文件"
            aria-label="打开 Markdown 文件"
          >
            <IconFileText size={16} />
          </button>
        </div>
      </div>
      {newMenuOpen && (
        <>
          <div
            className="sidebar-new-backdrop"
            data-titlebar-overlay=""
            onClick={() => setNewMenuOpen(false)}
          />
          <div className="sidebar-new-menu" role="menu" aria-label="新建" ref={newMenuRef}>
            <button
              type="button"
              className="sidebar-new-item sidebar-new-doc"
              role="menuitem"
              onClick={handleNewDocument}
            >
              <span className="sidebar-new-row">
                <IconFilePlus size={16} />
                <span className="sidebar-new-label">新建文档</span>
                <kbd className="sidebar-new-kbd">{formatBinding("mod+n")}</kbd>
              </span>
              <span className="sidebar-new-sub">
                空白草稿，{formatBinding("mod+s")} 另存为
              </span>
            </button>
            <div className="sidebar-new-sep" />
            <button
              type="button"
              className="sidebar-new-item"
              role="menuitem"
              disabled={!canCreateInWorkspace}
              title={canCreateInWorkspace ? undefined : "请先打开文件夹工作区"}
              onClick={() => startNewInWorkspace("file")}
            >
              <IconFilePlus size={16} />
              <span className="sidebar-new-label">新建文件</span>
            </button>
            <button
              type="button"
              className="sidebar-new-item"
              role="menuitem"
              disabled={!canCreateInWorkspace}
              title={canCreateInWorkspace ? undefined : "请先打开文件夹工作区"}
              onClick={() => startNewInWorkspace("dir")}
            >
              <IconFolderPlus size={16} />
              <span className="sidebar-new-label">新建文件夹</span>
            </button>
            {!canCreateInWorkspace && (
              <p className="sidebar-new-note">打开文件夹后可用</p>
            )}
          </div>
        </>
      )}
      <button
        type="button"
        className="sidebar-quick-open"
        onClick={() => onOpenQuickOpen?.()}
        title={`快速打开文件 (${quickOpenKeys})`}
        aria-label="快速打开文件"
        aria-keyshortcuts={formatAriaKeyShortcuts(quickOpenBinding)}
      >
        <IconFileSearch size={14} />
        <span className="sidebar-quick-open-label">快速打开文件…</span>
        <kbd className="sidebar-kbd">{quickOpenKeys}</kbd>
      </button>
      <div className="sidebar-tree">
        <DeletedSnapshots />
        {workspaceLoading && <div className="sidebar-empty">加载中…</div>}
        {!workspaceLoading && tree && (
          <>
            <RecentFiles />
            <Bookmarks />
            <WorkspaceFileTree key={tree.path} tree={tree} />
          </>
        )}
        {!workspaceLoading && !tree && (recentFiles.length > 0 || bookmarks.length > 0) && (
          <>
            <RecentFiles />
            <Bookmarks />
          </>
        )}
        {!workspaceLoading && !tree && recentFiles.length === 0 && bookmarks.length === 0 && (
          <div className="sidebar-empty">
            点击上方 ＋ 新建文档，或打开文件夹 / Markdown 文件开始编辑
          </div>
        )}
      </div>
      {menu && <TreeContextMenu payload={menu} onClose={() => setMenu(null)} />}
    </aside>
  );
}

export default Sidebar;
