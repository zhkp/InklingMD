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

  test("三档样张同文异密：计算样式与真实渲染高度都可区分", async ({ page }) => {
    await openSettings(page);
    const metrics = await page.evaluate(() => {
      const out: Record<
        string,
        { ratio: number; gap: number; height: number; tags: string[]; inside: boolean }
      > = {};
      for (const preset of ["relaxed", "balanced", "compact"] as const) {
        const card = document.querySelector<HTMLElement>(
          `.spacing-option[data-spacing="${preset}"]`,
        )!;
        const pageEl = card.querySelector<HTMLElement>(".spacing-page")!;
        const p = pageEl.querySelector<HTMLElement>("p")!;
        const cs = getComputedStyle(p);
        const pr = pageEl.getBoundingClientRect();
        const cr = card.getBoundingClientRect();
        out[preset] = {
          ratio: Number.parseFloat(cs.lineHeight) / Number.parseFloat(cs.fontSize),
          gap: Number.parseFloat(cs.marginTop),
          height: pr.height,
          tags: ["h3", "p", "li", "blockquote p"].filter((sel) => pageEl.querySelector(sel)),
          inside: pr.left >= cr.left && pr.right <= cr.right && pr.bottom <= cr.bottom,
        };
      }
      return out;
    });
    // 样张走的是真实内容排版 token，而不是另写一套缩小的数字
    expect(metrics.relaxed.ratio).toBeCloseTo(1.86, 3);
    expect(metrics.balanced.ratio).toBeCloseTo(1.72, 3);
    expect(metrics.compact.ratio).toBeCloseTo(1.6, 3);
    expect(metrics.relaxed.gap).toBeCloseTo(0.95 * 16, 1);
    expect(metrics.balanced.gap).toBeCloseTo(0.72 * 16, 1);
    expect(metrics.compact.gap).toBeCloseTo(0.5 * 16, 1);
    // 同一段内容、同样张宽度：宽松 > 适中 > 紧凑 的真实渲染高度差距必须肉眼可辨（> 8px 每档）
    expect(metrics.relaxed.height - metrics.balanced.height).toBeGreaterThan(8);
    expect(metrics.balanced.height - metrics.compact.height).toBeGreaterThan(8);
    for (const m of Object.values(metrics)) {
      expect(m.tags).toEqual(["h3", "p", "li", "blockquote p"]);
      expect(m.inside).toBe(true);
    }
  });

  test("在文档中试读：设置退场、真实文档即时换档、Esc 先返回设置", async ({ page }) => {
    const editor = await page.locator(".ProseMirror").elementHandle();
    const paragraphRatio = () =>
      page.evaluate(() => {
        const p = document.querySelector<HTMLElement>(
          ".editor-scroll .milkdown .ProseMirror p",
        )!;
        const cs = getComputedStyle(p);
        return Number.parseFloat(cs.lineHeight) / Number.parseFloat(cs.fontSize);
      });
    expect(await paragraphRatio()).toBeCloseTo(1.72, 3);

    await openSettings(page);
    await expect(page.locator(".spacing-trial-open")).toBeEnabled();
    await page.locator(".spacing-trial-open").click();

    // 设置面板退场，真实文档与底部试读条同时可见
    await expect(page.locator(".settings-modal")).toHaveCount(0);
    await expect(page.locator(".spacing-trial")).toBeVisible();
    await expect(page.locator(".ProseMirror")).toBeVisible();
    // 焦点直接落在当前档位，方向键即可切换
    await expect(page.getByRole("radio", { name: "适中" })).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect(page.locator("html")).toHaveAttribute("data-content-spacing", "compact");
    expect(await paragraphRatio()).toBeCloseTo(1.6, 3);
    await page.keyboard.press("ArrowLeft");
    await expect(page.locator("html")).toHaveAttribute("data-content-spacing", "balanced");

    await page.locator('.spacing-trial-option[data-spacing="relaxed"]').click();
    await expect(page.locator("html")).toHaveAttribute("data-content-spacing", "relaxed");
    expect(await paragraphRatio()).toBeCloseTo(1.86, 3);
    expect(await page.evaluate(() => localStorage.getItem("inkling-settings"))).toContain(
      '"contentSpacing":"relaxed"',
    );
    // 换档只动根属性，不重建编辑器
    expect(
      await page.evaluate((node) => document.querySelector(".ProseMirror") === node, editor),
    ).toBe(true);

    // Esc 先退回设置面板（选中态与焦点保留），再按一次才关闭
    await page.keyboard.press("Escape");
    await expect(page.locator(".spacing-trial")).toHaveCount(0);
    await expect(page.locator(".settings-modal")).toBeVisible();
    await expect(page.getByRole("radio", { name: /^宽松：/ })).toBeChecked();
    await expect(page.locator(".spacing-trial-open")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.locator(".settings-modal")).toHaveCount(0);
  });

  test("退出试读后恢复设置面板滚动位置", async ({ page }) => {
    await openSettings(page);
    // 先把面板滚到中段再进入试读（用 DOM click 避免 Playwright 自动滚动改写 scrollTop）
    await page.evaluate(() => {
      const body = document.querySelector<HTMLElement>(".settings-body")!;
      body.scrollTop = 180;
      document.querySelector<HTMLButtonElement>(".spacing-trial-open")!.click();
    });
    await expect(page.locator(".spacing-trial")).toBeVisible();
    await page.locator(".spacing-trial-done").click();
    await expect(page.locator(".settings-modal")).toBeVisible();
    expect(
      await page.evaluate(
        () => document.querySelector<HTMLElement>(".settings-body")!.scrollTop,
      ),
    ).toBe(180);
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
