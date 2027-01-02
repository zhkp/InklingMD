// E2E：#502 代码块语言别名识别与自定义语言选择面板（真实浏览器渲染）
// - js 围栏显示规范名 javascript + 别名小标 js，绝不再显示 text；
// - 面板分组（常用语言置顶 / 其他语言）、选中态与 token 配色；
// - 复选当前语言不改写源码围栏；切换语言写回规范名；
// - 键盘可达：Enter 打开、方向键移动、Esc 关闭并归还焦点。

import { test, expect, type Page } from "@playwright/test";
import { openMockWorkspace, openFile } from "./helpers";

const FILE_PATH = "/mock-workspace/notes/readme.md";
const ALIAS_DOC = ["```js", "const answer = 42;", "```", ""].join("\n");

async function seedMockContent(page: Page, path: string, content: string) {
  await page.evaluate(
    async ({ p, c }) => {
      const { MOCK_FILE_CONTENT } = (await import(
        // @ts-ignore Vite dev 专用绝对模块路径（运行时可用，TS 无对应声明）
        "/src/lib/mockFs.ts"
      )) as typeof import("../../src/lib/mockFs");
      MOCK_FILE_CONTENT[p] = c;
    },
    { p: path, c: content },
  );
}

async function readSourceMarkdown(page: Page): Promise<string> {
  const toggle = page.locator('.topbar-btn[title*="源代码模式"]');
  await toggle.click();
  const cm = page.getByTestId("source-mode-editor").locator(".cm-content");
  await expect(cm).toBeVisible({ timeout: 10_000 });
  const text = await cm.innerText();
  await toggle.click();
  await expect(page.locator(".ProseMirror")).toBeVisible({ timeout: 10_000 });
  return text;
}

