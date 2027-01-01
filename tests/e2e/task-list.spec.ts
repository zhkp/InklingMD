// E2E：任务列表复选框、键盘交互与布局（issue #496 + 两轮评审修订）
//
// 验收场景（真实 Chromium）：
// - T1–T4：可访问复选框渲染、点击切换落盘、关闭重开保持、Tab + Space/Enter、点击不抢焦点选区；
// - T5/T6：嵌套/有序任务切换落盘；普通列表不受影响；
// - T7：输入 `- [ ] ` 把普通列表项升级为任务项；
// - T8/T9/T14：Enter 切分任务项（末尾 / 段中 / 段首，含已勾选与有序）——真正新建的项必须
//   未勾选、原项文字与勾选不变、有序序号连续重排；
// - T10/T11：混合有序列表序号连续（::before 取 data-label 的渲染值）+ 序号/复选框/正文三列
//   稳定、任务与普通项正文左缘一致、静态导出 DOM 同列；混合无序圆点与复选框同列；
// - T12：10+ 项与 100.+ / 1000.+（start≥1000 短列表）序号不溢出/不换行；引用块与表格单元格内不越出容器；
// - T13：禁用态没有强调色 hover；
// - T15：剪贴板富文本（无应用 CSS）中静态复选框与正文首行同行、单段任务项高度接近单行。
//
// mock 侧写盘落在 MOCK_FILE_CONTENT（fs.ts 浏览器分支），通过 Vite dev
// 模块导入读取同一实例（同 eol-crlf-preserve.spec.ts 的注入口径）。

import { readFileSync } from "node:fs";
import { test, expect, type Locator, type Page } from "@playwright/test";
import { MOD, openFile, openMockWorkspace } from "./helpers";

const TODO_PATH = "/mock-workspace/notes/todo.md";
const IS_MAC = process.platform === "darwin";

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

/** T5 起多个用例需要把 todo.md 换成新 fixture：关闭当前 tab 后从文件树重开 */
async function reopenTodoWith(page: Page, content: string): Promise<void> {
  await seedMockContent(page, TODO_PATH, content);
  if ((await page.locator(".tab").count()) > 0) {
    await page.locator(".tab-active .tab-close").click();
    await expect(page.locator(".tab")).toHaveCount(0);
  }
  await openFile(page, "todo.md");
}

const taskItems = (page: Page) => page.locator('.ProseMirror li[data-item-type="task"]');
/** 取「本任务项自己的」复选框（嵌套子项的按钮在父 li 内，须限定直接子级） */
const checkboxIn = (scope: Locator) => scope.locator(':scope > .task-item-row > button[role="checkbox"]');
/** 取「本任务项自己的」复选框视觉方框（单条 :scope 选择器，避免在 :scope 之后继续链式解析） */
const boxIn = (scope: Locator) =>
  scope.locator(':scope > .task-item-row > button[role="checkbox"] > .task-checkbox-box');

/**
 * 读取有序列表 li 上浏览器解析后的序号文本：`::before { content: attr(data-label) }` 的
 * 计算值（Chrome 会把 attr() 解析成带引号的字符串，如 `"1."`；非这类列表为 "none"）。
 * 有序任务列表的序号列由 li::before + data-label（Milkdown syncListOrderPlugin 对全部
 * 有序 li 连续维护）承担，据此可验证「混合列表序号连续不重启」。
 */
async function ordinalTexts(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    Array.from(document.querySelectorAll<HTMLElement>(".ProseMirror ol > li")).map((li) => {
      const content = getComputedStyle(li, "::before").content;
      if (content === "none" || content === "normal" || content === "") return "";
      return content.replace(/^"|"$/g, "");
    }),
  );
}

/**
 * 等待 DOM 选区落到指定字符偏移，并等 ProseMirror 的 state.selection 追上：
 * 方向键 / Home / End 走浏览器原生选区变化，PM 在 selectionchange 后异步（flushSoon ~20ms）
 * 才把 DOM 选区读回 state；只等 DOM 到位就按 Enter 会在慢机上切在旧位置（Linux CI 实测）。
 */
async function caretOffset(page: Page, expected: number): Promise<void> {
  await expect
    .poll(() => page.evaluate(() => window.getSelection()?.anchorOffset ?? -1), {
      timeout: 5_000,
    })
    .toBe(expected);
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() =>
          requestAnimationFrame(() => setTimeout(resolve, 120)),
        );
      }),
  );
}

