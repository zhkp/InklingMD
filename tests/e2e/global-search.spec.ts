// E2E：全局搜索（Ctrl/Cmd+Shift+F 与侧栏可见入口，#500）
// 覆盖：打开、搜索匹配、结果分组、点击跳转、正则切换、Esc 关闭、侧栏可见入口、
//       面板切换到快速打开、单文件模式本地搜索与一键打开所在文件夹、reduced-motion、
//       长文档命中滚动定位。

import { test, expect } from "@playwright/test";
import { openMockWorkspace, openFile, MOD } from "./helpers";

// 触发全局搜索快捷键
async function openGlobalSearch(page: import("@playwright/test").Page) {
  await page.keyboard.press(`${MOD}+Shift+F`);
  await expect(page.locator(".gs-modal")).toBeVisible({ timeout: 5_000 });
}

test.describe("全局搜索", () => {
  test.beforeEach(async ({ page }) => {
    await openMockWorkspace(page);
    await openFile(page, "readme.md");
  });

  test("G1 Ctrl+Shift+F 打开面板且输入框聚焦", async ({ page }) => {
    await openGlobalSearch(page);
    await expect(page.locator(".gs-input")).toBeFocused();
  });

  test("G2 搜索 mock 命中多个文件", async ({ page }) => {
    await openGlobalSearch(page);
    await page.locator(".gs-input").fill("mock");
    // 状态栏显示匹配信息
    await expect(page.locator(".gs-status")).toContainText(/个文件.*处匹配/, { timeout: 10_000 });
    // 至少 1 个结果分组
    const groups = page.locator(".gs-group");
    expect(await groups.count()).toBeGreaterThanOrEqual(1);
  });

  test("G3 搜索中文命中且高亮", async ({ page }) => {
    await openGlobalSearch(page);
    await page.locator(".gs-input").fill("任务");
    await expect(page.locator(".gs-group").first()).toBeVisible({ timeout: 10_000 });
    // 命中预览有高亮 mark
    await expect(page.locator(".gs-highlight").first()).toBeVisible();
    await expect(page.locator(".gs-highlight").first()).toContainText("任务");
  });

  test("G4 点击命中项跳转到对应文件（关闭面板并把焦点交给编辑器）", async ({ page }) => {
    await openGlobalSearch(page);
    await page.locator(".gs-input").fill("任务");
    await expect(page.locator(".gs-hit").first()).toBeVisible({ timeout: 10_000 });
    // 点击第一条命中
    await page.locator(".gs-hit").first().click();
    // 标签页应切到命中的文件（todo.md）
    await expect(page.locator(".tab-active")).toContainText("todo.md", { timeout: 5_000 });
    // 模态关闭（inert 背景已还原），光标定位完成后编辑权交还编辑器
    await expect(page.locator(".gs-modal")).toHaveCount(0);
    await expect(page.locator(".ProseMirror")).toBeFocused({ timeout: 5_000 });
  });

  test("G5 正则模式切换", async ({ page }) => {
    await openGlobalSearch(page);
    // 勾选正则（checkbox 为 visually-hidden，#188；点 label 或键盘聚焦切换均可）
    const regexToggle = page.locator('.gs-toggle[title="正则表达式"]');
    await regexToggle.click();
    await page.locator(".gs-input").fill("任务[12]");
    // 正则模式下应匹配"任务1""任务2"
    await expect(page.locator(".gs-status")).toContainText(/匹配/, { timeout: 10_000 });
  });

  test("G6 Esc 关闭面板", async ({ page }) => {
    await openGlobalSearch(page);
    await page.keyboard.press("Escape");
    await expect(page.locator(".gs-modal")).toBeHidden();
  });

  test("G7 无匹配结果显示提示", async ({ page }) => {
    await openGlobalSearch(page);
    await page.locator(".gs-input").fill("zzzz_not_exist_zzzz");
    await expect(page.locator(".gs-status")).toContainText("无匹配结果", { timeout: 10_000 });
  });

  // #500：侧栏放大镜按钮是全局搜索的常驻可见入口；快速打开在面板页脚可一键切换
  test("G8 点击侧栏可见搜索入口打开面板并显示空状态快捷键提示", async ({ page }) => {
    await expect(page.locator(".gs-modal")).toHaveCount(0);
    await page.locator(".sidebar").getByRole("button", { name: "全局搜索" }).click();
    await expect(page.locator(".gs-modal")).toBeVisible({ timeout: 5_000 });
    await expect(page.locator(".gs-input")).toBeFocused();
    await expect(page.locator(".gs-scope-tag")).toContainText("工作区");
    // 空状态提示快捷方式（Ctrl+P 在关闭本面板后生效，面板内互斥不叠加）
    await expect(page.locator(".gs-empty-keys")).toContainText("快速打开文件");
    await expect(page.locator(".gs-empty-keys")).toContainText("关闭后按");
  });

  test("G9 搜索面板内可一键切换到快速打开，不叠加两个模态", async ({ page }) => {
    await page.locator(".sidebar").getByRole("button", { name: "全局搜索" }).click();
    await expect(page.locator(".gs-modal")).toBeVisible({ timeout: 5_000 });
    const switchBtn = page.locator(".gs-modal").getByRole("button", { name: /快速打开文件/ });
    // 面板内模态切换快捷键互斥，按钮不标 aria-keyshortcuts / kbd，避免承诺死快捷键
    await expect(switchBtn).not.toHaveAttribute("aria-keyshortcuts");
    await switchBtn.click();
    await expect(page.locator(".qo-modal")).toBeVisible({ timeout: 5_000 });
    await expect(page.locator(".gs-modal")).toHaveCount(0);
    await expect(page.locator(".qo-input")).toBeFocused();
  });
});

