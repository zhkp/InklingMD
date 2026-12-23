// #476：Windows / Linux 沉浸式自绘标题栏的交互与平台门控。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const h = vi.hoisted(() => ({
  isTauri: true,
  resizeHandler: null as null | (() => void),
  scaleHandler: null as null | (() => void),
  eventHandlers: new Map<string, (event: { payload: unknown }) => void>(),
  isMaximized: vi.fn(async () => false),
  minimize: vi.fn(async () => undefined),
  toggleMaximize: vi.fn(async () => undefined),
  close: vi.fn(async () => undefined),
  scaleFactor: vi.fn(async () => 1),
  invoke: vi.fn(async (_command: string, _args?: unknown) => undefined),
  unlisten: vi.fn(),
  unlistenScale: vi.fn(),
  unlistenEvent: vi.fn(),
  onResized: vi.fn(),
  onScaleChanged: vi.fn(),
  listen: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => h.isTauri, invoke: h.invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: h.listen }));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    isMaximized: h.isMaximized,
    minimize: h.minimize,
    toggleMaximize: h.toggleMaximize,
    close: h.close,
    scaleFactor: h.scaleFactor,
    onResized: h.onResized,
    onScaleChanged: h.onScaleChanged,
  }),
}));

import { TitleBar } from "../../src/components/TitleBar/TitleBar";

const WINDOWS_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0";
const LINUX_UA =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const MAC_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15";
const ANDROID_UA =
  "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";

const originalUserAgent = Object.getOwnPropertyDescriptor(window.navigator, "userAgent");

function setUserAgent(ua: string) {
  Object.defineProperty(window.navigator, "userAgent", { configurable: true, get: () => ua });
}

beforeEach(() => {
  h.isTauri = true;
  h.isMaximized.mockReset().mockResolvedValue(false);
  h.minimize.mockReset();
  h.toggleMaximize.mockReset();
  h.close.mockReset();
  h.scaleFactor.mockReset().mockResolvedValue(1);
  h.invoke.mockReset().mockResolvedValue(undefined);
  h.unlisten.mockReset();
  h.unlistenScale.mockReset();
  h.unlistenEvent.mockReset();
  h.onResized.mockReset().mockImplementation(async (handler: () => void) => {
    h.resizeHandler = handler;
    return h.unlisten;
  });
  h.onScaleChanged.mockReset().mockImplementation(async (handler: () => void) => {
    h.scaleHandler = handler;
    return h.unlistenScale;
  });
  h.listen.mockReset().mockImplementation(async (event: string, handler: (e: { payload: unknown }) => void) => {
    h.eventHandlers.set(event, handler);
    return h.unlistenEvent;
  });
  h.eventHandlers.clear();
  h.resizeHandler = null;
  h.scaleHandler = null;
  setUserAgent(WINDOWS_UA);
});

afterEach(() => {
  cleanup();
  if (originalUserAgent) {
    Object.defineProperty(window.navigator, "userAgent", originalUserAgent);
  } else {
    delete (window.navigator as unknown as Record<string, unknown>).userAgent;
  }
});

