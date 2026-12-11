// CDP CPU Profiler 诊断能力（issue #457 阶段 0 沉淀，issue #463 跟踪）
//
// 为什么需要：metrics.ts 的 PerformanceObserver longtask 只给「有没有长任务、多长」，
// 给不出「这段时间主线程在哪个函数里」。CDP Profiler 以采样间隔记录主线程调用栈
// （profile.samples + timeDeltas 可重建「哪个时刻在跑哪个节点」的时间线），
// 既给函数级 self-time 占比，又给时间位置，还能与 longtask / statsSettle 事件对齐。
// #457 的诊断（见 issue 评论：native:(program) ~40% + milkdown:render/deco ~37% +
// native:execCommand ~22% + milkdown:position-resolve ~13%）就是用本模块的前身脚本做的。
//
// 模块分三层：
// 1. **纯逻辑**（归类 / 时间线对齐 / 窗口聚合 / 归因）——不依赖 Playwright 运行时，
//    单测在 tests/unit/perf-cdp-trace.test.ts 用 #457 实测的真实 profile 切片锁定；
// 2. **页面侧采集器**——经 page.evaluate 序列化到浏览器执行，约束同 metrics.ts：
//    不引用模块作用域、返回值可 JSON 序列化；
// 3. **CDP 会话封装**——startCdpCpuProfiler / stopCdpCpuProfiler，薄封装。
//
// 使用方式：opt-in 诊断 spec（diagnostics/cdp-trace.spec.ts），仅当 PERF_CDP_TRACE=1
// 时运行，不进默认 benchmark、不影响 CI 门禁。

import type { CDPSession, Page } from "@playwright/test";

// ---------------------------------------------------------------------------
// 1. 类型：只声明本模块用到的 CDP Profiler 域子集（CDP 协议字段是超集，
//    结构类型天然兼容，不需要引入完整的 Protocol 类型）
// ---------------------------------------------------------------------------

export interface CdpCallFrame {
  functionName?: string;
  url?: string;
  lineNumber?: number;
  columnNumber?: number;
  scriptId?: string;
}

export interface CdpProfileNode {
  id: number;
  parentId?: number;
  callFrame: CdpCallFrame;
  /** 采样点归到该节点的次数（self time = hitCount × interval） */
  hitCount?: number;
  children?: number[];
}

/** V8 CPU profile 的 nodes/samples/timeDeltas 骨架（Profiler.stop 返回值的子集） */
export interface CdpCpuProfile {
  nodes: CdpProfileNode[];
  /** 单调时钟 µs */
  startTime: number;
  endTime: number;
  /** 采样命中的节点 id 序列 */
  samples: number[];
  /** timeDeltas[i] = samples[i] 与上一采样点（首样本为 startTime）的间隔 µs */
  timeDeltas: number[];
}

/** 页面侧 PerformanceObserver("longtask") 记录（带时间戳，供窗口归因） */
export interface TraceLongTask {
  startTime: number;
  duration: number;
  name?: string;
}

/**
 * 页面时间（performance.now ms）与 profile 单调时钟（µs）的对齐锚点。
 * profile 内部时间是单调时钟，页面指标（longtask.startTime、burst t0/t1、
 * statsSettle 事件）是 performance.now——必须经 profileStart 锚点换算到同一轴。
 */
export interface PageTimeOrigin {
  /** Profiler.start 之前的 performance.now() 读数（ms） */
  profileStart: number;
  /** Profiler.stop 之前的 performance.now() 读数（ms） */
  profileEnd: number;
}

// ---------------------------------------------------------------------------
// 2. 类别归类（纯逻辑）
// ---------------------------------------------------------------------------

/**
 * 类别口径与 #457 诊断报告一致（报告里的数字可直接对账）。
 * milkdown 内部再分「渲染/装饰遍历」与「位置解析」两条热路径——这是 #463 的两条主嫌疑。
 */
