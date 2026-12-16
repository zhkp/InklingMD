// #473 栏宽约束与窄窗口可视收缩（纯函数）
import { describe, expect, it } from "vitest";
import {
  MAIN_MIN_WIDTH,
  OUTLINE_HIDE_BREAKPOINT,
  PANEL_WIDTH_SPEC,
  clampPanelWidth,
  computePanelLayout,
  parsePanelWidth,
} from "../../src/lib/panel-widths";

describe("#473 clampPanelWidth / parsePanelWidth", () => {
  it("默认值与范围：左栏 200–420/260，右栏 180–400/230", () => {
    expect(PANEL_WIDTH_SPEC.sidebar).toMatchObject({ min: 200, max: 420, default: 260 });
    expect(PANEL_WIDTH_SPEC.outline).toMatchObject({ min: 180, max: 400, default: 230 });
  });

  it("越界 clamp、小数取整", () => {
    expect(clampPanelWidth("sidebar", 120)).toBe(200);
    expect(clampPanelWidth("sidebar", 999)).toBe(420);
    expect(clampPanelWidth("sidebar", 288.6)).toBe(289);
    expect(clampPanelWidth("outline", 10)).toBe(180);
    expect(clampPanelWidth("outline", 401)).toBe(400);
    expect(clampPanelWidth("outline", 229.4)).toBe(229);
  });

  it("非有限数字（NaN / Infinity）回退默认值", () => {
    expect(clampPanelWidth("sidebar", Number.NaN)).toBe(260);
    expect(clampPanelWidth("outline", Number.POSITIVE_INFINITY)).toBe(230);
  });

  it("读取持久化值：合法数字取整并 clamp；缺失/非法/旧版本脏数据回退默认", () => {
    expect(parsePanelWidth("sidebar", 320)).toBe(320);
    expect(parsePanelWidth("sidebar", 288.7)).toBe(289);
    expect(parsePanelWidth("sidebar", 9999)).toBe(420);
    expect(parsePanelWidth("outline", 5)).toBe(180);
    for (const dirty of [undefined, null, "320", {}, [], true, Number.NaN, Number.NEGATIVE_INFINITY]) {
      expect(parsePanelWidth("sidebar", dirty), `sidebar ← ${String(dirty)}`).toBe(260);
      expect(parsePanelWidth("outline", dirty), `outline ← ${String(dirty)}`).toBe(230);
    }
  });
});

