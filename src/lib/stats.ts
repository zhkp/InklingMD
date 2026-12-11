// 字数统计工具
// 中文按字计，英文按词计，混合时取中文数 + 英文词数
//
// 实现口径（issue #457）：单遍字符循环，与旧版「split/match/replace/split」
// 多遍实现**逐字符等价**（tests/unit/stats.test.ts 有对拍测试锁住）：
//   · 行数 = "\n" 计数 + 1（旧版 split("\n").length）；
//   · CJK（\u4e00-\u9fff 与 \u3400-\u4dbf，仅 BMP 码元）按字计，
//     且旧版会把 CJK replace 成空格——即 CJK 同时是英文词的分隔符；
//   · 英文/数字词 = 非空白连续段（空白集合与 JS /\s/ 完全一致，
//     见 isSpaceCode；U+FEFF 在 ES 起属于 \s，也必须是分隔符）。
// 旧版对 20k 行全文做 5 遍 O(n) 遍历并产生数个大数组（match 的全量 CJK
// 数组、replace 的全文副本、split 的词数组），单次可达 155ms 且制造 GC
// 尖刺；单遍版零中间分配。

import { perfProbeEnd, perfProbeStart } from "./perf-probe";

export interface DocStats {
  /** 字数（中文按字，英文按词，数字串算一个词） */
  words: number;
  /** 字符数（含空格和换行） */
  chars: number;
  /** 行数 */
  lines: number;
  /** 预计阅读时长（分钟） */
  readingMinutes: number;
}

const WORDS_PER_MINUTE = 300; // 中文阅读速度，约 300 字/分钟

/**
 * 是否 JS /\s/ 空白（逐码元与正则一致）。
 * /\s/ = [\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]。
 * 注意 \u200b（ZWSP）、\u2060 等**不是** /\s/，不能当分隔符。
 */
function isSpaceCode(code: number): boolean {
  return (
    code === 0x09 || // \t
    code === 0x0a || // \n
    code === 0x0b || // \v
    code === 0x0c || // \f
    code === 0x0d || // \r
    code === 0x20 || // 空格
    code === 0xa0 || // NBSP
    code === 0x1680 || // Ogham space mark
    (code >= 0x2000 && code <= 0x200a) || // 各类空格
    code === 0x2028 || // 行分隔符
    code === 0x2029 || // 段分隔符
    code === 0x202f || // 窄 NBSP
    code === 0x205f || // 中数学空格
    code === 0x3000 || // 全角空格
    code === 0xfeff // ZWNBSP（ES 起属于 \s）
  );
}

/** 是否 CJK 计数区间（与旧版正则 [\u4e00-\u9fff\u3400-\u4dbf] 一致，仅 BMP） */
function isCjkCode(code: number): boolean {
  return (
    (code >= 0x4e00 && code <= 0x9fff) || (code >= 0x3400 && code <= 0x4dbf)
  );
}

/** 统计 Markdown 文本的字数等信息（单遍扫描，语义与旧多遍实现等价） */
export function countStats(text: string): DocStats {
  const probeStart = perfProbeStart();
  if (!text) {
    perfProbeEnd("stats", probeStart);
    return { words: 0, chars: 0, lines: 0, readingMinutes: 0 };
  }

  let chars = 0;
  let lines = 1;
  let cjkCount = 0;
  let enWords = 0;
  /** 当前是否处于一个英文/数字词内（词边界状态机） */
  let inWord = false;

  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    chars += 1;

    if (isCjkCode(code)) {
      // CJK 按字计；旧版把 CJK replace 成空格，所以它同时切断英文词
      cjkCount += 1;
      if (inWord) {
        enWords += 1;
        inWord = false;
      }
    } else if (isSpaceCode(code)) {
      if (inWord) {
        enWords += 1;
        inWord = false;
      }
      if (code === 0x0a) lines += 1;
    } else {
      inWord = true;
    }
  }
  if (inWord) enWords += 1;

  const words = cjkCount + enWords;
  const readingMinutes = words > 0 ? Math.max(1, Math.ceil(words / WORDS_PER_MINUTE)) : 0;

  perfProbeEnd("stats", probeStart);
  return { words, chars, lines, readingMinutes };
}
