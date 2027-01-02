// #495 复审：PDF 导出反馈弹窗打开期间的全局快捷键让位契约。
//
// 需要同时锁定三件事：
// 1. 反馈弹窗非 idle 时，应用快捷键不触发后台动作，并阻止浏览器原生行为；
// 2. pastePlainText（编辑器插件处理）不被误吞；
// 3. 既有 activeModal 六模态不回归：同键重按仍要走到 handlers（由 requestModal 负责关闭）。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, renderHook } from "@testing-library/react";
import { useGlobalShortcuts, type GlobalShortcutHandlers } from "../../src/lib/useGlobalShortcuts";
import { useExportFeedback } from "../../src/store/exportFeedback";
import { useConflict } from "../../src/store/conflict";
import { useUI } from "../../src/store/ui";

function makeHandlers(overrides: Partial<GlobalShortcutHandlers> = {}): GlobalShortcutHandlers {
  return {
    onNewTab: vi.fn(),
    openGlobalSearch: vi.fn(),
    openQuickOpen: vi.fn(),
    openFindPanel: vi.fn(),
    toggleShortcutsHelp: vi.fn(),
    openSettings: vi.fn(),
    openLinkDialog: vi.fn(),
    isModalOpen: () => false,
    isExportFeedbackOpen: () => useExportFeedback.getState().pdf.phase !== "idle",
    isBlockingModalOpen: () => useConflict.getState().conflict !== null,
    getEditor: () => undefined,
    ...overrides,
  };
}

function press(key: string, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", {
    key,
    bubbles: true,
    cancelable: true,
    ...init,
  });
  window.dispatchEvent(event);
  return event;
}

beforeEach(() => {
  useExportFeedback.getState().dismissPdf();
  useConflict.getState().dismiss();
  useUI.setState({ zenMode: false });
});

afterEach(() => {
  cleanup();
  useExportFeedback.getState().dismissPdf();
  useConflict.getState().dismiss();
  useUI.setState({ zenMode: false });
});

describe("#495 PDF 反馈弹窗期间的全局快捷键让位", () => {
  it("feedback 非 idle：mod+N / mod+P 不触发后台动作但阻止浏览器默认行为", () => {
    const handlers = makeHandlers();
    renderHook(() => useGlobalShortcuts(handlers));
    useExportFeedback.getState().beginPdf("正在整理版式…");

    const n = press("n", { ctrlKey: true });
    expect(n.defaultPrevented).toBe(true);
    expect(handlers.onNewTab).not.toHaveBeenCalled();

    const p = press("p", { ctrlKey: true });
    expect(p.defaultPrevented).toBe(true);
    expect(handlers.openQuickOpen).not.toHaveBeenCalled();

    // mod+R（保留快捷键）也不能漏给浏览器刷新
    const r = press("r", { ctrlKey: true });
    expect(r.defaultPrevented).toBe(true);

    // 编辑器插件处理的 pastePlainText（mod+shift+v）不被全局守卫吞掉
    const paste = press("v", { ctrlKey: true, shiftKey: true });
    expect(paste.defaultPrevented).toBe(false);
  });

  it("feedback 非 idle：mod+Shift+F 全局搜索不叠加打开", () => {
    const handlers = makeHandlers();
    renderHook(() => useGlobalShortcuts(handlers));
    useExportFeedback.getState().beginPdf("正在整理版式…");

    const event = press("f", { ctrlKey: true, shiftKey: true });
    expect(event.defaultPrevented).toBe(true);
    expect(handlers.openGlobalSearch).not.toHaveBeenCalled();
  });

  it("既有 activeModal（非 feedback）不回归：mod+P 仍交给 handlers 以支持同键重按关闭", () => {
    const handlers = makeHandlers({
      isModalOpen: () => true,
      isExportFeedbackOpen: () => false,
    });
    renderHook(() => useGlobalShortcuts(handlers));

    const event = press("p", { ctrlKey: true });
    expect(event.defaultPrevented).toBe(true);
    expect(handlers.openQuickOpen).toHaveBeenCalledTimes(1);
  });

  it("禅模式下 feedback 打开时 Esc 不会退出禅模式（由弹窗自己处理）", () => {
    useUI.setState({ zenMode: true });
    const handlers = makeHandlers({
      isModalOpen: () => useExportFeedback.getState().pdf.phase !== "idle",
      isExportFeedbackOpen: () => useExportFeedback.getState().pdf.phase !== "idle",
    });
    renderHook(() => useGlobalShortcuts(handlers));
    useExportFeedback.getState().beginPdf("正在整理版式…");

    press("Escape");
    expect(useUI.getState().zenMode).toBe(true);
  });
});

