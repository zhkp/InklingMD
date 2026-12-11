// CDP 诊断能力的纯逻辑契约测试（issue #457 阶段 0 沉淀 / #463）
//
// 为什么放在 tests/unit：vitest.config.ts 排除了 tests/perf/**，而 cdp-trace.ts
// 的归类/对齐/聚合是 #463 归因结论的数字来源（报告里每个占比都经这些函数算出），
// 必须有真实断言锁定，防止后续改动悄悄改变口径。
//
// 测试数据说明：节点（callFrame / hitCount / url）与时间线片段全部取自 #457 的
// 真实诊断产物（input-L-rich 20k 行 fixture，hash c0580cf40b67，
// Profiler.setSamplingInterval(1000µs)）。窗口算术用 1ms 间隔的精确值断言，
// 避免浮点容差掩盖口径错误。

import { describe, expect, it } from "vitest";
import {
  attributeLongTasks,
  bucketTimeline,
  buildCdpTraceReport,
  buildSampleTimesUs,
  bundleNameOf,
  CDP_CATEGORIES,
  classifyCdpNode,
  indexCdpNodes,
  mapSamplesToPageMs,
  selfTimeByBundle,
  selfTimeByFunction,
  sharesInWindow,
  type CdpCpuProfile,
  type CdpProfileNode,
} from "../perf/cdp-trace";

// ---------------------------------------------------------------------------
// 真实数据切片（#457 诊断产物 tmp/cdp-diag-output.json，逐字段摘录）
// ---------------------------------------------------------------------------

const MILKDOWN_URL =
  "http://localhost:8787/assets/vendor_milkdown-Bc8ApK-J.js";
const FRAMEWORK_URL =
  "http://localhost:8787/assets/vendor_framework-DfbC24fC.js";
const INDEX_URL = "http://localhost:8787/assets/index-DoRKCR49.js";

/** 真实节点：(program) self 3579ms（issue 报告原值） */
const NODE_PROGRAM: CdpProfileNode = {
  id: 2,
  callFrame: {
    functionName: "(program)",
    scriptId: "0",
    url: "",
    lineNumber: -1,
    columnNumber: -1,
  },
  hitCount: 3579,
};

/** 真实节点：execCommand self 1503ms（测试装置的文本插入路径） */
const NODE_EXEC_COMMAND: CdpProfileNode = {
  id: 108,
  callFrame: {
    functionName: "execCommand",
    scriptId: "0",
    url: "",
    lineNumber: -1,
    columnNumber: -1,
  },
  hitCount: 1503,
};

/** 真实节点：DecorationSet.forChild，self 2085ms——渲染/装饰遍历主热路径 */
const NODE_FOR_CHILD: CdpProfileNode = {
  id: 206,
  callFrame: {
    functionName: "forChild",
    scriptId: "7",
    url: MILKDOWN_URL,
    lineNumber: 19657,
    columnNumber: 10,
  },
  hitCount: 2085,
};

/** 真实节点：iterDeco（hitCount 14） */
const NODE_ITER_DECO: CdpProfileNode = {
  id: 204,
  callFrame: {
    functionName: "iterDeco",
    scriptId: "7",
    url: MILKDOWN_URL,
    lineNumber: 17694,
    columnNumber: 17,
  },
  hitCount: 14,
};

/** 真实节点：updateChildren（hitCount 3） */
const NODE_UPDATE_CHILDREN: CdpProfileNode = {
  id: 203,
  callFrame: {
    functionName: "updateChildren",
    scriptId: "7",
    url: MILKDOWN_URL,
    lineNumber: 17067,
    columnNumber: 16,
  },
  hitCount: 3,
};

/** 真实节点：findIndex（位置解析路径；hitCount 1——self time 低不代表不在热路径上，
 *  热路径证据在 samples 时间线而非 hitCount，这正是本模块两条口径并存的原因） */
const NODE_FIND_INDEX: CdpProfileNode = {
  id: 132,
  callFrame: {
    functionName: "findIndex",
    scriptId: "7",
    url: MILKDOWN_URL,
    lineNumber: 8770,
    columnNumber: 11,
  },
  hitCount: 1,
};

