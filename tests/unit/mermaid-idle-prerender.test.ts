// Mermaid 空闲预渲染节流测试（v2.3.4 三闸门）
//
// 背景：切到源码全部唯一的大富文本文档（实测 2 万行 ~70 张图）时缓存全
// miss，空闲队列逐张 ~150ms 全量渲染形成 ~10.5s 主线程风暴——切回后帧率
// 持续压在 6~26fps，10 秒都不恢复（逐 500ms 窗口帧率与已渲染张数严格
// 同步实测）。v2.3.4 加三闸门：静默闸门（交互/入队后静默 1500ms 才启动）、
// 间隔闸门（相邻渲染之间留 150ms）、距离闸门（只预渲染视口下方 2 屏内）。
//
// 本测试不引入真实 mermaid 渲染：stub requestIdleCallback 与
// IntersectionObserver（observe 不触发，模拟视口外），手动驱动队列泵，
// 用受控 performance.now + fake timers 断言闸门的时序与渲染行为。

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  createMermaidView,
  idlePreloadWaitMs,
  idlePreloadQuietPassed,
  resetIdlePreloadForTests,
  clearMermaidCache,
} from "../../src/components/Editor/mermaid-view";
import type { Node } from "@milkdown/kit/prose/model";
import type { NodeView } from "@milkdown/kit/prose/view";
import mermaid from "mermaid";

vi.mock("mermaid", () => ({
  default: {
    initialize: vi.fn(),
    render: vi.fn(async (id: string, _code: string) => ({
      svg: `<svg id="${id}" width="100" height="100"></svg>`,
    })),
  },
}));

vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => false }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ save: vi.fn() }));
vi.mock("../../lib/fs", () => ({ writeBinaryFile: vi.fn() }));

// IntersectionObserver stub：observe 不触发回调（模拟图表在视口外）。
// 注意：被测代码用 IntersectionObserver.prototype.observe 是否为函数
// 判断「IO 可用」，因此必须写成原型方法（实例字段不算），
// 否则会走「无 IO → 创建即渲染」分支，测不到排队逻辑。
class IdleIntersectionObserver {
  observe(): void {}
  disconnect(): void {}
  unobserve(): void {}
  constructor(_cb: (entries: unknown[]) => void) {}
}
// observe 即触发的 IO stub：模拟用户滚到图表（视口路径）
class FiringIntersectionObserver {
  constructor(private cb: (entries: unknown[]) => void) {}
  observe(target: Element): void {
    this.cb([{ isIntersecting: true, target }]);
  }
  disconnect(): void {}
  unobserve(): void {}
}
(globalThis as any).IntersectionObserver = IdleIntersectionObserver;

// requestIdleCallback stub：捕获回调由测试手动驱动
type IdleDeadline = { timeRemaining: () => number; didTimeout: boolean };
let idleCallbacks: Array<(deadline?: IdleDeadline) => void> = [];
(globalThis as any).requestIdleCallback = vi.fn((cb: (deadline?: IdleDeadline) => void) => {
  idleCallbacks.push(cb);
  return idleCallbacks.length;
});
(globalThis as any).cancelIdleCallback = vi.fn();

/** 受控时钟：performance.now 返回该值，随 flush 推进 */
let nowMs = 10_000;
let nowSpy: ReturnType<typeof vi.spyOn> | null = null;

function makeFakeNode(textContent: string): Node {
  return {
    type: { name: "code_block" },
    attrs: { language: "mermaid" },
    textContent,
    nodeSize: textContent.length + 2,
  } as unknown as Node;
}

function makeFakeView() {
  return {
    state: {
      schema: { text: vi.fn((s: string) => ({ text: s })) },
      tr: { replaceWith: vi.fn().mockReturnThis(), delete: vi.fn().mockReturnThis() },
    },
    dispatch: vi.fn(),
  } as any;
}

/** 创建视口外的 mermaid NodeView：挂到 document（isConnected）并模拟有布局 */
function createOffscreenView(src = "graph TD; A-->B"): NodeView {
  const nv = createMermaidView(makeFakeNode(src), makeFakeView(), () => 0);
  document.body.appendChild(nv.dom as HTMLElement);
  // happy-dom 无布局，offsetParent 恒为 null；队列任务视其为「容器已销毁」
  Object.defineProperty(nv.dom, "offsetParent", {
    value: document.body,
    configurable: true,
  });
  return nv;
}

