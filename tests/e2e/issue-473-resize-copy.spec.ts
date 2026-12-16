// #473 E2E：左右栏拖拽调宽（记忆 + 四入口复位 + 键盘 + 窄窗）与代码块一键复制
import { test, expect, type Page } from "@playwright/test";
import { openMockWorkspace, openFile, insertCodeBlock, MOD } from "./helpers";

const VIEWPORT = { width: 1280, height: 800 };

async function sidebarWidth(page: Page): Promise<number> {
  const box = await page.locator(".sidebar").boundingBox();
  return Math.round(box?.width ?? 0);
}
async function outlineWidth(page: Page): Promise<number> {
  const box = await page.locator(".outline-panel").boundingBox();
  return Math.round(box?.width ?? 0);
}
async function editorWidth(page: Page): Promise<number> {
  const box = await page.locator(".editor-wrap").boundingBox();
  return Math.round(box?.width ?? 0);
}
function hitOf(page: Page, side: "sidebar" | "outline") {
  return page.locator(`.panel-resizer[data-side="${side}"] .panel-resizer-hit`);
}
async function storedUI(page: Page): Promise<Record<string, unknown>> {
  return page.evaluate(() => {
    const raw = localStorage.getItem("inkling-ui");
    return raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
  });
}

/** 用真实鼠标事件拖拽分隔条（pointerdown / pointermove / pointerup） */
async function dragSeparator(page: Page, side: "sidebar" | "outline", dx: number) {
  const hit = hitOf(page, side);
  await expect(hit).toBeVisible({ timeout: 5_000 });
  const box = (await hit.boundingBox())!;
  const cx = box.x + box.width / 2;
  const cy = box.y + Math.min(box.height / 2, 300);
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx + dx, cy, { steps: 8 });
  await page.mouse.up();
}

