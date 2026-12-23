import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { openFile, openMockWorkspace, openSettings } from "./helpers";

const PRESETS = {
  relaxed: { line: 1.86, paragraph: 0.95, list: 0.95, item: 0.32, nested: 0.24, block: 1.05, quote: 1.45, quotePadding: 0.75, quoteParagraph: 0.35, rule: 2.2, table: 1.05, cell: 0.58, h1Padding: 0.8, h1Bottom: 1.7, h2Top: 2.3, h2Bottom: 0.9 },
  balanced: { line: 1.72, paragraph: 0.72, list: 0.72, item: 0.22, nested: 0.16, block: 0.85, quote: 1.15, quotePadding: 0.65, quoteParagraph: 0.28, rule: 1.75, table: 0.85, cell: 0.48, h1Padding: 0.7, h1Bottom: 1.35, h2Top: 1.85, h2Bottom: 0.7 },
  compact: { line: 1.6, paragraph: 0.5, list: 0.5, item: 0.14, nested: 0.1, block: 0.6, quote: 0.82, quotePadding: 0.5, quoteParagraph: 0.2, rule: 1.3, table: 0.6, cell: 0.38, h1Padding: 0.58, h1Bottom: 1.05, h2Top: 1.45, h2Bottom: 0.5 },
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

    // 入场动画结束后悬浮条仍停在视口正中、不溢出左右边界
    await page.waitForTimeout(400);
    const dockRect = await page.evaluate(() => {
      const rect = document.querySelector(".spacing-trial")!.getBoundingClientRect();
      return {
        center: rect.left + rect.width / 2,
        viewportCenter: window.innerWidth / 2,
        left: rect.left,
        right: rect.right,
        innerWidth: window.innerWidth,
      };
    });
    expect(Math.abs(dockRect.center - dockRect.viewportCenter)).toBeLessThan(1.5);
    expect(dockRect.left).toBeGreaterThanOrEqual(0);
    expect(dockRect.right).toBeLessThanOrEqual(dockRect.innerWidth);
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

  test("试读控制条在 reduced-motion 下（动画时长归零）仍居中不偏移", async ({ page }) => {
    await openSettings(page);
    await page.locator(".spacing-trial-open").click();
    await expect(page.locator(".spacing-trial")).toBeVisible();
    await page.emulateMedia({ reducedMotion: "reduce" });
    // 退出再进入，让悬浮条在 reduced-motion 下重新挂载（动画缩到 0.001ms，没有结束态可借）
    await page.locator(".spacing-trial-done").click();
    await expect(page.locator(".settings-modal")).toBeVisible();
    await page.locator(".spacing-trial-open").click();
    await expect(page.locator(".spacing-trial")).toBeVisible();
    await page.waitForTimeout(100);
    const rect = await page.evaluate(() => {
      const r = document.querySelector(".spacing-trial")!.getBoundingClientRect();
      return { center: r.left + r.width / 2, viewportCenter: window.innerWidth / 2, left: r.left, right: r.right, innerWidth: window.innerWidth };
    });
    expect(Math.abs(rect.center - rect.viewportCenter)).toBeLessThan(1.5);
    expect(rect.left).toBeGreaterThanOrEqual(0);
    expect(rect.right).toBeLessThanOrEqual(rect.innerWidth);
  });

  test("第三方主题声明垂直节奏 token 被剥离，三档计算样式仍等于预设", async ({ page }) => {
    await page.addInitScript(() => {
      (window as unknown as { __inklingThemesMock?: unknown }).__inklingThemesMock = {
        root: "/mock-appdata/themes",
        bundledRoot: "/mock-resource/themes",
        files: {
          "/mock-appdata/themes/rhythm-probe.css":
            ":root { --content-line-height: 1.4; --content-paragraph-gap: 3rem; --content-heading-h1-bottom: 5rem; --content-spacing-compact-line-height: 2.2; }\n#write { line-height: 1.3; }",
        },
      };
    });
    await openMockWorkspace(page);
    await openFile(page, "readme.md");
    await page.getByTitle("主题").click();
    await page.locator('[data-theme-option="user:rhythm-probe"]').click();
    await expect(page.locator("html")).toHaveAttribute("data-theme-id", "user:rhythm-probe");
    await expect.poll(() => page.locator("#inkling-theme").textContent()).toContain("@layer theme");
    const injected = (await page.locator("#inkling-theme").textContent()) ?? "";
    expect(injected).not.toContain("--content-line-height:");
    expect(injected).not.toContain("--content-paragraph-gap:");
    expect(injected).not.toContain("--content-heading-h1-bottom:");
    expect(injected).not.toContain("--content-spacing-compact-line-height:");
    // 主题直接写在该层的行高仍会被 preferences 压过（容器 + 段落）
    expect(injected).toContain("1.3");

    for (const preset of ["relaxed", "balanced", "compact"] as const) {
      await page.evaluate((value) => {
        document.documentElement.setAttribute("data-content-spacing", value);
      }, preset);
      const m = await page.evaluate(() => {
        const container = document.querySelector<HTMLElement>(".editor-scroll .milkdown")!;
        const p = document.querySelector<HTMLElement>(".editor-scroll .milkdown .ProseMirror p")!;
        const h1 = document.querySelector<HTMLElement>(".editor-scroll .milkdown .ProseMirror h1")!;
        const ccs = getComputedStyle(container);
        const pcs = getComputedStyle(p);
        return {
          containerRatio: Number.parseFloat(ccs.lineHeight) / Number.parseFloat(ccs.fontSize),
          pRatio: Number.parseFloat(pcs.lineHeight) / Number.parseFloat(pcs.fontSize),
          pMarginTop: Number.parseFloat(pcs.marginTop),
          h1Bottom: Number.parseFloat(getComputedStyle(h1).marginBottom),
        };
      });
      expect(m.containerRatio).toBeCloseTo(PRESETS[preset].line, 3);
      expect(m.pRatio).toBeCloseTo(PRESETS[preset].line, 3);
      expect(m.pMarginTop).toBeCloseTo(px(PRESETS[preset].paragraph), 2);
      expect(m.h1Bottom).toBeCloseTo(px(PRESETS[preset].h1Bottom), 2);
    }
  });

  test("N8 层序回退：移除 #inkling-layer-statement 后 @layer preferences 仍压过 @layer theme", async ({ page }) => {
    await page.route("**/*", async (route) => {
      if (route.request().resourceType() !== "document") return route.continue();
      const res = await route.fetch();
      const html = (await res.text()).replace(
        /<style id="inkling-layer-statement">[\s\S]*?<\/style>/,
        "",
      );
      await route.fulfill({ response: res, body: html });
    });
    await page.addInitScript(() => {
      (window as unknown as { __inklingThemesMock?: unknown }).__inklingThemesMock = {
        root: "/mock-appdata/themes",
        bundledRoot: "/mock-resource/themes",
        files: {
          "/mock-appdata/themes/layer-probe.css":
            "#write { line-height: 1.3; }\n#write p { margin: 2rem 0; }",
        },
      };
    });
    await openMockWorkspace(page);
    await openFile(page, "readme.md");
    await expect(page.locator("#inkling-layer-statement")).toHaveCount(0);
    await page.getByTitle("主题").click();
    await page.locator('[data-theme-option="user:layer-probe"]').click();
    await expect(page.locator("html")).toHaveAttribute("data-theme-id", "user:layer-probe");
    await expect.poll(() => page.locator("#inkling-theme").textContent()).toContain("@layer theme");
    const injected = (await page.locator("#inkling-theme").textContent()) ?? "";
    expect(injected).toContain("line-height: 1.3");
    expect(injected).toContain("margin: 2rem 0");

    const m = await page.evaluate(() => {
      const container = document.querySelector<HTMLElement>(".editor-scroll .milkdown")!;
      const p = document.querySelector<HTMLElement>(".editor-scroll .milkdown .ProseMirror p")!;
      const ccs = getComputedStyle(container);
      const pcs = getComputedStyle(p);
      return {
        containerRatio: Number.parseFloat(ccs.lineHeight) / Number.parseFloat(ccs.fontSize),
        pRatio: Number.parseFloat(pcs.lineHeight) / Number.parseFloat(pcs.fontSize),
        pMarginTop: Number.parseFloat(pcs.marginTop),
      };
    });
    expect(m.containerRatio).toBeCloseTo(1.72, 3);
    expect(m.pRatio).toBeCloseTo(1.72, 3);
    expect(m.pMarginTop).toBeCloseTo(px(0.72), 2);
  });

  test("导出 HTML 跟随当前预设，首尾块 margin 归零（导出 DOM 无 .ProseMirror 包裹）", async ({ page }) => {
    await openSettings(page);
    await selectSpacing(page, "compact");
    await page.keyboard.press("Escape");
    await expect(page.locator(".settings-modal")).toHaveCount(0);

    await page.locator('.topbar-btn[title="导出"]').click();
    const downloadPromise = page.waitForEvent("download", { timeout: 30_000 });
    await page.locator(".export-item", { hasText: "导出 HTML" }).click();
    const download = await downloadPromise;
    const filePath = await download.path();
    expect(filePath).toBeTruthy();
    const html = readFileSync(filePath!, "utf8");
    expect(html).toContain('data-content-spacing="compact"');

    const exported = await page.context().newPage();
    try {
      await exported.setContent(html, { waitUntil: "load" });
      const m = await exported.evaluate(() => {
        const root = document.querySelector<HTMLElement>(".editor-scroll .milkdown")!;
        const kids = root.children;
        const first = kids[0] as HTMLElement;
        const last = kids[kids.length - 1] as HTMLElement;
        const p = root.querySelector<HTMLElement>(":scope > p")!;
        const container = root;
        const ccs = getComputedStyle(container);
        const pcs = getComputedStyle(p);
        return {
          hasProseMirror: !!root.querySelector(".ProseMirror"),
          firstTop: Number.parseFloat(getComputedStyle(first).marginTop),
          lastBottom: Number.parseFloat(getComputedStyle(last).marginBottom),
          containerRatio: Number.parseFloat(ccs.lineHeight) / Number.parseFloat(ccs.fontSize),
          pRatio: Number.parseFloat(pcs.lineHeight) / Number.parseFloat(pcs.fontSize),
          pMarginTop: Number.parseFloat(pcs.marginTop),
          pMarginBottom: Number.parseFloat(pcs.marginBottom),
        };
      });
      expect(m.hasProseMirror).toBe(false);
      expect(m.firstTop).toBe(0);
      expect(m.lastBottom).toBe(0);
      expect(m.containerRatio).toBeCloseTo(1.6, 3);
      expect(m.pRatio).toBeCloseTo(1.6, 3);
      expect(m.pMarginTop).toBeCloseTo(px(0.5), 2);
      expect(m.pMarginBottom).toBeCloseTo(px(0.5), 2);
    } finally {
      await exported.close();
    }
  });

  test("导出长图离屏容器跟随当前预设且首尾 margin 归零", async ({ page }) => {
    await openSettings(page);
    await selectSpacing(page, "compact");
    await page.keyboard.press("Escape");
    await expect(page.locator(".settings-modal")).toHaveCount(0);

    await page.evaluate(() => {
      const w = window as unknown as { __pngSpacingProbe?: unknown };
      w.__pngSpacingProbe = null;
      const obs = new MutationObserver(() => {
        if (w.__pngSpacingProbe) return;
        const milkdown = document.querySelector<HTMLElement>(
          "body > div[data-theme] .editor-scroll .milkdown",
        );
        if (!milkdown || milkdown.children.length === 0) return;
        const themeRoot = milkdown.parentElement?.parentElement as HTMLElement;
        const kids = milkdown.children;
        const first = kids[0] as HTMLElement;
        const last = kids[kids.length - 1] as HTMLElement;
        const p = milkdown.querySelector<HTMLElement>("p")!;
        const cs = getComputedStyle(p);
        w.__pngSpacingProbe = {
          spacingAttr: themeRoot.getAttribute("data-content-spacing"),
          firstTop: Number.parseFloat(getComputedStyle(first).marginTop),
          lastBottom: Number.parseFloat(getComputedStyle(last).marginBottom),
          pRatio: Number.parseFloat(cs.lineHeight) / Number.parseFloat(cs.fontSize),
          pMarginTop: Number.parseFloat(cs.marginTop),
        };
        obs.disconnect();
      });
      obs.observe(document.body, { childList: true });
    });

    await page.locator('.topbar-btn[title="导出"]').click();
    const downloadPromise = page.waitForEvent("download", { timeout: 60_000 });
    await page.locator(".export-item", { hasText: "导出长图" }).click();
    await downloadPromise;
    const probe = await page.evaluate(
      () => (window as unknown as { __pngSpacingProbe?: unknown }).__pngSpacingProbe,
    );
    expect(probe).toBeTruthy();
    const m = probe as {
      spacingAttr: string | null;
      firstTop: number;
      lastBottom: number;
      pRatio: number;
      pMarginTop: number;
    };
    expect(m.spacingAttr).toBe("compact");
    expect(m.firstTop).toBe(0);
    expect(m.lastBottom).toBe(0);
    expect(m.pRatio).toBeCloseTo(1.6, 3);
    expect(m.pMarginTop).toBeCloseTo(px(0.5), 2);
  });

  test("剪贴板富文本是纯内容片段：不携带行段间距样式（粘贴排版由目标程序决定）", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    const copyAndReadHtml = async (): Promise<string> => {
      if (!(await page.locator(".export-dropdown").isVisible().catch(() => false))) {
        await page.locator('.topbar-btn[title="导出"]').click();
      }
      await expect(page.locator(".export-dropdown")).toBeVisible({ timeout: 5_000 });
      await page.locator(".export-item", { hasText: "复制为富文本" }).click();
      let html = "";
      await expect
        .poll(
          async () => {
            html = await page.evaluate(async () => {
              try {
                const items = await navigator.clipboard.read();
                for (const item of items) {
                  if (item.types.includes("text/html")) {
                    return await (await item.getType("text/html")).text();
                  }
                }
              } catch {
                // 权限/实现差异：下一轮再试
              }
              return "";
            });
            return html.length;
          },
          { timeout: 20_000 },
        )
        .toBeGreaterThan(0);
      return html;
    };

    const balancedHtml = await copyAndReadHtml();
    await openSettings(page);
    await selectSpacing(page, "compact");
    await page.keyboard.press("Escape");
    const compactHtml = await copyAndReadHtml();

    expect(compactHtml).toContain("Readme");
    expect(compactHtml).not.toContain("data-content-spacing");
    expect(compactHtml).not.toContain("<style");
    expect(compactHtml).not.toMatch(/style="[^"]*(?:margin|line-height)/i);
    // 产品决策：剪贴板只带语义内容片段，不随档位变化（外部程序沿用宿主样式）
    expect(compactHtml).toBe(balancedHtml);

    // 清空系统剪贴板：否则后续复用同一浏览器的用例（如 export-portable P3）轮询时会读到
    // 本用例残留的非空 text/html，误判成自己的复制已完成（跨用例全局状态污染）
    try {
      await page.evaluate(() => navigator.clipboard.writeText(""));
    } catch {
      /* 清理失败不影响本用例结论 */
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
    // 结构与真实编辑器 DOM 对齐：li 首子节点是 p（list_item: paragraph block*）；
    // callout-content 内是真实段落 / 列表；toc-list 是真实 ul/li；空目录是 p.toc-empty
    fixture.innerHTML = `
      <h1>一级标题</h1><h2>二级标题</h2><p>正文段落</p>
      <ul><li><p>列表项</p><p>列表第二段</p><ul><li><p>嵌套列表</p></li></ul></li></ul>
      <blockquote><p>引用段落</p></blockquote><hr>
      <table><tbody><tr><td>单元格</td><td><p>单元格段落</p></td><th><p>表头段落</p></th></tr></tbody></table>
      <div class="code-block"><div class="code-block-cm"><pre class="code-block-placeholder">code</pre></div></div>
      <div class="math-display">x</div><div class="mermaid-block">mermaid</div>
      <div class="callout-block callout-note"><div class="callout-header"><span class="callout-icon">i</span><span class="callout-title">注意</span></div><div class="callout-content"><p>提示首段</p><p>提示次段</p><ul><li><p>提示列表</p></li></ul></div></div>
      <div class="toc-block"><div class="toc-label">目录</div><ul class="toc-list"><li class="toc-item"><a href="#a">标题一</a></li><li class="toc-item"><a href="#b">标题二</a></li></ul></div>
      <div class="toc-block"><div class="toc-label">目录</div><p class="toc-empty">（文档暂无标题，目录为空）</p></div>
      <div class="frontmatter-block"><div class="frontmatter-label">属性</div></div>
      <div class="html-inline"><blockquote><p>原始引用</p></blockquote></div>
      <p>末尾段落</p>`;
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
    const ratio = (selector: string) => {
      const cs = style(selector);
      return number(cs.lineHeight) / number(cs.fontSize);
    };
    const paragraph = style("p");
    const h1 = style("h1");
    const h2 = style("h2");
    const blockSelectors = [".code-block", ".math-display", ".mermaid-block", ".callout-block", ".toc-block", ".frontmatter-block"];
    const blocks = blockSelectors.map((selector) => number(style(selector).marginTop));
    const container = document.querySelector<HTMLElement>(".editor-scroll .milkdown")!;
    const containerStyle = getComputedStyle(container);
    const margins = (selector: string) => {
      const cs = style(selector);
      return [number(cs.marginTop), number(cs.marginBottom)];
    };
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
      cellParagraphMargins: ["td p", "th p"].flatMap((selector) => margins(selector)),
      // 真实列表项内是 p：列表节奏由 li 的 item gap 掌管，li > p 不能再叠加段距
      listItemParagraphMargins: ["li > p", "li ul > li > p"].flatMap((selector) =>
        margins(selector),
      ),
      // 松列表（同一 li 多个段落）段间仍保留 item gap
      looseParagraphTop: number(style("li > p + p").marginTop),
      // 容器行高与继承型元素（callout-header / toc-label / frontmatter-label）随档位统一
      containerRatio: number(containerStyle.lineHeight) / number(containerStyle.fontSize),
      calloutHeaderRatio: ratio(".callout-header"),
      tocLabelRatio: ratio(".toc-label"),
      frontmatterLabelRatio: ratio(".frontmatter-label"),
      // 代码块内部行高固定 1.5，不随档位变化
      codeLineRatio: ratio(".code-block-placeholder"),
      // callout 首尾子元素 margin 归零，内部不出现额外空洞
      calloutFirstTop: number(style(".callout-content > p").marginTop),
      calloutLastBottom: number(style(".callout-content > ul").marginBottom),
      // TOC 列表 / 条目 / 空态恢复 base 设计（不被通用 ul / li / p 规则加码）
      tocListMargins: margins(".toc-list"),
      tocItemMargins: margins(".toc-list .toc-item"),
      tocItemRatio: ratio(".toc-list .toc-item"),
      tocEmptyMargins: margins(".toc-empty"),
      // 原始 HTML 内嵌引用保持 base 的紧凑内联样式（0.5em / 无纵向 padding），不被通用 blockquote 改写成块级引用
      htmlInlineQuoteRatio: number(style(".html-inline blockquote").marginTop) / number(style(".html-inline blockquote").fontSize),
      htmlInlineQuotePaddingTop: number(style(".html-inline blockquote").paddingTop),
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
  for (const margin of actual.listItemParagraphMargins) expect(margin).toBe(0);
  expect(actual.looseParagraphTop).toBeCloseTo(px(expected.item), 3);
  expect(actual.containerRatio).toBeCloseTo(expected.line, 3);
  expect(actual.calloutHeaderRatio).toBeCloseTo(expected.line, 3);
  expect(actual.tocLabelRatio).toBeCloseTo(expected.line, 3);
  expect(actual.frontmatterLabelRatio).toBeCloseTo(expected.line, 3);
  expect(actual.codeLineRatio).toBeCloseTo(1.5, 3);
  expect(actual.calloutFirstTop).toBe(0);
  expect(actual.calloutLastBottom).toBe(0);
  expect(actual.tocListMargins).toEqual([0, 0]);
  expect(actual.tocItemMargins[0]).toBeCloseTo(px(0.15), 3);
  expect(actual.tocItemMargins[1]).toBeCloseTo(px(0.15), 3);
  expect(actual.tocItemRatio).toBeCloseTo(1.5, 3);
  expect(actual.tocEmptyMargins).toEqual([0, 0]);
  expect(actual.htmlInlineQuoteRatio).toBeCloseTo(0.5, 3);
  expect(actual.htmlInlineQuotePaddingTop).toBe(0);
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
