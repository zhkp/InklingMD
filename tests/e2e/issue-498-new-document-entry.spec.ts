// E2E：#498 新建文档入口可发现性
// 覆盖：欢迎页「新建文档」→ 未命名草稿自动聚焦可输入；侧栏「+」新建菜单（无工作区智能禁用、
// 工作区新建文件内联命名并落盘、新建文件夹、菜单打开时按 Ctrl/Cmd+N 自动收起遮罩）；
// 快捷键帮助列出 Ctrl/Cmd+N；浅/深主题 × 1200×800 / 2048×1104 无溢出。

import { test, expect, type Page } from "@playwright/test";
import { appendToEditor, MOD, openFile, openMockWorkspace } from "./helpers";

async function openSidebarNewMenu(page: Page) {
  const trigger = page.locator(".sidebar").getByRole("button", { name: "新建", exact: true });
  await trigger.click();
  const menu = page.locator(".sidebar-new-menu");
  await expect(menu).toBeVisible({ timeout: 5_000 });
  return menu;
}

test.describe("#498 新建文档入口", () => {
  test("欢迎页点击「新建文档」→ 进入未命名草稿、顶栏同名、未落盘提示并自动聚焦可输入", async ({
    page,
  }) => {
    await page.goto("/");
    const emptyState = page.locator(".empty-state");
    await expect(emptyState).toBeVisible();
    await expect(
      emptyState.getByRole("button", { name: "新建文档", exact: true }),
    ).toBeVisible();

    await emptyState.getByRole("button", { name: "新建文档", exact: true }).click();

    await expect(page.locator(".empty-state")).toHaveCount(0);
    await expect(page.locator(".tab-active")).toContainText("未命名 1", { timeout: 5_000 });
    await expect(page.locator(".topbar-file")).toHaveText("未命名 1");
    await expect(page.locator(".topbar-file")).toHaveAttribute("title", /尚未保存到磁盘/);
    const indicator = page.locator(".save-indicator.save-draft");
    await expect(indicator).toContainText("未保存草稿");
    await expect(indicator).toContainText("另存为");

    const editor = page.locator(".ProseMirror");
    await expect(editor).toBeVisible({ timeout: 10_000 });
    await expect(editor).toBeFocused({ timeout: 5_000 });
    // 不点击编辑区直接输入：首字不得丢失
    await page.keyboard.type("欢迎页新建文档");
    await expect(editor).toContainText("欢迎页新建文档", { timeout: 5_000 });
  });

  test("空白未命名草稿：点击「未保存草稿 · Ctrl+S 另存为」立即保存，不再无反应（Codex P2）", async ({
    page,
  }) => {
    await page.goto("/");
    await page.locator(".empty-state").getByRole("button", { name: "新建文档", exact: true }).click();
    await expect(page.locator(".ProseMirror")).toBeVisible({ timeout: 10_000 });

    // 未输入任何内容（dirty=false）时，保存提示必须是可用的出口
    const draftIndicator = page.locator(".save-indicator.save-draft");
    await expect(draftIndicator).toBeVisible();
    await draftIndicator.click();
    await expect(page.locator(".save-indicator")).toContainText("已保存", { timeout: 5_000 });
    await expect(page.locator(".save-indicator.save-draft")).toHaveCount(0);
  });

  test("空白未命名草稿：Ctrl/Cmd+S 同样能触发另存为（Codex P2）", async ({ page }) => {
    await page.goto("/");
    await page.locator(".empty-state").getByRole("button", { name: "新建文档", exact: true }).click();
    const editor = page.locator(".ProseMirror");
    await expect(editor).toBeVisible({ timeout: 10_000 });
    await expect(editor).toBeFocused({ timeout: 5_000 });

    await page.keyboard.press(`${MOD}+s`);
    await expect(page.locator(".save-indicator")).toContainText("已保存", { timeout: 5_000 });
    await expect(page.locator(".save-indicator.save-draft")).toHaveCount(0);
  });

  test("无工作区：侧栏「+」菜单中新建文件/文件夹禁用并提示，新建文档可用", async ({ page }) => {
    await page.goto("/");
    const menu = await openSidebarNewMenu(page);
    await expect(menu.getByRole("menuitem", { name: "新建文件", exact: true })).toBeDisabled();
    await expect(menu.getByRole("menuitem", { name: "新建文件夹", exact: true })).toBeDisabled();
    await expect(menu.getByText("打开文件夹后可用")).toBeVisible();

    await menu.getByRole("menuitem", { name: /^新建文档/ }).click();
    await expect(page.locator(".sidebar-new-menu")).toHaveCount(0);
    await expect(page.locator(".tab-active")).toContainText("未命名 1", { timeout: 5_000 });
    await expect(page.locator(".ProseMirror")).toBeVisible({ timeout: 10_000 });
  });

  test("工作区侧栏新建文件：进入内联命名 → 落盘打开 → 保存后重开内容仍在", async ({ page }) => {
    await openMockWorkspace(page);
    const menu = await openSidebarNewMenu(page);
    await menu.getByRole("menuitem", { name: "新建文件", exact: true }).click();

    const input = page.locator(".tree-row-new .rename-input");
    await expect(input).toBeVisible({ timeout: 5_000 });
    await expect(input).toBeFocused();
    await input.fill("sidebar-new.md");
    await page.keyboard.press("Enter");

    const row = page.locator('[data-tree-row][data-path="/mock-workspace/sidebar-new.md"]');
    await expect(row).toBeVisible({ timeout: 5_000 });
    await expect(page.locator(".tab-active")).toContainText("sidebar-new.md", { timeout: 5_000 });
    await expect(page.locator(".ProseMirror")).toBeVisible({ timeout: 10_000 });

    // 输入并保存，关闭 tab 后从文件树重开，验证内容已落盘
    await appendToEditor(page, "侧栏新建落盘验证");
    await page.keyboard.press(`${MOD}+s`);
    await expect(page.locator(".save-indicator")).toContainText("已保存", { timeout: 5_000 });

    await page.locator(".tab-active .tab-close").click();
    await expect(page.locator(".tab")).toHaveCount(0, { timeout: 5_000 });
    await row.click();
    await expect(page.locator(".ProseMirror")).toContainText("侧栏新建落盘验证", {
      timeout: 5_000,
    });
  });

  test("工作区侧栏新建文件夹：进入内联命名并出现在文件树", async ({ page }) => {
    await openMockWorkspace(page);
    const menu = await openSidebarNewMenu(page);
    await menu.getByRole("menuitem", { name: "新建文件夹", exact: true }).click();

    const input = page.locator(".tree-row-new .rename-input");
    await expect(input).toBeVisible({ timeout: 5_000 });
    await input.fill("sidebar-folder");
    await page.keyboard.press("Enter");

    await expect(
      page.locator('[data-tree-row][data-path="/mock-workspace/sidebar-folder"]'),
    ).toBeVisible({ timeout: 5_000 });
  });

  test("侧栏新建菜单打开时按 Ctrl/Cmd+N：创建草稿、收起菜单遮罩且编辑区可交互（Codex P2）", async ({
    page,
  }) => {
    await openMockWorkspace(page);
    await openSidebarNewMenu(page);
    await expect(page.locator(".sidebar-new-backdrop")).toBeVisible();

    await page.keyboard.press(`${MOD}+n`);
    await expect(page.locator(".tab-active")).toContainText("未命名", { timeout: 5_000 });
    await expect(page.locator(".sidebar-new-menu")).toHaveCount(0);
    await expect(page.locator(".sidebar-new-backdrop")).toHaveCount(0);

    // 遮罩已收起：无需手动关闭菜单即可直接输入
    const editor = page.locator(".ProseMirror");
    await expect(editor).toBeVisible({ timeout: 10_000 });
    await expect(editor).toBeFocused({ timeout: 5_000 });
    await page.keyboard.type("快捷键收起菜单");
    await expect(editor).toContainText("快捷键收起菜单", { timeout: 5_000 });
  });

  test("快捷键帮助列出「新建未命名草稿」与 Ctrl/Cmd+N，并标记固定快捷键", async ({ page }) => {
    await openMockWorkspace(page);
    await openFile(page, "readme.md");
    await page.locator('.topbar-btn[title="更多操作"]').click();
    await page.locator(".export-item", { hasText: "快捷键说明" }).click();

    const modal = page.locator(".shortcuts-modal");
    await expect(modal).toBeVisible({ timeout: 5_000 });
    const row = modal.locator(".shortcuts-row", { hasText: "新建未命名草稿" });
    await expect(row).toBeVisible();
    await expect(row.locator(".shortcuts-keys")).toHaveText(/Ctrl\+N|⌘\+N/);
    await expect(row.locator(".shortcuts-reserved")).toHaveText("固定");
  });
});