describe("#476 Windows / Linux 自绘标题栏", () => {
  it("Windows 桌面端渲染整条拖拽区、墨羽品牌标识与三个窗口控制按钮", () => {
    render(<TitleBar />);
    const bar = document.querySelector(".app-titlebar");
    expect(bar).not.toBeNull();
    expect(bar).toHaveAttribute("data-tauri-drag-region", "deep");
    expect(screen.getByText("InklingMD")).toBeInTheDocument();
    // 品牌标识：墨羽羽毛图标（对辅助技术隐藏）
    const mark = document.querySelector(".titlebar-mark");
    expect(mark).not.toBeNull();
    expect(mark).toHaveAttribute("aria-hidden", "true");
    expect(mark?.querySelector("svg .titlebar-feather-spine")).not.toBeNull();
    expect(screen.getByRole("button", { name: "最小化" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "最大化" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "关闭" })).toBeInTheDocument();
  });

  it("Linux 桌面端复用同一套自绘标题栏", () => {
    setUserAgent(LINUX_UA);
    render(<TitleBar />);
    expect(document.querySelector(".app-titlebar")).not.toBeNull();
    expect(screen.getByText("InklingMD")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "最小化" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "最大化" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "关闭" })).toBeInTheDocument();
  });

  it("macOS、Android 与浏览器预览不渲染自绘标题栏", () => {
    setUserAgent(MAC_UA);
    const mac = render(<TitleBar />);
    expect(mac.container).toBeEmptyDOMElement();
    mac.unmount();

    // Android UA 同时含 Linux，不能被误判为 Linux 桌面端
    setUserAgent(ANDROID_UA);
    const android = render(<TitleBar />);
    expect(android.container).toBeEmptyDOMElement();
    android.unmount();

    // 浏览器预览：Windows / Linux UA 下 isTauri() 为 false 时均不渲染
    for (const ua of [WINDOWS_UA, LINUX_UA]) {
      setUserAgent(ua);
      h.isTauri = false;
      const browser = render(<TitleBar />);
      expect(browser.container).toBeEmptyDOMElement();
      browser.unmount();
    }
    expect(h.onResized).not.toHaveBeenCalled();
  });

  it("窗口按钮分别调用最小化 / 最大化切换 / close（走退出保存流程而非直接 destroy）", async () => {
    render(<TitleBar />);
    fireEvent.click(screen.getByRole("button", { name: "最小化" }));
    fireEvent.click(screen.getByRole("button", { name: "最大化" }));
    fireEvent.click(screen.getByRole("button", { name: "关闭" }));
    await waitFor(() => {
      expect(h.minimize).toHaveBeenCalledTimes(1);
      expect(h.toggleMaximize).toHaveBeenCalledTimes(1);
      expect(h.close).toHaveBeenCalledTimes(1);
    });
  });

  it("最大化状态由 isMaximized 初始化，随 resize 事件刷新为「还原 / 最大化」，卸载时注销监听", async () => {
    h.isMaximized.mockResolvedValueOnce(true);
    const { unmount } = render(<TitleBar />);
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "还原" })).toBeInTheDocument();
    });
    expect(screen.queryByRole("button", { name: "最大化" })).not.toBeInTheDocument();

    h.isMaximized.mockResolvedValue(false);
    act(() => {
      h.resizeHandler?.();
    });
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "最大化" })).toBeInTheDocument();
    });
    // 监听回调在首次解析后才绑定 unlisten；等它落地再卸载才能验证注销
    await waitFor(() => expect(h.onResized).toHaveBeenCalledTimes(1));
    unmount();
    expect(h.unlisten).toHaveBeenCalledTimes(1);
  });

  it("#481 Windows 上报 DPI 物理矩形，卸载时清空原生命中区域", async () => {
    h.scaleFactor.mockResolvedValue(1.5);
    const { unmount } = render(<TitleBar />);
    const maximize = screen.getByRole("button", { name: "最大化" });
    maximize.getBoundingClientRect = () => ({
      x: 100,
      y: 8,
      left: 100,
      top: 8,
      right: 132,
      bottom: 36,
      width: 32,
      height: 28,
      toJSON: () => ({}),
    }) as DOMRect;
    window.dispatchEvent(new Event("resize"));

    await waitFor(() => {
      expect(h.invoke).toHaveBeenCalledWith("set_titlebar_maximize_rect", {
        rect: { left: 150, top: 12, right: 198, bottom: 54 },
      });
    });
    unmount();
    await waitFor(() => {
      expect(h.invoke).toHaveBeenCalledWith("set_titlebar_maximize_rect", { rect: null });
    });
  });

  it("#481 标题栏空白处与窗口按钮右键都打开系统菜单（与原生标题栏一致）", async () => {
    render(<TitleBar />);
    const bar = document.querySelector(".app-titlebar")!;
    fireEvent.contextMenu(bar);
    await waitFor(() => {
      expect(h.invoke).toHaveBeenCalledWith("show_titlebar_system_menu");
    });
    const countMenu = () =>
      h.invoke.mock.calls.filter(([command]) => command === "show_titlebar_system_menu").length;
    const afterBar = countMenu();
    fireEvent.contextMenu(screen.getByRole("button", { name: "最大化" }));
    fireEvent.contextMenu(screen.getByRole("button", { name: "关闭" }));
    await waitFor(() => expect(countMenu()).toBe(afterBar + 2));
  });

  it("#481 跨 DPI 显示器移动（scaleChanged）时按新缩放重新上报物理矩形", async () => {
    render(<TitleBar />);
    const maximize = screen.getByRole("button", { name: "最大化" });
    maximize.getBoundingClientRect = () =>
      ({
        x: 100,
        y: 8,
        left: 100,
        top: 8,
        right: 132,
        bottom: 36,
        width: 32,
        height: 28,
        toJSON: () => ({}),
      }) as DOMRect;
    await waitFor(() => expect(h.onScaleChanged).toHaveBeenCalledTimes(1));
    h.scaleFactor.mockResolvedValue(2);
    act(() => {
      h.scaleHandler?.();
    });
    await waitFor(() => {
      expect(h.invoke).toHaveBeenCalledWith("set_titlebar_maximize_rect", {
        rect: { left: 200, top: 16, right: 264, bottom: 72 },
      });
    });
  });

  it("#481 原生命中窗口转发的悬停 / 按下状态映射为按钮的 is-hover / is-pressed 类", async () => {
    const { unmount } = render(<TitleBar />);
    await waitFor(() =>
      expect(h.listen).toHaveBeenCalledWith("titlebar-maximize-pointer", expect.any(Function)),
    );
    const maximize = screen.getByRole("button", { name: "最大化" });
    expect(maximize).not.toHaveClass("is-hover");
    const emit = (payload: { hover: boolean; pressed: boolean }) => {
      act(() => {
        h.eventHandlers.get("titlebar-maximize-pointer")?.({ payload });
      });
    };
    emit({ hover: true, pressed: false });
    expect(maximize).toHaveClass("is-hover");
    expect(maximize).not.toHaveClass("is-pressed");
    emit({ hover: true, pressed: true });
    expect(maximize).toHaveClass("is-pressed");
    emit({ hover: false, pressed: false });
    expect(maximize).not.toHaveClass("is-hover");
    expect(maximize).not.toHaveClass("is-pressed");
    unmount();
    expect(h.unlistenEvent).toHaveBeenCalledTimes(1);
    expect(h.unlistenScale).toHaveBeenCalledTimes(1);
  });

  it("#481 Linux 不触发 Windows 原生 IPC 与事件监听", async () => {
    setUserAgent(LINUX_UA);
    render(<TitleBar />);
    await waitFor(() => expect(h.isMaximized).toHaveBeenCalled());
    expect(h.invoke).not.toHaveBeenCalled();
    expect(h.listen).not.toHaveBeenCalled();
    expect(h.onScaleChanged).not.toHaveBeenCalled();
  });

  it("窗口 API 失败不产生未处理的 rejection，也不打断标题栏渲染", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    h.isMaximized.mockRejectedValueOnce(new Error("ipc down"));
    h.onResized.mockRejectedValueOnce(new Error("ipc down"));
    h.minimize.mockRejectedValueOnce(new Error("minimize failed"));
    render(<TitleBar />);
    fireEvent.click(screen.getByRole("button", { name: "最小化" }));
    await waitFor(() => expect(consoleError).toHaveBeenCalledWith("标题栏窗口操作失败:", expect.any(Error)));
    expect(screen.getByRole("button", { name: "最大化" })).toBeInTheDocument();
  });
});