export const CDP_CATEGORIES = {
  /** (program)：原生 layout/paint/style（无 JS 栈帧归属） */
  NATIVE_PROGRAM: "native:(program)",
  /** execCommand：测试装置用 document.execCommand('insertText') 注入文本 */
  NATIVE_EXEC_COMMAND: "native:execCommand",
  /** 其他无 url 的原生帧 */
  NATIVE_OTHER: "native:(other)",
  IDLE: "idle",
  GC: "gc",
  /** ProseMirror 渲染 + 装饰遍历（updateChildren → iterDeco → forChild 等） */
  MILKDOWN_RENDER: "milkdown:render/deco",
  /** appendTransaction 位置解析（resolve → findIndex → nodeSize → isLeaf 等） */
  MILKDOWN_POSITION: "milkdown:position-resolve",
  MILKDOWN_OTHER: "milkdown:other",
  /** React / scheduler（vendor_framework chunk） */
  REACT: "react",
  /** 应用代码（index-*.js chunk 或 dev server 的 /src/ 模块） */
  APP: "app",
  OTHER: "other",
} as const;

export type CdpCategory = (typeof CDP_CATEGORIES)[keyof typeof CDP_CATEGORIES];

/**
 * ProseMirror 渲染路径函数名（#457 实测调用树）：
 * updateChildren → iterDeco → forChild 为装饰遍历主热路径。
 * 仅在 milkdown/prosemirror bundle 内匹配——同名函数（forEach/eq/check）
 * 在别的 bundle 里不算渲染。
 */
const MILKDOWN_RENDER_FUNCTIONS: ReadonlySet<string> = new Set([
  "forChild",
  "iterDeco",
  "updateChildren",
  "updateInner",
  "update",
  "updateChild",
  "updateNode",
  "renderNode",
  "placeWidget",
  "synthetic",
  "descendants",
  "forEach",
  "applyInner",
  "domFromPos",
  "sameOuterDeco",
  "posBeforeChild",
  "eq",
  "mapInner",
]);

/**
 * 位置解析路径函数名（#457 实测调用树）：
 * resolve → resolveCached → findIndex → nodeSize → isLeaf。
 */
const MILKDOWN_POSITION_FUNCTIONS: ReadonlySet<string> = new Set([
  "findIndex",
  "resolve",
  "resolveCached",
  "nodeSize",
  "isLeaf",
  "nodesBetween",
  "check",
  "resolvePos",
  "cached",
]);

/** 取 bundle 名：url 最后一段文件名（去 query）；无 url 返回空串 */
export function bundleNameOf(url: string): string {
  if (!url) return "";
  const seg = url.split("/").pop() ?? "";
  return seg.split("?")[0];
}

/**
 * 把一个 profile 节点归类。规则按优先级：
 * 特殊原生帧名 → milkdown/prosemirror bundle（内部按函数名分渲染/位置解析）
 * → vendor_framework（React）→ 应用代码 → 其它。
 *
 * chunk 命名依据 vite.config.ts 的 manualChunks（vendor_milkdown /
 * vendor_framework / index-*），dev 与 prod 构建一致；另留 url 子串兜底
 * （milkdown/prosemirror、/src/），避免 chunk 改名后静默失效。
 */
export function classifyCdpNode(node: CdpProfileNode): CdpCategory {
  const fn = node.callFrame.functionName ?? "";
  if (fn === "(program)") return CDP_CATEGORIES.NATIVE_PROGRAM;
  if (fn === "execCommand") return CDP_CATEGORIES.NATIVE_EXEC_COMMAND;
  if (fn === "(idle)") return CDP_CATEGORIES.IDLE;
  if (fn === "(garbage collector)") return CDP_CATEGORIES.GC;

  const url = node.callFrame.url ?? "";
  if (!url) return CDP_CATEGORIES.NATIVE_OTHER;

  const bundle = bundleNameOf(url);
  const lower = url.toLowerCase();
  if (lower.includes("milkdown") || lower.includes("prosemirror")) {
    if (MILKDOWN_RENDER_FUNCTIONS.has(fn)) return CDP_CATEGORIES.MILKDOWN_RENDER;
    if (MILKDOWN_POSITION_FUNCTIONS.has(fn)) {
      return CDP_CATEGORIES.MILKDOWN_POSITION;
    }
    return CDP_CATEGORIES.MILKDOWN_OTHER;
  }
  if (bundle.startsWith("vendor_framework")) return CDP_CATEGORIES.REACT;
  if (bundle.startsWith("index-") || lower.includes("/src/")) {
    return CDP_CATEGORIES.APP;
  }
  return CDP_CATEGORIES.OTHER;
}

