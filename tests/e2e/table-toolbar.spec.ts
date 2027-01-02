// E2E：格式工具栏（#499 重构）
// 覆盖：常驻按钮、插入菜单（低频块收纳 / 键盘可达 / 删除当前块与撤销提示）、
// 表格上下文菜单（行/列/对齐/删除表格）、工具栏高度锁定（1200/1440/2048/720 不换行不位移）。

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

async function openInsertMenu(page: Page) {
  await page.locator('.tt-btn[title="插入或更多操作"]').click();
  const menu = page.locator('.tt-menu[aria-label="插入"]');
  await expect(menu).toBeVisible();
  return menu;
}

async function insertTableViaPicker(page: Page, rows = 2, cols = 2) {
  await page.locator('.tt-btn[title="插入表格"]').click();
  await expect(page.locator(".table-picker")).toBeVisible();
  const cells = page.locator(".picker-grid .picker-cell");
  await cells.nth((rows - 1) * 8 + (cols - 1)).hover();
  await cells.nth((rows - 1) * 8 + (cols - 1)).click();
  await expect(page.locator(".ProseMirror table").last()).toBeVisible({ timeout: 5_000 });
}

async function openTableMenu(page: Page) {
  await page.locator('.tt-btn[title="表格操作"]').click();
  const menu = page.locator('.tt-menu[aria-label="表格操作"]');
  await expect(menu).toBeVisible();
  return menu;
}

