import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { openFile, openMockWorkspace, openSettings } from "./helpers";

const PRESETS = {
  relaxed: { line: 1.86, paragraph: 0.95, list: 0.95, item: 0.32, nested: 0.24, block: 1.05, quote: 1.45, quotePadding: 0.75, quoteParagraph: 0.35, rule: 2.2, table: 1.05, cell: 0.58, h1Padding: 0.8, h2Top: 2.3, h2Bottom: 0.9 },
  balanced: { line: 1.72, paragraph: 0.72, list: 0.72, item: 0.22, nested: 0.16, block: 0.85, quote: 1.15, quotePadding: 0.65, quoteParagraph: 0.28, rule: 1.75, table: 0.85, cell: 0.48, h1Padding: 0.7, h2Top: 1.85, h2Bottom: 0.7 },
  compact: { line: 1.6, paragraph: 0.5, list: 0.5, item: 0.14, nested: 0.1, block: 0.6, quote: 0.82, quotePadding: 0.5, quoteParagraph: 0.2, rule: 1.3, table: 0.6, cell: 0.38, h1Padding: 0.58, h2Top: 1.45, h2Bottom: 0.5 },
} as const;

type Preset = keyof typeof PRESETS;
const px = (rem: number) => rem * 16;

async function selectSpacing(page: Page, preset: Preset): Promise<void> {
  await page.locator(`.spacing-option[data-spacing="${preset}"]`).click();
  await expect(page.locator("html")).toHaveAttribute("data-content-spacing", preset);
}

test.describe("#479 行段间距偏好控件", () => {
  test.beforeEach(async ({ page }) => {
    await openMockWorkspace(page);
    await openFile(page, "readme.md");
  });

  test("默认适中，点击即时生效、持久化且不替换编辑器", async ({ page }) => {
    const editor = await page.locator(".ProseMirror").elementHandle();
    expect(editor).not.toBeNull();
    await openSettings(page);
    const group = page.getByRole("radiogroup", { name: "行段间距" });
    await expect(group.getByRole("radio")).toHaveCount(3);
    await expect(group.getByRole("radio", { name: /^适中：/ })).toBeChecked();
    await expect(page.locator(".spacing-options")).toHaveCSS(
      "grid-template-columns",
      /.+ .+ .+/,
    );

    await selectSpacing(page, "compact");
    const stored = await page.evaluate(() => localStorage.getItem("inkling-settings"));
    expect(stored).toContain('"contentSpacing":"compact"');
    expect(
      await page.evaluate((node) => document.querySelector(".ProseMirror") === node, editor),
    ).toBe(true);

    await page.locator(".settings-reset").click();
    await expect(group.getByRole("radio", { name: /^适中：/ })).toBeChecked();
    await expect(page.locator("html")).toHaveAttribute("data-content-spacing", "balanced");
  });

  test("原生 radio 方向键切换，刷新后首帧恢复档位", async ({ page }) => {
    await openSettings(page);
    const balanced = page.getByRole("radio", { name: /^适中：/ });
    await balanced.focus();
    await page.keyboard.press("ArrowRight");
    await expect(page.locator("html")).toHaveAttribute("data-content-spacing", "compact");
    await page.keyboard.press("ArrowLeft");
    await expect(page.locator("html")).toHaveAttribute("data-content-spacing", "balanced");
    await page.keyboard.press("ArrowLeft");
    await expect(page.locator("html")).toHaveAttribute("data-content-spacing", "relaxed");

    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-content-spacing", "relaxed");
    await openMockWorkspace(page);
    await openFile(page, "readme.md");
    await openSettings(page);
    await expect(page.getByRole("radio", { name: /^宽松：/ })).toBeChecked();
  });

  test("窄屏改为纵排且卡片不溢出", async ({ page }) => {
    await page.setViewportSize({ width: 420, height: 760 });
    await openSettings(page);
    await expect(page.locator(".spacing-options")).toHaveCSS("grid-template-columns", /^[\d.]+px$/);
    const layout = await page.evaluate(() => {
      const modal = document.querySelector(".settings-modal")!.getBoundingClientRect();
      const cards = [...document.querySelectorAll(".spacing-option")].map((el) => {
        const rect = el.getBoundingClientRect();
        return { left: rect.left, right: rect.right, width: rect.width };
      });
      return {
        modalLeft: modal.left,
        modalRight: modal.right,
        cards,
        pageOverflow: document.documentElement.scrollWidth > window.innerWidth,
      };
    });
    expect(layout.pageOverflow).toBe(false);
    for (const card of layout.cards) {
      expect(card.width).toBeGreaterThan(200);
      expect(card.left).toBeGreaterThanOrEqual(layout.modalLeft);
      expect(card.right).toBeLessThanOrEqual(layout.modalRight);
    }
  });
});

function realBundledFiles(): Record<string, string> {
  const root = join("src-tauri", "resources", "themes");
  const files: Record<string, string> = {};
  for (const name of readdirSync(root)) {
    if (!name.endsWith(".css") && name !== "manifest.json") continue;
    files[`/mock-resource/themes/${name}`] = readFileSync(join(root, name), "utf8");
  }
  return files;
}

