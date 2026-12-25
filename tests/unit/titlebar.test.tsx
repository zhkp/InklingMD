// #476：Windows / Linux 沉浸式自绘标题栏的交互与平台门控。
import { useEffect, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const h = vi.hoisted(() => ({
  isTauri: true,
  resizeHandler: null as null | (() => void),
  scaleHandler: null as null | ((event: { payload: { scaleFactor: number } }) => void),
  windowHandlers: new Map<string, Map<string, (event: { payload: unknown }) => void>>(),
  activeWindowLabel: "main",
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
  windowListen: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => h.isTauri, invoke: h.invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: h.listen }));
vi.mock("../../src/lib/exporter", () => ({
  exportHTML: vi.fn(),
  exportPDF: vi.fn(),
  exportDocx: vi.fn(),
  exportPNG: vi.fn(),
  exportOutline: vi.fn(),
  copyMarkdown: vi.fn(),
  copyRichText: vi.fn(),
}));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    label: h.activeWindowLabel,
    isMaximized: h.isMaximized,
    minimize: h.minimize,
    toggleMaximize: h.toggleMaximize,
    close: h.close,
    scaleFactor: h.scaleFactor,
    onResized: h.onResized,
    onScaleChanged: h.onScaleChanged,
    listen: (event: string, handler: (e: { payload: unknown }) => void) =>
      h.windowListen(h.activeWindowLabel, event, handler),
  }),
}));

import { SettingsPanel } from "../../src/components/Settings/SettingsPanel";
import { ExportMenu } from "../../src/components/Topbar/ExportMenu";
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

function stubMaximizeRect(
  element: HTMLElement,
  rect = { left: 100, top: 8, right: 132, bottom: 36 },
) {
  element.getBoundingClientRect = () =>
    ({
      x: rect.left,
      y: rect.top,
      left: rect.left,
      top: rect.top,
      right: rect.right,
      bottom: rect.bottom,
      width: rect.right - rect.left,
      height: rect.bottom - rect.top,
      toJSON: () => ({}),
    }) as DOMRect;
}

function lastMaximizeRectCall(): unknown {
  const calls = h.invoke.mock.calls.filter(([command]) => command === "set_titlebar_maximize_rect");
  return calls.length ? calls[calls.length - 1][1] : undefined;
}

async function flushAnimationFrame() {
  await act(async () => {
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    await Promise.resolve();
    await Promise.resolve();
  });
}

function emitPointer(label: string, payload: unknown) {
  act(() => {
    h.windowHandlers.get(label)?.get("titlebar-maximize-pointer")?.({ payload });
  });
}

