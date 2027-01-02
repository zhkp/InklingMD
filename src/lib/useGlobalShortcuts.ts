// 全局快捷键：通过 useShortcuts store 读取用户自定义绑定。
// 编辑器内 Milkdown 预设的快捷键（加粗等）不在自定义范围。
// 面板开关等回调通过 handlers 注入，内部用 ref 持有避免重复挂载监听器。
import { useEffect, useRef } from "react";
import type { Editor } from "@milkdown/kit/core";
import { editorViewCtx } from "@milkdown/kit/core";
import { useUI } from "../store/ui";
import { useSettings } from "../store/settings";
import {
  RESERVED_SHORTCUTS,
  SHORTCUT_DEFS,
  useShortcuts,
  matchBinding,
  type ShortcutId,
} from "../store/shortcuts";
import { useWorkspace } from "../store/workspace";
import { runSourceModeSearch } from "./source-mode-search";

export interface GlobalShortcutHandlers {
  /** Ctrl/Cmd+N 新建未命名草稿（编辑器就绪后自动聚焦） */
  onNewTab: () => void;
  /** Ctrl/Cmd+Shift+F 打开全局搜索 */
  openGlobalSearch: () => void;
  /** Ctrl/Cmd+P 打开快速打开面板（#228） */
  openQuickOpen: () => void;
  /** Ctrl/Cmd+F 开关当前文件查找面板（已打开则关闭）/ Ctrl/Cmd+R 展开替换；遮挡式模态期间让位 */
  openFindPanel: (showReplace: boolean) => void;
  /**
   * 当前文件查找面板（WYSIWYG 或源码模式）是否打开（#500 复审：禅模式 Esc 层级）。
   * 查找面板打开时即使焦点已移到编辑器/标题栏/body，第一次 Esc 也只关面板不退禅。
   */
  isFindPanelOpen?: () => boolean;
  /** 关闭当前文件查找面板（WYSIWYG 或源码模式）并把焦点还给编辑器（由 window Esc 路径调用） */
  closeFindPanel?: () => void;
  /** Ctrl/Cmd+/ 切换快捷键帮助 */
  toggleShortcutsHelp: () => void;
  /** Ctrl/Cmd+, 打开偏好设置 */
  openSettings: () => void;
  /** 打开插入链接弹窗 */
  openLinkDialog?: () => void;
  /**
   * 是否有模态打开（#228 TomGoh 复审建议：Esc 的层级语义）
   *
   * 模态状态在 App 内（单值 `activeModal`），所以由 App 注入这个判定；
   * 模态打开时 Esc 先交给模态自己处理，不退出禅模式。
   */
  isModalOpen: () => boolean;
  /**
   * PDF 导出反馈弹窗是否打开（#495 复审）：
   * 它是遮罩式模态，打开期间全局快捷键必须让位（背景已 inert），
   * 与走 requestModal 归并的六模态（同键重按关闭）区分开。
   */
  isExportFeedbackOpen?: () => boolean;
  /**
   * 其他阻断式模态是否打开（#500 复审：文件冲突确认等独立于 activeModal 的顶层模态）：
   * 打开期间与导出反馈一样让全部全局快捷键（背景不可交互）。
   */
  isBlockingModalOpen?: () => boolean;
  /** 主编辑器实例获取函数 */
  getEditor: () => Editor | undefined;
}