async function installSpacingFixture(page: Page): Promise<void> {
  await page.evaluate(() => {
    document.querySelector(".spacing-fixture")?.remove();
    const fixture = document.createElement("div");
    fixture.className = "ProseMirror spacing-fixture";
    fixture.innerHTML = `
      <h1>一级标题</h1><h2>二级标题</h2><p>正文段落</p>
      <ul><li>列表项<ul><li>嵌套列表</li></ul></li></ul>
      <blockquote><p>引用段落</p></blockquote><hr>
      <table><tbody><tr><td>单元格</td><td><p>单元格段落</p></td><th><p>表头段落</p></th></tr></tbody></table>
      <div class="code-block"><pre>code</pre></div>
      <div class="math-display">x</div><div class="mermaid-block">mermaid</div>
      <div class="callout-block">callout</div><div class="toc-block">toc</div>
      <div class="frontmatter-block">frontmatter</div><p>末尾段落</p>`;
    document.querySelector(".editor-scroll .milkdown")!.appendChild(fixture);
  });
}

async function expectPresetStyles(page: Page, preset: Preset): Promise<void> {
  const expected = PRESETS[preset];
  const actual = await page.evaluate(() => {
    const root = document.querySelector(".spacing-fixture")!;
    const one = <T extends Element = HTMLElement>(selector: string) =>
      root.querySelector<T>(selector)!;
    const style = (selector: string) => getComputedStyle(one(selector));
    const number = (value: string) => Number.parseFloat(value);
    const paragraph = style("p");
    const h1 = style("h1");
    const h2 = style("h2");
    const blocks = [".code-block", ".math-display", ".mermaid-block", ".callout-block", ".toc-block", ".frontmatter-block"].map(
      (selector) => number(style(selector).marginTop),
    );
    return {
      pRatio: number(paragraph.lineHeight) / number(paragraph.fontSize),
      pTop: number(paragraph.marginTop),
      h1Ratio: number(h1.lineHeight) / number(h1.fontSize),
      h1Padding: number(h1.paddingBottom),
      h2Top: number(h2.marginTop),
      h2Bottom: number(h2.marginBottom),
      listTop: number(style("ul").marginTop),
      itemTop: number(style("li").marginTop),
      nestedTop: number(style("li ul").marginTop),
      quoteTop: number(style("blockquote").marginTop),
      quotePadding: number(style("blockquote").paddingTop),
      quoteParagraph: number(style("blockquote p").marginTop),
      ruleTop: number(style("hr").marginTop),
      tableTop: number(style("table").marginTop),
      cellPadding: number(style("td").paddingTop),
      // 真实 GFM 单元格内是 p；段落间距不得叠加在单元格 padding 之上
      cellParagraphMargins: ["td p", "th p"].flatMap((selector) => {
        const cellParagraph = style(selector);
        return [number(cellParagraph.marginTop), number(cellParagraph.marginBottom)];
      }),
      blocks,
      firstTop: number((root.firstElementChild as HTMLElement).style.marginTop || getComputedStyle(root.firstElementChild!).marginTop),
      lastBottom: number(getComputedStyle(root.lastElementChild!).marginBottom),
    };
  });

  expect(actual.pRatio).toBeCloseTo(expected.line, 5);
  expect(actual.pTop).toBeCloseTo(px(expected.paragraph), 3);
  expect(actual.h1Ratio).toBeCloseTo(1.32, 5);
  expect(actual.h1Padding).toBeCloseTo(px(expected.h1Padding), 3);
  expect(actual.h2Top).toBeCloseTo(px(expected.h2Top), 3);
  expect(actual.h2Bottom).toBeCloseTo(px(expected.h2Bottom), 3);
  expect(actual.h2Top / actual.h2Bottom).toBeGreaterThanOrEqual(1.8);
  expect(actual.listTop).toBeCloseTo(px(expected.list), 3);
  expect(actual.itemTop).toBeCloseTo(px(expected.item), 3);
  expect(actual.nestedTop).toBeCloseTo(px(expected.nested), 3);
  expect(actual.quoteTop).toBeCloseTo(px(expected.quote), 3);
  expect(actual.quotePadding).toBeCloseTo(px(expected.quotePadding), 3);
  expect(actual.quoteParagraph).toBeCloseTo(px(expected.quoteParagraph), 3);
  expect(actual.ruleTop).toBeCloseTo(px(expected.rule), 3);
  expect(actual.tableTop).toBeCloseTo(px(expected.table), 3);
  expect(actual.cellPadding).toBeCloseTo(px(expected.cell), 3);
  for (const margin of actual.cellParagraphMargins) expect(margin).toBe(0);
  for (const margin of actual.blocks) expect(margin).toBeCloseTo(px(expected.block), 3);
  expect(actual.firstTop).toBe(0);
  expect(actual.lastBottom).toBe(0);
}

test("#479 内置基线与六套预装主题下三档计算样式一致", async ({ page }) => {
  test.setTimeout(120_000);
  await page.addInitScript((files) => {
    (window as unknown as { __inklingThemesMock?: unknown }).__inklingThemesMock = {
      root: "/mock-appdata/themes",
      bundledRoot: "/mock-resource/themes",
      files,
    };
  }, realBundledFiles());
  await openMockWorkspace(page);
  await openFile(page, "readme.md");
  await installSpacingFixture(page);

  for (const themeId of ["builtin:light", "bundled:drake", "bundled:drake-dark", "bundled:lapis", "bundled:lapis-dark", "bundled:notion", "bundled:notion-dark"]) {
    if (themeId !== "builtin:light") {
      await page.getByTitle("主题").click();
      await page.locator(`[data-theme-option="${themeId}"]`).click();
      await expect(page.locator("html")).toHaveAttribute("data-theme-id", themeId);
      await expect.poll(() => page.locator("#inkling-theme").textContent()).toContain("@layer theme");
    }
    for (const preset of ["relaxed", "balanced", "compact"] as const) {
      await page.evaluate((value) => {
        document.documentElement.setAttribute("data-content-spacing", value);
      }, preset);
      await expectPresetStyles(page, preset);
    }
  }
});
