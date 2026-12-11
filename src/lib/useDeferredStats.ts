// 状态栏统计的延迟刷新（issue #374；调度修复 issue #457）
//
// countStats 对全文做 O(n) 遍历；源码模式下内容每次按键都会发布，
// 逐键统计在 20k 行档单次可达 10ms+。这里把统计防抖到「输入停顿后」，
// 显示保留上一次结果（不闪空），并在切 tab / 保存时立即刷新，避免数字停留。
//
// #457 调度修复：固定 300ms 窗口在慢机器上会碎裂——input-L-rich 实测
// 逐字符间隔常超 300ms（单帧渲染 20k 行就要几百 ms），防抖在每个字符
// 之间落地，一个 burst 触发 17 次全量统计（基线 2 次）。改为**节奏感知
// 静默窗口**：观测最近若干次内容变化的间隔，静默窗口取
// 「1.5 × 最大间隔」，下限 300ms（快机器行为不变）、上限 1500ms。
// 慢机器上窗口自然长于字符间隔 → burst 合并为 1–2 次 settle。
//
// 节奏历史**跨 settle 保留**（滑动窗口），否则慢 burst 中每次提前落地
// 都会把历史清空、退化成逐字符落地。两类噪声用「幅度 + 时效」过滤：
//   · 幅度：间隔 > GAP_MAX_MS 视为「输入会话已结束」而非节奏，不入样本；
//   · 时效：样本超过 GAP_FRESH_MS 未刷新即过期，停笔后的下一次输入
//     从 300ms 下限重新起算（不继承旧窗口）。
// 幅度上限与时效对齐（GAP_MAX_MS = GAP_FRESH_MS）：任何超过时效阈值的
// 间隔都不会入样本，「停笔后从 300ms 下限起算」无条件成立。

import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { perfProbeEnd, perfProbeStart, perfProbeTrace } from "./perf-probe";
import { countStats, type DocStats } from "./stats";

/** 输入停顿后多久刷新统计（#374 建议 300–500ms；快机器上的静默窗口下限） */
export const STATS_DEBOUNCE_MS = 300;
/** 节奏感知静默窗口的上限（#457）：再慢的机器也不会无限等下去 */
export const STATS_MAX_QUIET_MS = 1500;
/** 用于估算输入节奏的最近间隔样本数 */
const GAP_SAMPLES = 8;
/** 静默窗口 = 最大观测间隔 × 该系数（>1 才能盖住字符间隔、合并 burst） */
const QUIET_GAP_FACTOR = 1.5;
/** 间隔样本的时效（ms）：超过未刷新即过期，停笔后从静默窗口下限重新起算 */
const GAP_FRESH_MS = 3000;
/**
 * 间隔样本的幅度上限：超过此值的间隔视为「输入会话已结束」而不是
 * 输入节奏（例如停笔后敲一个字），不入样本、不参与窗口计算。
 * 必须与 GAP_FRESH_MS 相等：若幅度上限大于时效，(GAP_FRESH_MS, GAP_MAX_MS]
 * 区间的间隔会入样本、又因「刚 push」必然新鲜，停笔 3s 多的单字输入
 * 会继承 1500ms 旧窗口，破坏「停笔后从 300ms 下限刷新」契约
 * （#462 评审阻塞 2：曾为 4000 > 3000）。
 */
const GAP_MAX_MS = GAP_FRESH_MS;

/**
 * @param content 当前文档全文（已是 store 的事实源）
 * @param file 当前文件路径；切换文件时立即重算，不等防抖
 * @param flushOn 保存等「必须立即看到最新数字」的信号：为 true 时若有待刷新则立刻计算
 */
