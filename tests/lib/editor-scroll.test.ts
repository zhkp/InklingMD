// 编辑器滚动定位辅助（#500 复审）单测：
// 覆盖 zoom 解析、坐标换算、视口内早退、底部夹取、reduced-motion 直跳、
// 连续定位取消旧缓动帧（含早退路径也必须停掉旧动画）与异常/断连保护。
// 几何值全部通过实例 stub 提供，断言真实的 scrollTop 变化与帧调度。

import { afterEach, describe, expect, it, vi } from "vitest";
import type { EditorView } from "@milkdown/kit/prose/view";
import { getScrollZoom, scrollProsePosIntoView } from "../../src/lib/editor-scroll";

function makeRect(top: number, height: number): DOMRect {
  return {
    top,
    bottom: top + height,
    height,
    left: 0,
    right: 400,
    width: 400,
    x: 0,
    y: top,
    toJSON: () => ({}),
  } as DOMRect;
}

interface ScrollerFixture {
  scroller: HTMLElement;
  contentDOM: HTMLElement;
  coords: { top: number; bottom: number };
  setScrollTop: (v: number) => void;
  getScrollTop: () => number;
}

function makeScrollerFixture(opts?: {
  scrollHeight?: number;
  clientHeight?: number;
  rectTop?: number;
  rectHeight?: number;
}): ScrollerFixture {
  const scrollHeight = opts?.scrollHeight ?? 6000;
  const clientHeight = opts?.clientHeight ?? 500;
  const rect = makeRect(opts?.rectTop ?? 100, opts?.rectHeight ?? 500);
  const scroller = document.createElement("div");
  scroller.className = "editor-scroll";
  const contentDOM = document.createElement("div");
  contentDOM.className = "ProseMirror";
  scroller.appendChild(contentDOM);
  let top = 0;
  Object.defineProperty(scroller, "clientHeight", { configurable: true, get: () => clientHeight });
  Object.defineProperty(scroller, "scrollHeight", { configurable: true, get: () => scrollHeight });
  Object.defineProperty(scroller, "scrollTop", {
    configurable: true,
    get: () => top,
    set: (v: number) => {
      top = v;
    },
  });
  scroller.getBoundingClientRect = () => rect;
  const coords = { top: rect.top, bottom: rect.top + 20 };
  return {
    scroller,
    contentDOM,
    coords,
    setScrollTop: (v: number) => {
      top = v;
    },
    getScrollTop: () => top,
  };
}

function makeView(
  fixture: ScrollerFixture,
  opts?: { docSize?: number; coordsAtPos?: (pos: number) => { top: number; bottom: number } },
): { view: EditorView; coordsAtPos: ReturnType<typeof vi.fn> } {
  const docSize = opts?.docSize ?? 1000;
  const coordsAtPos = vi.fn(
    opts?.coordsAtPos ??
      ((pos: number) => {
        void pos;
        return fixture.coords;
      }),
  );
  const view = {
    dom: fixture.contentDOM,
    state: { doc: { content: { size: docSize } } },
    coordsAtPos,
  } as unknown as EditorView;
  return { view, coordsAtPos };
}

const originalMatchMedia = window.matchMedia;
const originalRaf = window.requestAnimationFrame;
const originalCaf = window.cancelAnimationFrame;

