// #473 左右栏分隔条（左右栏复用同一组件）
//
// 交互口径：
// - Pointer Events + setPointerCapture，鼠标 / 触控 / 笔一致；位移 < 3px 视为点击（只聚焦分隔条）。
// - 拖动期间 rAF 合帧，只改 CSS 变量（--sidebar-width / --outline-width）与 aria-valuenow / 浮层读数，
//   不写存储、不触发整树重渲染；pointerup 才落盘。
// - 键盘：←/→ ±8px，Shift ±24px，Home/End 到最小/最大，Enter 恢复默认；
//   键盘调整结束后 200ms 防抖落盘（失焦 / 卸载时立即 flush）。
// - 复位四条零常驻入口：双击分隔条 / 拖动松手后的浮层按钮 / 右键菜单 / 键盘 Enter。
// - 浮层（宽度读数与复位入口）是「动作回执」：只出现在动作发生的位置和时刻，静息时零常驻 UI。

import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FocusEvent as ReactFocusEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { useUI } from "../../store/ui";
import { PANEL_WIDTH_SPEC, computePanelLayout, type PanelSide } from "../../lib/panel-widths";
import { useContextMenuClamping } from "../../hooks/useContextMenuClamping";
import { useMenuA11y } from "../../hooks/useMenuA11y";
import { IconRotateCcw } from "../icons";
import "./PanelResizer.css";

/** 浮层状态机计时（单测直接引用，避免两处魔法数字漂移） */
export const PANEL_RESIZER_TIMINGS = {
  /** 指针停留在 6px 热区多久后进入「准备」态 */
  dwellMs: 700,
  /** 准备态浮层（首次提示 / 已自定义的恢复入口）生命周期 */
  readyLifetimeMs: 2500,
  /** 松手后恢复入口浮层生命周期（鼠标 / 笔） */
  releaseLifetimeMs: 3000,
  /** 松手后恢复入口浮层生命周期（触屏） */
  touchReleaseLifetimeMs: 4000,
  /** 松手后恰好等于默认宽度时的读数生命周期（无复位入口） */
  defaultReadoutLifetimeMs: 800,
  /** 「已恢复默认」回执生命周期 */
  confirmLifetimeMs: 1200,
  /** 指针移入浮层暂停计时后，离开浮层的淡出宽限 */
  leaveGraceMs: 400,
  /** 浮层退场过渡时长（计入上述生命周期内） */
  exitMs: 160,
  /** 位移阈值：小于它视为点击 */
  dragThresholdPx: 3,
  /** 键盘调整结束后的落盘防抖 */
  keyboardCommitDebounceMs: 200,
  /** 触屏 / 笔长按唤出右键菜单 */
  longPressMs: 500,
  /** 宽度归位过渡 */
  widthResetAnimationMs: 180,
} as const;

const T = PANEL_RESIZER_TIMINGS;
const DRAG_THRESHOLD = T.dragThresholdPx;
const WIDTH_ANIMATING_CLASS = "panel-width-animating";
const CSS_VAR: Record<PanelSide, string> = {
  sidebar: "--sidebar-width",
  outline: "--outline-width",
};

type OverlayKind =
  | "hint"
  | "custom-ready"
  | "drag"
  | "released-custom"
  | "released-default"
  | "confirm"
  | "keyboard";

interface OverlayState {
  kind: OverlayKind;
  /** 该浮层要显示的宽度读数（drag 时由 ref 就地刷新） */
  width: number;
  leaving: boolean;
  /** 每次新浮层自增：作为 React key 重放入场动画，并让过期退场回调失效 */
  rev: number;
}

interface MenuState {
  x: number;
  y: number;
  /** 由键盘（ContextMenu / Shift+F10）唤出：关闭后焦点回到键盘态 */
  keyboard: boolean;
}

export interface PanelResizerProps {
  side: PanelSide;
  /** 当前可视宽度（窄窗口时可能小于偏好宽度） */
  width: number;
  /** 已持久化的偏好宽度（用于判断「已自定义」） */
  storedWidth: number;
  /** 当前视口下允许的最大可视宽度（App 按主编辑区 ≥ 480 算出） */
  max: number;
}

function isPausableOverlay(kind: OverlayKind): boolean {
  return kind === "custom-ready" || kind === "released-custom";
}

function panelElementIn(main: HTMLElement | null, side: PanelSide): HTMLElement | null {
  if (!main) return null;
  const cls = side === "sidebar" ? "sidebar" : "outline-panel";
  for (const child of Array.from(main.children)) {
    if (child.classList.contains(cls)) return child as HTMLElement;
  }
  return null;
}

type MenuCloseReason = "escape" | "tab" | "outside" | "blur";

interface PanelResizerMenuProps {
  x: number;
  y: number;
  label: string;
  onResetWidth: () => void;
  onResetBoth: () => void;
  onClose: (reason: MenuCloseReason) => void;
}