/** id → node 索引（归因函数按 samples 里的 id 查节点） */
export function indexCdpNodes(
  nodes: readonly CdpProfileNode[],
): Map<number, CdpProfileNode> {
  const map = new Map<number, CdpProfileNode>();
  for (const node of nodes) map.set(node.id, node);
  return map;
}

// ---------------------------------------------------------------------------
// 3. 时间线对齐（纯逻辑）
// ---------------------------------------------------------------------------

/**
 * 每个采样点的单调时钟时刻（µs）。
 *
 * 口径与 #457 诊断脚本一致：timeDeltas[i] 是 samples[i] 相对上一采样点的间隔
 * （首样本相对 startTime），因此 times[i] = startTime + Σ timeDeltas[0..i]。
 * 注意首个 delta 可能很大（profiler 启动到首个采样的空窗，#457 实测 266ms），
 * 它被计入首样本的权重——窗口聚合时该样本落在窗口外自然被排除。
 */
export function buildSampleTimesUs(profile: CdpCpuProfile): number[] {
  if (profile.samples.length !== profile.timeDeltas.length) {
    throw new Error(
      `[cdp-trace] profile 数据不齐：samples=${profile.samples.length} ` +
        `timeDeltas=${profile.timeDeltas.length}，无法重建时间线`,
    );
  }
  const times: number[] = [];
  let t = profile.startTime;
  for (const dt of profile.timeDeltas) {
    t += dt;
    times.push(t);
  }
  return times;
}

/** 映射到页面时间轴后的单个采样点 */
export interface PageSample {
  /** performance.now 轴（ms），与 longtask.startTime / burst t0/t1 同轴 */
  pageMs: number;
  nodeId: number;
  /** 该采样点代表的间隔（µs），窗口聚合用它加权（比按样本计数更准） */
  deltaUs: number;
}

/**
 * samples + timeDeltas → 页面时间轴上的采样点序列。
 * 换算：pageMs = origin.profileStart + (tUs - profile.startTime) / 1000。
 */
export function mapSamplesToPageMs(
  profile: CdpCpuProfile,
  origin: PageTimeOrigin,
): PageSample[] {
  const timesUs = buildSampleTimesUs(profile);
  return profile.samples.map((nodeId, i) => ({
    pageMs: origin.profileStart + (timesUs[i] - profile.startTime) / 1000,
    nodeId,
    deltaUs: profile.timeDeltas[i],
  }));
}

// ---------------------------------------------------------------------------
// 4. 窗口聚合 / 归因（纯逻辑）
// ---------------------------------------------------------------------------

export interface CategoryShares {
  /** 窗口内总 self time（ms，按各采样点实际间隔加权） */
  totalMs: number;
  byCategory: Record<string, number>;
}

const round2 = (n: number): number => Math.round(n * 100) / 100;

/**
 * 时间窗口 [startMs, endMs] 内按类别聚合 self time（ms）。
 * 闭区间：恰好落在边界上的采样点计入（与 #457 诊断脚本的 `t0 <= pt <= t1` 一致）。
 */
export function sharesInWindow(
  pageSamples: readonly PageSample[],
  nodesById: ReadonlyMap<number, CdpProfileNode>,
  window: { startMs: number; endMs: number },
  classify: (node: CdpProfileNode) => CdpCategory = classifyCdpNode,
): CategoryShares {
  const byCategory: Record<string, number> = {};
  let totalUs = 0;
  for (const s of pageSamples) {
    if (s.pageMs < window.startMs || s.pageMs > window.endMs) continue;
    const node = nodesById.get(s.nodeId);
    const cat = node ? classify(node) : CDP_CATEGORIES.OTHER;
    byCategory[cat] = (byCategory[cat] ?? 0) + s.deltaUs / 1000;
    totalUs += s.deltaUs;
  }
  const out: Record<string, number> = {};
  for (const [cat, ms] of Object.entries(byCategory)) out[cat] = round2(ms);
  return { totalMs: round2(totalUs / 1000), byCategory: out };
}

