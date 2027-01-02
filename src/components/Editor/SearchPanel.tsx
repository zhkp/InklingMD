// 查找替换面板（浮层）
// 通过 getEditor 拿到 Milkdown 编辑器实例，dispatch search meta 触发查找/导航/替换。
// 输入查找词即时搜索，Enter 下一个、Shift+Enter 上一个，Esc 关闭。
// 支持大小写敏感、正则开关，显示当前匹配序号/总数。

import { useEffect, useRef, useState } from "react";
import type { Editor } from "@milkdown/kit/core";
import { editorViewCtx } from "@milkdown/kit/core";
import {
  searchKey,
  replaceCurrent,
  replaceAll,
  scrollToCurrent,
  type SearchOpts,
} from "./search";
import { flushActiveHydration } from "./tab-editor-cache";
import { isOpenModalBlocking } from "../../lib/modal-guard";
import {
  IconArrowDown,
  IconArrowUp,
  IconChevronDown,
  IconChevronRight,
  IconX,
} from "../icons";
import "./SearchPanel.css";

interface Props {
  getEditor: () => Editor | undefined;
  onClose: () => void;
  /** 是否显示替换框（受控） */
  showReplace: boolean;
  onShowReplaceChange: (v: boolean) => void;
  /** 当前文件路径：查找状态按「编辑器实例 + 文件」隔离，避免跨文件串用 */
  filePath?: string;
}

interface PersistedSearchState {
  find: string;
  replace: string;
  caseSensitive: boolean;
  useRegex: boolean;
}

/**
 * 按「编辑器实例 + 文件路径」记录最近一次查找状态（#500 复审）。
 * Ctrl/Cmd+F 开关关闭会卸载本组件（#185 要求关闭即清文档高亮），
 * 查找/替换词与选项留在这里供重开回填，与源码模式 toggleSourceModeSearch
 * 的恢复语义一致；主编辑器跨 tab 复用（#426），所以必须带文件维度，
 * 否则在文件 A 搜过的词会串到文件 B。
 */
const persistedSearchState = new WeakMap<object, Map<string, PersistedSearchState>>();
/** 每个编辑器最多保留的文件查找状态数：超出淘汰最久未写入的条目，避免大工作区长会话线性增长 */
const MAX_PERSISTED_FILES = 50;

function readPersistedSearchState(
  editor: Editor | undefined,
  filePath: string,
): PersistedSearchState | undefined {
  return editor ? persistedSearchState.get(editor)?.get(filePath) : undefined;
}

function writePersistedSearchState(
  editor: Editor,
  filePath: string,
  state: PersistedSearchState,
): void {
  let byFile = persistedSearchState.get(editor);
  if (!byFile) {
    byFile = new Map();
    persistedSearchState.set(editor, byFile);
  }
  // delete + set 让该文件成为最近写入项（Map 迭代顺序即 LRU 顺序）
  byFile.delete(filePath);
  byFile.set(filePath, state);
  if (byFile.size > MAX_PERSISTED_FILES) {
    const oldest = byFile.keys().next().value;
    if (oldest !== undefined) byFile.delete(oldest);
  }
}