test.describe("#502 代码块语言别名识别与自定义选择面板", () => {
  test.beforeEach(async ({ page }) => {
    await openMockWorkspace(page);
    await seedMockContent(page, FILE_PATH, ALIAS_DOC);
    await openFile(page, "readme.md");
  });

  test("L1 js 围栏显示 javascript + 别名小标，面板分组置顶；复选不把 js 改写成 javascript/text", async ({
    page,
  }) => {
    const trigger = page.locator(".code-block-lang");
    await expect(trigger).toBeVisible();
    await expect(trigger.locator(".code-block-lang-label")).toHaveText("javascript");
    await expect(trigger.locator(".code-block-lang-alias")).toHaveText("js");
    await expect(trigger).toHaveAttribute("title", /原始围栏：js/);
    await expect(trigger.locator(".code-block-lang-label")).not.toHaveText("text");

    await trigger.click();
    const menu = page.locator(".code-block-lang-menu");
    await expect(menu).toBeVisible();
    await expect(menu).toHaveAttribute("role", "listbox");
    await expect(trigger).toHaveAttribute("aria-expanded", "true");
    await expect(menu.locator(".code-block-lang-group-label")).toHaveText(["常用语言", "其他语言"]);
    const options = menu.locator(".code-block-lang-option");
    await expect(options.first()).toHaveAttribute("data-lang-option", "text");
    await expect(menu.locator('[data-lang-option="javascript"]')).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(
      menu.locator('[data-lang-option="javascript"] .code-block-lang-option-hint'),
    ).toHaveText("js · jsx · mjs · cjs");

    // 点击当前已选中的规范名：不产生文档变更，保留源码 ```js
    await menu.locator('[data-lang-option="javascript"]').click();
    await expect(menu).toHaveCount(0);
    await expect(trigger.locator(".code-block-lang-label")).toHaveText("javascript");
    const md = await readSourceMarkdown(page);
    expect(md).toContain("```js");
    expect(md).not.toContain("```javascript");
    expect(md).not.toContain("```text");
  });

  test("L2 切换语言写回规范名；暗色应用主题下面板走 --bg-subtle/--border token 无白块", async ({
    page,
  }) => {
    const trigger = page.locator(".code-block-lang");
    await trigger.click();
    const menu = page.locator(".code-block-lang-menu");
    await menu.locator('[data-lang-option="python"]').click();
    await expect(menu).toHaveCount(0);
    await expect(trigger.locator(".code-block-lang-label")).toHaveText("python");
    await expect(trigger.locator(".code-block-lang-alias")).toHaveCSS("display", "none");
    const md = await readSourceMarkdown(page);
    expect(md).toContain("```python");
    expect(md).not.toContain("```js");

    // 切应用深色主题后打开面板：背景/边框必须命中 --bg-subtle / --border，且不是原生白块
    await page.locator('.topbar-btn[title="主题"]').click();
    await page.locator(".export-item", { hasText: "深色" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await trigger.click();
    await expect(menu).toBeVisible();
    const colors = await page.evaluate(() => {
      const el = document.querySelector(".code-block-lang-menu") as HTMLElement;
      const probe = document.createElement("span");
      probe.style.cssText = "background-color: var(--bg-subtle); border: 1px solid var(--border);";
      document.body.appendChild(probe);
      const pcs = getComputedStyle(probe);
      const cs = getComputedStyle(el);
      const result = {
        menuBg: cs.backgroundColor,
        expectedBg: pcs.backgroundColor,
        menuBorder: cs.borderTopColor,
        expectedBorder: pcs.borderTopColor,
      };
      probe.remove();
      return result;
    });
    expect(colors.menuBg).toBe(colors.expectedBg);
    expect(colors.menuBorder).toBe(colors.expectedBorder);
    expect(colors.menuBg).not.toBe("rgb(255, 255, 255)");
    expect(colors.menuBg).not.toBe("rgba(0, 0, 0, 0)");
  });

  test("L4 定位边界：入场动画 scale 期间仍按真实尺寸钳制，底部/右侧不越界且下方不足时向上翻转", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 480, height: 800 });
    const trigger = page.locator(".code-block-lang");
    // 把触发器 bottom 移到 434px：下方可用 800-434-6=360，真实菜单高 360（放不下需翻转）；
    // 若误用入场动画中 scale(0.97) 的测量高度 349.2，会误判放得下 → 菜单底边 800 > 792。
    await page.evaluate(() => {
      const block = document.querySelector(".code-block") as HTMLElement;
      const triggerEl = block.querySelector(".code-block-lang") as HTMLElement;
      const rect = triggerEl.getBoundingClientRect();
      const currentMargin = parseFloat(getComputedStyle(block).marginTop) || 0;
      block.style.marginTop = `${currentMargin + (434 - rect.bottom)}px`;
    });
    const before = await trigger.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return { bottom: r.bottom, left: r.left };
    });
    expect(Math.abs(before.bottom - 434)).toBeLessThan(1);

    await trigger.click();
    const menu = page.locator(".code-block-lang-menu");
    await expect(menu).toBeVisible();
    // 临时停用动画仅用于测量，定位后必须恢复入场动画
    await expect(menu).toHaveCSS("animation-name", "menu-in");
    // 等入场动画结束（transform 恢复 none）后再读最终布局矩形
    await expect
      .poll(() => menu.evaluate((el) => getComputedStyle(el).transform))
      .toMatch(/^(none|matrix\(1, 0, 0, 1, 0, 0\))$/);
    const layout = await page.evaluate(() => {
      const menuEl = document.querySelector(".code-block-lang-menu") as HTMLElement;
      const triggerEl = document.querySelector(".code-block-lang") as HTMLElement;
      const m = menuEl.getBoundingClientRect();
      const t = triggerEl.getBoundingClientRect();
      return {
        menu: { top: m.top, bottom: m.bottom, left: m.left, right: m.right, height: m.height },
        trigger: { top: t.top, bottom: t.bottom, left: t.left, right: t.right },
        innerWidth: window.innerWidth,
        innerHeight: window.innerHeight,
      };
    });
    expect(layout.menu.height).toBeGreaterThanOrEqual(359);
    // 下方放不下 → 向上翻转；底部与右侧均保留 8px 安全边距
    expect(layout.menu.bottom).toBeLessThanOrEqual(layout.trigger.top);
    expect(layout.menu.bottom).toBeLessThanOrEqual(layout.innerHeight - 8);
    expect(layout.menu.right).toBeLessThanOrEqual(layout.innerWidth - 8);
    expect(layout.menu.left).toBeGreaterThanOrEqual(8);
    expect(layout.menu.top).toBeGreaterThanOrEqual(8);
  });

  test("L3 键盘可达：Enter 打开、方向键移动、Esc 关闭归还焦点、Tab 离开选择器", async ({
    page,
  }) => {
    const trigger = page.locator(".code-block-lang");
    await trigger.focus();
    await page.keyboard.press("Enter");
    const menu = page.locator(".code-block-lang-menu");
    await expect(menu).toBeVisible();
    const selected = menu.locator('.code-block-lang-option[aria-selected="true"]');
    await expect(selected).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(menu.locator('[data-lang-option="typescript"]')).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(trigger).toBeFocused();

    // Tab 关闭面板并前进到下一个控件（复制按钮），不得把焦点困在选择器内
    await trigger.focus();
    await page.keyboard.press("Enter");
    await expect(menu).toBeVisible();
    await page.keyboard.press("Tab");
    await expect(menu).toHaveCount(0);
    await expect(page.locator(".code-block-copy")).toBeFocused();

    // Shift+Tab 反向离开：从触发器回退到前一个控件
    await trigger.focus();
    await page.keyboard.press("Enter");
    await expect(menu).toBeVisible();
    await page.keyboard.press("Shift+Tab");
    await expect(menu).toHaveCount(0);
    await expect(trigger).not.toBeFocused();

    const md = await readSourceMarkdown(page);
    expect(md).toContain("```js");
  });
});
