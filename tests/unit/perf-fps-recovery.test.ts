// 帧率恢复采样器（armFpsRecoverySampler / readFpsRecovery，v2.3.4 验证指标）
//
// 为什么需要它：switchMs（waitRenderStable）在「scrollHeight 连续 6 帧不变」后就返回
// （tab-switch 实测 ~800ms），但 mermaid 空闲预渲染风暴可以在那之后把帧率压在
// 6~26fps 长达 ~10s——现有指标对「切换后仍在持续卡顿」完全失明。fpsRecoveryMs 测
// 「点击切 tab 之后多久才重新变顺滑」：按 500ms 窗口数帧，找到第一个达到 45fps
// 且维持 1s 以上的时刻；30s 上限内未恢复记 -1，采样轮询超时（测量没走完）记 -2。
// recoveryAgg 把各轮结果聚合成 scalars.fpsRecoveryMs 时保留三值语义：任一轮 -1 → -1，
// 否则任一轮 -2 → -2，全为正常值才取均值（PR #471 评审 item 4：负值不得与正值一起平均）。
//
// 本测试不依赖浏览器 vsync：stub requestAnimationFrame 手动逐帧驱动**真实**的
// armFpsRecoverySampler（它会被 page.evaluate 序列化进页面，函数体必须自包含——
// 所以这里驱动的就是生产代码本身，不存在「测试副本漂移」问题），
// 用受控 performance.now + 合成 pointerdown 断言状态机时序。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  armFpsRecoverySampler,
  avg,
  readFpsRecovery,
  recoveryAgg,
} from "../perf/metrics.js";

type RafCb = (now: number) => void;

/** rAF 捕获队列：测试手动逐帧驱动，帧时间戳由测试给定 */
let rafQueue: RafCb[] = [];
/** 受控时钟：performance.now 与 rAF 时间戳共用，随 driveFrames 推进 */
let nowMs = 0;