describe("#473 computePanelLayout 可视宽度", () => {
  const base = {
    viewportWidth: 1280,
    sidebarVisible: true,
    outlineVisible: true,
    sidebarWidth: 260,
    outlineWidth: 230,
  };

  it("宽视口：两栏按偏好渲染，最大可拖宽度不超过面板上限", () => {
    const layout = computePanelLayout(base);
    expect(layout).toMatchObject({
      sidebarWidth: 260,
      outlineWidth: 230,
      outlineRendered: true,
      sidebarMax: 420,
      outlineMax: 400,
    });
  });

  it("自定义偏好原样生效（不改写输入）", () => {
    const layout = computePanelLayout({ ...base, sidebarWidth: 380, outlineWidth: 360 });
    expect(layout.sidebarWidth).toBe(380);
    expect(layout.outlineWidth).toBe(360);
  });

  it("视口 ≤ 960：大纲不渲染（无分隔条），宽度不占位", () => {
    expect(computePanelLayout({ ...base, viewportWidth: 960 }).outlineRendered).toBe(false);
    expect(computePanelLayout({ ...base, viewportWidth: 961 }).outlineRendered).toBe(true);
    const narrow = computePanelLayout({
      ...base,
      viewportWidth: 900,
      sidebarWidth: 420,
      outlineWidth: 400,
    });
    // 900 - 480 = 420：左栏刚好可用 420，不被隐藏的大纲挤压
    expect(narrow.sidebarWidth).toBe(420);
    expect(narrow.outlineRendered).toBe(false);
  });

  it("窄窗口只收缩可视宽度：主编辑区 ≥ 480 且各栏不低于最小宽", () => {
    for (const [viewportWidth, sidebarWidth, outlineWidth] of [
      [1000, 420, 400],
      [1000, 420, 230],
      [1100, 420, 400],
      [1280, 420, 400],
    ] as const) {
      const layout = computePanelLayout({
        viewportWidth,
        sidebarVisible: true,
        outlineVisible: true,
        sidebarWidth,
        outlineWidth,
      });
      const editor = viewportWidth - layout.sidebarWidth - layout.outlineWidth;
      expect(editor, `viewport ${viewportWidth}: editor ${editor}`).toBeGreaterThanOrEqual(
        MAIN_MIN_WIDTH,
      );
      expect(layout.sidebarWidth).toBeGreaterThanOrEqual(200);
      expect(layout.sidebarWidth).toBeLessThanOrEqual(sidebarWidth);
      expect(layout.outlineWidth).toBeGreaterThanOrEqual(180);
      expect(layout.outlineWidth).toBeLessThanOrEqual(outlineWidth);
    }
  });

  it("视口 1000 + 420/400：max-min 公平收敛到 260/260，总和恰为 520（编辑区 480）", () => {
    const layout = computePanelLayout({ ...base, viewportWidth: 1000, sidebarWidth: 420, outlineWidth: 400 });
    expect(layout.sidebarWidth + layout.outlineWidth).toBe(520);
    expect(layout.sidebarWidth).toBe(260);
    expect(layout.outlineWidth).toBe(260);
    // 更窄的偏好保持不动，只压更宽的一栏（420/230 → 290/230）
    const skewed = computePanelLayout({ ...base, viewportWidth: 1000, sidebarWidth: 420, outlineWidth: 230 });
    expect(skewed.sidebarWidth).toBe(290);
    expect(skewed.outlineWidth).toBe(230);
    // 输入偏好不被修改（纯函数）
    const input = { ...base, viewportWidth: 1000, sidebarWidth: 420, outlineWidth: 400 };
    computePanelLayout(input);
    expect(input.sidebarWidth).toBe(420);
    expect(input.outlineWidth).toBe(400);
  });

  it("仅侧栏可见时：800px → 左栏 320（编辑区 480）；700px → 220；720px 默认 260 收缩到 240", () => {
    const onlySidebar = {
      viewportWidth: 800,
      sidebarVisible: true,
      outlineVisible: false,
      sidebarWidth: 420,
      outlineWidth: 230,
    };
    expect(computePanelLayout(onlySidebar).sidebarWidth).toBe(320);
    expect(computePanelLayout({ ...onlySidebar, viewportWidth: 700 }).sidebarWidth).toBe(220);
    expect(computePanelLayout({ ...onlySidebar, viewportWidth: 720, sidebarWidth: 260 }).sidebarWidth).toBe(240);
    // 窗口恢复后回到偏好值
    expect(computePanelLayout({ ...onlySidebar, viewportWidth: 1200 }).sidebarWidth).toBe(420);
  });

  it("低于最小窗口宽度（600px）的极端场景：保持栏最小宽，避免跌破取值范围", () => {
    const layout = computePanelLayout({
      viewportWidth: 600,
      sidebarVisible: true,
      outlineVisible: false,
      sidebarWidth: 420,
      outlineWidth: 230,
    });
    expect(layout.sidebarWidth).toBe(200);
  });

  it("effectiveMax 保证拖动/键盘不能把编辑区挤到 480 以下", () => {
    const layout = computePanelLayout({ ...base, viewportWidth: 1000 });
    expect(layout.sidebarMax).toBe(1000 - 480 - 230);
    expect(layout.outlineMax).toBe(1000 - 480 - 260);
    const narrow = computePanelLayout({
      viewportWidth: 900,
      sidebarVisible: true,
      outlineVisible: true,
      sidebarWidth: 260,
      outlineWidth: 230,
    });
    expect(narrow.sidebarMax).toBe(900 - 480);
    // 隐藏面板不参与挤压
    const hiddenSidebar = computePanelLayout({
      viewportWidth: 1000,
      sidebarVisible: false,
      outlineVisible: true,
      sidebarWidth: 420,
      outlineWidth: 230,
    });
    expect(hiddenSidebar.sidebarWidth).toBe(420);
    expect(hiddenSidebar.outlineMax).toBe(400);
  });

  it("隐藏面板 / 无文档（outlineVisible=false）不渲染且不占位", () => {
    const hiddenOutline = computePanelLayout({
      ...base,
      viewportWidth: 1000,
      outlineVisible: false,
      sidebarWidth: 420,
    });
    expect(hiddenOutline.outlineRendered).toBe(false);
    expect(hiddenOutline.sidebarWidth).toBe(420);

    const hiddenSidebar = computePanelLayout({
      ...base,
      viewportWidth: 1000,
      sidebarVisible: false,
      outlineWidth: 400,
    });
    expect(hiddenSidebar.sidebarWidth).toBe(260);
    expect(hiddenSidebar.outlineWidth).toBe(400);
    expect(hiddenSidebar.outlineRendered).toBe(true);
  });

  it("view === 0（未知视口）时不收缩、不溢出", () => {
    const layout = computePanelLayout({ ...base, viewportWidth: 0, sidebarWidth: 400, outlineWidth: 380 });
    expect(layout.outlineRendered).toBe(false);
    expect(layout.sidebarWidth).toBe(400);
    expect(layout.outlineWidth).toBe(380);
    expect(layout.sidebarMax).toBe(420);
    expect(layout.outlineMax).toBe(400);
  });

  it("大纲隐藏断点常量与 CSS 媒体查询一致（960）", () => {
    expect(OUTLINE_HIDE_BREAKPOINT).toBe(960);
    expect(MAIN_MIN_WIDTH).toBe(480);
  });
});