/** 推进 fake 时钟并同步受控 performance.now */
async function flush(ms: number): Promise<void> {
  nowMs += ms;
  await vi.advanceTimersByTimeAsync(ms);
  // 渲染链路含多次 await（动态 import → mermaid.render → DOM 注入），
  // 再空转两轮确保微任务全部排干
  await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(0);
}

/** 驱动一个已调度的空闲槽 */
function drainIdleSlot(): void {
  const cb = idleCallbacks.shift();
  expect(cb, "期望已调度 requestIdleCallback").toBeTypeOf("function");
  cb?.({ timeRemaining: () => 50, didTimeout: false });
}

function stubRect(nv: NodeView, top: number, bottom: number): void {
  const rect = {
    top,
    bottom,
    left: 0,
    right: 100,
    width: 100,
    height: bottom - top,
    x: 0,
    y: top,
    toJSON() {
      return rect;
    },
  } as DOMRect;
  vi.spyOn(nv.dom as HTMLElement, "getBoundingClientRect").mockReturnValue(rect);
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  (globalThis as any).IntersectionObserver = IdleIntersectionObserver;
  nowMs = 10_000;
  nowSpy = vi.spyOn(performance, "now").mockImplementation(() => nowMs);
  idleCallbacks = [];
  resetIdlePreloadForTests();
  // v2.3.3 的源码缓存是模块级的：不清掉的话第二个用例起同源码
  // 全部命中缓存，mermaid.render 不会被调用，测不到渲染链路
  clearMermaidCache();
  (mermaid.render as any).mockClear();
});

