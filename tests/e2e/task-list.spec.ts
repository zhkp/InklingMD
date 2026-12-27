// E2E：任务列表复选框（issue #496）
//
// 验收场景（真实 Chromium）：任务项渲染可访问复选框与完成态视觉、点击切换并落盘、
// 关闭标签重开保持、Tab 聚焦 + Space/Enter 切换、点击不抢编辑器焦点/选区、
// 嵌套/有序任务同样可切换并正确写盘、普通列表项不受影响。
//
// mock 侧写盘落在 MOCK_FILE_CONTENT（fs.ts 浏览器分支），通过 Vite dev
// 模块导入读取同一实例（同 eol-crlf-preserve.spec.ts 的注入口径）。

import { test, expect, type Locator, type Page } from "@playwright/test";
import { MOD, openFile, openMockWorkspace } from "./helpers";

const TODO_PATH = "/mock-workspace/notes/todo.md";

/** 读取 mock 磁盘上指定路径的当前内容（与页面同一模块实例） */
async function readMockContent(page: Page, path: string): Promise<string> {
  return page.evaluate(async (p) => {
    const { MOCK_FILE_CONTENT } = (await import(
      // @ts-ignore Vite dev 专用绝对模块路径（运行时可用，TS 无对应声明）
      "/src/lib/mockFs.ts"
    )) as typeof import("../../src/lib/mockFs");
    return MOCK_FILE_CONTENT[p] ?? "";
  }, path);
}

/** 注入 fixture：必须在 goto 后、打开动作读取内容槽之前完成 */
async function seedMockContent(page: Page, path: string, content: string): Promise<void> {
  await page.evaluate(
    async ({ p, c }) => {
      const { MOCK_FILE_CONTENT } = (await import(
        // @ts-ignore Vite dev 专用绝对模块路径
        "/src/lib/mockFs.ts"
      )) as typeof import("../../src/lib/mockFs");
      MOCK_FILE_CONTENT[p] = c;
    },
    { p: path, c: content },
  );
}

const taskItems = (page: Page) => page.locator('.ProseMirror li[data-item-type="task"]');
/** 取「本任务项自己的」复选框（嵌套子项的按钮在父 li 内，须限定直接子级） */
const checkboxIn = (scope: Locator) => scope.locator(':scope > button[role="checkbox"]');

