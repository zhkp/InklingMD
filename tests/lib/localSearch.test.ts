// 本地搜索（无文件夹工作区全局搜索数据源，#500）纯函数单测

import { describe, expect, it } from "vitest";
import {
  checkLocalRegex,
  searchLocalSources,
  type LocalSearchSource,
} from "../../src/lib/localSearch";

const OPTIONS = { query: "needle", caseSensitive: false, useRegex: false };

function source(path: string, content: string, unsaved = false): LocalSearchSource {
  return { path, content, unsaved };
}

describe("searchLocalSources（#500）", () => {
  it("按来源顺序命中；干净来源不带 unsaved，未保存来源带 unsaved 标记", () => {
    const sources = [
      source("/w/draft.md", "# 草稿\n\n刚写下的 needle 目标行。\n", true),
      source("/w/clean.md", "# 干净文件\n\n干净文件里的 needle 内容。\n", false),
      source("/w/recent.md", "# 最近\n\n最近文件里的 needle 内容。\n", false),
    ];
    const merged = searchLocalSources(sources, OPTIONS, 5000);

    expect(merged.truncated).toBe(false);
    expect(merged.unsupportedBufferRegex).toBe(false);
    expect(merged.hits).toHaveLength(3);
    expect(merged.hits.map((h) => [h.path, h.line, h.unsaved ?? false])).toEqual([
      ["/w/draft.md", 3, true],
      ["/w/clean.md", 3, false],
      ["/w/recent.md", 3, false],
    ]);
    expect("unsaved" in merged.hits[1]).toBe(false);
  });

  it("总命中预算耗尽时截断并继续探测：恰好占满上限不误报截断", () => {
    const twoHitsEach = [
      source("/w/a.md", "needle one\nneedle two\n"),
      source("/w/b.md", "needle three\nneedle four\n"),
    ];

    const exact = searchLocalSources(twoHitsEach, OPTIONS, 4);
    expect(exact.hits).toHaveLength(4);
    expect(exact.truncated).toBe(false);

    const capped = searchLocalSources(twoHitsEach, OPTIONS, 2);
    expect(capped.hits).toHaveLength(2);
    expect(capped.hits.every((h) => h.path === "/w/a.md")).toBe(true);
    expect(capped.truncated).toBe(true);
  });

  it("正则语法不受支持时透传 unsupportedBufferRegex（不静默当无结果）", () => {
    const merged = searchLocalSources(
      [source("/w/a.md", "needle here")],
      { query: "(?i)needle", caseSensitive: false, useRegex: true },
      5000,
    );
    expect(merged.hits).toEqual([]);
    expect(merged.unsupportedBufferRegex).toBe(true);
  });

  it("来源统计区分实际检索 / 语法不支持 / 非 ASCII 语义差异，预算耗尽后的探测也计数", () => {
    const mixed = searchLocalSources(
      [source("/w/ascii.md", "needle\n"), source("/w/zh.md", "中文内容\n")],
      { query: "\\w+", caseSensitive: false, useRegex: true },
      5000,
    );
    expect(mixed.searchedCount).toBe(1);
    expect(mixed.syntaxUnsupportedCount).toBe(0);
    expect(mixed.semanticsUnsupportedCount).toBe(1);
    expect(mixed.hits).toHaveLength(1);

    const syntax = searchLocalSources(
      [source("/w/a.md", "中文 need\n")],
      { query: "\\p{Han}", caseSensitive: false, useRegex: true },
      5000,
    );
    expect(syntax.searchedCount).toBe(0);
    expect(syntax.syntaxUnsupportedCount).toBe(1);
    expect(syntax.semanticsUnsupportedCount).toBe(0);

    // 预算恰好被第一个文件占满：后续非 ASCII 来源在 probe 阶段记为 semantics，
    // 再后续可命中来源在 probe 阶段置 truncated 并结束
    const budgeted = searchLocalSources(
      [
        source("/w/a.md", "aa bb\n"),
        source("/w/zh.md", "中文\n"),
        source("/w/b.md", "cc\n"),
      ],
      { query: "\\w+", caseSensitive: true, useRegex: true },
      2,
    );
    expect(budgeted.hits).toHaveLength(2);
    expect(budgeted.truncated).toBe(true);
    expect(budgeted.semanticsUnsupportedCount).toBe(1);
    // a.md 正常检索 + b.md 在预算耗尽后的探测中确认命中（计入 searchedCount）
    expect(budgeted.searchedCount).toBe(2);
  });

  it("checkLocalRegex 区分可用 / 语法错误 / Rust 风格本地不支持", () => {
    expect(checkLocalRegex("needle", false)).toBe("ok");
    expect(checkLocalRegex("needle[12]", true)).toBe("ok");
    expect(checkLocalRegex("(", true)).toBe("invalid");
    expect(checkLocalRegex("a{2,1}", false)).toBe("invalid");
    // Rust regex 合法但 JS 引擎不可编译的写法：归为 unsupported，不误报成语法错误
    expect(checkLocalRegex("(?i)needle", false)).toBe("unsupported");
    expect(checkLocalRegex("(?P<year>\\d{4})", false)).toBe("unsupported");
    // JS 可编译但搜索时由 bufferSearch 判不支持的构造（\p{...}）：预检放行、结果透传
    expect(checkLocalRegex("\\p{Han}+", false)).toBe("ok");
  });
});