/** 真实节点：resolve（hitCount 0） */
const NODE_RESOLVE: CdpProfileNode = {
  id: 131,
  callFrame: {
    functionName: "resolve",
    scriptId: "7",
    url: MILKDOWN_URL,
    lineNumber: 9451,
    columnNumber: 16,
  },
  hitCount: 0,
};

/** 真实节点：nodesBetween（hitCount 0） */
const NODE_NODES_BETWEEN: CdpProfileNode = {
  id: 21,
  callFrame: {
    functionName: "nodesBetween",
    scriptId: "7",
    url: MILKDOWN_URL,
    lineNumber: 9602,
    columnNumber: 14,
  },
  hitCount: 0,
};

/** 真实节点：(idle) */
const NODE_IDLE: CdpProfileNode = {
  id: 247,
  callFrame: {
    functionName: "(idle)",
    scriptId: "0",
    url: "",
    lineNumber: -1,
    columnNumber: -1,
  },
  hitCount: 248,
};

/** 真实节点：(garbage collector) */
const NODE_GC: CdpProfileNode = {
  id: 264,
  callFrame: {
    functionName: "(garbage collector)",
    scriptId: "0",
    url: "",
    lineNumber: -1,
    columnNumber: -1,
  },
  hitCount: 28,
};

/** 真实节点：countStats 在应用 bundle 内（#462 后 burst 期间 0 采样） */
const NODE_COUNT_STATS: CdpProfileNode = {
  id: 844,
  callFrame: {
    functionName: "countStats",
    scriptId: "4",
    url: INDEX_URL,
    lineNumber: 16901,
    columnNumber: 19,
  },
  hitCount: 0,
};

/** 真实节点：React 提交路径（vendor_framework chunk） */
const NODE_REACT_COMMIT: CdpProfileNode = {
  id: 40,
  callFrame: {
    functionName: "commitBeforeMutationEffects",
    scriptId: "5",
    url: FRAMEWORK_URL,
    lineNumber: 7159,
    columnNumber: 38,
  },
  hitCount: 51,
};

/** 真实 profile 头：startTime（单调时钟 µs）与前 8 个 timeDeltas（首个 266ms 为
 *  profiler 启动空窗）、前 8 个 samples（全部命中 (program) 节点） */
const REAL_START_TIME = 19772176966;
const REAL_TIME_DELTAS = [266295, 1604, 1047, 1078, 1081, 1083, 1087, 1088];
const REAL_SAMPLES = [2, 2, 2, 2, 2, 2, 2, 2];
/** 真实页面时间锚点（#457 诊断 meta.pageTimeOrigin.profileStart） */
const REAL_PROFILE_START_MS = 10172.199999999255;
/** 真实 burst 窗口（#457 诊断 meta：burstStart/burstEnd） */
const REAL_BURST_START = 10597.199999999255;
const REAL_BURST_END = 20111.39999999851;

const REAL_NODES = [
  NODE_PROGRAM,
  NODE_EXEC_COMMAND,
  NODE_FOR_CHILD,
  NODE_ITER_DECO,
  NODE_UPDATE_CHILDREN,
  NODE_FIND_INDEX,
  NODE_RESOLVE,
  NODE_NODES_BETWEEN,
  NODE_IDLE,
  NODE_GC,
  NODE_COUNT_STATS,
  NODE_REACT_COMMIT,
];

/** 用真实节点 + 指定 samples/timeDeltas 组一份 profile（时间线算术可精确断言） */
function profileWith(
  nodes: CdpProfileNode[],
  samples: number[],
  timeDeltas: number[],
  startTime = REAL_START_TIME,
): CdpCpuProfile {
  return {
    nodes,
    startTime,
    endTime: startTime + timeDeltas.reduce((s, d) => s + d, 0),
    samples,
    timeDeltas,
  };
}

// ---------------------------------------------------------------------------
// 归类
// ---------------------------------------------------------------------------