/** 复用现有右键菜单外观与键盘语义（useContextMenuClamping + useMenuA11y） */
function PanelResizerMenu({ x, y, label, onResetWidth, onResetBoth, onClose }: PanelResizerMenuProps) {
  const ref = useContextMenuClamping<HTMLDivElement>({ x, y });
  useMenuA11y({ ref, enabled: true, focusFirstOnOpen: true });

  useEffect(() => {
    const onDocMouseDown = (e: MouseEvent) => {
      const target = e.target as Element | null;
      if (target && ref.current?.contains(target)) return;
      // 遮罩自己处理关闭（click 阶段 + 阻止默认聚焦），不让 mousedown 直接卸载遮罩造成 click 穿透
      if (target?.closest?.(".panel-resizer-menu-backdrop")) return;
      onClose("blur");
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose("escape");
      } else if (e.key === "Tab") {
        // ARIA menu：Tab / Shift+Tab 关闭菜单并把焦点明确交还分隔条，不允许焦点落到遮罩后
        e.preventDefault();
        e.stopPropagation();
        onClose("tab");
      }
    };
    document.addEventListener("mousedown", onDocMouseDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDocMouseDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [onClose, ref]);

  return (
    <>
      <div
        className="panel-resizer-menu-backdrop"
        data-titlebar-overlay=""
        onMouseDown={(e) => {
          // 阻止默认聚焦/选中：关闭发生在 click 阶段，避免 mouseup/click 穿透到下层编辑器
          e.preventDefault();
          e.stopPropagation();
        }}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          onClose("outside");
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          onClose("outside");
        }}
      />
      <div
        className="panel-resizer-menu"
        role="menu"
        aria-label={`${label}宽度`}
        ref={ref}
        onBlur={(e) => {
          const next = e.relatedTarget as Node | null;
          if (next && ref.current?.contains(next)) return;
          onClose("blur");
        }}
      >
        <button
          type="button"
          className="panel-resizer-menu-item"
          role="menuitem"
          onClick={onResetWidth}
        >
          恢复默认宽度
        </button>
        <button
          type="button"
          className="panel-resizer-menu-item"
          role="menuitem"
          onClick={onResetBoth}
        >
          恢复左右栏默认宽度
        </button>
      </div>
    </>
  );
}