describe("#500 冲突确认（阻断模态）期间的全局快捷键让位", () => {
  it("冲突弹窗打开：mod+N / F11 / mod+R / mod+P 全部让位并阻止默认行为", () => {
    const handlers = makeHandlers();
    renderHook(() => useGlobalShortcuts(handlers));
    useConflict.getState().openConflict({
      filePath: "/docs/a.md",
      localContent: "本地",
      diskContent: "磁盘",
      detectedAt: 1,
    });

    const n = press("n", { ctrlKey: true });
    expect(n.defaultPrevented).toBe(true);
    expect(handlers.onNewTab).not.toHaveBeenCalled();

    const f11 = press("F11");
    expect(f11.defaultPrevented).toBe(true);
    expect(useUI.getState().zenMode).toBe(false);

    const r = press("r", { ctrlKey: true });
    expect(r.defaultPrevented).toBe(true);
    expect(handlers.openFindPanel).not.toHaveBeenCalled();

    const p = press("p", { ctrlKey: true });
    expect(p.defaultPrevented).toBe(true);
    expect(handlers.openQuickOpen).not.toHaveBeenCalled();
  });
});

describe("#500 复审 遮挡式模态打开期间查找快捷键让位", () => {
  it("activeModal 打开：mod+F / mod+R 阻止原生默认且不触发 openFindPanel", () => {
    const handlers = makeHandlers({ isModalOpen: () => true });
    renderHook(() => useGlobalShortcuts(handlers));

    const f = press("f", { ctrlKey: true });
    expect(f.defaultPrevented).toBe(true);
    expect(handlers.openFindPanel).not.toHaveBeenCalled();

    const r = press("r", { ctrlKey: true });
    expect(r.defaultPrevented).toBe(true);
    expect(handlers.openFindPanel).not.toHaveBeenCalled();
  });
});

describe("#500 复审 禅模式 Esc 层级：查找面板先于退出禅模式", () => {
  it("查找面板打开（焦点在面板外/内容区/body）：第一次 Esc 只关面板不退禅，关闭后第二次 Esc 才退禅", () => {
    useUI.setState({ zenMode: true });
    let findOpen = true;
    const closeFindPanel = vi.fn(() => {
      findOpen = false;
    });
    const handlers = makeHandlers({
      isModalOpen: () => false,
      isFindPanelOpen: () => findOpen,
      closeFindPanel,
    });
    renderHook(() => useGlobalShortcuts(handlers));

    const first = press("Escape");
    expect(first.defaultPrevented).toBe(true);
    expect(closeFindPanel).toHaveBeenCalledTimes(1);
    expect(useUI.getState().zenMode).toBe(true);

    const second = press("Escape");
    expect(second.defaultPrevented).toBe(false);
    expect(closeFindPanel).toHaveBeenCalledTimes(1);
    expect(useUI.getState().zenMode).toBe(false);
  });

  it("遮挡式模态打开时 Esc 仍优先交给模态：不关后台查找面板、不退出禅模式", () => {
    useUI.setState({ zenMode: true });
    const closeFindPanel = vi.fn();
    const handlers = makeHandlers({
      isModalOpen: () => true,
      isFindPanelOpen: () => true,
      closeFindPanel,
      isExportFeedbackOpen: () => false,
    });
    renderHook(() => useGlobalShortcuts(handlers));

    const esc = press("Escape");
    expect(esc.defaultPrevented).toBe(false);
    expect(closeFindPanel).not.toHaveBeenCalled();
    expect(useUI.getState().zenMode).toBe(true);
  });
});
