// 任务列表复选框样式回归（issue #496）
//
// 断言分两类：
// 1. 真实对比度（从 App.css 的 token 声明解析，不复制颜色）：未选描边/选中勾/已完成文字/
//    hover 态在浅色与深色下分别达到 WCAG 1.4.11（≥3:1）或 AA 正文（≥4.5:1）；
// 2. 关键视觉契约（源码事实断言）：18px 圆角方框、青瓷强调色只用于选中/焦点、
//    已完成用删除线+弱化文字（不只靠颜色）、prefers-reduced-motion 关闭过渡。

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parse, type Rule, type AtRule } from "postcss";
import { appThemeTokens, contrastRatio, type TokenResolver } from "../helpers/theme-color";

const APP_CSS = readFileSync(resolve(process.cwd(), "src/App.css"), "utf8");
const root = parse(APP_CSS);

const norm = (selector: string) => selector.replace(/\s+/g, " ").trim();

/** 取某选择器在 App.css 顶层/媒体查询内的声明（最后一次出现为准） */
function decl(selector: string, prop: string): string | undefined {
  let value: string | undefined;
  root.walkRules((rule: Rule) => {
    if (norm(rule.selector) !== norm(selector)) return;
    rule.walkDecls(prop, (d) => {
      value = d.value.trim();
    });
  });
  return value;
}

const CHECKBOX = ".editor-scroll .milkdown .task-checkbox";
const BOX = `${CHECKBOX}-box`;
const BOX_SVG = `${BOX} svg`;

function expectAA(label: string, ratio: number): void {
  expect(ratio, `${label} 对比度 ${ratio.toFixed(2)}:1 低于 WCAG AA 4.5:1`).toBeGreaterThanOrEqual(4.5);
}

function expectUI(label: string, ratio: number): void {
  expect(
    ratio,
    `${label} 对比度 ${ratio.toFixed(2)}:1 低于非文本 UI 对比度 3:1（WCAG 1.4.11）`,
  ).toBeGreaterThanOrEqual(3);
}

function ratioOn(theme: TokenResolver, fgToken: string, baseToken: string, layers: string[] = []) {
  const bg = theme.layeredBg(
    baseToken,
    layers.map((token) => ({ token })),
  );
  return contrastRatio(theme.get(fgToken), bg);
}

describe("任务列表视觉契约（#496）", () => {
  it("复选框是 18px 视觉方框 + ≥24px 点击热区", () => {
    expect(decl(BOX, "width")).toBe("18px");
    expect(decl(BOX, "height")).toBe("18px");
    expect(decl(CHECKBOX, "min-width")).toBe("24px");
    expect(decl(CHECKBOX, "min-height")).toBe("24px");
    expect(decl(CHECKBOX, "height")).toBe("calc(1em * var(--content-line-height))");
    expect(decl(BOX, "border-radius")).toBe("5px");
  });

  it("青瓷强调色只用于选中勾与焦点：未选态用中性描边，不用强调色填充", () => {
    expect(decl(BOX, "border")).toContain("var(--text-faint)");
    expect(decl(BOX, "background")).toBe("transparent");
    expect(decl(`${CHECKBOX}[aria-checked="true"] .task-checkbox-box`, "background")).toBe(
      "var(--accent)",
    );
    expect(decl(`${CHECKBOX}[aria-checked="true"] .task-checkbox-box`, "border-color")).toBe(
      "var(--accent)",
    );
    expect(decl(`${CHECKBOX}:focus-visible`, "box-shadow")).toBe("var(--ring)");
  });

  it("已完成项不只靠颜色：勾选图形 + 文字弱化 + 删除线", () => {
    expect(decl(`${BOX_SVG}`, "opacity")).toBe("0");
    expect(decl(`${CHECKBOX}[aria-checked="true"] .task-checkbox-box svg`, "opacity")).toBe("1");
    const done = '.editor-scroll .milkdown li.task-item[data-checked="true"] > .task-item-body > p';
    expect(decl(done, "color")).toBe("var(--text-muted)");
    expect(decl(done, "text-decoration")).toBe("line-through");
    // 只影响本项自己的段落：嵌套子项（li 里的 ul/li）不继承删除线
    expect(done).toContain("> .task-item-body > p");
  });

  it("任务项不再显示列表圆点，正文与普通列表项左缘对齐（网格列 = ul 左内边距）", () => {
    const li = ".editor-scroll .milkdown li.task-item";
    expect(decl(li, "list-style")).toBe("none");
    expect(decl(li, "display")).toBe("grid");
    expect(decl(li, "grid-template-columns")).toBe("1.55rem minmax(0, 1fr)");
    expect(decl(li, "margin-left")).toBe("-1.55rem");
    // 与 ul/ol 的 padding-left 同值（正文左缘对齐的前提）
    expect(
      decl(".editor-scroll .milkdown ul, .editor-scroll .milkdown ol", "padding-left"),
    ).toBe("1.55rem");
  });

  it("prefers-reduced-motion: reduce 关闭所有过渡与按压缩放", () => {
    const medias: AtRule[] = [];
    root.walkAtRules("media", (at) => {
      if (at.params.includes("prefers-reduced-motion: reduce")) medias.push(at);
    });
    expect(medias.length).toBeGreaterThan(0);
    const inner = medias.flatMap((at) => {
      const rules: Array<{ selector: string; decls: Record<string, string> }> = [];
      at.walkRules((r) => {
        const decls: Record<string, string> = {};
        r.walkDecls((d) => {
          decls[d.prop] = d.value.trim();
        });
        rules.push({ selector: norm(r.selector), decls });
      });
      return rules;
    });
    const boxRule = inner.find(
      (r) => r.selector.includes(BOX) && r.selector.includes(".task-checkbox-box svg"),
    );
    expect(boxRule?.decls.transition).toBe("none");
    const activeRule = inner.find((r) => r.selector.includes(":active"));
    expect(activeRule?.decls.transform).toBe("none");
  });
});

describe("任务列表对比度（#496，浅色/深色基线）", () => {
  for (const mode of ["light", "dark"] as const) {
    const theme = appThemeTokens(mode);

    it(`${mode}：未选态描边 --text-faint on --editor-bg ≥ 3:1（非文本 UI）`, () => {
      expectUI(`${mode} 未选描边`, ratioOn(theme, "--text-faint", "--editor-bg"));
    });

    it(`${mode}：未选 hover 描边 --accent on --accent-subtle over --editor-bg ≥ 3:1`, () => {
      expectUI(
        `${mode} hover 描边`,
        ratioOn(theme, "--accent", "--editor-bg", ["--accent-subtle"]),
      );
    });

    it(`${mode}：选中勾 --accent-fg on --accent ≥ 4.5:1`, () => {
      expectAA(`${mode} 选中勾`, ratioOn(theme, "--accent-fg", "--accent"));
    });

    it(`${mode}：选中 hover --accent-fg on --accent-hover ≥ 4.5:1`, () => {
      expectAA(`${mode} 选中 hover`, ratioOn(theme, "--accent-fg", "--accent-hover"));
    });

    it(`${mode}：已完成文字 --text-muted on --editor-bg ≥ 4.5:1`, () => {
      expectAA(`${mode} 已完成文字`, ratioOn(theme, "--text-muted", "--editor-bg"));
    });
  }
});