export function PanelResizer({ side, width, storedWidth, max }: PanelResizerProps) {
  const spec = PANEL_WIDTH_SPEC[side];
  const min = spec.min;

  const rootRef = useRef<HTMLDivElement>(null);
  const sepRef = useRef<HTMLDivElement>(null);
  const readoutRef = useRef<HTMLSpanElement>(null);

  /** 最新 props（事件处理里读，避免闭包过期） */
  const propsRef = useRef({ width, storedWidth, max });
  propsRef.current = { width, storedWidth, max };

  // ---- 渲染态 ----
  const [hotHover, setHotHover] = useState(false);
  const hotHoverRef = useRef(false);
  const [dragging, setDragging] = useState(false);
  const draggingRef = useRef(false);
  const [keyboardFocused, setKeyboardFocused] = useState(false);
  const keyboardFocusedRef = useRef(false);
  const [pendingWidth, setPendingWidth] = useState<number | null>(null);
  const pendingWidthRef = useRef<number | null>(null);
  const [overlay, setOverlay] = useState<OverlayState | null>(null);
  const overlayRef = useRef<OverlayState | null>(null);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const menuRef = useRef<MenuState | null>(null);

  const shownWidth = pendingWidth ?? width;
  /** 实际可视宽度（拖动 / 键盘 / 提交后都同步到这里） */
  const liveWidthRef = useRef(shownWidth);

  const setHotHoverBoth = (v: boolean) => {
    hotHoverRef.current = v;
    setHotHover(v);
  };
  const setOverlayBoth = (next: OverlayState | null) => {
    overlayRef.current = next;
    setOverlay(next);
  };
  const setMenuBoth = (next: MenuState | null) => {
    menuRef.current = next;
    setMenu(next);
  };

  // ---- 计时器 / 指针状态 ----
  const revRef = useRef(0);
  const dwellTimerRef = useRef<number | null>(null);
  const graceTimerRef = useRef<number | null>(null);
  const leaveTimerRef = useRef<number | null>(null);
  const hideTimerRef = useRef<{ handle: number | null; remaining: number; startedAt: number | null }>({
    handle: null,
    remaining: 0,
    startedAt: null,
  });
  const keyboardCommitTimerRef = useRef<number | null>(null);
  const longPressTimerRef = useRef<number | null>(null);
  const onGoneRef = useRef<(() => void) | null>(null);

  const pointerDownRef = useRef(false);
  const pointerIdRef = useRef<number | null>(null);
  const pointerTypeRef = useRef<string>("mouse");
  const pointerStartXRef = useRef(0);
  const dragStartWidthRef = useRef(0);
  const dragRawWidthRef = useRef<number | null>(null);
  const lastAppliedWidthRef = useRef(shownWidth);
  const rafRef = useRef<number | null>(null);
  const pressOverlayRef = useRef(false);
  const leaveAfterPressRef = useRef(false);
  const hoverSuppressedRef = useRef(false);
  /** 指针是否在浮层显示后真正进入过分隔条/浮层：拖拽松手时浏览器补发的 pointerleave 不算「离开」 */
  const overlayEngagedRef = useRef(false);
  /** 鼠标/笔当前悬停在浮层上（仅悬停暂停倒计时用；触屏不维护 hover 暂停） */
  const popHoverRef = useRef(false);
  /** 每块面板的 width 过渡类移除计时器（连续复位时按元素重置，避免提前摘类截断第二次过渡） */
  const widthAnimTimersRef = useRef<Map<HTMLElement, number>>(new Map());
  const suppressKeyboardFocusRef = useRef(false);
  const inputModeRef = useRef<"pointer" | "keyboard">("pointer");
  /** 触屏双击复位：pointerdown 被 preventDefault 后浏览器不会再合成 dblclick，需自行识别 */
  const lastTapAtRef = useRef<number | null>(null);
  /** 供 cleanup / 文档级监听读取最新函数 */
  const beginLeaveRef = useRef<() => void>(() => {});
  const startLeaveGraceRef = useRef<() => void>(() => {});
  const resumeHideCountdownRef = useRef<() => void>(() => {});

  // 宽度同步：props / pending 变化时更新可视宽度（拖动中由 rAF 独占，不覆盖）
  useEffect(() => {
    if (!draggingRef.current) liveWidthRef.current = shownWidth;
  }, [shownWidth]);

  // 拖动 / 键盘待提交期间：父组件若因别的原因重渲染，兜底把 CSS 变量与 aria 再写回实况值
  useLayoutEffect(() => {
    const live = draggingRef.current ? liveWidthRef.current : pendingWidthRef.current;
    if (live == null) return;
    const main = rootRef.current?.parentElement;
    if (main) main.style.setProperty(CSS_VAR[side], `${live}px`);
    sepRef.current?.setAttribute("aria-valuenow", String(live));
    if (draggingRef.current && readoutRef.current) readoutRef.current.textContent = String(live);
  });

  // ---- 基础工具 ----
  const clearTimer = (ref: { current: number | null }) => {
    if (ref.current != null) {
      window.clearTimeout(ref.current);
      ref.current = null;
    }
  };
  const stopDwell = () => clearTimer(dwellTimerRef);
  const clearGrace = () => clearTimer(graceTimerRef);
  const clearLeaveTimer = () => clearTimer(leaveTimerRef);
  const clearLongPress = () => clearTimer(longPressTimerRef);
  const clearKeyboardCommitTimer = () => clearTimer(keyboardCommitTimerRef);
  const removeBodyResizing = () => document.body.classList.remove("panel-resizing");

  const clampToRange = (raw: number): number => {
    const upper = propsRef.current.max;
    return Math.min(upper, Math.max(min, Math.round(raw)));
  };

  /** 就地写可视宽度：CSS 变量 + aria-valuenow + 拖动读数（不触发 React 重渲染） */
  const applyVisualWidth = (next: number) => {
    liveWidthRef.current = next;
    const main = rootRef.current?.parentElement;
    if (main) main.style.setProperty(CSS_VAR[side], `${next}px`);
    sepRef.current?.setAttribute("aria-valuenow", String(next));
    if (readoutRef.current) readoutRef.current.textContent = String(next);
  };

  // ---- 浮层计时 / 生命周期 ----
  const stopHideCountdown = () => {
    const h = hideTimerRef.current;
    if (h.handle != null) window.clearTimeout(h.handle);
    h.handle = null;
    h.remaining = 0;
    h.startedAt = null;
  };

  const beginLeave = () => {
    stopHideCountdown();
    clearGrace();
    const cur = overlayRef.current;
    if (!cur || cur.leaving) return;
    if (hotHoverRef.current) hoverSuppressedRef.current = true;
    const leaving: OverlayState = { ...cur, leaving: true };
    setOverlayBoth(leaving);
    clearLeaveTimer();
    leaveTimerRef.current = window.setTimeout(() => {
      leaveTimerRef.current = null;
      const current = overlayRef.current;
      if (!current || !current.leaving || current.rev !== leaving.rev) return;
      setOverlayBoth(null);
      popHoverRef.current = false;
      const cb = onGoneRef.current;
      onGoneRef.current = null;
      cb?.();
    }, T.exitMs);
  };
  beginLeaveRef.current = beginLeave;

  const startHideCountdown = (lifetimeMs: number) => {
    stopHideCountdown();
    const total = Math.max(0, lifetimeMs - T.exitMs);
    const h = hideTimerRef.current;
    h.remaining = total;
    h.startedAt = Date.now();
    h.handle = window.setTimeout(() => {
      h.handle = null;
      h.startedAt = null;
      beginLeave();
    }, total);
  };

  const pauseHideCountdown = () => {
    const h = hideTimerRef.current;
    if (h.handle == null) return;
    const elapsed = Date.now() - (h.startedAt ?? Date.now());
    h.remaining = Math.max(0, h.remaining - elapsed);
    window.clearTimeout(h.handle);
    h.handle = null;
    h.startedAt = null;
  };

  const resumeHideCountdown = () => {
    const h = hideTimerRef.current;
    if (h.handle != null) return;
    if (h.remaining <= 0) {
      // 暂停恰好落在到期瞬间：不再恢复计时，直接进入退场，避免浮层滞留
      const cur = overlayRef.current;
      if (cur && !cur.leaving && isPausableOverlay(cur.kind)) beginLeave();
      return;
    }
    h.startedAt = Date.now();
    h.handle = window.setTimeout(() => {
      h.handle = null;
      h.startedAt = null;
      beginLeave();
    }, h.remaining);
  };
  resumeHideCountdownRef.current = resumeHideCountdown;

  const showOverlay = (
    kind: OverlayKind,
    overlayWidth: number,
    opts: { lifetimeMs?: number; onGone?: () => void } = {},
  ) => {
    stopHideCountdown();
    clearGrace();
    clearLeaveTimer();
    onGoneRef.current = opts.onGone ?? null;
    // 松手回执展示时指针通常已在组件外（拖拽终点）；需等指针真正重新进入热区/浮层后才响应离开淡出
    overlayEngagedRef.current = kind !== "released-custom";
    popHoverRef.current = false;
    const next: OverlayState = {
      kind,
      width: overlayWidth,
      leaving: false,
      rev: ++revRef.current,
    };
    setOverlayBoth(next);
    if (opts.lifetimeMs != null) startHideCountdown(opts.lifetimeMs);
  };

  const showKeyboardOverlay = () => {
    const next: OverlayState = {
      kind: "keyboard",
      width: liveWidthRef.current,
      leaving: false,
      rev: ++revRef.current,
    };
    setOverlayBoth(next);
  };

  const startLeaveGrace = () => {
    clearGrace();
    graceTimerRef.current = window.setTimeout(() => {
      graceTimerRef.current = null;
      const cur = overlayRef.current;
      if (!cur || cur.leaving) return;
      if (isPausableOverlay(cur.kind)) beginLeave();
    }, T.leaveGraceMs);
  };
  startLeaveGraceRef.current = startLeaveGrace;

  // ---- 悬停准备（700ms 延迟）----
  const startDwell = () => {
    stopDwell();
    dwellTimerRef.current = window.setTimeout(() => {
      dwellTimerRef.current = null;
      if (pointerDownRef.current || draggingRef.current || keyboardFocusedRef.current) return;
      // 正在退场（160ms）的旧浮层不应吞掉本次准备态
      if (overlayRef.current && !overlayRef.current.leaving) return;
      const p = propsRef.current;
      const visualWidth = liveWidthRef.current;
      if (p.storedWidth !== spec.default) {
        showOverlay("custom-ready", visualWidth, { lifetimeMs: T.readyLifetimeMs });
        return;
      }
      if (!useUI.getState().panelResizeHintSeen) {
        // 首次提示只出现一次（持久化到 inkling-ui.panelResizeHintSeen）
        useUI.getState().markPanelResizeHintSeen();
        showOverlay("hint", visualWidth, { lifetimeMs: T.readyLifetimeMs });
      } else {
        // 已提示过且宽度为默认：只保留手柄反馈，不弹文案
        hoverSuppressedRef.current = true;
      }
    }, T.dwellMs);
  };

  // ---- 键盘落盘防抖 ----
  const commitPendingKeyboardWidth = () => {
    const pending = pendingWidthRef.current;
    if (pending == null) return;
    pendingWidthRef.current = null;
    useUI.getState().setPanelWidth(side, pending);
    setPendingWidth(null);
  };
  const flushKeyboardCommit = () => {
    clearKeyboardCommitTimer();
    commitPendingKeyboardWidth();
  };

  const scheduleKeyboardCommit = () => {
    clearKeyboardCommitTimer();
    keyboardCommitTimerRef.current = window.setTimeout(() => {
      keyboardCommitTimerRef.current = null;
      commitPendingKeyboardWidth();
    }, T.keyboardCommitDebounceMs);
  };

  const applyKeyboardWidth = (nextRaw: number) => {
    const next = clampToRange(nextRaw);
    if (next === liveWidthRef.current) return;
    pendingWidthRef.current = next;
    setPendingWidth(next);
    applyVisualWidth(next);
    scheduleKeyboardCommit();
  };

  // ---- 复位（唯一允许 width 过渡的场景）----
  const animatePanelWidth = (el: HTMLElement | null) => {
    if (!el) return;
    const timers = widthAnimTimersRef.current;
    const prev = timers.get(el);
    if (prev != null) window.clearTimeout(prev);
    el.classList.add(WIDTH_ANIMATING_CLASS);
    const handle = window.setTimeout(() => {
      timers.delete(el);
      el.classList.remove(WIDTH_ANIMATING_CLASS);
    }, T.widthResetAnimationMs + 40);
    timers.set(el, handle);
  };

  const performReset = (sides: PanelSide[]) => {
    clearKeyboardCommitTimer();
    pendingWidthRef.current = null;
    setPendingWidth(null);

    if (sides.length === 1) useUI.getState().resetPanelWidth(sides[0]);
    else useUI.getState().resetPanelWidths();

    // 计算复位后的可视宽度：
    // - 被复位栏必须直接把 CSS 变量对齐（若此前键盘调整尚未落盘且偏好值本来就是默认，store 值不变，
    //   React 不会重写 CSS 变量，不手动归位就会停在旧的可视宽度上）；
    // - 另一栏若因水位重算而改变可视宽度，只加过渡类，变量交给 App 重渲染写入（不覆盖它尚未落盘的键盘待提交值）。
    const main = rootRef.current?.parentElement ?? null;
    const state = useUI.getState();
    const layout = computePanelLayout({
      viewportWidth: window.innerWidth,
      sidebarVisible: panelElementIn(main, "sidebar") !== null,
      outlineVisible: panelElementIn(main, "outline") !== null,
      sidebarWidth: state.sidebarWidth,
      outlineWidth: state.outlineWidth,
    });
    const targets = new Set<PanelSide>(sides);
    (["sidebar", "outline"] as PanelSide[]).forEach((s) => {
      const el = panelElementIn(main, s);
      if (!el) return;
      const nextVisual = s === "sidebar" ? layout.sidebarWidth : layout.outlineWidth;
      if (targets.has(s)) {
        main?.style.setProperty(CSS_VAR[s], `${nextVisual}px`);
        if (s === side) {
          liveWidthRef.current = nextVisual;
          lastAppliedWidthRef.current = nextVisual;
          sepRef.current?.setAttribute("aria-valuenow", String(nextVisual));
        }
        animatePanelWidth(el);
        return;
      }
      const current = parseFloat(main?.style.getPropertyValue(CSS_VAR[s]) ?? "");
      if (!Number.isFinite(current) || Math.round(current) !== nextVisual) animatePanelWidth(el);
    });

    showOverlay("confirm", spec.default, {
      lifetimeMs: T.confirmLifetimeMs,
      onGone: () => {
        if (keyboardFocusedRef.current) showKeyboardOverlay();
      },
    });
  };

  // ---- 键盘模态 ----
  const enterKeyboardMode = () => {
    const alreadyShown =
      keyboardFocusedRef.current &&
      overlayRef.current?.kind === "keyboard" &&
      !overlayRef.current.leaving;
    if (alreadyShown) return;
    if (!keyboardFocusedRef.current) {
      keyboardFocusedRef.current = true;
      setKeyboardFocused(true);
    }
    stopDwell();
    clearGrace();
    clearLeaveTimer();
    stopHideCountdown();
    onGoneRef.current = null;
    showKeyboardOverlay();
  };

  const exitKeyboardMode = () => {
    if (!keyboardFocusedRef.current) return;
    keyboardFocusedRef.current = false;
    setKeyboardFocused(false);
    flushKeyboardCommit();
    if (overlayRef.current?.kind === "keyboard") beginLeave();
  };

  // ---- 菜单 ----
  const openMenuAt = (x: number, y: number, keyboard: boolean) => {
    if (menuRef.current) return;
    // 键盘调整尚未落盘时先提交，避免防抖计时器在菜单/拖动期间写入
    flushKeyboardCommit();
    stopDwell();
    clearGrace();
    clearLongPress();
    stopHideCountdown();
    onGoneRef.current = null;
    if (overlayRef.current) beginLeave();
    setMenuBoth({ x, y, keyboard });
  };

  const focusSeparator = (keyboard: boolean) => {
    if (keyboard) {
      inputModeRef.current = "keyboard";
      suppressKeyboardFocusRef.current = false;
      sepRef.current?.focus({ preventScroll: true });
      // 菜单打开期间浮层被收起；关闭后（Esc / 菜单项）重新给出键盘常驻提示
      enterKeyboardMode();
    } else {
      inputModeRef.current = "pointer";
      if (keyboardFocusedRef.current) {
        keyboardFocusedRef.current = false;
        setKeyboardFocused(false);
      }
      suppressKeyboardFocusRef.current = true;
      sepRef.current?.focus({ preventScroll: true });
      suppressKeyboardFocusRef.current = false;
    }
  };

  const closeMenu = (reason: MenuCloseReason) => {
    const m = menuRef.current;
    if (!m) return;
    setMenuBoth(null);
    // 任何关闭路径都先收敛键盘态与键盘浮层，避免「无焦点却保留 keyboardFocused / 聚焦环」
    if (keyboardFocusedRef.current) {
      keyboardFocusedRef.current = false;
      setKeyboardFocused(false);
    }
    flushKeyboardCommit();
    if (overlayRef.current?.kind === "keyboard") beginLeave();
    if (reason === "tab") {
      // Tab / Shift+Tab 出界：焦点明确回到分隔条（键盘模态）
      focusSeparator(true);
    } else if (reason === "escape") {
      focusSeparator(m.keyboard);
    } else if (reason === "outside") {
      // 外部点击关闭：焦点回到分隔条但不进入键盘常驻态（指针模态，无焦点环）
      focusSeparator(false);
    }
    // reason === "blur"：焦点已被别处取得 / 程序化移出，不再抢回
  };

  const handleMenuReset = (which: "self" | "both") => {
    const m = menuRef.current;
    const viaKeyboard = m?.keyboard ?? false;
    setMenuBoth(null);
    if (viaKeyboard) {
      focusSeparator(true);
    } else {
      if (keyboardFocusedRef.current) {
        keyboardFocusedRef.current = false;
        setKeyboardFocused(false);
      }
      focusSeparator(false);
    }
    performReset(which === "self" ? [side] : ["sidebar", "outline"]);
  };

  // ---- 指针：悬停 / 拖动 / 点击 / 长按 ----
  const handleRootPointerEnter = () => {
    // 指针真正回到分隔条/浮层：此后离开才按宽限淡出处理
    overlayEngagedRef.current = true;
    leaveAfterPressRef.current = false;
    clearGrace();
  };

  const handleRootPointerLeave = (e: ReactPointerEvent<HTMLDivElement>) => {
    // 触屏抬手后浏览器会补发 pointerleave：不能因此提前收掉松手回执（触屏 4s 生命周期）
    if (e.pointerType === "touch") return;
    stopDwell();
    hoverSuppressedRef.current = false;
    if (keyboardFocusedRef.current || menuRef.current || draggingRef.current) return;
    const cur = overlayRef.current;
    if (!cur || cur.leaving) return;
    if (cur.kind === "hint") {
      // 首次提示：离开热区立即淡出
      beginLeave();
    } else if (cur.kind === "released-default") {
      // 默认宽度读数按 800ms 生命周期自然淡出，不因指针离开提前消失
    } else if (isPausableOverlay(cur.kind)) {
      // 拖拽松手释放隐式指针捕获时，浏览器会在同帧补发 hit/root 的 pointerleave：
      // 此时指针并未进入过浮层/回到热区，不能把 3s 松手回执截成 400ms 宽限
      if (cur.kind === "released-custom" && !overlayEngagedRef.current) return;
      if (pressOverlayRef.current) {
        leaveAfterPressRef.current = true;
        return;
      }
      startLeaveGrace();
    }
  };

  const handleHitPointerEnter = (e: ReactPointerEvent<HTMLDivElement>) => {
    setHotHoverBoth(true);
    overlayEngagedRef.current = true;
    leaveAfterPressRef.current = false;
    clearGrace();
    const cur = overlayRef.current;
    if (cur && isPausableOverlay(cur.kind)) resumeHideCountdown();
    if (
      e.pointerType !== "touch" &&
      !pointerDownRef.current &&
      !draggingRef.current &&
      !keyboardFocusedRef.current &&
      (!overlayRef.current || overlayRef.current.leaving) &&
      !hoverSuppressedRef.current
    ) {
      startDwell();
    }
  };

  const handleHitPointerLeave = () => {
    setHotHoverBoth(false);
    stopDwell();
    hoverSuppressedRef.current = false;
  };

  const handlePopPointerEnter = (e: ReactPointerEvent<HTMLDivElement>) => {
    overlayEngagedRef.current = true;
    leaveAfterPressRef.current = false;
    clearGrace();
    const cur = overlayRef.current;
    // 触屏没有 hover 语义：pointerenter 只是手指按下，不能永久暂停倒计时
    if (e.pointerType !== "touch" && cur && isPausableOverlay(cur.kind)) {
      popHoverRef.current = true;
      pauseHideCountdown();
    }
  };

  const handlePopPointerLeave = () => {
    popHoverRef.current = false;
  };

  const flushDrag = () => {
    rafRef.current = null;
    if (!draggingRef.current) return;
    const raw = dragRawWidthRef.current;
    if (raw == null) return;
    const next = clampToRange(raw);
    applyVisualWidth(next);
    lastAppliedWidthRef.current = next;
  };

  const swallowClickCleanupRef = useRef<(() => void) | null>(null);
  const suppressNextClickAfterLongPress = () => {
    // 长按抬手后浏览器可能在浮层原位置合成一次 click：吞掉这一次，避免误触菜单项。
    // 监听挂在组件根上（菜单与遮罩都是其后代）：既覆盖落点，也不会误吞其它区域的点击。
    swallowClickCleanupRef.current?.();
    const rootEl = rootRef.current;
    if (!rootEl) return;
    let timer = 0;
    const swallow = (ev: MouseEvent) => {
      ev.preventDefault();
      ev.stopPropagation();
      cleanup();
    };
    const cleanup = () => {
      rootEl.removeEventListener("click", swallow, true);
      window.clearTimeout(timer);
      if (swallowClickCleanupRef.current === cleanup) swallowClickCleanupRef.current = null;
    };
    swallowClickCleanupRef.current = cleanup;
    rootEl.addEventListener("click", swallow, true);
    timer = window.setTimeout(cleanup, 450);
  };

  const handleHitPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    inputModeRef.current = "pointer";
    if (e.button !== 0) return;
    // 指针交互开启：若此前是键盘模态，明确退出（清聚焦环与键盘常驻浮层，避免状态残留）
    exitKeyboardMode();
    // 键盘调整尚未落盘时先提交：pointermove 期间绝不写存储，也不让旧防抖计时器在拖动中触发
    flushKeyboardCommit();
    stopDwell();
    clearGrace();
    clearLongPress();
    hoverSuppressedRef.current = false;
    leaveAfterPressRef.current = false;
    if (overlayRef.current) {
      onGoneRef.current = null;
      beginLeave();
    }
    pointerDownRef.current = true;
    pointerIdRef.current = e.pointerId;
    pointerTypeRef.current = e.pointerType || "mouse";
    if (pointerTypeRef.current !== "touch") lastTapAtRef.current = null;
    pointerStartXRef.current = e.clientX;
    dragStartWidthRef.current = liveWidthRef.current;
    dragRawWidthRef.current = null;
    lastAppliedWidthRef.current = liveWidthRef.current;
    try {
      e.currentTarget.setPointerCapture?.(e.pointerId);
    } catch {
      /* 某些环境（测试 / 旧 WebView）不支持 pointer capture，不影响主流程 */
    }
    document.body.classList.add("panel-resizing");

    if (e.pointerType === "touch" || e.pointerType === "pen") {
      const sx = e.clientX;
      const sy = e.clientY;
      const pid = e.pointerId;
      const targetEl = e.currentTarget;
      longPressTimerRef.current = window.setTimeout(() => {
        longPressTimerRef.current = null;
        if (!pointerDownRef.current || draggingRef.current) return;
        lastTapAtRef.current = null;
        pointerDownRef.current = false;
        pointerIdRef.current = null;
        removeBodyResizing();
        try {
          targetEl.releasePointerCapture?.(pid);
        } catch {
          /* noop */
        }
        openMenuAt(sx, sy, false);
        suppressNextClickAfterLongPress();
      }, T.longPressMs);
    }
    e.preventDefault();
  };

  const handleHitPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!pointerDownRef.current || e.pointerId !== pointerIdRef.current) return;
    const dx = e.clientX - pointerStartXRef.current;
    if (!draggingRef.current) {
      if (Math.abs(dx) < DRAG_THRESHOLD) return;
      clearLongPress();
      lastTapAtRef.current = null;
      draggingRef.current = true;
      setDragging(true);
      const startW = clampToRange(dragStartWidthRef.current);
      dragStartWidthRef.current = startW;
      lastAppliedWidthRef.current = startW;
      dragRawWidthRef.current = startW;
      showOverlay("drag", startW);
    }
    const base = dragStartWidthRef.current;
    dragRawWidthRef.current = base + dx * (side === "sidebar" ? 1 : -1);
    if (rafRef.current == null) {
      rafRef.current = requestAnimationFrame(flushDrag);
    }
  };

  const endDragCommon = () => {
    clearLongPress();
    pointerDownRef.current = false;
    pointerIdRef.current = null;
    removeBodyResizing();
    if (rafRef.current != null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  };

  const handleHitPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!pointerDownRef.current || e.pointerId !== pointerIdRef.current) return;
    const wasDragging = draggingRef.current;
    try {
      e.currentTarget.releasePointerCapture?.(e.pointerId);
    } catch {
      /* noop */
    }
    endDragCommon();

    if (wasDragging) {
      const startWidth = dragStartWidthRef.current;
      let finalWidth = lastAppliedWidthRef.current;
      if (dragRawWidthRef.current != null) finalWidth = clampToRange(dragRawWidthRef.current);
      applyVisualWidth(finalWidth);
      lastAppliedWidthRef.current = finalWidth;
      draggingRef.current = false;
      setDragging(false);
      dragRawWidthRef.current = null;

      // 唯一落盘时机：pointerup（拖动过程 pointermove 绝不写存储）。
      // 可视宽度未变化时不落盘：避免窄窗里贴着收缩上限拖动一下就把已存偏好覆盖成收缩值。
      if (finalWidth !== startWidth) {
        useUI.getState().setPanelWidth(side, finalWidth);
      }

      if (finalWidth !== spec.default) {
        const touchLike = pointerTypeRef.current === "touch";
        showOverlay("released-custom", finalWidth, {
          lifetimeMs: touchLike ? T.touchReleaseLifetimeMs : T.releaseLifetimeMs,
        });
        // 松手时指针若仍落在 6px 热区内（极短拖动），视为已进入：离开时按 400ms 宽限处理
        const rect = sepRef.current?.getBoundingClientRect();
        const overHit =
          rect != null &&
          e.clientX >= rect.left &&
          e.clientX <= rect.right &&
          e.clientY >= rect.top &&
          e.clientY <= rect.bottom;
        overlayEngagedRef.current = overHit;
      } else {
        showOverlay("released-default", finalWidth, {
          lifetimeMs: T.defaultReadoutLifetimeMs,
        });
      }
      return;
    }

    // 位移 < 3px：视为点击，只聚焦分隔条，不改变宽度
    // 触屏双击：pointerdown 被 preventDefault 后浏览器不会再合成 dblclick，这里自行识别双击复位
    let doubleTap = false;
    if (pointerTypeRef.current === "touch") {
      const now = Date.now();
      if (lastTapAtRef.current != null && now - lastTapAtRef.current <= 320) {
        doubleTap = true;
        lastTapAtRef.current = null;
      } else {
        lastTapAtRef.current = now;
      }
    }
    suppressKeyboardFocusRef.current = true;
    sepRef.current?.focus({ preventScroll: true });
    suppressKeyboardFocusRef.current = false;
    if (doubleTap) performReset([side]);
  };

  const cancelPointerInteraction = () => {
    if (!pointerDownRef.current && !draggingRef.current) return;
    const wasDragging = draggingRef.current;
    endDragCommon();
    if (wasDragging) {
      // 取消拖动：回退到拖动前宽度，不落盘
      const startW = clampToRange(dragStartWidthRef.current);
      applyVisualWidth(startW);
      lastAppliedWidthRef.current = startW;
      draggingRef.current = false;
      setDragging(false);
      dragRawWidthRef.current = null;
      if (overlayRef.current?.kind === "drag") beginLeave();
    }
  };

  const handleHitLostPointerCapture = () => {
    // 正常 pointerup 已先清掉 pointerDownRef；只有意外丢失捕获才回退
    if (!pointerDownRef.current) return;
    cancelPointerInteraction();
  };

  const handleHitContextMenu = (e: ReactMouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    if (menuRef.current) return;
    let x = e.clientX;
    let y = e.clientY;
    if (x === 0 && y === 0) {
      const rect = sepRef.current?.getBoundingClientRect();
      if (rect) {
        x = Math.round(rect.left + rect.width / 2);
        y = Math.round(rect.top + Math.min(rect.height / 2, 120));
      }
    }
    inputModeRef.current = "pointer";
    openMenuAt(x, y, false);
  };

  // ---- 浮层内复位按钮 ----
  const handleResetButtonPointerDown = () => {
    inputModeRef.current = "pointer";
    pressOverlayRef.current = true;
    leaveAfterPressRef.current = false;
    pauseHideCountdown();
  };
  const handleResetButtonClick = (e: ReactMouseEvent<HTMLButtonElement>) => {
    e.preventDefault();
    e.stopPropagation();
    pressOverlayRef.current = false;
    leaveAfterPressRef.current = false;
    const viaKeyboard =
      inputModeRef.current === "keyboard" || (e.detail === 0 && keyboardFocusedRef.current);
    focusSeparator(viaKeyboard);
    performReset([side]);
  };

  // 文档级兜底（捕获阶段先于按钮自身事件）：在浮层按钮上按下后把指针拖出按钮 / 组件再松手，也要恢复计时
  useEffect(() => {
    const releasePress = () => {
      if (!pressOverlayRef.current) return;
      pressOverlayRef.current = false;
      const cur = overlayRef.current;
      if (leaveAfterPressRef.current) {
        leaveAfterPressRef.current = false;
        if (!cur || cur.leaving) return;
        if (cur.kind === "hint" || cur.kind === "released-default") beginLeaveRef.current();
        else if (isPausableOverlay(cur.kind)) startLeaveGraceRef.current();
        return;
      }
      // 在浮层按钮上按下后未触发 click 就松手（触屏滑出 / 鼠标在浮层内挪开）：
      // 若指针已不在浮层上，恢复被暂停的倒计时，避免浮层永久停留
      if (cur && !cur.leaving && isPausableOverlay(cur.kind) && !popHoverRef.current) {
        resumeHideCountdownRef.current();
      }
    };
    document.addEventListener("pointerup", releasePress, true);
    document.addEventListener("pointercancel", releasePress, true);
    return () => {
      document.removeEventListener("pointerup", releasePress, true);
      document.removeEventListener("pointercancel", releasePress, true);
    };
    // 仅注册一次：回调只读写 ref 与稳定 setState
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---- 焦点 / 键盘 ----
  const handleFocus = (e: ReactFocusEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    if (target !== sepRef.current) return;
    if (pointerDownRef.current || suppressKeyboardFocusRef.current) return;
    enterKeyboardMode();
  };

  const handleBlur = (e: ReactFocusEvent<HTMLDivElement>) => {
    const next = e.relatedTarget as Node | null;
    if (next && rootRef.current?.contains(next)) return;
    exitKeyboardMode();
  };

  const handleKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    inputModeRef.current = "keyboard";
    if (menuRef.current) return;
    const target = e.target as HTMLElement;
    const isSeparator = target === sepRef.current;
    const isResetButton = target.classList.contains("panel-resizer-reset");
    if (!isSeparator && !isResetButton) return;

    if (isSeparator && (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10"))) {
      e.preventDefault();
      e.stopPropagation();
      enterKeyboardMode();
      const rect = sepRef.current?.getBoundingClientRect();
      const x = Math.round((rect?.left ?? 0) + (rect?.width ?? 0) / 2);
      const y = Math.round((rect?.top ?? 0) + Math.min(rect?.height ?? 0, 160));
      openMenuAt(x, y, true);
      return;
    }

    if (e.key === "Enter" && isResetButton) return; // 原生按钮激活，不拦截

    const isAdjustKey =
      e.key === "ArrowLeft" || e.key === "ArrowRight" || e.key === "Home" || e.key === "End";
    const isResetKey = e.key === "Enter" && isSeparator;
    if (!isAdjustKey && !isResetKey) return;

    e.preventDefault();
    e.stopPropagation();
    if (isResetButton && !keyboardFocusedRef.current) {
      // 指针态瞬时浮层里的复位按钮（tabindex=-1）被鼠标聚焦后再按键：先切到分隔条再进入键盘模态，
      // 否则键盘浮层以新 key 重挂载会销毁旧按钮，焦点落到 BODY
      sepRef.current?.focus({ preventScroll: true });
    }
    enterKeyboardMode();
    if (isResetKey) {
      performReset([side]);
      return;
    }

    const p = propsRef.current;
    let next: number;
    if (e.key === "Home") {
      next = min;
    } else if (e.key === "End") {
      next = p.max;
    } else {
      const step = e.shiftKey ? 24 : 8;
      const dir = e.key === "ArrowRight" ? 1 : -1;
      // 分隔条随方向键左右移动：左栏 → 变宽；右栏（左边缘）→ 变窄
      const delta = side === "sidebar" ? dir * step : -dir * step;
      next = liveWidthRef.current + delta;
    }
    const targetWidth = clampToRange(next);
    applyKeyboardWidth(targetWidth);
    if (isResetButton && targetWidth === spec.default) {
      // 宽度回到默认 → 复位按钮即将卸载：先收起键盘浮层并把焦点明确交还分隔条（指针模态，
      // 不残留 keyboardFocused / 聚焦环；随后再按方向键会重新进入键盘模态继续调整）
      if (overlayRef.current?.kind === "keyboard") beginLeave();
      focusSeparator(false);
    }
  };

  // 卸载清理：计时器 / rAF / body 状态；未落盘的键盘调整立即提交
  useEffect(() => {
    return () => {
      stopDwell();
      clearGrace();
      clearLeaveTimer();
      stopHideCountdown();
      clearKeyboardCommitTimer();
      clearLongPress();
      swallowClickCleanupRef.current?.();
      for (const [el, handle] of widthAnimTimersRef.current) {
        window.clearTimeout(handle);
        el.classList.remove(WIDTH_ANIMATING_CLASS);
      }
      widthAnimTimersRef.current.clear();
      if (rafRef.current != null) cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
      removeBodyResizing();
      const pending = pendingWidthRef.current;
      if (pending != null) {
        pendingWidthRef.current = null;
        useUI.getState().setPanelWidth(side, pending);
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [side]);

  const active =
    hotHover || dragging || keyboardFocused || menu !== null || overlay !== null;
  const className = [
    "panel-resizer",
    `panel-resizer--${side}`,
    active ? "panel-resizer--active" : "",
    dragging ? "panel-resizer--dragging" : "",
    keyboardFocused ? "panel-resizer--keyboard" : "",
  ]
    .filter(Boolean)
    .join(" ");

  const renderResetButton = (tabIndex: number): ReactNode => (
    <button
      type="button"
      className="panel-resizer-reset"
      tabIndex={tabIndex}
      title="恢复默认宽度"
      aria-label={`恢复${spec.name}默认宽度`}
      onClick={handleResetButtonClick}
      onPointerDown={handleResetButtonPointerDown}
    >
      <IconRotateCcw size={12} />
      <span>恢复默认</span>
    </button>
  );

  const renderOverlay = (o: OverlayState): ReactNode => {
    const widthText = String(o.width);
    switch (o.kind) {
      case "hint":
        return <span className="panel-resizer-hint">拖动调整 · 双击复位</span>;
      case "custom-ready":
      case "released-custom":
        return (
          <>
            <span className="panel-resizer-readout">
              <span className="panel-resizer-value">{widthText}</span>
              <span className="panel-resizer-unit"> px</span>
            </span>
            <span className="panel-resizer-divider" aria-hidden="true" />
            {renderResetButton(-1)}
          </>
        );
      case "drag":
        return (
          <span className="panel-resizer-readout">
            <span className="panel-resizer-label">{spec.label}</span>{" "}
            <span className="panel-resizer-value" ref={readoutRef}>
              {widthText}
            </span>
            <span className="panel-resizer-unit"> px</span>
          </span>
        );
      case "released-default":
        return (
          <span className="panel-resizer-readout">
            <span className="panel-resizer-label">{spec.label}</span>{" "}
            <span className="panel-resizer-value">{widthText}</span>
            <span className="panel-resizer-unit"> px</span>
          </span>
        );
      case "confirm":
        return <span className="panel-resizer-confirm">已恢复默认</span>;
      case "keyboard": {
        const isCustom = (pendingWidth ?? storedWidth) !== spec.default;
        return (
          <>
            <span className="panel-resizer-hint">←/→ 调整 · Enter 恢复默认</span>
            {isCustom && (
              <>
                <span className="panel-resizer-divider" aria-hidden="true" />
                {renderResetButton(keyboardFocused ? 0 : -1)}
              </>
            )}
          </>
        );
      }
    }
  };

  return (
    <div
      ref={rootRef}
      className={className}
      data-side={side}
      onPointerDownCapture={() => {
        inputModeRef.current = "pointer";
      }}
      onKeyDownCapture={() => {
        inputModeRef.current = "keyboard";
      }}
      onKeyDown={handleKeyDown}
      onFocus={handleFocus}
      onBlur={handleBlur}
      onPointerEnter={handleRootPointerEnter}
      onPointerLeave={handleRootPointerLeave}
    >
      <div
        ref={sepRef}
        className="panel-resizer-hit"
        role="separator"
        tabIndex={0}
        aria-orientation="vertical"
        aria-label={`调整${spec.name}宽度`}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={shownWidth}
        onPointerEnter={handleHitPointerEnter}
        onPointerLeave={handleHitPointerLeave}
        onPointerDown={handleHitPointerDown}
        onPointerMove={handleHitPointerMove}
        onPointerUp={handleHitPointerUp}
        onPointerCancel={cancelPointerInteraction}
        onLostPointerCapture={handleHitLostPointerCapture}
        onContextMenu={handleHitContextMenu}
        onDoubleClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          performReset([side]);
        }}
      >
        <span className="panel-resizer-glow" aria-hidden="true" />
        <span className="panel-resizer-line" aria-hidden="true" />
        <span className="panel-resizer-grip" aria-hidden="true" />
      </div>

      {overlay && (
        <div
          key={overlay.rev}
          className={`panel-resizer-pop panel-resizer-pop--${overlay.kind}${
            overlay.leaving ? " is-leaving" : ""
          }`}
          onPointerEnter={handlePopPointerEnter}
          onPointerLeave={handlePopPointerLeave}
        >
          {renderOverlay(overlay)}
        </div>
      )}

      {menu && (
        <PanelResizerMenu
          x={menu.x}
          y={menu.y}
          label={spec.name}
          onResetWidth={() => handleMenuReset("self")}
          onResetBoth={() => handleMenuReset("both")}
          onClose={closeMenu}
        />
      )}
    </div>
  );
}

export default PanelResizer;