export interface FunctionSelfTime {
  functionName: string;
  url: string;
  ms: number;
  /** 占总采样 self time 的百分比 */
  pct: number;
}

/**
 * 按叶子函数聚合 self time：self = hitCount × interval（CDP 把采样点归到
 * 栈顶节点，hitCount 即该函数的 self 采样次数）。interval 由采集方设定
 * （本模块默认 1000µs），profile 负载里不带该值，故必须显式传入。
 */
export function selfTimeByFunction(
  profile: CdpCpuProfile,
  intervalUs: number,
  topN = 40,
): FunctionSelfTime[] {
  const aggUs = new Map<
    string,
    { functionName: string; url: string; us: number }
  >();
  let totalUs = 0;
  for (const node of profile.nodes) {
    const hits = node.hitCount ?? 0;
    if (hits <= 0) continue;
    const fn = node.callFrame.functionName ?? "(anonymous)";
    const url = node.callFrame.url ?? "";
    const key = `${fn}\u0000${url}`;
    const us = hits * intervalUs;
    totalUs += us;
    const prev = aggUs.get(key);
    if (prev) prev.us += us;
    else aggUs.set(key, { functionName: fn, url, us });
  }
  const list: FunctionSelfTime[] = [...aggUs.values()].map((item) => ({
    functionName: item.functionName,
    url: item.url,
    ms: round2(item.us / 1000),
    pct: totalUs > 0 ? round2((item.us / totalUs) * 100) : 0,
  }));
  list.sort((a, b) => b.ms - a.ms);
  return list.slice(0, topN);
}

export interface BundleSelfTime {
  bundle: string;
  ms: number;
  pct: number;
}

/** 按 bundle（url 最后一段文件名）聚合 self time：类别归因的旁证表 */
export function selfTimeByBundle(
  profile: CdpCpuProfile,
  intervalUs: number,
  topN = 15,
): BundleSelfTime[] {
  const agg = new Map<string, number>();
  let totalUs = 0;
  for (const node of profile.nodes) {
    const hits = node.hitCount ?? 0;
    if (hits <= 0) continue;
    const bundle = bundleNameOf(node.callFrame.url ?? "") || "(no-url)";
    const us = hits * intervalUs;
    totalUs += us;
    agg.set(bundle, (agg.get(bundle) ?? 0) + us);
  }
  const list: BundleSelfTime[] = [...agg.entries()].map(([bundle, us]) => ({
    bundle,
    ms: round2(us / 1000),
    pct: totalUs > 0 ? round2((us / totalUs) * 100) : 0,
  }));
  list.sort((a, b) => b.ms - a.ms);
  return list.slice(0, topN);
}

export interface LongTaskAttribution {
  startTime: number;
  duration: number;
  /** 该长任务窗口内占比最高的类别（前 topN 个，含各自 ms 与占任务时长百分比） */
  top: { category: CdpCategory; ms: number; pctOfTask: number }[];
  /** 窗口内无采样（profile 覆盖不到）时为 true——不得把「没采到」当成「没开销」 */
  noSamples: boolean;
}

/**
 * 给每个 longtask 窗口找「这段时间主线程在干什么」：
 * 取窗口内采样按类别加权聚合，降序取前 topN。
 */
export function attributeLongTasks(
  pageSamples: readonly PageSample[],
  nodesById: ReadonlyMap<number, CdpProfileNode>,
  longTasks: readonly TraceLongTask[],
  opts: { topN?: number } = {},
): LongTaskAttribution[] {
  const topN = opts.topN ?? 3;
  return longTasks.map((lt) => {
    const shares = sharesInWindow(
      pageSamples,
      nodesById,
      { startMs: lt.startTime, endMs: lt.startTime + lt.duration },
      (node) => classifyCdpNode(node),
    );
    const total = shares.totalMs;
    const top = Object.entries(shares.byCategory)
      .map(([category, ms]) => ({
        category: category as CdpCategory,
        ms,
        pctOfTask: total > 0 ? round2((ms / total) * 100) : 0,
      }))
      .sort((a, b) => b.ms - a.ms)
      .slice(0, topN);
    return {
      startTime: lt.startTime,
      duration: lt.duration,
      top,
      noSamples: top.length === 0,
    };
  });
}

