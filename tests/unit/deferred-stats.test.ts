// 状态栏统计延迟刷新（issue #374）单测
//
// 锁住行为契约：
// 1. 输入期间不逐键统计，停顿 STATS_DEBOUNCE_MS 后只算一次，且用最新内容；
// 2. 旧结果保留显示（不闪空），刷新后数字与内容一致；
// 3. 切 tab 立即刷新，保存信号（flushOn）立即刷新待处理内容；
// 4. 卸载后不再触发统计。

import { act, render, renderHook } from "@testing-library/react";
import { createElement, useLayoutEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { countStatsMock } = vi.hoisted(() => ({ countStatsMock: vi.fn() }));

// 每次调用都委托真实实现：tests/setup.ts 的全局 restoreAllMocks 会清掉
// 通过 mockImplementation 安装的实现，委托真实实现则不受影响。
vi.mock("../../src/lib/stats", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/lib/stats")>();
  return {
    ...actual,
    countStats: (text: string) => {
      countStatsMock(text);
      return actual.countStats(text);
    },
  };
});

import {
  STATS_DEBOUNCE_MS,
  STATS_MAX_QUIET_MS,
  useDeferredStats,
} from "../../src/lib/useDeferredStats";

interface Props {
  content: string;
  file: string | null;
  flushOn: boolean;
}

function renderStats(initialProps: Props) {
  return renderHook(
    ({ content, file, flushOn }: Props) =>
      useDeferredStats(content, file, flushOn),
    { initialProps },
  );
}