test.describe("任务列表复选框渲染与交互（#496）", () => {
  test.beforeEach(async ({ page }) => {
    await openMockWorkspace(page);
    await openFile(page, "todo.md");
  });

  test("T1 任务项渲染真实复选框：状态 / 可访问名称 / 点击热区 / 完成态视觉", async ({ page }) => {
    const items = taskItems(page);
    await expect(items).toHaveCount(3);

    const boxes = items.locator('button[role="checkbox"]');
    await expect(boxes).toHaveCount(3);
    await expect(boxes.nth(0)).toHaveAttribute("aria-checked", "true");
    await expect(boxes.nth(1)).toHaveAttribute("aria-checked", "false");
    await expect(boxes.nth(2)).toHaveAttribute("aria-checked", "false");
    await expect(boxes.nth(0)).toHaveAttribute("aria-label", "任务1");
    await expect(boxes.nth(1)).toHaveAttribute("aria-label", "任务2");
    await expect(boxes.nth(0)).toBeEnabled();

    // 点击热区 ≥ 24×24，视觉方框 18×18
    const hit = await boxes.nth(0).boundingBox();
    expect(hit).not.toBeNull();
    expect(hit!.width).toBeGreaterThanOrEqual(24);
    expect(hit!.height).toBeGreaterThanOrEqual(24);
    const visual = await boxes.nth(0).locator(".task-checkbox-box").boundingBox();
    expect(visual!.width).toBeCloseTo(18, 0);
    expect(visual!.height).toBeCloseTo(18, 0);

    // 完成态不只靠颜色：删除线 + 勾选图形；未完成项无删除线、无勾
    const doneText = items.nth(0).locator(".task-item-body p");
    const todoText = items.nth(1).locator(".task-item-body p");
    await expect(doneText).toHaveCSS("text-decoration-line", "line-through");
    await expect(todoText).toHaveCSS("text-decoration-line", "none");
    await expect(boxes.nth(0).locator(".task-checkbox-box svg")).toHaveCSS("opacity", "1");
    await expect(boxes.nth(1).locator(".task-checkbox-box svg")).toHaveCSS("opacity", "0");
    // 已完成文字颜色弱化（与未完成项不同）
    const doneColor = await doneText.evaluate((el) => getComputedStyle(el).color);
    const todoColor = await todoText.evaluate((el) => getComputedStyle(el).color);
    expect(doneColor).not.toBe(todoColor);
  });

  test("T2 点击切换 → Ctrl+S 落盘 → 关闭标签重开保持", async ({ page }) => {
    // 勾选第二项（未完成 → 已完成）
    const second = taskItems(page).nth(1);
    await checkboxIn(second).click();
    await expect(checkboxIn(second)).toHaveAttribute("aria-checked", "true");
    await expect(second).toHaveAttribute("data-checked", "true");

    await page.keyboard.press(`${MOD}+s`);
    await expect.poll(() => readMockContent(page, TODO_PATH)).toContain("[x] 任务2");
    let written = await readMockContent(page, TODO_PATH);
    expect(written).not.toContain("[ ] 任务2");
    expect(written).toContain("[x] 任务1"); // 未点击的项不受影响

    // 取消勾选第一项（已完成 → 未完成）
    const first = taskItems(page).nth(0);
    await checkboxIn(first).click();
    await expect(checkboxIn(first)).toHaveAttribute("aria-checked", "false");
    await expect(first).toHaveAttribute("data-checked", "false");

    await page.keyboard.press(`${MOD}+s`);
    await expect.poll(async () => (await readMockContent(page, TODO_PATH)).includes("[ ] 任务1")).toBe(
      true,
    );
    written = await readMockContent(page, TODO_PATH);
    expect(written).toContain("[ ] 任务1");
    expect(written).toContain("[x] 任务2");

    // 关闭标签后从文件树重开：从已保存的 mock 磁盘重新解析，状态保持
    await page.locator(".tab-active .tab-close").click();
    await expect(page.locator(".tab")).toHaveCount(0);
    await openFile(page, "todo.md");
    const reopened = taskItems(page);
    await expect(reopened).toHaveCount(3);
    await expect(checkboxIn(reopened.nth(0))).toHaveAttribute("aria-checked", "false");
    await expect(checkboxIn(reopened.nth(1))).toHaveAttribute("aria-checked", "true");
    await expect(checkboxIn(reopened.nth(2))).toHaveAttribute("aria-checked", "false");
  });

  test("T3 键盘可达：Tab 聚焦复选框（焦点环可见），Space/Enter 切换", async ({ page }) => {
    // 从非列表正文（标题）按 Tab：焦点直接进入第一个任务复选框
    // （列表项内 Tab 归既有列表缩进 keymap，故从标题进入是稳定的键盘入口）
    await page.locator(".ProseMirror h1").click();
    await expect(page.locator(".ProseMirror")).toHaveClass(/ProseMirror-focused/);
    await page.keyboard.press("Tab");

    const focused = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      return { role: el?.getAttribute("role"), tag: el?.tagName, label: el?.getAttribute("aria-label") };
    });
    expect(focused).toEqual({ role: "checkbox", tag: "BUTTON", label: "任务1" });

    const first = checkboxIn(taskItems(page).nth(0));
    await expect(first).toBeFocused();
    const shadow = await first.evaluate((el) => getComputedStyle(el).boxShadow);
    expect(shadow, "键盘聚焦应有可见焦点环（--ring）").not.toBe("none");

    // Tab 前进到下一个复选框（任务2）
    await page.keyboard.press("Tab");
    const second = checkboxIn(taskItems(page).nth(1));
    await expect(second).toBeFocused();

    // Space 勾选任务2
    await page.keyboard.press("Space");
    await expect(second).toHaveAttribute("aria-checked", "true");
    await expect(taskItems(page).nth(1)).toHaveAttribute("data-checked", "true");

    // Enter 取消勾选任务2
    await page.keyboard.press("Enter");
    await expect(second).toHaveAttribute("aria-checked", "false");
    await expect(taskItems(page).nth(1)).toHaveAttribute("data-checked", "false");

    // 键盘事件没有被当成正文输入：文字保持原样，没有插入空格/换行
    await expect(taskItems(page).nth(0).locator(".task-item-body p")).toHaveText("任务1");
    await expect(taskItems(page).nth(1).locator(".task-item-body p")).toHaveText("任务2");
    await expect(taskItems(page)).toHaveCount(3);
  });

  test("T4 点击复选框不抢编辑器焦点与选区，可继续输入", async ({ page }) => {
    const second = taskItems(page).nth(1);
    const para = second.locator(".task-item-body p");
    await para.click();
    await expect(page.locator(".ProseMirror")).toHaveClass(/ProseMirror-focused/);

    const before = await page.evaluate(() => {
      const sel = window.getSelection();
      return {
        anchorOffset: sel?.anchorOffset ?? -1,
        activeClass: (document.activeElement as HTMLElement | null)?.className ?? "",
      };
    });
    expect(before.activeClass).toContain("ProseMirror");

    await checkboxIn(second).click();
    await expect(checkboxIn(second)).toHaveAttribute("aria-checked", "true");

    const after = await page.evaluate(() => {
      const sel = window.getSelection();
      return {
        anchorOffset: sel?.anchorOffset ?? -1,
        activeClass: (document.activeElement as HTMLElement | null)?.className ?? "",
        focused: document.querySelector(".ProseMirror")?.classList.contains("ProseMirror-focused") ?? false,
      };
    });
    // 焦点仍在编辑器、选区位置不变（复选框没有抢走焦点/光标）
    expect(after.activeClass).toContain("ProseMirror");
    expect(after.focused).toBe(true);
    expect(after.anchorOffset).toBe(before.anchorOffset);

    // 继续输入直接落在原光标处（说明 DOM 选区仍有效）
    await page.keyboard.type("!");
    await expect(para).toContainText("!");
  });

  test("T5 嵌套任务与有序任务列表同样可切换并正确写盘", async ({ page }) => {
    await seedMockContent(
      page,
      TODO_PATH,
      "- [ ] 父任务\n  - [x] 子任务\n\n1. [ ] 第一步\n2. [x] 第二步\n",
    );
    // 关闭已打开的 todo.md 再从文件树重开，读取新种子内容
    await page.locator(".tab-active .tab-close").click();
    await expect(page.locator(".tab")).toHaveCount(0);
    await openFile(page, "todo.md");

    const items = taskItems(page);
    await expect(items).toHaveCount(4);

    // 嵌套：子任务 li 位于父任务 li 内，复选框比父项更靠右（层级缩进可见）
    const parent = items.nth(0);
    const child = parent.locator("li.task-item");
    await expect(child).toHaveCount(1);
    const parentBox = await checkboxIn(parent).boundingBox();
    const childBox = await checkboxIn(child).boundingBox();
    expect(childBox!.x).toBeGreaterThan(parentBox!.x + 8);
    await expect(checkboxIn(child)).toHaveAttribute("aria-checked", "true");

    // 有序：序号列可见
    const ordered = page.locator('.ProseMirror li.task-item[data-list-type="ordered"]');
    await expect(ordered).toHaveCount(2);
    await expect(ordered.nth(0).locator(".task-item-ordinal")).toHaveText("1.");
    await expect(ordered.nth(1).locator(".task-item-ordinal")).toHaveText("2.");
    await expect(ordered.nth(0).locator(".task-item-ordinal")).toBeVisible();

    // 切换嵌套子项（原为勾选 → 取消）：父项不受影响
    await checkboxIn(child).click();
    await expect(checkboxIn(child)).toHaveAttribute("aria-checked", "false");
    await expect(checkboxIn(parent)).toHaveAttribute("aria-checked", "false");

    // 切换有序第一项（未完成 → 已完成）
    await checkboxIn(ordered.nth(0)).click();
    await expect(checkboxIn(ordered.nth(0))).toHaveAttribute("aria-checked", "true");

    await page.keyboard.press(`${MOD}+s`);
    await expect
      .poll(async () => (await readMockContent(page, TODO_PATH)).includes("[x] 第一步"))
      .toBe(true);
    const written = await readMockContent(page, TODO_PATH);
    expect(written).toContain("[ ] 父任务");
    expect(written).toContain("[ ] 子任务");
    expect(written).toContain("[x] 第一步");
    expect(written).toContain("[x] 第二步");
    // 有序列表编号保留
    expect(written).toMatch(/\n\s*1\.\s*\[x\]\s*第一步/);
  });
});