// #500：单文件模式（未打开文件夹）全局搜索不再走进死胡同
test.describe("全局搜索（单文件模式）", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/");
    await page.getByRole("button", { name: "打开 Markdown 文件" }).click();
    await expect(page.locator(".tab-active")).toContainText("intro.md", { timeout: 10_000 });
  });

  test("G10 可搜索已打开文件；一键打开所在文件夹并沿用查询继续搜索", async ({ page }) => {
    await page.locator(".sidebar").getByRole("button", { name: "全局搜索" }).click();
    await expect(page.locator(".gs-modal")).toBeVisible({ timeout: 5_000 });
    await expect(page.locator(".gs-input")).toBeFocused();

    const scope = page.locator(".gs-scope");
    await expect(scope).toContainText("当前未打开文件夹");
    await expect(scope.getByRole("button", { name: "打开所在文件夹并搜索" })).toBeVisible();
    await expect(page.locator(".gs-scope-tag")).toContainText("已打开与最近文件");

    const input = page.locator(".gs-input");
    // 已打开文件可被搜索，不出现「未打开工作区」错误
    await input.fill("简介");
    await expect(page.locator(".gs-status")).toContainText(/1 个文件，1 处匹配/, { timeout: 10_000 });
    await expect(page.locator(".gs-group", { hasText: "intro.md" })).toBeVisible();
    await expect(page.locator(".gs-error")).toHaveCount(0);
    await expect(page.locator(".gs-unsaved-badge")).toHaveCount(0);

    // 单文件模式只搜已打开/最近文件：未打开的 todo.md 不应命中
    await input.fill("任务1");
    await expect(page.locator(".gs-status")).toContainText("无匹配结果", { timeout: 10_000 });

    // 一键打开当前文件所在文件夹（无需二次选择目录），保留查询继续搜索
    await scope.getByRole("button", { name: "打开所在文件夹并搜索" }).click();
    await expect(page.locator(".gs-scope")).toHaveCount(0, { timeout: 10_000 });
    await expect(page.locator(".workspace-tree-scroll")).toBeVisible({ timeout: 10_000 });
    await expect(page.locator(".gs-scope-tag")).toContainText("工作区");
    await expect(page.locator(".gs-input")).toBeFocused();
    await expect(page.locator(".gs-status")).toContainText(/个文件，.*处匹配/, { timeout: 10_000 });
    await expect(page.locator(".gs-group", { hasText: "todo.md" })).toBeVisible({ timeout: 10_000 });
  });

  test("G11 prefers-reduced-motion 下搜索面板与引导卡关闭动效，且键盘焦点环可见", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.locator(".sidebar").getByRole("button", { name: "全局搜索" }).click();
    await expect(page.locator(".gs-modal")).toBeVisible({ timeout: 5_000 });
    await expect(page.locator(".gs-scope")).toBeVisible();
    const input = page.locator(".gs-input");
    await input.fill("简介");
    await expect(page.locator(".gs-hit").first()).toBeVisible({ timeout: 10_000 });

    const motion = await page.evaluate(() => {
      const animationOf = (selector: string) => {
        const el = document.querySelector(selector);
        return el ? getComputedStyle(el).animationName : null;
      };
      const noTransition = (selector: string) => {
        const el = document.querySelector(selector);
        if (!el) return false;
        const style = getComputedStyle(el);
        return (
          style.transitionProperty === "none" ||
          Number.parseFloat(style.transitionDuration) <= 0.001
        );
      };
      return {
        backdrop: animationOf(".gs-backdrop"),
        modal: animationOf(".gs-modal"),
        scope: animationOf(".gs-scope"),
        input: noTransition(".gs-input"),
        hit: noTransition(".gs-hit"),
        primaryBtn: noTransition(".gs-btn-primary"),
        footerLink: noTransition(".gs-footer-link"),
        sidebarSearchBtn: noTransition(".sidebar-actions .sidebar-btn-icon"),
      };
    });
    expect(motion.backdrop).toBe("none");
    expect(motion.modal).toBe("none");
    expect(motion.scope).toBe("none");
    expect(motion.input).toBe(true);
    expect(motion.hit).toBe(true);
    expect(motion.primaryBtn).toBe(true);
    expect(motion.footerLink).toBe(true);
    expect(motion.sidebarSearchBtn).toBe(true);

    // 键盘焦点环（focus-visible）：Shift+Tab 从搜索框回绕到页脚「快速打开」
    await input.focus();
    await page.keyboard.press("Shift+Tab");
    const footerLink = page.locator(".gs-footer-link");
    await expect(footerLink).toBeFocused();
    const footerRing = await footerLink.evaluate((el) => getComputedStyle(el).boxShadow);
    expect(footerRing).not.toBe("none");

    // Tab 回绕到搜索框，再走到引导卡主按钮（输入框→Aa→.*→关闭→主按钮）
    await page.keyboard.press("Tab");
    await expect(input).toBeFocused();
    for (let i = 0; i < 4; i++) await page.keyboard.press("Tab");
    const primary = page.locator(".gs-btn-primary");
    await expect(primary).toBeFocused();
    const primaryRing = await primary.evaluate((el) => getComputedStyle(el).boxShadow);
    expect(primaryRing).not.toBe("none");
  });
});

