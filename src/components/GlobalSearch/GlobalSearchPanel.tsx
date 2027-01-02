// 全局搜索面板（#500）
//
// - 已打开文件夹工作区：搜索工作区所有 .md（磁盘结果 + 未保存内存缓冲合并，沿用 #370 语义）；
// - 未打开文件夹（单文件模式 / 仅打开了若干文件）：不再报「未打开工作区」死胡同，
//   改为搜索已打开标签页（内存内容）+ 最近打开文件（可读内容），并给出
//   「打开所在文件夹并搜索」的一键引导（无需二次选择目录）。
// 快捷键 Ctrl/Cmd+Shift+F 打开，Esc 关闭；页脚可点击切换到快速打开（面板打开期间
// 模态切换快捷键互斥：Ctrl/Cmd+P 不会叠加打开快速打开，需关闭本面板后生效，
// 因此面板内不把它标成可用快捷键）。

import {
  useState,
  useRef,
  useEffect,
  useMemo,
  useCallback,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import type { Editor } from "@milkdown/kit/core";
import { editorViewCtx } from "@milkdown/kit/core";
import { TextSelection } from "@milkdown/kit/prose/state";
import { useWorkspace } from "../../store/workspace";
import { useUI } from "../../store/ui";
import { useShortcuts, formatBinding } from "../../store/shortcuts";
import { readTextFile, searchInWorkspace, type SearchHit } from "../../lib/fs";
import { mergeSearchResults } from "../../lib/bufferSearch";
import {
  checkLocalRegex,
  searchLocalSources,
  type LocalSearchSource,
} from "../../lib/localSearch";
import { openWorkspaceEntry } from "../../lib/openEntries";
import { formatCmdError } from "../../lib/cmd-error";
import { scrollProsePosIntoView } from "../../lib/editor-scroll";
import { flushAllMarkdownPublishers } from "../Editor/markdown-publisher";
import { flushActiveHydration } from "../Editor/tab-editor-cache";
import {
  baseName,
  commonParentDir,
  isUntitledPath,
  normalizePath,
  parentDir,
  relativeToRoot,
} from "../../lib/path";
import {
  IconFileSearch,
  IconFileText,
  IconFolder,
  IconSearch,
  IconX,
} from "../icons";
import "./GlobalSearchPanel.css";

interface GlobalSearchPanelProps {
  getEditor: () => Editor | undefined;
  onClose: () => void;
  /**
   * App 注入：从搜索面板直接切到快速打开面板。
   * 未提供时页脚只展示快捷键提示（保持组件可独立渲染/单测）。
   */
  onOpenQuickOpen?: () => void;
  /**
   * App 注入：命中选择后 200ms 定位定时器执行前，若用户又打开了其他模态
   * （如 QuickOpen / 新搜索面板），放弃移动选区与抢焦点。未提供时视为无其他模态。
   */
  isAnyModalOpen?: () => boolean;
}

/** 按文件分组命中结果 */
interface GroupedResult {
  path: string;
  hits: SearchHit[];
}

/** 与 Rust 侧 MAX_TOTAL_HITS 一致：磁盘 + 内存合并后的总命中上限 */
const MAX_TOTAL_HITS = 5000;

/** 仅搜索说明（工作区模式，#381；单测按原文锁定） */
const SEARCH_ONLY_GUIDANCE =
  "此面板仅支持工作区搜索；替换请打开对应文件使用查找替换。";

/** 本地搜索模式的检索范围说明 */
const LOCAL_SEARCH_GUIDANCE =
  "未打开文件夹时，搜索范围为已打开的标签页与最近打开的文件；替换请打开对应文件使用查找替换。";

/** 非法正则的友好提示（#500） */
const INVALID_REGEX_MESSAGE =
  "正则表达式无效：请检查括号、方括号与转义写法后重试。";

/** 本地搜索不支持的 Rust 风格正则提示（#500） */
const LOCAL_UNSUPPORTED_REGEX_MESSAGE =
  "该正则使用了本地搜索不支持的语法（如 (?i) 内联标志、Unicode 属性类），可改用常见正则写法或「区分大小写」开关。";

/** 内容含非 ASCII 时 \w/\d/\b 语义差异导致未检索的说明（#500） */
const LOCAL_SEMANTICS_UNSUPPORTED_MESSAGE =
  "本地搜索使用浏览器正则引擎，\\w、\\d、\\b 等写法与工作区模式（Rust Unicode 语义）不同，遇到非 ASCII 内容时会跳过。可改用明确的字符类，或打开文件夹后搜索。";

/** 本地搜索来源统计（区分实际检索 / 语法不支持 / 非 ASCII 语义差异） */
interface LocalSearchStats {
  searchedCount: number;
  syntaxUnsupportedCount: number;
  semanticsUnsupportedCount: number;
}

const EMPTY_LOCAL_STATS: LocalSearchStats = {
  searchedCount: 0,
  syntaxUnsupportedCount: 0,
  semanticsUnsupportedCount: 0,
};

/** 未命名草稿的展示名（与 TabsBar 的「未命名 N」口径一致） */
function draftDisplayName(path: string): string | null {
  const m = path.match(/^untitled-(\d+)$/);
  return m ? `未命名 ${m[1]}` : null;
}

/** 分组标题展示：草稿用「未命名 N」，普通文件用相对基准路径 */
function groupDisplayName(
  path: string,
  rootPath: string | null,
  localBase: string | null,
  isFolderWorkspace: boolean,
): string {
  const draft = draftDisplayName(path);
  if (draft) return draft;
  if (isFolderWorkspace) return relativeToRoot(path, rootPath);
  if (localBase) return relativeToRoot(path, localBase);
  return normalizePath(path);
}

/** 把底层错误翻译成有指导性的提示（#500：错误提示友好且可行动） */
function describeSearchError(raw: string): string {
  if (/正则编译失败|invalid regular expression|invalid regex/i.test(raw)) {
    return INVALID_REGEX_MESSAGE;
  }
  if (/工作区不存在/.test(raw)) {
    const detail = raw.replace(/^工作区不存在[:：]\s*/, "");
    return `找不到工作区文件夹（${detail}）。请确认文件夹仍然存在，或重新打开文件夹。`;
  }
  return raw.trim() ? `搜索失败：${raw}` : "搜索失败，请稍后重试。";
}

/** 高亮预览文本中的匹配词 */
function highlightPreview(
  preview: string,
  query: string,
  useRegex: boolean,
  caseSensitive: boolean,
): ReactNode {
  if (!query) return preview;
  let pattern: string;
  try {
    pattern = useRegex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(pattern, caseSensitive ? "g" : "gi");
    const parts: ReactNode[] = [];
    let last = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(preview)) !== null) {
      if (m.index > last) parts.push(preview.slice(last, m.index));
      parts.push(
        <mark key={m.index} className="gs-highlight">
          {m[0]}
        </mark>,
      );
      last = m.index + m[0].length;
      if (m[0].length === 0) re.lastIndex++;
    }
    if (last < preview.length) parts.push(preview.slice(last));
    return parts;
  } catch {
    return preview;
  }
}