/** 页面内读取 --accent 的解析后 rgb 值（避免在测试里硬编码颜色） */
async function accentRgb(page: Page): Promise<string> {
  return page.evaluate(() => {
    const probe = document.createElement("span");
    probe.style.color = "var(--accent)";
    document.body.appendChild(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    return color;
  });
}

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
    const doneColor = await doneText.evaluate((el) => getComputedStyle(el).color);
    const todoColor = await todoText.evaluate((el) => getComputedStyle(el).color);
    expect(doneColor).not.toBe(todoColor);
  });

  test("T2 点击切换 → Ctrl+S 落盘 → 关闭标签重开保持", async ({ page }) => {
    const second = taskItems(page).nth(1);
    await checkboxIn(second).click();
    await expect(checkboxIn(second)).toHaveAttribute("aria-checked", "true");
    await expect(second).toHaveAttribute("data-checked", "true");

    await page.keyboard.press(`${MOD}+s`);
    await expect.poll(() => readMockContent(page, TODO_PATH)).toContain("[x] 任务2");
    let written = await readMockContent(page, TODO_PATH);
    expect(written).not.toContain("[ ] 任务2");
    expect(written).toContain("[x] 任务1");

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

    await page.keyboard.press("Tab");
    const second = checkboxIn(taskItems(page).nth(1));
    await expect(second).toBeFocused();

    await page.keyboard.press("Space");
    await expect(second).toHaveAttribute("aria-checked", "true");
    await expect(taskItems(page).nth(1)).toHaveAttribute("data-checked", "true");

    await page.keyboard.press("Enter");
    await expect(second).toHaveAttribute("aria-checked", "false");
    await expect(taskItems(page).nth(1)).toHaveAttribute("data-checked", "false");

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
    expect(after.activeClass).toContain("ProseMirror");
    expect(after.focused).toBe(true);
    expect(after.anchorOffset).toBe(before.anchorOffset);

    await page.keyboard.type("!");
    await expect(para).toContainText("!");
  });

  test("T5 嵌套任务与有序任务列表同样可切换并正确写盘（序号/复选框/正文三列）", async ({ page }) => {
    await reopenTodoWith(page, "- [ ] 父任务\n  - [x] 子任务\n\n1. [ ] 第一步\n2. [x] 第二步\n");

    const items = taskItems(page);
    await expect(items).toHaveCount(4);

    // 嵌套：子任务 li 位于父任务 li 内，复选框比父项更靠右（层级缩进可见）
    const parent = items.nth(0);
    const child = parent.locator("li.task-item");
    await expect(child).toHaveCount(1);
    const parentBox = await boxIn(parent).boundingBox();
    const childBox = await boxIn(child).boundingBox();
    expect(childBox!.x).toBeGreaterThan(parentBox!.x + 24);
    await expect(checkboxIn(child)).toHaveAttribute("aria-checked", "true");

    // 有序任务项：DOM 无序号元素；li 保持 list-item，UA marker 隐藏、序号由 ::before 取
    // data-label 画在 gutter 左列（1./2.），复选框与正文两列稳定
    const ordered = page.locator('.ProseMirror li.task-item[data-list-type="ordered"]');
    await expect(ordered).toHaveCount(2);
    await expect(page.locator(".ProseMirror .task-item-ordinal")).toHaveCount(0);
    const orderedStyles = await ordered.evaluateAll((els) =>
      els.map((el) => {
        const cs = getComputedStyle(el);
        return { display: cs.display, listStyleType: cs.listStyleType };
      }),
    );
    expect(orderedStyles).toEqual([
      { display: "list-item", listStyleType: "none" },
      { display: "list-item", listStyleType: "none" },
    ]);
    expect(await ordinalTexts(page)).toEqual(["1.", "2."]);

    await checkboxIn(child).click();
    await expect(checkboxIn(child)).toHaveAttribute("aria-checked", "false");
    await expect(checkboxIn(parent)).toHaveAttribute("aria-checked", "false");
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
    expect(written).toMatch(/\n\s*1\.\s*\[x\]\s*第一步/);
  });

  test("T6 普通列表项没有复选框，也未被标记为任务项", async ({ page }) => {
    await openFile(page, "readme.md");

    const items = page.locator(".ProseMirror li");
    await expect(items).toHaveCount(2);
    await expect(page.locator('.ProseMirror [role="checkbox"]')).toHaveCount(0);
    await expect(page.locator('.ProseMirror li[data-item-type="task"]')).toHaveCount(0);
    await expect(items.nth(0)).toContainText("桌面端会调用真实文件系统");
  });
});

test.describe("新建任务项（#496 输入规则升级）", () => {
  test("T7 输入 `- [ ] ` 把普通列表项升级为可切换的任务项", async ({ page }) => {
    await openMockWorkspace(page);
    await openFile(page, "readme.md");
    await page.keyboard.press(`${MOD}+n`);
    await expect(page.locator(".ProseMirror p")).toBeVisible({ timeout: 5_000 });
    await page.locator(".ProseMirror p").first().click();

    await page.keyboard.type("- ");
    await expect(page.locator(".ProseMirror li")).toHaveCount(1);
    await expect(page.locator('.ProseMirror button[role="checkbox"]')).toHaveCount(0);

    await page.keyboard.type("[ ] ");
    const checkbox = page.locator('.ProseMirror button[role="checkbox"]');
    await expect(checkbox).toHaveCount(1);
    await expect(checkbox).toHaveAttribute("aria-checked", "false");
    await expect(checkbox).toHaveAttribute("aria-label", "任务项");

    await page.keyboard.type("新任务");
    await expect(checkbox).toHaveAttribute("aria-label", "新任务");

    await checkbox.click();
    await expect(checkbox).toHaveAttribute("aria-checked", "true");
  });
});