test.describe("新建任务项（#496 输入规则升级）", () => {
  test("T7 输入 `- [ ] ` 把普通列表项升级为可切换的任务项", async ({ page }) => {
    await openMockWorkspace(page);
    await openFile(page, "readme.md");
    // 新建草稿
    await page.keyboard.press(`${MOD}+n`);
    await expect(page.locator(".ProseMirror p")).toBeVisible({ timeout: 5_000 });
    await page.locator(".ProseMirror p").first().click();

    // 先建普通无序列表：此时是默认列表项渲染，不应出现复选框
    await page.keyboard.type("- ");
    await expect(page.locator(".ProseMirror li")).toHaveCount(1);
    await expect(page.locator('.ProseMirror button[role="checkbox"]')).toHaveCount(0);

    // 输入 GFM 任务标记：普通列表项升级为任务项 NodeView
    await page.keyboard.type("[ ] ");
    const checkbox = page.locator('.ProseMirror button[role="checkbox"]');
    await expect(checkbox).toHaveCount(1);
    await expect(checkbox).toHaveAttribute("aria-checked", "false");
    await expect(checkbox).toHaveAttribute("aria-label", "任务项");

    // 继续输入正文：aria-label 随文本更新
    await page.keyboard.type("新任务");
    await expect(checkbox).toHaveAttribute("aria-label", "新任务");

    // 升级后的任务项同样可点击切换
    await checkbox.click();
    await expect(checkbox).toHaveAttribute("aria-checked", "true");
  });
});

test.describe("普通列表不受影响（#496）", () => {
  test("T6 普通列表项没有复选框，也未被标记为任务项", async ({ page }) => {
    await openMockWorkspace(page);
    await openFile(page, "readme.md");

    const items = page.locator(".ProseMirror li");
    await expect(items).toHaveCount(2);
    await expect(page.locator('.ProseMirror [role="checkbox"]')).toHaveCount(0);
    await expect(page.locator('.ProseMirror li[data-item-type="task"]')).toHaveCount(0);
    await expect(items.nth(0)).toContainText("桌面端会调用真实文件系统");
  });
});