test.describe("#473 左右栏拖拽调宽", () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize(VIEWPORT);
    await openMockWorkspace(page);
    await openFile(page, "readme.md");
  });

  test("R1 真实拖拽：rAF 实时读数、松手落盘、浮层复位按钮 180ms 归位", async ({ page }) => {
    const hit = hitOf(page, "sidebar");
    const box = (await hit.boundingBox())!;
    const cx = box.x + box.width / 2;
    const cy = box.y + Math.min(box.height / 2, 300);

    await page.mouse.move(cx, cy);
    await page.mouse.down();
    await page.mouse.move(cx + 40, cy, { steps: 8 });

    // 拖动中实时读数（不跟随光标，位于分隔条右侧）
    const dragPop = page.locator(".panel-resizer-pop--drag");
    await expect(dragPop).toBeVisible();
    await expect(dragPop).toContainText("左栏 300 px");
    await expect(dragPop).toHaveCSS("pointer-events", "none");

    await page.mouse.up();
    await expect.poll(() => sidebarWidth(page)).toBe(300);
    const released = page.locator(".panel-resizer-pop--released-custom");
    await expect(released).toBeVisible();
    await expect(released).toContainText("300 px");
    await expect(released).toContainText("恢复默认");
    expect((await storedUI(page)).sidebarWidth).toBe(300);

    // 浮层按钮复位：180ms 归位并持久化
    await released.locator(".panel-resizer-reset").click();
    await expect.poll(() => sidebarWidth(page)).toBe(260);
    await expect(page.locator(".panel-resizer-pop--confirm")).toContainText("已恢复默认");
    expect((await storedUI(page)).sidebarWidth).toBe(260);
  });

  test("R2 松手后恢复入口 3s 生命周期（含拖到上限、指针停在分隔条外）；=默认宽度时只显示读数且无复位按钮", async ({ page }) => {
    // 拖到上限 420：分隔条停在 420，指针继续拖到 460（分隔条外）。
    // 释放隐式指针捕获后浏览器会补发 hit/root 的 pointerleave，不得把 3s 生命周期截成 400ms。
    await dragSeparator(page, "sidebar", 200);
    await expect.poll(() => sidebarWidth(page)).toBe(420);
    const released = page.locator(".panel-resizer-pop--released-custom");
    await expect(released).toBeVisible();
    await page.waitForTimeout(2400);
    await expect(released).toBeVisible();
    await expect(released).toHaveCount(0, { timeout: 1500 });

    // 拖回默认宽度 260：读数「左栏 260 px」，无复位入口，800ms 后淡出
    await dragSeparator(page, "sidebar", -160);
    await expect.poll(() => sidebarWidth(page)).toBe(260);
    const defaultPop = page.locator(".panel-resizer-pop--released-default");
    await expect(defaultPop).toContainText("左栏 260 px");
    await expect(defaultPop.locator(".panel-resizer-reset")).toHaveCount(0);
    await expect(page.locator(".panel-resizer-pop")).toHaveCount(0, { timeout: 2000 });
    expect((await storedUI(page)).sidebarWidth).toBe(260);
  });

  test("R3 双击分隔条复位并持久化", async ({ page }) => {
    await dragSeparator(page, "sidebar", 50);
    await expect.poll(() => sidebarWidth(page)).toBe(310);
    expect((await storedUI(page)).sidebarWidth).toBe(310);

    await hitOf(page, "sidebar").dblclick();
    await expect.poll(() => sidebarWidth(page)).toBe(260);
    expect((await storedUI(page)).sidebarWidth).toBe(260);
    await expect(page.locator(".panel-resizer-pop--confirm")).toContainText("已恢复默认");
  });

  test("R4 右键菜单两项复位：单栏 / 左右栏", async ({ page }) => {
    await dragSeparator(page, "sidebar", 50); // 310
    await dragSeparator(page, "outline", -40); // 270
    await expect.poll(() => sidebarWidth(page)).toBe(310);
    await expect.poll(() => outlineWidth(page)).toBe(270);

    // 单栏复位：只影响本栏
    await hitOf(page, "sidebar").click({ button: "right" });
    const menu = page.locator(".panel-resizer-menu");
    await expect(menu).toBeVisible();
    await expect(menu.getByRole("menuitem")).toHaveText(["恢复默认宽度", "恢复左右栏默认宽度"]);
    await menu.getByRole("menuitem", { name: "恢复默认宽度", exact: true }).click();
    await expect.poll(() => sidebarWidth(page)).toBe(260);
    await expect.poll(() => outlineWidth(page)).toBe(270);
    expect((await storedUI(page)).sidebarWidth).toBe(260);
    expect((await storedUI(page)).outlineWidth).toBe(270);

    // 左右栏一起复位
    await hitOf(page, "outline").click({ button: "right" });
    await expect(menu).toBeVisible();
    await menu.getByRole("menuitem", { name: "恢复左右栏默认宽度" }).click();
    await expect.poll(() => sidebarWidth(page)).toBe(260);
    await expect.poll(() => outlineWidth(page)).toBe(230);
    const stored = await storedUI(page);
    expect(stored.sidebarWidth).toBe(260);
    expect(stored.outlineWidth).toBe(230);
  });

  test("R5 首次 hover 提示只出现一次（700ms 延迟、移出后不重复）", async ({ page }) => {
    const hit = hitOf(page, "sidebar");
    const box = (await hit.boundingBox())!;
    const cx = box.x + box.width / 2;
    const cy = box.y + Math.min(box.height / 2, 300);

    await page.mouse.move(cx, cy);
    await expect(page.locator(".panel-resizer-pop--hint")).toContainText("拖动调整 · 双击复位", {
      timeout: 2000,
    });
    expect((await storedUI(page)).panelResizeHintSeen).toBe(true);

    // 移开后提示淡出
    await page.mouse.move(cx + 200, cy);
    await expect(page.locator(".panel-resizer-pop")).toHaveCount(0, { timeout: 2000 });

    // 再次进入：已提示过且默认宽度，不再弹文案（仅保留 hover 手柄）
    await page.mouse.move(cx, cy);
    await expect(page.locator(".panel-resizer[data-side='sidebar']")).toHaveClass(
      /panel-resizer--active/,
    );
    await page.waitForTimeout(900);
    await expect(page.locator(".panel-resizer-pop")).toHaveCount(0);
  });

  test("R6 键盘：焦点常驻提示、方向键步进 + 200ms 防抖、Tab 到复位按钮、Enter 复位", async ({ page }) => {
    // 先自定义宽度（300）
    await dragSeparator(page, "sidebar", 40);
    await expect.poll(() => sidebarWidth(page)).toBe(300);
    await page.mouse.move(700, 400); // 移开指针，避免 hover 干扰

    const hit = hitOf(page, "sidebar");
    await expect(hit).toHaveAttribute("role", "separator");
    await expect(hit).toHaveAttribute("aria-orientation", "vertical");
    await expect(hit).toHaveAttribute("aria-label", "调整侧边栏宽度");
    await expect(hit).toHaveAttribute("aria-valuemin", "200");
    await expect(hit).toHaveAttribute("aria-valuemax", "420");
    await expect(hit).toHaveAttribute("aria-valuenow", "300");

    await hit.focus();
    const keyboardPop = page.locator(".panel-resizer-pop--keyboard");
    await expect(keyboardPop).toContainText("←/→ 调整 · Enter 恢复默认");
    // 键盘聚焦 + 已自定义：复位按钮进入 Tab 序列
    const resetBtn = keyboardPop.locator(".panel-resizer-reset");
    await expect(resetBtn).toHaveAttribute("tabindex", "0");

    await page.keyboard.press("ArrowRight");
    await expect(hit).toHaveAttribute("aria-valuenow", "308");
    await expect.poll(() => sidebarWidth(page)).toBe(308);
    // 200ms 防抖后落盘
    await expect
      .poll(async () => (await storedUI(page)).sidebarWidth, { timeout: 2000 })
      .toBe(308);

    // Shift+→ ±24
    await page.keyboard.press("Shift+ArrowRight");
    await expect(hit).toHaveAttribute("aria-valuenow", "332");

    // Tab 到浮层复位按钮并回车激活
    await page.keyboard.press("Tab");
    await expect(resetBtn).toBeFocused();
    await page.keyboard.press("Enter");
    await expect.poll(() => sidebarWidth(page)).toBe(260);
    expect((await storedUI(page)).sidebarWidth).toBe(260);
    await expect.poll(async () => (await storedUI(page)).sidebarWidth).toBe(260);
    // 焦点回到分隔条，回执后继续显示键盘提示
    await expect(hit).toBeFocused();
    await expect(page.locator(".panel-resizer-pop--confirm")).toContainText("已恢复默认");
    await expect(page.locator(".panel-resizer-pop--keyboard")).toContainText(
      "←/→ 调整 · Enter 恢复默认",
      { timeout: 3000 },
    );
  });

  test("R7 窄窗口只收缩可视宽度、不改写偏好；恢复窗口回到用户宽度；隐藏面板/≤960 无分隔条", async ({ page }) => {
    // 拉到偏好上限 420
    await dragSeparator(page, "sidebar", 160);
    await expect.poll(() => sidebarWidth(page)).toBe(420);
    expect((await storedUI(page)).sidebarWidth).toBe(420);

    // 800px：大纲被隐藏（无大纲分隔条），左栏可视收缩到 320，主编辑区保持 480，偏好仍 420
    await page.setViewportSize({ width: 800, height: 800 });
    await expect(page.locator('.panel-resizer[data-side="outline"]')).toHaveCount(0);
    await expect.poll(() => sidebarWidth(page)).toBe(320);
    expect(await editorWidth(page)).toBeGreaterThanOrEqual(480);
    expect((await storedUI(page)).sidebarWidth).toBe(420);

    // 960px 边界：仍不渲染大纲分隔条
    await page.setViewportSize({ width: 960, height: 800 });
    await expect(page.locator('.panel-resizer[data-side="outline"]')).toHaveCount(0);
    await expect.poll(() => sidebarWidth(page)).toBe(420); // 960-480=480 ≥ 420，不收缩

    // 恢复宽窗口：回到用户设定值 420，大纲分隔条恢复
    await page.setViewportSize(VIEWPORT);
    await expect.poll(() => sidebarWidth(page)).toBe(420);
    await expect(page.locator('.panel-resizer[data-side="outline"]')).toHaveCount(1);

    // 隐藏侧栏：不渲染分隔条
    await page.getByRole("button", { name: "切换侧边栏" }).click();
    await expect(page.locator(".sidebar")).toHaveCount(0);
    await expect(page.locator('.panel-resizer[data-side="sidebar"]')).toHaveCount(0);
    await page.getByRole("button", { name: "切换侧边栏" }).click();
    await expect(page.locator('.panel-resizer[data-side="sidebar"]')).toHaveCount(1);

    // 隐藏大纲：不渲染分隔条
    await page.keyboard.press(`${MOD}+'`);
    await expect(page.locator(".outline-panel")).toHaveCount(0);
    await expect(page.locator('.panel-resizer[data-side="outline"]')).toHaveCount(0);
    await page.keyboard.press(`${MOD}+'`);
    await expect(page.locator('.panel-resizer[data-side="outline"]')).toHaveCount(1);
  });

  test("R8 重启（刷新）后两栏宽度保持", async ({ page }) => {
    await dragSeparator(page, "sidebar", 40); // 300
    await dragSeparator(page, "outline", -40); // 270
    await expect.poll(() => sidebarWidth(page)).toBe(300);
    await expect.poll(() => outlineWidth(page)).toBe(270);
    expect((await storedUI(page)).sidebarWidth).toBe(300);
    expect((await storedUI(page)).outlineWidth).toBe(270);

    await page.reload();
    await openMockWorkspace(page);
    await openFile(page, "readme.md");
    await expect.poll(() => sidebarWidth(page)).toBe(300);
    await expect.poll(() => outlineWidth(page)).toBe(270);
    // 首帧即按存储值渲染：不需要再次交互/等待
    await expect(page.locator('.panel-resizer[data-side="sidebar"] .panel-resizer-hit')).toHaveAttribute(
      "aria-valuenow",
      "300",
    );
    await expect(page.locator('.panel-resizer[data-side="outline"] .panel-resizer-hit')).toHaveAttribute(
      "aria-valuenow",
      "270",
    );
  });

  test("R9 键盘打开菜单后点击外部：菜单/遮罩关闭、无键盘态与焦点环残留、焦点不落到编辑器，悬停可正常弹浮层", async ({ page }) => {
    const hit = hitOf(page, "sidebar");
    const root = page.locator('.panel-resizer[data-side="sidebar"]');
    const menu = page.locator(".panel-resizer-menu");
    const backdrop = page.locator(".panel-resizer-menu-backdrop");

    await hit.focus();
    await expect(root).toHaveClass(/panel-resizer--keyboard/);
    await page.keyboard.press("ContextMenu");
    await expect(menu).toBeVisible();
    await expect(backdrop).toBeVisible();
    await expect(menu.getByRole("menuitem").first()).toBeFocused();

    await page.mouse.click(600, 400);
    await expect(menu).toHaveCount(0);
    await expect(backdrop).toHaveCount(0);
    await expect(root).not.toHaveClass(/panel-resizer--keyboard/);
    await expect
      .poll(() => hit.evaluate((el) => getComputedStyle(el).boxShadow))
      .toMatch(/^(none|)$/);
    const active = await page.evaluate(() => ({
      isEditor: !!document.activeElement?.closest?.(".ProseMirror"),
      isSeparator: document.activeElement === document.querySelector('.panel-resizer[data-side="sidebar"] .panel-resizer-hit'),
    }));
    expect(active.isEditor).toBe(false);
    expect(active.isSeparator).toBe(true);

    // 键盘态不再卡死悬停准备：700ms 后首次提示正常弹出
    const box = (await hit.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + Math.min(box.height / 2, 300));
    await expect(page.locator(".panel-resizer-pop--hint")).toBeVisible({ timeout: 2500 });

    // 同轮覆盖：分隔条已处于键盘态 → 右键打开菜单 → 点击外部关闭
    await page.mouse.move(900, 500);
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await hit.focus();
    await expect(root).toHaveClass(/panel-resizer--keyboard/);
    await hit.click({ button: "right" });
    await expect(menu).toBeVisible();
    await page.mouse.click(600, 400);
    await expect(menu).toHaveCount(0);
    await expect(backdrop).toHaveCount(0);
    await expect(root).not.toHaveClass(/panel-resizer--keyboard/);
    await expect
      .poll(() => hit.evaluate((el) => getComputedStyle(el).boxShadow))
      .toMatch(/^(none|)$/);
    await expect
      .poll(() => page.evaluate(() => !!document.activeElement?.closest?.(".ProseMirror")))
      .toBe(false);
  });

  test("R10 复位按钮聚焦时按 ArrowLeft 回到默认宽度：焦点回到分隔条、无键盘态/焦点环，方向键可继续调整", async ({ page }) => {
    await dragSeparator(page, "sidebar", 8); // 260 → 268
    await expect.poll(() => sidebarWidth(page)).toBe(268);
    await page.mouse.move(900, 500);
    const hit = hitOf(page, "sidebar");
    const root = page.locator('.panel-resizer[data-side="sidebar"]');

    await hit.focus();
    await expect(page.locator(".panel-resizer-pop--keyboard")).toBeVisible();
    await page.keyboard.press("Tab");
    const resetBtn = page.locator(".panel-resizer-pop--keyboard .panel-resizer-reset");
    await expect(resetBtn).toBeFocused();

    await page.keyboard.press("ArrowLeft");
    await expect(hit).toHaveAttribute("aria-valuenow", "260");
    await expect(hit).toBeFocused();
    await expect(root).not.toHaveClass(/panel-resizer--keyboard/);
    await expect
      .poll(() => hit.evaluate((el) => getComputedStyle(el).boxShadow))
      .toMatch(/^(none|)$/);
    await expect(page.locator(".panel-resizer-pop")).toHaveCount(0, { timeout: 1500 });
    await expect.poll(() => sidebarWidth(page)).toBe(260);
    await expect
      .poll(async () => (await storedUI(page)).sidebarWidth, { timeout: 2000 })
      .toBe(260);

    // 方向键仍可继续调整宽度（重新进入键盘模态）
    await page.keyboard.press("ArrowRight");
    await expect(hit).toHaveAttribute("aria-valuenow", "268");
    await expect(root).toHaveClass(/panel-resizer--keyboard/);
    await expect(page.locator(".panel-resizer-pop--keyboard")).toBeVisible();
    await expect
      .poll(async () => (await storedUI(page)).sidebarWidth, { timeout: 2000 })
      .toBe(268);
    await expect.poll(() => sidebarWidth(page)).toBe(268);
  });

  test("R11 菜单打开时 Tab / Shift+Tab 关闭菜单与遮罩，焦点不落在遮罩后", async ({ page }) => {
    const hit = hitOf(page, "sidebar");
    const menu = page.locator(".panel-resizer-menu");
    const backdrop = page.locator(".panel-resizer-menu-backdrop");

    for (const key of ["Tab", "Shift+Tab"]) {
      await hit.click({ button: "right" });
      await expect(menu).toBeVisible();
      await expect(backdrop).toBeVisible();
      await expect(menu.getByRole("menuitem").first()).toBeFocused();
      await page.keyboard.press(key);
      await expect(menu).toHaveCount(0);
      await expect(backdrop).toHaveCount(0);
      await expect(hit).toBeFocused();
      const notBehind = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null;
        return !!el && !!el.closest(".panel-resizer") && !el.closest(".ProseMirror");
      });
      expect(notBehind).toBe(true);
      // 回到指针可继续操作的状态：移开并重新悬停，避免影响下一轮右键
      await page.mouse.move(900, 500);
    }
  });
});

