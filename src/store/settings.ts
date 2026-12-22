// 编辑器偏好设置状态
// 集中管理可由用户开关的编辑器行为，持久化到 localStorage。
// 偏好设置面板（SettingsPanel）直接订阅本 store。
// 各编辑器插件通过 useSettings.getState() 在运行时读取最新值，无需重建编辑器。

import { create } from "zustand";
import { loadJSON, writeJSON } from "../lib/storage";
import { registerStorageSync } from "./storageSyncRegistry";
import { useUI } from "./ui";
import {
  DEFAULT_CONTENT_SPACING,
  normalizeContentSpacing,
  writeContentSpacingAttribute,
  type ContentSpacing,
} from "../theme/content-spacing";

/** 代码块语法高亮主题 */
export type CodeBlockTheme = "oneDark" | "light" | "none";

/** 编辑器缩放范围与步进 */
export const ZOOM_MIN = 0.5;
export const ZOOM_MAX = 3;
export const ZOOM_STEP = 0.1;
export const ZOOM_DEFAULT = 1;

export interface SettingsState {
  /** 公式自动编号（display 公式按文档顺序编号 (1)(2)...） */
  formulaAutoNumber: boolean;
  /** 代码块语法高亮主题 */
  codeBlockTheme: CodeBlockTheme;
  /** 正文、标题与块级内容的垂直节奏 */
  contentSpacing: ContentSpacing;
  /** 专注模式：非当前段落弱化 */
  focusMode: boolean;
  /** 打字机模式：当前编辑行保持垂直居中 */
  typewriterMode: boolean;
  /** 自动配对补全：输入括号/引号自动配对，光标置中 */
  autoPair: boolean;
  /** 拼写检查：浏览器原生拼写检查（红波浪线） */
  spellcheck: boolean;
  /** 编辑器缩放倍率（0.5-3.0，1 表示 100%） */
  editorZoom: number;
  /**
   * 隐私模式：不把正文写到磁盘（#409 §8.7）。
   *
   * 开启后草稿通道完全关闭：不做防抖写、不建立恢复副本、退出确认会如实提示
   * 「没有恢复副本」；开启瞬间还会清掉当前窗口已落盘的全部副本。
   */
  privacyNoDraftOnDisk: boolean;
  /** 切换公式自动编号 */
  setFormulaAutoNumber: (v: boolean) => void;
  /** 设置代码块主题 */
  setCodeBlockTheme: (v: CodeBlockTheme) => void;
  /** 设置行段间距 */
  setContentSpacing: (v: ContentSpacing) => void;
  /** 切换专注模式 */
  setFocusMode: (v: boolean) => void;
  /** 切换打字机模式 */
  setTypewriterMode: (v: boolean) => void;
  /** 切换自动配对 */
  setAutoPair: (v: boolean) => void;
  /** 切换拼写检查 */
  setSpellcheck: (v: boolean) => void;
  /** 增量调整缩放（正数放大，负数缩小），自动夹到 [ZOOM_MIN, ZOOM_MAX] */
  adjustEditorZoom: (delta: number) => void;
  /** 直接设置缩放倍率 */
  setEditorZoom: (v: number) => void;
  /** 切换隐私模式（不把正文写到磁盘） */
  setPrivacyNoDraftOnDisk: (v: boolean) => void;
  /** 重置缩放到 100% */
  resetEditorZoom: () => void;
  /** 重置全部为默认值 */
  reset: () => void;
}

const STORAGE_KEY = "inkling-settings";

interface PersistedSettings {
  formulaAutoNumber: boolean;
  codeBlockTheme: CodeBlockTheme;
  contentSpacing: ContentSpacing;
  focusMode: boolean;
  typewriterMode: boolean;
  autoPair: boolean;
  spellcheck: boolean;
  editorZoom: number;
  privacyNoDraftOnDisk: boolean;
}

const DEFAULTS: PersistedSettings = {
  formulaAutoNumber: false,
  // #477：默认暖纸底「纸页」，与暖纸应用主题 / notion 等暖色主题观感统一；已有显式持久化保持原值
  codeBlockTheme: "light",
  contentSpacing: DEFAULT_CONTENT_SPACING,
  focusMode: false,
  typewriterMode: false,
  autoPair: true,
  spellcheck: false,
  editorZoom: ZOOM_DEFAULT,
  privacyNoDraftOnDisk: false,
};

