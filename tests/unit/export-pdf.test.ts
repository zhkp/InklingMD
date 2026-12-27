// #495 桌面端 PDF 导出（当前 WebView 打印）与浏览器弹窗回退的单元测试。
//
// 证据口径：
// - 桌面分支必须**不调用 window.open**，并在图片解码完成后才触发 window.print；
// - 打印副本在打印时挂在文档里（与独立导出同构的三层结构），afterprint 后才移除；
// - 浏览器弹窗被拦截时给出真实归因与可执行回退（在当前窗口打印），不弹原生 alert。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { editorViewCtx } from "@milkdown/kit/core";
import { Schema } from "@milkdown/kit/prose/model";

const { isTauriMock, showMessageMock, collectDocCssMock, exportThemeActual } = vi.hoisted(() => ({
  isTauriMock: vi.fn(() => false),
  showMessageMock: vi.fn().mockResolvedValue(undefined),
  collectDocCssMock: vi.fn(),
  exportThemeActual: { collectDocumentCss: null as null | ((...args: any[]) => Promise<any>) },
}));

vi.mock("@tauri-apps/api/core", () => ({
  isTauri: isTauriMock,
  invoke: vi.fn(),
  convertFileSrc: (p: string) => p,
}));
vi.mock("../../src/lib/dialogs", () => ({ showMessage: showMessageMock }));
vi.mock("../../src/lib/exportTheme", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/lib/exportTheme")>();
  exportThemeActual.collectDocumentCss = actual.collectDocumentCss;
  return {
    ...actual,
    collectDocumentCss: (...args: Parameters<typeof actual.collectDocumentCss>) =>
      collectDocCssMock(...args),
  };
});

import { exportPDF } from "../../src/lib/exporter";
import { ExportFeedbackDialog } from "../../src/components/Export/ExportFeedbackDialog";
import { mountPrintRoot } from "../../src/lib/exportPrint";
import { PDF_ERROR_CODES } from "../../src/lib/pdfErrors";
import { useExportFeedback } from "../../src/store/exportFeedback";
import { useWorkspace } from "../../src/store/workspace";

const PRINT_ROOT_ID = "inkling-print-root";
const PRINT_STYLE_ID = "inkling-print-style";

function bodyNode(html: string): HTMLElement {
  const el = document.createElement("div");
  el.innerHTML = html;
  return el;
}

const schema = new Schema({
  nodes: {
    doc: { content: "block+" },
    paragraph: { group: "block", content: "inline*" },
    text: { group: "inline" },
  },
});

function editorWith(html: string): any {
  const dom = document.createElement("div");
  dom.className = "ProseMirror";
  dom.setAttribute("contenteditable", "true");
  dom.innerHTML = html;
  const view = {
    dom,
    state: {
      doc: schema.node("doc", null, [schema.node("paragraph", null, [schema.text("Body")])]),
    },
    nodeDOM: () => null,
  };
  return {
    action: (fn: (ctx: any) => unknown) =>
      fn({ get: (key: any) => (key === editorViewCtx ? view : null) }),
  };
}