describe("classifyCdpNode：#457 实测调用树的类别口径", () => {
  it("特殊原生帧：(program) / execCommand / (idle) / GC", () => {
    expect(classifyCdpNode(NODE_PROGRAM)).toBe(CDP_CATEGORIES.NATIVE_PROGRAM);
    expect(classifyCdpNode(NODE_EXEC_COMMAND)).toBe(
      CDP_CATEGORIES.NATIVE_EXEC_COMMAND,
    );
    expect(classifyCdpNode(NODE_IDLE)).toBe(CDP_CATEGORIES.IDLE);
    expect(classifyCdpNode(NODE_GC)).toBe(CDP_CATEGORIES.GC);
  });

  it("milkdown bundle 的渲染/装饰遍历函数 → milkdown:render/deco", () => {
    expect(classifyCdpNode(NODE_FOR_CHILD)).toBe(CDP_CATEGORIES.MILKDOWN_RENDER);
    expect(classifyCdpNode(NODE_ITER_DECO)).toBe(CDP_CATEGORIES.MILKDOWN_RENDER);
    expect(classifyCdpNode(NODE_UPDATE_CHILDREN)).toBe(
      CDP_CATEGORIES.MILKDOWN_RENDER,
    );
  });

  it("milkdown bundle 的位置解析函数 → milkdown:position-resolve", () => {
    expect(classifyCdpNode(NODE_FIND_INDEX)).toBe(
      CDP_CATEGORIES.MILKDOWN_POSITION,
    );
    expect(classifyCdpNode(NODE_RESOLVE)).toBe(CDP_CATEGORIES.MILKDOWN_POSITION);
    expect(classifyCdpNode(NODE_NODES_BETWEEN)).toBe(
      CDP_CATEGORIES.MILKDOWN_POSITION,
    );
  });

  it("milkdown bundle 内未列入热路径集合的函数 → milkdown:other（不误归）", () => {
    const node: CdpProfileNode = {
      id: 999,
      callFrame: {
        functionName: "someMilkdownHelper",
        scriptId: "7",
        url: MILKDOWN_URL,
        lineNumber: 100,
      },
      hitCount: 1,
    };
    expect(classifyCdpNode(node)).toBe(CDP_CATEGORIES.MILKDOWN_OTHER);
  });

  it("同名函数不在 milkdown bundle 内不算渲染/解析（bundle 门控）", () => {
    // forEach/eq/check 等泛化名只在 prosemirror 语境下才算热路径
    const node: CdpProfileNode = {
      id: 998,
      callFrame: { functionName: "forChild", url: INDEX_URL, lineNumber: 1 },
      hitCount: 1,
    };
    expect(classifyCdpNode(node)).not.toBe(CDP_CATEGORIES.MILKDOWN_RENDER);
  });

  it("vendor_framework → react；index-* → app；/src/ dev 模块 → app", () => {
    expect(classifyCdpNode(NODE_REACT_COMMIT)).toBe(CDP_CATEGORIES.REACT);
    const appNode: CdpProfileNode = {
      id: 845,
      callFrame: { functionName: "getMarkdown", url: INDEX_URL, lineNumber: 5 },
      hitCount: 1,
    };
    expect(classifyCdpNode(appNode)).toBe(CDP_CATEGORIES.APP);
    const devNode: CdpProfileNode = {
      id: 846,
      callFrame: {
        functionName: "countStats",
        url: "http://localhost:1420/src/lib/stats.ts",
        lineNumber: 10,
      },
      hitCount: 1,
    };
    expect(classifyCdpNode(devNode)).toBe(CDP_CATEGORIES.APP);
  });

  it("其它 bundle（如 vendor_mermaid）→ other，不吞进已知类别", () => {
    const node: CdpProfileNode = {
      id: 997,
      callFrame: {
        functionName: "render",
        url: "http://localhost:8787/assets/vendor_mermaid-hDVdbhlT.js",
        lineNumber: 1,
      },
      hitCount: 1,
    };
    expect(classifyCdpNode(node)).toBe(CDP_CATEGORIES.OTHER);
  });

  it("bundleNameOf：取文件名、去 query、空 url 返回空串", () => {
    expect(bundleNameOf(MILKDOWN_URL)).toBe("vendor_milkdown-Bc8ApK-J.js");
    expect(bundleNameOf(`${INDEX_URL}?v=2`)).toBe("index-DoRKCR49.js");
    expect(bundleNameOf("")).toBe("");
  });
});

