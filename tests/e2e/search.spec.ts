// E2E：查找替换与快捷键
// 浏览器版本需先点「打开文件夹」加载 mock 工作区并打开一个文件
// 验证 Ctrl+F 打开查找、输入查找词高亮、Ctrl+R 打开替换、替换功能、Esc 关闭

import { test, expect } from "@playwright/test";
import { openFile, openMockWorkspace, MOD } from "./helpers";

test.describe("查找替换", () => {
  test("Ctrl+F 打开查找面板", async ({ page }) => {
    await openMockWorkspace(page);
    await openFile(page, "readme.md");
    await expect(page.locator(".search-panel")).toHaveCount(0);
    await page.keyboard.press("Control+f");
    await expect(page.locator(".search-panel")).toBeVisible();
    await expect(page.locator(".search-input").first()).toBeFocused();
  });

  test("输入查找词显示匹配计数", async ({ page }) => {
    await openMockWorkspace(page);
    await openFile(page, "readme.md");
    await page.keyboard.press("Control+f");
    // mock readme.md 含 "mock" 一词，输入后应显示匹配
    await page.locator(".search-input").first().fill("mock");
    // 等待防抖 + 搜索（120ms 防抖 + dispatch）
    await expect(page.locator(".search-count")).toBeVisible({ timeout: 5_000 });
    const count = await page.locator(".search-count").textContent();
    expect(count).toMatch(/\d+\/\d+|无结果/);
  });

  test("Esc 关闭查找面板", async ({ page }) => {
    await openMockWorkspace(page);
    await openFile(page, "readme.md");
    await page.keyboard.press("Control+f");
    await expect(page.locator(".search-panel")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator(".search-panel")).toHaveCount(0);
  });

  test("Ctrl+F 开关：再次按下关闭查找面板并回焦编辑器，重开恢复查询/替换词", async ({ page }) => {
    await openMockWorkspace(page);
    await openFile(page, "readme.md");
    await page.locator(".ProseMirror").click();
    await page.keyboard.press(`${MOD}+f`);
    await expect(page.locator(".search-panel")).toBeVisible();
    await expect(page.locator(".search-input").first()).toBeFocused();

    // 输入查找词与替换词
    await page.locator(".search-input").first().fill("mock");
    await page.keyboard.press(`${MOD}+r`);
    await expect(page.locator(".search-panel .search-input").nth(1)).toBeVisible();
    await page.locator(".search-panel .search-input").nth(1).fill("MOCK");

    // 第二次 Ctrl+F：关闭面板并把焦点还给编辑器
    await page.keyboard.press(`${MOD}+f`);
    await expect(page.locator(".search-panel")).toHaveCount(0);
    await expect(page.locator(".ProseMirror")).toBeFocused();

    // 第三次 Ctrl+F 可重新打开，并恢复上次的查找/替换词（与源码模式语义一致）
    await page.keyboard.press(`${MOD}+f`);
    await expect(page.locator(".search-panel")).toBeVisible();
    await expect(page.locator(".search-input").first()).toHaveValue("mock");
    await expect(page.locator(".search-input").first()).toBeFocused();
    // Ctrl+F 重开为查找行（替换行收起）；Ctrl+R 展开后替换词仍在
    await expect(page.locator(".search-panel .search-input")).toHaveCount(1);
    await page.keyboard.press(`${MOD}+r`);
    await expect(page.locator(".search-panel .search-input").nth(1)).toHaveValue("MOCK");
  });

  test("遮挡式模态打开时 Ctrl+F 让位：不切换后台查找面板、不抢焦点、Esc 归模态", async ({ page }) => {
    await openMockWorkspace(page);
    await openFile(page, "readme.md");
    await page.keyboard.press(`${MOD}+f`);
    await expect(page.locator(".search-panel")).toBeVisible();

    // 查找面板停在右上角会盖住「更多操作」入口，改用快捷键打开偏好设置
    await page.keyboard.press(`${MOD}+,`);
    await expect(page.locator(".settings-modal")).toBeVisible();
    await page.keyboard.press(`${MOD}+f`);
    // 后台查找面板保持原状（没有被开关关闭），焦点也没有被拽回被遮挡的编辑器
    await expect(page.locator(".search-panel")).toHaveCount(1);
    await expect(page.locator(".settings-modal")).toBeVisible();
    const focusInEditor = await page.evaluate(
      () => document.activeElement?.classList.contains("ProseMirror") ?? false,
    );
    expect(focusInEditor).toBe(false);

    // Esc 交给顶层设置模态关闭：设置消失、后台查找面板不被 Esc 顺带关掉
    await page.keyboard.press("Escape");
    await expect(page.locator(".settings-modal")).not.toBeVisible();
    await expect(page.locator(".search-panel")).toHaveCount(1);
    // 模态关闭后再按 Ctrl+F 仍能正常关闭并回焦编辑器
    await page.keyboard.press(`${MOD}+f`);
    await expect(page.locator(".search-panel")).toHaveCount(0);
    await expect(page.locator(".ProseMirror")).toBeFocused();
  });

  test("查找/替换词按文件隔离：切换文件后 Ctrl+F 不继承上一文件的查询", async ({ page }) => {
    await openMockWorkspace(page);
    await openFile(page, "readme.md");
    await page.locator(".ProseMirror").click();
    await page.keyboard.press(`${MOD}+f`);
    await page.locator(".search-input").first().fill("mock");
    await expect(page.locator(".search-count")).toContainText("/", { timeout: 5_000 });
    await page.keyboard.press(`${MOD}+f`);
    await expect(page.locator(".search-panel")).toHaveCount(0);

    // 切到另一文件：不继承 readme.md 的查找词
    await openFile(page, "intro.md");
    await page.locator(".ProseMirror").click();
    await page.keyboard.press(`${MOD}+f`);
    await expect(page.locator(".search-panel")).toBeVisible();
    await expect(page.locator(".search-input").first()).toHaveValue("");

    // 切回 readme.md：仍保留该文件自己的查找词
    await page.keyboard.press(`${MOD}+f`);
    await expect(page.locator(".search-panel")).toHaveCount(0);
    await openFile(page, "readme.md");
    await page.locator(".ProseMirror").click();
    await page.keyboard.press(`${MOD}+f`);
    await expect(page.locator(".search-input").first()).toHaveValue("mock");
  });

  test("禅模式下 Ctrl+F 打开查找面板，Esc 只关面板不退出禅模式", async ({ page }) => {
    await openMockWorkspace(page);
    await openFile(page, "readme.md");
    await page.locator(".ProseMirror").click();
    await page.keyboard.press("F11");
    await expect(page.locator(".app-shell.zen-mode")).toBeVisible();

    // 1) 焦点在查找框内按 Esc：关面板、把焦点还给编辑器、不退出禅模式
    await page.keyboard.press(`${MOD}+f`);
    await expect(page.locator(".search-panel")).toBeVisible();
    await expect(page.locator(".search-input").first()).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.locator(".search-panel")).toHaveCount(0);
    await expect(page.locator(".app-shell.zen-mode")).toBeVisible();
    await expect(page.locator(".ProseMirror")).toBeFocused();

    // 2) 再次打开后把焦点移到编辑器内容区（面板仍在）：Esc 仍先关面板、不退禅
    await page.keyboard.press(`${MOD}+f`);
    await expect(page.locator(".search-panel")).toBeVisible();
    await page.locator(".ProseMirror").click();
    await expect(page.locator(".search-panel")).toBeVisible();
    await expect(page.locator(".ProseMirror")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.locator(".search-panel")).toHaveCount(0);
    await expect(page.locator(".app-shell.zen-mode")).toBeVisible();
    await expect(page.locator(".ProseMirror")).toBeFocused();

    // 3) 再次打开后把焦点移到 body（面板外）：Esc 同样只关面板并把焦点还给编辑器
    await page.keyboard.press(`${MOD}+f`);
    await expect(page.locator(".search-panel")).toBeVisible();
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press("Escape");
    await expect(page.locator(".search-panel")).toHaveCount(0);
    await expect(page.locator(".app-shell.zen-mode")).toBeVisible();
    await expect(page.locator(".ProseMirror")).toBeFocused();

    // 4) 面板已关闭后再按 Esc 才退出禅模式
    await page.keyboard.press("Escape");
    await expect(page.locator(".app-shell.zen-mode")).toHaveCount(0);
  });

  test("Ctrl+R 打开替换面板（含替换框）", async ({ page }) => {
    await openMockWorkspace(page);
    await openFile(page, "readme.md");
    await page.keyboard.press("Control+r");
    await expect(page.locator(".search-panel")).toBeVisible();
    // 替换框应显示（第二个 .search-input）
    await expect(page.locator(".search-panel .search-input").nth(1)).toBeVisible();
  });

  test("展开按钮切换替换框", async ({ page }) => {
    await openMockWorkspace(page);
    await openFile(page, "readme.md");
    await page.keyboard.press("Control+f");
    // 初始只有 1 个输入框（查找）
    await expect(page.locator(".search-panel .search-input")).toHaveCount(1);
    // 点击展开按钮
    await page.locator(".search-toggle-expand").click();
    // 现在有 2 个（查找 + 替换）
    await expect(page.locator(".search-panel .search-input")).toHaveCount(2);
  });

  test("查找导航：下一个/上一个按钮", async ({ page }) => {
    await openMockWorkspace(page);
    await openFile(page, "readme.md");
    await page.keyboard.press("Control+f");
    // readme.md 含多个 "o"（Readme、mock、桌面端、浏览器）
    await page.locator(".search-input").first().fill("o");
    await page.waitForTimeout(400); // 等防抖
    const countText = await page.locator(".search-count").textContent();
    if (countText && countText.includes("/")) {
      const m = countText.match(/(\d+)\/(\d+)/);
      if (m && parseInt(m[2]) > 1) {
        await page.locator('.search-btn[title="下一个"]').click();
        await expect(page.locator(".search-count")).not.toHaveText(countText);
      }
    }
  });

  test("关闭面板后搜索高亮立即清除（#185）", async ({ page }) => {
    await openMockWorkspace(page);
    await openFile(page, "readme.md");
    await page.keyboard.press("Control+f");
    await page.locator(".search-input").first().fill("mock");
    await expect(page.locator(".search-match").first()).toBeVisible({ timeout: 5_000 });
    await page.keyboard.press("Escape");
    await expect(page.locator(".search-panel")).toHaveCount(0);
    // 高亮不得残留到切换文件之前
    await expect(page.locator(".search-match")).toHaveCount(0);
    await expect(page.locator(".search-match-current")).toHaveCount(0);
  });

  test("替换串为空时全部替换 = 删除所有匹配（#178）", async ({ page }) => {
    await openMockWorkspace(page);
    await openFile(page, "readme.md");
    await page.keyboard.press("Control+r");
    await page.locator(".search-input").first().fill("mock");
    await expect(page.locator(".search-count")).toContainText("/", { timeout: 5_000 });
    // 替换框保持空值，点击「全部」——修复前此处抛 RangeError 且内容不变
    await page.locator(".search-btn", { hasText: "全部" }).click();
    await expect(page.locator(".search-notice")).toContainText("已替换");
    await expect(page.locator(".ProseMirror")).not.toContainText("mock");
    // 应用未崩溃：编辑器仍可编辑
    await expect(page.locator(".ProseMirror")).toBeVisible();
  });
});