test.describe("Enter 切分任务项（#496 评审 1）", () => {
  test.beforeEach(async ({ page }) => {
    await openMockWorkspace(page);
    await openFile(page, "todo.md");
  });

  test("T8 已完成项末尾按 Enter：新项未勾选，原项保持已完成，Ctrl+S 落盘 [ ]", async ({ page }) => {
    // 光标放到已勾选的「任务1」末尾：以 DOM 选区偏移为准（避免固定按键次数在负载下丢键）
    await taskItems(page).nth(0).locator(".task-item-body p").click();
    await page.keyboard.press(IS_MAC ? "Meta+ArrowRight" : "End");
    await caretOffset(page, 3); // 「任务1」= 3 个字符
    await page.keyboard.press("Enter");

    const items = taskItems(page);
    await expect(items).toHaveCount(4);
    // 顺序：任务1（已完成）→ 新项（未勾选）→ 任务2 → 任务3
    await expect(checkboxIn(items.nth(0))).toHaveAttribute("aria-checked", "true");
    await expect(checkboxIn(items.nth(1))).toHaveAttribute("aria-checked", "false");
    await expect(items.nth(1)).toHaveAttribute("data-checked", "false");
    await expect(checkboxIn(items.nth(2))).toHaveAttribute("aria-checked", "false");

    // 继续输入正文（新项为空，aria-label 先回退「任务项」）
    await expect(checkboxIn(items.nth(1))).toHaveAttribute("aria-label", "任务项");
    await page.keyboard.type("新待办");
    await expect(checkboxIn(items.nth(1))).toHaveAttribute("aria-label", "新待办");

    await page.keyboard.press(`${MOD}+s`);
    await expect.poll(() => readMockContent(page, TODO_PATH)).toContain("[ ] 新待办");
    const written = await readMockContent(page, TODO_PATH);
    expect(written).toContain("[x] 任务1");
    expect(written).not.toContain("[x] 新待办");
  });

  test("T9 光标在已完成项中间按 Enter：前段保持已完成，后段（新项）未勾选并落盘", async ({ page }) => {
    // 「任务1」：光标移到开头后逐字符右移 → 「任务|1」（每步以 DOM 选区偏移确认）
    await taskItems(page).nth(0).locator(".task-item-body p").click();
    await page.keyboard.press(IS_MAC ? "Meta+ArrowLeft" : "Home");
    await caretOffset(page, 0);
    for (let target = 1; target <= 2; target++) {
      await page.keyboard.press("ArrowRight");
      await caretOffset(page, target);
    }
    await page.keyboard.press("Enter");

    const items = taskItems(page);
    await expect(items).toHaveCount(4);
    await expect(checkboxIn(items.nth(0))).toHaveAttribute("aria-checked", "true");
    await expect(items.nth(0).locator(".task-item-body p")).toHaveText("任务");
    await expect(checkboxIn(items.nth(1))).toHaveAttribute("aria-checked", "false");
    await expect(items.nth(1).locator(".task-item-body p")).toHaveText("1");
    await expect(checkboxIn(items.nth(2))).toHaveAttribute("aria-checked", "false");

    await page.keyboard.press(`${MOD}+s`);
    await expect.poll(() => readMockContent(page, TODO_PATH)).toContain("[ ] 1");
    const written = await readMockContent(page, TODO_PATH);
    expect(written).toContain("[x] 任务");
    // 原项「任务1」已被切成两项：不再存在完整行
    expect(written).not.toContain("[x] 任务1");
  });

  test("T14 段首按 Enter（已勾选 + 有序）：只在原项上方新建未勾选空项，原项保持 [x]，有序序号连续重排", async ({
    page,
  }) => {
    await reopenTodoWith(page, "- [x] 任务一\n- [ ] 任务二\n\n1. [x] 第一项\n2. [ ] 第二项\n");

    // 第一步：已勾选「任务一」段首 Enter → 上方新建未勾选空项，原项文字与勾选不变
    await taskItems(page).nth(0).locator(".task-item-body p").click();
    await page.keyboard.press(IS_MAC ? "Meta+ArrowLeft" : "Home");
    await caretOffset(page, 0);
    await page.keyboard.press("Enter");

    // 第二步：有序已勾选「第一项」段首 Enter → 同上，序号连续重排
    await page.locator(".task-item-body p", { hasText: "第一项" }).click();
    await page.keyboard.press(IS_MAC ? "Meta+ArrowLeft" : "Home");
    await caretOffset(page, 0);
    await page.keyboard.press("Enter");

    const items = taskItems(page);
    await expect(items).toHaveCount(6);
    // 顺序：新空项(未勾选) → 任务一(保持 [x]) → 任务二 → 有序新空项(未勾选) → 第一项(保持 [x]) → 第二项
    await expect(items.nth(0)).toHaveAttribute("data-checked", "false");
    await expect(items.nth(0).locator(".task-item-body p")).toHaveText("");
    await expect(checkboxIn(items.nth(1))).toHaveAttribute("aria-checked", "true");
    await expect(items.nth(1).locator(".task-item-body p")).toHaveText("任务一");
    await expect(checkboxIn(items.nth(2))).toHaveAttribute("aria-checked", "false");
    await expect(items.nth(2).locator(".task-item-body p")).toHaveText("任务二");
    await expect(items.nth(3)).toHaveAttribute("data-checked", "false");
    await expect(items.nth(3).locator(".task-item-body p")).toHaveText("");
    await expect(checkboxIn(items.nth(4))).toHaveAttribute("aria-checked", "true");
    await expect(items.nth(4).locator(".task-item-body p")).toHaveText("第一项");
    await expect(checkboxIn(items.nth(5))).toHaveAttribute("aria-checked", "false");
    await expect(items.nth(5).locator(".task-item-body p")).toHaveText("第二项");

    // 有序列表序号连续重排 1./2./3.（::before 渲染 + data-label 双口径）
    expect(await ordinalTexts(page)).toEqual(["1.", "2.", "3."]);
    const orderedLabels = await page
      .locator('.ProseMirror li.task-item[data-list-type="ordered"]')
      .evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.label));
    expect(orderedLabels).toEqual(["1.", "2.", "3."]);

    // Ctrl+S 落盘：两个新空项都是未勾选（[ ]），原项保持 [x]，有序序号连续
    await page.keyboard.press(`${MOD}+s`);
    await expect
      .poll(async () => (await readMockContent(page, TODO_PATH)).includes("[x] 任务一"))
      .toBe(true);
    const written = await readMockContent(page, TODO_PATH);
    expect(written).toContain("[x] 任务一");
    expect(written).toContain("[x] 第一项");
    // #497：列表沿用原文 bullet 标记（fixture 为 `-`），不再被统一成 `*`
    expect(written).toMatch(/^- \[ \]/m); // 顶部新空项未勾选
    expect(written).toMatch(/^1\. \[ \]/m); // 有序新空项未勾选
    expect(written).toMatch(/^2\. \[x\] 第一项/m);
    expect(written).not.toMatch(/^1\. \[x\] 第一项/m);
    expect(written).not.toMatch(/^- \[x\] <br/m);
  });
});