// ---------------------------------------------------------------------------
// 时间线对齐
// ---------------------------------------------------------------------------

describe("buildSampleTimesUs / mapSamplesToPageMs：单调时钟 → 页面时间轴", () => {
  it("真实 timeDeltas 的累加口径：times[i] = startTime + Σ deltas[0..i]", () => {
    const profile = profileWith(REAL_NODES, REAL_SAMPLES, REAL_TIME_DELTAS);
    const times = buildSampleTimesUs(profile);
    expect(times).toHaveLength(REAL_TIME_DELTAS.length);
    // 首个 delta 是 266ms 的 profiler 启动空窗（真实值），其后是 ~1ms 采样间隔
    expect(times[0]).toBe(REAL_START_TIME + 266295);
    expect(times[1]).toBe(REAL_START_TIME + 266295 + 1604);
    expect(times[2]).toBe(REAL_START_TIME + 266295 + 1604 + 1047);
  });

  it("samples 与 timeDeltas 长度不齐时抛错（数据不齐不得静默错位）", () => {
    const profile = profileWith(REAL_NODES, REAL_SAMPLES.slice(0, 5), REAL_TIME_DELTAS);
    expect(() => buildSampleTimesUs(profile)).toThrow(/samples=5 timeDeltas=8/);
  });

  it("真实锚点换算：首样本页面时刻 = 10438.495ms（#457 报告同值）", () => {
    const profile = profileWith(REAL_NODES, REAL_SAMPLES, REAL_TIME_DELTAS);
    const samples = mapSamplesToPageMs(profile, {
      profileStart: REAL_PROFILE_START_MS,
      profileEnd: 20951.3,
    });
    // 10172.199999999255 + 266295/1000 = 10438.494999999255
    expect(samples[0].pageMs).toBeCloseTo(10438.495, 6);
    expect(samples[0].nodeId).toBe(2);
    expect(samples[0].deltaUs).toBe(266295);
    // 第二个样本：+1604µs
    expect(samples[1].pageMs).toBeCloseTo(10440.099, 6);
  });

  it("真实首样本落在 burst 窗口之外（启动空窗不得混入 burst 归因）", () => {
    const profile = profileWith(REAL_NODES, REAL_SAMPLES, REAL_TIME_DELTAS);
    const samples = mapSamplesToPageMs(profile, {
      profileStart: REAL_PROFILE_START_MS,
      profileEnd: 20951.3,
    });
    const shares = sharesInWindow(samples, indexCdpNodes(REAL_NODES), {
      startMs: REAL_BURST_START,
      endMs: REAL_BURST_END,
    });
    // 真实前 8 个样本（页面时刻 10438.5~10447.7ms）全部早于 burstStart 10597.2ms
    expect(shares.totalMs).toBe(0);
    expect(shares.byCategory).toEqual({});
  });
});

// ---------------------------------------------------------------------------
// 窗口聚合 / self-time
// ---------------------------------------------------------------------------