export function GlobalSearchPanel({
  getEditor,
  onClose,
  onOpenQuickOpen,
  isAnyModalOpen,
}: GlobalSearchPanelProps) {
  const rootPath = useWorkspace((s) => s.rootPath);
  const workspaceMode = useWorkspace((s) => s.workspaceMode);
  const openFile = useWorkspace((s) => s.openFile);
  const activeTabPath = useWorkspace((s) => s.activeTabPath);
  const currentFile = useWorkspace((s) => s.currentFile);
  const openTabCount = useWorkspace((s) => s.openTabs.length);
  const recentExtraCount = useWorkspace(
    (s) =>
      s.recentFiles.filter((p) => !s.openTabs.some((t) => t.path === p)).length,
  );
  /** 最近打开的真实文件（草稿没有所在文件夹时的兜底锚点，避免信任可能过期的 rootPath） */
  const recentAnchorPath = useWorkspace(
    (s) => s.recentFiles.find((p) => !isUntitledPath(p)) ?? null,
  );
  const quickOpenBinding = useShortcuts((s) => s.getBinding("quickOpen"));

  const [query, setQuery] = useState("");
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [useRegex, setUseRegex] = useState(false);
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [truncated, setTruncated] = useState(false);
  /** 内存侧正则编译失败（Rust 合法但 JS 不支持），未保存内容未被检索（#370 评审） */
  const [bufferRegexUnsupported, setBufferRegexUnsupported] = useState(false);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** 点击命中项打开文件失败的反馈（文件可能已被删除），留在面板内可见 */
  const [jumpError, setJumpError] = useState<string | null>(null);
  /** 本地搜索被跳过的最近文件数（已不存在 / 无权限） */
  const [skippedRecentCount, setSkippedRecentCount] = useState(0);
  /** 本地搜索来源统计（实际检索 / 语法不支持 / 非 ASCII 语义差异） */
  const [localStats, setLocalStats] = useState<LocalSearchStats>(EMPTY_LOCAL_STATS);
  /** 本地正则预检直接拦下（Rust 写法本地不支持，未执行检索） */
  const [localRegexBlocked, setLocalRegexBlocked] = useState(false);
  /** 一键打开文件夹进行中（按钮禁用 + 忙状态） */
  const [openingFolder, setOpeningFolder] = useState(false);
  const [folderOpenError, setFolderOpenError] = useState<string | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);

  const inputRef = useRef<HTMLInputElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const backdropRef = useRef<HTMLDivElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const searchSeqRef = useRef(0);
  /** 组件已卸载（面板关闭）时失效：阻止在途 openFile 的续体误关新模态/抢焦点 */
  const aliveRef = useRef(true);
  /** 连续点击多条命中时只允许最后一次跳转生效 */
  const jumpSeqRef = useRef(0);

  /** 单文件模式的 rootPath 只是当前文件父目录，不应当作工作区根扫描整个目录 */
  const isFolderWorkspace = Boolean(rootPath) && workspaceMode !== "file";
  const quickOpenKeys = formatBinding(quickOpenBinding);

  /** 「打开所在文件夹并搜索」的目标目录：优先当前真实文档的父目录 */
  const openFolderTarget = useMemo(() => {
    const activePath = activeTabPath ?? currentFile;
    if (activePath && !isUntitledPath(activePath)) {
      const dir = parentDir(activePath);
      if (dir && dir !== activePath) return dir;
    }
    if (!isFolderWorkspace && activePath) {
      // 未命名草稿没有所在文件夹：rootPath 可能停留在更早打开文件的父目录，优先取
      // 最近打开的真实文件父目录，仍不可得才退回 rootPath。
      // 没有任何当前文件时不臆造「所在文件夹」，交给选择器入口。
      if (recentAnchorPath) {
        const dir = parentDir(recentAnchorPath);
        if (dir && dir !== recentAnchorPath) return dir;
      }
      if (rootPath) return rootPath;
    }
    return null;
  }, [
    activeTabPath,
    currentFile,
    isFolderWorkspace,
    workspaceMode,
    rootPath,
    recentAnchorPath,
  ]);

  // aria-modal 语义落地（#500 复审）：背景兄弟节点 inert + aria-hidden（含打开后新挂载的
  // 浮层，用 MutationObserver 持续覆盖），关闭/卸载后还原并把焦点归还打开前的触发元素。
  // 必须先于「自动聚焦搜索框」执行：否则 previousFocus 记录到的会是输入框自身。
  useEffect(() => {
    const backdrop = backdropRef.current;
    if (!backdrop) return;
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    const parent = backdrop.parentElement;
    const touched = new Map<
      Element,
      { hadInert: boolean; prevAria: string | null }
    >();
    const inertSibling = (el: Element) => {
      if (el === backdrop || touched.has(el)) return;
      // 比搜索层级更高的独立阻断模态（冲突确认 / PDF 导出反馈，独立于 App.activeModal）
      // 绝不能反被搜索 inert，否则顶层按钮不可点、Esc 失效；App 也会在它们出现时关闭搜索，
      // 这里做竞态兜底。兼容两种根结构：根节点自身带 aria-modal（ConflictDialog）或
      // 其内部挂载 dialog section（ExportFeedbackDialog 的 .export-feedback-backdrop）。
      if (
        el.matches('[role="dialog"][aria-modal="true"]') ||
        el.querySelector('[role="dialog"][aria-modal="true"]') !== null
      ) {
        return;
      }
      touched.set(el, {
        hadInert: el.hasAttribute("inert"),
        prevAria: el.getAttribute("aria-hidden"),
      });
      el.setAttribute("inert", "");
      el.setAttribute("aria-hidden", "true");
    };
    let observer: MutationObserver | null = null;
    if (parent) {
      for (const child of Array.from(parent.children)) inertSibling(child);
      observer = new MutationObserver((records) => {
        for (const record of records) {
          for (const node of Array.from(record.addedNodes)) {
            if (node instanceof Element) inertSibling(node);
          }
        }
      });
      observer.observe(parent, { childList: true });
    }
    // 背景浮层可能主动抢焦点：焦点一旦落到对话框外就拉回搜索框
    // （但更高层阻断模态主动接管焦点时让位，不与其互相抢夺）
    const onFocusIn = (e: FocusEvent) => {
      const dialog = panelRef.current;
      if (!dialog) return;
      if (e.target instanceof Node && dialog.contains(e.target)) return;
      if (e.target instanceof Element) {
        const overlay = e.target.closest('[role="dialog"][aria-modal="true"]');
        if (overlay && overlay !== dialog && !overlay.contains(dialog)) return;
      }
      (inputRef.current ?? dialog).focus();
    };
    document.addEventListener("focusin", onFocusIn, true);
    return () => {
      observer?.disconnect();
      document.removeEventListener("focusin", onFocusIn, true);
      for (const [el, prev] of touched) {
        if (!prev.hadInert) el.removeAttribute("inert");
        if (prev.prevAria === null) el.removeAttribute("aria-hidden");
        else el.setAttribute("aria-hidden", prev.prevAria);
      }
      const prev = previousFocusRef.current;
      if (prev && prev.isConnected) prev.focus();
    };
  }, []);

  // 打开时自动聚焦
  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  // 一键/选择器打开文件夹成功后引导卡卸载，焦点必须回到搜索框（否则落到 body，Tab 易逃逸）
  const wasFolderWorkspaceRef = useRef(isFolderWorkspace);
  useEffect(() => {
    if (!wasFolderWorkspaceRef.current && isFolderWorkspace) {
      inputRef.current?.focus();
    }
    wasFolderWorkspaceRef.current = isFolderWorkspace;
  }, [isFolderWorkspace]);

  // Tab 焦点陷阱挂在 window 上：即使点击空白处使 activeElement 变成 body，
  // 再按 Tab 仍会被拉回面板内，满足 aria-modal 的「背景不可交互」语义。
  useEffect(() => {
    const onTabKey = (e: KeyboardEvent) => {
      if (e.key !== "Tab") return;
      const panel = panelRef.current;
      if (!panel) return;
      const active = document.activeElement;
      // 焦点已进入更高层的独立阻断模态（冲突确认 / PDF 导出）时，不把它拉回搜索面板
      if (active instanceof Element) {
        const activeDialog = active.closest('[role="dialog"][aria-modal="true"]');
        if (
          activeDialog &&
          activeDialog !== panel &&
          !activeDialog.contains(panel)
        ) {
          return;
        }
      }
      const focusables = Array.from(
        panel.querySelectorAll<HTMLElement>(
          'button:not([disabled]), input:not([disabled])',
        ),
      );
      if (focusables.length === 0) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const inside = active instanceof HTMLElement && panel.contains(active);
      if (!inside) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
        return;
      }
      if (e.shiftKey) {
        if (active === first) {
          e.preventDefault();
          last.focus();
        }
        return;
      }
      if (active === last) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onTabKey);
    return () => window.removeEventListener("keydown", onTabKey);
  }, []);

  // 关闭面板（卸载）等价于发起一次「空查询」的新请求：命令入口会分配新代次（由 Rust 侧分配，
  // #241）后空查询立即返回（不扫描），在途旧扫描在检查点看到代次推进后提前退出（#163）。
  // 结果被丢弃，故 fire-and-forget。
  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      jumpSeqRef.current++;
      searchSeqRef.current++;
      const state = useWorkspace.getState();
      // 只有工作区模式才可能发起过后端扫描；本地搜索无在途扫描可取消
      if (state.rootPath && state.workspaceMode !== "file") {
        void searchInWorkspace(state.rootPath, "", false, false);
      }
    };
  }, []);

  // Esc 关闭（若有更高层独立阻断模态覆盖，让它的 Esc 优先处理；组字期间交给输入法）
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      if (e.key !== "Escape") return;
      const dialog = panelRef.current;
      const hasHigherOverlay = Array.from(
        document.querySelectorAll('[role="dialog"][aria-modal="true"]'),
      ).some(
        (el) =>
          el !== dialog &&
          !(dialog?.contains(el) ?? false) &&
          !el.contains(dialog),
      );
      if (hasHigherOverlay) return;
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  // 防抖搜索：本地序号只作 UI 竞态守卫（丢弃迟到响应）；「取消后端在途旧搜索」由 Rust 侧
  // 代次负责（#241——每次请求在命令入口推进全局代次），前端不再维护、也不传递代次
  useEffect(() => {
    const seq = ++searchSeqRef.current;
    setJumpError(null);
    if (!query.trim()) {
      setHits([]);
      setTruncated(false);
      setBufferRegexUnsupported(false);
      setError(null);
      setActiveIndex(0);
      setSearching(false);
      setSkippedRecentCount(0);
      setLocalStats(EMPTY_LOCAL_STATS);
      setLocalRegexBlocked(false);
      return;
    }
    setSearching(true);
    setError(null);
    const timer = setTimeout(() => {
      // #370：先 flush 编辑器序列化防抖（150ms），让「刚输入但未发布」的
      // 内容进入 store，内存缓冲搜索才能覆盖（与保存/冲突路径同一口径）
      flushAllMarkdownPublishers();
      const state = useWorkspace.getState();
      // 单文件模式的 rootPath 是当前文件父目录，不能当作工作区根扫整目录
      const searchRoot =
        state.rootPath && state.workspaceMode !== "file" ? state.rootPath : null;

      if (searchRoot) {
        const { openTabs } = state;
        // 未保存来源：dirty tab（含冲突暂停自动保存的）与未命名草稿。
        // 这些文件的磁盘命中是旧版本，由 mergeSearchResults 按文件去重替换
        const unsavedTabs = openTabs.filter((t) => t.dirty || t.isUntitled);

        searchInWorkspace(searchRoot, query, caseSensitive, useRegex)
          .then((result) => {
            if (searchSeqRef.current !== seq) return;
            // 磁盘旧命中按文件去重后与内存命中合并（合并语义见 bufferSearch）
            const merged = mergeSearchResults(
              result,
              unsavedTabs,
              { query, caseSensitive, useRegex },
              MAX_TOTAL_HITS,
            );
            setHits(merged.hits);
            setTruncated(merged.truncated);
            setBufferRegexUnsupported(merged.unsupportedBufferRegex);
            setSkippedRecentCount(0);
            setLocalStats(EMPTY_LOCAL_STATS);
            setLocalRegexBlocked(false);
            setActiveIndex(0);
            setSearching(false);
          })
          .catch((e) => {
            if (searchSeqRef.current !== seq) return;
            setHits([]);
            setTruncated(false);
            setBufferRegexUnsupported(false);
            setSkippedRecentCount(0);
            setLocalStats(EMPTY_LOCAL_STATS);
            setLocalRegexBlocked(false);
            setError(describeSearchError(formatCmdError(e).message));
            setSearching(false);
          });
        return;
      }

      // 未打开文件夹：本地搜索——已打开标签页（内存）+ 最近打开文件（可读磁盘内容）
      if (useRegex) {
        const regexCheck = checkLocalRegex(query, caseSensitive);
        if (regexCheck === "invalid") {
          setHits([]);
          setTruncated(false);
          setBufferRegexUnsupported(false);
          setSkippedRecentCount(0);
          setLocalStats(EMPTY_LOCAL_STATS);
          setLocalRegexBlocked(false);
          setError(INVALID_REGEX_MESSAGE);
          setSearching(false);
          return;
        }
        if (regexCheck === "unsupported") {
          // 本地没有 Rust 侧兜底：Rust 写法直接给出明确的不支持说明（区别于语法错误）
          setHits([]);
          setTruncated(false);
          setBufferRegexUnsupported(true);
          setSkippedRecentCount(0);
          setLocalStats(EMPTY_LOCAL_STATS);
          setLocalRegexBlocked(true);
          setError(null);
          setActiveIndex(0);
          setSearching(false);
          return;
        }
      }

      const { openTabs, recentFiles } = state;
      const openPaths = new Set(openTabs.map((t) => t.path));
      const sources: LocalSearchSource[] = openTabs.map((t) => ({
        path: t.path,
        content: t.content,
        unsaved: Boolean(t.dirty || t.isUntitled),
      }));
      // 已打开的标签页用内存内容（含未保存修改），不再读盘；最近文件只读未打开部分
      const recentToRead = recentFiles.filter((p) => !openPaths.has(p));

      void Promise.all(
        recentToRead.map(async (path) => {
          try {
            return { path, content: (await readTextFile(path)) as string | null };
          } catch {
            return { path, content: null };
          }
        }),
      )
        .then((readResults) => {
          if (searchSeqRef.current !== seq) return;
          let skipped = 0;
          for (const item of readResults) {
            if (item.content === null) {
              skipped++;
            } else {
              sources.push({ path: item.path, content: item.content, unsaved: false });
            }
          }
          const merged = searchLocalSources(
            sources,
            { query, caseSensitive, useRegex },
            MAX_TOTAL_HITS,
          );
          setHits(merged.hits);
          setTruncated(merged.truncated);
          setBufferRegexUnsupported(merged.unsupportedBufferRegex);
          setSkippedRecentCount(skipped);
          setLocalStats({
            searchedCount: merged.searchedCount,
            syntaxUnsupportedCount: merged.syntaxUnsupportedCount,
            semanticsUnsupportedCount: merged.semanticsUnsupportedCount,
          });
          setLocalRegexBlocked(false);
          setActiveIndex(0);
          setSearching(false);
        })
        .catch((e) => {
          if (searchSeqRef.current !== seq) return;
          setHits([]);
          setTruncated(false);
          setBufferRegexUnsupported(false);
          setSkippedRecentCount(0);
          setLocalStats(EMPTY_LOCAL_STATS);
          setLocalRegexBlocked(false);
          setError(describeSearchError(formatCmdError(e).message));
          setSearching(false);
        });
    }, 300);
    return () => clearTimeout(timer);
  }, [query, caseSensitive, useRegex, rootPath, workspaceMode]);

  // 按文件分组
  const grouped = useMemo<GroupedResult[]>(() => {
    const map = new Map<string, SearchHit[]>();
    for (const h of hits) {
      const arr = map.get(h.path) ?? [];
      arr.push(h);
      map.set(h.path, arr);
    }
    return Array.from(map.entries()).map(([path, hs]) => ({ path, hits: hs }));
  }, [hits]);

  // 本地模式跨目录展示基准（与 Quick Open 单文件模式同思路：共同父目录区分同名文件）
  const localDisplayBase = useMemo(() => {
    if (isFolderWorkspace) return null;
    const paths = hits.map((h) => h.path).filter((p) => !isUntitledPath(p));
    if (paths.length === 0) return null;
    return commonParentDir(paths);
  }, [hits, isFolderWorkspace]);

  const totalHits = hits.length;
  /**
   * 本地模式正则受限的两种互斥状态（#500 复审：语法不支持是模式级的，一旦命中则
   * 全部来源跳过检索，因此不存在「部分语法不支持 + 部分已检索」的混合态）：
   * - 全部来源未检索：预检拦下 / 全部语法不支持 / 全部非 ASCII 语义差异；
   * - 部分来源未检索（仅 semantics：同一次搜索中 ASCII 来源可检索，非 ASCII 来源被跳过）。
   */
  const localSyntaxUnsupported =
    !isFolderWorkspace &&
    (localRegexBlocked ||
      (localStats.searchedCount === 0 && localStats.syntaxUnsupportedCount > 0));
  const localSemanticsUnsupportedOnly =
    !isFolderWorkspace &&
    !localSyntaxUnsupported &&
    localStats.searchedCount === 0 &&
    localStats.semanticsUnsupportedCount > 0;
  const localZeroSearchedBlocked =
    localSyntaxUnsupported || localSemanticsUnsupportedOnly;
  const localPartialUnsupported =
    !isFolderWorkspace &&
    localStats.searchedCount > 0 &&
    localStats.semanticsUnsupportedCount > 0;

  /** 跳转到命中位置 */
  const jumpTo = async (hit: SearchHit) => {
    const token = ++jumpSeqRef.current;
    setJumpError(null);
    try {
      await openFile(hit.path);
    } catch (e) {
      if (!aliveRef.current || jumpSeqRef.current !== token) return;
      // #500：面板遮罩下用户看不到侧栏的行内错误，必须在本面板内给出可见反馈
      const raw = formatCmdError(e).message;
      setJumpError(
        `无法打开「${draftDisplayName(hit.path) ?? baseName(hit.path)}」：${raw}。请关闭后重试或重新搜索。`,
      );
      return;
    }
    // 面板已被关闭（Esc/切模态）或已有更新的跳转：放弃续体，不得误关新模态或抢焦点
    if (!aliveRef.current || jumpSeqRef.current !== token) return;
    // 文件读取期间若用户选择了其他文件，旧结果不得在新编辑器中移动光标
    if (useWorkspace.getState().currentFile !== hit.path) return;
    // 命中跳转即关闭模态（与 QuickOpen 一致）：把编辑权交还编辑器，避免
    // aria-modal 的 inert/焦点守卫与「光标定位到命中处并聚焦编辑器」互相冲突。
    // 后续 200ms 定位定时器在关闭后继续执行（卸载清理已还原背景与 inert）。
    onClose();
    // 等编辑器更新后定位光标
    setTimeout(() => {
      // 跳转后 200ms 内用户若又打开了其他模态（QuickOpen/新搜索面板等），
      // 不抢焦点也不移动背景选区。
      if (isAnyModalOpen?.()) return;
      if (useWorkspace.getState().currentFile !== hit.path) return;
      const editor = getEditor();
      if (!editor) return;
      editor.action((ctx) => {
        const view = ctx.get(editorViewCtx);
        // #431 评审：大文档切回时是分片水合，view.state.doc 可能只有首片。
        // 不补齐就按文本查找，命中在后续分片时会找不到而回退到位置 0（跳到文首）。
        flushActiveHydration(view);
        const doc = view.state.doc;

        // 1) 文本匹配定位：找到「点击项是本文件第几处命中」，定位到对应的第 N 次出现，
        //    而不是永远跳到第一处（ProseMirror 中 paragraph/heading 是独立块节点，
        //    节点文本不含 \n，按行号累计算不出来，只能按出现次序定位）
        // 正则搜索时 query 是模式串，先从命中行预览里提取实际匹配文本再找
        let searchTarget = query;
        if (useRegex && searchTarget) {
          try {
            const re = new RegExp(searchTarget, caseSensitive ? "" : "i");
            const m = re.exec(hit.preview);
            if (m) searchTarget = m[0];
          } catch {
            // 非法正则：放弃文本定位，走块级回退
          }
        }

        const holder: { pos: number | null } = { pos: null };
        if (searchTarget) {
          // 本文件内排在点击项之前的命中数（hits 按文件内行序返回）
          const sameFileHits = hits.filter((h) => h.path === hit.path);
          const nth = Math.max(0, sameFileHits.indexOf(hit));
          const target = caseSensitive ? searchTarget : searchTarget.toLowerCase();

          let occurrence = 0;
          doc.descendants((node, pos) => {
            if (holder.pos !== null) return false;
            if (node.isText && node.text) {
              const text = caseSensitive ? node.text : node.text.toLowerCase();
              let from = 0;
              for (;;) {
                const idx = text.indexOf(target, from);
                if (idx === -1) break;
                if (occurrence === nth) {
                  holder.pos = pos + idx;
                  return false;
                }
                occurrence++;
                from = idx + Math.max(1, target.length);
              }
            }
            return true;
          });
        }

        // 2) 文本未命中（文档已编辑/正则异常）：回退按顶层块序号近似行号定位
        if (holder.pos === null) {
          let blockIndex = 1;
          doc.forEach((_node, offset) => {
            if (holder.pos !== null) return;
            if (blockIndex === hit.line) {
              holder.pos = offset + 1;
            }
            blockIndex++;
          });
        }

        try {
          const finalPos = Math.max(0, Math.min(holder.pos ?? 0, doc.content.size));
          const sel = TextSelection.near(doc.resolve(finalPos));
          view.dispatch(view.state.tr.setSelection(sel));
          view.focus();
          // ProseMirror 的 tr.scrollIntoView 在 Milkdown 下不会滚动真实宿主 .editor-scroll，
          // 等选区布局落定后由辅助函数滚动编辑区到命中行（#500 复审）
          requestAnimationFrame(() => {
            if (!view.dom.isConnected) return;
            scrollProsePosIntoView(view, sel.from);
          });
        } catch {
          // 忽略定位失败
        }
      });
    }, 200);
  };

  /** 一键：直接打开当前文档所在文件夹（不弹目录选择器），保持查询并自动继续搜索 */
  const openFolderAndSearch = useCallback(async () => {
    if (!openFolderTarget || openingFolder) return;
    setOpeningFolder(true);
    setFolderOpenError(null);
    try {
      await useWorkspace.getState().openWorkspace(openFolderTarget);
      const after = useWorkspace.getState();
      if (after.workspaceMode !== "folder" || !after.rootPath) {
        throw new Error("打开被其他操作中断");
      }
      // 打开文件夹后确保侧边栏可见，用户能立刻看到文件树
      useUI.getState().setSidebarVisible(true);
    } catch (e) {
      const raw = formatCmdError(e).message;
      setFolderOpenError(
        `无法打开文件夹：${raw}。你仍可以搜索已打开与最近的文件。`,
      );
    } finally {
      setOpeningFolder(false);
    }
  }, [openFolderTarget, openingFolder]);

  /** 通过系统目录选择器打开文件夹（无当前文件或想换一个文件夹时） */
  const openFolderWithPicker = useCallback(async () => {
    if (openingFolder) return;
    setOpeningFolder(true);
    setFolderOpenError(null);
    try {
      await openWorkspaceEntry();
    } finally {
      setOpeningFolder(false);
    }
  }, [openingFolder]);

  // 键盘上下导航
  const handleKeyDown = (e: ReactKeyboardEvent) => {
    // 输入法组字期间（中文/日文候选）的 Enter/方向键是候选确认与选择，不是面板命令：
    // 与 QuickOpenPanel 同口径，避免确认候选时误打开命中项并关闭面板（#500 复审）
    if (e.nativeEvent.isComposing) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActiveIndex((i) => Math.min(i + 1, Math.max(hits.length - 1, 0)));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIndex((i) => Math.max(i - 1, 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      const hit = hits[activeIndex];
      if (hit) void jumpTo(hit);
    }
  };

  const placeholder = isFolderWorkspace
    ? "在工作区搜索…"
    : "搜索已打开与最近文件…";

  const scopeDescription =
    openTabCount + recentExtraCount > 0
      ? `正在搜索 ${
          openTabCount > 0 ? `${openTabCount} 个已打开标签页` : ""
        }${
          openTabCount > 0 && recentExtraCount > 0 ? "与 " : ""
        }${
          recentExtraCount > 0 ? `${recentExtraCount} 个最近文件` : ""
        }。打开文件夹后可以搜索其中全部 Markdown。`
      : "还没有打开文件。打开文件夹后可以搜索其中全部 Markdown；也可以先打开几个文件，再回到这里一起搜索。";

  return (
    <div
      className="gs-backdrop"
      ref={backdropRef}
      data-titlebar-overlay=""
      onClick={onClose}
    >
      <div
        className="gs-modal"
        ref={panelRef}
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="全局搜索"
      >
        <div className="gs-header">
          <input
            ref={inputRef}
            className="gs-input"
            type="text"
            aria-label="搜索关键词"
            placeholder={placeholder}
            autoComplete="off"
            spellCheck={false}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleKeyDown}
          />
          <div className="gs-toggles">
            <label className="gs-toggle" title="区分大小写">
              <input
                type="checkbox"
                aria-label="区分大小写"
                checked={caseSensitive}
                onChange={(e) => setCaseSensitive(e.target.checked)}
              />
              <span>Aa</span>
            </label>
            <label className="gs-toggle" title="正则表达式">
              <input
                type="checkbox"
                aria-label="正则表达式"
                checked={useRegex}
                onChange={(e) => setUseRegex(e.target.checked)}
              />
              <span>.*</span>
            </label>
          </div>
          <button
            type="button"
            className="gs-close"
            onClick={onClose}
            title="关闭 (Esc)"
            aria-label="关闭 (Esc)"
          >
            <IconX size={15} />
          </button>
        </div>

        {!isFolderWorkspace && (
          <section className="gs-scope" aria-label="搜索范围与文件夹">
            <div className="gs-scope-main">
              <span className="gs-scope-icon" aria-hidden="true">
                <IconFolder size={16} />
              </span>
              <div className="gs-scope-copy">
                <p className="gs-scope-title">当前未打开文件夹</p>
                <p className="gs-scope-desc">{scopeDescription}</p>
              </div>
            </div>
            <div className="gs-scope-actions">
              {openFolderTarget ? (
                <>
                  <button
                    type="button"
                    className="gs-btn gs-btn-primary"
                    onClick={() => void openFolderAndSearch()}
                    disabled={openingFolder}
                    aria-busy={openingFolder || undefined}
                    title={`打开所在文件夹：${openFolderTarget}`}
                  >
                    {openingFolder && (
                      <span className="gs-spinner" aria-hidden="true" />
                    )}
                    {openingFolder ? "正在打开…" : "打开所在文件夹并搜索"}
                  </button>
                  <button
                    type="button"
                    className="gs-btn gs-btn-secondary"
                    onClick={() => void openFolderWithPicker()}
                    disabled={openingFolder}
                    title="选择其他文件夹"
                  >
                    选择其他文件夹…
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="gs-btn gs-btn-primary"
                  onClick={() => void openFolderWithPicker()}
                  disabled={openingFolder}
                  aria-busy={openingFolder || undefined}
                >
                  {openingFolder && (
                    <span className="gs-spinner" aria-hidden="true" />
                  )}
                  {openingFolder ? "正在打开…" : "打开文件夹…"}
                </button>
              )}
            </div>
            {folderOpenError && (
              <p className="gs-scope-error" role="alert">
                {folderOpenError}
              </p>
            )}
          </section>
        )}

        <div className="gs-status">
          <div className="gs-status-row">
            <span className="gs-scope-tag">
              {isFolderWorkspace
                ? `工作区 · ${baseName(rootPath ?? "") || rootPath}`
                : "已打开与最近文件"}
            </span>
            <span
              className="gs-status-live"
              role="status"
              aria-live="polite"
            >
              {searching && <span>搜索中…</span>}
              {!searching && !error && query.trim() && (
                <>
                  {(totalHits > 0 || !localZeroSearchedBlocked) && (
                    <span>
                      {totalHits > 0
                        ? truncated
                          ? `${grouped.length} 个文件，${totalHits} 处匹配（已达 5000 条上限，结果已截断）`
                          : `${grouped.length} 个文件，${totalHits} 处匹配`
                        : "无匹配结果"}
                    </span>
                  )}
                  {/* #370 评审：内存侧正则编译失败时不得静默丢弃未保存内容的命中 */}
                  {bufferRegexUnsupported && isFolderWorkspace && (
                    <span className="gs-warn">
                      该正则在未保存内容中不受支持，结果未包含未保存/未命名文件
                    </span>
                  )}
                  {localSyntaxUnsupported && (
                    <span className="gs-warn">
                      该正则在本地搜索中不受支持，未执行检索
                    </span>
                  )}
                  {localSemanticsUnsupportedOnly && (
                    <span className="gs-warn">
                      含非 ASCII 内容的文件未检索（本地正则引擎限制）
                    </span>
                  )}
                  {localPartialUnsupported && (
                    <span className="gs-warn">
                      部分含非 ASCII 内容的文件未检索（本地正则引擎限制），结果可能不完整
                    </span>
                  )}
                </>
              )}
              {!searching && !error && skippedRecentCount > 0 && (
                <span className="gs-warn">
                  {skippedRecentCount} 个最近文件已不存在或无法读取，已跳过
                </span>
              )}
            </span>
          </div>
          {!searching && error && (
            <p className="gs-status-error gs-error" role="alert">
              {error}
            </p>
          )}
          {!searching && jumpError && (
            <p className="gs-status-error gs-warn" role="alert">
              {jumpError}
            </p>
          )}
          <span className="gs-guidance" role="note">
            {isFolderWorkspace ? SEARCH_ONLY_GUIDANCE : LOCAL_SEARCH_GUIDANCE}
          </span>
        </div>

        <div className="gs-results">
          {grouped.map((group) => {
            // 同一文件的命中同源（磁盘或内存），任一带 unsaved 即整组标注
            const unsaved = group.hits.some((h) => h.unsaved);
            return (
              <div key={group.path} className="gs-group">
                <div className="gs-group-header" title={group.path}>
                  <span className="gs-file-icon">
                    <IconFileText size={14} />
                  </span>
                  <span className="gs-file-name">
                    {groupDisplayName(
                      group.path,
                      rootPath,
                      localDisplayBase,
                      isFolderWorkspace,
                    )}
                  </span>
                  {unsaved && (
                    <span
                      className="gs-unsaved-badge"
                      title="内容尚未保存到磁盘"
                    >
                      未保存
                    </span>
                  )}
                  <span className="gs-count">{group.hits.length}</span>
                </div>
                {group.hits.map((hit) => {
                  const idx = hits.indexOf(hit);
                  const active = idx === activeIndex;
                  return (
                    <button
                      key={`${hit.path}:${hit.line}:${hit.column}`}
                      type="button"
                      className={`gs-hit${active ? " gs-hit-active" : ""}`}
                      onClick={() => void jumpTo(hit)}
                      onMouseEnter={() => setActiveIndex(idx)}
                    >
                      <span className="gs-line">行 {hit.line}</span>
                      <span className="gs-preview">
                        {highlightPreview(
                          hit.preview,
                          query,
                          useRegex,
                          caseSensitive,
                        )}
                      </span>
                    </button>
                  );
                })}
              </div>
            );
          })}
          {!searching &&
            !error &&
            query.trim() &&
            localSyntaxUnsupported &&
            totalHits === 0 && (
            <div className="gs-empty">
              <span className="gs-empty-icon" aria-hidden="true">
                <IconSearch size={20} />
              </span>
              <p className="gs-empty-title">该正则暂不支持本地搜索</p>
              <p className="gs-empty-hint">
                {LOCAL_UNSUPPORTED_REGEX_MESSAGE}
              </p>
            </div>
          )}
          {!searching &&
            !error &&
            query.trim() &&
            localSemanticsUnsupportedOnly &&
            totalHits === 0 && (
            <div className="gs-empty">
              <span className="gs-empty-icon" aria-hidden="true">
                <IconSearch size={20} />
              </span>
              <p className="gs-empty-title">含非 ASCII 内容的文件未检索</p>
              <p className="gs-empty-hint">
                {LOCAL_SEMANTICS_UNSUPPORTED_MESSAGE}
              </p>
            </div>
          )}
          {!searching &&
            !error &&
            query.trim() &&
            totalHits === 0 &&
            !localZeroSearchedBlocked && (
            <div className="gs-empty">
              <span className="gs-empty-icon" aria-hidden="true">
                <IconSearch size={20} />
              </span>
              <p className="gs-empty-title">未找到匹配内容</p>
              <p className="gs-empty-hint">
                {isFolderWorkspace
                  ? "试试更短的关键词；如果开启了区分大小写或正则表达式，也请检查写法。"
                  : localStats.searchedCount > 0
                    ? `已搜索 ${localStats.searchedCount} 个文件（已打开与最近打开）。试试更短的关键词${
                        openFolderTarget
                          ? "，或打开所在文件夹搜索更多 Markdown"
                          : ""
                      }。`
                    : "还没有可搜索的文件：先打开几个 Markdown 文件，或打开一个文件夹。"}
              </p>
            </div>
          )}
          {!query.trim() && (
            <div className="gs-empty">
              <span className="gs-empty-icon" aria-hidden="true">
                <IconSearch size={20} />
              </span>
              <p className="gs-empty-title">输入关键词开始搜索</p>
              <p className="gs-empty-hint">
                {isFolderWorkspace
                  ? rootPath
                    ? `在「${baseName(rootPath) || rootPath}」中搜索全部 Markdown 文件${
                        openTabCount > 0 ? "，并包含未保存的修改" : ""
                      }。`
                    : "在工作区中搜索全部 Markdown 文件。"
                  : "当前未打开文件夹：将搜索已打开的标签页和最近打开的文件。"}
              </p>
              <div className="gs-empty-keys" role="group" aria-label="快捷键提示">
                <span className="gs-empty-key">
                  关闭后按 <kbd className="gs-kbd">{quickOpenKeys}</kbd> 快速打开文件
                </span>
              </div>
            </div>
          )}
        </div>

        <div className="gs-footer">
          <span className="gs-footer-hints">↑↓ 选择 · Enter 跳转 · Esc 关闭</span>
          {onOpenQuickOpen ? (
            <button
              type="button"
              className="gs-footer-link"
              onClick={onOpenQuickOpen}
              title={`切换到快速打开文件（关闭本面板后可按 ${quickOpenKeys}）`}
            >
              <IconFileSearch size={13} aria-hidden="true" />
              快速打开文件
            </button>
          ) : (
            <span className="gs-footer-hint">
              关闭后按 <kbd className="gs-kbd">{quickOpenKeys}</kbd> 快速打开文件
            </span>
          )}
        </div>
      </div>
    </div>
  );
}

export default GlobalSearchPanel;
