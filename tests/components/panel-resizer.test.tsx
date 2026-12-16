// #473 PanelResizer：交互契约 / 浮层计时状态机 / 复位四入口 / 键盘与菜单
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import type { CSSProperties } from "react";
import { PanelResizer, PANEL_RESIZER_TIMINGS as T } from "../../src/components/Layout/PanelResizer";
import { useUI } from "../../src/store/ui";

function appMainStyle(sidebarWidth: number, outlineWidth: number): CSSProperties {
  return {
    "--sidebar-width": `${sidebarWidth}px`,
    "--outline-width": `${outlineWidth}px`,
  } as CSSProperties;
}

function SidebarHarness({ max = 420, visualWidth }: { max?: number; visualWidth?: number }) {
  const stored = useUI((s) => s.sidebarWidth);
  const width = visualWidth ?? stored;
  return (
    <div className="app-main" style={appMainStyle(width, 230)}>
      <div className="sidebar" data-testid="sidebar-panel" />
      <PanelResizer side="sidebar" width={width} storedWidth={stored} max={max} />
      <div className="editor-wrap" />
    </div>
  );
}

function OutlineHarness() {
  const stored = useUI((s) => s.outlineWidth);
  return (
    <div className="app-main" style={appMainStyle(260, stored)}>
      <div className="editor-wrap" />
      <PanelResizer side="outline" width={stored} storedWidth={stored} max={400} />
      <div className="outline-panel" data-testid="outline-panel" />
    </div>
  );
}

function DualHarness() {
  const sidebarWidth = useUI((s) => s.sidebarWidth);
  const outlineWidth = useUI((s) => s.outlineWidth);
  return (
    <div className="app-main" style={appMainStyle(sidebarWidth, outlineWidth)}>
      <div className="sidebar" />
      <PanelResizer side="sidebar" width={sidebarWidth} storedWidth={sidebarWidth} max={420} />
      <div className="editor-wrap" />
      <PanelResizer side="outline" width={outlineWidth} storedWidth={outlineWidth} max={400} />
      <div className="outline-panel" />
    </div>
  );
}

