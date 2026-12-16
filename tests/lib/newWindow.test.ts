// 多窗口工具函数测试
// 覆盖 getNewWindowFilePath 的 URL 查询参数解析

import { describe, it, expect, beforeEach, vi } from "vitest";
const { isTauriMock, windowCreateMock, windowEventHandlers } = vi.hoisted(() => ({
  isTauriMock: vi.fn(() => true),
  windowCreateMock: vi.fn(),
  windowEventHandlers: new Map<string, (event: { payload: unknown }) => void>(),
}));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: isTauriMock }));
vi.mock("@tauri-apps/api/webviewWindow", () => ({
  WebviewWindow: class {
    constructor(label: string, options: unknown) {
      windowCreateMock(label, options);
    }
    once(event: string, handler: (event: { payload: unknown }) => void) {
      windowEventHandlers.set(event, handler);
      return Promise.resolve(vi.fn());
    }
  },
}));

import {
  getNewWindowFilePath,
  NEW_WINDOW_FILE_KEY,
  openInNewWindow,
} from "../../src/lib/newWindow";

beforeEach(() => {
  // 每个用例重置 URL
  window.history.replaceState({}, "", "/");
  isTauriMock.mockReturnValue(true);
  windowCreateMock.mockReset();
  windowEventHandlers.clear();
});

async function finishWindowCreation(
  request: Promise<boolean>,
  event: "tauri://created" | "tauri://error",
  payload?: unknown,
) {
  await vi.waitFor(() => expect(windowEventHandlers.has(event)).toBe(true));
  windowEventHandlers.get(event)?.({ payload });
  return request;
}

describe("openInNewWindow", () => {
  it("encodes the file path and creates a uniquely labelled desktop window", async () => {
    vi.spyOn(Date, "now").mockReturnValue(1_700_000_000_000);
    vi.spyOn(Math, "random").mockReturnValue(0.123456789);
    const path = "C:\\用户\\notes & drafts\\read me.md";

    const request = openInNewWindow(path);
    await expect(finishWindowCreation(request, "tauri://created")).resolves.toBe(true);
    expect(windowCreateMock).toHaveBeenCalledTimes(1);
    const [label, options] = windowCreateMock.mock.calls[0];
    expect(label).toMatch(/^inkling-1700000000000-[a-z0-9]{6}$/);
    expect(options).toMatchObject({
      url: `${window.location.origin}/?${NEW_WINDOW_FILE_KEY}=${encodeURIComponent(path)}`,
      title: "read me.md",
      width: 1200,
      height: 800,
    });
  });

  it("Windows 上派生窗口使用无边框窗口 + 前端自绘标题栏（shadow 保留边缘缩放）", async () => {
    const ua = vi.spyOn(window.navigator, "userAgent", "get").mockReturnValue(
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Edg/131.0.0.0",
    );
    try {
      const request = openInNewWindow("/docs/a.md");
      await expect(finishWindowCreation(request, "tauri://created")).resolves.toBe(true);
      const [, options] = windowCreateMock.mock.calls[0];
      expect(options).toMatchObject({ decorations: false, shadow: true });
    } finally {
      ua.mockRestore();
    }
  });

  it("Linux 上派生窗口同样使用无边框窗口（不复用 shadow）", async () => {
    const ua = vi.spyOn(window.navigator, "userAgent", "get").mockReturnValue(
      "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36",
    );
    try {
      const request = openInNewWindow("/docs/a.md");
      await expect(finishWindowCreation(request, "tauri://created")).resolves.toBe(true);
      const [, options] = windowCreateMock.mock.calls[0] as [string, Record<string, unknown>];
      expect(options).toMatchObject({ decorations: false });
      expect(options).not.toHaveProperty("shadow");
    } finally {
      ua.mockRestore();
    }
  });

  it("macOS 等非 Windows / Linux 平台派生窗口保留系统原生窗口装饰", async () => {
    const ua = vi.spyOn(window.navigator, "userAgent", "get").mockReturnValue(
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15",
    );
    try {
      const request = openInNewWindow("/docs/a.md");
      await expect(finishWindowCreation(request, "tauri://created")).resolves.toBe(true);
      const [, options] = windowCreateMock.mock.calls[0] as [string, Record<string, unknown>];
      expect(options).not.toHaveProperty("decorations");
      expect(options).not.toHaveProperty("shadow");
    } finally {
      ua.mockRestore();
    }
  });

  it("uses a different label for successive windows", async () => {
    vi.spyOn(Date, "now").mockReturnValue(42);
    vi.spyOn(Math, "random").mockReturnValueOnce(0.1).mockReturnValueOnce(0.2);
    const first = openInNewWindow("/docs/a.md");
    await finishWindowCreation(first, "tauri://created");
    windowEventHandlers.clear();
    const second = openInNewWindow("/docs/b.md");
    await finishWindowCreation(second, "tauri://created");
    expect(windowCreateMock.mock.calls[0][0]).not.toBe(windowCreateMock.mock.calls[1][0]);
  });

  it("returns false when Tauri emits an asynchronous creation error", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const request = openInNewWindow("/docs/a.md");
    await expect(finishWindowCreation(request, "tauri://error", "duplicate label"))
      .resolves.toBe(false);
  });

  it("does not load desktop window APIs in browser mode", async () => {
    isTauriMock.mockReturnValue(false);
    await expect(openInNewWindow("/docs/a.md")).resolves.toBe(false);
    expect(windowCreateMock).not.toHaveBeenCalled();
  });
});