export interface TimelineBucket {
  startMs: number;
  endMs: number;
  totalMs: number;
  byCategory: Record<string, number>;
}

/**
 * 把时间窗口切成 bucketCount 个等宽桶，逐桶给类别构成。
 * #457 用它证明「开销均匀铺满每一次击键」而非突发——这是判定每击键 O(文档)
 * 工作流的关键视图。边界样本归入所落桶（最后一个桶吸收右边界）。
 */
export function bucketTimeline(
  pageSamples: readonly PageSample[],
  nodesById: ReadonlyMap<number, CdpProfileNode>,
  window: { startMs: number; endMs: number },
  bucketCount: number,
  classify: (node: CdpProfileNode) => CdpCategory = classifyCdpNode,
): TimelineBucket[] {
  if (bucketCount <= 0) throw new Error("[cdp-trace] bucketCount 必须 > 0");
  const span = (window.endMs - window.startMs) / bucketCount;
  const buckets: TimelineBucket[] = Array.from(
    { length: bucketCount },
    (_, i) => ({
      startMs: round2(window.startMs + i * span),
      endMs: round2(window.startMs + (i + 1) * span),
      totalMs: 0,
      byCategory: {},
    }),
  );
  for (const s of pageSamples) {
    if (s.pageMs < window.startMs || s.pageMs > window.endMs) continue;
    const idx = Math.min(
      Math.floor((s.pageMs - window.startMs) / span),
      bucketCount - 1,
    );
    const node = nodesById.get(s.nodeId);
    const cat = node ? classify(node) : CDP_CATEGORIES.OTHER;
    const b = buckets[idx];
    b.byCategory[cat] = round2((b.byCategory[cat] ?? 0) + s.deltaUs / 1000);
    b.totalMs = round2(b.totalMs + s.deltaUs / 1000);
  }
  return buckets;
}

// ---------------------------------------------------------------------------
// 5. 报告组装（纯逻辑，诊断 spec 调用后落盘）
// ---------------------------------------------------------------------------

export interface CdpTraceReportInput {
  scenario: string;
  fixture: { lines: number; hash: string; chars: number };
  samplingIntervalUs: number;
  origin: PageTimeOrigin;
  /** 输入 burst 的页面起止与落地校验（无 burst 的场景传 null） */
  burst: {
    t0: number;
    t1: number;
    inserted: number;
    allApplied: boolean;
  } | null;
  profile: CdpCpuProfile;
  longTasks: TraceLongTask[];
  settleBuckets: unknown;
  settleEvents: unknown[];
  /** burst 时间线的分桶数（缺省 48，与 #457 诊断一致） */
  bucketCount?: number;
}

export interface CdpTraceReport {
  meta: {
    scenario: string;
    fixture: { lines: number; hash: string; chars: number };
    samplingIntervalUs: number;
    pageTimeOrigin: PageTimeOrigin;
    /** 口径声明：诊断仅用于函数级分解，不与 CI 绝对值直接对比 */
    note: string;
  };
  burst: { inserted: number; allApplied: boolean; windowMs: number } | null;
  longTaskCount: number;
  longTaskMaxMs: number;
  longTasks: LongTaskAttribution[];
  /** burst 窗口的类别构成（无 burst 数据时为 null） */
  burstShares: CategoryShares | null;
  /** burst 窗口的逐桶时间线（无 burst 数据时为空数组） */
  timelineBuckets: TimelineBucket[];
  selfTimeByFunction: FunctionSelfTime[];
  selfTimeByBundle: BundleSelfTime[];
  settleBuckets: unknown;
  settleEvents: unknown[];
}

/**
 * 组装完整诊断报告。所有数值来自上面的纯函数——单测与本 spec 走同一条调用链，
 * 报告里的每个数字都可复算。
 */