test.describe("混合列表布局（#496 评审 3/4）", () => {
  test("T10 混合有序列表：序号连续 1.–4.；序号/复选框/正文三列稳定，任务与普通项正文左缘一致；静态导出 DOM 同样对齐", async ({
    page,
  }) => {
    await openMockWorkspace(page);
    await openFile(page, "todo.md");
    await reopenTodoWith(
      page,
      "1. [ ] 任务一\n2. 普通第二项\n3. [x] 任务三\n4. 普通第四项\n\n分隔段落。\n\n1. 普通参照一\n2. 普通参照二\n",
    );

    // 所有 li 都是 list-item；含任务项的有序列表隐藏 UA marker，序号由 ::before 取
    // data-label 画在 gutter 左列（混合列表 1./2./3./4. 连续）；普通参照列表保持 UA marker
    const info = await page.evaluate(() =>
      Array.from(document.querySelectorAll<HTMLElement>(".ProseMirror ol > li")).map((li) => {
        const cs = getComputedStyle(li);
        return {
          cls: li.classList.contains("task-item"),
          display: cs.display,
          listStyleType: cs.listStyleType,
          label: li.dataset.label,
        };
      }),
    );
    expect(info).toEqual([
      { cls: true, display: "list-item", listStyleType: "none", label: "1." },
      { cls: false, display: "list-item", listStyleType: "none", label: "2." },
      { cls: true, display: "list-item", listStyleType: "none", label: "3." },
      { cls: false, display: "list-item", listStyleType: "none", label: "4." },
      // 普通参照列表（无任务项）：UA 序号保留
      { cls: false, display: "list-item", listStyleType: "decimal", label: "1." },
      { cls: false, display: "list-item", listStyleType: "decimal", label: "2." },
    ]);

    // 渲染序号：::before 计算值（attr(data-label) 解析后）1./2./3./4. 连续
    const ordinals = await ordinalTexts(page);
    expect(ordinals.slice(0, 4)).toEqual(["1.", "2.", "3.", "4."]);

    // 几何（评审 2）：
    // - 同一有序列表内任务项与普通项正文左缘一致，且 = 列表内容左缘（无额外缩进）；
    // - 相对普通有序列表参照列，正文差值只 = gutter 差（三列预算），不再是 51.2px 漂移；
    // - 任务行：复选框在 gutter 内（序号列与正文之间），方框→正文 8px；普通行无复选框。
    const geo = await page.evaluate(() => {
      const fmt = (n: number) => +n.toFixed(2);
      const ols = Array.from(document.querySelectorAll<HTMLElement>(".ProseMirror ol"));
      const measure = (list: HTMLElement) => {
        const cs = getComputedStyle(list);
        const rect = list.getBoundingClientRect();
        const items = Array.from(list.querySelectorAll<HTMLElement>(":scope > li"));
        return {
          gutter: fmt(parseFloat(cs.paddingLeft)),
          contentLeft: fmt(rect.left + parseFloat(cs.paddingLeft)),
          rows: items.map((li) => {
            const p = li.querySelector<HTMLElement>(".task-item-body > p, :scope > p")!;
            const range = document.createRange();
            range.selectNodeContents(p);
            const textLeft = range.getClientRects()[0].left;
            const btn = li.querySelector<HTMLElement>(".task-checkbox");
            const box = btn?.querySelector<HTMLElement>(".task-checkbox-box") ?? null;
            const liLeft = li.getBoundingClientRect().left;
            const before = getComputedStyle(li, "::before");
            return {
              cls: li.classList.contains("task-item") ? "task" : "plain",
              textLeft: fmt(textLeft),
              liLeft: fmt(liLeft),
              boxLeft: box ? fmt(box.getBoundingClientRect().left) : null,
              boxRight: box ? fmt(box.getBoundingClientRect().right) : null,
              hotLeft: btn ? fmt(btn.getBoundingClientRect().left) : null,
              ordinalColRight: fmt(liLeft + parseFloat(before.left) + parseFloat(before.width)),
            };
          }),
        };
      };
      return { mixed: measure(ols[0]), plainRef: measure(ols[1]) };
    });

    // 同一有序列表：任务项与普通项正文左缘一致，并都等于列表内容左缘
    for (const row of geo.mixed.rows) {
      expect(row.textLeft).toBeCloseTo(geo.mixed.contentLeft, 1);
    }
    expect(geo.mixed.rows[0].textLeft).toBeCloseTo(geo.mixed.rows[1].textLeft, 1);

    // 普通有序列表参照：参照列正文同样在自身内容左缘；两者差值只 = gutter 差（三列预算）
    expect(geo.plainRef.rows[0].textLeft).toBeCloseTo(geo.plainRef.contentLeft, 1);
    const drift = geo.mixed.rows[0].textLeft - geo.plainRef.rows[0].textLeft;
    expect(drift).toBeCloseTo(geo.mixed.gutter - geo.plainRef.gutter, 1);
    expect(drift).toBeLessThan(51.2); // 回归护栏：旧实现多缩进 32px → 合计 51.2px 漂移

    // 任务行：复选框在 gutter 内（序号列与正文之间），方框→正文恰 8px、序号列→复选框热区 4px
    for (const row of geo.mixed.rows) {
      if (row.cls === "task") {
        expect(row.boxLeft!).toBeLessThan(row.liLeft);
        expect(row.liLeft - (row.boxRight as number)).toBeCloseTo(8, 0);
        expect(row.hotLeft! - row.ordinalColRight).toBeGreaterThanOrEqual(4);
      } else {
        expect(row.boxLeft).toBeNull();
      }
    }

    // 导出静态化 DOM（HTML/PDF/PNG 同 CSS；富文本无 CSS）：把任务行里的 button 换成
    // exportSnapshot 产出的 span.task-checkbox-static 后，三列几何与编辑器一致
    const staticAlign = await page.evaluate(() => {
      const ol = document.querySelector<HTMLElement>(".ProseMirror ol")!;
      const taskLi = ol.querySelector<HTMLElement>("li.task-item")!;
      const plainLi = ol.querySelector<HTMLElement>("li:not(.task-item)")!;
      const cloneTask = taskLi.cloneNode(true) as HTMLElement;
      const btn = cloneTask.querySelector<HTMLElement>("button.task-checkbox")!;
      const marker = document.createElement("span");
      marker.className = "task-checkbox task-checkbox-static";
      marker.setAttribute("role", "img");
      marker.setAttribute("aria-label", "未完成");
      btn.replaceWith(marker);
      const host = document.createElement("div");
      host.className = "ProseMirror probe-static-fixture";
      const fixtureOl = document.createElement("ol");
      fixtureOl.append(cloneTask, plainLi.cloneNode(true));
      host.append(fixtureOl);
      document.querySelector(".editor-scroll .milkdown")!.appendChild(host);
      const pLeft = (li: Element) => {
        const p = li.querySelector("p")!;
        const range = document.createRange();
        range.selectNodeContents(p);
        return range.getClientRects()[0].left;
      };
      const out = {
        taskTextLeft: pLeft(cloneTask),
        plainTextLeft: pLeft(fixtureOl.querySelector("li:not(.task-item)")!),
        olContentLeft:
          fixtureOl.getBoundingClientRect().left + parseFloat(getComputedStyle(fixtureOl).paddingLeft),
        markerLeft: marker.getBoundingClientRect().left,
        markerWidth: marker.getBoundingClientRect().width,
      };
      host.remove();
      return out;
    });
    expect(staticAlign.taskTextLeft).toBeCloseTo(staticAlign.plainTextLeft, 1);
    expect(staticAlign.taskTextLeft).toBeCloseTo(staticAlign.olContentLeft, 1);
    expect(staticAlign.markerWidth).toBeCloseTo(24, 0);
    expect(staticAlign.markerLeft).toBeLessThan(staticAlign.taskTextLeft - 8);
  });

  test("T11 混合无序列表：普通圆点与复选框同一视觉列，正文左缘对齐，复选框→正文 ≥ 8px", async ({
    page,
  }) => {
    await openMockWorkspace(page);
    await openFile(page, "todo.md");
    await reopenTodoWith(page, "- 普通一\n- [ ] 任务二\n- 普通三\n- [x] 任务四\n");

    const geo = await page.evaluate(() => {
      const fmt = (n: number) => +n.toFixed(2);
      const ul = document.querySelector<HTMLElement>(".ProseMirror > ul")!;
      const items = Array.from(ul.querySelectorAll<HTMLElement>(":scope > li"));
      return items.map((li) => {
        const r = li.getBoundingClientRect();
        const p = li.querySelector<HTMLElement>(".task-item-body > p, :scope > p")!;
        const range = document.createRange();
        range.selectNodeContents(p);
        const textLeft = range.getClientRects()[0].left;
        const box = li.querySelector<HTMLElement>(".task-checkbox-box");
        if (box) {
          const b = box.getBoundingClientRect();
          return {
            kind: "task",
            textLeft: fmt(textLeft),
            centerX: fmt((b.left + b.right) / 2),
            boxRight: fmt(b.right),
          };
        }
        const dot = getComputedStyle(li, "::before");
        const width = parseFloat(dot.width);
        const left = parseFloat(dot.left);
        return {
          kind: "plain",
          textLeft: fmt(textLeft),
          centerX: fmt(r.left + left + width / 2),
          boxRight: null as number | null,
          dotBg: dot.backgroundColor,
          dotWidth: fmt(width),
        };
      });
    });
    expect(geo.map((g) => g.kind)).toEqual(["plain", "task", "plain", "task"]);

    // 两列同轴：普通圆点中心 == 任务复选框中心
    const centers = geo.map((g) => g.centerX);
    for (const c of centers) expect(c).toBeCloseTo(centers[0], 0);
    expect(new Set(centers).size).toBe(1);

    // 正文左缘对齐（普通项与任务项文本起点一致）
    expect(geo[1].textLeft).toBeCloseTo(geo[0].textLeft, 1);
    expect(geo[3].textLeft).toBeCloseTo(geo[2].textLeft, 1);

    // 复选框视觉方框右缘 → 正文左缘 ≥ 8px
    for (const g of geo) {
      if (g.kind !== "task") continue;
      expect(g.textLeft - (g.boxRight as number)).toBeGreaterThanOrEqual(8);
    }
  });

  test("T12 10+ 项与 100.+ / 1000.+ 有序任务：序号不溢出、不换行；引用块与表格单元格内不越出容器", async ({
    page,
  }) => {
    await openMockWorkspace(page);
    await openFile(page, "todo.md");
    const dozen = Array.from({ length: 12 }, (_, i) => `${i + 1}. [ ] 第${i + 1}项`).join("\n");
    await reopenTodoWith(
      page,
      [
        dozen,
        "",
        // 段落分隔：让后面的 100. / 1000. 各自另起一个不同 start 的有序列表
        "分隔段落。",
        "",
        "100. [ ] 第一百项",
        "101. [x] 第一百零一项",
        "",
        "分隔段落二。",
        "",
        "1000. [ ] 千位项",
        "1001. [x] 千位第二项",
        "",
        "> - [ ] 引用里的任务",
        "> 1. [x] 引用有序任务",
        "",
      ].join("\n"),
    );

    // 1) 12 项 + 100./101. + 1000./1001. + 引用块有序任务：渲染序号（::before 计算值）全部正确
    const ordinals = await ordinalTexts(page);
    expect(ordinals.slice(0, 12)).toEqual(Array.from({ length: 12 }, (_, i) => `${i + 1}.`));
    expect(ordinals).toContain("100.");
    expect(ordinals).toContain("101.");
    expect(ordinals).toContain("1000.");
    expect(ordinals).toContain("1001.");
    const heights = await page.evaluate(() =>
      Array.from(document.querySelectorAll<HTMLElement>(".ProseMirror ol > li")).map((li) => {
        const cs = getComputedStyle(li);
        const lineHeight = parseFloat(cs.lineHeight);
        return { h: li.getBoundingClientRect().height, lineHeight };
      }),
    );
    for (const { h, lineHeight } of heights) {
      expect(h).toBeLessThan(lineHeight * 2);
    }

    // 2) 100.（3 位）与 1000.（4 位，start=1000 的 2 项短列表）序号列都容纳得下：
    //    真实渲染宽度（span + ::before 同字体设置，含 tabular-nums）≤ 序号列宽；
    //    序号不溢出、不换行、不与复选框重叠；复选框在序号列与正文之间、方框→正文 8px
    const fit = await page.evaluate(() => {
      const targets = ["100.", "1000."];
      return targets.map((label) => {
        const li = Array.from(document.querySelectorAll<HTMLElement>(".ProseMirror ol > li")).find(
          (el) => el.dataset.label === label,
        )!;
        const before = getComputedStyle(li, "::before");
        const ol = li.closest("ol")!;
        const colWidth = parseFloat(before.width);
        const liLeft = li.getBoundingClientRect().left;
        const colLeft = liLeft + parseFloat(before.left);
        // 用真实 span 量渲染宽度：canvas 不会带上 ::before 的 tabular-nums（Windows 实测
        // 比例数字 27.3px vs tabular 29.9px；Linux fallback 字体更宽约 31.8px）
        const probe = document.createElement("span");
        probe.textContent = label;
        probe.style.cssText = `position:absolute;visibility:hidden;white-space:nowrap;font-size:${before.fontSize};font-family:${before.fontFamily};font-variant-numeric:${before.fontVariantNumeric};letter-spacing:${before.letterSpacing};`;
        li.appendChild(probe);
        const markerWidth = probe.getBoundingClientRect().width;
        probe.remove();
        const box = li.querySelector<HTMLElement>(".task-checkbox-box")!.getBoundingClientRect();
        return {
          label,
          markerWidth,
          colWidth,
          colLeft,
          liLeft,
          olLeft: ol.getBoundingClientRect().left,
          digits: ol.getAttribute("data-ordinal-digits"),
          boxLeft: box.left,
          boxRight: box.right,
          boxWidth: box.width,
          content: before.content,
          display: getComputedStyle(li).display,
        };
      });
    });
    for (const item of fit) {
      expect(item.display).toBe("list-item");
      expect(item.content).toBe(`"${item.label}"`);
      expect(item.markerWidth, `${item.label} 宽度 ≤ 序号列`).toBeLessThanOrEqual(item.colWidth);
      // 序号列在列表盒内（gutter 左列），复选框在序号列与正文之间，不重叠
      expect(item.colLeft).toBeGreaterThanOrEqual(item.olLeft - 0.5);
      expect(item.colLeft + item.colWidth).toBeLessThanOrEqual(item.boxLeft);
      expect(item.liLeft - item.boxRight).toBeCloseTo(8, 0);
      expect(item.boxWidth).toBeCloseTo(18, 0);
    }
    // 序号列宽档位按「实际最大序号位数」写：12 项→2 位；start=100→3 位；start=1000→4 位；
    // 引用块里的 1 项有序任务列表→1 位（Codex P2：start≥1000 的短列表也曾被给 3 位档）
    expect(fit[0].digits).toBe("3");
    expect(fit[1].digits).toBe("4");
    const digitTiers = await page.evaluate(() => {
      const pick = (needle: string) => {
        const ol = Array.from(document.querySelectorAll<HTMLElement>(".ProseMirror ol")).find(
          (el) => el.textContent?.includes(needle),
        );
        if (!ol) throw new Error(`未找到包含「${needle}」的 ol`);
        return ol.getAttribute("data-ordinal-digits");
      };
      return {
        twelve: pick("第12项"),
        from100: pick("第一百零一项"),
        from1000: pick("千位第二项"),
        quoted: pick("引用有序任务"),
      };
    });
    expect(digitTiers).toEqual({ twelve: "2", from100: "3", from1000: "4", quoted: "1" });

    // 3) 引用块：任务行只到列表自身 gutter，不侵入引用内边距、不贴引用竖线；
    //    引用里的有序任务正文 = 引用内列表内容左缘（与同列表普通项/普通有序列表同列）
    const quote = await page.evaluate(() => {
      const q = document.querySelector<HTMLElement>(".ProseMirror blockquote")!;
      const qcs = getComputedStyle(q);
      const qRect = q.getBoundingClientRect();
      const contentLeft = qRect.left + parseFloat(qcs.borderLeftWidth) + parseFloat(qcs.paddingLeft);
      const ol = q.querySelector<HTMLElement>("ol");
      const olContentLeft = ol
        ? ol.getBoundingClientRect().left + parseFloat(getComputedStyle(ol).paddingLeft)
        : null;
      const rows = Array.from(q.querySelectorAll<HTMLElement>("li.task-item")).map((li) => {
        const row = li.querySelector<HTMLElement>(":scope > .task-item-row")!;
        const box = li.querySelector<HTMLElement>(".task-checkbox-box")!.getBoundingClientRect();
        const p = li.querySelector<HTMLElement>(".task-item-body p")!;
        const range = document.createRange();
        range.selectNodeContents(p);
        return {
          rowLeft: row.getBoundingClientRect().left,
          boxLeft: box.left,
          liLeft: li.getBoundingClientRect().left,
          textLeft: range.getClientRects()[0].left,
          isOrdered: li.closest("ol") !== null,
        };
      });
      return {
        contentLeft,
        borderLeft: parseFloat(qcs.borderLeftWidth),
        paddingLeft: parseFloat(qcs.paddingLeft),
        olContentLeft,
        rows,
      };
    });
    expect(quote.rows).toHaveLength(2);
    expect(quote.borderLeft).toBeGreaterThanOrEqual(2);
    expect(quote.paddingLeft).toBeGreaterThanOrEqual(19);
    for (const row of quote.rows) {
      expect(row.rowLeft).toBeGreaterThanOrEqual(quote.contentLeft - 0.5);
      expect(row.boxLeft).toBeGreaterThanOrEqual(quote.contentLeft);
      expect(row.liLeft).toBeGreaterThanOrEqual(quote.contentLeft - 0.5);
      if (row.isOrdered) {
        expect(row.textLeft).toBeCloseTo(quote.olContentLeft as number, 1);
      }
    }

    // 4) 表格单元格内放同样的有序任务列表 DOM（Milkdown table_cell 只允许 paragraph，
    //    这里验证 CSS 契约）：序号列 / 行 / 复选框都不越出单元格内容区
    const table = await page.evaluate(() => {
      const taskHtml = document.querySelector<HTMLElement>(".ProseMirror li.task-item")!.outerHTML;
      const fixture = document.createElement("div");
      fixture.className = "ProseMirror probe-table-fixture";
      fixture.innerHTML = `<table><tbody><tr><td><ol>${taskHtml}</ol></td></tr></tbody></table>`;
      document.querySelector(".editor-scroll .milkdown")!.appendChild(fixture);
      const td = fixture.querySelector<HTMLElement>("td")!;
      const tdcs = getComputedStyle(td);
      const tdRect = td.getBoundingClientRect();
      const contentLeft = tdRect.left + parseFloat(tdcs.borderLeftWidth) + parseFloat(tdcs.paddingLeft);
      const ol = fixture.querySelector<HTMLElement>("ol")!;
      const li = fixture.querySelector<HTMLElement>("li")!;
      const row = fixture.querySelector<HTMLElement>(".task-item-row")!;
      const box = fixture.querySelector<HTMLElement>(".task-checkbox-box")!.getBoundingClientRect();
      const before = getComputedStyle(li, "::before");
      const result = {
        tdLeft: tdRect.left,
        contentLeft,
        olLeft: ol.getBoundingClientRect().left,
        rowLeft: row.getBoundingClientRect().left,
        boxLeft: box.left,
        ordinalColLeft: li.getBoundingClientRect().left + parseFloat(before.left),
      };
      fixture.remove();
      return result;
    });
    expect(table.rowLeft).toBeGreaterThanOrEqual(table.contentLeft - 1);
    expect(table.boxLeft).toBeGreaterThanOrEqual(table.contentLeft);
    expect(table.ordinalColLeft).toBeGreaterThanOrEqual(table.contentLeft - 1);
    expect(table.olLeft).toBeGreaterThanOrEqual(table.tdLeft);
  });

  test("T13 禁用态复选框没有强调色 hover / active 视觉", async ({ page }) => {
    await openMockWorkspace(page);
    await openFile(page, "todo.md");
    const second = taskItems(page).nth(1);
    const button = checkboxIn(second);
    const box = boxIn(second);
    const accent = await accentRgb(page);
    const neutralBorder = await box.evaluate((el) => getComputedStyle(el).borderColor);
    expect(neutralBorder).not.toBe(accent);

    // 可用态 hover：描边变为强调色（证明 hover 规则本身生效）
    await button.hover();
    await expect.poll(() => box.evaluate((el) => getComputedStyle(el).borderColor)).toBe(accent);

    // 禁用后 hover：不再出现强调色描边/底色
    await button.evaluate((el) => {
      (el as HTMLButtonElement).disabled = true;
    });
    await page.mouse.move(0, 0);
    await button.hover();
    await expect.poll(() => box.evaluate((el) => getComputedStyle(el).borderColor)).toBe(neutralBorder);
    await expect(box).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  });

  test("T16 导出静态复选框：已完成父任务下的未完成嵌套子任务不被祖先 data-checked 规则染成已选态", async ({
    page,
  }) => {
    await openMockWorkspace(page);
    await openFile(page, "todo.md");
    await reopenTodoWith(page, "- [x] 已完成父任务\n  - [ ] 未完成子任务\n");

    await page.locator('.topbar-btn[title="导出"]').click();
    await expect(page.locator(".export-dropdown")).toBeVisible({ timeout: 5_000 });
    const downloadPromise = page.waitForEvent("download", { timeout: 30_000 });
    await page.locator(".export-item", { hasText: "导出 HTML" }).click();
    const download = await downloadPromise;
    const filePath = await download.path();
    expect(filePath).toBeTruthy();
    const html = readFileSync(filePath!, "utf8");

    // 导出 HTML 自带应用 CSS：打开独立页面测真实计算样式（与 HTML/PDF/PNG 同一样式口径）
    const exported = await page.context().newPage();
    try {
      await exported.setContent(html, { waitUntil: "load" });
      const probe = await exported.evaluate(() => {
        const el = document.createElement("span");
        el.style.color = "var(--accent)";
        document.body.appendChild(el);
        const accent = getComputedStyle(el).color;
        el.remove();
        const rows = Array.from(
          document.querySelectorAll<HTMLElement>(".editor-scroll .milkdown li.task-item"),
        ).map((li) => {
          const own = li.querySelector<SVGElement>(
            ":scope > .task-item-row > .task-checkbox-static",
          )!;
          const outline = own.querySelector<SVGElement>(".task-checkbox-outline")!;
          const tick = own.querySelector<SVGElement>(".task-checkbox-tick");
          const cs = getComputedStyle(outline);
          return {
            checked: li.getAttribute("data-checked"),
            nestedTask: li.querySelector("li.task-item") !== null,
            fill: cs.fill,
            stroke: cs.stroke,
            hasTick: tick !== null,
            tickStroke: tick ? getComputedStyle(tick).stroke : null,
          };
        });
        return { accent, rows };
      });

      expect(probe.rows).toHaveLength(2);
      const [parent, child] = probe.rows;
      // 父项已完成：静态标记为已选填充 + 勾
      expect(parent.checked).toBe("true");
      expect(parent.nestedTask).toBe(true);
      expect(parent.fill).toBe(probe.accent);
      expect(parent.stroke).toBe(probe.accent);
      expect(parent.hasTick).toBe(true);
      expect(parent.tickStroke).not.toBeNull();
      // 子项未完成：空框不得被祖先 data-checked 选择器染成已选填充/描边
      expect(child.checked).toBe("false");
      expect(child.fill).toBe("none");
      expect(child.stroke).not.toBe(probe.accent);
      expect(child.hasTick).toBe(false);
      expect(child.tickStroke).toBeNull();
    } finally {
      await exported.close();
    }
  });

  test("T17 prefers-reduced-motion: reduce 下按住复选框不缩放（transform: none）", async ({
    page,
  }) => {
    await openMockWorkspace(page);
    await openFile(page, "todo.md");
    const first = taskItems(page).first();
    const button = checkboxIn(first);
    const box = boxIn(first);

    // 常态：按住时确有按压缩放 0.92（证明鼠标处于 :active，下面的 reduce 断言不是空转）
    const press = async () => {
      const b = await button.boundingBox();
      expect(b, "复选框应可见可点").not.toBeNull();
      await page.mouse.move(b!.x + b!.width / 2, b!.y + b!.height / 2);
      await page.mouse.down();
    };
    await press();
    await expect
      .poll(() => box.evaluate((el) => getComputedStyle(el).transform))
      .toContain("0.92");
    await page.mouse.up();

    await page.emulateMedia({ reducedMotion: "reduce" });
    await press();
    // reduce 下按压缩放关闭：transform 计算值必须为 none（旧规则因特异性低被常态规则压过）
    await expect
      .poll(() => box.evaluate((el) => getComputedStyle(el).transform))
      .toBe("none");
    await page.mouse.up();
    await page.emulateMedia({ reducedMotion: "no-preference" });
  });
});

