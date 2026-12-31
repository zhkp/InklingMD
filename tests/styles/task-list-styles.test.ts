// 任务列表样式契约（issue #496 + 评审修订 3/4/5）
//
// 断言分两类：
// 1. 真实对比度（从 App.css 的 token 声明解析，不复制颜色）：未选描边/选中勾/已完成文字/
//    hover 态在浅色与深色下分别达到 WCAG 1.4.11（≥3:1）或 AA 正文（≥4.5:1）；
// 2. 布局与交互契约（源码事实断言）：
//    - 列表 gutter 用 --list-gutter 变量统一，不再散落 1.55rem 字面量；
//    - 任务 li 保持 display:list-item（UA list-item 计数器对全部 li 连续 → 混合有序列表
//      共用同一序号序列）；有序任务列表隐藏 UA marker，可见序号由 li::before 取
//      attr(data-label) 画在 gutter 左列，DOM 无序号列；
//    - 无序任务行只把行容器拉回所在 ul 的 gutter（负 margin = -1 × gutter，不越出列表盒）；
//    - 混合无序列表普通项圆点与复选框同一视觉列；复选框→正文 9px（E2E 断言门槛 ≥8px）；
//    - 禁用态无强调色 hover / active；导出静态复选框与编辑器观感一致。

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parse, type AtRule, type Rule } from "postcss";
import { appThemeTokens, contrastRatio, type TokenResolver } from "../helpers/theme-color";

const APP_CSS = readFileSync(resolve(process.cwd(), "src/App.css"), "utf8");
const PREFS_CSS = readFileSync(resolve(process.cwd(), "src/theme/preferences.css"), "utf8");
const root = parse(APP_CSS);
const prefsRoot = parse(PREFS_CSS);

const norm = (selector: string) => selector.replace(/\s+/g, " ").trim();

function declIn(r: typeof root, selector: string, prop: string): string | undefined {
  let value: string | undefined;
  r.walkRules((rule: Rule) => {
    const parts = rule.selector.split(",").map(norm);
    if (!parts.includes(norm(selector))) return;
    rule.walkDecls(prop, (d) => {
      value = d.value.trim();
    });
  });
  return value;
}
const decl = (selector: string, prop: string) => declIn(root, selector, prop);

/** 选择器列表里是否有某一段满足 predicate（拆开逗号逐段判断，避免误配后代选择器） */
function selectorPartsMatching(
  predicate: (part: string) => boolean,
  opts: { skipMedia?: boolean } = {},
): Array<{ selector: string; part: string; decls: Record<string, string> }> {
  const out: Array<{ selector: string; part: string; decls: Record<string, string> }> = [];
  root.walkRules((rule) => {
    // App.css 整体包在 @layer base 里（parent 是 atrule），这里只排除 @media 内的规则
    if (opts.skipMedia && rule.parent?.type === "atrule" && (rule.parent as AtRule).name === "media") {
      return;
    }
    const decls: Record<string, string> = {};
    rule.walkDecls((d) => {
      decls[d.prop] = d.value.trim();
    });
    for (const part of rule.selector.split(",").map(norm)) {
      if (predicate(part)) out.push({ selector: norm(rule.selector), part, decls });
    }
  });
  return out;
}

const CHECKBOX = ".editor-scroll .milkdown .task-checkbox";
const BOX = `${CHECKBOX}-box`;
const BOX_SVG = `${BOX} svg`;
const STATIC_BOX = ".editor-scroll .milkdown .task-checkbox-static";
const UL_WITH_TASKS = ".editor-scroll .milkdown ul:has(> li.task-item)";
const OL_WITH_TASKS = ".editor-scroll .milkdown ol:has(> li.task-item)";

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

