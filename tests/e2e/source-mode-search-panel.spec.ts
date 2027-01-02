// E2E：源码模式查找/替换面板（issue #501）
// 覆盖 Ctrl+F / Ctrl+R / Esc 关闭回焦编辑器 / 中文文案与可访问名称 / 全部替换 / 非法正则温和提示。

import { test, expect, type Page } from "@playwright/test";
import { openMockWorkspace, openFile, MOD } from "./helpers";

async function enterSourceMode(page: Page): Promise<void> {
  await page.locator('.topbar-btn[title*="源代码模式"]').click();
  const host = page.getByTestId("source-mode-editor");
  await expect(host.locator(".cm-content")).toBeVisible({ timeout: 5_000 });
}

async function replaceDoc(page: Page, text: string): Promise<void> {
  const content = page.getByTestId("source-mode-editor").locator(".cm-content");
  await content.click();
  await page.keyboard.press(`${MOD}+KeyA`);
  await page.keyboard.type(text);
  await expect(content).toHaveText(text);
}

test.describe("源码模式查找/替换面板（#501）", () => {
  test.beforeEach(async ({ page }) => {
    await openMockWorkspace(page);
    await openFile(page, "readme.md");
    await enterSourceMode(page);
  });

  test("Ctrl+F 打开全中文查找面板，计数/导航正常，Esc 关闭并回焦编辑器", async ({ page }) => {
    await replaceDoc(page, "alpha beta alpha");
    await page.keyboard.press(`${MOD}+f`);

    const host = page.getByTestId("source-mode-editor");
    const panel = page.locator(".cm-search");
    await expect(panel).toBeVisible({ timeout: 5_000 });
    // 面板由自有创建器挂载：浮动卡片包装类存在
    await expect(host.locator(".cm-panels.cm-ink-search-panels")).toBeVisible();

    // 布局守卫：baseTheme 的 [name=close] 绝对定位 / 控件外边距泄漏不得生效
    // （关闭按钮曾覆盖「下一个」命中区、输入框被 margin 挤窄）
    const layout = await page.evaluate(() => {
      const root = document.querySelector(".cm-search") as HTMLElement | null;
      if (!root) return null;
      const row = root.querySelector(".cm-search-row-main") as HTMLElement;
      const close = root.querySelector('button[name="close"]') as HTMLElement;
      const next = root.querySelector('button[name="next"]') as HTMLElement;
      const input = root.querySelector('input[name="search"]') as HTMLElement;
      const cr = close.getBoundingClientRect();
      const nr = next.getBoundingClientRect();
      const ir = input.getBoundingClientRect();
      const overlapX = Math.max(0, Math.min(cr.right, nr.right) - Math.max(cr.left, nr.left));
      const overlapY = Math.max(0, Math.min(cr.bottom, nr.bottom) - Math.max(cr.top, nr.top));
      const flag = root.querySelector(".cm-search-flag") as HTMLElement;
      const caseBox = root.querySelector('input[name="case"]') as HTMLElement;
      const replaceBtn = root.querySelector('button[name="replace"]') as HTMLElement;
      // 用探针读取当前主题 token 的真实计算色，避免把 --bg-elevated 的具体 rgb 写死在测试里
      const probe = document.createElement("span");
      probe.style.backgroundColor = "var(--bg-elevated)";
      root.appendChild(probe);
      const expectedPanelBg = getComputedStyle(probe).backgroundColor;
      probe.remove();
      const rootFontSize = parseFloat(getComputedStyle(document.documentElement).fontSize);
      return {
        closePosition: getComputedStyle(close).position,
        closeTop: getComputedStyle(close).top,
        rowOverflow: row.scrollWidth - row.clientWidth,
        rowWidth: row.clientWidth,
        inputWidth: ir.width,
        inputMargin: getComputedStyle(input).margin,
        closeNextOverlap: overlapX * overlapY,
        flagFontSize: parseFloat(getComputedStyle(flag).fontSize),
        expectedFlagFontSize: rootFontSize * 0.72,
        caseMargin: getComputedStyle(caseBox).margin,
        replaceMargin: getComputedStyle(replaceBtn).margin,
        panelBackground: getComputedStyle(root.closest(".cm-panels") as HTMLElement).backgroundColor,
        expectedPanelBg,
      };
    });
    expect(layout, "源码模式查找面板未挂载").not.toBeNull();
    expect(layout!.closePosition).toBe("static");
    expect(layout!.closeTop).toBe("auto");
    expect(layout!.rowOverflow).toBeLessThanOrEqual(1);
    // 输入框至少占主行宽度的 20%（修复前被 baseTheme margin 挤压到约 18%）
    expect(layout!.inputWidth / layout!.rowWidth).toBeGreaterThan(0.2);
    expect(layout!.inputMargin).toBe("0px");
    expect(layout!.closeNextOverlap).toBe(0);
    // baseTheme `label { font-size: 80% }` 已被压回设计的 0.72rem
    expect(
      Math.abs(layout!.flagFontSize - layout!.expectedFlagFontSize),
    ).toBeLessThan(0.1);
    expect(layout!.caseMargin).toBe("0px");
    expect(layout!.replaceMargin).toBe("0px");
    // 面板表面与富文本 SearchPanel 同 token：--bg-elevated
    expect(layout!.panelBackground).toBe(layout!.expectedPanelBg);

    // 全中文文案 + 可访问名称
    await expect(panel.locator('input[name="search"]')).toHaveAttribute("placeholder", "查找");
    await expect(panel.locator('input[name="replace"]')).toHaveAttribute("placeholder", "替换");
    await expect(panel.locator('button[name="prev"]')).toHaveAttribute("aria-label", "上一个");
    await expect(panel.locator('button[name="next"]')).toHaveAttribute("aria-label", "下一个");
    await expect(panel.locator('button[name="select"]')).toHaveAttribute("aria-label", "全选");
    await expect(panel.locator('button[name="select"]')).toHaveText("全选");
    await expect(panel.locator('button[name="close"]')).toHaveAttribute("aria-label", "关闭");
    await expect(panel.locator('button[name="replace"]')).toHaveText("替换");
    await expect(panel.locator('button[name="replaceAll"]')).toHaveText("全部替换");
    await expect(panel.locator('input[name="case"]')).toHaveAttribute("aria-label", "区分大小写");
    await expect(panel.locator('input[name="re"]')).toHaveAttribute("aria-label", "正则表达式");
    await expect(panel.locator('input[name="word"]')).toHaveAttribute("aria-label", "整词匹配");
    await expect(panel.locator(".cm-search-flag")).toHaveText(["Aa", ".*", "整词"]);

    // 初始仅显示查找行；面板可见文本不含英文按钮文案（仅保留 Enter / Shift+Enter / Esc 快捷键名）
    await expect(panel.locator(".cm-search-row-replace")).toBeHidden();
    const text = (await panel.innerText()).replace(/Enter|Shift|Esc/g, "");
    expect(text).not.toMatch(/next|previous|match case|regexp|by word|replace all|Find|Replace/i);
    await expect(panel.locator(".cm-search-shortcuts")).toContainText("上一个");
    await expect(panel.locator(".cm-search-shortcuts")).toContainText("关闭");

    // 查找框自动聚焦并全选
    const searchInput = panel.locator('input[name="search"]');
    await expect(searchInput).toBeFocused();
    await searchInput.fill("alpha");
    await expect(panel.locator(".cm-search-count")).toHaveText("2 处", { timeout: 5_000 });
    // 点「下一个」按钮：命中不落在关闭按钮上，面板保持打开且计数切到 1/2
    await panel.locator('button[name="next"]').click();
    await expect(panel).toBeVisible();
    await expect(panel.locator(".cm-search-count")).toHaveText("1/2");
    await panel.locator('button[name="prev"]').click();
    await expect(panel.locator(".cm-search-count")).toHaveText("2/2");
    await searchInput.focus();
    await searchInput.press("Enter");
    await expect(panel.locator(".cm-search-count")).toHaveText("1/2");
    await searchInput.press("Shift+Enter");
    await expect(panel.locator(".cm-search-count")).toHaveText("2/2");

    // Ctrl+F 开关：面板内再按关闭并回焦编辑器，不丢查找/替换词
    await page.keyboard.press(`${MOD}+r`);
    const replaceInput = panel.locator('input[name="replace"]');
    await expect(replaceInput).toBeFocused();
    await replaceInput.fill("X");
    await replaceInput.press(`${MOD}+f`);
    await expect(panel).toHaveCount(0);
    await expect(host.locator(".cm-content")).toBeFocused();

    // 再按 Ctrl+F 重新打开：恢复查找/替换词并聚焦查找框（不被非空选区重播种）
    await page.keyboard.press(`${MOD}+f`);
    await expect(panel).toBeVisible({ timeout: 5_000 });
    await expect(panel.locator('input[name="search"]')).toHaveValue("alpha");
    await expect(panel.locator('input[name="replace"]')).toHaveValue("X");
    await expect(panel.locator('input[name="search"]')).toBeFocused();

    // 再按 Ctrl+F 关闭后改用 Ctrl+R 重开：同样恢复查询/替换词并展开替换行，聚焦替换框
    await page.keyboard.press(`${MOD}+f`);
    await expect(panel).toHaveCount(0);
    await expect(host.locator(".cm-content")).toBeFocused();
    await page.keyboard.press(`${MOD}+r`);
    await expect(panel).toBeVisible({ timeout: 5_000 });
    await expect(panel.locator(".cm-search-row-replace")).toBeVisible();
    await expect(panel.locator('input[name="search"]')).toHaveValue("alpha");
    await expect(panel.locator('input[name="replace"]')).toHaveValue("X");
    await expect(panel.locator('input[name="replace"]')).toBeFocused();

    // Esc 关闭面板并把焦点还给编辑器
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);
    await expect(host.locator(".cm-content")).toBeFocused();
  });

  test("禅模式下源码查找面板打开：焦点移出编辑器后 Esc 只关面板并回焦，不退禅", async ({ page }) => {
    const host = page.getByTestId("source-mode-editor");
    const content = host.locator(".cm-content");
    const panel = page.locator(".cm-search");
    await content.click();
    await page.keyboard.press("F11");
    await expect(page.locator(".app-shell.zen-mode")).toBeVisible();

    // 1) 焦点在面板内按 Esc：只关面板，不退出禅模式
    await page.keyboard.press(`${MOD}+f`);
    await expect(panel).toBeVisible({ timeout: 5_000 });
    await expect(panel.locator('input[name="search"]')).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);
    await expect(page.locator(".app-shell.zen-mode")).toBeVisible();
    await expect(content).toBeFocused();

    // 2) 焦点移到 body（view.dom 之外）后按 Esc：只关面板并回焦编辑器，不退出禅模式
    await page.keyboard.press(`${MOD}+f`);
    await expect(panel).toBeVisible({ timeout: 5_000 });
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await expect.poll(() => page.evaluate(() => document.activeElement === document.body)).toBe(true);
    await expect(panel).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);
    await expect(page.locator(".app-shell.zen-mode")).toBeVisible();
    await expect(content).toBeFocused();

    // 3) 面板关闭后再按 Esc 才退出禅模式
    await page.keyboard.press("Escape");
    await expect(page.locator(".app-shell.zen-mode")).toHaveCount(0);
  });

  test("遮挡式模态打开时 Ctrl+F / Ctrl+R 让位，不在后台打开或切换源码查找面板", async ({ page }) => {
    const content = page.getByTestId("source-mode-editor").locator(".cm-content");
    // 1) 焦点在源码编辑器内用快捷键打开设置：CM keymap 会先于 window 守卫收到 Mod-f/Mod-r
    await content.click();
    await page.keyboard.press(`${MOD}+,`);
    await expect(page.locator(".settings-modal")).toBeVisible();
    await page.keyboard.press(`${MOD}+f`);
    await expect(page.locator(".cm-search")).toHaveCount(0);
    await page.keyboard.press(`${MOD}+r`);
    await expect(page.locator(".cm-search")).toHaveCount(0);
    await expect(page.locator(".settings-modal")).toBeVisible();

    await page.locator(".settings-close").click();
    await expect(page.locator(".settings-modal")).not.toBeVisible();
    await expect(page.locator(".cm-search")).toHaveCount(0);

    // 模态关闭后 Ctrl+F 正常打开
    await page.keyboard.press(`${MOD}+f`);
    const panel = page.locator(".cm-search");
    await expect(panel).toBeVisible({ timeout: 5_000 });

    // 2) 面板已打开时再开设置（焦点留在查找框）：面板内 Ctrl+F 不得关闭后台面板
    await page.keyboard.press(`${MOD}+,`);
    await expect(page.locator(".settings-modal")).toBeVisible();
    await page.keyboard.press(`${MOD}+f`);
    await expect(panel).toHaveCount(1);
    // Esc 交给顶层设置模态：设置关闭、后台查找面板保留
    await page.keyboard.press("Escape");
    await expect(page.locator(".settings-modal")).not.toBeVisible();
    await expect(panel).toBeVisible();

    // 模态关闭后在面板内 Ctrl+F 恢复开关语义：关闭并回焦编辑器
    await panel.locator('input[name="search"]').focus();
    await page.keyboard.press(`${MOD}+f`);
    await expect(panel).toHaveCount(0);
    await expect(content).toBeFocused();
  });

  test("Ctrl+R 展开替换行，按钮全部替换生效，非法正则只给 inline 提示", async ({ page }) => {
    await replaceDoc(page, "alpha-12 beta-34");
    const host = page.getByTestId("source-mode-editor");
    const content = host.locator(".cm-content");
    await page.keyboard.press(`${MOD}+r`);

    const panel = page.locator(".cm-search");
    await expect(panel).toBeVisible({ timeout: 5_000 });
    const replaceRow = panel.locator(".cm-search-row-replace");
    await expect(replaceRow).toBeVisible();
    await expect(panel.locator('input[name="replace"]')).toBeVisible();
    // 没有查找词时 Ctrl+R 仍聚焦查找框，便于先输入查找内容
    await expect(panel.locator('input[name="search"]')).toBeFocused();
    await expect(panel.locator(".cm-search-toggle")).toHaveAttribute("aria-expanded", "true");

    await panel.locator('input[name="search"]').fill("(?<word>\\w+)-(?<num>\\d+)");
    await panel.locator('input[name="re"]').check();
    await panel.locator('input[name="replace"]').fill("$<num>:$<word>");
    await panel.locator('button[name="replaceAll"]').click();
    await expect(content).toHaveText("12:alpha 34:beta");
    await expect(panel.locator(".cm-search-hint")).toHaveText("已替换 2 处");

    // 非法正则：温和 inline 提示，面板不崩溃、不出现错误态闪烁
    await panel.locator('input[name="search"]').fill("(");
    const hint = panel.locator(".cm-search-hint");
    await expect(hint).toHaveText("正则表达式无效，请检查括号或转义符号");
    await expect(hint).toHaveClass(/cm-search-hint-error/);
    await expect(panel.locator('input[name="search"]')).toHaveAttribute("aria-invalid", "true");
    await expect(panel.locator(".cm-search-count")).toHaveText("");

    // 展开按钮可收起/再展开替换行；关闭按钮关闭并回焦编辑器
    const toggle = panel.locator(".cm-search-toggle");
    await toggle.click();
    await expect(replaceRow).toBeHidden();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(toggle).toHaveAttribute("aria-label", "显示替换");
    await toggle.click();
    await expect(replaceRow).toBeVisible();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await panel.locator('button[name="close"]').click();
    await expect(panel).toHaveCount(0);
    await expect(content).toBeFocused();
  });

  test("窄窗口下面板操作组自动换行、极窄宿主不溢出且关闭按钮可点", async ({ page }) => {
    await page.setViewportSize({ width: 720, height: 700 });
    // 等待布局收敛到窄编辑区（侧栏仍在、大纲隐藏），而不是固定 sleep
    await expect
      .poll(
        () =>
          page.evaluate(
            () =>
              (document.querySelector('[data-testid="source-mode-editor"]') as HTMLElement | null)
                ?.clientWidth ?? 9999,
          ),
        { timeout: 3_000, message: "等待视口缩小后的编辑器宽度收敛" },
      )
      .toBeLessThan(500);

    await page.keyboard.press(`${MOD}+f`);
    const panel = page.locator(".cm-search");
    await expect(panel).toBeVisible({ timeout: 5_000 });

    const readMetrics = () =>
      page.evaluate(() => {
        const root = document.querySelector(".cm-search") as HTMLElement | null;
        if (!root) return null;
        const row = root.querySelector(".cm-search-row-main") as HTMLElement;
        const primary = root.querySelector(".cm-search-primary") as HTMLElement;
        const tools = root.querySelector(".cm-search-tools") as HTMLElement;
        const input = root.querySelector('input[name="search"]') as HTMLElement;
        const close = root.querySelector('button[name="close"]') as HTMLElement;
        const panelBox = (root.closest(".cm-panels") as HTMLElement).getBoundingClientRect();
        const closeBox = close.getBoundingClientRect();
        const primaryBox = primary.getBoundingClientRect();
        const toolsBox = tools.getBoundingClientRect();
        const inputBox = input.getBoundingClientRect();
        return {
          panelLeft: panelBox.left,
          panelRight: panelBox.right,
          panelBottom: panelBox.bottom,
          closeLeft: closeBox.left,
          closeRight: closeBox.right,
          closeBottom: closeBox.bottom,
          primaryBottom: primaryBox.bottom,
          toolsTop: toolsBox.top,
          rowOverflow: row.scrollWidth - row.clientWidth,
          rowWidth: row.clientWidth,
          inputWidth: inputBox.width,
          viewportWidth: window.innerWidth,
        };
      });

    let metrics = await readMetrics();
    expect(metrics, "窄窗口下查找面板未挂载").not.toBeNull();
    // 720px 视口下主行必须真正折行：工具组落到搜索主体下方
    expect(metrics!.toolsTop).toBeGreaterThanOrEqual(metrics!.primaryBottom - 1);
    expect(metrics!.panelLeft).toBeGreaterThanOrEqual(0);
    expect(metrics!.panelRight).toBeLessThanOrEqual(metrics!.viewportWidth + 1);
    expect(metrics!.closeLeft).toBeGreaterThanOrEqual(metrics!.panelLeft - 1);
    expect(metrics!.closeRight).toBeLessThanOrEqual(metrics!.panelRight + 1);
    expect(metrics!.rowOverflow).toBeLessThanOrEqual(1);
    expect(metrics!.inputWidth / metrics!.rowWidth).toBeGreaterThan(0.25);

    // 进一步压缩宿主到极窄分屏宽度：工具组内部与替换行也必须换行，按钮仍在面板内
    await page.evaluate(() => {
      const host = document.querySelector('[data-testid="source-mode-editor"]') as HTMLElement;
      host.style.width = "240px";
    });
    await expect
      .poll(async () => (await readMetrics())?.rowWidth ?? 0, { timeout: 2_000 })
      .toBeLessThan(260);
    await page.keyboard.press(`${MOD}+r`);
    await expect(panel.locator(".cm-search-row-replace")).toBeVisible();
    metrics = await readMetrics();
    expect(metrics!.rowOverflow).toBeLessThanOrEqual(1);
    expect(metrics!.closeLeft).toBeGreaterThanOrEqual(metrics!.panelLeft - 1);
    expect(metrics!.closeRight).toBeLessThanOrEqual(metrics!.panelRight + 1);
    expect(metrics!.closeBottom).toBeLessThanOrEqual(metrics!.panelBottom + 1);

    const replaceMetrics = await page.evaluate(() => {
      const root = document.querySelector(".cm-search") as HTMLElement;
      const row = root.querySelector(".cm-search-row-replace") as HTMLElement;
      const btn = root.querySelector('button[name="replaceAll"]') as HTMLElement;
      const panelBox = (root.closest(".cm-panels") as HTMLElement).getBoundingClientRect();
      const b = btn.getBoundingClientRect();
      return {
        overflow: row.scrollWidth - row.clientWidth,
        btnLeft: b.left,
        btnRight: b.right,
        panelLeft: panelBox.left,
        panelRight: panelBox.right,
      };
    });
    expect(replaceMetrics.overflow).toBeLessThanOrEqual(1);
    expect(replaceMetrics.btnLeft).toBeGreaterThanOrEqual(replaceMetrics.panelLeft - 1);
    expect(replaceMetrics.btnRight).toBeLessThanOrEqual(replaceMetrics.panelRight + 1);

    await panel.locator('button[name="close"]').click();
    await expect(panel).toHaveCount(0);
  });
});