describe("sharesInWindow：窗口内按类别加权聚合", () => {
  // 精确算术用 1ms 间隔的采样（与 Profiler.setSamplingInterval(1000) 同口径：
  // deltaUs=1000 即页面时刻 +1ms）
  const nodes = indexCdpNodes([
    NODE_PROGRAM,
    NODE_FOR_CHILD,
    NODE_EXEC_COMMAND,
    NODE_ITER_DECO,
  ]);

  it("闭区间窗口：按采样点实际间隔加权，边界样本计入", () => {
    // 页面时刻 1/2/3/4ms，各代表 1000µs
    const profile = profileWith(
      [NODE_PROGRAM, NODE_FOR_CHILD, NODE_EXEC_COMMAND],
      [2, 206, 108, 206],
      [1000, 1000, 1000, 1000],
      0,
    );
    const samples = mapSamplesToPageMs(profile, { profileStart: 0, profileEnd: 5 });
    const shares = sharesInWindow(samples, nodes, { startMs: 1, endMs: 3 });
    // 窗口 [1, 3] 闭区间：1(program) + 2(forChild) + 3(execCommand)
    expect(shares.totalMs).toBe(3);
    expect(shares.byCategory).toEqual({
      [CDP_CATEGORIES.NATIVE_PROGRAM]: 1,
      [CDP_CATEGORIES.MILKDOWN_RENDER]: 1,
      [CDP_CATEGORIES.NATIVE_EXEC_COMMAND]: 1,
    });
  });

  it("窗口外样本被排除；窗口边界不吸附窗口外样本", () => {
    const profile = profileWith(
      [NODE_PROGRAM, NODE_FOR_CHILD],
      [2, 206],
      [1000, 5000],
      0,
    );
    const samples = mapSamplesToPageMs(profile, { profileStart: 0, profileEnd: 10 });
    // 样本时刻 1ms(program) / 6ms(forChild)；窗口 [2, 5] 两者都不在
    const shares = sharesInWindow(samples, nodes, { startMs: 2, endMs: 5 });
    expect(shares.totalMs).toBe(0);
  });

  it("未知 nodeId 计入 other（profile 缺节点不崩、不误归）", () => {
    const profile = profileWith([NODE_PROGRAM], [9999], [1000], 0);
    const samples = mapSamplesToPageMs(profile, { profileStart: 0, profileEnd: 5 });
    const shares = sharesInWindow(samples, nodes, { startMs: 0, endMs: 5 });
    expect(shares.byCategory[CDP_CATEGORIES.OTHER]).toBe(1);
  });
});

describe("selfTimeByFunction / selfTimeByBundle：hitCount × interval 口径", () => {
  const profile = profileWith(REAL_NODES, [], []);

  it("(program) self = 3579ms、forChild self = 2085ms（#457 报告原值可复算）", () => {
    const list = selfTimeByFunction(profile, 1000);
    const program = list.find((f) => f.functionName === "(program)");
    const forChild = list.find((f) => f.functionName === "forChild");
    const execCommand = list.find((f) => f.functionName === "execCommand");
    expect(program?.ms).toBe(3579);
    expect(forChild?.ms).toBe(2085);
    expect(execCommand?.ms).toBe(1503);
    // 降序排列
    expect(list[0].ms).toBeGreaterThanOrEqual(list[1].ms);
  });

  it("hitCount=0 的节点不进表（resolve/countStats 未采到 self 样本）", () => {
    const list = selfTimeByFunction(profile, 1000, 100);
    expect(list.find((f) => f.functionName === "resolve")).toBeUndefined();
    expect(list.find((f) => f.functionName === "countStats")).toBeUndefined();
  });

  it("pct 为占总 self time 的百分比（真实切片合计 7494 个采样点）", () => {
    const list = selfTimeByFunction(profile, 1000, 100);
    const totalHits =
      3579 + 1503 + 2085 + 14 + 3 + 1 + 248 + 28 + 51; // = 7494（hitCount>0 的真实节点）
    const program = list.find((f) => f.functionName === "(program)");
    expect(program?.pct).toBeCloseTo((3579 / totalHits) * 100, 2);
    const sum = list.reduce((s, f) => s + f.pct, 0);
    // 逐项 round2 后有累积舍入误差，总量仍应收敛到 100% 附近
    expect(Math.abs(sum - 100)).toBeLessThan(0.5);
  });

  it("topN 截断生效", () => {
    const list = selfTimeByFunction(profile, 1000, 3);
    expect(list).toHaveLength(3);
  });

  it("bundle 聚合：vendor_milkdown = forChild+iterDeco+updateChildren+findIndex = 2103ms", () => {
    const bundles = selfTimeByBundle(profile, 1000, 100);
    const milkdown = bundles.find((b) => b.bundle === "vendor_milkdown-Bc8ApK-J.js");
    expect(milkdown?.ms).toBe(2103);
    const framework = bundles.find((b) => b.bundle === "vendor_framework-DfbC24fC.js");
    expect(framework?.ms).toBe(51);
    // 无 url 的原生帧归 (no-url)，与 bundle 名不混淆
    const noUrl = bundles.find((b) => b.bundle === "(no-url)");
    expect(noUrl?.ms).toBe(3579 + 1503 + 248 + 28);
  });
});