for (const mode of ["light", "dark"] as const) {
  for (const viewport of [
    { width: 1200, height: 800 },
    { width: 2048, height: 1104 },
  ]) {
    test(`${mode} 主题 ${viewport.width}×${viewport.height}：欢迎页与侧栏新建菜单不溢出`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport);
      await page.addInitScript((themeMode) => {
        localStorage.setItem("inkling-theme", `builtin:${themeMode}`);
      }, mode);
      await page.goto("/");
      await expect(page.locator("html")).toHaveAttribute("data-theme", mode);

      const empty = page.locator(".empty-state");
      await expect(empty).toBeVisible();
      const fits = await empty.evaluate((el) => el.scrollWidth <= el.clientWidth + 1);
      expect(fits).toBe(true);
      for (const name of ["新建文档", "打开文件夹", "打开文件"]) {
        const box = await empty.getByRole("button", { name, exact: true }).boundingBox();
        expect(box, `${name} 应可见`).not.toBeNull();
        expect(box!.x).toBeGreaterThanOrEqual(0);
        expect(box!.y).toBeGreaterThanOrEqual(0);
        expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width);
        expect(box!.y + box!.height).toBeLessThanOrEqual(viewport.height);
      }

      const menu = await openSidebarNewMenu(page);
      const menuBox = await menu.boundingBox();
      expect(menuBox).not.toBeNull();
      expect(menuBox!.x).toBeGreaterThanOrEqual(0);
      expect(menuBox!.y).toBeGreaterThanOrEqual(0);
      expect(menuBox!.x + menuBox!.width).toBeLessThanOrEqual(viewport.width);
      expect(menuBox!.y + menuBox!.height).toBeLessThanOrEqual(viewport.height);
      const menuFits = await menu.evaluate((el) => el.scrollWidth <= el.clientWidth + 1);
      expect(menuFits).toBe(true);
    });
  }
}