function TitleBarOverlayHarness() {
  const [overlay, setOverlay] = useState<"none" | "settings" | "dropdown" | "menu">("none");
  // 模拟图片右键菜单：点击菜单外部时在 mousedown 阶段关闭（而非点击遮罩的 click 阶段）
  useEffect(() => {
    if (overlay !== "menu") return;
    const onMouseDown = (event: MouseEvent) => {
      const target = event.target as Element | null;
      if (!target?.closest?.(".image-context-menu")) setOverlay("none");
    };
    document.addEventListener("mousedown", onMouseDown);
    return () => document.removeEventListener("mousedown", onMouseDown);
  }, [overlay]);
  return (
    <>
      <TitleBar />
      <button type="button" onClick={() => setOverlay("settings")}>
        open-settings
      </button>
      <button type="button" onClick={() => setOverlay("dropdown")}>
        open-dropdown
      </button>
      <button type="button" onClick={() => setOverlay("menu")}>
        open-menu
      </button>
      {overlay === "settings" && <SettingsPanel onClose={() => setOverlay("none")} />}
      <ExportMenu
        open={overlay === "dropdown"}
        onOpenChange={(open) => setOverlay(open ? "dropdown" : "none")}
        getEditor={() => undefined}
        sourceMode={false}
      />
      {overlay === "menu" && <div className="image-context-menu" data-titlebar-overlay="" />}
    </>
  );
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
  h.onScaleChanged.mockReset().mockImplementation(async (handler: (event: { payload: { scaleFactor: number } }) => void) => {
    h.scaleHandler = handler;
    return h.unlistenScale;
  });
  h.listen.mockReset();
  h.windowListen.mockReset().mockImplementation(
    async (label: string, event: string, handler: (e: { payload: unknown }) => void) => {
      let handlers = h.windowHandlers.get(label);
      if (!handlers) {
        handlers = new Map();
        h.windowHandlers.set(label, handlers);
      }
      handlers.set(event, handler);
      return h.unlistenEvent;
    },
  );
  h.windowHandlers.clear();
  h.activeWindowLabel = "main";
  h.resizeHandler = null;
  h.scaleHandler = null;
  setUserAgent(WINDOWS_UA);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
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
    stubMaximizeRect(maximize);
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
    stubMaximizeRect(maximize);
    await waitFor(() => expect(h.onScaleChanged).toHaveBeenCalledTimes(1));
    act(() => {
      h.scaleHandler?.({ payload: { scaleFactor: 2 } });
    });
    await waitFor(() => {
      expect(h.invoke).toHaveBeenCalledWith("set_titlebar_maximize_rect", {
        rect: { left: 200, top: 16, right: 264, bottom: 72 },
      });
    });
  });

  it("#481 评审：scaleChanged 监听注册失败时降级为每次同步查询 scaleFactor() 自愈", async () => {
    h.onScaleChanged.mockRejectedValueOnce(new Error("scale listener unavailable"));
    render(<TitleBar />);
    const maximize = screen.getByRole("button", { name: "最大化" });
    stubMaximizeRect(maximize);
    window.dispatchEvent(new Event("resize"));
    await waitFor(() => {
      expect(lastMaximizeRectCall()).toEqual({
        rect: { left: 100, top: 8, right: 132, bottom: 36 },
      });
    });

    h.scaleFactor.mockResolvedValue(1.5);
    window.dispatchEvent(new Event("resize"));
    await waitFor(() => {
      expect(lastMaximizeRectCall()).toEqual({
        rect: { left: 150, top: 12, right: 198, bottom: 54 },
      });
    });
    expect(h.scaleFactor.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it("#481 评审：无载荷缩放事件会作废在途查询并以最新 scaleFactor 重报", async () => {
    let resolveStale: ((value: number) => void) | undefined;
    h.scaleFactor
      .mockImplementationOnce(
        () =>
          new Promise<number>((resolve) => {
            resolveStale = resolve;
          }),
      )
      .mockResolvedValueOnce(2);
    render(<TitleBar />);
    const maximize = screen.getByRole("button", { name: "最大化" });
    stubMaximizeRect(maximize);
    window.dispatchEvent(new Event("resize"));
    await waitFor(() => expect(h.scaleFactor).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(h.onScaleChanged).toHaveBeenCalledTimes(1));

    // 在途查询尚未返回时收到无 payload 的缩放事件：必须重新查询并采用最新值
    act(() => {
      h.scaleHandler?.({ payload: {} as { scaleFactor: number } });
    });
    await waitFor(() => {
      expect(lastMaximizeRectCall()).toEqual({
        rect: { left: 200, top: 16, right: 264, bottom: 72 },
      });
    });

    // 迟到的旧查询结果不得覆盖最新缩放对应的命中区域
    await act(async () => {
      resolveStale?.(1);
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      await Promise.resolve();
    });
    expect(lastMaximizeRectCall()).toEqual({
      rect: { left: 200, top: 16, right: 264, bottom: 72 },
    });
    const staleRectCalls = h.invoke.mock.calls.filter(
      ([command, args]) =>
        command === "set_titlebar_maximize_rect" &&
        (args as { rect?: { left?: number } }).rect?.left === 100,
    );
    expect(staleRectCalls).toHaveLength(0);
  });

  it("#481 评审：已有缩放缓存时无载荷事件查询失败，退避重试仍会重新查询 scaleFactor", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    render(<TitleBar />);
    const maximize = screen.getByRole("button", { name: "最大化" });
    stubMaximizeRect(maximize);
    window.dispatchEvent(new Event("resize"));
    await waitFor(() => {
      expect(lastMaximizeRectCall()).toEqual({
        rect: { left: 100, top: 8, right: 132, bottom: 36 },
      });
    });
    await waitFor(() => expect(h.scaleFactor).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(h.onScaleChanged).toHaveBeenCalledTimes(1));

    h.scaleFactor
      .mockRejectedValueOnce(new Error("scale ipc down"))
      .mockResolvedValueOnce(2);
    act(() => {
      h.scaleHandler?.({ payload: {} as { scaleFactor: number } });
    });
    await waitFor(() => expect(h.scaleFactor).toHaveBeenCalledTimes(2));
    await waitFor(
      () => {
        expect(lastMaximizeRectCall()).toEqual({
          rect: { left: 200, top: 16, right: 264, bottom: 72 },
        });
      },
      { timeout: 1500 },
    );
    expect(h.scaleFactor).toHaveBeenCalledTimes(3);
    expect(consoleError).toHaveBeenCalled();
  });

  it("#481 评审：被新上报取代的旧 report 失败不报错也不消耗后续失败的重试预算", async () => {
    let rejectFirst: ((reason?: unknown) => void) | undefined;
    h.invoke.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectFirst = reject;
        }),
    );
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    render(<TitleBar />);
    const maximize = screen.getByRole("button", { name: "最大化" });
    stubMaximizeRect(maximize, { left: 100, top: 8, right: 132, bottom: 36 });
    window.dispatchEvent(new Event("resize"));
    await waitFor(() =>
      expect(
        h.invoke.mock.calls.some(([command]) => command === "set_titlebar_maximize_rect"),
      ).toBe(true),
    );

    // 旧请求仍在途时上报新矩形
    stubMaximizeRect(maximize, { left: 100, top: 8, right: 133, bottom: 36 });
    window.dispatchEvent(new Event("resize"));
    await waitFor(() => {
      expect(lastMaximizeRectCall()).toEqual({
        rect: { left: 100, top: 8, right: 133, bottom: 36 },
      });
    });

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      await act(async () => {
        rejectFirst?.(new Error("late ipc failure"));
        await Promise.resolve();
      });
      expect(consoleError).not.toHaveBeenCalledWith(
        "Windows 标题栏命中区域同步失败:",
        expect.anything(),
      );
      // 若旧失败误调度了退避定时器，先让它到期
      await act(async () => {
        vi.advanceTimersByTime(700);
      });
      await flushAnimationFrame();

      // 新的独立上报失败仍应有完整的 3 次退避重试（共 4 次调用）
      h.invoke.mockRejectedValue(new Error("new ipc failure"));
      stubMaximizeRect(maximize, { left: 100, top: 8, right: 134, bottom: 36 });
      window.dispatchEvent(new Event("resize"));
      await flushAnimationFrame();
      const callsFor134 = () =>
        h.invoke.mock.calls.filter(
          ([command, args]) =>
            command === "set_titlebar_maximize_rect" &&
            (args as { rect?: { right?: number } }).rect?.right === 134,
        ).length;
      expect(callsFor134()).toBe(1);
      for (const delay of [200, 400, 600]) {
        await act(async () => {
          vi.advanceTimersByTime(delay);
        });
        await flushAnimationFrame();
      }
      expect(callsFor134()).toBe(4);
    } finally {
      vi.useRealTimers();
    }
  });

  it("#481 评审：有效缩放事件会取消已排队的缩放重试，不残留脏缓存", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    render(<TitleBar />);
    const maximize = screen.getByRole("button", { name: "最大化" });
    stubMaximizeRect(maximize);
    window.dispatchEvent(new Event("resize"));
    await waitFor(() => {
      expect(lastMaximizeRectCall()).toEqual({
        rect: { left: 100, top: 8, right: 132, bottom: 36 },
      });
    });
    await waitFor(() => expect(h.onScaleChanged).toHaveBeenCalledTimes(1));
    const callsBefore = h.scaleFactor.mock.calls.length;

    h.scaleFactor.mockRejectedValueOnce(new Error("scale fail"));
    act(() => {
      h.scaleHandler?.({ payload: {} as { scaleFactor: number } });
    });
    await waitFor(() => expect(h.scaleFactor).toHaveBeenCalledTimes(callsBefore + 1));

    // 重试定时器尚未触发时收到有效缩放载荷：立即取消排队重试
    act(() => {
      h.scaleHandler?.({ payload: { scaleFactor: 2 } });
    });
    await waitFor(() => {
      expect(lastMaximizeRectCall()).toEqual({
        rect: { left: 200, top: 16, right: 264, bottom: 72 },
      });
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 260));
    });
    expect(h.scaleFactor).toHaveBeenCalledTimes(callsBefore + 1);
    expect(lastMaximizeRectCall()).toEqual({
      rect: { left: 200, top: 16, right: 264, bottom: 72 },
    });
    expect(consoleError).toHaveBeenCalled();
  });

  it("#481 评审：旧请求在 K1→K2→K1 折返后才失败也被请求代次忽略", async () => {
    let rejectFirst: ((reason?: unknown) => void) | undefined;
    h.invoke.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectFirst = reject;
        }),
    );
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    render(<TitleBar />);
    const maximize = screen.getByRole("button", { name: "最大化" });
    stubMaximizeRect(maximize, { left: 100, top: 8, right: 132, bottom: 36 });
    window.dispatchEvent(new Event("resize"));
    await waitFor(() =>
      expect(
        h.invoke.mock.calls.some(([command]) => command === "set_titlebar_maximize_rect"),
      ).toBe(true),
    );

    stubMaximizeRect(maximize, { left: 100, top: 8, right: 133, bottom: 36 });
    window.dispatchEvent(new Event("resize"));
    await waitFor(() => {
      expect(lastMaximizeRectCall()).toEqual({
        rect: { left: 100, top: 8, right: 133, bottom: 36 },
      });
    });
    stubMaximizeRect(maximize, { left: 100, top: 8, right: 132, bottom: 36 });
    window.dispatchEvent(new Event("resize"));
    await waitFor(() => {
      expect(lastMaximizeRectCall()).toEqual({
        rect: { left: 100, top: 8, right: 132, bottom: 36 },
      });
    });

    await act(async () => {
      rejectFirst?.(new Error("stale K1 failure"));
      await Promise.resolve();
    });
    expect(consoleError).not.toHaveBeenCalledWith(
      "Windows 标题栏命中区域同步失败:",
      expect.anything(),
    );
  });

  it("#481 评审：降级路径在途 scaleFactor 返回时若已有浮层打开，不得恢复原生命中窗口", async () => {
    let resolveScale: ((value: number) => void) | undefined;
    h.onScaleChanged.mockRejectedValueOnce(new Error("scale listener unavailable"));
    h.scaleFactor.mockImplementationOnce(
      () =>
        new Promise<number>((resolve) => {
          resolveScale = resolve;
        }),
    );
    vi.spyOn(document, "elementFromPoint").mockImplementation(() => {
      const covering = document.querySelector(".settings-backdrop");
      if (covering) return covering;
      return document.querySelectorAll("button.titlebar-btn")[1] ?? null;
    });
    render(<TitleBarOverlayHarness />);
    const maximize = screen.getByRole("button", { name: "最大化" });
    stubMaximizeRect(maximize);
    window.dispatchEvent(new Event("resize"));
    await waitFor(() => expect(h.scaleFactor).toHaveBeenCalledTimes(1));

    // scaleFactor 在途期间打开全屏模态
    fireEvent.click(screen.getByRole("button", { name: "open-settings" }));
    await waitFor(() => expect(lastMaximizeRectCall()).toEqual({ rect: null }));

    // 迟到的旧缩放结果由 token 作废，不得恢复原生命中窗口
    const scopeBefore = h.scaleFactor.mock.calls.length;
    await act(async () => {
      resolveScale?.(1);
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      await Promise.resolve();
    });
    expect(lastMaximizeRectCall()).toEqual({ rect: null });
    expect(h.scaleFactor.mock.calls.length).toBe(scopeBefore);

    // 关闭模态后恢复命中区域
    fireEvent.click(document.querySelector(".settings-backdrop")!);
    await waitFor(() => {
      expect(lastMaximizeRectCall()).toEqual({
        rect: { left: 100, top: 8, right: 132, bottom: 36 },
      });
    });
  });

  it("#481 评审：scaleFactor 连续失败按 3 次退避重试后停止", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    h.scaleFactor.mockRejectedValue(new Error("scale ipc down"));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      render(<TitleBar />);
      const maximize = screen.getByRole("button", { name: "最大化" });
      stubMaximizeRect(maximize);
      const flush = async () => {
        await act(async () => {
          await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
          await Promise.resolve();
          await Promise.resolve();
        });
      };
      window.dispatchEvent(new Event("resize"));
      await flush();
      expect(h.scaleFactor).toHaveBeenCalledTimes(1);
      for (const delay of [200, 400, 600]) {
        await act(async () => {
          vi.advanceTimersByTime(delay);
        });
        await flush();
      }
      expect(h.scaleFactor).toHaveBeenCalledTimes(4);
      await act(async () => {
        vi.advanceTimersByTime(2000);
      });
      await flush();
      expect(h.scaleFactor).toHaveBeenCalledTimes(4);
      expect(consoleError).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("#481 评审：连续缩放复用缓存缩放因子，不每帧重复查询 IPC；上报失败后同一矩形可重试", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    h.invoke.mockRejectedValueOnce(new Error("ipc down"));
    render(<TitleBar />);
    const maximize = screen.getByRole("button", { name: "最大化" });
    stubMaximizeRect(maximize);
    window.dispatchEvent(new Event("resize"));
    const rectCalls = () =>
      h.invoke.mock.calls.filter(([command]) => command === "set_titlebar_maximize_rect");
    await waitFor(() => expect(rectCalls().length).toBeGreaterThanOrEqual(1));
    await waitFor(() =>
      expect(consoleError).toHaveBeenCalledWith("Windows 标题栏命中区域同步失败:", expect.any(Error)),
    );

    // 第一次上报失败后会自动退避重试同一矩形（不被 lastPayloadKey 去重吞掉）
    const failedCount = rectCalls().length;
    await waitFor(() => expect(rectCalls().length).toBeGreaterThan(failedCount), {
      timeout: 1500,
    });
    expect(rectCalls()[rectCalls().length - 1][1]).toEqual({
      rect: { left: 100, top: 8, right: 132, bottom: 36 },
    });

    // 连续帧矩形变化：缩放因子已缓存，不再每帧触发 scaleFactor IPC
    const scaleCalls = h.scaleFactor.mock.calls.length;
    const consoleErrorAfter = consoleError.mock.calls.length;
    for (const right of [133, 134, 135]) {
      stubMaximizeRect(maximize, { left: 100, top: 8, right, bottom: 36 });
      window.dispatchEvent(new Event("resize"));
      await act(async () => {
        await new Promise((resolve) => requestAnimationFrame(resolve));
      });
    }
    await waitFor(() => {
      expect(rectCalls()[rectCalls().length - 1][1]).toEqual({
        rect: { left: 100, top: 8, right: 135, bottom: 36 },
      });
    });
    expect(consoleError.mock.calls.length).toBe(consoleErrorAfter);
    expect(h.scaleFactor.mock.calls.length).toBe(scaleCalls);
  });

  it("#481 原生命中窗口转发的悬停 / 按下状态映射为按钮的 is-hover / is-pressed 类", async () => {
    const { unmount } = render(<TitleBar />);
    await waitFor(() =>
      expect(h.windowListen).toHaveBeenCalledWith(
        "main",
        "titlebar-maximize-pointer",
        expect.any(Function),
      ),
    );
    // 评审解除条件：不得保留无 target 的全局 listen
    expect(h.listen).not.toHaveBeenCalled();
    const maximize = screen.getByRole("button", { name: "最大化" });
    expect(maximize).not.toHaveClass("is-hover");
    emitPointer("main", { hover: true, pressed: false });
    expect(maximize).toHaveClass("is-hover");
    expect(maximize).not.toHaveClass("is-pressed");
    emitPointer("main", { hover: true, pressed: true });
    expect(maximize).toHaveClass("is-pressed");
    emitPointer("main", { hover: false, pressed: false });
    expect(maximize).not.toHaveClass("is-hover");
    expect(maximize).not.toHaveClass("is-pressed");
    unmount();
    expect(h.unlistenEvent).toHaveBeenCalledTimes(1);
    expect(h.unlistenScale).toHaveBeenCalledTimes(1);
  });

  it("#481 评审：最大化按钮悬停 / 按下事件只作用于当前窗口，不串扰其它窗口", async () => {
    h.activeWindowLabel = "window-a";
    render(<TitleBar />);
    await waitFor(() =>
      expect(h.windowHandlers.get("window-a")?.has("titlebar-maximize-pointer")).toBe(true),
    );
    h.activeWindowLabel = "window-b";
    render(<TitleBar />);
    await waitFor(() =>
      expect(h.windowHandlers.get("window-b")?.has("titlebar-maximize-pointer")).toBe(true),
    );

    const buttons = screen.getAllByRole("button", { name: "最大化" });
    expect(buttons).toHaveLength(2);
    const [buttonA, buttonB] = buttons;

    emitPointer("window-a", { hover: true, pressed: true });
    expect(buttonA).toHaveClass("is-hover");
    expect(buttonA).toHaveClass("is-pressed");
    expect(buttonB).not.toHaveClass("is-hover");
    expect(buttonB).not.toHaveClass("is-pressed");

    emitPointer("window-b", { hover: true, pressed: false });
    expect(buttonA).toHaveClass("is-hover");
    expect(buttonA).toHaveClass("is-pressed");
    expect(buttonB).toHaveClass("is-hover");
    expect(buttonB).not.toHaveClass("is-pressed");

    expect(h.listen).not.toHaveBeenCalled();
  });

  it("#481 评审：全屏模态 / 下拉遮罩打开时清空原生命中区域，关闭后恢复且点击最大化不切换窗口", async () => {
    const hitTest = vi.spyOn(document, "elementFromPoint").mockImplementation(() => {
      const covering = document.querySelector(".settings-backdrop, .export-backdrop");
      if (covering) return covering;
      return document.querySelectorAll("button.titlebar-btn")[1] ?? null;
    });
    render(<TitleBarOverlayHarness />);
    const maximize = screen.getByRole("button", { name: "最大化" });
    stubMaximizeRect(maximize);
    window.dispatchEvent(new Event("resize"));
    await waitFor(() => {
      expect(lastMaximizeRectCall()).toEqual({
        rect: { left: 100, top: 8, right: 132, bottom: 36 },
      });
    });

    // 全屏模态（Settings 样式遮罩）打开：清空原生命中区域，点击最大化位置不得切换窗口
    fireEvent.click(screen.getByRole("button", { name: "open-settings" }));
    await waitFor(() => expect(lastMaximizeRectCall()).toEqual({ rect: null }));
    const settingsBackdrop = document.querySelector(".settings-backdrop")!;
    expect(settingsBackdrop).toHaveAttribute("data-titlebar-overlay", "");
    // 即使命中测试返回按钮本身，仅凭浮层标记也必须保持停用（不能只依赖 elementFromPoint）
    hitTest.mockImplementation(() => maximize);
    window.dispatchEvent(new Event("resize"));
    await flushAnimationFrame();
    await flushAnimationFrame();
    expect(lastMaximizeRectCall()).toEqual({ rect: null });
    hitTest.mockImplementation(() => {
      const covering = document.querySelector(".settings-backdrop, .export-backdrop");
      if (covering) return covering;
      return document.querySelectorAll("button.titlebar-btn")[1] ?? null;
    });
    fireEvent.click(maximize);
    expect(h.toggleMaximize).not.toHaveBeenCalled();

    // 关闭遮罩：恢复原生命中区域
    fireEvent.click(settingsBackdrop);
    await waitFor(() => {
      expect(lastMaximizeRectCall()).toEqual({
        rect: { left: 100, top: 8, right: 132, bottom: 36 },
      });
    });

    // 下拉浮层（Export 样式遮罩）打开：同样清空并拦截最大化点击
    fireEvent.click(screen.getByRole("button", { name: "open-dropdown" }));
    await waitFor(() => expect(lastMaximizeRectCall()).toEqual({ rect: null }));
    expect(document.querySelector(".export-backdrop")).toHaveAttribute(
      "data-titlebar-overlay",
      "",
    );
    fireEvent.click(maximize);
    expect(h.toggleMaximize).not.toHaveBeenCalled();

    // 关闭下拉遮罩后恢复；最大化按钮恢复正常工作
    fireEvent.click(document.querySelector(".export-backdrop")!);
    await waitFor(() => {
      expect(lastMaximizeRectCall()).toEqual({
        rect: { left: 100, top: 8, right: 132, bottom: 36 },
      });
    });
    fireEvent.click(maximize);
    await waitFor(() => expect(h.toggleMaximize).toHaveBeenCalledTimes(1));
  });

  it("#481 评审：浮层打开期间收到有效缩放事件，关闭后直接复用该缩放恢复", async () => {
    vi.spyOn(document, "elementFromPoint").mockImplementation(() => {
      const covering = document.querySelector(".settings-backdrop");
      if (covering) return covering;
      return document.querySelectorAll("button.titlebar-btn")[1] ?? null;
    });
    render(<TitleBarOverlayHarness />);
    const maximize = screen.getByRole("button", { name: "最大化" });
    stubMaximizeRect(maximize);
    window.dispatchEvent(new Event("resize"));
    await waitFor(() => {
      expect(lastMaximizeRectCall()).toEqual({
        rect: { left: 100, top: 8, right: 132, bottom: 36 },
      });
    });
    await waitFor(() => expect(h.onScaleChanged).toHaveBeenCalledTimes(1));
    const scaleCallsBefore = h.scaleFactor.mock.calls.length;

    fireEvent.click(screen.getByRole("button", { name: "open-settings" }));
    await waitFor(() => expect(lastMaximizeRectCall()).toEqual({ rect: null }));
    act(() => {
      h.scaleHandler?.({ payload: { scaleFactor: 2 } });
    });
    fireEvent.click(document.querySelector(".settings-backdrop")!);
    await waitFor(() => {
      expect(lastMaximizeRectCall()).toEqual({
        rect: { left: 200, top: 16, right: 264, bottom: 72 },
      });
    });
    expect(h.scaleFactor.mock.calls.length).toBe(scaleCallsBefore);
  });

  it("#481 评审：卸载后迟到的缩放事件不再发起 scaleFactor IPC", async () => {
    const { unmount } = render(<TitleBar />);
    await waitFor(() => expect(h.onScaleChanged).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(h.scaleHandler).not.toBeNull());
    unmount();
    const scaleCallsBefore = h.scaleFactor.mock.calls.length;
    act(() => {
      h.scaleHandler?.({ payload: {} as { scaleFactor: number } });
      h.scaleHandler?.({ payload: { scaleFactor: 2 } });
    });
    expect(h.scaleFactor.mock.calls.length).toBe(scaleCallsBefore);
  });

  it("#481 评审：无遮罩的右键菜单打开期间同样停用原生命中区域，且点击最大化在按压期间不被原生窗口吞掉", async () => {
    vi.spyOn(document, "elementFromPoint").mockImplementation(
      () => document.querySelectorAll("button.titlebar-btn")[1] ?? null,
    );
    render(<TitleBarOverlayHarness />);
    const maximize = screen.getByRole("button", { name: "最大化" });
    stubMaximizeRect(maximize);
    window.dispatchEvent(new Event("resize"));
    await waitFor(() => {
      expect(lastMaximizeRectCall()).toEqual({
        rect: { left: 100, top: 8, right: 132, bottom: 36 },
      });
    });

    fireEvent.click(screen.getByRole("button", { name: "open-menu" }));
    await waitFor(() => expect(lastMaximizeRectCall()).toEqual({ rect: null }));

    // 按下最大化按钮：菜单在 mousedown 阶段关闭，但按压期间不得提前恢复原生命中窗口
    fireEvent.pointerDown(maximize);
    fireEvent.mouseDown(maximize);
    await flushAnimationFrame();
    await flushAnimationFrame();
    expect(lastMaximizeRectCall()).toEqual({ rect: null });

    // 抬起并触发 click：最大化动作正常执行，随后再恢复原生命中区域
    fireEvent.pointerUp(maximize);
    fireEvent.mouseUp(maximize);
    fireEvent.click(maximize);
    await waitFor(() => expect(h.toggleMaximize).toHaveBeenCalledTimes(1));
    await waitFor(() => {
      expect(lastMaximizeRectCall()).toEqual({
        rect: { left: 100, top: 8, right: 132, bottom: 36 },
      });
    });
  });

  it("#481 Linux 不触发 Windows 原生 IPC 与事件监听", async () => {
    setUserAgent(LINUX_UA);
    render(<TitleBar />);
    await waitFor(() => expect(h.isMaximized).toHaveBeenCalled());
    expect(h.invoke).not.toHaveBeenCalled();
    expect(h.listen).not.toHaveBeenCalled();
    expect(h.windowListen).not.toHaveBeenCalled();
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