// ---------------------------------------------------------------------------
// longtask 归因 / 时间线分桶 / 报告组装
// ---------------------------------------------------------------------------

describe("attributeLongTasks：长任务窗口内找主导类别", () => {
  // 页面时刻 1/3/4/5ms：program(1000µs) → forChild(2000µs) → forChild(1000µs) → execCommand(1000µs)
  const profile = profileWith(
    [NODE_PROGRAM, NODE_FOR_CHILD, NODE_EXEC_COMMAND],
    [2, 206, 206, 108],
    [1000, 2000, 1000, 1000],
    0,
  );
  const nodes = indexCdpNodes(profile.nodes);
  const samples = mapSamplesToPageMs(profile, { profileStart: 0, profileEnd: 10 });

  it("窗口主导类别与占比（渲染 3/4、原生 1/4）", () => {
    const result = attributeLongTasks(samples, nodes, [
      { startTime: 1, duration: 3 },
    ]);
    expect(result).toHaveLength(1);
    const lt = result[0];
    expect(lt.noSamples).toBe(false);
    // 窗口 [1, 4]：program(1ms) + forChild(2ms) + forChild(1ms) = 4ms，render 占 3ms
    expect(lt.top[0].category).toBe(CDP_CATEGORIES.MILKDOWN_RENDER);
    expect(lt.top[0].ms).toBe(3);
    expect(lt.top[0].pctOfTask).toBeCloseTo(75, 6);
    expect(lt.top[1].category).toBe(CDP_CATEGORIES.NATIVE_PROGRAM);
    expect(lt.top[1].pctOfTask).toBeCloseTo(25, 6);
    // 窗口外的 execCommand（5ms）不得进入归因
    expect(lt.top.find((t) => t.category === CDP_CATEGORIES.NATIVE_EXEC_COMMAND)).toBeUndefined();
  });

  it("窗口内无采样 → noSamples=true（不得把「没采到」当成「没开销」）", () => {
    const result = attributeLongTasks(samples, nodes, [
      { startTime: 80, duration: 10 },
    ]);
    expect(result[0].noSamples).toBe(true);
    expect(result[0].top).toEqual([]);
  });
});

describe("bucketTimeline：burst 均匀性视图（#457 的关键判定视图）", () => {
  const profile = profileWith(
    [NODE_PROGRAM, NODE_FOR_CHILD],
    [2, 206, 206],
    [1000, 1000, 1000],
    0,
  );
  const nodes = indexCdpNodes(profile.nodes);
  const samples = mapSamplesToPageMs(profile, { profileStart: 0, profileEnd: 10 });

  it("4 桶等宽切分：样本入桶、右边界样本被末桶吸收", () => {
    // 样本时刻 1/2/3ms；窗口 [1, 4]，span=0.75
    // → idx 0 / 1 / 2（3→floor(2/0.75)=2），末桶吸收右边界
    const buckets = bucketTimeline(samples, nodes, { startMs: 1, endMs: 4 }, 4);
    expect(buckets).toHaveLength(4);
    expect(buckets[0].totalMs).toBe(1);
    expect(buckets[1].totalMs).toBe(1);
    expect(buckets[2].totalMs).toBe(1);
    expect(buckets[3].totalMs).toBe(0);
    expect(buckets[0].byCategory[CDP_CATEGORIES.NATIVE_PROGRAM]).toBe(1);
    expect(buckets[1].byCategory[CDP_CATEGORIES.MILKDOWN_RENDER]).toBe(1);
    expect(buckets[3].startMs).toBeCloseTo(3.25, 6);
    expect(buckets[3].endMs).toBeCloseTo(4, 6);
  });

  it("右边界样本落末桶（min(idx, n-1) 吸收）", () => {
    const edge = profileWith([NODE_PROGRAM], [2], [1000], 0);
    const edgeSamples = mapSamplesToPageMs(edge, { profileStart: 0, profileEnd: 10 });
    // 样本时刻 1ms = 窗口右边界
    const buckets = bucketTimeline(edgeSamples, nodes, { startMs: 0, endMs: 1 }, 2);
    expect(buckets[0].totalMs).toBe(0);
    expect(buckets[1].totalMs).toBe(1);
  });

  it("bucketCount<=0 抛错", () => {
    expect(() =>
      bucketTimeline(samples, nodes, { startMs: 0, endMs: 10 }, 0),
    ).toThrow(/bucketCount/);
  });
});