function persist(s: PersistedSettings): void {
  writeJSON(STORAGE_KEY, s);
}

/** 将任意倍率夹到合法范围，并保留一位小数避免浮点累积误差 */
export function clampZoom(v: number): number {
  if (!Number.isFinite(v)) return ZOOM_DEFAULT;
  const rounded = Math.round(v * 10) / 10;
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, rounded));
}

function isCodeBlockTheme(v: unknown): v is CodeBlockTheme {
  return v === "oneDark" || v === "light" || v === "none";
}

function validateSettings(val: unknown): val is PersistedSettings {
  if (!val || typeof val !== "object" || Array.isArray(val)) return false;
  const obj = val as Record<string, unknown>;
  return (
    (typeof obj.formulaAutoNumber === "undefined" || typeof obj.formulaAutoNumber === "boolean") &&
    (typeof obj.focusMode === "undefined" || typeof obj.focusMode === "boolean") &&
    (typeof obj.typewriterMode === "undefined" || typeof obj.typewriterMode === "boolean") &&
    (typeof obj.autoPair === "undefined" || typeof obj.autoPair === "boolean") &&
    (typeof obj.spellcheck === "undefined" || typeof obj.spellcheck === "boolean") &&
    (typeof obj.privacyNoDraftOnDisk === "undefined" ||
      typeof obj.privacyNoDraftOnDisk === "boolean") &&
    (typeof obj.editorZoom === "undefined" || typeof obj.editorZoom === "number")
  );
}

function loadPersisted(): PersistedSettings {
  const loaded = loadJSON<Partial<PersistedSettings>>(STORAGE_KEY, DEFAULTS, (v): v is Partial<PersistedSettings> => validateSettings(v));
  return {
    ...DEFAULTS,
    ...loaded,
    // 已显式保存的合法选择保持原值；字段缺失 / 非法值回落默认「纸页」
    codeBlockTheme: isCodeBlockTheme(loaded.codeBlockTheme) ? loaded.codeBlockTheme : DEFAULTS.codeBlockTheme,
    contentSpacing: normalizeContentSpacing(loaded.contentSpacing),
    editorZoom: clampZoom(typeof loaded.editorZoom === "number" ? loaded.editorZoom : DEFAULTS.editorZoom),
  };
}

const initial = loadPersisted();
// App 的静态依赖会在 React 首帧前求值；此处同步落根属性，避免排版档位闪烁。
writeContentSpacingAttribute(initial.contentSpacing);

/**
 * 把隐私设置投射到草稿通道：关闭写盘；开启时清掉当前窗口已落盘的副本。
 *
 * 动态 import 是为了避免 settings ↔ draft-journal / session-recovery 的模块环；
 * 清理失败不能静默：设置面板向用户承诺过「开启时清掉已保留的副本」，
 * 清不掉必须给出可见提示，不能让用户以为正文已经不在盘上。
 */
async function applyPrivacyMode(enabled: boolean): Promise<void> {
  try {
    const { setDraftWritesEnabled } = await import("../lib/draft-journal");
    setDraftWritesEnabled(!enabled);
    if (!enabled) return;
    const { purgeWindowDrafts } = await import("../lib/session-recovery");
    const result = await purgeWindowDrafts();
    if (result.unknown) {
      useUI.getState().showNotice("无法确认恢复副本是否已清除，请稍后重试");
    } else if (result.failed > 0) {
      useUI.getState().showNotice(`${result.failed} 份恢复副本未能删除，请关闭占用后重试`);
    }
  } catch (err) {
    // 环境不支持（浏览器 / 测试注入不完整）：保持内存开关已生效即可；
    // 真机上异常同样不能静默——旧副本可能仍在盘上
    console.warn("[settings] 隐私模式清理失败，旧副本可能仍在盘上:", err);
    if (enabled) useUI.getState().showNotice("清除恢复副本失败，请稍后重试");
  }
}

/** 启动时按已持久化的设置初始化草稿通道（App 挂载调用一次） */
export async function initPrivacyMode(): Promise<void> {
  await applyPrivacyMode(useSettings.getState().privacyNoDraftOnDisk);
}