async function waitUntil(cond: () => boolean, timeoutMs = 1500): Promise<void> {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > timeoutMs) throw new Error(`waitUntil 超时: ${cond.toString()} state=${JSON.stringify(useExportFeedback.getState().pdf)}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

const originalDescriptors = new Map<string, PropertyDescriptor | undefined>();
function overrideWindow(name: string, value: unknown): void {
  if (!originalDescriptors.has(name)) {
    originalDescriptors.set(name, Object.getOwnPropertyDescriptor(window, name));
  }
  Object.defineProperty(window, name, { configurable: true, writable: true, value });
}

const decodeMock = vi.fn().mockResolvedValue(undefined);
const originalImg = {
  complete: Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "complete"),
  naturalWidth: Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "naturalWidth"),
  decode: Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "decode"),
};

function makePopup(options: { withDocumentElement?: boolean } = {}) {
  const listeners = new Map<string, Set<EventListener>>();
  const styleValues = new Map<string, string>();
  const style = {
    setProperty: vi.fn((name: string, value: string) => {
      styleValues.set(name, value);
    }),
  };
  const doc = {
    readyState: "complete",
    open: vi.fn(),
    write: vi.fn(),
    close: vi.fn(),
    querySelectorAll: vi.fn(() => []),
    documentElement:
      options.withDocumentElement === false ? undefined : ({ style } as unknown as HTMLElement),
  };
  const dispatch = (type: string) => {
    for (const fn of [...(listeners.get(type) ?? [])]) fn({ type } as Event);
  };
  const popup: any = {
    closed: false,
    document: doc,
    addEventListener: vi.fn((type: string, fn: EventListener) => {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(fn);
    }),
    removeEventListener: vi.fn((type: string, fn: EventListener) => {
      listeners.get(type)?.delete(fn);
    }),
    focus: vi.fn(),
    print: vi.fn(),
    close: vi.fn(() => {
      popup.closed = true;
      dispatch("pagehide");
    }),
  };
  return { popup, doc, dispatch, style, styleValues };
}

beforeEach(() => {
  useExportFeedback.getState().dismissPdf();
  isTauriMock.mockReturnValue(false);
  showMessageMock.mockReset();
  collectDocCssMock.mockReset();
  collectDocCssMock.mockImplementation((...args: any[]) =>
    exportThemeActual.collectDocumentCss!(...args),
  );
  decodeMock.mockReset().mockResolvedValue(undefined);
  useWorkspace.setState({ currentFile: "/notes/报告.md", currentContent: "# 报告" });
  document.documentElement.setAttribute("data-theme", "light");
  document.documentElement.removeAttribute("data-theme-id");
  document.documentElement.removeAttribute("data-content-spacing");
  // happy-dom 不解码图片：模拟「图片加载完成且可解码」，让 waitForImages 立即结算
  Object.defineProperty(HTMLImageElement.prototype, "complete", {
    configurable: true,
    get: () => true,
  });
  Object.defineProperty(HTMLImageElement.prototype, "naturalWidth", {
    configurable: true,
    get: () => 12,
  });
  Object.defineProperty(HTMLImageElement.prototype, "decode", {
    configurable: true,
    writable: true,
    value: decodeMock,
  });
  vi.stubGlobal(
    "requestAnimationFrame",
    function (this: unknown, cb: FrameRequestCallback) {
      // 浏览器/WebView2 的 rAF 是 Window 方法：脱离 receiver 调用会抛 Illegal invocation
      if (this !== globalThis) throw new TypeError("Illegal invocation");
      cb(0);
      return 0;
    },
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  for (const [name, descriptor] of originalDescriptors) {
    if (descriptor) Object.defineProperty(window, name, descriptor);
    else delete (window as unknown as Record<string, unknown>)[name];
  }
  originalDescriptors.clear();
  for (const [key, descriptor] of Object.entries(originalImg)) {
    if (descriptor) Object.defineProperty(HTMLImageElement.prototype, key, descriptor);
    else delete (HTMLImageElement.prototype as unknown as Record<string, unknown>)[key];
  }
});

describe("#495 PDF 导出：桌面端当前 WebView 打印", () => {
  it("不调用 window.open；图片就绪后触发 window.print；打印副本与独立文档同构；afterprint 后清理并完成", async () => {
    isTauriMock.mockReturnValue(true);
    const openMock = vi.fn(() => null);
    overrideWindow("open", openMock);
    let probe: Record<string, unknown> | null = null;
    const printMock = vi.fn(() => {
      const root = document.getElementById(PRINT_ROOT_ID);
      const style = document.getElementById(PRINT_STYLE_ID);
      probe = {
        rootConnected: root?.isConnected,
        inlineDisplay: root?.style.display,
        styleMedia: style?.getAttribute("media"),
        styleText: style?.textContent ?? "",
        theme: root?.getAttribute("data-theme"),
        themeId: root?.getAttribute("data-theme-id"),
        spacing: root?.getAttribute("data-content-spacing"),
        h1: root?.querySelector("h1")?.textContent,
        structure: Boolean(root?.querySelector(".editor-scroll > .milkdown h1")),
        chrome: [
          "[contenteditable]",
          ".cm-gutters",
          ".code-block-toolbar",
          ".mermaid-toolbar",
        ].map((sel) => root?.querySelectorAll(sel).length ?? -1),
        imgs: Array.from(root?.querySelectorAll("img") ?? []).map(
          (img) => img.complete && img.naturalWidth > 0,
        ),
        decodeCalls: decodeMock.mock.calls.length,
        phaseAtPrint: useExportFeedback.getState().pdf.phase,
      };
    });
    overrideWindow("print", printMock);

    document.documentElement.setAttribute("data-theme", "dark");
    document.documentElement.setAttribute("data-theme-id", "builtin:ink");
    document.documentElement.setAttribute("data-content-spacing", "relaxed");

    // decode 用可控 Promise 卡住：证明 print 必须等解码完成，而不是只调用了 decode()
    let releaseDecode: () => void = () => {};
    const decodeGate = new Promise<void>((resolve) => {
      releaseDecode = resolve;
    });
    decodeMock.mockImplementation(() => decodeGate);

    const pending = exportPDF(() =>
      editorWith(
        '<h1>标题</h1><p contenteditable="true">正文</p><img src="data:image/png;base64,AAAA" alt="图">',
      ),
    );
    await waitUntil(() => decodeMock.mock.calls.length > 0);
    expect(printMock, "图片解码完成前不得触发打印").not.toHaveBeenCalled();
    expect(useExportFeedback.getState().pdf.phase).toBe("waiting-assets");
    releaseDecode();
    await vi.waitFor(() => expect(printMock).toHaveBeenCalledTimes(1));

    expect(openMock, "桌面端不得依赖 window.open").not.toHaveBeenCalled();
    expect(probe).toMatchObject({
      rootConnected: true,
      inlineDisplay: "none",
      styleMedia: "print",
      theme: "dark",
      themeId: "builtin:ink",
      spacing: "relaxed",
      h1: "标题",
      structure: true,
      phaseAtPrint: "printing",
    });
    expect(probe!.styleText as string).toContain("@media print");
    expect(probe!.styleText as string).toContain(`body > :not(#${PRINT_ROOT_ID})`);
    expect(probe!.styleText as string).toContain("overflow: visible");
    expect(probe!.chrome).toEqual([0, 0, 0, 0]);
    expect(probe!.imgs).toEqual([true]);
    expect(probe!.decodeCalls, "打印前必须等待图片 decode").toBeGreaterThan(0);
    expect(showMessageMock, "PDF 流程不再弹原生白框").not.toHaveBeenCalled();
    expect(useExportFeedback.getState().pdf.phase).toBe("printing");

    window.dispatchEvent(new Event("afterprint"));
    await pending;

    expect(useExportFeedback.getState().pdf.phase).toBe("done");
    expect(document.getElementById(PRINT_ROOT_ID)).toBeNull();
    expect(document.getElementById(PRINT_STYLE_ID)).toBeNull();
  });

  it("requestAnimationFrame 以 window 作为 receiver 调用（避免 Illegal invocation）", async () => {
    isTauriMock.mockReturnValue(true);
    overrideWindow("open", vi.fn(() => null));
    const printMock = vi.fn();
    overrideWindow("print", printMock);
    let receiver: unknown = null;
    vi.stubGlobal(
      "requestAnimationFrame",
      function (this: unknown, cb: FrameRequestCallback) {
        receiver = this;
        if (this !== globalThis) throw new TypeError("Illegal invocation");
        cb(0);
        return 0;
      },
    );

    const pending = exportPDF(() => editorWith("<h1>标题</h1>"));
    await waitUntil(() => printMock.mock.calls.length === 1);
    expect(receiver).toBe(globalThis);
    window.dispatchEvent(new Event("afterprint"));
    await pending;
    expect(useExportFeedback.getState().pdf.phase).toBe("done");
  });

  it("preparing 阶段取消：丢弃结果、不触发 print、清理副本且不进入 done/error", async () => {
    isTauriMock.mockReturnValue(true);
    overrideWindow("open", vi.fn(() => null));
    const printMock = vi.fn();
    overrideWindow("print", printMock);

    const pending = exportPDF(() => editorWith("<h1>标题</h1>"));
    expect(useExportFeedback.getState().pdf.phase).toBe("preparing");
    const cancel = useExportFeedback.getState().pdf.actions.cancel;
    expect(cancel).toBeTypeOf("function");
    cancel?.();
    useExportFeedback.getState().dismissPdf();
    await pending;

    expect(printMock).not.toHaveBeenCalled();
    expect(document.getElementById(PRINT_ROOT_ID)).toBeNull();
    expect(document.getElementById(PRINT_STYLE_ID)).toBeNull();
    expect(useExportFeedback.getState().pdf.phase).toBe("idle");
  });

  it("waiting-assets 阶段取消：立即清理打印副本，不触发 print，取消后保持 idle", async () => {
    isTauriMock.mockReturnValue(true);
    overrideWindow("open", vi.fn(() => null));
    const printMock = vi.fn();
    overrideWindow("print", printMock);
    let releaseDecode: () => void = () => {};
    const decodeGate = new Promise<void>((resolve) => {
      releaseDecode = resolve;
    });
    decodeMock.mockImplementation(() => decodeGate);

    const pending = exportPDF(() =>
      editorWith('<h1>标题</h1><img src="data:image/png;base64,AAAA">'),
    );
    await waitUntil(() => decodeMock.mock.calls.length > 0);
    expect(useExportFeedback.getState().pdf.phase).toBe("waiting-assets");
    expect(document.getElementById(PRINT_ROOT_ID)).not.toBeNull();

    useExportFeedback.getState().pdf.actions.cancel?.();
    expect(document.getElementById(PRINT_ROOT_ID), "取消应立即移除打印副本").toBeNull();
    expect(document.getElementById(PRINT_STYLE_ID)).toBeNull();
    useExportFeedback.getState().dismissPdf();
    releaseDecode();
    await pending;

    expect(printMock).not.toHaveBeenCalled();
    expect(useExportFeedback.getState().pdf.phase).toBe("idle");
  });

  it("afterprint 无法区分取消/保存：完成态文案为中性表述，不声称已完成/已保存", async () => {
    isTauriMock.mockReturnValue(true);
    overrideWindow("open", vi.fn(() => null));
    const printMock = vi.fn();
    overrideWindow("print", printMock);

    const pending = exportPDF(() => editorWith("<h1>标题</h1>"));
    await waitUntil(() => printMock.mock.calls.length === 1);
    window.dispatchEvent(new Event("afterprint"));
    await pending;
    expect(useExportFeedback.getState().pdf.phase).toBe("done");

    render(createElement(ExportFeedbackDialog));
    expect(screen.getByRole("heading", { level: 3 }).textContent).toBe("打印面板已关闭");
    const dialog = document.querySelector(".export-feedback-dialog")!;
    expect(dialog.textContent).toContain("若取消了打印，可重新导出");
    expect(dialog.textContent).not.toContain("已完成");
    expect(dialog.textContent).not.toContain("已保存");
  });

  it("打印后环境不派发 afterprint：提供取消通道，取消即清理打印副本并结束等待", async () => {
    isTauriMock.mockReturnValue(true);
    overrideWindow("open", vi.fn(() => null));
    const printMock = vi.fn();
    overrideWindow("print", printMock);

    const pending = exportPDF(() => editorWith("<h1>标题</h1>"));
    await waitUntil(() => printMock.mock.calls.length === 1);
    expect(useExportFeedback.getState().pdf.phase).toBe("printing");
    expect(useExportFeedback.getState().pdf.actions.cancel).toBeTypeOf("function");
    expect(document.getElementById(PRINT_ROOT_ID)).not.toBeNull();

    useExportFeedback.getState().pdf.actions.cancel?.();
    await pending;
    expect(document.getElementById(PRINT_ROOT_ID)).toBeNull();
    expect(document.getElementById(PRINT_STYLE_ID)).toBeNull();
    // exporter 级取消只结束等待/清理副本，不改 store（回 idle 由组件 dismiss 负责）；
    // 取消不是完成：不得在取消后又被迟到的 afterprint 标成 done
    window.dispatchEvent(new Event("afterprint"));
    expect(useExportFeedback.getState().pdf.phase).toBe("printing");
  });

  it("window.print 抛错：清理副本并进入真实错误态（可重试），不误报弹窗拦截", async () => {
    isTauriMock.mockReturnValue(true);
    const openMock = vi.fn(() => null);
    overrideWindow("open", openMock);
    overrideWindow(
      "print",
      vi.fn(() => {
        throw new Error("printer offline");
      }),
    );

    await exportPDF(() => editorWith("<h1>标题</h1><p>正文</p>"));

    const { pdf } = useExportFeedback.getState();
    expect(pdf.phase).toBe("error");
    expect(pdf.error?.code).toBe(PDF_ERROR_CODES.printFailed);
    expect(pdf.error?.detail).toContain("printer offline");
    expect(pdf.actions.retry).toBeTypeOf("function");
    expect(pdf.error?.message ?? "").not.toContain("弹窗拦截设置");
    expect(openMock).not.toHaveBeenCalled();
    expect(document.getElementById(PRINT_ROOT_ID)).toBeNull();
    expect(document.getElementById(PRINT_STYLE_ID)).toBeNull();
    expect(showMessageMock).not.toHaveBeenCalled();
  });

  it("当前环境缺少 print 接口：给出 PDF_PRINT_UNAVAILABLE 而非静默", async () => {
    isTauriMock.mockReturnValue(true);
    overrideWindow("open", vi.fn(() => null));
    overrideWindow("print", undefined);

    await exportPDF(() => editorWith("<h1>标题</h1>"));

    const { pdf } = useExportFeedback.getState();
    expect(pdf.phase).toBe("error");
    expect(pdf.error?.code).toBe(PDF_ERROR_CODES.printUnavailable);
    expect(document.getElementById(PRINT_ROOT_ID)).toBeNull();
  });

  it("整理版式阶段抛错：归因为 PDF_EXPORT_FAILED（可重试），不触发打印", async () => {
    isTauriMock.mockReturnValue(true);
    overrideWindow("open", vi.fn(() => null));
    const printMock = vi.fn();
    overrideWindow("print", printMock);
    const brokenEditor = {
      action: () => {
        throw new Error("snapshot exploded");
      },
    };

    await exportPDF(() => brokenEditor as never);

    const { pdf } = useExportFeedback.getState();
    expect(pdf.phase).toBe("error");
    expect(pdf.error?.code).toBe(PDF_ERROR_CODES.prepareFailed);
    expect(pdf.error?.detail).toContain("snapshot exploded");
    expect(pdf.actions.retry).toBeTypeOf("function");
    expect(printMock).not.toHaveBeenCalled();
    expect(showMessageMock).not.toHaveBeenCalled();
  });

  it("没有编辑器实例：错误态为 PDF_EMPTY_CONTENT，不调用打印", async () => {
    isTauriMock.mockReturnValue(true);
    const printMock = vi.fn();
    overrideWindow("print", printMock);
    await exportPDF(() => undefined);
    const { pdf } = useExportFeedback.getState();
    expect(pdf.phase).toBe("error");
    expect(pdf.error?.code).toBe(PDF_ERROR_CODES.emptyContent);
    expect(printMock).not.toHaveBeenCalled();
  });
});

