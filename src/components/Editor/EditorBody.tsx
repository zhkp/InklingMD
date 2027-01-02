import { useState, useCallback, memo, useEffect, useRef } from "react";
import { type Editor } from "@milkdown/kit/core";
import { useWorkspace } from "../../store/workspace";
import { useOutline } from "../../store/outline";
import { MarkdownEditor } from "./Editor";
import { EditorErrorBoundary } from "./EditorErrorBoundary";
import { SplitPane } from "./SplitPane";
import { TableToolbar } from "./TableToolbar";
import { SearchPanel } from "./SearchPanel";
import { DEFAULT_TOOLBAR_CONTEXT, type ToolbarContext } from "./toolbar-context";
import { type EditorOutlineSnapshot } from "../../lib/outline";

export interface EditorBodyProps {
  currentFile: string;
  splitFile: string | null;
  mainSourceMode: boolean;
  splitSourceMode: boolean;
  mainRevision: number;
  splitRevision: number;
  editorZoom: number;
  searchOpen: boolean;
  searchShowReplace: boolean;
  setSearchOpen: (open: boolean) => void;
  setSearchShowReplace: (show: boolean) => void;
  /** 关闭查找面板并把焦点还给编辑器（App 注入：与 Ctrl/Cmd+F、禅模式 Esc 共用回焦/竞态守卫） */
  onCloseSearch?: () => void;
  onOutlineChange?: (snapshot: EditorOutlineSnapshot) => void;
  onEditorReady: (getEditor: (() => Editor | undefined) | null) => void;
  onSplitEditorReady: (getEditor: (() => Editor | undefined) | null) => void;
  /** 主编辑器实例 getter */
  getEditor: () => Editor | undefined;
  /** 分屏编辑器实例 getter（#499：工具栏跟随活动面板，分屏同源可用） */
  getSplitEditor: () => Editor | undefined;
}

export const EditorBody = memo(function EditorBody({
  currentFile,
  splitFile,
  mainSourceMode,
  splitSourceMode,
  mainRevision,
  splitRevision,
  editorZoom,
  searchOpen,
  searchShowReplace,
  setSearchOpen,
  setSearchShowReplace,
  onCloseSearch,
  onOutlineChange,
  onEditorReady,
  onSplitEditorReady,
  getEditor,
  getSplitEditor,
}: EditorBodyProps) {
  // 独立订阅当前编辑内容，不让内容变更触发父级 App 组件渲染
  const currentContent = useWorkspace(
    (s) => s.openTabs.find((t) => t.path === currentFile)?.content ?? "",
  );
  const splitContent = useWorkspace((s) => {
    if (!splitFile) return "";
    return s.openTabs.find((t) => t.path === splitFile)?.content ?? "";
  });
  const toggleTabSourceMode = useWorkspace((s) => s.toggleTabSourceMode);

  // 工具栏上下文与活动面板（#499）：主/分屏各自上报快照，工具栏作用于最后交互的面板
  const [mainContext, setMainContext] = useState<ToolbarContext>(DEFAULT_TOOLBAR_CONTEXT);
  const [splitContext, setSplitContext] = useState<ToolbarContext>(DEFAULT_TOOLBAR_CONTEXT);
  const [activePane, setActivePane] = useState<"main" | "split">("main");
  const prevSplitRef = useRef<string | null>(splitFile);

  // 新开分屏时把工具栏指向分屏；关闭分屏回到主面板（切换分屏文件不抢占当前面板）。
  // 关闭分屏时清空其上下文：分屏卸载后重开是新编辑器实例，避免旧文件的表格/格式态残留；
  // 分屏内切换文件（A→B）由编辑器在 layout 阶段同步上报新上下文，不需要先清空。
  useEffect(() => {
    const prev = prevSplitRef.current;
    prevSplitRef.current = splitFile;
    if (!splitFile) {
      setSplitContext(DEFAULT_TOOLBAR_CONTEXT);
      setActivePane("main");
    } else if (!prev) {
      setActivePane("split");
    }
  }, [splitFile]);

  // 主面板切换文件（打开/新建/切换标签）时工具栏回到主面板
  useEffect(() => {
    setActivePane("main");
  }, [currentFile]);

  const handleOutlineChange = useCallback(
    (snapshot: EditorOutlineSnapshot) => {
      if (onOutlineChange) {
        onOutlineChange(snapshot);
      } else {
        useOutline.getState().publish(currentFile, snapshot);
      }
    },
    [currentFile, onOutlineChange],
  );

  const activateMain = useCallback(() => setActivePane("main"), []);
  const activateSplit = useCallback(() => setActivePane("split"), []);

  // 分屏处于源码模式时，其 Milkdown 实例挂的是空文档（编辑在 CodeMirror 里），
  // 不能把工具栏命令导向它；此时回退到主编辑器（与分屏改造前的行为一致）。
  // 主编辑器处于源码模式但分屏为 WYSIWYG 时，工具栏仍显示并固定指向分屏。
  const splitWysiwyg = Boolean(splitFile) && !splitSourceMode;
  const activeIsSplit = splitWysiwyg && (mainSourceMode || activePane === "split");
  const activeGetEditor = activeIsSplit ? getSplitEditor : getEditor;
  const activeContext = activeIsSplit ? splitContext : mainContext;
  const showToolbar = !mainSourceMode || splitWysiwyg;

  return (
    <>
      {showToolbar && (
        <TableToolbar getEditor={activeGetEditor} context={activeContext} />
      )}
      <div className={`editor-body${splitFile ? " editor-body-split" : ""}`}>
        <div
          className="editor-scroll"
          style={{ zoom: editorZoom }}
          onFocusCapture={activateMain}
          onMouseDownCapture={activateMain}
        >
          {searchOpen && !mainSourceMode && (
            <SearchPanel
              key={currentFile}
              filePath={currentFile}
              getEditor={getEditor}
              onClose={onCloseSearch ?? (() => setSearchOpen(false))}
              showReplace={searchShowReplace}
              onShowReplaceChange={setSearchShowReplace}
            />
          )}
          <EditorErrorBoundary fileName={currentFile}>
            <MarkdownEditor
              filePath={currentFile}
              revision={mainRevision}
              value={currentContent}
              onChange={(md) =>
                useWorkspace.getState().setContentFor(currentFile, md)
              }
              onReady={onEditorReady}
              onOutlineChange={handleOutlineChange}
              onToolbarContextChange={setMainContext}
              sourceMode={mainSourceMode}
            />
          </EditorErrorBoundary>
        </div>
        {splitFile && (
          <SplitPane
            file={splitFile}
            content={splitContent}
            sourceMode={splitSourceMode}
            revision={splitRevision}
            editorZoom={editorZoom}
            onToggleSourceMode={() => toggleTabSourceMode(splitFile)}
            onReady={onSplitEditorReady}
            onToolbarContextChange={setSplitContext}
            onActivate={activateSplit}
          />
        )}
      </div>
    </>
  );
});