function setReducedMotion(reduce: boolean): void {
  window.matchMedia = vi.fn((query: string) => ({
    matches: reduce && query.includes("prefers-reduced-motion"),
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

function stubZoom(zoom: string): void {
  vi.spyOn(window, "getComputedStyle").mockReturnValue({ zoom } as unknown as CSSStyleDeclaration);
}

function installFrameQueue(): {
  frames: Map<number, FrameRequestCallback>;
  requestAnimationFrame: ReturnType<typeof vi.fn>;
  cancelAnimationFrame: ReturnType<typeof vi.fn>;
} {
  let nextId = 0;
  const frames = new Map<number, FrameRequestCallback>();
  const requestAnimationFrame = vi.fn((cb: FrameRequestCallback) => {
    const id = ++nextId;
    // 模拟浏览器语义：已回调的帧不再挂在待执行队列里
    frames.set(id, (time: number) => {
      frames.delete(id);
      cb(time);
    });
    return id;
  });
  const cancelAnimationFrame = vi.fn((id: number) => {
    frames.delete(id);
  });
  window.requestAnimationFrame = requestAnimationFrame as unknown as typeof window.requestAnimationFrame;
  window.cancelAnimationFrame = cancelAnimationFrame as unknown as typeof window.cancelAnimationFrame;
  return { frames, requestAnimationFrame, cancelAnimationFrame };
}

afterEach(() => {
  vi.restoreAllMocks();
  window.matchMedia = originalMatchMedia;
  window.requestAnimationFrame = originalRaf;
  window.cancelAnimationFrame = originalCaf;
  document.body.innerHTML = "";
});

describe("getScrollZoom", () => {
  it("解析数值/百分比 zoom；非法值时按几何比例推断，最后兜底 1", () => {
    const el = document.createElement("div");
    document.body.appendChild(el);
    Object.defineProperty(el, "clientHeight", { configurable: true, get: () => 100 });
    const rect = makeRect(0, 200);
    const gs = vi.spyOn(window, "getComputedStyle");

    gs.mockReturnValue({ zoom: "125%" } as unknown as CSSStyleDeclaration);
    expect(getScrollZoom(el, rect)).toBe(1.25);

    gs.mockReturnValue({ zoom: "1.5" } as unknown as CSSStyleDeclaration);
    expect(getScrollZoom(el, rect)).toBe(1.5);

    // 非数字/空串走几何兜底：视口 200 / 布局 100 = 2
    gs.mockReturnValue({ zoom: "abc" } as unknown as CSSStyleDeclaration);
    expect(getScrollZoom(el, rect)).toBe(2);

    gs.mockReturnValue({ zoom: "" } as unknown as CSSStyleDeclaration);
    expect(getScrollZoom(el, rect)).toBe(2);

    // 几何不可用（clientHeight 0）兜底 1
    Object.defineProperty(el, "clientHeight", { configurable: true, get: () => 0 });
    expect(getScrollZoom(el, rect)).toBe(1);
  });
});

describe("scrollProsePosIntoView", () => {
  it("按 zoom 换算目标位置并放到视口约 30% 处，reduced-motion 下直接到位", () => {
    const fx = makeScrollerFixture();
    document.body.appendChild(fx.scroller);
    setReducedMotion(true);
    stubZoom("2");
    const { frames } = installFrameQueue();
    // 真实内容坐标 2000px（zoom=2 时视口坐标偏移 = 4000px）
    fx.coords.top = 100 + 4000;
    fx.coords.bottom = 100 + 4000 + 40;
    const { view, coordsAtPos } = makeView(fx);

    scrollProsePosIntoView(view, 500);

    expect(coordsAtPos).toHaveBeenCalledWith(500);
    // desired = 2000 - 500*0.3 = 1850
    expect(fx.getScrollTop()).toBe(1850);
    expect(frames.size).toBe(0);
  });

  it("目标已在视口安全边距内：不滚动且不调度新帧", () => {
    const fx = makeScrollerFixture();
    document.body.appendChild(fx.scroller);
    setReducedMotion(true);
    stubZoom("1");
    const { frames, requestAnimationFrame } = installFrameQueue();
    fx.setScrollTop(3000);
    // 目标内容位置 3100px，距视口顶 100px（> 24px 边距）
    fx.coords.top = 100 + 100;
    fx.coords.bottom = 100 + 130;
    const { view } = makeView(fx);

    scrollProsePosIntoView(view, 300);

    expect(fx.getScrollTop()).toBe(3000);
    expect(requestAnimationFrame).not.toHaveBeenCalled();
    expect(frames.size).toBe(0);
  });

  it("目标超过文档末尾与滚动最大值：pos 夹取到 doc.size，scrollTop 夹取到 maxTop", () => {
    const fx = makeScrollerFixture({ scrollHeight: 6000, clientHeight: 500, rectHeight: 500 });
    document.body.appendChild(fx.scroller);
    setReducedMotion(true);
    stubZoom("1");
    // 内容位置远超底部：posTop = 100000 → desired 远超 maxTop=5500
    fx.coords.top = 100 + 100000;
    fx.coords.bottom = 100 + 100030;
    const { view, coordsAtPos } = makeView(fx, { docSize: 1000 });

    scrollProsePosIntoView(view, 99999);

    expect(coordsAtPos).toHaveBeenCalledWith(1000);
    expect(fx.getScrollTop()).toBe(5500);
  });

  it("连续跳转取消上一帧；二次目标已在视口内时也停掉旧动画（早退不残留旧目标）", () => {
    const fx = makeScrollerFixture();
    document.body.appendChild(fx.scroller);
    setReducedMotion(false);
    stubZoom("1");
    vi.spyOn(performance, "now").mockReturnValue(1000);
    const { frames, requestAnimationFrame, cancelAnimationFrame } = installFrameQueue();
    const { view } = makeView(fx);

    // 第一次：目标内容位置 4000px（视口 0..500 外）→ 调度缓动
    fx.coords.top = 100 + 4000;
    fx.coords.bottom = 100 + 4030;
    scrollProsePosIntoView(view, 10);
    expect(requestAnimationFrame).toHaveBeenCalledTimes(1);
    expect(frames.size).toBe(1);
    const firstFrame = frames.get(1)!;

    // 推进半程（progress=0.5，easeOutCubic=0.875）：scrollTop = 3850*0.875 = 3368.75
    firstFrame(1130);
    expect(fx.getScrollTop()).toBeCloseTo(3368.75, 5);
    expect(frames.size).toBe(1);
    const pendingId = [...frames.keys()][0];
    expect(pendingId).toBe(2);

    // 第二次：新目标落在当前视口内（3368.75..3868.75）→ 早退，但必须先取消待执行帧 2
    fx.coords.top = 100 + (3500 - 3368.75);
    fx.coords.bottom = 100 + (3530 - 3368.75);
    scrollProsePosIntoView(view, 20);
    expect(cancelAnimationFrame).toHaveBeenCalledWith(2);
    expect(frames.size).toBe(0);
    expect(fx.getScrollTop()).toBeCloseTo(3368.75, 5);
    // 第二次请求没有再调度新帧（次数仍是首次 + 首次半程续帧）
    expect(requestAnimationFrame).toHaveBeenCalledTimes(2);
  });

  it("新的定位请求取消上一条缓动并收敛到新目标", () => {
    const fx = makeScrollerFixture();
    document.body.appendChild(fx.scroller);
    setReducedMotion(false);
    stubZoom("1");
    vi.spyOn(performance, "now").mockReturnValue(1000);
    const { frames, requestAnimationFrame, cancelAnimationFrame } = installFrameQueue();
    const { view } = makeView(fx);

    fx.coords.top = 100 + 4000;
    fx.coords.bottom = 100 + 4030;
    scrollProsePosIntoView(view, 10);
    expect(frames.size).toBe(1);
    const firstId = [...frames.keys()][0];

    // 第二次目标内容位置 2000px → desired = 1850，取消旧帧并调度新帧
    fx.coords.top = 100 + 2000;
    fx.coords.bottom = 100 + 2030;
    scrollProsePosIntoView(view, 30);
    expect(cancelAnimationFrame).toHaveBeenCalledWith(firstId);
    expect(requestAnimationFrame).toHaveBeenCalledTimes(2);
    expect(frames.size).toBe(1);

    // 跑到结束帧：progress=1 → scrollTop === 1850
    const lastFrame = [...frames.values()][0];
    lastFrame(1300);
    expect(fx.getScrollTop()).toBe(1850);
    expect(frames.size).toBe(0);
  });

  it("视图未挂载/坐标读取失败时不抛错也不调度动画", () => {
    const fx = makeScrollerFixture();
    // 未挂到 document 上
    stubZoom("1");
    const { frames, requestAnimationFrame } = installFrameQueue();
    const { view, coordsAtPos } = makeView(fx);
    scrollProsePosIntoView(view, 10);
    expect(coordsAtPos).not.toHaveBeenCalled();
    expect(requestAnimationFrame).not.toHaveBeenCalled();
    expect(frames.size).toBe(0);

    document.body.appendChild(fx.scroller);
    const throwing = makeView(fx, {
      coordsAtPos: () => {
        throw new RangeError("layout not ready");
      },
    });
    expect(() => scrollProsePosIntoView(throwing.view, 10)).not.toThrow();
    expect(requestAnimationFrame).not.toHaveBeenCalled();
    expect(frames.size).toBe(0);
    expect(fx.getScrollTop()).toBe(0);
  });
});