export function buildCdpTraceReport(
  input: CdpTraceReportInput,
): CdpTraceReport {
  const nodesById = indexCdpNodes(input.profile.nodes);
  const pageSamples = mapSamplesToPageMs(input.profile, input.origin);
  // burst 窗口以页面内实测的 t0/t1 为唯一数据源（不另设 origin 字段，避免两处口径）
  const burstWindow = input.burst
    ? { startMs: input.burst.t0, endMs: input.burst.t1 }
    : null;

  return {
    meta: {
      scenario: input.scenario,
      fixture: input.fixture,
      samplingIntervalUs: input.samplingIntervalUs,
      pageTimeOrigin: input.origin,
      note: "本地诊断口径，仅用于函数级分解，不与 CI 绝对值直接对比",
    },
    burst: input.burst
      ? {
          inserted: input.burst.inserted,
          allApplied: input.burst.allApplied,
          windowMs: round2(input.burst.t1 - input.burst.t0),
        }
      : null,
    longTaskCount: input.longTasks.length,
    longTaskMaxMs: round2(
      input.longTasks.reduce((m, lt) => (lt.duration > m ? lt.duration : m), 0),
    ),
    longTasks: attributeLongTasks(pageSamples, nodesById, input.longTasks),
    burstShares: burstWindow
      ? sharesInWindow(pageSamples, nodesById, burstWindow)
      : null,
    timelineBuckets: burstWindow
      ? bucketTimeline(pageSamples, nodesById, burstWindow, input.bucketCount ?? 48)
      : [],
    selfTimeByFunction: selfTimeByFunction(
      input.profile,
      input.samplingIntervalUs,
    ),
    selfTimeByBundle: selfTimeByBundle(input.profile, input.samplingIntervalUs),
    settleBuckets: input.settleBuckets,
    settleEvents: input.settleEvents,
  };
}

// ---------------------------------------------------------------------------
// 6. 页面侧采集器（page.evaluate 序列化执行，约束同 metrics.ts）
// ---------------------------------------------------------------------------

interface WindowWithCdpTrace {
  __cdpTraceLongTasks?: TraceLongTask[];
}

/**
 * 安装带时间戳的 longtask 观察器。
 * 与 metrics.ts 的 installObservers 不同：这里记 startTime（归因需要知道
 * 「哪个窗口在跑什么」），duration 列表那份仍由 installObservers 负责。
 */
export function installLongTaskRecorder(): void {
  const w = window as unknown as WindowWithCdpTrace;
  w.__cdpTraceLongTasks = [];
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        w.__cdpTraceLongTasks?.push({
          startTime: entry.startTime,
          duration: entry.duration,
          name: entry.name,
        });
      }
    }).observe({ type: "longtask", buffered: false });
  } catch {
    /* 浏览器不支持 longtask 时降级：记空列表，不抛错 */
  }
}

/** 读出已记录的 longtask（未安装时返回空数组，不伪造数据） */
export function readLongTaskRecorder(): TraceLongTask[] {
  const w = window as unknown as WindowWithCdpTrace;
  return w.__cdpTraceLongTasks ?? [];
}

// ---------------------------------------------------------------------------
// 7. CDP 会话封装
// ---------------------------------------------------------------------------

/** 采样间隔缺省 1ms（µs）：#457 诊断口径；更粗会漏掉亚毫秒函数，更细噪音大 */
export const DEFAULT_SAMPLING_INTERVAL_US = 1000;

/**
 * 开启 CPU Profiler：enable → setSamplingInterval → start。
 * 必须在被测动作之前调用（start 之后的采样才进 profile）。
 */
export async function startCdpCpuProfiler(
  page: Page,
  opts: { intervalUs?: number } = {},
): Promise<CDPSession> {
  const intervalUs = opts.intervalUs ?? DEFAULT_SAMPLING_INTERVAL_US;
  const session = await page.context().newCDPSession(page);
  await session.send("Profiler.enable");
  await session.send("Profiler.setSamplingInterval", { interval: intervalUs });
  await session.send("Profiler.start");
  return session;
}

/** 停止 Profiler 并取回 profile；同时 detach 会话（避免泄漏） */
export async function stopCdpCpuProfiler(
  session: CDPSession,
): Promise<CdpCpuProfile> {
  const stopped = (await session.send("Profiler.stop")) as {
    profile: CdpCpuProfile;
  };
  await session.detach();
  return stopped.profile;
}