describe("buildCdpTraceReport：报告组装（诊断 spec 的同一调用链）", () => {
  it("用真实节点/真实 delta 组装：窗口归因、分桶、self-time、透传字段全部一致", () => {
    // 真实 delta 值 + 真实节点：页面时刻 10438.495 / 10440.099 / 10441.146 / 10442.224
    const profile = profileWith(
      [NODE_PROGRAM, NODE_FOR_CHILD, NODE_EXEC_COMMAND],
      [2, 206, 206, 108],
      [266295, 1604, 1047, 1078],
    );
    const report = buildCdpTraceReport({
      scenario: "input-L-rich single burst (test)",
      fixture: { lines: 20000, hash: "c0580cf40b67", chars: 60 },
      samplingIntervalUs: 1000,
      origin: {
        profileStart: REAL_PROFILE_START_MS,
        profileEnd: REAL_PROFILE_START_MS + 10820.1,
      },
      burst: { t0: 10440, t1: 10442, inserted: 60, allApplied: true },
      profile,
      longTasks: [{ startTime: 10438, duration: 5 }],
      settleBuckets: { statsSettle: { count: 1, totalMs: 6.3, maxMs: 6.3 } },
      settleEvents: [{ name: "statsSettle", trigger: "autosave", start: 1, end: 2 }],
    });

    // meta 透传
    expect(report.meta.fixture.hash).toBe("c0580cf40b67");
    expect(report.meta.samplingIntervalUs).toBe(1000);
    expect(report.meta.pageTimeOrigin.profileStart).toBe(REAL_PROFILE_START_MS);

    // burst 汇总
    expect(report.burst).toEqual({ inserted: 60, allApplied: true, windowMs: 2 });
    expect(report.longTaskCount).toBe(1);
    expect(report.longTaskMaxMs).toBe(5);

    // burst 窗口 [10440, 10442]：10440.099(forChild 1604µs) + 10441.146(forChild 1047µs)；
    // 10442.224(execCommand) 超出右边界被排除
    expect(report.burstShares?.totalMs).toBe(2.65);
    expect(report.burstShares?.byCategory).toEqual({
      [CDP_CATEGORIES.MILKDOWN_RENDER]: 2.65,
    });

    // 时间线分桶（缺省 48 桶）
    expect(report.timelineBuckets).toHaveLength(48);

    // self-time 是 hitCount 口径（profile.nodes[].hitCount × interval）：
    // (program) 3579 个采样点 = 3579ms（#457 报告原值）；
    // 时间线首样本 266295µs 的权重则进入窗口归因（burstShares），两者口径不同
    const program = report.selfTimeByFunction.find(
      (f) => f.functionName === "(program)",
    );
    expect(program?.ms).toBe(3579);
    expect(report.selfTimeByBundle.length).toBeGreaterThan(0);

    // 透传字段原样保留
    expect(report.settleEvents).toHaveLength(1);
    expect(report.settleBuckets).toEqual({
      statsSettle: { count: 1, totalMs: 6.3, maxMs: 6.3 },
    });
  });

  it("无 burst 数据时 burstShares=null、timelineBuckets=[]（不伪造窗口）", () => {
    const profile = profileWith([NODE_PROGRAM], [2], [1000]);
    const report = buildCdpTraceReport({
      scenario: "no-burst",
      fixture: { lines: 1000, hash: "x", chars: 0 },
      samplingIntervalUs: 1000,
      origin: { profileStart: 0, profileEnd: 2 },
      burst: null,
      profile,
      longTasks: [],
      settleBuckets: {},
      settleEvents: [],
    });
    expect(report.burst).toBeNull();
    expect(report.burstShares).toBeNull();
    expect(report.timelineBuckets).toEqual([]);
    expect(report.longTaskCount).toBe(0);
    expect(report.longTaskMaxMs).toBe(0);
  });
});