describe("列表 gutter 与任务项计数器（#496 评审 3/4）", () => {
  it("列表缩进统一走 --list-gutter 变量，不再散落 1.55rem 字面量", () => {
    const base = ".editor-scroll .milkdown ul";
    expect(decl(base, "--list-gutter")).toBe("1.55rem");
    expect(decl(base, "padding-left")).toBe("var(--list-gutter)");
    expect(decl(".editor-scroll .milkdown ol", "--list-gutter")).toBe("1.55rem");
    expect(decl(UL_WITH_TASKS, "--list-gutter")).toBe("2.25rem");
    // 有序三列预算：序号列 + 4px + 复选框热区 24px + 5px（方框→正文 8px）= 序号列 + 33px；
    // 序号列宽按该列表实际最大序号位数分档：1 位 1.3em / 2 位 1.95em / 3 位 2.2em（100.）/
    // 4 位 2.95em（start=1000 的短列表）/ 5 位 3.7em / 6 位 4.45em
    expect(decl(OL_WITH_TASKS, "--list-gutter")).toBe("calc(1.3em + 33px)");
    // 插件按 max(已同步 label 数值, order + 子项数 - 1, 1) 的十进制位数写 data-ordinal-digits
    // （1..6 位封顶），CSS 按属性值选档
    const tier = (d: string) =>
      decl(`${OL_WITH_TASKS}[data-ordinal-digits="${d}"]`, "--list-gutter");
    expect(tier("2")).toBe("calc(1.95em + 33px)");
    expect(tier("3")).toBe("calc(2.2em + 33px)");
    expect(tier("4")).toBe("calc(2.95em + 33px)");
    expect(tier("5")).toBe("calc(3.7em + 33px)");
    expect(tier("6")).toBe("calc(4.45em + 33px)");
    // 不再用项数 / start 属性猜列宽（start=1000 的 2 项列表会被猜成 3 位档而溢出）
    expect(APP_CSS).not.toContain(":has(> li:nth-child(10))");
    expect(APP_CSS).not.toContain(":has(> li:nth-child(1000))");
    expect(APP_CSS).not.toMatch(/ol:has\(> li\.task-item\)\[start\]/);
    // 旧实现的字面量布局已移除
    expect(APP_CSS).not.toMatch(/grid-template-columns:\s*1\.55rem/);
    expect(APP_CSS).not.toMatch(/margin-left:\s*calc\(-1\.55rem/);
  });

  it("任务 li 不设 display:grid/flex：保持 list-item，UA 计数器对全部 li 连续自增", () => {
    // 只看主体正好是任务 li 的规则（不含 li 内部后代 .task-item-row 等）
    const displays = selectorPartsMatching((p) => p.endsWith("li.task-item")).flatMap((r) =>
      r.decls.display ? [{ selector: r.part, value: r.decls.display }] : [],
    );
    // 任何命中任务 li 的规则都不得改 display（否则该 li 退出 list-item 计数序列）
    expect(displays).toEqual([]);
  });

  it("有序任务列表：序号/复选框/正文三列——隐藏 UA marker，序号由 li::before 取 data-label 画在 gutter 左列，DOM 无序号列", () => {
    expect(decl(".editor-scroll .milkdown ul > li.task-item", "list-style")).toBe("none");
    // 含任务项的有序列表：全部 li（普通项与任务项）隐藏 UA marker，保持 list-item 计数
    expect(decl(`${OL_WITH_TASKS} > li`, "list-style")).toBe("none");
    expect(decl(`${OL_WITH_TASKS} > li`, "position")).toBe("relative");
    const before = `${OL_WITH_TASKS} > li::before`;
    expect(decl(before, "content")).toBe("attr(data-label)");
    expect(decl(before, "position")).toBe("absolute");
    expect(decl(before, "left")).toBe("calc(-1 * var(--list-gutter))");
    // 序号列宽 = gutter 扣掉「4px + 24px 热区 + 5px」；列宽按 data-ordinal-digits 分档
    // （3 位档 2.2em）容纳 3 位 100.
    expect(decl(before, "width")).toBe("calc(var(--list-gutter) - 33px)");
    expect(decl(before, "text-align")).toBe("right");
    expect(decl(before, "font-variant-numeric")).toBe("tabular-nums");
    expect(decl(before, "color")).toBe("var(--text-muted)");
    expect(decl(before, "line-height")).toBe("var(--content-line-height)");
    expect(decl(before, "pointer-events")).toBe("none");
    // 旧实现的自定义序号元素已删除（序号不再由 NodeView DOM 承担）
    expect(APP_CSS).not.toContain(".task-item-ordinal");
    expect(APP_CSS).not.toContain("data-list-type=\"ordered\"");
  });

  it("行容器网格：无序行拉回所在 ul 的 gutter；有序行左移 29px 让正文回到列表内容左缘（三列稳定）", () => {
    const row = ".editor-scroll .milkdown li.task-item > .task-item-row";
    expect(decl(row, "display")).toBe("grid");
    expect(decl(row, "grid-template-columns")).toBe("24px minmax(0, 1fr)");
    expect(decl(row, "column-gap")).toBe("8px");
    const ulRow = ".editor-scroll .milkdown ul > li.task-item > .task-item-row";
    expect(decl(ulRow, "grid-template-columns")).toBe("var(--list-gutter) minmax(0, 1fr)");
    expect(decl(ulRow, "column-gap")).toBe("0");
    expect(decl(ulRow, "margin-left")).toBe("calc(-1 * var(--list-gutter))");
    // 有序任务行：正文列 = 列表内容左缘（行左移 29px = 24px 热区 + 5px 尾部 → 方框→正文 8px）
    const olRow = `${OL_WITH_TASKS} > li.task-item > .task-item-row`;
    expect(decl(olRow, "grid-template-columns")).toBe("24px minmax(0, 1fr)");
    expect(decl(olRow, "column-gap")).toBe("5px");
    expect(decl(olRow, "margin-left")).toBe("-29px");
    // 任务项 li 自身不再有负 margin（不会把 li 盒拉出列表盒/侵入引用块与表格单元格）
    const liNegative = selectorPartsMatching((p) => p.endsWith("li.task-item")).filter((r) =>
      (r.decls["margin-left"] ?? "").includes("-"),
    );
    expect(liNegative).toEqual([]);
  });

  it("混合无序列表：普通项圆点画在 gutter 中央（与复选框同一视觉列）", () => {
    expect(decl(`${UL_WITH_TASKS} > li:not(.task-item)`, "list-style")).toBe("none");
    expect(decl(`${UL_WITH_TASKS} > li:not(.task-item)`, "position")).toBe("relative");
    const dot = `${UL_WITH_TASKS} > li:not(.task-item)::before`;
    expect(decl(dot, "content")).toBe('""');
    expect(decl(dot, "position")).toBe("absolute");
    // 圆点中心 = li 内容盒左缘 - gutter/2（与 justify-self:center 的复选框中心重合）
    expect(decl(dot, "left")).toBe("calc(var(--list-gutter) / -2 - 0.17em)");
    expect(decl(dot, "width")).toBe("0.34em");
    expect(decl(dot, "border-radius")).toBe("50%");
    expect(decl(dot, "background")).toBe("var(--accent)");
    expect(decl(CHECKBOX, "justify-self")).toBe("center");
  });

  it("preferences 节奏规则覆盖 .task-item-body 包装层（松列表/嵌套列表同口径）", () => {
    const sel = ".editor-scroll .milkdown .task-item-body > p";
    expect(declIn(prefsRoot, sel, "margin-block")).toBe("0");
    expect(
      declIn(prefsRoot, ".editor-scroll .milkdown .task-item-body > p + p", "margin-top"),
    ).toBe("var(--content-list-item-gap)");
    for (const nested of [
      ".editor-scroll .milkdown .task-item-body > ul",
      ".editor-scroll .milkdown .task-item-body > ol",
    ]) {
      expect(declIn(prefsRoot, nested, "margin-block")).toBe("var(--content-nested-list-gap)");
    }
  });
});

describe("任务列表视觉契约（#496）", () => {
  it("复选框是 18px 视觉方框 + ≥24px 点击热区", () => {
    expect(decl(BOX, "width")).toBe("18px");
    expect(decl(BOX, "height")).toBe("18px");
    expect(decl(CHECKBOX, "width")).toBe("24px");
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
    expect(decl(".editor-scroll .milkdown button.task-checkbox:focus-visible", "box-shadow")).toBe(
      "var(--ring)",
    );
  });

  it("已完成项不只靠颜色：勾选图形 + 文字弱化 + 删除线（只作用于本项段落）", () => {
    expect(decl(`${BOX_SVG}`, "opacity")).toBe("0");
    expect(decl(`${CHECKBOX}[aria-checked="true"] .task-checkbox-box svg`, "opacity")).toBe("1");
    const done =
      '.editor-scroll .milkdown li.task-item[data-checked="true"] > .task-item-row > .task-item-body > p';
    expect(decl(done, "color")).toBe("var(--text-muted)");
    expect(decl(done, "text-decoration")).toBe("line-through");
    expect(done).toContain("> .task-item-row > .task-item-body > p");
  });

  it("禁用态没有强调色 hover / active：所有 hover/active 规则都带 :not(:disabled) 门控", () => {
    const hover = selectorPartsMatching((p) => /task-checkbox.*:hover/.test(p), { skipMedia: true });
    expect(hover.length).toBeGreaterThan(0);
    for (const r of hover) expect(r.part, r.selector).toContain(":not(:disabled)");
    const active = selectorPartsMatching((p) => /task-checkbox.*:active/.test(p), { skipMedia: true });
    expect(active.length).toBeGreaterThan(0);
    for (const r of active) expect(r.part, r.selector).toContain(":not(:disabled)");
    // 禁用态自身有降权视觉（opacity）与默认光标
    expect(decl(".editor-scroll .milkdown button.task-checkbox:disabled", "cursor")).toBe("default");
    expect(
      decl(".editor-scroll .milkdown button.task-checkbox:disabled .task-checkbox-box", "opacity"),
    ).toBe("0.55");
  });

  it("导出静态复选框：无 CSS 靠 SVG currentColor 自洽，有 CSS 时换用主题 token", () => {
    expect(decl(`${STATIC_BOX}`, "pointer-events")).toBe("none");
    expect(decl(`${STATIC_BOX} svg`, "width")).toBe("18px");
    expect(decl(`${STATIC_BOX} .task-checkbox-outline`, "stroke")).toBe("var(--text-faint)");
    const checked =
      '.editor-scroll .milkdown li.task-item[data-checked="true"] > .task-item-row > .task-checkbox-static';
    expect(decl(`${checked} .task-checkbox-outline`, "fill")).toBe("var(--accent)");
    expect(decl(`${checked} .task-checkbox-outline`, "stroke")).toBe("var(--accent)");
    expect(decl(`${checked} .task-checkbox-tick`, "stroke")).toBe("var(--accent-fg)");
    // 防后代泄漏：已完成父任务的 data-checked 规则必须锁定到本项自己的静态标记，
    // 否则会命中嵌套的未完成子任务，把子项空框误染成已选态
    const leaky = selectorPartsMatching(
      (p) =>
        /li\.task-item\[data-checked="true"\].*\.task-checkbox-static/.test(p) &&
        !p.includes("> .task-item-row > .task-checkbox-static"),
    );
    expect(leaky).toEqual([]);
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
    // reduce 的 active 规则必须与常态按压缩放规则同特异性（同构选择器：含 :not(:disabled)），
    // 否则会被更高特异性的常态规则压过（层叠中常态规则胜出 → reduce 下仍缩放）
    const normalActive = selectorPartsMatching(
      (p) =>
        p.includes("button.task-checkbox") &&
        p.includes(":active") &&
        p.includes(".task-checkbox-box") &&
        !p.includes(".task-checkbox-box svg"),
      { skipMedia: true },
    );
    const scaled = normalActive.find((r) => r.decls.transform === "scale(0.92)");
    expect(scaled, "常态按压缩放规则应存在（scale(0.92)）").toBeDefined();
    const activeRule = inner.find(
      (r) => r.selector === scaled!.part && r.decls.transform === "none",
    );
    expect(activeRule?.decls.transform, "reduce 的 active 规则须与常态同构并在其后").toBe("none");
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
