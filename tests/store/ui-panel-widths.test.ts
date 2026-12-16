// #473 ui store：栏宽 / 首次提示的持久化与校验
import { beforeEach, describe, expect, it, vi } from "vitest";

async function loadUI() {
  vi.resetModules();
  const mod = await import("../../src/store/ui");
  return mod.useUI;
}

beforeEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

describe("#473 useUI 面板宽度持久化", () => {
  it("无持久化时使用默认宽度 260 / 230，首次提示未展示", async () => {
    const useUI = await loadUI();
    expect(useUI.getState().sidebarWidth).toBe(260);
    expect(useUI.getState().outlineWidth).toBe(230);
    expect(useUI.getState().panelResizeHintSeen).toBe(false);
  });

  it("从 localStorage 恢复用户宽度与首次提示标记", async () => {
    localStorage.setItem(
      "inkling-ui",
      JSON.stringify({ sidebarWidth: 312, outlineWidth: 288, panelResizeHintSeen: true }),
    );
    const useUI = await loadUI();
    expect(useUI.getState().sidebarWidth).toBe(312);
    expect(useUI.getState().outlineWidth).toBe(288);
    expect(useUI.getState().panelResizeHintSeen).toBe(true);
  });

  it("脏数据：非法类型回退默认，越界数字 clamp，小数取整", async () => {
    localStorage.setItem(
      "inkling-ui",
      JSON.stringify({
        sidebarWidth: "999",
        outlineWidth: 9999,
        panelResizeHintSeen: "yes",
      }),
    );
    let useUI = await loadUI();
    expect(useUI.getState().sidebarWidth).toBe(260);
    expect(useUI.getState().outlineWidth).toBe(400);
    expect(useUI.getState().panelResizeHintSeen).toBe(false);

    localStorage.setItem(
      "inkling-ui",
      JSON.stringify({ sidebarWidth: -20, outlineWidth: null, panelResizeHintSeen: true }),
    );
    useUI = await loadUI();
    expect(useUI.getState().sidebarWidth).toBe(200);
    expect(useUI.getState().outlineWidth).toBe(230);
    expect(useUI.getState().panelResizeHintSeen).toBe(true);
  });

  it("setPanelWidth 取整、clamp 并持久化，保留其它持久化字段", async () => {
    const useUI = await loadUI();
    useUI.getState().setOutlineVisible(false);
    useUI.getState().setPanelWidth("sidebar", 312.6);
    expect(useUI.getState().sidebarWidth).toBe(313);
    let persisted = JSON.parse(localStorage.getItem("inkling-ui")!);
    expect(persisted.sidebarWidth).toBe(313);
    expect(persisted.outlineVisible).toBe(false);
    expect(persisted.outlineWidth).toBe(230);

    useUI.getState().setPanelWidth("outline", 9999);
    expect(useUI.getState().outlineWidth).toBe(400);
    useUI.getState().setPanelWidth("outline", 10);
    expect(useUI.getState().outlineWidth).toBe(180);
    persisted = JSON.parse(localStorage.getItem("inkling-ui")!);
    expect(persisted.outlineWidth).toBe(180);
    expect(persisted.sidebarWidth).toBe(313);
  });

  it("setPanelWidth 值未变化时不重复写存储（拖动回到原位不产生无谓落盘）", async () => {
    const useUI = await loadUI();
    const setItem = vi.spyOn(localStorage, "setItem");
    useUI.getState().setPanelWidth("sidebar", 260);
    expect(setItem).not.toHaveBeenCalled();
    useUI.getState().setPanelWidth("sidebar", 300);
    expect(setItem).toHaveBeenCalledTimes(1);
    useUI.getState().setPanelWidth("sidebar", 300);
    expect(setItem).toHaveBeenCalledTimes(1);
  });

  it("resetPanelWidth 只复位指定栏并持久化；resetPanelWidths 两栏一起复位", async () => {
    const useUI = await loadUI();
    useUI.getState().setPanelWidth("sidebar", 380);
    useUI.getState().setPanelWidth("outline", 340);
    useUI.getState().resetPanelWidth("sidebar");
    expect(useUI.getState().sidebarWidth).toBe(260);
    expect(useUI.getState().outlineWidth).toBe(340);
    let persisted = JSON.parse(localStorage.getItem("inkling-ui")!);
    expect(persisted.sidebarWidth).toBe(260);
    expect(persisted.outlineWidth).toBe(340);

    useUI.getState().setPanelWidth("sidebar", 300);
    useUI.getState().resetPanelWidths();
    expect(useUI.getState().sidebarWidth).toBe(260);
    expect(useUI.getState().outlineWidth).toBe(230);
    persisted = JSON.parse(localStorage.getItem("inkling-ui")!);
    expect(persisted.sidebarWidth).toBe(260);
    expect(persisted.outlineWidth).toBe(230);
  });

  it("markPanelResizeHintSeen 只生效一次（只写一次存储）", async () => {
    const useUI = await loadUI();
    const setItem = vi.spyOn(localStorage, "setItem");
    useUI.getState().markPanelResizeHintSeen();
    expect(useUI.getState().panelResizeHintSeen).toBe(true);
    expect(setItem).toHaveBeenCalledTimes(1);
    useUI.getState().markPanelResizeHintSeen();
    expect(setItem).toHaveBeenCalledTimes(1);
    expect(JSON.parse(localStorage.getItem("inkling-ui")!).panelResizeHintSeen).toBe(true);
  });

  it("切换侧栏显隐时不会丢掉已保存的宽度与首次提示标记", async () => {
    const useUI = await loadUI();
    useUI.getState().setPanelWidth("sidebar", 300);
    useUI.getState().markPanelResizeHintSeen();
    useUI.getState().toggleSidebar();
    const persisted = JSON.parse(localStorage.getItem("inkling-ui")!);
    expect(persisted.sidebarVisible).toBe(false);
    expect(persisted.sidebarWidth).toBe(300);
    expect(persisted.panelResizeHintSeen).toBe(true);
  });

  it("重载模块后保持提交的宽度（模拟重启）", async () => {
    let useUI = await loadUI();
    useUI.getState().setPanelWidth("sidebar", 333);
    useUI.getState().setPanelWidth("outline", 301);
    useUI = await loadUI();
    expect(useUI.getState().sidebarWidth).toBe(333);
    expect(useUI.getState().outlineWidth).toBe(301);
  });
});
