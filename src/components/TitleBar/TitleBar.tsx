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
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { isWindowsPlatform, usesCustomTitlebar } from "../../lib/platform";
import "./TitleBar.css";

type AppWindow = ReturnType<typeof getCurrentWindow>;

/**
 * #481：Windows 原生 Snap Layout 命中窗口（盖在最大化按钮上的透明子窗口）接管鼠标后，
 * 前端收不到 `:hover` / `:active`，由 Rust 侧把悬停 / 按下状态通过该事件转发回来。
 */
const MAXIMIZE_POINTER_EVENT = "titlebar-maximize-pointer";

interface MaximizePointerState {
  hover: boolean;
  pressed: boolean;
}

const IDLE_POINTER_STATE: MaximizePointerState = { hover: false, pressed: false };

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
  // 非 Windows 不发 IPC；窗口缩放、跨 DPI 显示器移动与标题栏布局变化都要重新上报。
  useEffect(() => {
    if (!nativeWindows) return;
    const win = getCurrentWindow();
    let disposed = false;
    let frame: number | undefined;
    let unlistenScale: (() => void) | undefined;

    const syncRect = () => {
      if (disposed) return;
      if (frame !== undefined) cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        frame = undefined;
        const button = maximizeButtonRef.current;
        if (!button || disposed) return;
        const rect = button.getBoundingClientRect();
        void win
          .scaleFactor()
          .then((scale) => {
            if (disposed) return;
            return invoke("set_titlebar_maximize_rect", {
              rect: {
                left: rect.left * scale,
                top: rect.top * scale,
                right: rect.right * scale,
                bottom: rect.bottom * scale,
              },
            });
          })
          .catch((error) => {
            if (!disposed) console.error("Windows 标题栏命中区域同步失败:", error);
          });
      });
    };

    const setup = async () => {
      try {
        const off = await win.onScaleChanged(() => syncRect());
        if (disposed) off();
        else unlistenScale = off;
      } catch {
        /* 监听失败仍由 resize / ResizeObserver 兜底 */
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

    return () => {
      disposed = true;
      if (frame !== undefined) cancelAnimationFrame(frame);
      window.removeEventListener("resize", syncRect);
      observer?.disconnect();
      unlistenScale?.();
      // 窗口销毁前的清理失败不影响退出；命中窗口自身也会在 WM_NCDESTROY 释放状态。
      void invoke("set_titlebar_maximize_rect", { rect: null }).catch(() => {});
    };
  }, [nativeWindows]);

  // #481：接收原生命中窗口转发的悬停 / 按下状态，维持与其他窗口控制一致的按钮反馈。
  useEffect(() => {
    if (!nativeWindows) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void listen<MaximizePointerState>(MAXIMIZE_POINTER_EVENT, (event) => {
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
          onClick={() => run((win) => win.toggleMaximize())}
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
