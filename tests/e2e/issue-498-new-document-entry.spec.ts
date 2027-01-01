// E2E：#498 新建文档入口可发现性
// 覆盖：欢迎页「新建文档」→ 未命名草稿自动聚焦可输入；侧栏「+」新建菜单（无工作区智能禁用、
// 工作区新建文件内联命名并落盘、新建文件夹、菜单打开时按 Ctrl/Cmd+N 自动收起遮罩）；
// 快捷键帮助列出 Ctrl/Cmd+N；浅/深主题 × 1200×800 / 2048×1104 无溢出。

import { test, expect, type Page } from "@playwright/test";
import { appendToEditor, expandMockNotes, MOD, openFile, openMockWorkspace } from "./helpers";

async function openSidebarNewMenu(page: Page) {
  const trigger = page.locator(".sidebar").getByRole("button", { name: "新建", exact: true });
  await trigger.click();
  const menu = page.locator(".sidebar-new-menu");
  await expect(menu).toBeVisible({ timeout: 5_000 });
  return menu;
}

/** 另存为完成后：保存指示器、顶栏、标签页三处口径一致，且不再显示未落盘草稿（#498 评审阻塞项 2） */
async function expectSavedStateConsistent(page: Page) {
  await expect(page.locator(".save-indicator")).toContainText("已保存", { timeout: 5_000 });
  await expect(page.locator(".save-indicator.save-draft")).toHaveCount(0);
  const topbar = page.locator(".topbar-file");
  await expect(topbar).not.toHaveAttribute("title", /尚未保存到磁盘/);
  const name = ((await topbar.textContent()) ?? "").trim();
  expect(name, "保存后顶栏应显示文件名，而不是未命名草稿").not.toMatch(/^未命名/);
  expect(name).not.toBe("");
  await expect(topbar).toHaveText(name);
  await expect(page.locator(".tab-active .tab-name")).toHaveText(name);
  await expect(topbar).toHaveAttribute("title", name);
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
    await expectSavedStateConsistent(page);
  });

  test("空白未命名草稿：Ctrl/Cmd+S 同样能触发另存为（Codex P2）", async ({ page }) => {
    await page.goto("/");
    await page.locator(".empty-state").getByRole("button", { name: "新建文档", exact: true }).click();
    const editor = page.locator(".ProseMirror");
    await expect(editor).toBeVisible({ timeout: 10_000 });
    await expect(editor).toBeFocused({ timeout: 5_000 });

    await page.keyboard.press(`${MOD}+s`);
    await expectSavedStateConsistent(page);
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

  test("长文件树滚到底部后：侧栏新建文件/文件夹仍滚入视口、聚焦输入框并落盘（评审阻塞项 1）", async ({
    page,
  }) => {
    test.setTimeout(60_000);
    await openMockWorkspace(page);
    await expandMockNotes(page);
    // 压缩文件树高度：notes 展开后的行数足以滚过 overscan，使 index 1 的新建行不再被渲染
    await page.addStyleTag({
      content: ".workspace-tree-scroll { flex: none !important; height: 56px !important; }",
    });
    const tree = page.locator(".workspace-tree-scroll");
    await tree.evaluate((el) => {
      el.scrollTop = 560;
      el.dispatchEvent(new Event("scroll", { bubbles: true }));
    });
    await expect(page.locator(".tree-row-new .rename-input")).toHaveCount(0);

    // 新建文件
    let menu = await openSidebarNewMenu(page);
    await menu.getByRole("menuitem", { name: "新建文件", exact: true }).click();
    const input = page.locator(".tree-row-new .rename-input");
    await expect(input).toBeVisible({ timeout: 5_000 });
    await expect(input).toBeFocused();
    await input.fill("after-scroll.md");
    await page.keyboard.press("Enter");
    await expect(page.locator(".tab-active")).toContainText("after-scroll.md", { timeout: 5_000 });
    // 收起 notes 后根目录子项回到可见切片，核对新文件确实落盘进入文件树
    const notesRow = page.locator('[data-tree-row][data-path="/mock-workspace/notes"]');
    await notesRow.click();
    await expect(
      page.locator('[data-tree-row][data-path="/mock-workspace/after-scroll.md"]'),
    ).toBeVisible({ timeout: 5_000 });

    // 重新展开 notes 以恢复长树，再次滚到底部后新建文件夹
    await notesRow.click();
    await expect(
      page.locator('[data-tree-row][data-path="/mock-workspace/notes/readme.md"]'),
    ).toBeVisible({ timeout: 5_000 });
    await tree.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
      el.dispatchEvent(new Event("scroll", { bubbles: true }));
    });
    menu = await openSidebarNewMenu(page);
    await menu.getByRole("menuitem", { name: "新建文件夹", exact: true }).click();
    const dirInput = page.locator(".tree-row-new .rename-input");
    await expect(dirInput).toBeVisible({ timeout: 5_000 });
    await expect(dirInput).toBeFocused();
    await dirInput.fill("after-scroll-folder");
    await page.keyboard.press("Enter");
    await notesRow.click();
    await expect(
      page.locator('[data-tree-row][data-path="/mock-workspace/after-scroll-folder"]'),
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

  test("窄窗口 720×800：草稿保存提示紧凑显示，顶栏文件名与右侧控件不被裁切（Codex P2）", async ({
    page,
  }) => {
    await page.goto("/");
    await page.locator(".empty-state").getByRole("button", { name: "新建文档", exact: true }).click();
    await expect(page.locator(".ProseMirror")).toBeVisible({ timeout: 10_000 });
    // 宽屏下完整显示另存为说明
    const indicator = page.locator(".save-indicator.save-draft");
    await expect(indicator.locator(".save-draft-detail")).toBeVisible();

    // 切到受支持的 720px 窄窗口（默认侧栏可见，编辑区约 480px）
    await page.setViewportSize({ width: 720, height: 800 });
    await expect(indicator.locator(".save-draft-detail")).toHaveCount(0);
    await expect(indicator.locator(".save-draft-label")).toHaveText("未保存草稿");
    await expect(indicator).toHaveAttribute("title", /另存为/);
    await expect(indicator).toHaveAttribute("title", /Ctrl\+S|⌘\+S/);

    const layout = await page.evaluate(() => {
      const topbar = document.querySelector<HTMLElement>(".editor-topbar")!;
      const file = document.querySelector<HTMLElement>(".topbar-file")!;
      const actions = [...document.querySelectorAll<HTMLElement>(".topbar-actions .topbar-btn")];
      const last = actions[actions.length - 1].getBoundingClientRect();
      return {
        fileWidth: file.getBoundingClientRect().width,
        lastRight: last.right,
        topbarRight: topbar.getBoundingClientRect().right,
      };
    });
    // 文件名不再被挤到只剩几像素；右侧控件完整落在顶栏内
    expect(layout.fileWidth).toBeGreaterThanOrEqual(40);
    expect(layout.lastRight).toBeLessThanOrEqual(layout.topbarRight + 1);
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