export function useDeferredStats(
  content: string,
  file: string | null,
  flushOn: boolean,
): DocStats {
  const [stats, setStats] = useState<DocStats>(() => countStats(content));
  /** 最近一次已用于统计的内容：相同就不重复计算 */
  const computedContentRef = useRef(content);
  /** 最新内容（定时器回调可能晚于多次渲染） */
  const latestContentRef = useRef(content);
  latestContentRef.current = content;
  const fileRef = useRef(file);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** 最近一次内容变化的时间点（探针未启用时为 null） */
  const pendingSinceRef = useRef<number | null>(null);
  /** 节奏感知（#457）：最近内容变化的墙钟时间与间隔样本 {at, ms} */
  const lastChangeAtRef = useRef<number | null>(null);
  const gapsRef = useRef<{ at: number; ms: number }[]>([]);

  const cancelPending = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    pendingSinceRef.current = null;
  }, []);

  /** 切文件时清空节奏历史：新文档从头建立节奏观测 */
  const resetCadence = useCallback(() => {
    gapsRef.current = [];
    lastChangeAtRef.current = null;
  }, []);

  /**
   * 记录一次内容变化并返回静默窗口（ms）。
   * 节奏历史跨 settle 保留；幅度（>GAP_MAX_MS）与时效（>GAP_FRESH_MS）
   * 过滤掉「停笔后的第一个字」，避免继承旧窗口拖慢单次编辑的刷新。
   */
  const observeChange = useCallback((): number => {
    const now = Date.now();
    if (lastChangeAtRef.current !== null) {
      const gap = now - lastChangeAtRef.current;
      // 幅度过滤：大于 GAP_MAX_MS 的间隔是会话间隙，不是输入节奏
      if (gap <= GAP_MAX_MS) {
        gapsRef.current.push({ at: now, ms: gap });
      }
    }
    lastChangeAtRef.current = now;
    // 时效过滤：过期的旧节奏不参与计算
    gapsRef.current = gapsRef.current.filter((s) => now - s.at <= GAP_FRESH_MS);
    if (gapsRef.current.length > GAP_SAMPLES) {
      gapsRef.current.splice(0, gapsRef.current.length - GAP_SAMPLES);
    }
    const maxGap =
      gapsRef.current.length > 0
        ? Math.max(...gapsRef.current.map((s) => s.ms))
        : 0;
    return Math.min(
      STATS_MAX_QUIET_MS,
      Math.max(STATS_DEBOUNCE_MS, Math.ceil(maxGap * QUIET_GAP_FACTOR)),
    );
  }, []);

  /**
   * 记录一次「内容变化 → 新数字可用」的 settle 事件（仅 perf trace 启用时生效）。
   * 聚合桶 statsSettle 仍只由防抖路径记录（场景等待它的口径不变），
   * 逐次事件额外区分触发来源，用于 #457 这类「次数异常」的分诊。
   * start 缺省取 pendingSince（防抖路径在 countStats 之后调用）。
   */
  const traceSettle = useCallback(
    (trigger: string, start?: number | null) => {
      perfProbeTrace("statsSettle", trigger, start ?? pendingSinceRef.current);
    },
    [],
  );

  const computeNow = useCallback(
    (text: string, trigger?: string) => {
      // 起点必须在 cancelPending 清空 pendingSince 之前捕获；终点放在
      // countStats 之后——与防抖路径同口径：「内容变化 → 新数字可用」的
      // 完整 settle 时延。否则 flush / file-switch 事件的 dur 只量到触发延迟
      // （#457 trace 分诊时曾因此把 flush 事件误读为 0ms）。
      const since = pendingSinceRef.current;
      cancelPending();
      computedContentRef.current = text;
      setStats(countStats(text));
      if (trigger !== undefined) traceSettle(trigger, since);
    },
    [cancelPending, traceSettle],
  );

  // 用 layout effect：切 tab 时必须在首帧前换掉旧统计。若用 useEffect，
  // 首帧会是「新文件名 + 上一文件的字数」，下一次渲染才纠正。
  useLayoutEffect(() => {
    const fileChanged = fileRef.current !== file;
    fileRef.current = file;

    if (fileChanged) {
      // 切 tab：立即刷新，避免新文件短暂显示上一篇的字数
      resetCadence();
      if (content !== computedContentRef.current) {
        // 切文件是同步 settle（无防抖等待）：打一个当下时间点作为事件起点，
        // 否则首次加载即切文件时 pendingSinceRef 为 null，trace 会丢事件
        pendingSinceRef.current = perfProbeStart();
        computeNow(content, "file-switch");
      } else {
        cancelPending();
      }
      return;
    }

    if (content === computedContentRef.current) return;

    // 节奏感知（#457）：记录与上一次变化的间隔，估算「输入还在进行」的节奏
    const quietMs = observeChange();

    cancelPending();
    pendingSinceRef.current = perfProbeStart();
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      const latest = latestContentRef.current;
      computedContentRef.current = latest;
      setStats(countStats(latest));
      // 计时结束放在计算之后：statsSettle 表示「内容变化 → 新数字可用」的完整时延，
      // 不是只含防抖等待的定时器延迟（#379 归因口径）
      perfProbeEnd("statsSettle", pendingSinceRef.current);
      traceSettle("debounce");
      pendingSinceRef.current = null;
      // 注意：这里不清空节奏历史——慢 burst 中 settle 会提前发生，
      // 清空会把后续字符当成新会话（逐字符落地），节奏样本靠时效自然过期
    }, quietMs);
    return cancelPending;
  }, [content, file, computeNow, cancelPending, traceSettle, observeChange]);

  // 同样用 layout effect：保存开始的那一帧就要换掉待刷新数字，
  // 不能等到绘制后再补（否则状态栏会短暂显示旧字数）。
  useLayoutEffect(() => {
    // 保存前强制刷新一次：待刷新内容就是即将保存的内容
    if (!flushOn || timerRef.current === null) return;
    computeNow(latestContentRef.current, "flush");
  }, [flushOn, computeNow]);

  return stats;
}