test.describe("剪贴板富文本无 CSS 渲染（#496 评审 5）", () => {
  test("T15 复制为富文本：裸文档渲染时静态复选框与正文同行，单段任务项接近单行高度（已勾选/未勾选、有序、嵌套、多段）", async ({
    page,
    context,
  }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await openMockWorkspace(page);
    await openFile(page, "todo.md");
    await reopenTodoWith(
      page,
      [
        "- [x] 已完成任务",
        "- [ ] 待办任务",
        "",
        "1. [x] 有序已完成",
        "2. [ ] 有序待办",
        "",
        "- [ ] 父任务",
        "  - [x] 子任务",
        "",
        "- [ ] 多段第一段",
        "",
        "  多段第二段",
        "",
      ].join("\n"),
    );

    // 重试前先清空剪贴板：避免读到上一次失败/其他用例残留的 HTML
    try {
      await page.evaluate(() => navigator.clipboard.writeText(""));
    } catch {
      /* 清理失败不影响本用例结论 */
    }

    let bare: Page | null = null;
    try {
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
            return html.includes("已完成任务") ? html.length : 0;
          },
          { timeout: 20_000 },
        )
        .toBeGreaterThan(0);

      // 剪贴板结构：任务项包装块已展开、无编辑态控件、不携带 <style> 块 / 行段间距内联样式
      // （无序任务项仅以 list-style-type: none 抑制 UA 圆点）
      expect(html).not.toContain("task-item-row");
      expect(html).not.toContain("task-item-body");
      expect(html).not.toContain("<button");
      expect(html).not.toContain("tabindex");
      expect(html).not.toContain("<style");
      expect(html).toContain("list-style-type: none");
      expect(html).not.toMatch(/style="[^"]*(?:margin|line-height)/i);

      // 裸文档（不加载任何应用 CSS）渲染剪贴板 HTML，量真实布局
      bare = await context.newPage();
      await bare.setContent(
        `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"></head><body>${html}</body></html>`,
      );
      const metrics = await bare.evaluate(() => {
        const firstTextRect = (li: HTMLElement) => {
          const walker = document.createTreeWalker(li, NodeFilter.SHOW_TEXT);
          let node: Node | null;
          while ((node = walker.nextNode())) {
            const text = (node.textContent ?? "").trim();
            if (!text) continue;
            const range = document.createRange();
            range.selectNodeContents(node);
            const rect = range.getClientRects()[0] ?? range.getBoundingClientRect();
            return { text, top: rect.top, bottom: rect.bottom };
          }
          return null;
        };
        return Array.from(document.querySelectorAll<HTMLElement>('li[data-item-type="task"]')).map(
          (li) => {
            const marker = li.querySelector<HTMLElement>(":scope > .task-checkbox-static");
            const m = marker?.getBoundingClientRect();
            const first = firstTextRect(li);
            const extra = li.querySelector<HTMLElement>(":scope > p");
            const cs = getComputedStyle(li);
            return {
              liHeight: li.getBoundingClientRect().height,
              markerHeight: m?.height ?? 0,
              markerTop: m?.top ?? 0,
              markerBottom: m?.bottom ?? 0,
              first,
              extraParagraph: extra ? extra.textContent : null,
              hasNestedList: !!li.querySelector("ul, ol"),
              parentTag: li.parentElement?.tagName ?? "",
              listStyleType: cs.listStyleType,
            };
          },
        );
      });

      expect(metrics.map((m) => m.first?.text)).toEqual([
        "已完成任务",
        "待办任务",
        "有序已完成",
        "有序待办",
        "父任务",
        "子任务",
        "多段第一段",
      ]);
      for (const item of metrics) {
        expect(
          item.markerHeight,
          "静态复选框应可见（18px SVG；回归时找不到 li 直接子级为 0）",
        ).toBeGreaterThanOrEqual(16);
        expect(item.first, "任务项应有可测正文首行").not.toBeNull();
        // 无应用 CSS：无序任务项不得再出现 UA 圆点（否则「• ☐ 正文」重复前缀）；有序任务项保留 UA 序号
        if (item.parentTag === "UL") {
          expect(item.listStyleType, `${item.first!.text} 无序任务项不应带列表圆点`).toBe("none");
        } else {
          expect(item.parentTag, `${item.first!.text} 有序任务项父级应为 OL`).toBe("OL");
          expect(item.listStyleType, `${item.first!.text} 有序任务项保留 UA 序号`).not.toBe("none");
        }
        // 复选框与正文首行垂直区间重叠（同行，而非各占一行）
        const overlap =
          Math.min(item.markerBottom, item.first!.bottom) -
          Math.max(item.markerTop, item.first!.top);
        expect(overlap, `${item.first!.text} 复选框应与正文同行`).toBeGreaterThan(8);
        if (item.first!.text !== "多段第一段" && !item.hasNestedList) {
          // 单段任务项高度接近单行（正常 ~21–24px；包装块回归时实测 59px）
          expect(item.liHeight, `${item.first!.text} 单行高度`).toBeLessThan(32);
        }
      }
      // 多段任务项：第二段保留为独立段落且仍可读
      const multi = metrics.find((m) => m.first?.text === "多段第一段");
      expect(multi?.extraParagraph ?? "").toContain("多段第二段");
      // 有序列表 UA 序号（无应用 CSS 时由 marker 呈现）仍存在
      expect(html).toContain("<ol");
    } finally {
      await bare?.close().catch(() => {
        /* 关闭失败不影响用例结论 */
      });
      // 清理系统剪贴板，避免跨用例残留（同 content-spacing.spec.ts）
      try {
        await page.evaluate(() => navigator.clipboard.writeText(""));
      } catch {
        /* 清理失败不影响本用例结论 */
      }
    }
  });
});