describe("#495 PDF 导出：浏览器独立打印窗口与回退", () => {
  it("弹窗被拦截：错误归因准确、给出可执行提示，回退「在当前窗口打印」可完成导出", async () => {
    isTauriMock.mockReturnValue(false);
    const openMock = vi.fn(() => null);
    overrideWindow("open", openMock);
    const printMock = vi.fn();
    overrideWindow("print", printMock);

    await exportPDF(() =>
      editorWith('<h1>标题</h1><p contenteditable="true">正文</p><img src="data:image/png;base64,AAAA">'),
    );

    let pdf = useExportFeedback.getState().pdf;
    expect(pdf.phase).toBe("error");
    expect(pdf.error?.code).toBe(PDF_ERROR_CODES.popupBlocked);
    expect(pdf.error?.title).toContain("浏览器拦截");
    expect(pdf.error?.hints?.length ?? 0).toBeGreaterThan(0);
    expect(pdf.error?.detail).toContain('window.open("", "_blank")');
    expect(pdf.actions.fallback?.label).toBe("在当前窗口打印");
    expect(pdf.actions.retry).toBeTypeOf("function");
    expect(showMessageMock).not.toHaveBeenCalled();
    expect(printMock).not.toHaveBeenCalled();

    pdf.actions.fallback!.run();
    await waitUntil(() => printMock.mock.calls.length === 1);
    expect(useExportFeedback.getState().pdf.phase).toBe("printing");
    const root = document.getElementById(PRINT_ROOT_ID)!;
    expect(root.querySelector("h1")?.textContent).toBe("标题");
    expect(root.querySelector("[contenteditable]")).toBeNull();
    expect(root.querySelector("img")?.getAttribute("src")).toBe("data:image/png;base64,AAAA");

    window.dispatchEvent(new Event("afterprint"));
    await waitUntil(() => useExportFeedback.getState().pdf.phase === "done");
    expect(document.getElementById(PRINT_ROOT_ID)).toBeNull();
  });

  it("打印窗口在准备内容时被用户关闭：归因为 PDF_POPUP_CLOSED（不是弹窗拦截），仍可回退当前窗口", async () => {
    isTauriMock.mockReturnValue(false);
    const fake = makePopup();
    overrideWindow("open", vi.fn(() => fake.popup));
    overrideWindow("print", vi.fn());

    await exportPDF(() => {
      // 准备阶段用户手动关掉独立打印窗口
      fake.popup.closed = true;
      return editorWith("<h1>标题</h1>");
    });

    const { pdf } = useExportFeedback.getState();
    expect(pdf.phase).toBe("error");
    expect(pdf.error?.code).toBe(PDF_ERROR_CODES.popupClosed);
    expect(pdf.error?.title).toBe("打印窗口已关闭");
    expect(pdf.actions.fallback?.label).toBe("在当前窗口打印");
    expect(pdf.actions.retry).toBeTypeOf("function");
    expect(showMessageMock).not.toHaveBeenCalled();
  });

  it("打印窗口在文档 load 前被关闭：PDF_POPUP_CLOSED 且不触发 print（不再无限等 load）", async () => {
    isTauriMock.mockReturnValue(false);
    const fake = makePopup();
    fake.doc.readyState = "loading";
    overrideWindow("open", vi.fn(() => fake.popup));
    overrideWindow("print", vi.fn());

    const pending = exportPDF(() => editorWith("<h1>标题</h1>"));
    await waitUntil(() => fake.doc.write.mock.calls.length === 2);
    fake.popup.closed = true;
    await pending;

    const { pdf } = useExportFeedback.getState();
    expect(pdf.phase).toBe("error");
    expect(pdf.error?.code).toBe(PDF_ERROR_CODES.popupClosed);
    expect(fake.popup.print).not.toHaveBeenCalled();
  });

  it("弹窗 print 抛错：归因为 PDF_PRINT_FAILED（不是写入失败），并关闭孤立打印窗口", async () => {
    isTauriMock.mockReturnValue(false);
    const fake = makePopup();
    fake.popup.print.mockImplementation(() => {
      throw new Error("print blocked");
    });
    overrideWindow("open", vi.fn(() => fake.popup));

    await exportPDF(() => editorWith("<h1>标题</h1>"));

    const { pdf } = useExportFeedback.getState();
    expect(pdf.phase).toBe("error");
    expect(pdf.error?.code).toBe(PDF_ERROR_CODES.printFailed);
    expect(pdf.error?.detail).toContain("print blocked");
    expect(pdf.error?.title).not.toContain("写入");
    expect(fake.popup.close).toHaveBeenCalled();
    expect(pdf.actions.fallback?.label).toBe("在当前窗口打印");
  });

  it("window.open 抛异常：保留真实异常详情（PDF_POPUP_OPEN_FAILED），不误报为返回 null", async () => {
    isTauriMock.mockReturnValue(false);
    overrideWindow(
      "open",
      vi.fn(() => {
        throw new Error("SecurityError: blocked by policy");
      }),
    );

    await exportPDF(() => editorWith("<h1>标题</h1>"));

    const { pdf } = useExportFeedback.getState();
    expect(pdf.phase).toBe("error");
    expect(pdf.error?.code).toBe(PDF_ERROR_CODES.popupOpenFailed);
    expect(pdf.error?.detail).toContain("SecurityError");
    expect(pdf.actions.fallback?.label).toBe("在当前窗口打印");
    expect(pdf.actions.retry).toBeTypeOf("function");
  });

  it("rAF 调用异常时浏览器打印阶段收敛为错误态：不 uncaught、不卡在 printing、关闭孤立窗口", async () => {
    isTauriMock.mockReturnValue(false);
    const fake = makePopup();
    overrideWindow("open", vi.fn(() => fake.popup));
    vi.stubGlobal(
      "requestAnimationFrame",
      function () {
        throw new TypeError("Illegal invocation");
      },
    );

    await exportPDF(() => editorWith("<h1>标题</h1>"));

    const { pdf } = useExportFeedback.getState();
    expect(pdf.phase).toBe("error");
    expect(pdf.error?.code).toBe(PDF_ERROR_CODES.printFailed);
    expect(pdf.error?.detail).toContain("Illegal invocation");
    expect(fake.popup.closed).toBe(true);
    expect(fake.popup.print).not.toHaveBeenCalled();
    expect(pdf.actions.fallback?.label).toBe("在当前窗口打印");
  });

  it("写入打印文档失败：归因为 PDF_POPUP_WRITE_FAILED 并关闭孤立窗口", async () => {
    isTauriMock.mockReturnValue(false);
    const fake = makePopup();
    fake.doc.write
      .mockImplementationOnce(() => {})
      .mockImplementationOnce(() => {
        throw new Error("write denied");
      });
    overrideWindow("open", vi.fn(() => fake.popup));

    await exportPDF(() => editorWith("<h1>标题</h1>"));

    const { pdf } = useExportFeedback.getState();
    expect(pdf.phase).toBe("error");
    expect(pdf.error?.code).toBe(PDF_ERROR_CODES.popupWriteFailed);
    expect(pdf.error?.detail).toContain("write denied");
    expect(fake.popup.close).toHaveBeenCalled();
    expect(fake.popup.closed).toBe(true);
    expect(pdf.actions.fallback?.label).toBe("在当前窗口打印");
  });

  it("弹窗环境缺少 print 接口：归因为 PDF_PRINT_UNAVAILABLE 并关闭孤立窗口", async () => {
    isTauriMock.mockReturnValue(false);
    const fake = makePopup();
    fake.popup.print = undefined;
    overrideWindow("open", vi.fn(() => fake.popup));

    await exportPDF(() => editorWith("<h1>标题</h1>"));

    const { pdf } = useExportFeedback.getState();
    expect(pdf.phase).toBe("error");
    expect(pdf.error?.code).toBe(PDF_ERROR_CODES.printUnavailable);
    expect(fake.popup.close).toHaveBeenCalled();
    expect(pdf.actions.fallback?.label).toBe("在当前窗口打印");
  });

  it("文档 load 完成前不触发 print；load 后才进入打印阶段", async () => {
    isTauriMock.mockReturnValue(false);
    const fake = makePopup();
    fake.doc.readyState = "loading";
    overrideWindow("open", vi.fn(() => fake.popup));

    const pending = exportPDF(() => editorWith("<h1>标题</h1>"));
    await waitUntil(() => fake.doc.write.mock.calls.length === 2);
    expect(fake.popup.print, "文档未 load 前不得打印").not.toHaveBeenCalled();
    expect(useExportFeedback.getState().pdf.phase).toBe("waiting-assets");

    fake.doc.readyState = "complete";
    fake.dispatch("load");
    await waitUntil(() => fake.popup.print.mock.calls.length === 1);
    expect(useExportFeedback.getState().pdf.phase).toBe("printing");

    fake.dispatch("afterprint");
    await pending;
    expect(useExportFeedback.getState().pdf.phase).toBe("done");
  });

  it("浏览器路径整理失败：关掉等待窗口，错误仅提供重试（不甩回弹窗拦截）", async () => {
    isTauriMock.mockReturnValue(false);
    const fake = makePopup();
    overrideWindow("open", vi.fn(() => fake.popup));
    const brokenEditor = {
      action: () => {
        throw new Error("browser snapshot boom");
      },
    };

    await exportPDF(() => brokenEditor as never);

    const { pdf } = useExportFeedback.getState();
    expect(pdf.phase).toBe("error");
    expect(pdf.error?.code).toBe(PDF_ERROR_CODES.prepareFailed);
    expect(pdf.error?.detail).toContain("browser snapshot boom");
    expect(fake.popup.close).toHaveBeenCalled();
    expect(fake.popup.closed).toBe(true);
    expect(pdf.actions.retry).toBeTypeOf("function");
    expect(pdf.actions.fallback).toBeUndefined();
  });

  it("浏览器路径无编辑器（空内容）：关掉等待窗口并给出 PDF_EMPTY_CONTENT", async () => {
    isTauriMock.mockReturnValue(false);
    const fake = makePopup();
    overrideWindow("open", vi.fn(() => fake.popup));

    await exportPDF(() => undefined);

    const { pdf } = useExportFeedback.getState();
    expect(pdf.phase).toBe("error");
    expect(pdf.error?.code).toBe(PDF_ERROR_CODES.emptyContent);
    expect(fake.popup.close).toHaveBeenCalled();
    expect(fake.popup.closed).toBe(true);
    expect(pdf.actions.retry).toBeTypeOf("function");
    expect(pdf.actions.fallback).toBeUndefined();
  });

  it("浏览器路径构建独立文档失败：关掉等待窗口并归因为 PDF_EXPORT_FAILED", async () => {
    isTauriMock.mockReturnValue(false);
    const fake = makePopup();
    overrideWindow("open", vi.fn(() => fake.popup));
    collectDocCssMock.mockRejectedValueOnce(new Error("css collect boom"));

    await exportPDF(() => editorWith("<h1>标题</h1>"));

    const { pdf } = useExportFeedback.getState();
    expect(pdf.phase).toBe("error");
    expect(pdf.error?.code).toBe(PDF_ERROR_CODES.prepareFailed);
    expect(pdf.error?.detail).toContain("css collect boom");
    expect(fake.popup.close).toHaveBeenCalled();
    expect(fake.popup.closed).toBe(true);
    expect(fake.popup.print).not.toHaveBeenCalled();
    expect(pdf.actions.fallback).toBeUndefined();
  });

  it("等待页不把不可信主题 token 拼进 HTML：恶意 `</style>` 值只经 CSSOM 注入", async () => {
    isTauriMock.mockReturnValue(false);
    const fake = makePopup();
    overrideWindow("open", vi.fn(() => fake.popup));
    const malicious = "</style><img src=x onerror=alert(1)>";
    document.documentElement.style.setProperty("--editor-bg", malicious);
    try {
      const pending = exportPDF(() => editorWith("<h1>标题</h1>"));
      await waitUntil(() => fake.popup.print.mock.calls.length === 1);
      const waiting = fake.doc.write.mock.calls[0][0] as string;
      expect(waiting).toContain("正在准备 PDF");
      expect(waiting).not.toContain(malicious);
      expect(waiting).not.toContain("</style><img");
      expect(waiting).toContain("var(--pdf-bg, canvas)");
      expect(fake.style.setProperty).toHaveBeenCalledWith("--pdf-bg", malicious);
      fake.dispatch("afterprint");
      await pending;
    } finally {
      document.documentElement.style.removeProperty("--editor-bg");
    }
  });

  it("等待页在缺少 documentElement/style 的宿主环境不抛错（安全退回静态骨架）", async () => {
    isTauriMock.mockReturnValue(false);
    const fake = makePopup({ withDocumentElement: false });
    overrideWindow("open", vi.fn(() => fake.popup));

    const pending = exportPDF(() => editorWith("<h1>标题</h1>"));
    await waitUntil(() => fake.popup.print.mock.calls.length === 1);
    const waiting = fake.doc.write.mock.calls[0][0] as string;
    expect(waiting).toContain("正在准备 PDF");
    fake.dispatch("afterprint");
    await pending;
    expect(useExportFeedback.getState().pdf.phase).toBe("done");
  });

  it("打印阶段用户直接关闭弹窗页（pagehide）：按已关闭处理，不误报完成且提供回退", async () => {
    isTauriMock.mockReturnValue(false);
    const fake = makePopup();
    overrideWindow("open", vi.fn(() => fake.popup));

    const pending = exportPDF(() => editorWith("<h1>标题</h1>"));
    await waitUntil(() => fake.popup.print.mock.calls.length === 1);
    expect(useExportFeedback.getState().pdf.phase).toBe("printing");

    fake.dispatch("pagehide");
    await pending;

    const { pdf } = useExportFeedback.getState();
    expect(pdf.phase).toBe("error");
    expect(pdf.error?.code).toBe(PDF_ERROR_CODES.popupClosed);
    expect(pdf.error?.title).toBe("打印窗口已关闭");
    expect(pdf.error?.message).not.toContain("已保存");
    expect(pdf.actions.fallback?.label).toBe("在当前窗口打印");
    expect(pdf.actions.retry).toBeTypeOf("function");
    expect(fake.popup.closed).toBe(true);
    expect(showMessageMock).not.toHaveBeenCalled();
  });

  it("浏览器 preparing 阶段取消：关闭孤立打印窗口，不写完整文档也不触发 print", async () => {
    isTauriMock.mockReturnValue(false);
    const fake = makePopup();
    overrideWindow("open", vi.fn(() => fake.popup));

    const pending = exportPDF(() => editorWith("<h1>标题</h1>"));
    expect(useExportFeedback.getState().pdf.phase).toBe("preparing");
    useExportFeedback.getState().pdf.actions.cancel?.();
    useExportFeedback.getState().dismissPdf();
    expect(fake.popup.closed, "取消应立即关闭孤立打印窗口").toBe(true);
    await pending;

    expect(fake.popup.print).not.toHaveBeenCalled();
    expect(fake.doc.write, "只写过等待页，不得写入完整打印文档").toHaveBeenCalledTimes(1);
    expect(useExportFeedback.getState().pdf.phase).toBe("idle");
  });

  it("浏览器 waiting-assets 阶段取消：关闭孤立打印窗口，不触发 print", async () => {
    isTauriMock.mockReturnValue(false);
    const fake = makePopup();
    fake.doc.readyState = "loading";
    overrideWindow("open", vi.fn(() => fake.popup));

    const pending = exportPDF(() => editorWith("<h1>标题</h1>"));
    await waitUntil(() => fake.doc.write.mock.calls.length === 2);
    expect(useExportFeedback.getState().pdf.phase).toBe("waiting-assets");

    useExportFeedback.getState().pdf.actions.cancel?.();
    expect(fake.popup.closed).toBe(true);
    useExportFeedback.getState().dismissPdf();
    await pending;

    expect(fake.popup.print).not.toHaveBeenCalled();
    expect(useExportFeedback.getState().pdf.phase).toBe("idle");
  });

  it("文档 load 超时：不等同就绪，print 前记录可见超时降级告知（不静默当成功）", async () => {
    isTauriMock.mockReturnValue(false);
    const fake = makePopup();
    fake.doc.readyState = "loading";
    overrideWindow("open", vi.fn(() => fake.popup));

    const pending = exportPDF(() => editorWith("<h1>标题</h1>"));
    await waitUntil(() => fake.doc.write.mock.calls.length === 2);
    await vi.waitFor(() => expect(fake.popup.print).toHaveBeenCalledTimes(1), { timeout: 6_000 });

    fake.dispatch("afterprint");
    await pending;

    const pdf = useExportFeedback.getState().pdf;
    expect(pdf.phase).toBe("done");
    expect(pdf.warnings.join("\n")).toContain("打印页面资源等待超时");
    expect(pdf.warnings.join("\n")).toContain("页面加载未完成");
    expect(showMessageMock).not.toHaveBeenCalled();
  }, 15_000);

  it("文档 load 前 pagehide（closed 尚未置真）：按已关闭归因，不误报超时缺图", async () => {
    isTauriMock.mockReturnValue(false);
    const fake = makePopup();
    fake.doc.readyState = "loading";
    overrideWindow("open", vi.fn(() => fake.popup));

    const pending = exportPDF(() => editorWith("<h1>标题</h1>"));
    await waitUntil(() => fake.doc.write.mock.calls.length === 2);
    fake.dispatch("pagehide");
    await pending;

    const pdf = useExportFeedback.getState().pdf;
    expect(pdf.phase).toBe("error");
    expect(pdf.error?.code).toBe(PDF_ERROR_CODES.popupClosed);
    expect(pdf.error?.title).toBe("打印窗口已关闭");
    expect(pdf.error?.message).not.toContain("超时");
    expect(pdf.error?.detail).not.toContain("等待超时");
    expect(fake.popup.print).not.toHaveBeenCalled();
  });

  it("桌面 in-place 图片等待超时：print 前记录可见降级告知（不静默缺图）", async () => {
    isTauriMock.mockReturnValue(true);
    overrideWindow("open", vi.fn(() => null));
    const printMock = vi.fn();
    overrideWindow("print", printMock);
    // 模拟图片既未 complete 也不触发 load/error：waitForImages 预算内无法完成
    Object.defineProperty(HTMLImageElement.prototype, "complete", {
      configurable: true,
      get: () => false,
    });

    const pending = exportPDF(() =>
      editorWith('<h1>标题</h1><img src="data:image/png;base64,AAAA">'),
    );
    await waitUntil(() => printMock.mock.calls.length === 1, 5_000);
    window.dispatchEvent(new Event("afterprint"));
    await pending;

    const pdf = useExportFeedback.getState().pdf;
    expect(pdf.phase).toBe("done");
    expect(pdf.warnings.join("\n")).toContain("打印图片等待超时");
    expect(pdf.warnings.join("\n")).toContain("打印结果可能缺图");
    expect(showMessageMock).not.toHaveBeenCalled();
  }, 15_000);

  it("弹窗可用：先写主题化等待页，再写完整独立文档；图片就绪后 print，afterprint 完成并关闭窗口", async () => {
    isTauriMock.mockReturnValue(false);
    const fake = makePopup();
    const openMock = vi.fn(() => fake.popup);
    overrideWindow("open", openMock);

    const pending = exportPDF(() => editorWith('<h1>标题</h1><p contenteditable="true">正文</p>'));
    await vi.waitFor(() => expect(fake.popup.print).toHaveBeenCalledTimes(1));

    expect(openMock).toHaveBeenCalledWith("", "_blank");
    expect(fake.doc.write).toHaveBeenCalledTimes(2);
    const waiting = fake.doc.write.mock.calls[0][0] as string;
    expect(waiting).toContain("正在准备 PDF");
    expect(waiting).toContain("正在整理版式与本地图片");
    const fullHTML = fake.doc.write.mock.calls[1][0] as string;
    expect(fullHTML).toContain("<h1>标题</h1>");
    expect(fullHTML).not.toContain("contenteditable");
    expect(fullHTML).toContain("editor-scroll");
    expect(fake.popup.focus).toHaveBeenCalled();
    expect(useExportFeedback.getState().pdf.phase).toBe("printing");
    expect(showMessageMock).not.toHaveBeenCalled();

    fake.dispatch("afterprint");
    await pending;
    expect(useExportFeedback.getState().pdf.phase).toBe("done");
    expect(fake.popup.close).toHaveBeenCalled();
  });
});

