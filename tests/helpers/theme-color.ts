/**
 * 主题 token 解析 + WCAG 对比度核算共享工具（#472 评审阻塞项 3/4 的回归护栏）。
 *
 * - token 值从 App.css 的真实规则块（浅色/深色基线、墨夜/纸页代码块）与
 *   builtin-themes.ts 的真实覆盖文本解析，不在测试里抄一份颜色；
 * - 支持 `var(--x)` 链式解析与 rgba 半透明层合成（hover / active 底是叠加层）；
 * - 对比度按 WCAG 2.x 相对亮度公式计算。
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parse, type Rule } from "postcss";
import { BUILTIN_SELF_THEMES } from "../../src/theme/builtin-themes";

export type RGBA = [number, number, number, number];

export function parseColor(input: string): RGBA {
  const s = input.trim().toLowerCase();
  if (s.startsWith("#")) {
    let h = s.slice(1);
    if (h.length === 3) h = h.split("").map((c) => c + c).join("");
    if (h.length !== 6) throw new Error(`不支持的颜色字面量：${input}`);
    return [
      parseInt(h.slice(0, 2), 16),
      parseInt(h.slice(2, 4), 16),
      parseInt(h.slice(4, 6), 16),
      1,
    ];
  }
  const m = /^rgba?\(([^)]+)\)$/.exec(s);
  if (m) {
    const parts = m[1].split(/[,\s/]+/).filter(Boolean).map(Number);
    if (parts.length < 3 || parts.some((n) => Number.isNaN(n))) {
      throw new Error(`无法解析颜色：${input}`);
    }
    return [parts[0], parts[1], parts[2], parts[3] ?? 1];
  }
  throw new Error(`无法解析颜色：${input}`);
}

/** 半透明前景色叠到不透明底色上（CSS source-over 近似） */
export function composite(fg: string | RGBA, bg: string | RGBA): RGBA {
  const f = typeof fg === "string" ? parseColor(fg) : fg;
  const b = typeof bg === "string" ? parseColor(bg) : bg;
  const a = f[3];
  return [
    f[0] * a + b[0] * (1 - a),
    f[1] * a + b[1] * (1 - a),
    f[2] * a + b[2] * (1 - a),
    1,
  ];
}

function luminance(c: RGBA): number {
  const f = (v: number) => {
    const n = v / 255;
    return n <= 0.04045 ? n / 12.92 : Math.pow((n + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]);
}

export function contrastRatio(fg: string | RGBA, bg: string | RGBA): number {
  const l1 = luminance(typeof fg === "string" ? parseColor(fg) : fg);
  const l2 = luminance(typeof bg === "string" ? parseColor(bg) : bg);
  const [hi, lo] = l1 > l2 ? [l1, l2] : [l2, l1];
  return (hi + 0.05) / (lo + 0.05);
}

export interface TokenResolver {
  /** 原始声明值（未解析 var） */
  raw: Map<string, string>;
  /** 解析后的 token 值（沿 var() 链解析；缺失或循环抛错） */
  get(name: string): string;
  /** 在某个底色 token 上叠加若干半透明层（token 名或字面颜色），返回合成后的不透明 RGB */
  layeredBg(baseToken: string, layers: (string | { token: string })[]): RGBA;
}

function buildResolver(raw: Map<string, string>): TokenResolver {
  const cache = new Map<string, string>();
  const get = (name: string, seen: Set<string> = new Set()): string => {
    if (cache.has(name)) return cache.get(name)!;
    if (seen.has(name)) throw new Error(`token 循环引用：${[...seen, name].join(" → ")}`);
    const value = raw.get(name);
    if (value === undefined) throw new Error(`未定义的 token：${name}`);
    const alias = /^var\(\s*(--[\w-]+)\s*\)$/.exec(value);
    let resolved = value;
    if (alias) {
      seen.add(name);
      resolved = get(alias[1], seen);
    }
    cache.set(name, resolved);
    return resolved;
  };
  return {
    raw,
    get: (name) => get(name),
    layeredBg: (baseToken, layers) => {
      let bg: RGBA = parseColor(get(baseToken));
      for (const layer of layers) {
        const color = typeof layer === "string" ? layer : get(layer.token);
        bg = composite(color, bg);
      }
      return bg;
    },
  };
}

let appRulesCache: Rule[] | null = null;

function appRules(): Rule[] {
  if (appRulesCache) return appRulesCache;
  const css = readFileSync(resolve(process.cwd(), "src/App.css"), "utf8");
  const rules: Rule[] = [];
  parse(css).walkRules((rule) => {
    rules.push(rule);
  });
  appRulesCache = rules;
  return rules;
}

function declMap(rule: Rule): Map<string, string> {
  const map = new Map<string, string>();
  rule.walkDecls((d) => {
    map.set(d.prop, d.value.trim());
  });
  return map;
}

function normSelector(rule: Rule): string {
  return rule.selector.replace(/\s+/g, " ").trim();
}

/** 取 App.css 中指定选择器（空白归一化）的 token 声明；找不到抛错 */
export function appRuleTokens(selector: string): Map<string, string> {
  const found = appRules().find((r) => normSelector(r) === selector);
  if (!found) throw new Error(`App.css 缺少规则：${selector}`);
  return declMap(found);
}

const LIGHT_SELECTOR = ':root, [data-theme="light"]';
const DARK_SELECTOR = '[data-theme="dark"]';

/** 应用基线 token（浅色或深色），overrides 为叠加覆盖（如内置主题的 :root 声明） */
export function appThemeTokens(
  mode: "light" | "dark",
  overrides: Record<string, string> = {},
): TokenResolver {
  const raw = new Map(appRuleTokens(mode === "dark" ? DARK_SELECTOR : LIGHT_SELECTOR));
  for (const [k, v] of Object.entries(overrides)) raw.set(k, v);
  return buildResolver(raw);
}

/** 从一段 `:root { --x: y; }` 文本里取 token 声明 */
export function cssTokenDeclarations(css: string): Record<string, string> {
  const out: Record<string, string> = {};
  parse(css).walkDecls((d) => {
    if (d.prop.startsWith("--")) out[d.prop] = d.value.trim();
  });
  return out;
}

/** 解析某套内置主题：基线（按主题 mode）+ 该主题 CSS 文本覆盖 */
export function builtinThemeTokens(themeId: string): TokenResolver {
  const theme = BUILTIN_SELF_THEMES.find((t) => t.id === themeId);
  if (!theme) throw new Error(`未知内置主题：${themeId}`);
  const css = theme.css?.kind === "text" ? theme.css.text : "";
  return appThemeTokens(theme.mode, cssTokenDeclarations(css));
}

export const CODE_BLOCK_SELECTOR = ".editor-scroll .milkdown .code-block";

/** 解析代码块主题的局部 token（应用明/暗基线 + .code-block 结构 token + data-code-theme 色板） */
export function codeBlockTokens(
  theme: "oneDark" | "light" | "none",
  mode: "light" | "dark" = "light",
): TokenResolver {
  const raw = new Map(appRuleTokens(mode === "dark" ? DARK_SELECTOR : LIGHT_SELECTOR));
  for (const [k, v] of appRuleTokens(CODE_BLOCK_SELECTOR)) raw.set(k, v);
  const scope =
    theme === "oneDark"
      ? `${CODE_BLOCK_SELECTOR}[data-code-theme="oneDark"]`
      : `${CODE_BLOCK_SELECTOR}[data-code-theme="${theme}"]`;
  for (const [k, v] of appRuleTokens(scope)) raw.set(k, v);
  return buildResolver(raw);
}
