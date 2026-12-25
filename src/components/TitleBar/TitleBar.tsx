// Windows / Linux 沉浸式自绘标题栏（issue #476）
//
// 仅 Windows / Linux 桌面端（Tauri）启用：主窗口与派生窗口在这些平台以无边框窗口创建
// （见 tauri.windows.conf.json / tauri.linux.conf.json / newWindow.ts），由本组件接管
// 顶部拖拽区与最小化 / 最大化（还原）/ 关闭按钮。
//
// 视觉完全复用现有主题变量：底色与下方侧栏 / 标签栏同源（--sidebar-bg），
// 羽毛图标取当前主题强调色（--accent），标题沿用文件名标题的衬线展示字。
// 其他平台（如 macOS）保留原生装饰，本组件不渲染。
import { useEffect, useRef, useState, type MouseEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { isWindowsPlatform, usesCustomTitlebar } from "../../lib/platform";
import "./TitleBar.css";

type AppWindow = ReturnType<typeof getCurrentWindow>;

/**
 * #481：Windows 原生 Snap Layout 命中窗口（盖在最大化按钮上的透明子窗口）接管鼠标后，
 * 前端收不到 `:hover` / `:active`，由 Rust 侧把悬停 / 按下状态通过该事件转发回来。
 */
const MAXIMIZE_POINTER_EVENT = "titlebar-maximize-pointer";

/**
 * 模态 / 浮层根节点统一带此属性：即使浮层不覆盖最大化按钮（图片右键菜单、斜杠菜单、
 * 表格选择器等），打开期间也停用原生命中窗口，让三个标题栏按钮一致地经 DOM 接收点击。
 */
const TRANSIENT_OVERLAY_SELECTOR = "[data-titlebar-overlay]";

/** 采样最大化按钮中心与四角内缩点，任一点被其它 DOM 元素盖住即视为被遮挡。 */
const OCCLUSION_SAMPLE_POINTS: ReadonlyArray<readonly [number, number]> = [
  [0.5, 0.5],
  [0.25, 0.25],
  [0.75, 0.25],
  [0.25, 0.75],
  [0.75, 0.75],
];

interface MaximizePointerState {
  hover: boolean;
  pressed: boolean;
}

const IDLE_POINTER_STATE: MaximizePointerState = { hover: false, pressed: false };

function elementAtPoint(x: number, y: number): Element | null {
  try {
    return typeof document.elementFromPoint === "function"
      ? document.elementFromPoint(x, y)
      : null;
  } catch {
    return null;
  }
}

/**
 * 原生命中窗口不受 DOM 层级约束：按钮被模态遮罩 / 下拉遮罩 / 浮层盖住时必须停用，
 * 否则点击会绕过遮罩直接切换窗口，与最小化 / 关闭被遮罩拦截的行为不一致。
 */
function isMaximizeButtonCovered(button: HTMLButtonElement, rect: DOMRect): boolean {
  if (rect.width <= 0 || rect.height <= 0) return false;
  for (const [fx, fy] of OCCLUSION_SAMPLE_POINTS) {
    const top = elementAtPoint(rect.left + rect.width * fx, rect.top + rect.height * fy);
    // elementFromPoint 返回 null 表示当前环境不支持命中测试（如测试 DOM），按未遮挡处理。
    if (top && top !== button && !button.contains(top)) return true;
  }
  return false;
}

function hasTransientOverlay(): boolean {
  return document.querySelector(TRANSIENT_OVERLAY_SELECTOR) !== null;
}

/** 「墨羽」标识：羽毛轮廓取当前主题强调色，内部刻线用标题栏底色镂空 */
function FeatherMark() {
  return (
    <span className="titlebar-mark" aria-hidden="true">
      <svg width="18" height="18" viewBox="0 0 24 24" focusable="false">
        <path
          d="M21 3 C15.2 3.1 9.6 5.9 6.5 10.7 C5 13.2 4.4 15.9 4.1 18.9 C6.9 18.8 9.7 18 12.2 16.6 C16.9 13.9 20 8.8 21 3 Z"
          fill="currentColor"
        />
        <path
          d="M4.4 20 C8.1 14.6 12.6 9.9 18.1 5.8"
          className="titlebar-feather-spine"
          fill="none"
          strokeLinecap="round"
        />
        <path
          d="M10.6 14.2 L9.2 11.6 M13.7 11 L12.3 8.4 M16.6 8 L15.3 5.8"
          className="titlebar-feather-barb"
          fill="none"
          strokeLinecap="round"
        />
      </svg>
    </span>
  );
}

function MinimizeGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true" focusable="false">
      <path d="M2.75 7h8.5" fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" />
    </svg>
  );
}

function MaximizeGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true" focusable="false">
      <rect
        x="2.75"
        y="2.75"
        width="8.5"
        height="8.5"
        rx="1.4"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.25"
      />
    </svg>
  );
}

function RestoreGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true" focusable="false">
      <g fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round">
        <rect x="2.4" y="4.8" width="6.8" height="6.8" rx="1.2" />
        <path d="M4.8 4.8V3.8a1.2 1.2 0 0 1 1.2-1.2h4.4a1.2 1.2 0 0 1 1.2 1.2v4.4a1.2 1.2 0 0 1-1.2 1.2h-1" />
      </g>
    </svg>
  );
}

function CloseGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true" focusable="false">
      <path
        d="M3.4 3.4l7.2 7.2M10.6 3.4l-7.2 7.2"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function TitleBar() {
  const enabled = usesCustomTitlebar();
  const nativeWindows = enabled && isWindowsPlatform();
  const [maximized, setMaximized] = useState(false);
  const [maximizePointer, setMaximizePointer] = useState<MaximizePointerState>(IDLE_POINTER_STATE);
  const headerRef = useRef<HTMLElement>(null);
  const maximizeButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!enabled) return;
    const win = getCurrentWindow();
    let disposed = false;
    let unlistenResize: (() => void) | undefined;

    const syncMaximized = () => {
      void win
        .isMaximized()
        .then((value) => {
          if (!disposed) setMaximized(value);
        })
        .catch(() => {
          /* 查询失败保持当前图标，不影响窗口操作 */
        });
    };

    const setup = async () => {
      // 先完成监听注册再查询初始状态，避免启动瞬间的窗口状态变化被漏掉（#476）。
      try {
        const off = await win.onResized(syncMaximized);
        if (disposed) off();
        else unlistenResize = off;
      } catch {
        /* 监听失败仅影响窗口状态切换后的图标刷新 */
      }
      if (disposed) return;
      syncMaximized();
    };
    void setup();

    return () => {
      disposed = true;
      unlistenResize?.();
    };
  }, [enabled]);

  // #481：把自绘最大化按钮的物理像素矩形交给 Windows 原生命中窗口。
  // 非 Windows 不发 IPC；窗口缩放、跨 DPI 显示器移动、标题栏布局变化以及
  // 模态 / 下拉 / 右键菜单等浮层在运行时打开关闭，都要重新判断命中区域。
  useEffect(() => {
    if (!nativeWindows) return;
    const win = getCurrentWindow();
    let disposed = false;
    let frame: number | undefined;
    let reportRequestSeq = 0;
    let reportRetryTimer: ReturnType<typeof setTimeout> | undefined;
    let reportRetryCount = 0;
    let scaleRetryTimer: ReturnType<typeof setTimeout> | undefined;
    let scaleRetryCount = 0;
    let unlistenScale: (() => void) | undefined;
    let scale: number | undefined;
    let scaleEventListening = false;
    let scaleFresh = false;
    let scaleNeedsRefresh = false;
    let scaleRequestSeq = 0;
    let lastPayloadKey: string | undefined;
    let hitRegionSuspended = false;
    let pointerPressed = false;
    let deferredRestore = false;

    function clearReportRetry() {
      if (reportRetryTimer !== undefined) {
        clearTimeout(reportRetryTimer);
        reportRetryTimer = undefined;
      }
      reportRetryCount = 0;
    }

    function scheduleReportRetry() {
      if (disposed || reportRetryTimer !== undefined || reportRetryCount >= 3) return;
      reportRetryCount += 1;
      reportRetryTimer = setTimeout(() => {
        reportRetryTimer = undefined;
        syncRect();
      }, 200 * reportRetryCount);
    }

    function clearScaleRetry() {
      if (scaleRetryTimer !== undefined) {
        clearTimeout(scaleRetryTimer);
        scaleRetryTimer = undefined;
      }
      scaleRetryCount = 0;
    }

    function scheduleScaleRetry() {
      if (disposed || scaleRetryTimer !== undefined || scaleRetryCount >= 3) return;
      scaleRetryCount += 1;
      scaleRetryTimer = setTimeout(() => {
        scaleRetryTimer = undefined;
        withFreshScale();
      }, 200 * scaleRetryCount);
    }

    function report(
      rect: { left: number; top: number; right: number; bottom: number } | null,
    ) {
      if (disposed) return;
      const payloadKey = rect
        ? `${rect.left},${rect.top},${rect.right},${rect.bottom}`
        : "null";
      if (payloadKey === lastPayloadKey) return;
      lastPayloadKey = payloadKey;
      const token = ++reportRequestSeq;
      void invoke("set_titlebar_maximize_rect", { rect })
        .then(() => {
          if (!disposed && token === reportRequestSeq) clearReportRetry();
        })
        .catch((error) => {
          // 已被更新上报取代的旧结果失败无需报错或占用重试预算。
          if (disposed || token !== reportRequestSeq) return;
          lastPayloadKey = undefined;
          console.error("Windows 标题栏命中区域同步失败:", error);
          scheduleReportRetry();
        });
    }

    function withFreshScale() {
      if (disposed) return;
      const token = ++scaleRequestSeq;
      scaleNeedsRefresh = true;
      void win
        .scaleFactor()
        .then((value) => {
          if (disposed || token !== scaleRequestSeq) return;
          if (!Number.isFinite(value) || value <= 0) {
            scheduleScaleRetry();
            return;
          }
          scale = value;
          scaleFresh = true;
          scaleNeedsRefresh = false;
          clearScaleRetry();
          // 异步结果只更新缓存并重新同步，绝不用回调前捕获的几何直接上报：
          // 在途期间浮层可能已打开或进入按压延迟阶段，必须按当前状态重算。
          syncRect();
        })
        .catch((error) => {
          if (disposed || token !== scaleRequestSeq) return;
          console.error("Windows 标题栏命中区域同步失败:", error);
          scheduleScaleRetry();
        });
    }

    function syncRect() {
      if (disposed) return;
      if (frame !== undefined) cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        frame = undefined;
        if (disposed) return;
        const button = maximizeButtonRef.current;
        if (!button) {
          hitRegionSuspended = true;
          deferredRestore = false;
          if (!scaleEventListening || scale === undefined) {
            scaleFresh = false;
            scaleNeedsRefresh = true;
            scaleRequestSeq += 1;
          }
          report(null);
          return;
        }
        const rect = button.getBoundingClientRect();
        // 被浮层盖住（或不在有效布局中）时清空原生命中区域，让标题栏三个按钮
        // 同样先经过 DOM 遮罩，避免最大化按钮绕过模态 / 下拉菜单。
        if (
          rect.width <= 0 ||
          rect.height <= 0 ||
          hasTransientOverlay() ||
          isMaximizeButtonCovered(button, rect)
        ) {
          hitRegionSuspended = true;
          deferredRestore = false;
          if (!scaleEventListening || scale === undefined) {
            scaleFresh = false;
            scaleNeedsRefresh = true;
            scaleRequestSeq += 1;
          }
          report(null);
          return;
        }
        if (pointerPressed && hitRegionSuspended) {
          // 浮层由本次按下的 mousedown 关闭（图片右键菜单等）时，若在抬起前就恢复原生
          // 命中窗口，抬起会落到刚出现的原生窗口上吞掉点击；等本次按压结束再恢复。
          deferredRestore = true;
          return;
        }
        if (scaleEventListening && !scaleNeedsRefresh && scale !== undefined) {
          // 正常路径：缩放事件会同步更新缓存，连续 resize 直接复用缓存值，不再每帧查询 IPC。
          scaleFresh = false;
          hitRegionSuspended = false;
          deferredRestore = false;
          report({
            left: rect.left * scale,
            top: rect.top * scale,
            right: rect.right * scale,
            bottom: rect.bottom * scale,
          });
          return;
        }
        if (scaleFresh && !scaleNeedsRefresh && scale !== undefined) {
          // 缩放事件监听不可用时的降级结果：本次已查到最新缩放，消费后上报；下次同步再查询。
          scaleFresh = false;
          hitRegionSuspended = false;
          deferredRestore = false;
          report({
            left: rect.left * scale,
            top: rect.top * scale,
            right: rect.right * scale,
            bottom: rect.bottom * scale,
          });
          return;
        }
        // 监听注册失败 / 缓存未就绪 / 无载荷事件刷新失败后，重新查询最新 scaleFactor()。
        withFreshScale();
      });
    }

    const setup = async () => {
      try {
        const off = await win.onScaleChanged((event?: { payload?: { scaleFactor?: number } }) => {
          if (disposed) return;
          const next = event?.payload?.scaleFactor;
          if (typeof next === "number" && Number.isFinite(next) && next > 0) {
            // 事件载荷就是最新缩放：作废可能在途的 scaleFactor 查询并立即重报。
            scale = next;
            scaleFresh = false;
            scaleNeedsRefresh = false;
            scaleRequestSeq += 1;
            clearScaleRetry();
            syncRect();
          } else {
            // 无有效载荷的缩放事件也必须强制刷新，不能被在途查询的旧结果吞掉。
            withFreshScale();
          }
        });
        if (disposed) {
          off();
          return;
        }
        scaleEventListening = true;
        unlistenScale = off;
      } catch {
        /* 监听注册失败：保持 scaleEventListening=false，由 syncRect 每次查询 scaleFactor 兜底 */
      }
    };
    void setup();

    syncRect();
    window.addEventListener("resize", syncRect);
    const observer =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(() => syncRect());
    if (headerRef.current) observer?.observe(headerRef.current);
    if (maximizeButtonRef.current) observer?.observe(maximizeButtonRef.current);
    // 模态 / 下拉 / 右键菜单等浮层根节点带 data-titlebar-overlay；childList 仅在「浮层标记
    // 存在性」变化时响应，避免编辑器等无关节点增删造成每帧噪音；属性仅监听列出的相关属性。
    let overlayOpen = hasTransientOverlay();
    const mutationObserver =
      typeof MutationObserver === "undefined"
        ? null
        : new MutationObserver((records) => {
            const nowOpen = hasTransientOverlay();
            const presenceChanged = nowOpen !== overlayOpen;
            overlayOpen = nowOpen;
            const attributeChanged = records.some((record) => record.type === "attributes");
            if (presenceChanged || attributeChanged) syncRect();
          });
    mutationObserver?.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["hidden", "aria-hidden", "open", "data-titlebar-overlay"],
    });

    const onPointerDown = () => {
      pointerPressed = true;
    };
    const onPointerRelease = () => {
      pointerPressed = false;
      if (deferredRestore) syncRect();
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("pointerup", onPointerRelease, true);
    window.addEventListener("pointercancel", onPointerRelease, true);
    window.addEventListener("blur", onPointerRelease);

    return () => {
      disposed = true;
      if (frame !== undefined) cancelAnimationFrame(frame);
      if (reportRetryTimer !== undefined) clearTimeout(reportRetryTimer);
      if (scaleRetryTimer !== undefined) clearTimeout(scaleRetryTimer);
      window.removeEventListener("resize", syncRect);
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("pointerup", onPointerRelease, true);
      window.removeEventListener("pointercancel", onPointerRelease, true);
      window.removeEventListener("blur", onPointerRelease);
      observer?.disconnect();
      mutationObserver?.disconnect();
      unlistenScale?.();
      // 窗口销毁前的清理失败不影响退出；命中窗口自身也会在 WM_NCDESTROY 释放状态。
      void invoke("set_titlebar_maximize_rect", { rect: null }).catch(() => {});
    };
  }, [nativeWindows]);

  // #481：接收原生命中窗口转发的悬停 / 按下状态，维持与其他窗口控制一致的按钮反馈。
  // 必须用当前窗口作用域的监听：全局 listen() 会收到所有窗口 emit_to 的同名事件，
  // 多窗口时会导致最大化按钮悬停 / 按下状态串扰。
  useEffect(() => {
    if (!nativeWindows) return;
    const win = getCurrentWindow();
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void win
      .listen<MaximizePointerState>(MAXIMIZE_POINTER_EVENT, (event) => {
        if (disposed) return;
        setMaximizePointer({
          hover: event.payload.hover,
          pressed: event.payload.pressed,
        });
      })
      .then((off) => {
        if (disposed) off();
        else unlisten = off;
      })
      .catch((error) => {
        console.error("监听标题栏按钮状态失败:", error);
      });

    return () => {
      disposed = true;
      unlisten?.();
      setMaximizePointer(IDLE_POINTER_STATE);
    };
  }, [nativeWindows]);

  if (!enabled) return null;

  const run = (action: (win: AppWindow) => Promise<void>) => {
    void action(getCurrentWindow()).catch((error) => {
      console.error("标题栏窗口操作失败:", error);
    });
  };
  const maximizeLabel = maximized ? "还原" : "最大化";
  // 按钮被浮层覆盖时，即使 DOM 点击仍落到最大化按钮上，也不能绕过遮罩直接切换窗口。
  const handleMaximizeClick = () => {
    const button = maximizeButtonRef.current;
    if (
      nativeWindows &&
      button &&
      isMaximizeButtonCovered(button, button.getBoundingClientRect())
    ) {
      return;
    }
    run((win) => win.toggleMaximize());
  };
  // 与原生标题栏一致：标题栏任意位置（含窗口按钮）右键都弹出系统窗口菜单。
  const showSystemMenu = (event: MouseEvent<HTMLElement>) => {
    if (!nativeWindows) return;
    event.preventDefault();
    void invoke("show_titlebar_system_menu").catch((error) => {
      console.error("Windows 系统窗口菜单打开失败:", error);
    });
  };
  const maximizeButtonClass = [
    "titlebar-btn",
    maximizePointer.hover ? "is-hover" : "",
    maximizePointer.pressed ? "is-pressed" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <header
      ref={headerRef}
      className="app-titlebar"
      data-tauri-drag-region="deep"
      onContextMenu={showSystemMenu}
    >
      <div className="titlebar-brand">
        <FeatherMark />
        <span className="titlebar-title">InklingMD</span>
      </div>
      <div className="titlebar-controls">
        <button
          type="button"
          className="titlebar-btn"
          aria-label="最小化"
          data-tip="最小化"
          onClick={() => run((win) => win.minimize())}
        >
          <MinimizeGlyph />
        </button>
        <button
          ref={maximizeButtonRef}
          type="button"
          className={maximizeButtonClass}
          aria-label={maximizeLabel}
          data-tip={maximizeLabel}
          onClick={handleMaximizeClick}
        >
          {maximized ? <RestoreGlyph /> : <MaximizeGlyph />}
        </button>
        <button
          type="button"
          className="titlebar-btn titlebar-btn-close"
          aria-label="关闭"
          data-tip="关闭"
          onClick={() => run((win) => win.close())}
        >
          <CloseGlyph />
        </button>
      </div>
    </header>
  );
}
