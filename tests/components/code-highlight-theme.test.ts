// 代码高亮色板守卫（「墨纸 · 青瓷」）：
// 1) HighlightStyle 里不残留任何字面色值（特别是被替换掉的纯饱和蓝），全部指向 --syntax-* 变量；
// 2) 每个 --syntax-* 在 App.css 里都有「浅色基线 + 深色基线 + 墨夜代码块 + 纸页代码块」四处定义，
//    这样源码模式/frontmatter 跟随应用主题、代码块跟随所选代码主题。
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { inkSyntaxHighlightStyle } from "../../src/lib/codemirror-shared";

const SYNTAX_VARS = [
  "--syntax-keyword",
  "--syntax-name",
  "--syntax-function",
  "--syntax-string",
  "--syntax-number",
  "--syntax-comment",
  "--syntax-operator",
  "--syntax-type",
  "--syntax-property",
  "--syntax-invalid",
];

describe("代码块语法高亮：暖米色 + 青绿色板", () => {
  const specs = inkSyntaxHighlightStyle.specs as ReadonlyArray<Record<string, unknown>>;

  it("所有字面颜色都重映射为 --syntax-* 变量，不残留硬编码色（含纯饱和蓝）", () => {
    const colors = specs
      .map((s) => s.color)
      .filter((c): c is string => typeof c === "string");
    expect(colors.length).toBeGreaterThan(0);
    for (const color of colors) {
      expect(color).toMatch(/^var\(--syntax-[a-z]+\)$/);
    }
  });

  it("覆盖主要语法分组（关键字 / 字符串 / 注释 / 函数 / 数字 / 类型）", () => {
    const used = new Set(specs.map((s) => s.color));
    for (const token of [
      "--syntax-keyword",
      "--syntax-string",
      "--syntax-comment",
      "--syntax-function",
      "--syntax-number",
      "--syntax-type",
    ]) {
      expect(used.has(`var(${token})`), `缺少 ${token} 的映射`).toBe(true);
    }
  });

  it("App.css 为每个 --syntax-* 提供 4 处定义（明/暗基线 + 墨夜/纸页代码块）", () => {
    const css = readFileSync(resolve(process.cwd(), "src/App.css"), "utf8");
    for (const token of SYNTAX_VARS) {
      const count = css.match(new RegExp(`${token}\\s*:`, "g"))?.length ?? 0;
      expect(count, `${token} 定义次数`).toBeGreaterThanOrEqual(4);
    }
  });
});
