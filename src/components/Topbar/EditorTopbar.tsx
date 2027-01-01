// 编辑器顶栏：文件名、保存指示器、源码/富文本分段开关、
// 导出与主题下拉菜单、收纳更多操作菜单。
import { useEffect, useRef, useState } from "react";
import type { Editor } from "@milkdown/kit/core";
import { SaveIndicator } from "./SaveIndicator";
import { ExportMenu } from "./ExportMenu";
import { ThemeMenu } from "./ThemeMenu";
import { MoreMenu } from "./MoreMenu";
import { untitledLabel } from "../../lib/path-utils";
import { formatBinding } from "../../store/shortcuts";
import { useWorkspace } from "../../store/workspace";
import {
  IconPanelLeft,
  IconCode,
} from "../icons";

interface EditorTopbarProps {
  currentFile: string;
  sourceMode: boolean;
  onToggleSourceMode: () => void;
  onToggleZenMode: () => void;
  onToggleSidebar: () => void;
  onOpenShortcuts: () => void;
  onOpenSettings: () => void;
  getEditor: () => Editor | undefined;
}

export function EditorTopbar({
  currentFile,
  sourceMode,
  onToggleSourceMode,
  onToggleZenMode,
  onToggleSidebar,
  onOpenShortcuts,
  onOpenSettings,
  getEditor,
}: EditorTopbarProps) {
  const [exportOpen, setExportOpen] = useState(false);
  const [themeOpen, setThemeOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  // 窄编辑区（如 720px 窗口 + 侧栏）压缩草稿保存提示，避免顶栏挤压文件名与右侧控件
  // （#498 Codex 评审）；完整提示仍保留在按钮 title 中。
  const [compactDraftStatus, setCompactDraftStatus] = useState(false);
  const topbarRef = useRef<HTMLDivElement | null>(null);
  // 未命名草稿判定与 TabsBar / SaveIndicator 同源：统一取当前 tab 的 isUntitled，
  // 不再按路径前缀判定——浏览器 mock 另存为后 path 仍为 untitled-N 但 isUntitled 已为 false，
  // 两套口径会分叉（#498 评审阻塞项 2）。
  const isUntitled = useWorkspace(
    (s) => s.openTabs.find((t) => t.path === s.activeTabPath)?.isUntitled ?? false,
  );
  const displayName = isUntitled
    ? untitledLabel(currentFile)
    : currentFile.split(/[\\/]/).pop();
  const fileTitle = isUntitled
    ? `${displayName}（尚未保存到磁盘，${formatBinding("mod+s")} 另存为）`
    : currentFile;

  // #188：任一顶栏下拉打开时按 Esc 关闭（菜单自身只处理方向键/聚焦）
  useEffect(() => {
    if (!exportOpen && !themeOpen && !moreOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setExportOpen(false);
      setThemeOpen(false);
      setMoreOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [exportOpen, themeOpen, moreOpen]);

  // 跟随顶栏实际宽度切换草稿提示的紧凑/完整形态（侧栏/大纲拖拽或窗口缩放都能生效）；
  // 不依赖容器查询，避免给包含 fixed 遮罩的顶栏加 layout containment 改变遮罩定位。
  useEffect(() => {
    const el = topbarRef.current;
    if (!el) return;
    const update = () => {
      setCompactDraftStatus(el.clientWidth > 0 && el.clientWidth < 580);
    };
    update();
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", update);
      return () => window.removeEventListener("resize", update);
    }
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  return (
    <div className="editor-topbar" ref={topbarRef}>
      <div className="topbar-left">
        <button
          className="topbar-btn"
          onClick={onToggleSidebar}
          title="切换侧边栏 (Ctrl/Cmd+\)"
          aria-label="切换侧边栏"
        >
          <IconPanelLeft size={15} />
        </button>
        <span className="topbar-file" title={fileTitle}>
          {displayName}
        </span>
        <SaveIndicator compact={compactDraftStatus} />
      </div>

      <div className="topbar-actions">
        <button
          className={`topbar-btn topbar-btn-label${sourceMode ? " topbar-btn-active" : ""}`}
          onClick={onToggleSourceMode}
          title="源代码模式 (Ctrl/Cmd+Alt+S)"
          aria-pressed={sourceMode}
        >
          <IconCode size={14} />
          {sourceMode ? "富文本" : "源码"}
        </button>

        <ExportMenu
          open={exportOpen}
          onOpenChange={(next) => {
            setExportOpen(next);
            if (next) {
              setThemeOpen(false);
              setMoreOpen(false);
            }
          }}
          getEditor={getEditor}
          sourceMode={sourceMode}
        />

        <ThemeMenu
          open={themeOpen}
          onOpenChange={(next) => {
            setThemeOpen(next);
            if (next) {
              setExportOpen(false);
              setMoreOpen(false);
            }
          }}
        />

        <MoreMenu
          open={moreOpen}
          onOpenChange={(next) => {
            setMoreOpen(next);
            if (next) {
              setExportOpen(false);
              setThemeOpen(false);
            }
          }}
          zenMode={false}
          onToggleZen={onToggleZenMode}
          onOpenShortcuts={onOpenShortcuts}
          onOpenSettings={onOpenSettings}
        />
      </div>
    </div>
  );
}