test.describe("格式工具栏：常驻布局与行内格式（#499）", () => {
  test.beforeEach(async ({ page }) => {
    await openMockWorkspace(page);
    await openFile(page, "readme.md");
  });

  test("T1 常驻按钮齐全：行内格式在最左；低频块与删除块不在主行", async ({ page }) => {
    await expect(page.locator(".table-toolbar")).toBeVisible();
    // 行内格式（含快捷键提示）
    await expect(page.locator('.tt-btn[aria-label="加粗"]')).toBeVisible();
    await expect(page.locator('.tt-btn[aria-label="加粗"]')).toHaveAttribute("title", "加粗 (Ctrl/Cmd+B)");
    await expect(page.locator('.tt-btn[aria-label="斜体"]')).toBeVisible();
    await expect(page.locator('.tt-btn[aria-label="删除线"]')).toBeVisible();
    await expect(page.locator('.tt-btn[aria-label="行内代码"]')).toBeVisible();
    // 标题 / 列表 / 块
    await expect(page.locator('.tt-btn[title="标题 1"]')).toBeVisible();
    await expect(page.locator('.tt-btn[title="无序列表"]')).toBeVisible();
    await expect(page.locator('.tt-btn[title="有序列表"]')).toBeVisible();
    await expect(page.locator('.tt-btn[aria-label="任务列表"]')).toBeVisible();
    await expect(page.locator('.tt-btn[title="引用块"]')).toBeVisible();
    await expect(page.locator('.tt-btn[title="代码块"]')).toBeVisible();
    // 插入组
    await expect(page.locator('.tt-btn[title="插入表格"]')).toBeVisible();
    await expect(page.locator('.tt-btn[title="插入或更多操作"]')).toBeVisible();

    // 低频块与删除块不再直接平铺在主行（按主行分组断言，不用恒不存在的旧 title 选择器）
    await expect(
      page
        .locator(".table-toolbar > .tt-group:not(.tt-insert-group)")
        .getByRole("button", { name: /删除当前块|删除块/ }),
    ).toHaveCount(0);
    await expect(page.locator('.table-toolbar .tt-btn[title^="删除光标所在的整个块"]')).toHaveCount(0);
    await expect(page.getByRole("button", { name: "块级公式" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Mermaid 图表" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "YAML Front Matter" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /删除当前块/ })).toHaveCount(0);
  });

  test("T2 选中文字点加粗：生成 strong、按钮激活态、再点取消", async ({ page }) => {
    await newDraft(page);
    await page.keyboard.type("hello world");
    await page.keyboard.press(LINE_START);
    await page.keyboard.press(`Shift+${LINE_END}`);

    const bold = page.locator('.tt-btn[aria-label="加粗"]');
    await bold.click();
    await expect(page.locator(".ProseMirror strong")).toHaveText("hello world");
    await expect(bold).toHaveAttribute("aria-pressed", "true");
    await expect(bold).toHaveClass(/tt-active/);

    await bold.click();
    await expect(page.locator(".ProseMirror strong")).toHaveCount(0);
    await expect(bold).toHaveAttribute("aria-pressed", "false");
  });

  test("T3 空选区加粗后输入生效；光标位置驱动激活态", async ({ page }) => {
    await newDraft(page);
    const bold = page.locator('.tt-btn[aria-label="加粗"]');
    await bold.click();
    await expect(bold).toHaveAttribute("aria-pressed", "true");
    await page.keyboard.type("粗体");
    await expect(page.locator(".ProseMirror strong")).toHaveText("粗体");

    // 关闭加粗后继续输入普通文字
    await bold.click();
    await page.keyboard.type(" 普通");
    await expect(bold).toHaveAttribute("aria-pressed", "false");

    // 光标移入粗体文字内 → 激活；移到段尾普通文字 → 取消
    await page.keyboard.press(LINE_START);
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await expect(bold).toHaveAttribute("aria-pressed", "true");
    await page.keyboard.press(LINE_END);
    await expect(bold).toHaveAttribute("aria-pressed", "false");
  });

  test("T4 行内代码 / 斜体 / 删除线：选区切换与互斥（行内代码去掉其它 mark）", async ({ page }) => {
    await newDraft(page);
    await page.keyboard.type("alpha");
    await page.keyboard.press(LINE_START);
    await page.keyboard.press(`Shift+${LINE_END}`);

    const code = page.locator('.tt-btn[aria-label="行内代码"]');
    const italic = page.locator('.tt-btn[aria-label="斜体"]');
    const strike = page.locator('.tt-btn[aria-label="删除线"]');

    await italic.click();
    await expect(page.locator(".ProseMirror em")).toHaveText("alpha");

    await code.click();
    await expect(page.locator(".ProseMirror code")).toHaveText("alpha");
    await expect(page.locator(".ProseMirror em")).toHaveCount(0);
    await expect(code).toHaveAttribute("aria-pressed", "true");

    await code.click();
    await expect(page.locator(".ProseMirror code")).toHaveCount(0);

    await strike.click();
    await expect(page.locator(".ProseMirror del")).toHaveText("alpha");
    await expect(strike).toHaveAttribute("aria-pressed", "true");
  });

  test("T5 空选区点行内代码后输入生成 code", async ({ page }) => {
    await newDraft(page);
    const code = page.locator('.tt-btn[aria-label="行内代码"]');
    await code.click();
    await page.keyboard.type("x");
    await expect(page.locator(".ProseMirror code")).toHaveText("x");
    await expect(code).toHaveAttribute("aria-pressed", "true");
  });

  test("T6 标题按钮可逆切换：点 H2 变标题，再点同按钮转回段落", async ({ page }) => {
    await newDraft(page);
    await page.keyboard.type("待转换段落");
    const h2 = page.locator('.tt-btn[title="标题 2"]');
    await h2.click();
    await expect(page.locator(".ProseMirror h2")).toHaveText("待转换段落");
    await expect(h2).toHaveAttribute("aria-pressed", "true");

    await h2.click();
    await expect(page.locator(".ProseMirror h2")).toHaveCount(0);
    await expect(page.locator(".ProseMirror > p")).toHaveText("待转换段落");
  });

  test("T6b 无序列表可逆切换：列表内再点「无序」取消列表转段落，再点恢复列表", async ({ page }) => {
    await newDraft(page);
    await page.keyboard.type("列表项");
    const bullet = page.locator('.tt-btn[title="无序列表"]');
    await bullet.click();
    await expect(page.locator(".ProseMirror ul li")).toHaveCount(1);
    await expect(page.locator(".ProseMirror ul li")).toHaveText("列表项");
    await expect(bullet).toHaveAttribute("aria-pressed", "true");

    await bullet.click();
    await expect(page.locator(".ProseMirror ul")).toHaveCount(0);
    await expect(page.locator(".ProseMirror > p")).toHaveText("列表项");
    await expect(bullet).toHaveAttribute("aria-pressed", "false");

    await bullet.click();
    await expect(page.locator(".ProseMirror ul li")).toHaveCount(1);
    await expect(bullet).toHaveAttribute("aria-pressed", "true");
  });
});

test.describe("插入菜单与删除当前块（#499）", () => {
  test.beforeEach(async ({ page }) => {
    await openMockWorkspace(page);
    await openFile(page, "readme.md");
  });

  test("T7 插入菜单收纳低频块：Mermaid / 块级公式 / 行内公式 / 提示框 / 目录 / 元数据 / 分割线", async ({ page }) => {
    const menu = await openInsertMenu(page);
    const labels = await menu.locator('[role="menuitem"]').allTextContents();
    expect(labels.map((s) => s.trim())).toEqual([
      "分割线",
      "块级公式",
      "行内公式",
      "Mermaid 图表",
      "提示框",
      "目录 [TOC]",
      "YAML Front Matter",
      "删除当前块标题",
    ]);

    await menu.getByRole("menuitem", { name: "Mermaid 图表" }).click();
    await expect(page.locator(".mermaid-block").first()).toBeVisible({ timeout: 10_000 });
    await expect(page.locator('.tt-menu[aria-label="插入"]')).toHaveCount(0);

    const menu2 = await openInsertMenu(page);
    await menu2.getByRole("menuitem", { name: "块级公式" }).click();
    await expect(
      page.locator(".ProseMirror .math-display, .ProseMirror [data-math-display]").first(),
    ).toBeVisible({ timeout: 5_000 });
  });

  test("T8 插入菜单键盘可达：打开聚焦首项、方向键 + Enter 执行、Esc 关闭并归还焦点", async ({ page }) => {
    await openInsertMenu(page);
    const focused = await page.evaluate(() => document.activeElement?.textContent?.trim());
    expect(focused).toBe("分割线");

    await page.keyboard.press("ArrowDown");
    const focused2 = await page.evaluate(() => document.activeElement?.textContent?.trim());
    expect(focused2).toBe("块级公式");

    await page.keyboard.press("Enter");
    await expect(page.locator('.tt-menu[aria-label="插入"]')).toHaveCount(0);
    await expect(
      page.locator(".ProseMirror .math-display, .ProseMirror [data-math-display]").first(),
    ).toBeVisible({ timeout: 5_000 });

    await openInsertMenu(page);
    await page.keyboard.press("Escape");
    await expect(page.locator('.tt-menu[aria-label="插入"]')).toHaveCount(0);
    await expect(page.locator('[data-titlebar-overlay]')).toHaveCount(0);
    const focusedTrigger = await page.evaluate(() =>
      document.activeElement?.getAttribute("title"),
    );
    expect(focusedTrigger).toBe("插入或更多操作");
  });

  test("T9 删除当前块：收在菜单底部、执行后提示可撤销、Ctrl+Z 恢复", async ({ page }) => {
    await newDraft(page);
    await page.keyboard.type("第一段");
    await page.keyboard.press("Enter");
    await page.keyboard.type("第二段");
    await expect(page.locator(".ProseMirror > p")).toHaveCount(2);

    const menu = await openInsertMenu(page);
    const del = menu.getByRole("menuitem", { name: /删除当前块/ });
    await expect(del).toContainText("段落");
    await del.click();

    await expect(page.locator(".ProseMirror > p")).toHaveCount(1);
    await expect(page.locator(".ProseMirror > p")).toHaveText("第一段");
    const notice = page.locator(".recovery-notice");
    await expect(notice).toBeVisible();
    await expect(notice).toContainText("已删除段落（Ctrl/Cmd+Z 可撤销）");

    await page.keyboard.press(`${MOD}+z`);
    await expect(page.locator(".ProseMirror > p")).toHaveCount(2);
    await expect(page.locator(".ProseMirror > p").last()).toHaveText("第二段");
  });

  test("T10 已有 frontmatter 时 YAML Front Matter 菜单项禁用并提示「已有」", async ({ page }) => {
    await openFile(page, "frontmatter-demo.md");
    const menu = await openInsertMenu(page);
    const item = menu.getByRole("menuitem", { name: /YAML Front Matter/ });
    await expect(item).toBeDisabled();
    await expect(item).toContainText("已有");
  });

  test("T16 frontmatter 内嵌编辑器聚焦 + 陈旧 selection：删除提示与目标均为「元数据」，正文/标题保留且可撤销", async ({ page }) => {
    await openFile(page, "frontmatter-demo.md");
    await expect(page.locator(".ProseMirror > .frontmatter-block")).toBeVisible({ timeout: 10_000 });
    // 先把 ProseMirror selection 放到正文段落（随后保持为陈旧位置）
    await page.locator(".ProseMirror p", { hasText: "正文内容" }).click();
    // 直接聚焦 frontmatter 内嵌 CodeMirror（不走 mousedown，不触发 NodeSelection 设置）
    await page.locator(".frontmatter-block .cm-content").focus();
    await expect
      .poll(() => page.evaluate(() => !!document.activeElement?.closest(".frontmatter-block")))
      .toBe(true);

    const menu = await openInsertMenu(page);
    const del = menu.getByRole("menuitem", { name: /删除当前块/ });
    await expect(del).toContainText("元数据");
    await del.click();

    await expect(page.locator(".ProseMirror .frontmatter-block")).toHaveCount(0);
    await expect(page.locator(".ProseMirror h1")).toContainText("Front Matter 示例");
    await expect(page.locator(".ProseMirror p", { hasText: "正文内容" })).toBeVisible();
    await expect(page.locator(".recovery-notice")).toContainText("已删除元数据");

    await page.keyboard.press(`${MOD}+z`);
    await expect(page.locator(".ProseMirror .frontmatter-block")).toHaveCount(1);
  });
});

test.describe("表格上下文菜单（#499）", () => {
  test.beforeEach(async ({ page }) => {
    await openMockWorkspace(page);
    await openFile(page, "readme.md");
  });

  test("T11 非表格点表格按钮弹出网格选择器并插入 2x2 表格", async ({ page }) => {
    await page.locator('.tt-btn[title="插入表格"]').click();
    await expect(page.locator(".table-picker")).toBeVisible();
    await expect(page.locator(".table-picker")).toHaveAttribute("data-titlebar-overlay", "");
    await expect(page.locator(".picker-grid .picker-cell")).toHaveCount(64);
    await expect(page.locator(".picker-label")).toContainText(/行.*列/);
    await page.locator(".picker-grid .picker-cell").nth(9).click();
    await expect(page.locator(".ProseMirror table").last()).toBeVisible({ timeout: 5_000 });
  });

  test("T12 表格内：表格按钮变为「表格操作」菜单，不平铺按钮", async ({ page }) => {
    await insertTableViaPicker(page);
    await page.locator(".ProseMirror table td").first().click();
    await expect(page.locator('.tt-btn[title="插入表格"]')).toHaveCount(0);
    await expect(page.locator('.tt-btn[title="在下方插入行"]')).toHaveCount(0);
    const trigger = page.locator('.tt-btn[title="表格操作"]');
    await expect(trigger).toBeVisible();
    await expect(trigger).toHaveClass(/tt-active/);

    const menu = await openTableMenu(page);
    expect(await menu.locator('[role="menuitem"]').allTextContents()).toEqual([
      "在上方插入行",
      "在下方插入行",
      "删除当前行",
      "在左侧插入列",
      "在右侧插入列",
      "删除当前列",
      "左对齐",
      "居中",
      "右对齐",
      "删除整张表格",
    ]);
  });

  test("T13 表格操作：下方插入行 / 删除当前行 / 右侧插入列 / 居中 / 删除整张表格", async ({ page }) => {    await insertTableViaPicker(page);
    await page.locator(".ProseMirror table td").first().click();

    // 下方插入行
    let rowsBefore = await page.locator(".ProseMirror table tr").count();
    let menu = await openTableMenu(page);
    await menu.getByRole("menuitem", { name: "在下方插入行" }).click();
    await expect(page.locator(".ProseMirror table tr")).toHaveCount(rowsBefore + 1);
    await expect(page.locator('.tt-menu[aria-label="表格操作"]')).toHaveCount(0);

    // 删除当前行
    await page.locator(".ProseMirror table td").first().click();
    rowsBefore = await page.locator(".ProseMirror table tr").count();
    menu = await openTableMenu(page);
    await menu.getByRole("menuitem", { name: "删除当前行" }).click();
    await expect(page.locator(".ProseMirror table tr")).toHaveCount(rowsBefore - 1);

    // 右侧插入列
    await page.locator(".ProseMirror table td").first().click();
    const colsBefore = await page.locator(".ProseMirror table tr").first().locator("th,td").count();
    menu = await openTableMenu(page);
    await menu.getByRole("menuitem", { name: "在右侧插入列" }).click();
    await expect(page.locator(".ProseMirror table tr").first().locator("th,td")).toHaveCount(colsBefore + 1);

    // 居中
    await page.locator(".ProseMirror table td").first().click();
    menu = await openTableMenu(page);
    await menu.getByRole("menuitem", { name: "居中" }).click();
    await expect(page.locator(".ProseMirror table")).toBeVisible();

    // 删除整张表格
    await page.locator(".ProseMirror table td").first().click();
    menu = await openTableMenu(page);
    await menu.getByRole("menuitem", { name: "删除整张表格" }).click();
    await expect(page.locator(".ProseMirror table")).toHaveCount(0);
  });

  test("T15 表格单元格内：标题/代码按钮禁用，插入菜单块级项与 Mermaid 禁用并提示，点击不拆表", async ({ page }) => {
    await insertTableViaPicker(page);
    const firstCell = page.locator(".ProseMirror table td").first();
    await firstCell.click();
    await page.keyboard.type("C");
    await expect(firstCell).toContainText("C");
    const rowsBefore = await page.locator(".ProseMirror table tr").count();

    // 标题 / 代码按钮显式禁用，强制点击不改变文档
    for (const title of ["标题 1", "标题 2", "标题 3", "代码块"]) {
      const btn = page.locator(`.tt-btn[title="${title}"]`);
      await expect(btn).toHaveAttribute("aria-disabled", "true");
      await btn.click({ force: true });
    }
    await expect(page.locator(".ProseMirror table")).toHaveCount(1);
    await expect(page.locator(".ProseMirror > .tableWrapper")).toHaveCount(1);
    await expect(page.locator(".ProseMirror table tr")).toHaveCount(rowsBefore);

    // 插入菜单：块级项与 Mermaid 禁用并提示「表格内不可用」；派发 click 验证命令守卫不拆表
    const menu = await openInsertMenu(page);
    for (const name of [/分割线/, /块级公式/, /提示框/, /目录 \[TOC\]/, /Mermaid 图表/]) {
      const item = menu.getByRole("menuitem", { name });
      await expect(item).toBeDisabled();
      await expect(item).toContainText("表格内不可用");
      await item.evaluate((el) =>
        el.dispatchEvent(new MouseEvent("click", { bubbles: true })),
      );
    }
    await expect(page.locator('.tt-menu[aria-label="插入"]')).toBeVisible();
    await expect(page.locator(".ProseMirror > .tableWrapper")).toHaveCount(1);
    await expect(page.locator(".ProseMirror table")).toHaveCount(1);
    await expect(page.locator(".ProseMirror table tr")).toHaveCount(rowsBefore);
    await expect(page.locator(".ProseMirror table td").first()).toContainText("C");

    const inlineMath = menu.getByRole("menuitem", { name: "行内公式" });
    await expect(inlineMath).not.toBeDisabled();
    await page.keyboard.press("Escape");

    // 表外上下文：块级项恢复可用并正常插入
    await newDraft(page);
    const outsideMenu = await openInsertMenu(page);
    const hrItem = outsideMenu.getByRole("menuitem", { name: "分割线" });
    await expect(hrItem).not.toBeDisabled();
    await hrItem.click();
    await expect(page.locator(".ProseMirror hr")).toHaveCount(1);
  });
});

test.describe("工具栏高度锁定与窄屏适配（#499）", () => {
  test("T14 1200×800 / 1440×900 / 2048×1104 / 720×480：单行 36px、不溢出；进表格不位移", async ({ page }) => {
    await page.setViewportSize({ width: 1200, height: 800 });
    await openMockWorkspace(page);
    await openFile(page, "readme.md");

    const measure = () =>
      page.evaluate(() => {
        const bar = document.querySelector(".table-toolbar") as HTMLElement;
        const br = bar.getBoundingClientRect();
        const buttons = Array.from(bar.querySelectorAll(".tt-btn")).map((el) =>
          el.getBoundingClientRect(),
        );
        const tops = new Set(buttons.map((r) => Math.round(r.top)));
        const overflow = buttons.filter(
          (r) => r.right > br.right - 0.5 || r.left < br.left - 0.5,
        ).length;
        const body = document.querySelector(".editor-body") as HTMLElement;
        return {
          barHeight: Math.round(br.height),
          singleRow: tops.size === 1,
          overflow,
          bodyTop: Math.round(body.getBoundingClientRect().top),
        };
      });

    for (const vp of [
      { width: 1200, height: 800 },
      { width: 1440, height: 900 },
      { width: 2048, height: 1104 },
      { width: 720, height: 480 },
    ]) {
      await page.setViewportSize(vp);
      await page.waitForTimeout(150);
      const before = await measure();
      expect(before.barHeight, `${vp.width} 工具栏高度`).toBe(36);
      expect(before.singleRow, `${vp.width} 工具栏单行`).toBe(true);
      expect(before.overflow, `${vp.width} 工具栏按钮不溢出`).toBe(0);

      if (vp.width !== 720) {
        await insertTableViaPicker(page);
        await page.locator(".ProseMirror table td").first().click();
        await page.waitForTimeout(100);
        const inTable = await measure();
        expect(inTable.barHeight, `${vp.width} 进表格后工具栏高度不变`).toBe(before.barHeight);
        expect(inTable.singleRow, `${vp.width} 进表格后仍单行`).toBe(true);
        expect(inTable.overflow, `${vp.width} 进表格后不溢出`).toBe(0);
        expect(inTable.bodyTop, `${vp.width} 编辑区顶部不因表格上下文位移`).toBe(before.bodyTop);
        // 清理：撤销表格，进入下一档视口
        await page.keyboard.press(`${MOD}+z`);
        await page.waitForTimeout(80);
      }
    }
  });
});