describe("useDeferredStats（#374）", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    countStatsMock.mockClear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("首次渲染立即给出统计结果", () => {
    const { result } = renderStats({
      content: "hello world",
      file: "a.md",
      flushOn: false,
    });
    expect(result.current.words).toBe(2);
    expect(countStatsMock).toHaveBeenCalledTimes(1);
  });

  it("输入期间不统计，停顿后只按最新内容算一次", () => {
    const { result, rerender } = renderStats({
      content: "alpha",
      file: "a.md",
      flushOn: false,
    });
    expect(result.current.words).toBe(1);
    countStatsMock.mockClear();

    act(() => rerender({ content: "alpha beta", file: "a.md", flushOn: false }));
    act(() => vi.advanceTimersByTime(100));
    act(() =>
      rerender({ content: "alpha beta gamma", file: "a.md", flushOn: false }),
    );
    act(() => vi.advanceTimersByTime(STATS_DEBOUNCE_MS - 1));
    expect(countStatsMock).not.toHaveBeenCalled();
    // 旧结果保留（状态栏不闪空）
    expect(result.current.words).toBe(1);

    act(() => vi.advanceTimersByTime(1));
    expect(countStatsMock).toHaveBeenCalledTimes(1);
    expect(countStatsMock).toHaveBeenLastCalledWith("alpha beta gamma");
    expect(result.current.words).toBe(3);
  });

  it("切换文件立即刷新，不等防抖", () => {
    const { result, rerender } = renderStats({
      content: "alpha",
      file: "a.md",
      flushOn: false,
    });
    countStatsMock.mockClear();

    act(() => rerender({ content: "beta gamma", file: "b.md", flushOn: false }));
    expect(countStatsMock).toHaveBeenCalledTimes(1);
    expect(countStatsMock).toHaveBeenLastCalledWith("beta gamma");
    expect(result.current.words).toBe(2);
  });

  it("切文件在 layout 阶段就换掉旧统计，首帧不显示上一篇字数", () => {
    // 记录每次「布局阶段」能看到的统计调用与数字。hook 的 layout effect
    // 先于组件自身的 layout effect 执行：若 hook 用 passive effect，
    // 切文件后的首次布局阶段看到的仍是旧内容（0 次新调用）。
    const layoutLastCall: Array<string | undefined> = [];
    const layoutWords: string[] = [];

    function Harness({ content, file }: Props) {
      const stats = useDeferredStats(content, file, false);
      useLayoutEffect(() => {
        layoutLastCall.push(countStatsMock.mock.calls.at(-1)?.[0]);
        layoutWords.push(String(stats.words));
      });
      return createElement(
        "span",
        { "data-testid": "words" },
        String(stats.words),
      );
    }

    const { rerender, getByTestId } = render(
      createElement(Harness, {
        content: "alpha beta",
        file: "a.md",
        flushOn: false,
      }),
    );
    expect(layoutWords.at(-1)).toBe("2");

    countStatsMock.mockClear();
    layoutLastCall.length = 0;
    layoutWords.length = 0;

    act(() =>
      rerender(
        createElement(Harness, {
          content: "gamma",
          file: "b.md",
          flushOn: false,
        }),
      ),
    );

    expect(layoutLastCall[0]).toBe("gamma");
    expect(layoutWords.at(-1)).toBe("1");
    expect(getByTestId("words").textContent).toBe("1");
  });

  it("保存信号立即刷新待处理内容", () => {
    const { result, rerender } = renderStats({
      content: "alpha",
      file: "a.md",
      flushOn: false,
    });
    act(() =>
      rerender({ content: "alpha beta", file: "a.md", flushOn: false }),
    );
    expect(result.current.words).toBe(1);
    countStatsMock.mockClear();

    act(() => rerender({ content: "alpha beta", file: "a.md", flushOn: true }));
    expect(countStatsMock).toHaveBeenCalledTimes(1);
    expect(countStatsMock).toHaveBeenLastCalledWith("alpha beta");
    expect(result.current.words).toBe(2);
  });

  it("保存信号在 layout 阶段刷新，首帧不显示旧统计", () => {
    const layoutLastCall: Array<string | undefined> = [];
    const layoutWords: string[] = [];

    function Harness({ content, file, flushOn }: Props) {
      const stats = useDeferredStats(content, file, flushOn);
      useLayoutEffect(() => {
        layoutLastCall.push(countStatsMock.mock.calls.at(-1)?.[0]);
        layoutWords.push(String(stats.words));
      });
      return createElement(
        "span",
        { "data-testid": "words" },
        String(stats.words),
      );
    }

    const { rerender } = render(
      createElement(Harness, {
        content: "alpha",
        file: "a.md",
        flushOn: false,
      }),
    );
    countStatsMock.mockClear();
    layoutLastCall.length = 0;
    layoutWords.length = 0;

    act(() =>
      rerender(
        createElement(Harness, {
          content: "alpha beta",
          file: "a.md",
          flushOn: true,
        }),
      ),
    );

    expect(layoutLastCall[0]).toBe("alpha beta");
    expect(layoutWords.at(-1)).toBe("2");
  });

  it("卸载后不再触发统计", () => {
    const { rerender, unmount } = renderStats({
      content: "alpha",
      file: "a.md",
      flushOn: false,
    });
    act(() =>
      rerender({ content: "alpha beta", file: "a.md", flushOn: false }),
    );
    countStatsMock.mockClear();

    unmount();
    act(() => vi.advanceTimersByTime(STATS_DEBOUNCE_MS * 2));
    expect(countStatsMock).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// #457 调度修复：节奏感知静默窗口。旧实现是固定 300ms 防抖，慢机器上
// 逐字符间隔超过 300ms 时每个字符之间都落地一次（input-L-rich 实测
// 一个 burst 17 次 settle）。新实现观测最近内容变化间隔，静默窗口 =
// 1.5 × 最大间隔（下限 300ms、上限 STATS_MAX_QUIET_MS），burst 合并为
// 少量 settle；settle 后保留间隔历史，样本靠时效（GAP_FRESH_MS）自然过期。这里锁住行为契约。
// ---------------------------------------------------------------------------

describe("useDeferredStats 节奏感知静默窗口（#457）", () => {
  beforeEach(() => {
    // 显式把 Date 纳入 fake：hook 的节奏感知用 Date.now() 测量字符间隔，
    // vitest 默认 toFake 不含 Date，不显式声明会拿到真实时钟（间隔恒≈0）
    vi.useFakeTimers({
      toFake: [
        "setTimeout",
        "clearTimeout",
        "setInterval",
        "clearInterval",
        "Date",
      ],
    });
    countStatsMock.mockClear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("慢节奏输入（字符间隔超旧窗口）合并为少量 settle，不逐字符落地", () => {
    // 旧行为：间隔 600ms > 300ms 防抖 → 每个字符之间都 settle（≈ 10 次）。
    // 新行为：首字符后无间隔样本按 300ms 下限起算（无法预知下一字符），
    // 第 2 次变化起静默窗口 = 1.5×600 = 900ms > 600ms 间隔 → 全程只剩
    // 「首字符早落地 1 次 + 停笔后 1 次」= 2 次，次数不随机器速度漂移。
    const { result, rerender } = renderStats({
      content: "a",
      file: "a.md",
      flushOn: false,
    });
    countStatsMock.mockClear();

    for (let i = 1; i <= 10; i += 1) {
      act(() =>
        rerender({
          content: "a" + "x".repeat(i),
          file: "a.md",
          flushOn: false,
        }),
      );
      act(() => vi.advanceTimersByTime(600));
    }
    // 此时 t=6000；最后一次变化在 t=5400，静默窗口 900ms → t=6300 落地
    act(() => vi.advanceTimersByTime(900));

    expect(countStatsMock).toHaveBeenCalledTimes(2);
    expect(countStatsMock).toHaveBeenLastCalledWith("a" + "x".repeat(10));
    // "a"+10 个 x 连成一片非空白 → 1 个英文词（无 CJK）
    expect(result.current.words).toBe(1);
  });

  it("静默窗口有上限：极端间隔下不超过 STATS_MAX_QUIET_MS", () => {
    // 构造 ~2900ms 的间隔（≤ 幅度上限 3000ms，算节奏样本）：
    // 1.5×2900 = 4350 应被钉到上限 1500ms。
    // 没有上限的话，慢机器上「停笔后刷新」会被拖到秒级以上。
    const { rerender } = renderStats({
      content: "a",
      file: "a.md",
      flushOn: false,
    });
    countStatsMock.mockClear();

    // 首次变化（无间隔样本）→ 300ms 下限，先落地一次建立基线
    act(() =>
      rerender({ content: "ab", file: "a.md", flushOn: false }),
    );
    act(() => vi.advanceTimersByTime(300));
    expect(countStatsMock).toHaveBeenCalledTimes(1);

    // 第二次变化在 +2900ms：间隔 2900 是节奏样本 → 静默窗口钉到上限 1500ms
    act(() => vi.advanceTimersByTime(2600));
    act(() =>
      rerender({ content: "abc", file: "a.md", flushOn: false }),
    );
    act(() => vi.advanceTimersByTime(STATS_MAX_QUIET_MS - 1));
    expect(countStatsMock).toHaveBeenCalledTimes(1); // 未到上限不落地
    act(() => vi.advanceTimersByTime(1));
    expect(countStatsMock).toHaveBeenCalledTimes(2); // 恰好上限时刻落地
    expect(countStatsMock).toHaveBeenLastCalledWith("abc");
  });

  it("节奏样本按时效过期：停笔很久后的单字输入从 300ms 下限刷新", () => {
    // 若不按时效过期，上一次 burst 的大间隔会污染下一次单字符输入的
    // 刷新时延（用户只打一个字也要等旧窗口）。这里断言回到 300ms 下限。
    const { rerender } = renderStats({
      content: "a",
      file: "a.md",
      flushOn: false,
    });
    countStatsMock.mockClear();

    // 先造一个慢节奏样本并让它落地
    act(() => rerender({ content: "ab", file: "a.md", flushOn: false })); // t=0
    act(() => vi.advanceTimersByTime(300)); // settle#1 @t=300
    expect(countStatsMock).toHaveBeenCalledTimes(1);
    act(() => vi.advanceTimersByTime(300)); // t=600
    act(() => rerender({ content: "abc", file: "a.md", flushOn: false })); // 间隔 600 → 静默 900
    act(() => vi.advanceTimersByTime(4500)); // t=5100：settle#2 @t=1500，样本 {at:600} 过期（4500>3000）
    expect(countStatsMock).toHaveBeenCalledTimes(2);

    // 停笔 4500ms 后的单字输入：间隔 4500 超幅度上限不入样本，历史已过期
    // → 静默窗口回到 300ms 下限，而非继承旧窗口
    act(() => rerender({ content: "abcd", file: "a.md", flushOn: false }));
    act(() => vi.advanceTimersByTime(STATS_DEBOUNCE_MS - 1));
    expect(countStatsMock).toHaveBeenCalledTimes(2);
    act(() => vi.advanceTimersByTime(1));
    expect(countStatsMock).toHaveBeenCalledTimes(3);
    expect(countStatsMock).toHaveBeenLastCalledWith("abcd");
  });

  it("停笔 3.5s（介于时效 3000 与原幅度上限 4000 之间）后的单字输入仍从 300ms 下限刷新", () => {
    // #462 评审阻塞 2 回归：GAP_MAX_MS 曾为 4000 > GAP_FRESH_MS 3000，
    // (3000, 4000] 区间的间隔会入样本、又因「刚 push」必然新鲜，静默窗口
    // 被钉到 1500ms——停笔 3.5s 后只打一个字也要等 1.5s 才刷新，违反
    // 「停笔后的单字输入仍从 300ms 下限刷新」契约。修复后幅度上限与
    // 时效对齐（GAP_MAX_MS = GAP_FRESH_MS = 3000），该区间间隔不入样本。
    const { rerender } = renderStats({
      content: "a",
      file: "a.md",
      flushOn: false,
    });
    countStatsMock.mockClear();

    // t=0 首次变化（无间隔样本）→ 300ms 下限，先落地一次建立基线
    act(() => rerender({ content: "ab", file: "a.md", flushOn: false }));
    act(() => vi.advanceTimersByTime(300));
    expect(countStatsMock).toHaveBeenCalledTimes(1);

    // 停笔 3200ms（距上次变化累计 3500ms ∈ (3000, 4000]）后敲一个字：
    // 间隔 3500 超幅度上限不入样本，旧样本也已过期 → 必须从 300ms 下限刷新
    act(() => vi.advanceTimersByTime(3200)); // t=3500
    act(() => rerender({ content: "abc", file: "a.md", flushOn: false }));
    act(() => vi.advanceTimersByTime(STATS_DEBOUNCE_MS - 1));
    expect(countStatsMock).toHaveBeenCalledTimes(1); // 299ms 未到下限不落地
    act(() => vi.advanceTimersByTime(1));
    expect(countStatsMock).toHaveBeenCalledTimes(2); // 恰好 300ms 下限落地
    expect(countStatsMock).toHaveBeenLastCalledWith("abc");
  });

  it("快机器行为不变：间隔远小于下限时仍按 STATS_DEBOUNCE_MS 落地", () => {
    // 逐字符 50ms（快机器）：静默窗口保持 300ms 下限，停笔后一次落地，
    // 与 #374 的原始契约一致（不因为引入节奏感知而拖慢正常机器的刷新）。
    const { rerender } = renderStats({
      content: "a",
      file: "a.md",
      flushOn: false,
    });
    countStatsMock.mockClear();

    for (let i = 1; i <= 20; i += 1) {
      act(() =>
        rerender({
          content: "a" + "x".repeat(i),
          file: "a.md",
          flushOn: false,
        }),
      );
      act(() => vi.advanceTimersByTime(50));
    }
    expect(countStatsMock).not.toHaveBeenCalled(); // 输入期间不落地
    act(() => vi.advanceTimersByTime(STATS_DEBOUNCE_MS));
    expect(countStatsMock).toHaveBeenCalledTimes(1);
    expect(countStatsMock).toHaveBeenLastCalledWith("a" + "x".repeat(20));
  });
});

describe("useDeferredStats 逐次事件追踪（#457 阶段 0）", () => {
  const probeKey = "__inklingPerfProbe" as const;

  function installProbe() {
    const probe = { enabled: true, buckets: {}, trace: true, events: [] as { name: string; trigger: string; start: number; end: number }[] };
    (globalThis as unknown as Record<string, unknown>)[probeKey] = probe;
    return probe;
  }

  beforeEach(() => {
    vi.useFakeTimers();
    countStatsMock.mockClear();
  });

  afterEach(() => {
    vi.useRealTimers();
    delete (globalThis as unknown as Record<string, unknown>)[probeKey];
  });

  it("防抖 settle 记录 trigger=debounce 的逐次事件", () => {
    const probe = installProbe();
    const { rerender } = renderStats({
      content: "alpha",
      file: "a.md",
      flushOn: false,
    });

    act(() =>
      rerender({ content: "alpha beta", file: "a.md", flushOn: false }),
    );
    act(() => vi.advanceTimersByTime(STATS_DEBOUNCE_MS));

    const events = probe.events.filter((e) => e.name === "statsSettle");
    expect(events).toHaveLength(1);
    expect(events[0].trigger).toBe("debounce");
    expect(events[0].end).toBeGreaterThanOrEqual(events[0].start);
  });

  it("保存 flush 记录 trigger=flush 的逐次事件", () => {
    const probe = installProbe();
    const { rerender } = renderStats({
      content: "alpha",
      file: "a.md",
      flushOn: false,
    });

    act(() =>
      rerender({ content: "alpha beta", file: "a.md", flushOn: false }),
    );
    act(() => rerender({ content: "alpha beta", file: "a.md", flushOn: true }));

    const events = probe.events.filter((e) => e.name === "statsSettle");
    expect(events).toHaveLength(1);
    expect(events[0].trigger).toBe("flush");
  });

  it("切文件记录 trigger=file-switch 的逐次事件", () => {
    const probe = installProbe();
    const { rerender } = renderStats({
      content: "alpha",
      file: "a.md",
      flushOn: false,
    });

    act(() =>
      rerender({ content: "beta gamma", file: "b.md", flushOn: false }),
    );

    const events = probe.events.filter((e) => e.name === "statsSettle");
    expect(events).toHaveLength(1);
    expect(events[0].trigger).toBe("file-switch");
  });

  it("探针未启用时不记录事件，也不影响统计行为", () => {
    // 不安装探针：正常应用路径，行为与未开 trace 完全一致
    const { result, rerender } = renderStats({
      content: "alpha",
      file: "a.md",
      flushOn: false,
    });
    act(() =>
      rerender({ content: "alpha beta", file: "a.md", flushOn: false }),
    );
    act(() => vi.advanceTimersByTime(STATS_DEBOUNCE_MS));
    expect(result.current.words).toBe(2);
    expect(
      (globalThis as unknown as Record<string, unknown>)[probeKey],
    ).toBeUndefined();
  });
});