describe("getNewWindowFilePath", () => {
  it("无查询参数返回 null", () => {
    window.history.replaceState({}, "", "/");
    expect(getNewWindowFilePath()).toBeNull();
  });

  it("有 inklingFile 参数返回解码后的路径", () => {
    const path = "/home/user/docs/readme.md";
    window.history.replaceState({}, "", `/?${NEW_WINDOW_FILE_KEY}=${encodeURIComponent(path)}`);
    expect(getNewWindowFilePath()).toBe(path);
  });

  it("Windows 路径正确解码", () => {
    const path = "C:\\Users\\test\\doc.md";
    window.history.replaceState({}, "", `/?${NEW_WINDOW_FILE_KEY}=${encodeURIComponent(path)}`);
    expect(getNewWindowFilePath()).toBe(path);
  });

  it("含中文的路径正确解码", () => {
    const path = "/用户/文档/笔记.md";
    window.history.replaceState({}, "", `/?${NEW_WINDOW_FILE_KEY}=${encodeURIComponent(path)}`);
    expect(getNewWindowFilePath()).toBe(path);
  });

  it("文件名中的字面百分号序列只解码一次", () => {
    const path = "C:\\docs\\100%20-ready-%E4.md";
    window.history.replaceState({}, "", `/?${NEW_WINDOW_FILE_KEY}=${encodeURIComponent(path)}`);
    expect(getNewWindowFilePath()).toBe(path);
  });

  it("空值参数返回 null", () => {
    window.history.replaceState({}, "", `/?${NEW_WINDOW_FILE_KEY}=`);
    expect(getNewWindowFilePath()).toBeNull();
  });

  it("其他参数存在时不干扰", () => {
    const path = "/docs/test.md";
    window.history.replaceState(
      {},
      "",
      `/?foo=bar&${NEW_WINDOW_FILE_KEY}=${encodeURIComponent(path)}&baz=1`,
    );
    expect(getNewWindowFilePath()).toBe(path);
  });

  it("URL 异常时返回 null", () => {
    // mock URLSearchParams 抛错
    const original = window.URLSearchParams;
    vi.stubGlobal("URLSearchParams", class {
      constructor() {
        throw new Error("mock error");
      }
    });
    expect(getNewWindowFilePath()).toBeNull();
    vi.stubGlobal("URLSearchParams", original);
  });
});