describe("#495 打印副本挂载（当前 WebView）", () => {
  it("挂载与独立导出同构的三层结构，样式仅打印媒体生效，dispose 幂等", () => {
    document.documentElement.setAttribute("data-theme", "dark");
    const content = bodyNode("<h2>章</h2>");
    const mounted = mountPrintRoot(content);
    const root = document.getElementById(PRINT_ROOT_ID)!;
    const style = document.getElementById(PRINT_STYLE_ID)!;
    expect(root.querySelector(".editor-scroll > .milkdown > h2")?.textContent).toBe("章");
    expect(root.getAttribute("data-theme")).toBe("dark");
    expect(root.getAttribute("aria-hidden")).toBe("true");
    expect(root.style.display).toBe("none");
    expect(style.getAttribute("media")).toBe("print");
    const css = style.textContent ?? "";
    expect(css).toContain("body > :not(#inkling-print-root)");
    expect(css).toContain("body { max-width: none; margin: 0; padding: 0.5cm; }");
    expect(css).toContain("#inkling-print-root { display: none !important; }");
    // 内容是节点复制而不是重新解析 HTML：原节点后续变化不影响已挂载副本
    content.querySelector("h2")!.textContent = "改过";
    expect(root.querySelector("h2")?.textContent).toBe("章");

    mounted.dispose();
    mounted.dispose();
    expect(document.getElementById(PRINT_ROOT_ID)).toBeNull();
    expect(document.getElementById(PRINT_STYLE_ID)).toBeNull();
  });

  it("重复挂载不会留下多份副本", () => {
    mountPrintRoot(bodyNode("<p>第一份</p>"));
    mountPrintRoot(bodyNode("<p>第二份</p>"));
    expect(document.querySelectorAll(`#${PRINT_ROOT_ID}`)).toHaveLength(1);
    expect(document.querySelectorAll(`#${PRINT_STYLE_ID}`)).toHaveLength(1);
    expect(document.getElementById(PRINT_ROOT_ID)?.textContent).toContain("第二份");
  });
});