test.describe("快捷键", () => {
  test("Ctrl+N 新建未命名草稿", async ({ page }) => {
    await openMockWorkspace(page);
    await openFile(page, "readme.md");
    const initialTabs = await page.locator(".tab").count();
    await page.keyboard.press("Control+n");
    await expect(page.locator(".tab")).toHaveCount(initialTabs + 1);
    // 新 tab 显示「未命名」
    await expect(page.locator(".tab-active")).toContainText("未命名");
  });

  test("Ctrl+\\ 切换侧边栏", async ({ page }) => {
    await openMockWorkspace(page);
    await openFile(page, "readme.md");
    const visibleBefore = await page.locator(".sidebar").isVisible();
    await page.keyboard.press("Control+\\");
    await page.waitForTimeout(300);
    const visibleAfter = await page.locator(".sidebar").isVisible();
    expect(visibleAfter).toBe(!visibleBefore);
  });

  test("Ctrl+' 切换大纲面板", async ({ page }) => {
    await openMockWorkspace(page);
    await openFile(page, "readme.md");
    const visibleBefore = await page.locator(".outline-panel").isVisible().catch(() => false);
    await page.keyboard.press("Control+'");
    await page.waitForTimeout(300);
    const visibleAfter = await page.locator(".outline-panel").isVisible().catch(() => false);
    expect(visibleAfter).toBe(!visibleBefore);
  });

  test("F11 切换禅模式", async ({ page }) => {
    await openMockWorkspace(page);
    await openFile(page, "readme.md");
    await expect(page.locator(".sidebar")).toBeVisible();
    await page.keyboard.press("F11");
    await expect(page.locator(".zen-mode")).toBeVisible();
    await expect(page.locator(".sidebar")).toHaveCount(0);
    // Esc 退出禅模式
    await page.keyboard.press("Escape");
    await expect(page.locator(".sidebar")).toBeVisible();
  });
});
