// E2E：文件外部修改冲突对话框
// 覆盖：查看差异对比、丢弃本地修改并重载磁盘、继续编辑

import { test, expect } from "@playwright/test";
import { openMockWorkspace, openFile, MOD } from "./helpers";

test.describe("外部文件变动冲突对话框", () => {
  test.beforeEach(async ({ page }) => {
    await openMockWorkspace(page);
    await openFile(page, "intro.md");
  });

  test("触发冲突后可查看 Diff 视图并返回与继续编辑", async ({ page }) => {
    // 触发冲突 store
    await page.evaluate(() => {
      // @ts-ignore
      window.__triggerConflict?.({
        filePath: "/mock-workspace/intro.md",
        localContent: "# Local Hello World\nSome local changes",
        diskContent: "# Disk Hello World\nSome disk changes",
        detectedAt: Date.now(),
      });
    });

    // 检查冲突弹窗
    const dialog = page.locator('div[role="dialog"][aria-label="文件冲突"]');
    await expect(dialog).toBeVisible();

    // 点击查看差异对比
    await page.locator(".conflict-btn").filter({ hasText: "查看差异对比" }).click();
    await expect(page.locator('div[role="dialog"][aria-label="文件冲突差异对比"]')).toBeVisible();
    await expect(page.locator(".conflict-diff-line").first()).toBeVisible();

    // 返回选项
    await page.locator('button[aria-label="返回选项"]').click();
    await expect(dialog).toBeVisible();

    // 继续编辑
    await page.locator(".conflict-btn").filter({ hasText: "继续编辑" }).click();
    await expect(dialog).toHaveCount(0);
  });

  test("丢弃本地修改并重载磁盘", async ({ page }) => {
    await page.evaluate(() => {
      // @ts-ignore
      window.__triggerConflict?.({
        filePath: "/mock-workspace/intro.md",
        localContent: "# Local Unsaved",
        diskContent: "# Remote Disk Saved",
        detectedAt: Date.now(),
      });
    });

    const dialog = page.locator('div[role="dialog"][aria-label="文件冲突"]');
    await expect(dialog).toBeVisible();

    // 点击丢弃本地修改
    await page.locator(".conflict-btn").filter({ hasText: "丢弃本地修改" }).click();
    await expect(dialog).toHaveCount(0);
  });

  // #500 复审：搜索面板的 aria-modal/inert 不得冻结更高层的冲突确认
  test("全局搜索与冲突确认互斥：冲突出现时搜索自动退场、弹窗不被 inert、Esc 作用于冲突弹窗", async ({
    page,
  }) => {
    await page.locator(".sidebar").getByRole("button", { name: "全局搜索" }).click();
    await expect(page.locator(".gs-modal")).toBeVisible({ timeout: 5_000 });

    await page.evaluate(() => {
      // @ts-ignore
      window.__triggerConflict?.({
        filePath: "/mock-workspace/intro.md",
        localContent: "# 本地修改",
        diskContent: "# 磁盘版本",
        detectedAt: Date.now(),
      });
    });

    const dialog = page.locator('div[role="dialog"][aria-label="文件冲突"]');
    await expect(dialog).toBeVisible({ timeout: 5_000 });
    expect(await dialog.evaluate((el) => el.hasAttribute("inert"))).toBe(false);
    expect(await dialog.evaluate((el) => el.getAttribute("aria-hidden"))).toBeNull();
    await expect(page.locator(".gs-modal")).toHaveCount(0);

    // 冲突存在时全局搜索快捷键让位，不叠加打开搜索
    await page.keyboard.press(`${MOD}+Shift+F`);
    await expect(page.locator(".gs-modal")).toHaveCount(0);
    await expect(dialog).toBeVisible();

    // 冲突确认期间其他全局快捷键同样让位：不新建草稿、不切禅模式
    const tabsBefore = await page.locator(".tabs-bar .tab").count();
    await page.keyboard.press(`${MOD}+N`);
    await expect(page.locator(".tabs-bar .tab")).toHaveCount(tabsBefore);
    await page.keyboard.press("F11");
    await expect(page.locator(".app-shell.zen-mode")).toHaveCount(0);
    await expect(dialog).toBeVisible();

    // Esc 关闭的是顶层冲突弹窗（搜索面板不截胡）
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
  });
});