test.describe("#473 代码块一键复制", () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize(VIEWPORT);
    await openMockWorkspace(page);
    await openFile(page, "readme.md");
  });

  test("C1 空块 aria-disabled；CM 挂载后复制真实源码并写入剪贴板、1.2s 回 idle", async ({ page }) => {
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await insertCodeBlock(page);

    const block = page.locator(".code-block").first();
    const copyBtn = block.locator(".code-block-copy");
    await expect(copyBtn).toBeVisible();
    // 位置：语言下拉右侧（工具栏最右）
    const toolbar = block.locator(".code-block-toolbar");
    await expect(toolbar.locator(".code-block-lang")).toBeVisible();
    const order = await toolbar.evaluate((el) => {
      const select = el.querySelector(".code-block-lang")!;
      const copy = el.querySelector(".code-block-copy")!;
      return !!(select.compareDocumentPosition(copy) & Node.DOCUMENT_POSITION_FOLLOWING);
    });
    expect(order).toBe(true);

    // 空代码块：aria-disabled=true，点击不写空串、不出现已复制
    await expect(copyBtn).toHaveAttribute("aria-disabled", "true");
    await page.evaluate(() => navigator.clipboard.writeText("sentinel"));
    // aria-disabled 只是语义禁用（物理可点）：Playwright 需 force 才允许点击，正好验证点击后无副作用
    await copyBtn.click({ force: true });
    await page.waitForTimeout(150);
    await expect(copyBtn).toHaveAttribute("data-copy-state", "idle");
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("sentinel");
    await expect(block.locator(".code-block-copy-live")).toHaveText("");

    // 输入代码后：aria-disabled 移除，复制写入真实源码
    const cmContent = block.locator(".code-block-cm .cm-content");
    await expect(cmContent).toBeVisible({ timeout: 10_000 });
    await cmContent.click();
    await page.keyboard.type("const answer = 42;");
    await expect(cmContent).toContainText("const answer = 42;");
    await expect(copyBtn).not.toHaveAttribute("aria-disabled", "true");

    await copyBtn.click();
    await expect(copyBtn).toHaveAttribute("data-copy-state", "copied");
    await expect(copyBtn).toHaveAttribute("title", "已复制");
    await expect(block.locator(".code-block-copy-live")).toHaveText("已复制");
    // 鼠标仍在代码块 / 按钮上（:hover 生效）：成功色必须是 --code-block-focus，不能被 hover 提色覆盖
    await expect
      .poll(() =>
        page.evaluate(() => {
          const block = document.querySelector(".code-block")!;
          const btn = block.querySelector(".code-block-copy")!;
          const probe = document.createElement("span");
          probe.style.color = "var(--code-block-focus)";
          block.appendChild(probe);
          const actual = getComputedStyle(btn).color;
          const expected = getComputedStyle(probe).color;
          probe.remove();
          return actual === expected;
        }),
      )
      .toBe(true);
    await expect
      .poll(() => page.evaluate(() => navigator.clipboard.readText()))
      .toBe("const answer = 42;");

    // 1.2s 后回到 idle
    await expect(copyBtn).toHaveAttribute("data-copy-state", "idle", { timeout: 3000 });
    await expect(copyBtn).toHaveAttribute("title", "复制代码");
    await expect(block.locator(".code-block-copy-live")).toHaveText("");
  });

  test("C2 剪贴板失败：图标状态 failed + tooltip + 非阻塞提示，2s 后恢复", async ({ page }) => {
    await insertCodeBlock(page);
    const block = page.locator(".code-block").first();
    const cmContent = block.locator(".code-block-cm .cm-content");
    await expect(cmContent).toBeVisible({ timeout: 10_000 });
    await cmContent.click();
    await page.keyboard.type("copy may fail");

    // 强制剪贴板写入失败
    await page.evaluate(() => {
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: { writeText: () => Promise.reject(new Error("denied")) },
      });
    });

    const copyBtn = block.locator(".code-block-copy");
    await copyBtn.click();
    await expect(copyBtn).toHaveAttribute("data-copy-state", "failed");
    await expect(copyBtn).toHaveAttribute("title", "复制失败");
    await expect(page.locator(".recovery-notice")).toContainText("复制失败，请手动选择代码复制");
    // hover 状态下失败图标仍为 --danger
    await expect
      .poll(() =>
        page.evaluate(() => {
          const block = document.querySelector(".code-block")!;
          const btn = block.querySelector(".code-block-copy")!;
          const probe = document.createElement("span");
          probe.style.color = "var(--danger)";
          block.appendChild(probe);
          const actual = getComputedStyle(btn).color;
          const expected = getComputedStyle(probe).color;
          probe.remove();
          return actual === expected;
        }),
      )
      .toBe(true);
    await expect(copyBtn).toHaveAttribute("data-copy-state", "idle", { timeout: 3500 });
  });

  test("C3 复制在分屏第二个编辑器实例中同样可用", async ({ page }) => {
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    // insertCodeBlock 新建「未命名」草稿并插入代码块
    await insertCodeBlock(page);
    const block = page.locator(".code-block").first();
    const cmContent = block.locator(".code-block-cm .cm-content");
    await expect(cmContent).toBeVisible({ timeout: 10_000 });
    await cmContent.click();
    await page.keyboard.type("split-source");

    // 切到另一个文件，使草稿标签页成为非当前页，才能「在分屏打开」
    await openFile(page, "intro.md");
    const draftTab = page.locator(".tab", { hasText: "未命名" }).first();
    await expect(draftTab).toBeVisible();
    await draftTab.click({ button: "right" });
    const splitMenuItem = page.locator('.tab-context-item:has-text("在分屏打开")');
    await expect(splitMenuItem).toBeEnabled();
    await splitMenuItem.click();
    await expect(page.locator(".split-pane")).toBeVisible({ timeout: 5_000 });

    const splitBlock = page.locator(".split-pane .code-block").first();
    await expect(splitBlock.locator(".code-block-cm .cm-content")).toBeVisible({ timeout: 10_000 });
    const splitCopy = splitBlock.locator(".code-block-copy");
    await expect(splitCopy).toBeVisible();
    await splitCopy.click();
    await expect(splitCopy).toHaveAttribute("data-copy-state", "copied");
    await expect
      .poll(() => page.evaluate(() => navigator.clipboard.readText()))
      .toBe("split-source");
  });
});