beforeEach(() => {
  rafQueue = [];
  nowMs = 0;
  (globalThis as any).requestAnimationFrame = vi.fn((cb: RafCb) => {
    rafQueue.push(cb);
    return rafQueue.length;
  });
  vi.spyOn(performance, "now").mockImplementation(() => nowMs);
  // 清掉上一用例可能残留的采样器状态（同一 document 跨用例共享）
  delete (window as unknown as Record<string, unknown>).__fpsRecovery;
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** 读取采样器写回 window 的状态（与 readFpsRecovery 同一契约） */
function samplerState(): { done: boolean; ms: number } {
  return (window as unknown as Record<string, unknown>).__fpsRecovery as {
    done: boolean;
    ms: number;
  };
}

/** 模拟「点击切 tab」：采样器据此确定计时起点（clickAt） */
function clickNow(): void {
  document.dispatchEvent(new Event("pointerdown"));
}

/** 逐帧驱动：每帧推进 stepMs 并执行当前排队的 rAF 回调（回调会自我重排） */
function driveFrames(frames: number, stepMs: number): void {
  for (let i = 0; i < frames; i += 1) {
    nowMs += stepMs;
    const queue = rafQueue;
    rafQueue = [];
    for (const cb of queue) cb(nowMs);
  }
}

describe("armFpsRecoverySampler：恢复判定时序", () => {
  it("稳定 60fps：约在「首个达标窗口起点 + sustainMs(1s)」判定恢复", () => {
    armFpsRecoverySampler();
    clickNow();
    // 首帧 t=16.7 设窗口起点；500ms 窗口 ×2（≈1018ms）后维持时长满足 → 恢复。
    // 关键断言：第 31 帧（≈517ms，首个窗口刚达标）还不能判恢复——sustain 未满。
    driveFrames(31, 16.7);
    expect(samplerState().done).toBe(false);
    driveFrames(31, 16.7); // 累计 ≈1035ms
    const state = samplerState();
    expect(state.done).toBe(true);
    expect(state.ms).toBeGreaterThanOrEqual(1000);
    expect(state.ms).toBeLessThanOrEqual(1100);
  });

  it("先卡 1s 再恢复：恢复时刻被卡顿窗口推迟（不会把卡顿段误判成已恢复）", () => {
    armFpsRecoverySampler();
    clickNow();
    // 前 ~1s：60ms/帧 ≈ 16fps，窗口都不达标
    driveFrames(17, 60);
    expect(samplerState().done).toBe(false);
    // 之后回到 60fps：streak 从卡顿结束后的窗口重算（手推：卡顿段两个窗口
    // 均不达标 → 第三个窗口起 streak，两个达标窗口后满足 sustain ≈ 2105ms）
    driveFrames(70, 16.7);
    const state = samplerState();
    expect(state.done).toBe(true);
    // 明确大于「无卡顿」的 ~1019ms：卡顿段把恢复时刻推迟了约 1s
    expect(state.ms).toBeGreaterThanOrEqual(1900);
    expect(state.ms).toBeLessThanOrEqual(2250);
  });

  it("上限内始终未恢复：ms = -1（「未恢复」是一等公民，不是异常）", () => {
    armFpsRecoverySampler({ maxMs: 300 });
    clickNow();
    // 60ms/帧 ≈ 16fps，永远到不了 45fps；334ms > 300ms 上限 → -1
    driveFrames(6, 60);
    const state = samplerState();
    expect(state.done).toBe(true);
    expect(state.ms).toBe(-1);
  });

  it("点击前的空闲帧不计入：arm 早于点击多久都不影响（不会把空闲误判成已恢复）", () => {
    armFpsRecoverySampler();
    // 点击前先空转 ~1.7s 满帧率——若计时起点不是 pointerdown，这里就会提前判恢复
    driveFrames(100, 16.7);
    expect(samplerState().done).toBe(false);
    clickNow(); // clickAt = 1670
    driveFrames(62, 16.7);
    const state = samplerState();
    expect(state.done).toBe(true);
    // 恢复耗时从点击（1670ms）算起 ≈ 1035ms，而不是从 arm 算起的 ~2700ms
    expect(state.ms).toBeGreaterThanOrEqual(1000);
    expect(state.ms).toBeLessThanOrEqual(1100);
  });

  it("自定义判据生效：targetFps=30 / sustainMs=500 时 40fps 也能恢复", () => {
    armFpsRecoverySampler({ windowMs: 250, targetFps: 30, sustainMs: 500 });
    clickNow();
    // 25ms/帧 = 40fps ≥ 30：手推——窗口 [25,275] 达标（streak 起点 25），
    // 窗口 [275,525] 达标时 now-streak=500 ≥ sustain → 525ms 恢复
    driveFrames(24, 25); // 600ms，足够覆盖
    const state = samplerState();
    expect(state.done).toBe(true);
    expect(state.ms).toBeGreaterThanOrEqual(500);
    expect(state.ms).toBeLessThanOrEqual(600);
  });
});

describe("readFpsRecovery：结果读取契约", () => {
  it("采样器已恢复：立即返回恢复耗时（ms）", async () => {
    armFpsRecoverySampler();
    clickNow();
    driveFrames(62, 16.7);
    const expected = samplerState().ms;
    expect(expected).toBeGreaterThan(0);
    await expect(readFpsRecovery()).resolves.toBe(expected);
  });

  it("采样器已判「未恢复」：返回 -1", async () => {
    armFpsRecoverySampler({ maxMs: 200 });
    clickNow();
    driveFrames(5, 60); // 300ms > 200ms 上限
    expect(samplerState().ms).toBe(-1);
    await expect(readFpsRecovery()).resolves.toBe(-1);
  });

  it("waitMs=0（采样器还没跑完）：返回 -2，不把「还在测」误读成「未恢复」", async () => {
    armFpsRecoverySampler();
    clickNow();
    driveFrames(5, 16.7); // 才 83ms，远未到恢复
    expect(samplerState().done).toBe(false);
    await expect(readFpsRecovery(0)).resolves.toBe(-2);
  });
});

describe("recoveryAgg：三值语义聚合（PR #471 评审 item 4）", () => {
  it("全部未恢复（-1）→ 聚合为 -1", () => {
    expect(recoveryAgg([-1, -1, -1])).toBe(-1);
  });

  it("无 -1 但出现采样超时（-2）→ 聚合为 -2", () => {
    expect(recoveryAgg([1200, -2, 900])).toBe(-2);
  });

  it("-1 优先于 -2：既有「未恢复」又有「采样超时」→ 记 -1（确定性负结论不被掩盖）", () => {
    expect(recoveryAgg([-2, -1, 800])).toBe(-1);
  });

  it("混合正负不被均值粉饰：出现 -1 时绝不输出「部分恢复」的平均值", () => {
    // 若误用 (-1 + 1500 + 1500) / 3 ≈ 999.67，会把「有一轮从未恢复」洗成「约 1s 恢复」
    const result = recoveryAgg([-1, 1500, 1500]);
    expect(result).toBe(-1);
    expect(result).toBeLessThan(1000); // 明确不是 ~1000 的均值
  });

  it("全部已恢复（正数）→ 取均值（保留两位小数）", () => {
    expect(recoveryAgg([1000, 1500, 2000])).toBe(1500);
    // (1000 + 1500 + 2250) / 3 = 1583.33…，两位小数 → 1583.33
    expect(recoveryAgg([1000, 1500, 2250])).toBe(1583.33);
  });

  it("空数组 → 0（与 avg/maxOf 的空集口径一致）", () => {
    expect(recoveryAgg([])).toBe(0);
  });

  it("avg 共享口径：两位小数、空集返回 0（recoveryAgg 正数分支复用）", () => {
    expect(avg([1, 2])).toBe(1.5);
    expect(avg([1000, 1500, 2250])).toBe(1583.33);
    expect(avg([])).toBe(0);
  });
});