export const useSettings = create<SettingsState>((set, get) => {
  // 多窗口/跨标签页同步（#225 C4：统一登记到 storageSyncRegistry 单一注册点，不再各自 addEventListener）
  registerStorageSync(
    STORAGE_KEY,
    (e) => {
      if (!e.newValue) return;
      try {
        const parsed = JSON.parse(e.newValue) as Partial<PersistedSettings>;
        const merged = { ...DEFAULTS, ...parsed };
        set({
          formulaAutoNumber: merged.formulaAutoNumber,
          codeBlockTheme: isCodeBlockTheme(merged.codeBlockTheme)
            ? merged.codeBlockTheme
            : DEFAULTS.codeBlockTheme,
          contentSpacing: normalizeContentSpacing(merged.contentSpacing),
          focusMode: merged.focusMode,
          typewriterMode: merged.typewriterMode,
          autoPair: merged.autoPair,
          spellcheck: merged.spellcheck,
          privacyNoDraftOnDisk: merged.privacyNoDraftOnDisk,
          editorZoom: clampZoom(merged.editorZoom),
        });
        // 别的窗口改了设置：本窗口的草稿通道也要跟着切
        void applyPrivacyMode(merged.privacyNoDraftOnDisk);
      } catch {
        // 忽略非法 JSON
      }
    },
    "settings",
  );

  return {
    formulaAutoNumber: initial.formulaAutoNumber,
    codeBlockTheme: initial.codeBlockTheme,
    contentSpacing: initial.contentSpacing,
    focusMode: initial.focusMode,
    typewriterMode: initial.typewriterMode,
    autoPair: initial.autoPair,
    spellcheck: initial.spellcheck,
    editorZoom: clampZoom(initial.editorZoom),
    privacyNoDraftOnDisk: initial.privacyNoDraftOnDisk,

    setFormulaAutoNumber: (v) => {
      set({ formulaAutoNumber: v });
      persist(snapshot(get()));
    },
    setCodeBlockTheme: (v) => {
      set({ codeBlockTheme: v });
      persist(snapshot(get()));
    },
    setContentSpacing: (v) => {
      set({ contentSpacing: v });
      persist(snapshot(get()));
    },
    setFocusMode: (v) => {
      set({ focusMode: v });
      persist(snapshot(get()));
    },
    setTypewriterMode: (v) => {
      set({ typewriterMode: v });
      persist(snapshot(get()));
    },
    setAutoPair: (v) => {
      set({ autoPair: v });
      persist(snapshot(get()));
    },
    setSpellcheck: (v) => {
      set({ spellcheck: v });
      persist(snapshot(get()));
    },
    setPrivacyNoDraftOnDisk: (v) => {
      set({ privacyNoDraftOnDisk: v });
      persist(snapshot(get()));
      void applyPrivacyMode(v);
    },
    adjustEditorZoom: (delta) => {
      const next = clampZoom(get().editorZoom + delta);
      set({ editorZoom: next });
      persist(snapshot(get()));
    },
    setEditorZoom: (v) => {
      const next = clampZoom(v);
      set({ editorZoom: next });
      persist(snapshot(get()));
    },
    resetEditorZoom: () => {
      set({ editorZoom: ZOOM_DEFAULT });
      persist(snapshot(get()));
    },
    reset: () => {
      set({ ...DEFAULTS });
      persist(DEFAULTS);
      // 隐私模式一并回到默认（关闭），并恢复草稿通道
      void applyPrivacyMode(DEFAULTS.privacyNoDraftOnDisk);
    },
  };
});

useSettings.subscribe((state, previous) => {
  if (state.contentSpacing !== previous.contentSpacing) {
    writeContentSpacingAttribute(state.contentSpacing);
  }
});

function snapshot(s: SettingsState): PersistedSettings {
  return {
    formulaAutoNumber: s.formulaAutoNumber,
    codeBlockTheme: s.codeBlockTheme,
    contentSpacing: s.contentSpacing,
    focusMode: s.focusMode,
    typewriterMode: s.typewriterMode,
    autoPair: s.autoPair,
    spellcheck: s.spellcheck,
    editorZoom: s.editorZoom,
    privacyNoDraftOnDisk: s.privacyNoDraftOnDisk,
  };
}
