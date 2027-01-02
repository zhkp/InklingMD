// 本地搜索（无文件夹工作区时的全局搜索数据源，#500）
//
// 单文件模式 / 仅打开若干文件时没有可扫描的工作区根目录：
// - 已打开标签页直接搜索内存内容（未保存的修改即时可见）；
// - 最近打开但当前未打开的最近文件由调用方读取磁盘内容后传入（不可读的跳过，不中断搜索）。
//
// 本模块不读 store、不碰 DOM：输入是调用方收集好的来源列表，输出与
// bufferSearch 的合并结果同形（hits / truncated / unsupportedBufferRegex）。
// 命中预算与「恰好占满上限不误报截断」语义对齐 Rust 侧 MAX_TOTAL_HITS。

import { searchBuffer, type MergedSearchResult } from "./bufferSearch";
import type { SearchHit } from "./fs";

export interface LocalSearchSource {
  /** 文件完整路径（未命名草稿为 untitled-N 虚拟路径） */
  path: string;
  /** 文件内容 */
  content: string;
  /** 内容尚未保存到磁盘（dirty tab / 未命名草稿）→ 命中带「未保存」标记 */
  unsaved: boolean;
}

export interface LocalSearchOptions {
  query: string;
  caseSensitive: boolean;
  useRegex: boolean;
}

/** 本地（浏览器正则引擎）对查询正则可支持性的判定结果 */
export type LocalRegexCheck = "ok" | "invalid" | "unsupported";

/**
 * 是否像 Rust regex 支持、但 JS RegExp 无法编译的写法
 *
 * 本地搜索没有 Rust 侧兜底，需要在提示上区分「语法写错了」与「本地引擎不支持该写法」：
 * - 内联标志 `(?i)` / 作用域标志 `(?i:...)`、Rust 命名组 `(?P<name>...)`；
 * - Unicode 属性类 `\p{...}` / `\P{...}`、文本锚点 `\A` `\z` `\Z`、码点转义 `\x{...}`；
 * - POSIX 字符类 `[[:alpha:]]`。
 * 这只是提示用的启发式分类，不改变 `searchBuffer` 的真实匹配/拒绝语义。
 */
function looksLikeRustOnlyRegex(pattern: string): boolean {
  return (
    /\(\?[a-zA-Z-]+[:)]/.test(pattern) ||
    /\(\?P</.test(pattern) ||
    /\\[pP]\{/.test(pattern) ||
    /\\[AzZ]/.test(pattern) ||
    /\\x\{[\dA-Fa-f]+\}/.test(pattern) ||
    /\[\[:/.test(pattern) ||
    /\[:\^?[a-z]+:\]/.test(pattern)
  );
}

/**
 * 本地搜索的正则预检（只在无文件夹本地搜索路径使用）
 *
 * - `ok`：交给 searchLocalSources 正常检索（其中 Rust 专用构造若被 bufferSearch 判为
 *   `unsupportedBufferRegex` 仍会通过结果向上透传）；
 * - `unsupported`：Rust 写法在本地 JS 引擎不可用，调用方应展示「暂不支持本地搜索」的指导，
 *   不要误报成语法错误；
 * - `invalid`：真正的正则语法错误，给出括号/转义检查提示。
 */
export function checkLocalRegex(
  query: string,
  caseSensitive: boolean,
): LocalRegexCheck {
  try {
    new RegExp(query, caseSensitive ? "g" : "gi");
    return "ok";
  } catch {
    return looksLikeRustOnlyRegex(query) ? "unsupported" : "invalid";
  }
}

export interface LocalSearchResult extends MergedSearchResult {
  /** 原文来源中实际完成检索的文件数（不含因正则受限被跳过的来源） */
  searchedCount: number;
  /** 因 Rust 语法/语义偏移在本地不受支持而跳过检索的来源数（如 \p{...}） */
  syntaxUnsupportedCount: number;
  /** 因内容含非 ASCII 且查询使用 \w/\d/\b 等语义差异而跳过检索的来源数 */
  semanticsUnsupportedCount: number;
}

/**
 * 在本地来源（已打开标签页 + 最近文件）中搜索
 *
 * - 顺序即 sources 顺序（调用方：先已打开标签页，后最近文件）；
 * - 共用 maxHits 总预算：预算耗尽后继续用 maxHits=1 探测是否还有命中，有才置 truncated；
 * - 任一来源命中触发截断/正则不支持都要向上透传，避免静默丢结果；
 * - 额外返回 searchedCount / syntaxUnsupportedCount / semanticsUnsupportedCount，
 *   供 UI 区分「完全未检索」「部分来源未检索且零命中」「部分来源未检索但有命中」（#500）。
 */
export function searchLocalSources(
  sources: LocalSearchSource[],
  options: LocalSearchOptions,
  maxHits: number,
): LocalSearchResult {
  const hits: SearchHit[] = [];
  let truncated = false;
  let unsupportedBufferRegex = false;
  let searchedCount = 0;
  let syntaxUnsupportedCount = 0;
  let semanticsUnsupportedCount = 0;
  let remaining = maxHits;

  const accountUnsupported = (kind: "syntax" | "semantics" | undefined) => {
    unsupportedBufferRegex = true;
    if (kind === "semantics") semanticsUnsupportedCount++;
    else syntaxUnsupportedCount++;
  };

  for (const source of sources) {
    if (remaining <= 0) {
      const probe = searchBuffer(source.path, source.content, {
        ...options,
        maxHits: 1,
        unsaved: source.unsaved,
      });
      if (probe.unsupported) {
        accountUnsupported(probe.unsupportedKind);
      } else {
        searchedCount++;
        if (probe.hits.length > 0) truncated = true;
      }
      if (truncated) break;
      continue;
    }
    const result = searchBuffer(source.path, source.content, {
      ...options,
      maxHits: remaining,
      unsaved: source.unsaved,
    });
    if (result.unsupported) {
      accountUnsupported(result.unsupportedKind);
    } else {
      searchedCount++;
    }
    hits.push(...result.hits);
    remaining -= result.hits.length;
    if (result.exceeded) truncated = true;
  }

  return {
    hits,
    truncated,
    unsupportedBufferRegex,
    searchedCount,
    syntaxUnsupportedCount,
    semanticsUnsupportedCount,
  };
}
