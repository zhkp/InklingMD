// 代码高亮色板守卫（「墨纸 · 青瓷」）：
// 1) HighlightStyle 里不残留任何字面色值（特别是被替换掉的纯饱和蓝），全部指向 --syntax-* 变量；
// 2) 按 @lezer/highlight 的 tag 语义显式映射（number→--syntax-number、typeName→--syntax-type、
//    propertyName→--syntax-property …），不再允许按 oneDark 字面 hex 反推导致语义错配；
// 3) 每个 --syntax-* / --cm-* 在 App.css 的四处作用域（浅色基线 / 深色基线 /
//    `.code-block[data-code-theme="oneDark"]` / `.code-block[data-code-theme="light"]`）都有定义，
//    这样源码模式/frontmatter 跟随应用主题、代码块跟随所选代码主题。
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parse } from "postcss";
import { tags, type Tag } from "@lezer/highlight";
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

const CM_VARS = [
  "--cm-selection-bg",
  "--cm-panel-bg",
  "--cm-panel-fg",
  "--cm-panel-border",
  "--cm-search-match-bg",
  "--cm-search-match-selected-bg",
  "--cm-search-match-selected-fg",
  "--cm-active-line-bg",
  "--cm-fold-placeholder-fg",
];

/** 把 HighlightStyle.specs 摊平成「tag → color」表（modified tag 按 @lezer/highlight 约定缓存同一实例） */
function tagColorMap(): Map<Tag, string> {
  const specs = inkSyntaxHighlightStyle.specs as ReadonlyArray<{
    tag?: Tag | readonly Tag[];
    color?: string;
  }>;
  const map = new Map<Tag, string>();
  for (const spec of specs) {
    if (!spec.tag || !spec.color) continue;
    const list = Array.isArray(spec.tag) ? spec.tag : [spec.tag];
    for (const t of list as Tag[]) {
      if (!map.has(t)) map.set(t, spec.color);
    }
  }
  return map;
}

/** 读取 App.css 的规则块（选择器空白归一化后精确匹配） */
function appCssBlocks(): Map<string, Map<string, string>> {
  const css = readFileSync(resolve(process.cwd(), "src/App.css"), "utf8");
  const root = parse(css);
  const out = new Map<string, Map<string, string>>();
  root.walkRules((rule) => {
    const sel = rule.selector.replace(/\s+/g, " ").trim();
    const decls = new Map<string, string>();
    rule.walkDecls((d) => {
      decls.set(d.prop, d.value.trim());
    });
    out.set(sel, decls);
  });
  return out;
}

function blockFor(blocks: Map<string, Map<string, string>>, includes: string[]): Map<string, string> {
  for (const [sel, decls] of blocks) {
    if (includes.every((s) => sel.includes(s))) return decls;
  }
  throw new Error(`App.css 缺少包含 ${includes.join(" / ")} 的规则块`);
}

describe("代码块语法高亮：暖米色 + 青绿色板（按 tag 语义映射）", () => {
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

  it("具体 tag → token 映射语义正确（number 不再误用 type 色板、property 不再零消费）", () => {
    const map = tagColorMap();
    const expected: [Tag, string][] = [
      [tags.keyword, "var(--syntax-keyword)"],
      [tags.string, "var(--syntax-string)"],
      [tags.comment, "var(--syntax-comment)"],
      [tags.function(tags.variableName), "var(--syntax-function)"],
      [tags.number, "var(--syntax-number)"],
      [tags.bool, "var(--syntax-number)"],
      [tags.atom, "var(--syntax-number)"],
      [tags.typeName, "var(--syntax-type)"],
      [tags.className, "var(--syntax-type)"],
      [tags.propertyName, "var(--syntax-property)"],
      [tags.operator, "var(--syntax-operator)"],
      [tags.invalid, "var(--syntax-invalid)"],
    ];
    for (const [tag, token] of expected) {
      expect(map.get(tag), `${tag.toString()} 应映射到 ${token}`).toBe(token);
    }
    // 反例：旧实现按 hex 反推把 number 归入 --syntax-type、把 propertyName 归入 --syntax-name
    expect(map.get(tags.number)).not.toBe("var(--syntax-type)");
    expect(map.get(tags.propertyName)).not.toBe("var(--syntax-name)");
  });

  it("每个保留的 --syntax-* 至少被一个 tag 消费，且全部 10 个色板都在用", () => {
    const used = new Set(tagColorMap().values());
    for (const token of SYNTAX_VARS) {
      expect(used.has(`var(${token})`), `没有 tag 消费 ${token}`).toBe(true);
    }
    expect(used.size).toBe(SYNTAX_VARS.length);
  });
});

describe("App.css 色板作用域守卫", () => {
  const blocks = appCssBlocks();
  const scopes: { name: string; includes: string[] }[] = [
    { name: "浅色基线", includes: [":root", '[data-theme="light"]'] },
    { name: "深色基线", includes: ['[data-theme="dark"]'] },
    { name: "墨夜代码块", includes: ['.code-block[data-code-theme="oneDark"]'] },
    { name: "纸页代码块", includes: ['.code-block[data-code-theme="light"]'] },
  ];

  it.each(scopes)("$name 为每个 --syntax-* 提供定义（4 处色板一致完整）", ({ name, includes }) => {
    const decls = blockFor(blocks, includes);
    for (const token of SYNTAX_VARS) {
      expect(decls.get(token), `${name} 缺少 ${token}`).toBeTruthy();
    }
  });

  it.each(scopes)("$name 为每个 --cm-* 基础交互 token 提供定义", ({ name, includes }) => {
    const decls = blockFor(blocks, includes);
    for (const token of CM_VARS) {
      expect(decls.get(token), `${name} 缺少 ${token}`).toBeTruthy();
    }
  });

  it("代码块墨夜色板定义在显式 data-code-theme=oneDark 作用域，none 主题可继承应用基线", () => {
    const base = blockFor(blocks, [".editor-scroll .milkdown .code-block"]);
    const decls = [...base.keys()];
    expect(decls.some((t) => t.startsWith("--syntax-"))).toBe(false);
    expect(decls.some((t) => t.startsWith("--cm-"))).toBe(false);
  });
});
