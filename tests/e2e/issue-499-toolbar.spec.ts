// E2E：任务列表入口与分屏第二编辑器同源可用（#499 补充需求）
// - 工具栏「任务列表」三态可逆切换（段落→任务列表；任务项→普通项；列表容器互转保留勾选）
// - 斜杠菜单「任务列表」：/todo 过滤命中、空块插入可连续 Enter、普通列表项内调用不退出列表
// - 分屏第二编辑器：工具栏作用于最后交互的面板，激活态跟随活动面板

import { test, expect, type Page } from "@playwright/test";
import { openMockWorkspace, openFile, MOD } from "./helpers";

const IS_MAC = process.platform === "darwin";
const LINE_START = IS_MAC ? "Meta+ArrowLeft" : "Home";
const LINE_END = IS_MAC ? "Meta+ArrowRight" : "End";

async function newDraft(page: Page) {
  await page.keyboard.press(`${MOD}+n`);
  await expect(page.locator(".tab-active")).toContainText("未命名", { timeout: 5_000 });
  await expect(page.locator(".ProseMirror > p")).toHaveCount(1, { timeout: 5_000 });
  await page.locator(".ProseMirror > p").first().click();
}

test.describe("任务列表：工具栏三态可逆切换（#499）", () => {
  test.beforeEach(async ({ page }) => {
    await openMockWorkspace(page);
    await openFile(page, "readme.md");
  });

  test("T1 段落 → 任务列表 → 普通列表项 → 有序列表 → 任务项（勾选与文字保留）", async ({ page }) => {
    await newDraft(page);
    const taskBtn = page.locator('.tt-btn[aria-label="任务列表"]');
    const taskItems = page.locator('.ProseMirror li[data-item-type="task"]');

    await taskBtn.click();
    await expect(taskItems).toHaveCount(1);
    await expect(taskItems.first().locator('button[role="checkbox"]')).toHaveAttribute(
      "aria-checked",
      "false",
    );
    await expect(taskBtn).toHaveAttribute("aria-pressed", "true");

    await page.keyboard.type("任务一");

    // 任务项 → 普通列表项（不丢文字）
    await taskBtn.click();
    await expect(taskItems).toHaveCount(0);
    await expect(page.locator(".ProseMirror li")).toHaveCount(1);
    await expect(page.locator(".ProseMirror li")).toContainText("任务一");
    await expect(taskBtn).toHaveAttribute("aria-pressed", "false");

    // 无序 → 有序（保留文字）
    await page.locator('.tt-btn[title="有序列表"]').click();
    await expect(page.locator(".ProseMirror ol li")).toContainText("任务一");
    await expect(page.locator('.tt-btn[title="有序列表"]')).toHaveAttribute("aria-pressed", "true");

    // 有序列表项 → 任务项（保留有序容器）
    await taskBtn.click();
    await expect(page.locator('.ProseMirror ol li[data-item-type="task"]')).toHaveCount(1);
    await expect(page.locator('.ProseMirror ol li[data-item-type="task"]')).toContainText("任务一");
    await expect(taskBtn).toHaveAttribute("aria-pressed", "true");

    // 已勾选任务项跨容器互转保持勾选（true 不丢）
    const checkbox = page.locator('.ProseMirror ol li[data-item-type="task"] button[role="checkbox"]');
    await checkbox.click();
    await expect(checkbox).toHaveAttribute("aria-checked", "true");
    await page.locator('.tt-btn[title="无序列表"]').click();
    await expect(page.locator('.ProseMirror ul li[data-item-type="task"] button[role="checkbox"]')).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await page.locator('.tt-btn[title="有序列表"]').click();
    await expect(page.locator('.ProseMirror ol li[data-item-type="task"] button[role="checkbox"]')).toHaveAttribute(
      "aria-checked",
      "true",
    );
  });

  test("T5 工具栏任务切换与斜杠任务命令可撤销 / 重做", async ({ page }) => {
    // 工具栏：段落 → 任务列表 → undo → redo
    await newDraft(page);
    const taskBtn = page.locator('.tt-btn[aria-label="任务列表"]');
    await taskBtn.click();
    await expect(page.locator('.ProseMirror li[data-item-type="task"]')).toHaveCount(1);
    await page.keyboard.press(`${MOD}+z`);
    await expect(page.locator('.ProseMirror li[data-item-type="task"]')).toHaveCount(0);
    await expect(page.locator(".ProseMirror > p")).toHaveCount(1);
    await page.keyboard.press(`${MOD}+Shift+z`);
    await expect(page.locator('.ProseMirror li[data-item-type="task"]')).toHaveCount(1);

    // 斜杠菜单：/todo 插入任务项 → undo 回退为原段落（/todo）→ redo 恢复任务项
    await newDraft(page);
    await page.keyboard.type("/todo");
    await expect(page.locator(".slash-popup")).toBeVisible({ timeout: 5_000 });
    await page.keyboard.press("Enter");
    await expect(page.locator('.ProseMirror li[data-item-type="task"]')).toHaveCount(1);
    await page.keyboard.press(`${MOD}+z`);
    await expect(page.locator('.ProseMirror li[data-item-type="task"]')).toHaveCount(0);
    await expect(page.locator(".ProseMirror > p")).toHaveText("/todo");
    await page.keyboard.press(`${MOD}+Shift+z`);
    await expect(page.locator('.ProseMirror li[data-item-type="task"]')).toHaveCount(1);
  });
});

