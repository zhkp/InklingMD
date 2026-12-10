// 字数统计单元测试
// 覆盖 countStats 的：空输入、纯中文、纯英文、中英混合、行数/字符数/阅读时长
// 另有 #457 对拍测试：单遍实现必须与旧多遍实现（split/match/replace）逐字符等价

import { describe, it, expect } from "vitest";
import { countStats } from "../../src/lib/stats";

describe("countStats", () => {
  it("空字符串返回全零", () => {
    expect(countStats("")).toEqual({ words: 0, chars: 0, lines: 0, readingMinutes: 0 });
  });

  it("纯英文按词计数", () => {
    const r = countStats("hello world foo bar");
    expect(r.words).toBe(4);
    expect(r.chars).toBe(19);
    expect(r.lines).toBe(1);
  });

  it("纯中文按字计数", () => {
    const r = countStats("你好世界测试");
    expect(r.words).toBe(6);
    expect(r.chars).toBe(6);
  });

  it("中英混合：中文字数 + 英文词数", () => {
    const r = countStats("你好 world 测试 foo");
    // 中文 4 字 + 英文 2 词
    expect(r.words).toBe(6);
  });

  it("数字串算一个词", () => {
    const r = countStats("版本 12345 发布");
    // 中文按字计："版本"(2) + "发布"(2) = 4 字；数字串 "12345" = 1 词；合计 5
    expect(r.words).toBe(5);
  });

  it("多行文本行数正确", () => {
    const r = countStats("line1\nline2\nline3");
    expect(r.lines).toBe(3);
  });

  it("阅读时长下限为 1 分钟", () => {
    const r = countStats("短");
    expect(r.readingMinutes).toBe(1);
  });

  it("阅读时长按 300 字/分钟向上取整", () => {
    const text = "字".repeat(750);
    const r = countStats(text);
    expect(r.readingMinutes).toBe(3); // 750 / 300 = 2.5 → 3
  });

  it("空白字符串不计词数", () => {
    const r = countStats("   \n\t  \n");
    expect(r.words).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// #457 对拍测试：countStats 已从「split/match/replace/split 多遍实现」重写为
// 单遍字符循环（性能修复，语义必须零变化）。这里用旧算法的参考实现做对拍：
// 精选边界字符集 + 固定种子随机样本，逐字段断言完全相等。
// 若单遍实现的空白集合/CJK 区间/词边界状态机与旧实现有任何偏差，这里会红。
// ---------------------------------------------------------------------------

const WORDS_PER_MINUTE = 300; // 与实现同口径

/** 旧实现（多遍版）的参考拷贝，仅用于对拍，不进生产代码 */
function countStatsLegacy(text: string) {
  if (!text) {
    return { words: 0, chars: 0, lines: 0, readingMinutes: 0 };
  }
  const chars = text.length;
  const lines = text.split("\n").length;
  const cjkMatches = text.match(/[\u4e00-\u9fff\u3400-\u4dbf]/g);
  const cjkCount = cjkMatches ? cjkMatches.length : 0;
  const nonCjk = text.replace(/[\u4e00-\u9fff\u3400-\u4dbf]/g, " ");
  const enWords = nonCjk
    .split(/\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  const words = cjkCount + enWords.length;
  const readingMinutes =
    words > 0 ? Math.max(1, Math.ceil(words / WORDS_PER_MINUTE)) : 0;
  return { words, chars, lines, readingMinutes };
}

/**
 * 边界字符集：覆盖旧实现依赖的每一个正则语义点——
 * /\s/ 全集（含 ES 起属于 \s 的 U+FEFF）、非 \s 的易混字符（ZWSP 等
 * 绝不能当分隔符）、两个 CJK 区间及其边界、代理对、孤立代理项。
 */
const EDGE_CHARS = [
  // /\s/ 全集
  "\t", "\n", "\v", "\f", "\r", " ",
  "\u00a0", "\u1680", "\u2000", "\u2005", "\u200a",
  "\u2028", "\u2029", "\u202f", "\u205f", "\u3000", "\ufeff",
  // 非 \s 的易混字符：必须当普通字符（词内）处理
  "\u200b", "\u2060", "\u180e", "\u200c", "\u200d",
  // CJK 区间及边界
  "\u4e00", "\u9fff", "\u3400", "\u4dbf",
  "\u4dff", // 区间外（紧挨上界）
  "\u33ff", // 区间外（紧挨下界）
  "你", "好", // 区间内常规字符
  // 代理对与孤立代理项
  "\u{1f600}", "\ud800", "\udfff",
  // 常规词字符
  "a", "Z", "0", "9", "-", "_", ".", "/", "\u00e9", "\u3042", // 平假名不在 CJK 计数区间
];

/** mulberry32：固定种子 PRNG，保证对拍样本可复现（红了才能稳定复现） */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("countStats 对拍：单遍实现 ≡ 旧多遍实现（#457）", () => {
  it("精选边界字符串逐一相等", () => {
    const curated = [
      "",
      " ",
      "\n",
      "\r\n",
      "a\r\nb",
      "  lead and trail  ",
      "hello你好world", // CJK 同时是英文词的分隔符
      "你好 世界",
      "版本 12345 发布",
      "a\u200bb", // ZWSP 不是 \s：不能切断词
      "\ufeffabc", // ZWNBSP 是 \s：必须切断词
      "\u3000x\u3000", // 全角空格分隔
      "\u{1f600} ok", // emoji 算一个词
      "\ud800x\udfff", // 孤立代理项按普通字符
      "\u4e00\u9fff\u3400\u4dbf", // 四个区间边界字
      "\u4dff\u33ff", // 区间外相邻码点
      "word\u00e9word", // 非 ASCII 字母不算 CJK 也不算分隔
      "\u3042\u3042", // 平假名不在计数区间
      "a\v\fb\fc\td",
      "line1\nline2\nline3\n", // 末尾换行
      "   ",
      "\t\t\n\n",
    ];
    for (const text of curated) {
      expect(countStats(text), JSON.stringify(text)).toEqual(
        countStatsLegacy(text),
      );
    }
  });

  it("固定种子随机样本（2000 条）逐一相等", () => {
    const rand = mulberry32(457);
    const pick = (): string =>
      EDGE_CHARS[Math.floor(rand() * EDGE_CHARS.length)];
    for (let i = 0; i < 2000; i += 1) {
      const len = Math.floor(rand() * 120);
      let text = "";
      for (let j = 0; j < len; j += 1) text += pick();
      expect(countStats(text), `#${i} ${JSON.stringify(text)}`).toEqual(
        countStatsLegacy(text),
      );
    }
  });

  it("大文本（50k 字混合内容）相等且不产生数量级回归", () => {
    // 真实文档形态：段落 + 中英混排 + 空行 + 标点
    const para = "这是第 1 段 hello world 中文 mixed 12345 文本。";
    const text = Array.from(
      { length: 500 },
      (_, i) => `${para} ${i} foo${i} bar\n`,
    ).join("\n\n");
    expect(countStats(text)).toEqual(countStatsLegacy(text));
    // 单遍实现的意义所在：旧版在该规模上产生大量中间数组；
    // 这里只断言正确性，性能由 perf 基准（input-L-rich）裁决，不在单测里卡时间。
    expect(countStats(text).lines).toBeGreaterThan(1);
  });
});