// #500 复审：点击命中后编辑区必须真正滚动到命中位置（不止大纲跟随选区）
test.describe("全局搜索（长文档滚动跳转）", () => {
  test("G12 点击长文档深处的命中：编辑区滚动到命中行", async ({ page }) => {
    await openMockWorkspace(page);
    await openFile(page, "link-anchor-demo.md");
    await expect(page.locator(".tab-active")).toContainText("link-anchor-demo.md", { timeout: 10_000 });
    await expect(page.locator(".ProseMirror")).toBeVisible();
    expect(await page.locator(".editor-scroll").evaluate((el) => el.scrollTop)).toBe(0);

    await openGlobalSearch(page);
    await page.locator(".gs-input").fill("版本号标题（slug");
    await expect(page.locator(".gs-hit").first()).toBeVisible({ timeout: 10_000 });
    await page.locator(".gs-hit").first().click();
    await expect(page.locator(".gs-modal")).toHaveCount(0);

    await expect
      .poll(
        async () =>
          page.evaluate(() => {
            const scroller = document.querySelector<HTMLElement>(".editor-scroll");
            if (!scroller) return false;
            // 点击后选区先从搜索面板收缩；必须同时等到「编辑区已滚动到位」与
            // 「命中选区落在编辑区视口内」两个条件都成立（260ms 缓动完成前后都可能）。
            if (scroller.scrollTop <= 1500) return false;
            const sel = window.getSelection();
            const node = sel?.anchorNode ?? null;
            const el = node instanceof Element ? node : node?.parentElement ?? null;
            if (!el) return false;
            const r = el.getBoundingClientRect();
            const s = scroller.getBoundingClientRect();
            return r.bottom >= s.top && r.top <= s.bottom;
          }),
        { timeout: 5_000 },
      )
      .toBe(true);
    const scrollTop = await page.locator(".editor-scroll").evaluate((el) => el.scrollTop);
    expect(scrollTop).toBeGreaterThan(1500);
    await expect(page.locator(".ProseMirror")).toBeFocused();
  });
});