test.describe("任务列表：斜杠菜单入口（#499）", () => {
  test.beforeEach(async ({ page }) => {
    await openMockWorkspace(page);
    await openFile(page, "readme.md");
  });

  test("T2 /todo 命中任务列表并插入：可连续 Enter 新增未勾选任务项", async ({ page }) => {
    await newDraft(page);
    await page.keyboard.type("/");
    await expect(page.locator(".slash-popup")).toBeVisible({ timeout: 5_000 });
    await page.keyboard.type("todo");
    await expect(page.locator(".slash-item", { hasText: "任务列表" })).toBeVisible();

    await page.keyboard.press("Enter");
    const items = page.locator('.ProseMirror li[data-item-type="task"]');
    await expect(items).toHaveCount(1);
    await expect(items.first().locator('button[role="checkbox"]')).toHaveAttribute(
      "aria-checked",
      "false",
    );

    await page.keyboard.type("第一项");
    await page.keyboard.press("Enter");
    await expect(items).toHaveCount(2);
    await expect(items.nth(0)).toContainText("第一项");
    await expect(items.nth(1).locator('button[role="checkbox"]')).toHaveAttribute(
      "aria-checked",
      "false",
    );
    await page.keyboard.type("第二项");
    await expect(items.nth(1)).toContainText("第二项");
  });

  test("T3 普通无序列表项内 /task：只转当前项为任务项，不退出列表、不新增块", async ({ page }) => {
    await newDraft(page);
    await page.keyboard.type("- ");
    await expect(page.locator(".ProseMirror ul li")).toHaveCount(1);
    await expect(page.locator('.ProseMirror li[data-item-type="task"]')).toHaveCount(0);

    await page.keyboard.type("/task");
    await expect(page.locator(".slash-popup")).toBeVisible({ timeout: 5_000 });
    await expect(page.locator(".slash-item", { hasText: "任务列表" })).toBeVisible();
    await page.keyboard.press("Enter");

    await expect(page.locator(".ProseMirror > ul")).toHaveCount(1);
    await expect(page.locator(".ProseMirror > p")).toHaveCount(0);
    await expect(page.locator('.ProseMirror li[data-item-type="task"]')).toHaveCount(1);
  });
});