afterEach(() => {
  nowSpy?.mockRestore();
  nowSpy = null;
  document.body.innerHTML = "";
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("idlePreloadWaitMs / idlePreloadQuietPassed（静默闸门纯函数）", () => {
  it("滚动停歇、交互、入队均超阈值时放行", () => {
    // now=2000：滚动距今 2000≥250，交互距今 2000≥1500，入队距今 2000≥1500
    expect(idlePreloadWaitMs(2000, 0, 0, 0)).toBe(0);
    expect(idlePreloadQuietPassed(2000, 0, 0, 0)).toBe(true);
  });

  it("距最近滚动不足 250ms 时不放行", () => {
    expect(idlePreloadWaitMs(2000, 1900, 0, 0)).toBe(150);
    expect(idlePreloadQuietPassed(2000, 1900, 0, 0)).toBe(false);
  });

  it("距用户交互不足 1500ms 时不放行", () => {
    expect(idlePreloadWaitMs(2000, 0, 1000, 0)).toBe(500);
    expect(idlePreloadQuietPassed(2000, 0, 1000, 0)).toBe(false);
  });

  it("距新图表入队不足 1500ms 时不放行（水合进行中不抢主线程）", () => {
    expect(idlePreloadWaitMs(2000, 0, 0, 1000)).toBe(500);
    expect(idlePreloadQuietPassed(2000, 0, 0, 1000)).toBe(false);
  });

  it("取三者最大值（多闸门同时未过时等待最久者）", () => {
    // 滚动 100ms 前、交互 200ms 前、入队 1400ms 前 → max(150, 1300, 100) = 1300
    expect(idlePreloadWaitMs(2000, 1900, 1800, 600)).toBe(1300);
  });
});

describe("静默闸门（v2.3.4-1）：入队后 1500ms 内不启动预渲染", () => {
  it("入队后静默期未满不调度 requestIdleCallback、不渲染", async () => {
    const nv = createOffscreenView();
    stubRect(nv, 0, 100); // 视口内（默认布局为 0，显式打桩保证确定性）
    await flush(1400);
    expect(idleCallbacks).toHaveLength(0);
    expect(mermaid.render).not.toHaveBeenCalled();

    // 静默期满：schedule 触发 → 闸门放行 → 调度空闲槽
    await flush(200);
    expect(idleCallbacks).toHaveLength(1);
    drainIdleSlot();
    await flush(0);
    expect(mermaid.render).toHaveBeenCalledTimes(1);
    nv.destroy?.();
  });

  it("用户交互（pointerdown）把静默期重新计数", async () => {
    const nv = createOffscreenView();
    stubRect(nv, 0, 100);
    await flush(1000); // nowMs=11000
    // 用户点击 tab → 交互闸门从 11000 重新起算 1500ms
    document.dispatchEvent(new Event("pointerdown"));
    // 原 schedule 在 fake 1500ms 触发：距交互仅 500ms → 再等 1000ms
    await flush(500);
    expect(idleCallbacks).toHaveLength(0);
    expect(mermaid.render).not.toHaveBeenCalled();
    await flush(1000); // fake 2500ms：距交互 1500ms → 放行
    expect(idleCallbacks).toHaveLength(1);
    drainIdleSlot();
    await flush(0);
    expect(mermaid.render).toHaveBeenCalledTimes(1);
    nv.destroy?.();
  });
});

describe("间隔闸门（v2.3.4-2）：相邻两张渲染之间留 150ms", () => {
  it("第一张渲染后不立即调度第二张，150ms 后才继续", async () => {
    const nv1 = createOffscreenView();
    // 第二张用不同源码：v2.3.3 的源码缓存是模块级的，同源码会命中缓存
    // 绕过 mermaid.render，测不到第二张的真实渲染链路
    const nv2 = createOffscreenView("graph TD; C-->D");
    stubRect(nv1, 0, 100);
    stubRect(nv2, 0, 200);
    await flush(1500); // 静默期满 → 空闲槽#1
    expect(idleCallbacks).toHaveLength(1);
    drainIdleSlot();
    await flush(0);
    expect(mermaid.render).toHaveBeenCalledTimes(1);
    // 渲染过一张且队列非空 → 间隔闸门：150ms 内不得再调度
    expect(idleCallbacks).toHaveLength(0);
    await flush(100);
    expect(idleCallbacks).toHaveLength(0);
    await flush(50); // 满 150ms → pump → schedule → 放行 → 空闲槽#2
    expect(idleCallbacks).toHaveLength(1);
    drainIdleSlot();
    await flush(0);
    expect(mermaid.render).toHaveBeenCalledTimes(2);
    nv1.destroy?.();
    nv2.destroy?.();
  });
});

describe("距离闸门（v2.3.4-3）：视口下方超过 2 屏的图表推迟", () => {
  it("超距图表不渲染、推迟到队尾；滚近后下一轮渲染", async () => {
    const nv = createOffscreenView();
    const farTop = 10 * 768; // 10 屏外（happy-dom innerHeight=768，>2 屏）
    stubRect(nv, farTop, farTop + 100);
    await flush(1500);
    expect(idleCallbacks).toHaveLength(1);
    drainIdleSlot();
    await flush(0);
    // 超距 → 跳过渲染并重新入队（全部推迟 → 500ms 低频重试）
    expect(mermaid.render).not.toHaveBeenCalled();

    // 用户滚近：图表进入 2 屏内 → 重试轮放行渲染
    stubRect(nv, 768, 768 + 100);
    await flush(500);
    expect(idleCallbacks).toHaveLength(1);
    drainIdleSlot();
    await flush(0);
    expect(mermaid.render).toHaveBeenCalledTimes(1);
    nv.destroy?.();
  });

  it("视口上方的图表不预渲染（保留 v2.3.3 行为，交给视口路径）", async () => {
    const nv = createOffscreenView();
    stubRect(nv, -500, -100); // 整体位于视口上方
    await flush(1500);
    expect(idleCallbacks).toHaveLength(1);
    drainIdleSlot();
    await flush(0);
    expect(mermaid.render).not.toHaveBeenCalled();
    // 上方图表被丢弃（不重新入队），不会形成持续重试的渲染
    await flush(500);
    expect(idleCallbacks).toHaveLength(0);
    expect(mermaid.render).not.toHaveBeenCalled();
    nv.destroy?.();
  });
});

describe("视口路径不受节流影响", () => {
  it("进入视口（IO 触发）立即渲染，不走静默/间隔闸门", async () => {
    // observe 即触发的 IO stub：模拟用户滚到图表
    (globalThis as any).IntersectionObserver = FiringIntersectionObserver;
    const nv = createOffscreenView();
    // 渲染链路含动态 import 等多次异步跳转，给足排干时间
    await flush(0);
    await flush(0);
    await flush(10);
    expect(mermaid.render).toHaveBeenCalledTimes(1);
    nv.destroy?.();
  });
});