function sep(container: HTMLElement, side: "sidebar" | "outline" = "sidebar"): HTMLElement {
  return container.querySelector<HTMLElement>(`[data-side="${side}"] .panel-resizer-hit`)!;
}
function rootOf(container: HTMLElement, side: "sidebar" | "outline" = "sidebar"): HTMLElement {
  return container.querySelector<HTMLElement>(`[data-side="${side}"]`)!;
}
function pop(container: HTMLElement): HTMLElement | null {
  return container.querySelector<HTMLElement>(".panel-resizer-pop");
}
function appMain(container: HTMLElement): HTMLElement {
  return container.querySelector<HTMLElement>(".app-main")!;
}
function advance(ms: number) {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}
function enter(el: HTMLElement, relatedTarget: EventTarget | null = null) {
  fireEvent.pointerOver(el, {
    pointerType: "mouse",
    pointerId: 1,
    clientX: 100,
    clientY: 100,
    relatedTarget,
  });
}
function leave(el: HTMLElement, relatedTarget: EventTarget | null = null, pointerType = "mouse") {
  fireEvent.pointerOut(el, {
    pointerType,
    pointerId: 1,
    clientX: 100,
    clientY: 100,
    relatedTarget,
  });
}
function down(el: HTMLElement, x: number, opts: Record<string, unknown> = {}) {
  fireEvent.pointerDown(el, {
    pointerId: 1,
    button: 0,
    clientX: x,
    clientY: 100,
    pointerType: "mouse",
    ...opts,
  });
}
function move(el: HTMLElement, x: number, opts: Record<string, unknown> = {}) {
  fireEvent.pointerMove(el, {
    pointerId: 1,
    clientX: x,
    clientY: 100,
    pointerType: "mouse",
    ...opts,
  });
}
function up(el: HTMLElement, x: number, opts: Record<string, unknown> = {}) {
  fireEvent.pointerUp(el, {
    pointerId: 1,
    clientX: x,
    clientY: 100,
    pointerType: "mouse",
    ...opts,
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  useUI.setState({
    sidebarWidth: 260,
    outlineWidth: 230,
    panelResizeHintSeen: false,
    sidebarVisible: true,
    outlineVisible: true,
  });
  document.body.className = "";
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.className = "";
});

describe("#473 悬停准备态与首次提示（700ms 延迟 / 2.5s 生命周期）", () => {
  it("首次悬停停留 700ms 才弹「拖动调整 · 双击复位」，只出现一次并持久化标记", () => {
    const { container } = render(<SidebarHarness />);
    const hit = sep(container);

    enter(hit);
    advance(T.dwellMs - 1);
    expect(pop(container)).toBeNull();
    expect(useUI.getState().panelResizeHintSeen).toBe(false);

    advance(1);
    const hint = pop(container)!;
    expect(hint).not.toBeNull();
    expect(hint.textContent).toContain("拖动调整 · 双击复位");
    expect(hint.classList.contains("panel-resizer-pop--hint")).toBe(true);
    expect(useUI.getState().panelResizeHintSeen).toBe(true);
    expect(JSON.parse(localStorage.getItem("inkling-ui")!).panelResizeHintSeen).toBe(true);
    // 首次提示没有复位按钮
    expect(container.querySelector(".panel-resizer-reset")).toBeNull();

    // 生命周期结束（含 160ms 退场）后完全移出 DOM
    advance(T.readyLifetimeMs);
    expect(pop(container)).toBeNull();

    // 指针离开再进入：已提示过且为默认宽度 → 只有手柄反馈，不再弹文案
    leave(hit, document.body);
    enter(hit);
    advance(T.dwellMs + 100);
    expect(pop(container)).toBeNull();
    expect(container.querySelector(".panel-resizer--active")).not.toBeNull();
  });

  it("首次提示：指针离开热区立即淡出（不等到 2.5s）", () => {
    const { container } = render(<SidebarHarness />);
    const hit = sep(container);
    enter(hit);
    advance(T.dwellMs);
    expect(pop(container)).not.toBeNull();
    leave(hit, document.body);
    advance(T.exitMs);
    expect(pop(container)).toBeNull();
  });

  it("已自定义宽度：悬停 700ms 弹出「288 px · 恢复默认」，2.5s 后淡出且同一次悬停不重弹", () => {
    useUI.setState({ sidebarWidth: 288, panelResizeHintSeen: true });
    const { container } = render(<SidebarHarness />);
    const hit = sep(container);
    enter(hit);
    advance(T.dwellMs);
    const custom = pop(container)!;
    expect(custom.classList.contains("panel-resizer-pop--custom-ready")).toBe(true);
    expect(custom.querySelector(".panel-resizer-value")!.textContent).toBe("288");
    expect(custom.textContent).toContain("恢复默认");
    // 指针瞬时浮层按钮不进 Tab 序列
    expect(custom.querySelector<HTMLButtonElement>(".panel-resizer-reset")!.tabIndex).toBe(-1);

    advance(T.readyLifetimeMs);
    expect(pop(container)).toBeNull();
    // 指针未离开热区：继续等待不会重新弹出
    advance(3000);
    expect(pop(container)).toBeNull();

    // 必须 pointerleave 再进入
    leave(hit, document.body);
    enter(hit);
    advance(T.dwellMs);
    expect(pop(container)).not.toBeNull();
  });

  it("移入浮层暂停计时；离开浮层 400ms 宽限后淡出（含 160ms 退场）", () => {
    useUI.setState({ sidebarWidth: 288 });
    const { container } = render(<SidebarHarness />);
    const hit = sep(container);
    enter(hit);
    advance(T.dwellMs);
    const custom = pop(container)!;

    // 从热区移入浮层：hit 离开、浮层进入
    fireEvent.pointerOut(hit, { pointerType: "mouse", pointerId: 1, relatedTarget: custom });
    fireEvent.pointerOver(custom, { pointerType: "mouse", pointerId: 1, relatedTarget: hit });
    // 远超 2.5s 仍保持（计时暂停）
    advance(T.readyLifetimeMs + 5000);
    expect(pop(container)).not.toBeNull();
    expect(pop(container)!.classList.contains("is-leaving")).toBe(false);

    // 离开浮层（离开整个组件）：400ms 宽限 + 160ms 退场
    leave(custom, document.body);
    advance(T.leaveGraceMs - 1);
    expect(pop(container)).not.toBeNull();
    expect(pop(container)!.classList.contains("is-leaving")).toBe(false);
    advance(1);
    expect(pop(container)!.classList.contains("is-leaving")).toBe(true);
    advance(T.exitMs);
    expect(pop(container)).toBeNull();
  });

  it("从浮层移回热区恢复剩余计时", () => {
    useUI.setState({ sidebarWidth: 288 });
    const { container } = render(<SidebarHarness />);
    const hit = sep(container);
    enter(hit);
    advance(T.dwellMs);
    const custom = pop(container)!;
    // 浮层已展示 1000ms 后移入浮层暂停
    advance(1000);
    fireEvent.pointerOut(hit, { pointerType: "mouse", pointerId: 1, relatedTarget: custom });
    fireEvent.pointerOver(custom, { pointerType: "mouse", pointerId: 1, relatedTarget: hit });
    advance(5000);
    expect(pop(container)).not.toBeNull();
    // 移回热区：剩余约 1500ms（含退场）后消失
    fireEvent.pointerOut(custom, { pointerType: "mouse", pointerId: 1, relatedTarget: hit });
    fireEvent.pointerOver(hit, { pointerType: "mouse", pointerId: 1, relatedTarget: custom });
    advance(T.readyLifetimeMs - 1000 - T.exitMs - 1);
    expect(pop(container)).not.toBeNull();
    expect(pop(container)!.classList.contains("is-leaving")).toBe(false);
    advance(1);
    expect(pop(container)!.classList.contains("is-leaving")).toBe(true);
    advance(T.exitMs);
    expect(pop(container)).toBeNull();
  });
});

describe("#473 拖动：rAF 合帧、实时读数、不写存储、pointerup 落盘", () => {
  it("拖拽跟手：pointermove 只改 CSS 变量 / aria / 读数（rAF 合帧），不写 store 与 localStorage", () => {
    const { container } = render(<SidebarHarness />);
    const hit = sep(container);
    const main = appMain(container);
    const setItem = vi.spyOn(localStorage, "setItem");

    enter(hit);
    down(hit, 300);
    expect(document.body.classList.contains("panel-resizing")).toBe(true);

    // 同一帧内两次移动：只应合帧到最后一帧的 290
    move(hit, 310);
    move(hit, 330);
    expect(useUI.getState().sidebarWidth).toBe(260);
    expect(setItem).not.toHaveBeenCalled();
    // 拖动开始后浮层为实时读数
    const dragPop = pop(container)!;
    expect(dragPop.classList.contains("panel-resizer-pop--drag")).toBe(true);
    expect(dragPop.textContent).toContain("左栏");

    advance(16);
    expect(main.style.getPropertyValue("--sidebar-width")).toBe("290px");
    expect(hit.getAttribute("aria-valuenow")).toBe("290");
    expect(pop(container)!.querySelector(".panel-resizer-value")!.textContent).toBe("290");
    expect(useUI.getState().sidebarWidth).toBe(260); // 仍未落盘
    expect(setItem).not.toHaveBeenCalled();

    // 松手：落盘 + 3s 恢复入口
    up(hit, 330);
    expect(document.body.classList.contains("panel-resizing")).toBe(false);
    expect(useUI.getState().sidebarWidth).toBe(290);
    expect(JSON.parse(localStorage.getItem("inkling-ui")!).sidebarWidth).toBe(290);
    const released = pop(container)!;
    expect(released.classList.contains("panel-resizer-pop--released-custom")).toBe(true);
    expect(released.querySelector(".panel-resizer-value")!.textContent).toBe("290");
    expect(released.querySelector<HTMLButtonElement>(".panel-resizer-reset")!.tabIndex).toBe(-1);

    advance(T.releaseLifetimeMs);
    expect(pop(container)).toBeNull();
  });

  it("松手后浏览器补发的 pointerleave 不截断 3s 生命周期；重新进入浮层才暂停、离开走 400ms 宽限", () => {
    useUI.setState({ sidebarWidth: 288 });
    const { container } = render(<SidebarHarness />);
    const hit = sep(container);
    down(hit, 300);
    move(hit, 330);
    advance(16);
    up(hit, 330);
    const released = pop(container)!;
    expect(released.classList.contains("panel-resizer-pop--released-custom")).toBe(true);
    // 真实 Chromium：pointerup 释放隐式捕获后同帧补发 hit/root 的 pointerleave
    leave(hit, document.body);
    leave(rootOf(container), document.body);
    advance(2500);
    expect(pop(container)).not.toBeNull();
    expect(pop(container)!.classList.contains("is-leaving")).toBe(false);
    advance(T.releaseLifetimeMs - 2500);
    expect(pop(container)).toBeNull();

    // 再次拖拽：松手后指针移回浮层 → 暂停；从浮层离开到外部 → 400ms 宽限 + 160ms 退场
    down(hit, 300);
    move(hit, 330);
    advance(16);
    up(hit, 330);
    leave(hit, document.body);
    leave(rootOf(container), document.body);
    advance(1000);
    const again = pop(container)!;
    fireEvent.pointerOver(again, { pointerType: "mouse", pointerId: 1, relatedTarget: document.body });
    advance(5000);
    expect(pop(container)).not.toBeNull();
    expect(pop(container)!.classList.contains("is-leaving")).toBe(false);
    leave(again, document.body);
    advance(T.leaveGraceMs - 1);
    expect(pop(container)).not.toBeNull();
    expect(pop(container)!.classList.contains("is-leaving")).toBe(false);
    advance(1);
    expect(pop(container)!.classList.contains("is-leaving")).toBe(true);
    advance(T.exitMs);
    expect(pop(container)).toBeNull();
  });

  it("窄窗贴着可视上限拖动（可视宽度未变）不覆盖已存偏好", () => {
    useUI.setState({ sidebarWidth: 420 });
    const { container } = render(<SidebarHarness visualWidth={320} max={320} />);
    const hit = sep(container);
    const setItem = vi.spyOn(localStorage, "setItem");
    down(hit, 300);
    move(hit, 310); // raw = 330 → clamp 320，与起始可视宽度一致
    advance(16);
    up(hit, 310);
    expect(useUI.getState().sidebarWidth).toBe(420);
    expect(setItem).not.toHaveBeenCalled();
    // 仍有松手读数（≠ 默认宽度）供用户复位
    expect(pop(container)!.classList.contains("panel-resizer-pop--released-custom")).toBe(true);
  });

  it("键盘聚焦后指针点击分隔条：切回指针模态，清掉键盘浮层与聚焦环；再按方向键可重新进入键盘模态", () => {
    const { container } = render(<SidebarHarness />);
    const hit = sep(container);
    const root = rootOf(container);
    act(() => hit.focus());
    expect(root.classList.contains("panel-resizer--keyboard")).toBe(true);
    expect(pop(container)!.classList.contains("panel-resizer-pop--keyboard")).toBe(true);

    down(hit, 300);
    move(hit, 302); // <3px 点击
    up(hit, 302);
    expect(root.classList.contains("panel-resizer--keyboard")).toBe(false);
    advance(T.exitMs);
    expect(pop(container)).toBeNull();
    expect(document.activeElement).toBe(hit);

    fireEvent.keyDown(hit, { key: "ArrowRight" });
    expect(pop(container)!.classList.contains("panel-resizer-pop--keyboard")).toBe(true);
    expect(root.classList.contains("panel-resizer--keyboard")).toBe(true);
  });

  it("拖动过程不触发父组件重渲染（除拖动开始那一次外）", () => {
    let renders = 0;
    function CountingHarness() {
      renders += 1;
      return <SidebarHarness />;
    }
    const { container } = render(<CountingHarness />);
    const hit = sep(container);
    down(hit, 300);
    move(hit, 320); // 进入拖动（一次状态切换）
    const afterDragStart = renders;
    for (const x of [325, 330, 340, 350]) {
      move(hit, x);
      advance(16);
    }
    expect(renders).toBe(afterDragStart);
    expect(appMain(container).style.getPropertyValue("--sidebar-width")).toBe("310px");
    up(hit, 350);
  });

  it("位移 < 3px 视为点击：只聚焦分隔条，不改变宽度、不写存储、无浮层", () => {
    const { container } = render(<SidebarHarness />);
    const hit = sep(container);
    const setItem = vi.spyOn(localStorage, "setItem");
    enter(hit);
    down(hit, 300);
    move(hit, 302.5);
    up(hit, 302.5);
    expect(useUI.getState().sidebarWidth).toBe(260);
    expect(setItem).not.toHaveBeenCalled();
    expect(document.body.classList.contains("panel-resizing")).toBe(false);
    expect(pop(container)).toBeNull();
    expect(document.activeElement).toBe(hit);
    // 指针点击获得的焦点不进入持久键盘提示态
    expect(rootOf(container).classList.contains("panel-resizer--keyboard")).toBe(false);
  });

  it("键盘待提交宽度在开始拖动前立即落盘，旧防抖计时器不会在拖动中写入", () => {
    const { container } = render(<SidebarHarness />);
    const hit = sep(container);
    act(() => hit.focus());
    fireEvent.keyDown(hit, { key: "ArrowRight" }); // 待提交 268
    expect(useUI.getState().sidebarWidth).toBe(260);

    down(hit, 300);
    expect(useUI.getState().sidebarWidth).toBe(268); // pointerdown 先 flush
    move(hit, 320);
    advance(16);
    advance(T.keyboardCommitDebounceMs + 50); // 原防抖窗口已过：拖动中不得再写 store
    expect(useUI.getState().sidebarWidth).toBe(268);
    expect(appMain(container).style.getPropertyValue("--sidebar-width")).toBe("288px");

    up(hit, 320);
    expect(useUI.getState().sidebarWidth).toBe(288);
  });

  it("触屏双击（两次 <3px 点击）复位并持久化", () => {
    useUI.setState({ sidebarWidth: 300 });
    const { container } = render(<SidebarHarness />);
    const hit = sep(container);
    down(hit, 300, { pointerType: "touch", pointerId: 11 });
    up(hit, 300, { pointerType: "touch", pointerId: 11 });
    advance(120);
    expect(useUI.getState().sidebarWidth).toBe(300); // 第一次点击不改变宽度

    down(hit, 300, { pointerType: "touch", pointerId: 12 });
    up(hit, 300, { pointerType: "touch", pointerId: 12 });
    expect(useUI.getState().sidebarWidth).toBe(260);
    expect(JSON.parse(localStorage.getItem("inkling-ui")!).sidebarWidth).toBe(260);
    expect(pop(container)!.classList.contains("panel-resizer-pop--confirm")).toBe(true);
  });

  it("松手等于默认宽度：显示「左栏 260 px」、无复位按钮，800ms 后淡出并持久化", () => {
    useUI.setState({ sidebarWidth: 288 });
    const { container } = render(<SidebarHarness />);
    const hit = sep(container);
    down(hit, 300);
    move(hit, 272); // dx = -28 → 260
    advance(16);
    up(hit, 272);
    expect(useUI.getState().sidebarWidth).toBe(260);
    expect(JSON.parse(localStorage.getItem("inkling-ui")!).sidebarWidth).toBe(260);
    const released = pop(container)!;
    expect(released.classList.contains("panel-resizer-pop--released-default")).toBe(true);
    expect(released.textContent).toContain("左栏");
    expect(released.querySelector(".panel-resizer-value")!.textContent).toBe("260");
    expect(released.querySelector(".panel-resizer-reset")).toBeNull();
    advance(T.defaultReadoutLifetimeMs);
    expect(pop(container)).toBeNull();
  });

  it("触屏拖动：松手回执生命周期 4s（pointerleave 不提前收掉），并可通过浮层按钮复位", () => {
    useUI.setState({ sidebarWidth: 288 });
    const { container } = render(<SidebarHarness />);
    const hit = sep(container);
    down(hit, 300, { pointerType: "touch", pointerId: 7 });
    move(hit, 330, { pointerType: "touch", pointerId: 7 });
    advance(16);
    up(hit, 330, { pointerType: "touch", pointerId: 7 });
    // 触屏抬手后浏览器补发 pointerleave
    leave(hit, document.body, "touch");
    leave(rootOf(container), document.body, "touch");

    const released = pop(container)!;
    expect(released.classList.contains("panel-resizer-pop--released-custom")).toBe(true);
    expect(useUI.getState().sidebarWidth).toBe(318);
    advance(T.touchReleaseLifetimeMs - 500);
    expect(pop(container)).not.toBeNull();
    expect(pop(container)!.classList.contains("is-leaving")).toBe(false);
    // 触屏可通过浮层按钮完成复位（4s 窗口内点击）
    const btn = pop(container)!.querySelector<HTMLButtonElement>(".panel-resizer-reset")!;
    fireEvent.click(btn);
    expect(useUI.getState().sidebarWidth).toBe(260);
    expect(pop(container)!.classList.contains("panel-resizer-pop--confirm")).toBe(true);
    advance(T.confirmLifetimeMs);
    expect(pop(container)).toBeNull();
  });

  it("触屏轻点浮层读数不会永久暂停倒计时（仍按 4s 生命周期淡出）", () => {
    useUI.setState({ sidebarWidth: 288 });
    const { container } = render(<SidebarHarness />);
    const hit = sep(container);
    down(hit, 300, { pointerType: "touch", pointerId: 21 });
    move(hit, 330, { pointerType: "touch", pointerId: 21 });
    advance(16);
    up(hit, 330, { pointerType: "touch", pointerId: 21 });
    const released = pop(container)!;
    // 手指轻点读数区：pointerenter(touch) 不是 hover，不得暂停倒计时
    fireEvent.pointerOver(released, { pointerType: "touch", pointerId: 22, relatedTarget: hit });
    leave(released, document.body, "touch");
    advance(T.touchReleaseLifetimeMs - 1);
    expect(pop(container)!.classList.contains("is-leaving")).toBe(true);
    advance(1 + T.exitMs);
    expect(pop(container)).toBeNull();
  });

  it("鼠标在复位按钮上按下后拖出组件再松手（未触发 click）：走离开宽限淡出，不永久暂停", () => {
    useUI.setState({ sidebarWidth: 288 });
    const { container } = render(<SidebarHarness />);
    const hit = sep(container);
    enter(hit);
    advance(T.dwellMs);
    const btn = pop(container)!.querySelector<HTMLButtonElement>(".panel-resizer-reset")!;
    fireEvent.pointerDown(btn, { pointerType: "mouse", pointerId: 1, clientX: 100, clientY: 100 });
    // 拖出组件：root pointerleave 记录 leaveAfterPress；随后松手（文档捕获 pointerup，不产生 click）
    leave(rootOf(container), document.body);
    fireEvent.pointerUp(document.body, { pointerType: "mouse", pointerId: 1 });
    advance(T.leaveGraceMs);
    expect(pop(container)!.classList.contains("is-leaving")).toBe(true);
    advance(T.exitMs);
    expect(pop(container)).toBeNull();
    expect(useUI.getState().sidebarWidth).toBe(288);
  });

  it("触屏在复位按钮按下后滑出松手（无 click）：恢复剩余倒计时并按 4s 生命周期淡出", () => {
    useUI.setState({ sidebarWidth: 288 });
    const { container } = render(<SidebarHarness />);
    const hit = sep(container);
    down(hit, 300, { pointerType: "touch", pointerId: 31 });
    move(hit, 330, { pointerType: "touch", pointerId: 31 });
    advance(16);
    up(hit, 330, { pointerType: "touch", pointerId: 31 });
    const btn = pop(container)!.querySelector<HTMLButtonElement>(".panel-resizer-reset")!;

    fireEvent.pointerDown(btn, { pointerType: "touch", pointerId: 32 });
    advance(1000); // 按住期间暂停
    leave(rootOf(container), document.body, "touch"); // 手指滑出组件
    fireEvent.pointerUp(document.body, { pointerType: "touch", pointerId: 32 }); // 无 click
    // 恢复暂停前的剩余时长（4s - 160ms 退场）
    advance(T.touchReleaseLifetimeMs - T.exitMs - 1);
    expect(pop(container)).not.toBeNull();
    expect(pop(container)!.classList.contains("is-leaving")).toBe(false);
    advance(1);
    expect(pop(container)!.classList.contains("is-leaving")).toBe(true);
    advance(T.exitMs);
    expect(pop(container)).toBeNull();
  });

  it("鼠标在浮层内按下按钮后移开松手（无 click、仍在浮层上）：保持暂停；离开浮层才走 400ms 宽限", () => {
    useUI.setState({ sidebarWidth: 288 });
    const { container } = render(<SidebarHarness />);
    const hit = sep(container);
    enter(hit);
    advance(T.dwellMs);
    const popEl = pop(container)!;
    const btn = popEl.querySelector<HTMLButtonElement>(".panel-resizer-reset")!;

    fireEvent.pointerOut(hit, { pointerType: "mouse", pointerId: 1, relatedTarget: popEl });
    fireEvent.pointerOver(popEl, { pointerType: "mouse", pointerId: 1, relatedTarget: hit });
    fireEvent.pointerDown(btn, { pointerType: "mouse", pointerId: 1, clientX: 100, clientY: 100 });
    advance(300);
    fireEvent.pointerUp(document.body, { pointerType: "mouse", pointerId: 1 }); // 松开但未触发 click
    advance(5000);
    expect(pop(container)).not.toBeNull();
    expect(pop(container)!.classList.contains("is-leaving")).toBe(false);

    leave(popEl, document.body);
    advance(T.leaveGraceMs - 1);
    expect(pop(container)!.classList.contains("is-leaving")).toBe(false);
    advance(1);
    expect(pop(container)!.classList.contains("is-leaving")).toBe(true);
    advance(T.exitMs);
    expect(pop(container)).toBeNull();
  });

  it("右键菜单（含触屏长按）：两项复位入口都可用", () => {
    useUI.setState({ sidebarWidth: 320, outlineWidth: 300 });
    const { container } = render(<DualHarness />);
    const hit = sep(container, "sidebar");
    fireEvent.contextMenu(hit, { clientX: 120, clientY: 80 });
    const menu = container.querySelector<HTMLElement>(".panel-resizer-menu")!;
    expect(menu).not.toBeNull();
    expect(menu.getAttribute("role")).toBe("menu");
    const items = Array.from(menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'));
    expect(items.map((b) => b.textContent)).toEqual(["恢复默认宽度", "恢复左右栏默认宽度"]);

    fireEvent.click(items[0]);
    expect(container.querySelector(".panel-resizer-menu")).toBeNull();
    expect(useUI.getState().sidebarWidth).toBe(260);
    expect(useUI.getState().outlineWidth).toBe(300); // 只复位本栏
    expect(JSON.parse(localStorage.getItem("inkling-ui")!).sidebarWidth).toBe(260);
    expect(pop(container)!.textContent).toContain("已恢复默认");

    // 再次右键 → 恢复左右栏默认宽度
    fireEvent.contextMenu(hit, { clientX: 120, clientY: 80 });
    const items2 = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'));
    fireEvent.click(items2[1]);
    expect(useUI.getState().sidebarWidth).toBe(260);
    expect(useUI.getState().outlineWidth).toBe(230);
    const persisted = JSON.parse(localStorage.getItem("inkling-ui")!);
    expect(persisted.sidebarWidth).toBe(260);
    expect(persisted.outlineWidth).toBe(230);
  });

  it("键盘打开菜单后点击外部（遮罩）：菜单/遮罩关闭、无键盘态与焦点环残留，焦点回到分隔条；随后悬停可正常弹提示", () => {
    const { container } = render(<SidebarHarness />);
    const hit = sep(container);
    const root = rootOf(container);
    act(() => hit.focus());
    expect(root.classList.contains("panel-resizer--keyboard")).toBe(true);

    fireEvent.keyDown(hit, { key: "ContextMenu" });
    const menu = container.querySelector<HTMLElement>(".panel-resizer-menu")!;
    const backdrop = container.querySelector<HTMLElement>(".panel-resizer-menu-backdrop")!;
    expect(menu).not.toBeNull();
    expect(document.activeElement?.getAttribute("role")).toBe("menuitem");

    // mousedown 不得直接卸载遮罩（否则 mouseup/click 会穿透到下层编辑器）；关闭发生在 click
    fireEvent.mouseDown(backdrop);
    expect(container.querySelector(".panel-resizer-menu")).not.toBeNull();
    fireEvent.click(backdrop);
    expect(container.querySelector(".panel-resizer-menu")).toBeNull();
    expect(container.querySelector(".panel-resizer-menu-backdrop")).toBeNull();
    expect(root.classList.contains("panel-resizer--keyboard")).toBe(false);
    expect(document.activeElement).toBe(hit);

    // 关键竞态：旧键盘浮层可能仍在 160ms 退场中，此时指针立刻移入热区也必须能进入 dwell，
    // 否则 overlayRef 非空会吞掉 pointerenter，退场后也不会再触发（Linux 快速路径曾挂掉 R9）
    enter(hit);
    advance(T.exitMs);
    expect(pop(container)).toBeNull();
    advance(T.dwellMs - T.exitMs);
    expect(pop(container)!.classList.contains("panel-resizer-pop--hint")).toBe(true);
  });

  it("已处于键盘态时右键打开菜单再点外部关闭：键盘态收敛且焦点不落到编辑器", () => {
    const { container } = render(<SidebarHarness />);
    const hit = sep(container);
    const root = rootOf(container);
    act(() => hit.focus());
    fireEvent.contextMenu(hit, { clientX: 100, clientY: 100 });
    const backdrop = container.querySelector<HTMLElement>(".panel-resizer-menu-backdrop")!;
    fireEvent.mouseDown(backdrop);
    fireEvent.click(backdrop);
    expect(container.querySelector(".panel-resizer-menu")).toBeNull();
    expect(container.querySelector(".panel-resizer-menu-backdrop")).toBeNull();
    expect(root.classList.contains("panel-resizer--keyboard")).toBe(false);
    expect(document.activeElement).toBe(hit);
    advance(T.exitMs);
    expect(pop(container)).toBeNull();
  });

  it("菜单打开时 Tab / Shift+Tab 关闭菜单与遮罩并把焦点交还分隔条（键盘模态）", () => {
    const { container } = render(<SidebarHarness />);
    const hit = sep(container);
    const root = rootOf(container);

    for (const shiftKey of [false, true]) {
      fireEvent.contextMenu(hit, { clientX: 100, clientY: 100 });
      const item = container.querySelector<HTMLElement>('[role="menuitem"]')!;
      expect(document.activeElement).toBe(item);
      fireEvent.keyDown(item, { key: "Tab", shiftKey });
      expect(container.querySelector(".panel-resizer-menu")).toBeNull();
      expect(container.querySelector(".panel-resizer-menu-backdrop")).toBeNull();
      expect(document.activeElement).toBe(hit);
      expect(root.classList.contains("panel-resizer--keyboard")).toBe(true);
      // 再按一次 Tab 正常离开分隔条（键盘浮层收起、焦点外移）
      fireEvent.keyDown(hit, { key: "Tab" });
    }
  });

  it("菜单打开时焦点程序化移出菜单：关闭菜单并收敛键盘态（不抢回焦点）", () => {
    const { container } = render(<SidebarHarness />);
    const hit = sep(container);
    const root = rootOf(container);
    act(() => hit.focus());
    fireEvent.keyDown(hit, { key: "ContextMenu" });
    const outside = document.createElement("button");
    document.body.appendChild(outside);
    act(() => outside.focus());
    expect(container.querySelector(".panel-resizer-menu")).toBeNull();
    expect(root.classList.contains("panel-resizer--keyboard")).toBe(false);
    expect(document.activeElement).toBe(outside);
    outside.remove();
  });

  it("菜单项点击/ Escape 关闭路径：键盘菜单返回键盘模态，指针菜单返回指针模态", () => {
    const { container } = render(<SidebarHarness />);
    const hit = sep(container);
    const root = rootOf(container);

    // 键盘打开 → Escape → 回到键盘模态
    act(() => hit.focus());
    fireEvent.keyDown(hit, { key: "F10", shiftKey: true });
    const item = container.querySelector<HTMLElement>('[role="menuitem"]')!;
    fireEvent.keyDown(item, { key: "Escape" });
    expect(container.querySelector(".panel-resizer-menu")).toBeNull();
    expect(document.activeElement).toBe(hit);
    expect(root.classList.contains("panel-resizer--keyboard")).toBe(true);

    // 指针右键打开 → Escape → 指针模态（无键盘态）
    fireEvent.contextMenu(hit, { clientX: 120, clientY: 80 });
    const item2 = container.querySelector<HTMLElement>('[role="menuitem"]')!;
    fireEvent.keyDown(item2, { key: "Escape" });
    expect(container.querySelector(".panel-resizer-menu")).toBeNull();
    expect(document.activeElement).toBe(hit);
    expect(root.classList.contains("panel-resizer--keyboard")).toBe(false);
  });

  it("触屏长按 500ms 唤出右键菜单，且不误触发拖动", () => {
    useUI.setState({ sidebarWidth: 288 });
    const { container } = render(<SidebarHarness />);
    const hit = sep(container);
    down(hit, 300, { pointerType: "touch", pointerId: 9 });
    advance(T.longPressMs - 1);
    expect(container.querySelector(".panel-resizer-menu")).toBeNull();
    advance(1);
    expect(container.querySelector(".panel-resizer-menu")).not.toBeNull();
    expect(useUI.getState().sidebarWidth).toBe(288);
    expect(document.body.classList.contains("panel-resizing")).toBe(false);
  });
});

describe("#473 复位四入口与宽度过渡", () => {
  it("双击分隔条：180ms 归位过渡 + 持久化 + 1.2s「已恢复默认」回执", () => {
    useUI.setState({ sidebarWidth: 300 });
    const { container } = render(<SidebarHarness />);
    const hit = sep(container);
    const panel = container.querySelector<HTMLElement>(".sidebar")!;
    fireEvent.doubleClick(hit);
    expect(useUI.getState().sidebarWidth).toBe(260);
    expect(JSON.parse(localStorage.getItem("inkling-ui")!).sidebarWidth).toBe(260);
    expect(panel.classList.contains("panel-width-animating")).toBe(true);
    expect(appMain(container).style.getPropertyValue("--sidebar-width")).toBe("260px");
    expect(pop(container)!.textContent).toContain("已恢复默认");

    advance(T.widthResetAnimationMs + 40);
    expect(panel.classList.contains("panel-width-animating")).toBe(false);
    advance(T.confirmLifetimeMs);
    expect(pop(container)).toBeNull();
  });

  it("另一栏复位不覆盖本栏尚未落盘的键盘调整；连续复位按元素重置过渡计时", () => {
    useUI.setState({ sidebarWidth: 300, outlineWidth: 230 });
    const { container } = render(<DualHarness />);
    const outlineHit = sep(container, "outline");
    act(() => outlineHit.focus());
    fireEvent.keyDown(outlineHit, { key: "ArrowLeft" }); // 右栏待提交 238（200ms 防抖中）
    expect(outlineHit.getAttribute("aria-valuenow")).toBe("238");

    fireEvent.doubleClick(sep(container, "sidebar"));
    expect(useUI.getState().sidebarWidth).toBe(260);
    expect(outlineHit.getAttribute("aria-valuenow")).toBe("238");
    expect(appMain(container).style.getPropertyValue("--outline-width")).toBe("238px");

    advance(T.keyboardCommitDebounceMs);
    expect(useUI.getState().outlineWidth).toBe(238);
    expect(appMain(container).style.getPropertyValue("--outline-width")).toBe("238px");
    expect(appMain(container).style.getPropertyValue("--sidebar-width")).toBe("260px");

    // 连续两次复位：第二次计时器不被第一次的移除计时提前摘类
    const sidebarPanel = container.querySelector<HTMLElement>(".sidebar")!;
    fireEvent.doubleClick(sep(container, "sidebar")); // t=0，首次移除计时 220ms
    advance(150);
    fireEvent.doubleClick(sep(container, "sidebar")); // t=150，重置后应到 370ms 才移除
    advance(80); // t=230：已过首次 220ms，但第二次过渡仍在进行
    expect(sidebarPanel.classList.contains("panel-width-animating")).toBe(true);
    advance(140); // t=370
    expect(sidebarPanel.classList.contains("panel-width-animating")).toBe(false);
  });

  it("浮层「恢复默认」按钮：点击即归位并持久化（指针模式按钮 tabindex=-1）", () => {
    useUI.setState({ sidebarWidth: 300 });
    const { container } = render(<SidebarHarness />);
    const hit = sep(container);
    enter(hit);
    advance(T.dwellMs);
    const btn = pop(container)!.querySelector<HTMLButtonElement>(".panel-resizer-reset")!;
    expect(btn.tabIndex).toBe(-1);
    fireEvent.click(btn);
    expect(useUI.getState().sidebarWidth).toBe(260);
    expect(JSON.parse(localStorage.getItem("inkling-ui")!).sidebarWidth).toBe(260);
    expect(pop(container)!.classList.contains("panel-resizer-pop--confirm")).toBe(true);
    expect(document.activeElement).toBe(hit); // 焦点还给分隔条（指针态）
    advance(T.confirmLifetimeMs);
    expect(pop(container)).toBeNull();
  });

  it("复位按钮聚焦时方向键回到默认宽度：按钮卸载前焦点回到分隔条、无键盘态/焦点环残留，方向键可继续调整", () => {
    useUI.setState({ sidebarWidth: 268, panelResizeHintSeen: true });
    const { container } = render(<SidebarHarness />);
    const hit = sep(container);
    const root = rootOf(container);
    act(() => hit.focus());
    const btn = pop(container)!.querySelector<HTMLButtonElement>(".panel-resizer-reset")!;
    act(() => btn.focus());
    expect(document.activeElement).toBe(btn);
    expect(root.classList.contains("panel-resizer--keyboard")).toBe(true);

    fireEvent.keyDown(btn, { key: "ArrowLeft" });
    expect(hit.getAttribute("aria-valuenow")).toBe("260");
    expect(document.activeElement).toBe(hit);
    expect(root.classList.contains("panel-resizer--keyboard")).toBe(false);
    advance(T.exitMs);
    expect(pop(container)).toBeNull();
    advance(T.keyboardCommitDebounceMs);
    expect(useUI.getState().sidebarWidth).toBe(260);

    // 方向键仍可继续调整（重新进入键盘模态）
    fireEvent.keyDown(hit, { key: "ArrowRight" });
    expect(hit.getAttribute("aria-valuenow")).toBe("268");
    expect(root.classList.contains("panel-resizer--keyboard")).toBe(true);
    expect(pop(container)!.classList.contains("panel-resizer-pop--keyboard")).toBe(true);
    advance(T.keyboardCommitDebounceMs);
    expect(useUI.getState().sidebarWidth).toBe(268);
  });

  it("指针态浮层复位按钮获得焦点后按方向键：不丢焦点，切到键盘模态并继续调宽", () => {
    useUI.setState({ sidebarWidth: 288 });
    const { container } = render(<SidebarHarness />);
    const hit = sep(container);
    const root = rootOf(container);
    enter(hit);
    advance(T.dwellMs); // custom-ready（指针态，button tabindex=-1）
    const btn = pop(container)!.querySelector<HTMLButtonElement>(".panel-resizer-reset")!;
    expect(root.classList.contains("panel-resizer--keyboard")).toBe(false);
    act(() => btn.focus());
    expect(document.activeElement).toBe(btn);

    fireEvent.keyDown(btn, { key: "ArrowRight" });
    expect(hit.getAttribute("aria-valuenow")).toBe("296");
    expect(document.activeElement).toBe(hit);
    expect(root.classList.contains("panel-resizer--keyboard")).toBe(true);
    expect(pop(container)!.classList.contains("panel-resizer-pop--keyboard")).toBe(true);
  });

  it("键盘 Enter 复位：立即落盘，1.2s 回执后因仍聚焦回到键盘提示（默认宽度无复位按钮）", () => {
    useUI.setState({ sidebarWidth: 300 });
    const { container } = render(<SidebarHarness />);
    const hit = sep(container);
    act(() => hit.focus());
    expect(pop(container)!.textContent).toContain("←/→ 调整 · Enter 恢复默认");
    // 键盘聚焦 + 已自定义：复位按钮可 Tab 到达
    expect(container.querySelector<HTMLButtonElement>(".panel-resizer-reset")!.tabIndex).toBe(0);

    fireEvent.keyDown(hit, { key: "Enter" });
    expect(useUI.getState().sidebarWidth).toBe(260);
    expect(JSON.parse(localStorage.getItem("inkling-ui")!).sidebarWidth).toBe(260);
    expect(pop(container)!.textContent).toContain("已恢复默认");
    advance(T.confirmLifetimeMs);
    const restored = pop(container)!;
    expect(restored).not.toBeNull();
    expect(restored.textContent).toContain("←/→ 调整 · Enter 恢复默认");
    expect(restored.querySelector(".panel-resizer-reset")).toBeNull();
  });
});

describe("#473 键盘可达与无障碍属性", () => {
  it("分隔条具备 separator 语义与 aria 范围；←/→ ±8、Shift ±24、Home/End 到边界，200ms 防抖落盘", () => {
    const { container } = render(<SidebarHarness />);
    const hit = sep(container);
    expect(hit.getAttribute("role")).toBe("separator");
    expect(hit.getAttribute("tabindex")).toBe("0");
    expect(hit.getAttribute("aria-orientation")).toBe("vertical");
    expect(hit.getAttribute("aria-label")).toBe("调整侧边栏宽度");
    expect(hit.getAttribute("aria-valuemin")).toBe("200");
    expect(hit.getAttribute("aria-valuemax")).toBe("420");
    expect(hit.getAttribute("aria-valuenow")).toBe("260");

    act(() => hit.focus());
    const setItem = vi.spyOn(localStorage, "setItem");
    fireEvent.keyDown(hit, { key: "ArrowRight" });
    expect(hit.getAttribute("aria-valuenow")).toBe("268");
    expect(appMain(container).style.getPropertyValue("--sidebar-width")).toBe("268px");
    // 防抖期间不写存储
    expect(useUI.getState().sidebarWidth).toBe(260);
    expect(setItem).not.toHaveBeenCalled();
    advance(T.keyboardCommitDebounceMs - 1);
    expect(useUI.getState().sidebarWidth).toBe(260);
    advance(1);
    expect(useUI.getState().sidebarWidth).toBe(268);
    expect(JSON.parse(localStorage.getItem("inkling-ui")!).sidebarWidth).toBe(268);

    fireEvent.keyDown(hit, { key: "ArrowRight", shiftKey: true });
    expect(hit.getAttribute("aria-valuenow")).toBe("292");
    fireEvent.keyDown(hit, { key: "ArrowLeft" });
    expect(hit.getAttribute("aria-valuenow")).toBe("284");
    advance(T.keyboardCommitDebounceMs);
    expect(useUI.getState().sidebarWidth).toBe(284);

    fireEvent.keyDown(hit, { key: "Home" });
    expect(hit.getAttribute("aria-valuenow")).toBe("200");
    advance(T.keyboardCommitDebounceMs);
    expect(useUI.getState().sidebarWidth).toBe(200);
    fireEvent.keyDown(hit, { key: "End" });
    expect(hit.getAttribute("aria-valuenow")).toBe("420");
    advance(T.keyboardCommitDebounceMs);
    expect(useUI.getState().sidebarWidth).toBe(420);
  });

  it("右栏方向键按分隔条空间方向移动：← 变宽、→ 变窄", () => {
    const { container } = render(<OutlineHarness />);
    const hit = sep(container, "outline");
    expect(hit.getAttribute("aria-label")).toBe("调整大纲栏宽度");
    expect(hit.getAttribute("aria-valuenow")).toBe("230");
    act(() => hit.focus());
    fireEvent.keyDown(hit, { key: "ArrowLeft" });
    expect(hit.getAttribute("aria-valuenow")).toBe("238");
    fireEvent.keyDown(hit, { key: "ArrowRight" });
    expect(hit.getAttribute("aria-valuenow")).toBe("230");
    fireEvent.keyDown(hit, { key: "End" });
    expect(hit.getAttribute("aria-valuenow")).toBe("400");
    advance(T.keyboardCommitDebounceMs);
    expect(useUI.getState().outlineWidth).toBe(400);
  });

  it("aria-valuemax 受当前视口最大可拖宽度约束（End 不越过上限）", () => {
    const { container } = render(<SidebarHarness max={320} />);
    const hit = sep(container);
    expect(hit.getAttribute("aria-valuemax")).toBe("320");
    act(() => hit.focus());
    fireEvent.keyDown(hit, { key: "End" });
    expect(hit.getAttribute("aria-valuenow")).toBe("320");
  });

  it("键盘焦点常驻浮层：按钮可 Tab 到达（程序聚焦），失焦后退出键盘态并 flush 待提交宽度", () => {
    useUI.setState({ sidebarWidth: 300 });
    const { container } = render(<SidebarHarness />);
    const hit = sep(container);
    act(() => hit.focus());
    const root = rootOf(container);
    expect(root.classList.contains("panel-resizer--keyboard")).toBe(true);
    const btn = pop(container)!.querySelector<HTMLButtonElement>(".panel-resizer-reset")!;
    expect(btn.tabIndex).toBe(0);

    // 键盘调整后尚未到 200ms 防抖就失焦：立即落盘
    fireEvent.keyDown(hit, { key: "ArrowLeft" });
    expect(hit.getAttribute("aria-valuenow")).toBe("292");
    act(() => {
      fireEvent.blur(hit, { relatedTarget: document.body });
    });
    expect(useUI.getState().sidebarWidth).toBe(292);
    expect(pop(container)!.classList.contains("is-leaving")).toBe(true);
    advance(T.exitMs);
    expect(pop(container)).toBeNull();
  });

  it("焦点在浮层复位按钮上时保持键盘态（overlay 常驻）；按钮 Enter 激活复位后回到分隔条", () => {
    useUI.setState({ sidebarWidth: 300 });
    const { container } = render(<SidebarHarness />);
    const hit = sep(container);
    act(() => hit.focus());
    const btn = pop(container)!.querySelector<HTMLButtonElement>(".panel-resizer-reset")!;
    act(() => btn.focus());
    expect(pop(container)).not.toBeNull();
    expect(rootOf(container).classList.contains("panel-resizer--keyboard")).toBe(true);

    fireEvent.click(btn, { detail: 0 });
    expect(useUI.getState().sidebarWidth).toBe(260);
    expect(document.activeElement).toBe(hit);
    expect(pop(container)!.textContent).toContain("已恢复默认");
  });
});
