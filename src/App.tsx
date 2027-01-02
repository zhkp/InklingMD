import { useCallback, useRef, useState, useEffect, type CSSProperties } from "react";
import type { Editor } from "@milkdown/kit/core";
import { editorViewCtx } from "@milkdown/kit/core";
import { EditorBody } from "./components/Editor/EditorBody";
import { Sidebar } from "./components/Sidebar/Sidebar";
import { StatusBar } from "./components/StatusBar/StatusBar";
import { RecoveryNotice } from "./components/Notice/RecoveryNotice";
import { OutlinePanel } from "./components/Outline/OutlinePanel";
import { PanelResizer } from "./components/Layout/PanelResizer";
import { TabsBar } from "./components/Tabs/TabsBar";
import { SettingsPanel } from "./components/Settings/SettingsPanel";
import { ShortcutsHelp } from "./components/Shortcuts/ShortcutsHelp";
import { GlobalSearchPanel } from "./components/GlobalSearch/GlobalSearchPanel";
import { QuickOpenPanel } from "./components/QuickOpen/QuickOpenPanel";
import { ConflictDialog } from "./components/FileConflict/ConflictDialog";
import { ShortcutsCustomize } from "./components/Shortcuts/ShortcutsCustomize";
import { LinkDialog } from "./components/Editor/LinkDialog";
import { ExportFeedbackDialog } from "./components/Export/ExportFeedbackDialog";
import { EditorTopbar } from "./components/Topbar/EditorTopbar";
import { TitleBar } from "./components/TitleBar/TitleBar";
import { useWorkspace } from "./store/workspace";
import { useUI } from "./store/ui";
import { useExportFeedback } from "./store/exportFeedback";
import { useConflict } from "./store/conflict";
import { computePanelLayout } from "./lib/panel-widths";
import { useViewportWidth } from "./hooks/useViewportWidth";
import { initPrivacyMode, useSettings } from "./store/settings";
import { useAutoSave } from "./lib/useAutoSave";
import { useFileWatcher } from "./lib/useFileWatcher";
import { useWorkspaceDirWatcher } from "./lib/workspaceDirWatcher";
import { useCtrlWheelZoom } from "./lib/useCtrlWheelZoom";
import { useGlobalShortcuts } from "./lib/useGlobalShortcuts";
import { resolveModalAction, type ModalId } from "./lib/modals";
import { setOpenModalProbe, isOpenModalBlocking } from "./lib/modal-guard";
import { cancelEditorFocusFrame, scheduleEditorFocus } from "./lib/find-panel-focus";
import {
  closeSourceModeSearchPanel,
  isSourceModeSearchPanelOpen,
} from "./lib/source-mode-search";
import { useStartupFile } from "./lib/useStartupFile";
import { useExitHandler } from "./lib/useExitHandler";
import { useStartupRecovery } from "./lib/useStartupRecovery";
import { useSessionTabsSync } from "./lib/useSessionTabsSync";
import { useCursorCheckpoint } from "./lib/useCursorCheckpoint";
import { type EditorOutlineSnapshot } from "./lib/outline";
import { useOutline } from "./store/outline";
import { IconFilePlus, IconFileText, IconFolder, IconPanelLeft } from "./components/icons";
import { openStandaloneFileEntry, openWorkspaceEntry } from "./lib/openEntries";
import "./App.css";