export function useGlobalShortcuts(handlers: GlobalShortcutHandlers) {
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      const { toggleZenMode, setZenMode, toggleSidebar, toggleOutline } =
        useUI.getState();
      // PDF 反馈弹窗 / 文件冲突确认等阻断模态打开时全局快捷键一律让位（#495/#500）：
      // 背景已 inert，快捷键若照常生效会绕过遮罩在后台新建/切换文档或叠加面板；
      // Esc 由弹窗自身处理。仍要拦住应用拥有的绑定，避免 mod+P 打印 / mod+F 页内查找 /
      // mod+R 刷新等浏览器原生行为穿透；pastePlainText 由编辑器插件处理，不在此拦截。
      if (
        handlersRef.current.isExportFeedbackOpen?.() ||
        handlersRef.current.isBlockingModalOpen?.()
      ) {
        const store = useShortcuts.getState();
        const ownedByApp =
          SHORTCUT_DEFS.some(
            (def) =>
              def.id !== "pastePlainText" && matchBinding(store.getBinding(def.id), e),
          ) || RESERVED_SHORTCUTS.some((reserved) => matchBinding(reserved.binding, e));
        if (ownedByApp) e.preventDefault();
        return;
      }
      // F11 切换禅模式（非修饰键，独立处理）
      if (e.key === "F11") {
        e.preventDefault();
        toggleZenMode();
        return;
      }
      // Esc 的层级语义：**先关最上层模态**（六个模态各自都有 Esc 监听），
      // 再关打开中的查找面板（焦点可能在面板外，面板根部 keydown 收不到），
      // 都关完之后再按一次才退出禅模式。否则禅模式下按一次 Esc 会同时
      // 「关面板 + 退禅模式」或面板残留（#228 / #500 复审）。
      if (e.key === "Escape" && useUI.getState().zenMode) {
        if (handlersRef.current.isModalOpen()) return; // 交给模态自己的 Esc 监听
        const closeFindPanel = handlersRef.current.closeFindPanel;
        if (handlersRef.current.isFindPanelOpen?.() && closeFindPanel) {
          e.preventDefault();
          closeFindPanel();
          return;
        }
        setZenMode(false);
        return;
      }
      const mod = e.ctrlKey || e.metaKey;
      if (!mod) return;
      // Ctrl/Cmd+N 新建未命名草稿（不关联磁盘文件，Ctrl+S 时另存为）
      if (!e.shiftKey && !e.altKey && e.key.toLowerCase() === "n") {
        e.preventDefault();
        handlersRef.current.onNewTab();
        return;
      }
      // Ctrl/Cmd+Shift+F 全局搜索（优先于当前文件查找）
      if (e.shiftKey && e.key.toLowerCase() === "f") {
        e.preventDefault();
        handlersRef.current.openGlobalSearch();
        return;
      }
      // Ctrl/Cmd+R 打开替换面板（Typora 标准：展开替换框，可逐个或全部替换）
      if (!e.shiftKey && !e.altKey && e.key.toLowerCase() === "r") {
        e.preventDefault();
        // 遮挡式模态打开期间不进入源码/富文本查找替换（源码模式不经过 App 的 openFindPanel 守卫）
        if (handlersRef.current.isModalOpen()) return;
        const tabPath = useWorkspace.getState().activeTabPath;
        if (tabPath && useWorkspace.getState().getTabSourceMode(tabPath)) {
          // 源码模式：打开 CM 内置替换面板（issue #29）
          runSourceModeSearch(tabPath, { replace: true });
          return;
        }
        handlersRef.current.openFindPanel(true);
        return;
      }
      // Ctrl/Cmd+K 插入链接（Typora 标准）：打开链接插入对话框
      if (!e.shiftKey && !e.altKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        const tabPath = useWorkspace.getState().activeTabPath;
        if (tabPath && useWorkspace.getState().getTabSourceMode(tabPath)) {
          return;
        }
        handlersRef.current.openLinkDialog?.();
        return;
      }
      // Ctrl/Cmd+Alt+0 转普通段落（Typora 标准：清除块格式，标题/引用/列表等转回段落）
      if (e.altKey && !e.shiftKey && e.key === "0") {
        e.preventDefault();
        const tabPath = useWorkspace.getState().activeTabPath;
        if (tabPath && useWorkspace.getState().getTabSourceMode(tabPath)) {
          return;
        }
        const editor = handlersRef.current.getEditor();
        if (editor) {
          editor.action((ctx) => {
            const view = ctx.get(editorViewCtx);
            const { state } = view;
            const para = state.schema.nodes.paragraph;
            if (!para) return;
            const { $from, $to } = state.selection;
            const range = $from.blockRange($to);
            if (!range) return;
            view.dispatch(state.tr.setBlockType(range.start, range.end, para).scrollIntoView());
            view.focus();
          });
        }
        return;
      }
      // Ctrl/Cmd+0 重置编辑器缩放到 100%（浏览器/Typora 标准）
      if (!e.shiftKey && !e.altKey && e.key === "0") {
        e.preventDefault();
        useSettings.getState().resetEditorZoom();
        return;
      }
      const store = useShortcuts.getState();
      const tryMatch = (id: ShortcutId) => matchBinding(store.getBinding(id), e);
      if (tryMatch("find")) {
        e.preventDefault();
        // 遮挡式模态打开期间让位：避免源码模式在设置/全局搜索背后打开查找面板
        if (handlersRef.current.isModalOpen()) return;
        const tabPath = useWorkspace.getState().activeTabPath;
        if (tabPath && useWorkspace.getState().getTabSourceMode(tabPath)) {
          // 源码模式：打开 CM 内置查找面板（issue #29）
          runSourceModeSearch(tabPath, { replace: false });
          return;
        }
        handlersRef.current.openFindPanel(false);
      } else if (tryMatch("toggleSidebar")) {
        e.preventDefault();
        toggleSidebar();
      } else if (tryMatch("toggleOutline")) {
        e.preventDefault();
        toggleOutline();
      } else if (tryMatch("showShortcuts")) {
        e.preventDefault();
        handlersRef.current.toggleShortcutsHelp();
      } else if (tryMatch("openSettings")) {
        e.preventDefault();
        handlersRef.current.openSettings();
      } else if (tryMatch("quickOpen")) {
        // Ctrl/Cmd+P：Chromium 下是原生打印，必须先 preventDefault 再打开面板
        e.preventDefault();
        handlersRef.current.openQuickOpen();
      } else if (tryMatch("toggleSourceMode")) {
        e.preventDefault();
        useWorkspace.getState().toggleTabSourceMode();
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);
}
