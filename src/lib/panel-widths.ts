// #473 三列布局宽度约束与可视收缩（纯函数，App / PanelResizer / store 共用同一口径）
//
// 口径：
// - 偏好宽度（存 localStorage）只接受「有限数字 → 取整 → clamp 到 [min, max]」，
//   缺失 / 非法 / 旧版本数据回退默认值，绝不让脏数据把布局撑坏。
// - 窄窗口时只收缩「可视宽度」：采用 max-min 公平分配（先压更宽的偏好、保留更窄的偏好，
//   不够时两栏共同收敛到同一水平，且不低于各自最小宽），不改写偏好；
//   窗口恢复后可视宽度自动回到用户设定值。
// - 同时尽量保证主编辑区 ≥ 480px（窗口最小宽度 720px 时始终成立）。

export type PanelSide = "sidebar" | "outline";

export interface PanelWidthSpec {
  min: number;
  max: number;
  default: number;
  /** 无障碍名称 */
  name: string;
  /** 浮层读数前缀 */
  label: string;
}

export const PANEL_WIDTH_SPEC: Record<PanelSide, PanelWidthSpec> = {
  sidebar: { min: 200, max: 420, default: 260, name: "侧边栏", label: "左栏" },
  outline: { min: 180, max: 400, default: 230, name: "大纲栏", label: "右栏" },
};

/** 与 App.css `@media (max-width: 960px) { .outline-panel { display: none } }` 同口径 */
export const OUTLINE_HIDE_BREAKPOINT = 960;
/** 主编辑区最小可视宽度 */
export const MAIN_MIN_WIDTH = 480;

/** 提交宽度时的取整与范围夹紧 */
export function clampPanelWidth(side: PanelSide, width: number): number {
  const spec = PANEL_WIDTH_SPEC[side];
  if (!Number.isFinite(width)) return spec.default;
  return Math.min(spec.max, Math.max(spec.min, Math.round(width)));
}

/** 读取持久化值：合法有限数字 → 取整 + clamp；缺失 / 非数字 / NaN / Infinity → 默认值 */
export function parsePanelWidth(side: PanelSide, value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return PANEL_WIDTH_SPEC[side].default;
  return clampPanelWidth(side, value);
}

export interface PanelLayoutInput {
  /** 当前视口宽度（window.innerWidth） */
  viewportWidth: number;
  /** 侧边栏是否渲染 */
  sidebarVisible: boolean;
  /** 大纲是否处于「可见且当前有文档」状态（调用方负责合并 currentFile） */
  outlineVisible: boolean;
  /** 已持久化的偏好宽度（不是可视宽度） */
  sidebarWidth: number;
  outlineWidth: number;
}

export interface PanelLayout {
  /** 实际渲染的可视宽度（已按窗口可用空间收缩） */
  sidebarWidth: number;
  outlineWidth: number;
  /** 视口 > 960 且大纲可见时才渲染大纲与它的分隔条 */
  outlineRendered: boolean;
  /** 当前视口下该栏允许拖到 / 键控到的最大宽度（保证主编辑区 ≥ 480） */
  sidebarMax: number;
  outlineMax: number;
}

interface LayoutEntry {
  side: PanelSide;
  width: number;
  min: number;
}

export function computePanelLayout(input: PanelLayoutInput): PanelLayout {
  const viewportWidth = Number.isFinite(input.viewportWidth) ? input.viewportWidth : 0;
  const outlineRendered = input.outlineVisible && viewportWidth > OUTLINE_HIDE_BREAKPOINT;
  const desiredSidebar = clampPanelWidth("sidebar", input.sidebarWidth);
  const desiredOutline = clampPanelWidth("outline", input.outlineWidth);

  const entries: LayoutEntry[] = [];
  if (input.sidebarVisible) {
    entries.push({ side: "sidebar", width: desiredSidebar, min: PANEL_WIDTH_SPEC.sidebar.min });
  }
  if (outlineRendered) {
    entries.push({ side: "outline", width: desiredOutline, min: PANEL_WIDTH_SPEC.outline.min });
  }

  if (viewportWidth > 0) {
    const available = viewportWidth - MAIN_MIN_WIDTH;
    const total = entries.reduce((sum, e) => sum + e.width, 0);
    if (available > 0 && total > available) {
      const minSum = entries.reduce((sum, e) => sum + e.min, 0);
      if (available <= minSum) {
        // 极端窄窗（低于应用最小窗口宽度 720px）：优先保持各栏不低于最小可用宽，
        // 主编辑区相应变窄；正常窗口下 available > minSum，始终能保住 480px。
        for (const e of entries) e.width = e.min;
      } else {
        // max-min 公平：找一个公共水位 level，使各栏取 min(偏好宽, max(最小宽, level)) 后总和 ≤ 可用宽。
        // 这样更宽的偏好先让步、更窄的偏好保持不动；拖动某栏后重算也能保持被拖栏位置不跳。
        const original = entries.map((e) => e.width);
        let lo = 0;
        let hi = Math.max(...original);
        while (lo < hi) {
          const mid = Math.ceil((lo + hi) / 2);
          const sum = entries.reduce(
            (s, e) => s + Math.min(e.width, Math.max(e.min, mid)),
            0,
          );
          if (sum <= available) lo = mid;
          else hi = mid - 1;
        }
        const level = lo;
        for (const e of entries) e.width = Math.min(e.width, Math.max(e.min, level));
        // 水位取整后可能还剩少量像素：按从左到右轮询补给仍有收缩空间的栏（不越过其偏好宽）
        let remaining = available - entries.reduce((s, e) => s + e.width, 0);
        while (remaining > 0) {
          let changed = false;
          for (let i = 0; i < entries.length && remaining > 0; i++) {
            if (entries[i].width < original[i]) {
              entries[i].width += 1;
              remaining -= 1;
              changed = true;
            }
          }
          if (!changed) break;
        }
      }
    }
  }

  const sidebarVisual = entries.find((e) => e.side === "sidebar")?.width ?? desiredSidebar;
  const outlineVisual = entries.find((e) => e.side === "outline")?.width ?? desiredOutline;

  const maxFor = (side: PanelSide): number => {
    const spec = PANEL_WIDTH_SPEC[side];
    if (viewportWidth <= 0) return spec.max;
    const other =
      side === "sidebar"
        ? outlineRendered
          ? outlineVisual
          : 0
        : input.sidebarVisible
          ? sidebarVisual
          : 0;
    const limit = Math.floor(viewportWidth - MAIN_MIN_WIDTH - other);
    return Math.max(spec.min, Math.min(spec.max, limit));
  };

  return {
    sidebarWidth: sidebarVisual,
    outlineWidth: outlineVisual,
    outlineRendered,
    sidebarMax: maxFor("sidebar"),
    outlineMax: maxFor("outline"),
  };
}