export function SearchPanel({
  getEditor,
  onClose,
  showReplace,
  onShowReplaceChange,
  filePath = "",
}: Props) {
  // 仅首次挂载时读取同一编辑器 + 同一文件上次留下的查找状态（只读初始化）
  const [initial] = useState(() => readPersistedSearchState(getEditor(), filePath));
  const [find, setFind] = useState(initial?.find ?? "");
  const [replace, setReplace] = useState(initial?.replace ?? "");
  const [caseSensitive, setCaseSensitive] = useState(initial?.caseSensitive ?? false);
  const [useRegex, setUseRegex] = useState(initial?.useRegex ?? false);
  const [count, setCount] = useState(0);
  const [current, setCurrent] = useState(0);
  const [replaceNotice, setReplaceNotice] = useState<string | null>(null);
  const findRef = useRef<HTMLInputElement>(null);
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // 恢复词挂载后的首轮搜索（含 StrictMode dev 双执行）只建立高亮与计数；
  // 只有用户真正改动查找词或选项后才滚动到当前匹配，避免重开就移动光标与视口
  const userEditedRef = useRef(false);

  useEffect(() => {
    return () => {
      if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    };
  }, []);

  // 状态提交后写回持久层（不在渲染期改 ref）：Ctrl/Cmd+F 重开时按文件回填
  useEffect(() => {
    const editor = getEditor();
    if (!editor) return;
    writePersistedSearchState(editor, filePath, { find, replace, caseSensitive, useRegex });
  }, [find, replace, caseSensitive, useRegex, getEditor, filePath]);

  // 面板卸载时清除搜索状态：否则高亮残留在文档里直到切换文件（#185）；
  // 查找/替换词已由上面的写入 effect 保留，卸载只清文档高亮。
  useEffect(() => {
    return () => {
      const editor = getEditor();
      if (!editor) return;
      editor.action((ctx) => {
        const view = ctx.get(editorViewCtx);
        if (searchKey.getState(view.state)?.opts) {
          view.dispatch(view.state.tr.setMeta(searchKey, { type: "clear" }));
        }
      });
    };
  }, [getEditor]);

  useEffect(() => {
    findRef.current?.focus();
  }, []);

  // 防抖后的查找词：连续输入时只在停顿后触发一次全文匹配；
  // 恢复词直接作为初值，挂载即重建高亮与计数（但不滚动/移动选区）
  const [debouncedFind, setDebouncedFind] = useState(initial?.find ?? "");
  useEffect(() => {
    const t = setTimeout(() => setDebouncedFind(find), 120);
    return () => clearTimeout(t);
  }, [find]);

  // 查找词或选项变化时搜索（find 经防抖，选项立即生效）。
  // 替换串不参与：它只在点击替换时使用，纳入依赖会导致每敲一字符全文重扫并拽动视口（#151）
  useEffect(() => {
    const editor = getEditor();
    if (!editor) return;
    const opts: SearchOpts = { find: debouncedFind, caseSensitive, useRegex };
    editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      // 只补齐**本面板搜索的目标编辑器**（#431 评审）：无参 flush 会遍历所有
      // 活跃水合任务，分屏另一侧的大文档会被一次查找同步插完，重新造出长任务。
      if (debouncedFind) flushActiveHydration(view);
      view.dispatch(view.state.tr.setMeta(searchKey, debouncedFind ? { type: "set", opts } : { type: "clear" }));
      const s = searchKey.getState(view.state);
      setCount(s?.matches.length ?? 0);
      setCurrent((s?.current ?? -1) + 1);
      if (s && s.current >= 0 && userEditedRef.current) scrollToCurrent(view);
    });
  }, [debouncedFind, caseSensitive, useRegex, getEditor]);

  const readState = () => {
    const editor = getEditor();
    if (!editor) return;
    editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      const s = searchKey.getState(view.state);
      setCount(s?.matches.length ?? 0);
      setCurrent((s?.current ?? -1) + 1);
    });
  };

  const goNext = () => {
    if (isOpenModalBlocking()) return;
    const editor = getEditor();
    if (!editor) return;
    editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      view.dispatch(view.state.tr.setMeta(searchKey, { type: "next" }));
      const s = searchKey.getState(view.state);
      setCurrent((s?.current ?? -1) + 1);
      scrollToCurrent(view);
    });
  };

  const goPrev = () => {
    if (isOpenModalBlocking()) return;
    const editor = getEditor();
    if (!editor) return;
    editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      view.dispatch(view.state.tr.setMeta(searchKey, { type: "prev" }));
      const s = searchKey.getState(view.state);
      setCurrent((s?.current ?? -1) + 1);
      scrollToCurrent(view);
    });
  };

  const doReplace = () => {
    if (isOpenModalBlocking()) return;
    const editor = getEditor();
    if (!editor) return;
    editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      replaceCurrent(view, replace);
      readState();
      scrollToCurrent(view);
    });
  };

  const doReplaceAll = () => {
    if (isOpenModalBlocking()) return;
    const editor = getEditor();
    if (!editor) return;
    editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      const n = replaceAll(view, replace);
      readState();
      if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
      setReplaceNotice(n > 0 ? `已替换 ${n} 处` : "未找到可替换内容");
      noticeTimerRef.current = setTimeout(() => {
        setReplaceNotice(null);
      }, 2000);
    });
  };

  const handleFindKey = (e: React.KeyboardEvent) => {
    if (e.key === "Enter") {
      e.preventDefault();
      if (e.shiftKey) goPrev();
      else goNext();
    }
  };

  // Esc 统一在面板根部处理：阻止冒泡，避免禅模式下同一次 Esc 既关面板又退出禅模式；
  // 遮挡式模态打开时让 Esc 交给顶层模态自己关闭，不在背后关面板/吞掉模态的 Esc
  const handlePanelKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== "Escape") return;
    if (isOpenModalBlocking()) return;
    e.preventDefault();
    e.stopPropagation();
    onClose();
  };

  return (
    <div className="search-panel" data-titlebar-overlay="" onKeyDown={handlePanelKeyDown}>
      <div className="search-row">
        <button
          className="search-toggle-expand"
          title={showReplace ? "隐藏替换" : "显示替换"}
          onClick={() => onShowReplaceChange(!showReplace)}
        >
          {showReplace ? <IconChevronDown size={13} /> : <IconChevronRight size={13} />}
        </button>
        <input
          ref={findRef}
          className="search-input"
          placeholder="查找"
          value={find}
          onChange={(e) => {
            userEditedRef.current = true;
            setFind(e.target.value);
          }}
          onKeyDown={handleFindKey}
        />
        <button
          className={`search-flag${caseSensitive ? " active" : ""}`}
          title="区分大小写"
          onClick={() => {
            userEditedRef.current = true;
            setCaseSensitive((v) => !v);
          }}
        >
          Aa
        </button>
        <button
          className={`search-flag${useRegex ? " active" : ""}`}
          title="正则表达式"
          onClick={() => {
            userEditedRef.current = true;
            setUseRegex((v) => !v);
          }}
        >
          .*
        </button>
        <span className="search-count">
          {count > 0 ? `${current}/${count}` : find ? "无结果" : ""}
        </span>
        <button
          className="search-btn search-nav-btn"
          title="上一个"
          aria-label="上一个"
          onClick={goPrev}
        >
          <IconArrowUp size={14} />
        </button>
        <button
          className="search-btn search-nav-btn"
          title="下一个"
          aria-label="下一个"
          onClick={goNext}
        >
          <IconArrowDown size={14} />
        </button>
        <button className="search-btn search-close-btn" title="关闭" aria-label="关闭" onClick={onClose}>
          <IconX size={13} />
        </button>
      </div>
      {showReplace && (
        <div className="search-row">
          <span className="search-spacer" />
          <input
            className="search-input"
            placeholder="替换"
            value={replace}
            onChange={(e) => setReplace(e.target.value)}
          />
          <button className="search-btn" title="替换当前" onClick={doReplace}>
            替换
          </button>
          <button className="search-btn" title="全部替换" onClick={doReplaceAll}>
            全部
          </button>
          {replaceNotice && <span className="search-notice" role="status">{replaceNotice}</span>}
        </div>
      )}
    </div>
  );
}

export default SearchPanel;