test.describe("分屏第二编辑器：工具栏同源可用（#499）", () => {
  test("T4 工具栏作用于最后交互的分屏面板，激活态跟随活动面板，主编辑器不受影响", async ({ page }) => {
    await openMockWorkspace(page);
    await openFile(page, "todo.md");
    await openFile(page, "readme.md");

    // 右键 todo 标签 → 在分屏打开
    await page.locator(".tab", { hasText: "todo.md" }).click({ button: "right" });
    await expect(page.locator(".tab-context-menu")).toBeVisible();
    await page.locator(".tab-context-menu").getByRole("menuitem", { name: "在分屏打开" }).click();
    await expect(page.locator(".split-pane")).toBeVisible();

    const split = page.locator(".split-pane");
    const main = page.locator(".editor-body > .editor-scroll");
    await expect(split.locator(".ProseMirror")).toBeVisible({ timeout: 10_000 });
    await expect(main.locator(".ProseMirror")).toBeVisible();

    const boldBtn = page.locator('.tt-btn[aria-label="加粗"]');
    const italicBtn = page.locator('.tt-btn[aria-label="斜体"]');

    // 在分屏里选中「任务2」并加粗：只改分屏
    await split.locator('.task-item-body p', { hasText: "任务2" }).click();
    await page.keyboard.press(LINE_START);
    await page.keyboard.press(`Shift+${LINE_END}`);
    await boldBtn.click();
    await expect(split.locator(".ProseMirror strong")).toHaveText("任务2");
    await expect(main.locator(".ProseMirror strong")).toHaveCount(0);
    await expect(boldBtn).toHaveAttribute("aria-pressed", "true");

    // 回到主编辑器：激活态切回主编辑器上下文；斜体只作用于主编辑器
    await main.locator(".ProseMirror p", { hasText: "这是浏览器 mock" }).click();
    await expect(boldBtn).toHaveAttribute("aria-pressed", "false");
    await page.keyboard.press(LINE_START);
    await page.keyboard.press(`Shift+${LINE_END}`);
    await italicBtn.click();
    await expect(main.locator(".ProseMirror em")).toHaveCount(1);
    await expect(split.locator(".ProseMirror em")).toHaveCount(0);
    await expect(split.locator(".ProseMirror strong")).toHaveText("任务2");
  });

  test("T6 主面板切到源码模式、分屏为富文本时：工具栏仍可见并作用于分屏", async ({ page }) => {
    await openMockWorkspace(page);
    await openFile(page, "todo.md");
    await openFile(page, "readme.md");
    await page.locator(".tab", { hasText: "todo.md" }).click({ button: "right" });
    await expect(page.locator(".tab-context-menu")).toBeVisible();
    await page.locator(".tab-context-menu").getByRole("menuitem", { name: "在分屏打开" }).click();
    await expect(page.locator(".split-pane .ProseMirror")).toBeVisible({ timeout: 10_000 });

    // 主面板切到源码模式（分屏仍是富文本）
    await page.locator('.editor-topbar .topbar-btn[title^="源代码模式"]').click();
    await expect(page.locator(".md-editor-root.source-mode-active")).toBeVisible();

    // 工具栏必须仍渲染（否则分屏富文本失去所有格式/插入入口）
    await expect(page.locator(".table-toolbar")).toBeVisible();

    const split = page.locator(".split-pane");
    const main = page.locator(".editor-body > .editor-scroll");
    await split.locator('.task-item-body p', { hasText: "任务2" }).click();
    await page.keyboard.press(LINE_START);
    await page.keyboard.press(`Shift+${LINE_END}`);
    await page.locator('.tt-btn[aria-label="加粗"]').click();
    await expect(split.locator(".ProseMirror strong")).toHaveText("任务2");
    await expect(main.locator(".ProseMirror strong")).toHaveCount(0);
  });

  test("T7 关闭分屏后重开另一个文件：不残留旧分屏的表格/格式上下文", async ({ page }) => {
    await openMockWorkspace(page);
    await openFile(page, "todo.md");
    await openFile(page, "readme.md");
    await openFile(page, "intro.md");

    // 分屏打开 todo.md，并在分屏里把光标放进任务项（taskItem=true）
    await page.locator(".tab", { hasText: "todo.md" }).click({ button: "right" });
    await page.locator(".tab-context-menu").getByRole("menuitem", { name: "在分屏打开" }).click();
    const split = page.locator(".split-pane");
    await expect(split.locator(".ProseMirror")).toBeVisible({ timeout: 10_000 });
    await split.locator('.task-item-body p', { hasText: "任务2" }).click();
    const taskBtn = page.locator('.tt-btn[aria-label="任务列表"]');
    await expect(taskBtn).toHaveAttribute("aria-pressed", "true");

    // 关闭分屏
    await split.locator('.topbar-btn[title="关闭分屏"]').click();
    await expect(page.locator(".split-pane")).toHaveCount(0);

    // 用另一个文件重开分屏：工具栏不得残留 todo 的任务激活态
    await page.locator(".tab", { hasText: "readme.md" }).click({ button: "right" });
    await page.locator(".tab-context-menu").getByRole("menuitem", { name: "在分屏打开" }).click();
    await expect(page.locator(".split-pane .ProseMirror")).toBeVisible({ timeout: 10_000 });
    await expect(taskBtn).toHaveAttribute("aria-pressed", "false");
    await expect(page.locator('.tt-btn[aria-label="加粗"]')).toHaveAttribute("aria-pressed", "false");
    await expect(page.locator('.tt-btn[title="表格操作"]')).toHaveCount(0);
  });
});