function App() {
  const currentFile = useWorkspace((s) => s.currentFile);
  // 分屏：右侧第二面板
  const splitFile = useWorkspace((s) => s.splitFile);
  const mainSourceMode = useWorkspace((s) => {
    if (!s.activeTabPath) return false;
    return s.openTabs.find((t) => t.path === s.activeTabPath)?.sourceMode ?? false;
  });
  const splitSourceMode = useWorkspace((s) => {
    if (!s.splitFile) return false;
    return s.openTabs.find((t) => t.path === s.splitFile)?.sourceMode ?? false;
  });
  const mainRevision = useWorkspace((s) => {
    if (!s.activeTabPath) return 0;
    return s.openTabs.find((t) => t.path === s.activeTabPath)?.revision ?? 0;
  });
  const splitRevision = useWorkspace((s) => {
    if (!s.splitFile) return 0;
    return s.openTabs.find((t) => t.path === s.splitFile)?.revision ?? 0;
  });
  // 分屏编辑器实例引用（独立于主编辑器）
  const splitEditorRef = useRef<(() => Editor | undefined) | null>(null);

  // 持有编辑器实例获取函数，供大纲面板与导出使用
  const getEditorRef = useRef<(() => Editor | undefined) | null>(null);
  // Ctrl+N 新建未命名草稿后，编辑器重建完成时自动聚焦
  const pendingFocusRef = useRef(false);
  const handleEditorReady = useCallback(
    (getEditor: (() => Editor | undefined) | null) => {
      getEditorRef.current = getEditor;
      if (getEditor && pendingFocusRef.current) {
        const editor = getEditor();
        if (!editor) return;
        // 只有真正聚焦时才清标记：取不到实例时保留，等下一次 ready 接手
        pendingFocusRef.current = false;
        // 延迟一帧等编辑器挂载稳定
        requestAnimationFrame(() => {
          editor.action((ctx) => {
            ctx.get(editorViewCtx).focus();
          });
        });
      }
    },
    [],
  );
  const handleSplitEditorReady = useCallback(
    (getEditor: (() => Editor | undefined) | null) => {
      splitEditorRef.current = getEditor;
    },
    [],
  );
  // 主编辑器发布的大纲快照直接写独立 store，仅 OutlinePanel 订阅：
  // 经 App useState 中转会导致滚动时整棵 App 树高频重渲染（issue #31）。
  const handleOutlineChange = useCallback(
    (snapshot: EditorOutlineSnapshot) => {
      useOutline
        .getState()
        .publish(useWorkspace.getState().currentFile, snapshot);
    },
    [],
  );

  // 查找替换面板展开状态
  const [searchOpen, setSearchOpen] = useState(false);
  // 查找面板是否显示替换框（受控，便于 Ctrl+R 直接展开替换）
  const [searchShowReplace, setSearchShowReplace] = useState(false);
  // 供关闭后的回焦 rAF 回调读取最新面板开关状态（同帧内重开则不抢焦点）
  const searchOpenRef = useRef(false);
  searchOpenRef.current = searchOpen;
  // 关闭查找面板后的回焦 rAF（Ctrl/Cmd+F 开关、禅模式/面板内 Esc 与关闭按钮共用）：
  // 重开面板/卸载时取消；回调执行时若面板已重开或出现遮挡式模态则放弃回焦
  const focusEditorFrameRef = useRef<number | null>(null);

  // 互斥模态：此前是 6 个彼此不可知的布尔量，导致「全局搜索打开时按 mod+p」会叠加弹层。
  // 收敛为单值后，由 resolveModalAction 统一决定 打开 / 关闭 / 忽略（#228）。
  // 注意：编辑器内的查找面板（searchOpen）不是遮挡式模态，不进这个体系。
  const [activeModal, setActiveModal] = useState<ModalId | null>(null);
  // 供跳转命中后的 200ms 定位定时器判断「期间是否打开了其他模态」（#500 复审）
  const activeModalRef = useRef<ModalId | null>(null);
  activeModalRef.current = activeModal;

  /** 当前是否有遮挡式模态（activeModal 六模态或阻断模态）：读 ref/store，可在异步回调中随时调用 */
  const isOpenModalNow = useCallback(
    () =>
      activeModalRef.current !== null ||
      useConflict.getState().conflict !== null ||
      useExportFeedback.getState().pdf.phase !== "idle",
    [],
  );

  // 把同一判定注册给不经过 window 全局快捷键的入口（CodeMirror keymap / 源码查找面板 / 查找面板）
  useEffect(() => {
    setOpenModalProbe(isOpenModalNow);
    return () => setOpenModalProbe(null);
  }, [isOpenModalNow]);

  // 卸载时取消待执行的编辑器回焦帧
  useEffect(() => {
    return () => {
      cancelEditorFocusFrame(focusEditorFrameRef);
    };
  }, []);

  // 数据安全级阻断模态（冲突确认 / PDF 导出反馈）出现时，关闭其下层的普通模态，
  // 避免普通模态（尤其带 inert/焦点的搜索面板）遮挡或冻结顶层阻断模态（#500 复审）。
  // 用 store.subscribe 而不是顶层 hook：避免导出阶段变化触发 App 整树重渲染
  // （桌面导出测试会在运行时模拟 isTauri，TitleBar 依赖窗口 IPC 桩，不应被无关重渲染惊动）。
  useEffect(() => {
    const closeBlockedModal = () => {
      const blocked =
        useConflict.getState().conflict !== null ||
        useExportFeedback.getState().pdf.phase !== "idle";
      if (!blocked) return;
      setActiveModal((current) => (current === null ? current : null));
    };
    const unsubConflict = useConflict.subscribe(closeBlockedModal);
    const unsubExport = useExportFeedback.subscribe(closeBlockedModal);
    return () => {
      unsubConflict();
      unsubExport();
    };
  }, []);

  /** 用户发起的模态请求：经互斥规则归并，不叠加；阻断模态存在时让位 */
  const requestModal = useCallback((id: ModalId) => {
    if (
      useConflict.getState().conflict !== null ||
      useExportFeedback.getState().pdf.phase !== "idle"
    ) {
      return;
    }
    setActiveModal((current) => {
      const action = resolveModalAction(current, id);
      if (action === "open") return id;
      if (action === "close") return null;
      return current; // ignore：已有其他模态在展示，直接忽略
    });
  }, []);

  // UI 可见性状态
  const sidebarVisible = useUI((s) => s.sidebarVisible);
  const outlineVisible = useUI((s) => s.outlineVisible);
  const toggleSidebar = useUI((s) => s.toggleSidebar);
  const zenMode = useUI((s) => s.zenMode);
  const toggleZenMode = useUI((s) => s.toggleZenMode);
  // #473：栏宽偏好（存储值）与当前视口的可视宽度（窄窗口只收缩可视宽度，不改写偏好）
  const sidebarWidth = useUI((s) => s.sidebarWidth);
  const outlineWidth = useUI((s) => s.outlineWidth);
  const viewportWidth = useViewportWidth();
  const panelLayout = computePanelLayout({
    viewportWidth,
    sidebarVisible,
    outlineVisible: outlineVisible && currentFile !== null,
    sidebarWidth,
    outlineWidth,
  });
  const appMainStyle = {
    "--sidebar-width": `${panelLayout.sidebarWidth}px`,
    "--outline-width": `${panelLayout.outlineWidth}px`,
  } as CSSProperties;

  // 编辑器缩放倍率（Ctrl/Cmd + 滚轮调整，Ctrl/Cmd+0 重置）
  const editorZoom = useSettings((s) => s.editorZoom);

  // 进入源代码模式时关闭查找面板，避免对隐藏 WYSIWYG 的替换被丢弃
  useEffect(() => {
    if (mainSourceMode) {
      setSearchOpen(false);
      setSearchShowReplace(false);
    }
  }, [mainSourceMode]);

  // 隐私模式（#409 §8.7）：按持久化设置初始化草稿通道，开启时清掉本窗口旧副本
  useEffect(() => {
    void initPrivacyMode();
  }, []);

  // Ctrl/Cmd + 滚轮缩放文档：拦截浏览器原生页面缩放，改用应用内 zoom
  // 性能关键：仅在 Ctrl/Cmd 按下时才挂载 passive:false 监听器，
  // 普通滚动时无任何 wheel 监听器，让浏览器走合成线程快速滚动路径。
  // 万行文档下若 passive:false 常驻，主线程被布局/绘制占用时滚轮会严重卡顿。
  // 逻辑抽到 useCtrlWheelZoom hook 便于单元测试覆盖。
  useCtrlWheelZoom();

  // 启用 Ctrl/Cmd+S 手动保存 + 防抖 2 秒自动保存
  useAutoSave();
  // 启用外部文件修改监听（仅桌面端）
  useFileWatcher();
  // 启用工作区目录外部变更监听（#369：外部新建/删除/重命名 3 秒内反映到文件树与 Quick Open）
  useWorkspaceDirWatcher();
  // 启动时打开目标文件（派生窗口 / 文件关联 / 单实例转发）
  useStartupFile();
  // 上次未正常退出时提示恢复草稿（#365 / #378）
  useStartupRecovery();
  // 会话 tab 元数据（tabOrder / isDirty / docId / lastAccess）落进 session.json（#409 项 4）
  useSessionTabsSync();
  // 失焦 / 页面隐藏时把光标 checkpoint 落盘（#378）
  useCursorCheckpoint();
  useExitHandler();

  // 稳定引用：避免 OutlinePanel 列表项 memo 因 getEditor 身份变化失效
  const getEditor = useCallback(() => getEditorRef.current?.(), []);
  // 分屏编辑器实例 getter（#499：格式工具栏跟随活动面板，分屏同源可用）
  const getSplitEditor = useCallback(() => splitEditorRef.current?.(), []);

  // 关闭当前文件查找面板并把焦点还给编辑器（Ctrl/Cmd+F 开关、禅模式 window Esc、
  // 面板内 Esc/关闭按钮共用）：状态与选项复位，下一帧确认面板未重开且无遮挡式模态后回焦。
  const closeFindPanelAndFocusEditor = useCallback(() => {
    setSearchOpen(false);
    setSearchShowReplace(false);
    scheduleEditorFocus({
      frameRef: focusEditorFrameRef,
      isPanelOpen: () => searchOpenRef.current,
      isModalBlocking: isOpenModalBlocking,
      focusEditor: () => {
        const editor = getEditor();
        editor?.action((ctx) => {
          ctx.get(editorViewCtx).focus();
        });
      },
    });
  }, [getEditor]);

  // 新建未命名草稿并聚焦编辑区（#498）：
  // Ctrl/Cmd+N、欢迎页「新建文档」与侧栏「+」共用同一入口，避免多份聚焦逻辑漂移。
  const handleNewDocument = useCallback(() => {
    pendingFocusRef.current = true;
    useWorkspace.getState().newTab();
    // 编辑器实例现在跨 tab 复用（#426），不会再因重挂触发 onReady → 这里显式聚焦：
    // 新建草稿后焦点若停在侧边栏/标签栏，用户直接输入会丢字。
    requestAnimationFrame(() => {
      const editor = getEditor();
      // 空状态下编辑器可能还在创建：此时必须保留 pendingFocusRef，
      // 由随后触发的 onReady 接手聚焦；提前清掉会让首字丢失（#431 评审）。
      if (!editor) return;
      pendingFocusRef.current = false;
      editor.action((ctx) => {
        ctx.get(editorViewCtx).focus();
      });
    });
  }, [getEditor]);

  // 全局快捷键（自定义绑定经 useShortcuts store 生效）
  useGlobalShortcuts({
    onNewTab: handleNewDocument,
    // 模态类快捷键一律走 requestModal：互斥规则只在这一处生效
    openGlobalSearch: () => requestModal("globalSearch"),
    openQuickOpen: () => requestModal("quickOpen"),
    openFindPanel: (showReplace) => {
      // 遮挡式模态（设置/快捷键/全局搜索/快速打开等）打开期间 Ctrl/Cmd+F 让位：
      // 否则会把后台查找状态开关一轮，并把焦点从弹窗抢到被遮挡的编辑器（#500 复审）。
      if (isOpenModalNow()) return;
      const cancelPendingFocus = () => {
        cancelEditorFocusFrame(focusEditorFrameRef);
      };
      // Ctrl/Cmd+F 开关语义：查找面板已打开时再次触发关闭并把焦点还给编辑器；
      // Ctrl+R 负责展开替换行（源码模式还会聚焦替换框）。
      if (!showReplace && searchOpen) {
        closeFindPanelAndFocusEditor();
        return;
      }
      cancelPendingFocus();
      setSearchShowReplace(showReplace);
      setSearchOpen(true);
    },
    // 禅模式 Esc 层级（#500 复审）：WYSIWYG 或源码查找面板打开时，即使焦点在面板外
    // （编辑器/标题栏/body），第一次 Esc 也只关面板并回焦编辑器，第二次 Esc 才退出禅模式
    isFindPanelOpen: () =>
      searchOpenRef.current ||
      isSourceModeSearchPanelOpen(useWorkspace.getState().activeTabPath),
    closeFindPanel: () => {
      if (searchOpenRef.current) {
        closeFindPanelAndFocusEditor();
        return;
      }
      closeSourceModeSearchPanel(useWorkspace.getState().activeTabPath);
    },
    toggleShortcutsHelp: () => requestModal("shortcutsHelp"),
    openSettings: () => requestModal("settings"),
    openLinkDialog: () => requestModal("linkDialog"),
    // Esc 层级语义：模态打开时先关模态，不退出禅模式（#228 TomGoh 复审建议）
    // PDF 导出反馈弹窗/冲突确认也是遮罩式阻断模态（#495/#500）：打开期间让全局快捷键让位，
    // 避免在整理文档/等待打印/确认冲突时被 Ctrl+N、Ctrl+P 改掉当前文档或叠加面板。
    isModalOpen: isOpenModalNow,
    isExportFeedbackOpen: () => useExportFeedback.getState().pdf.phase !== "idle",
    isBlockingModalOpen: () =>
      useConflict.getState().conflict !== null ||
      useExportFeedback.getState().pdf.phase !== "idle",
    getEditor,
  });

  // 模态层：**必须在禅模式分支也渲染**（issue #228 评审 P2-2）。
  // 收敛为单值 activeModal 后，「模态不渲染 + requestModal 照常置位」会变成全局静默锁：
  // 禅模式下按 mod+p 无任何可见反馈，随后 mod+shift+f 会被 resolveModalAction 判为
  // ignore 一并吞掉，用户看到的是「快速打开和全局搜索都按不出来」，只能再按一次
  // mod+p 把它 toggle 掉或 Esc 退出禅模式才恢复。
  //（此前 6 个独立布尔量同样不可见，但每个快捷键都「生效」，退出禅模式后一起显示；
  //  即叠加 bug 与这个死键是同一处结构造成的。）
  // ConflictDialog 一并放这里：它是阻塞式确认，「不可渲染」意味着保存被静默卡住。
  const modalLayer = (
    <>
      {activeModal === "settings" && (
        <SettingsPanel onClose={() => setActiveModal(null)} />
      )}
      {activeModal === "shortcutsHelp" && (
        <ShortcutsHelp
          onClose={() => setActiveModal(null)}
          onCustomize={() => {
            // 模态之间的显式切换：直接置值，不走互斥归并
            // （否则「帮助 → 自定义」会被判为 ignore 而卡住）
            setActiveModal("shortcutsCustomize");
          }}
        />
      )}
      {activeModal === "shortcutsCustomize" && (
        <ShortcutsCustomize onClose={() => setActiveModal(null)} />
      )}
      {activeModal === "globalSearch" && (
        <GlobalSearchPanel
          getEditor={getEditor}
          onClose={() => setActiveModal(null)}
          onOpenQuickOpen={() => setActiveModal("quickOpen")}
          isAnyModalOpen={isOpenModalNow}
        />
      )}
      {activeModal === "quickOpen" && (
        <QuickOpenPanel onClose={() => setActiveModal(null)} />
      )}
      {activeModal === "linkDialog" && (
        <LinkDialog
          getEditor={getEditor}
          onClose={() => setActiveModal(null)}
        />
      )}
      <ConflictDialog />
      <ExportFeedbackDialog />
    </>
  );

  // 禅模式：仅渲染编辑器，隐藏所有 UI（侧边栏/大纲/标签页/工具栏/状态栏）；
  // 用户显式唤起的模态层除外（见上方注释）
  if (zenMode && currentFile) {
    return (
      <main className="app-shell zen-mode">
        <TitleBar />
        <div className="editor-wrap">
          <EditorBody
            currentFile={currentFile}
            mainRevision={mainRevision}
            mainSourceMode={mainSourceMode}
            splitFile={null}
            splitSourceMode={false}
            splitRevision={0}
            editorZoom={editorZoom}
            searchOpen={searchOpen}
            searchShowReplace={searchShowReplace}
            getEditor={getEditor}
            getSplitEditor={getSplitEditor}
            setSearchOpen={setSearchOpen}
            setSearchShowReplace={setSearchShowReplace}
            onCloseSearch={closeFindPanelAndFocusEditor}
            onEditorReady={handleEditorReady}
            onOutlineChange={handleOutlineChange}
            onSplitEditorReady={handleSplitEditorReady}
          />
        </div>
        {modalLayer}
      </main>
    );
  }

  return (
    <main className="app-shell">
      <TitleBar />
      <div className="app-main" style={appMainStyle}>
      {sidebarVisible && (
        <Sidebar
          onNewDocument={handleNewDocument}
          onOpenGlobalSearch={() => requestModal("globalSearch")}
        />
      )}
      {sidebarVisible && (
        <PanelResizer
          side="sidebar"
          width={panelLayout.sidebarWidth}
          storedWidth={sidebarWidth}
          max={panelLayout.sidebarMax}
        />
      )}
      <div className="editor-wrap">
        {currentFile ? (
          <>
            <TabsBar />
            <EditorTopbar
              currentFile={currentFile}
              sourceMode={mainSourceMode}
              onToggleSourceMode={() => useWorkspace.getState().toggleTabSourceMode()}
              onToggleZenMode={toggleZenMode}
              onToggleSidebar={toggleSidebar}
              onOpenShortcuts={() => requestModal("shortcutsHelp")}
              onOpenSettings={() => requestModal("settings")}
              getEditor={getEditor}
            />
            <EditorBody
              currentFile={currentFile}
              mainRevision={mainRevision}
              mainSourceMode={mainSourceMode}
              splitFile={splitFile}
              splitSourceMode={splitSourceMode}
              splitRevision={splitRevision}
              editorZoom={editorZoom}
              searchOpen={searchOpen}
              searchShowReplace={searchShowReplace}
              getEditor={getEditor}
              getSplitEditor={getSplitEditor}
              setSearchOpen={setSearchOpen}
              setSearchShowReplace={setSearchShowReplace}
              onCloseSearch={closeFindPanelAndFocusEditor}
              onEditorReady={handleEditorReady}
              onOutlineChange={handleOutlineChange}
              onSplitEditorReady={handleSplitEditorReady}
            />
          </>
        ) : (
          <div className="empty-state">
            <h2>
              Inkling<span className="empty-state-wordmark-accent">MD</span>
            </h2>
            <p>新建一篇文档，或打开文件夹 / Markdown 文件</p>
            <div className="empty-state-actions">
              <button
                type="button"
                className="empty-state-action empty-state-action-primary"
                aria-label="新建文档"
                onClick={handleNewDocument}
              >
                <IconFilePlus size={16} />
                新建文档
              </button>
              <button
                type="button"
                className="empty-state-action empty-state-action-secondary"
                aria-label="打开文件夹"
                onClick={() => void openWorkspaceEntry()}
              >
                <IconFolder size={16} />
                打开文件夹
              </button>
              <button
                type="button"
                className="empty-state-action empty-state-action-secondary"
                aria-label="打开文件"
                onClick={() => void openStandaloneFileEntry()}
              >
                <IconFileText size={16} />
                打开文件
              </button>
            </div>
            {!sidebarVisible && (
              <button
                type="button"
                className="empty-state-open-sidebar"
                onClick={toggleSidebar}
                title="打开侧边栏 (Ctrl/Cmd+\)"
              >
                <IconPanelLeft size={16} />
                打开侧边栏
              </button>
            )}
          </div>
        )}
      </div>
      {currentFile && panelLayout.outlineRendered && (
        <PanelResizer
          side="outline"
          width={panelLayout.outlineWidth}
          storedWidth={outlineWidth}
          max={panelLayout.outlineMax}
        />
      )}
      {currentFile && outlineVisible && <OutlinePanel getEditor={getEditor} />}
      </div>
      {currentFile && <StatusBar />}
      <RecoveryNotice />
      {modalLayer}
    </main>
  );
}

export default App;
