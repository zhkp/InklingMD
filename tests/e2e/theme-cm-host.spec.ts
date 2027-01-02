// E2E（dev server）：#224 S17 的行为级半边（#310 评审阻塞项 1 的回归防线）+ #472 复核新增：
// 1) 断言「CM 宿主外观必须取自应用 token」——这正是被 @layer base 反转掉的那部分覆盖：
//    App.css 时代这些声明靠特异性/文档序胜出，入层后未层化的 CodeMirror 注入样式恒胜，
//    于是源码模式字体、代码块行号栏底色/文字色、frontmatter 行号栏边框色全部悄悄变值；
// 2) #472 移除 oneDarkTheme 后，墨夜代码块与暗色源码模式必须有 dark facet，且选区 / 搜索面板 /
//    搜索命中不再落回 CM baseTheme 的浅色默认值（#d7d4f0 选区底 + #f5f5f5 黑字面板）；
// 3) 语法高亮按 tag 语义映射：数字 / 布尔 / 属性名的实际 DOM 计算色必须命中对应 --syntax-* token。
//
// 手法：在宿主里临时插一个探针元素，取其 `var(--token)` 的**计算值**作为期望，
// 与被断言元素的同名计算属性逐字符比对。探针与目标在同一作用域解析变量，
// 因此期望值不会硬编码，也不会因主题不同而失效；同时每个用例都断言「默认值确实与 token 不同」，
// 保证断言本身有区分力（非空转）。

import { test, expect, type Page } from "@playwright/test";
import { openMockWorkspace, openFile, insertCodeBlock, openSettings, MOD } from "./helpers";

type Rgba = [number, number, number, number];

function parseCssColor(value: string): Rgba {
  const m = /rgba?\(([^)]+)\)/.exec(value);
  if (!m) throw new Error(`无法解析计算色：${value}`);
  const parts = m[1].split(/[,\s/]+/).filter(Boolean).map(Number);
  return [parts[0], parts[1], parts[2], parts[3] ?? 1];
}

function over(fg: Rgba, bg: Rgba): Rgba {
  const a = fg[3];
  return [
    fg[0] * a + bg[0] * (1 - a),
    fg[1] * a + bg[1] * (1 - a),
    fg[2] * a + bg[2] * (1 - a),
    1,
  ];
}

function contrastRatio(fg: string, bg: string, backdrop: string): number {
  const bgSolid = over(parseCssColor(bg), parseCssColor(backdrop));
  const fgColor = parseCssColor(fg);
  const fgSolid = fgColor[3] < 1 ? over(fgColor, bgSolid) : fgColor;
  const lum = (c: Rgba) => {
    const f = (v: number) => {
      const n = v / 255;
      return n <= 0.04045 ? n / 12.92 : Math.pow((n + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]);
  };
  const l1 = lum(fgSolid);
  const l2 = lum(bgSolid);
  const [hi, lo] = l1 > l2 ? [l1, l2] : [l2, l1];
  return (hi + 0.05) / (lo + 0.05);
}

/**
 * #343：等「宿主 + 指定节点」都真的在 DOM 里，而不是只等一个更外层的节点可见。
 *
 * 复现到的 flake：`S17e` 在 Windows CI 上偶发 `Received: null`（信息是「代码块 CM 宿主未挂载」）。
 * 机制：`insertCodeBlock` 只等到 `.code-block` 可见，用例随即一次性读 `.cm-cursor`/`.cm-content`
 * —— 而 CodeMirror 是**分帧绘制**的（光标属 drawSelection 图层），机器负载高时那一帧还没画出来 ⇒ 读到 null。
 *
 * 轮询而不是一次性读，并把**缺哪个节点**带进失败信息（比 `Received: null` 可诊断）。
 */
async function waitNodes(page: Page, rootSelector: string, selectors: string[]): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate(
          ({ root, sels }) => {
            const el = document.querySelector(root);
            if (!el) return `缺宿主 ${root}`;
            for (const s of sels) if (!el.querySelector(s)) return `缺节点 ${s}`;
            return "ready";
          },
          { root: rootSelector, sels: selectors },
        ),
      { timeout: 15_000, message: `等待 ${rootSelector} 下的 ${selectors.join(" / ")}` },
    )
    .toBe("ready");
}

/** 代码块 CM 宿主就绪（可再等更深的图层，如光标层） */
const waitCodeBlockCm = (page: Page, extra: string[] = []) =>
  waitNodes(page, ".code-block", [".code-block-cm .cm-editor", ".cm-content", ...extra]);

/** 读取当前选区背景 + 文字色 + 宿主底色（全部计算值）与 dark facet 状态 */
async function readSelection(page: Page, hostSelector: string, bgVar: string) {
  return page.evaluate(
    ({ hostSel, bgVarName }) => {
      const host = document.querySelector(hostSel) as HTMLElement | null;
      const editor = host?.querySelector(".cm-editor") as HTMLElement | null;
      const sel = host?.querySelector(".cm-selectionLayer .cm-selectionBackground") as HTMLElement | null;
      const content = host?.querySelector(".cm-content") as HTMLElement | null;
      if (!host || !editor || !sel || !content) return null;
      const probe = document.createElement("span");
      probe.style.backgroundColor = `var(${bgVarName})`;
      host.appendChild(probe);
      const backdrop = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return {
        selectionBg: getComputedStyle(sel).backgroundColor,
        textColor: getComputedStyle(content).color,
        backdrop,
      };
    },
    { hostSel: hostSelector, bgVarName: bgVar },
  );
}

test.describe("S17 CM 宿主外观取自应用 token（#310 阻塞项 1 / #472 复核）", () => {
  test.beforeEach(async ({ page }) => {
    await openMockWorkspace(page);
  });

  test("S17a 代码块：行号栏底色/文字色与编辑器底色来自 --code-block-*，不被 CM baseTheme 压过", async ({
    page,
  }) => {
    await openFile(page, "readme.md");
    await insertCodeBlock(page);
    // #343：轮询到「编辑器 + content + 行号栏」都在（而不是只等 editor 可见）
    await waitCodeBlockCm(page, [".cm-gutters"]);
    // 可见性断言保持原样：本用例守的就是行号栏，`waitCodeBlockCm` 只判「在 DOM 里」（querySelector），
    // 若行号栏存在但被 display:none/零尺寸掉，它仍会返回 ready，而下面 getComputedStyle 照样取得值 ⇒
    // 「行号栏被隐藏」这类回归会静默溜过。两条都留（`.cm-editor` 是新增的额外守卫，可见性断言自带自动重试）。
    await expect(page.locator(".code-block-cm .cm-gutters")).toBeVisible({ timeout: 10_000 });
    await expect(page.locator(".code-block-cm .cm-editor")).toBeVisible({ timeout: 10_000 });

    const r = await page.evaluate(() => {
      const block = document.querySelector(".code-block") as HTMLElement | null;
      const gutters = block?.querySelector(".cm-gutters") as HTMLElement | null;
      const editor = block?.querySelector(".cm-editor") as HTMLElement | null;
      if (!block || !gutters || !editor) return null;
      const probe = document.createElement("span");
      probe.style.cssText =
        "color: var(--code-block-muted); background-color: var(--code-block-gutter-bg);";
      const probe2 = document.createElement("span");
      probe2.style.cssText = "background-color: var(--code-block-bg);";
      block.append(probe, probe2);
      const out = {
        expectedGutterColor: getComputedStyle(probe).color,
        expectedGutterBg: getComputedStyle(probe).backgroundColor,
        expectedEditorBg: getComputedStyle(probe2).backgroundColor,
        gutterColor: getComputedStyle(gutters).color,
        gutterBg: getComputedStyle(gutters).backgroundColor,
        editorBg: getComputedStyle(editor).backgroundColor,
        codeTheme: block.dataset.codeTheme ?? null,
      };
      probe.remove();
      probe2.remove();
      return out;
    });
    expect(r, "代码块 CM 宿主未挂载").not.toBeNull();

    // 默认 codeBlockTheme = light（#477 暖纸「纸页」）；移除 oneDarkTheme 后，若宿主主题失效
    // 会落回 CM baseTheme 的 `&light .cm-gutters`（#f5f5f5 底 / #6c6c6c 字），故用该默认值做区分力对照。
    expect(r!.codeTheme, "默认代码高亮主题应为 light").toBe("light");
    expect(r!.expectedGutterColor).not.toBe("rgb(108, 108, 108)");
    expect(
      r!.gutterColor,
      "行号栏文字色必须来自 --code-block-muted（CM baseTheme 的 #6c6c6c 说明宿主主题被压过）",
    ).toBe(r!.expectedGutterColor);
    expect(r!.gutterBg, "行号栏底色必须来自 --code-block-gutter-bg").toBe(r!.expectedGutterBg);
    expect(r!.editorBg, "编辑器底色必须来自 --code-block-bg").toBe(r!.expectedEditorBg);
  });

  // #313：编辑器文字色的权威必须仍在应用 token 上。
  // 手法更贴近真实可达路径（#225 的主题就是「覆盖元素级 token」）：在宿主上直接覆写 token，
  // 断言编辑器文字色跟着变 —— 修复前（`color` 留在 `&`，0-1-0）会被后挂载的 `&{color}` 压过。
  test("S17d 代码块：编辑器文字色跟随 --code-block-text（不被主题扩展夺权）", async ({ page }) => {
    await openFile(page, "readme.md");
    await insertCodeBlock(page);
    // #343：轮询到宿主完整挂载（editor + content），再读文字色
    await waitCodeBlockCm(page);
    await expect(page.locator(".code-block-cm .cm-editor")).toBeVisible({ timeout: 10_000 });

    const r = await page.evaluate(() => {
      const block = document.querySelector(".code-block") as HTMLElement | null;
      const editor = block?.querySelector(".cm-editor") as HTMLElement | null;
      if (!block || !editor) return null;
      const before = getComputedStyle(editor).color;
      // 模拟主题覆盖：宿主上覆写元素级 token
      block.style.setProperty("--code-block-text", "rgb(18, 52, 86)");
      const after = getComputedStyle(editor).color;
      block.style.removeProperty("--code-block-text");
      return { before, after, codeTheme: block.dataset.codeTheme ?? null };
    });
    expect(r, "代码块 CM 宿主未挂载").not.toBeNull();

    expect(r!.codeTheme, "默认代码高亮主题应为 light").toBe("light");
    expect(r!.after, "编辑器文字色必须跟随 --code-block-text").toBe("rgb(18, 52, 86)");
    expect(r!.after, "断言必须有区分力（token 覆写后取值应变化）").not.toBe(r!.before);
  });

  // #325：同一 token 在 CM 宿主里「一半生效、一半静默无效」的收口。
  // 光标：提升到 0-3-0 后必须跟随 token；caret：明示归 CodeMirror（只读态 `!important`，特异性赢不了），
  // 故断言**不跟随** —— 两条都写成断言，归属才不会再漂。
  test("S17e 代码块：光标边框跟随 --code-block-focus；caret 明确归 CodeMirror", async ({ page }) => {
    await openFile(page, "readme.md");
    await insertCodeBlock(page);
    // #343：本用例要读 `.cm-cursor`（drawSelection 图层，分帧绘制）—— 必须轮询到它在 DOM 里，
    // 只等 `.cm-editor` 可见后立刻一次性读，Windows CI 上偶发 `Received: null`。
    await waitCodeBlockCm(page, [".cm-cursor, .cm-dropCursor"]);
    await expect(page.locator(".code-block-cm .cm-editor")).toBeVisible({ timeout: 10_000 });

    const r = await page.evaluate(() => {
      const block = document.querySelector(".code-block") as HTMLElement | null;
      const cursor = block?.querySelector(".cm-cursor, .cm-dropCursor") as HTMLElement | null;
      const content = block?.querySelector(".cm-content") as HTMLElement | null;
      if (!block || !cursor || !content) return null;
      const before = getComputedStyle(cursor).borderLeftColor;
      const beforeCaret = getComputedStyle(content).caretColor;
      block.style.setProperty("--code-block-focus", "rgb(255, 0, 255)");
      const after = getComputedStyle(cursor).borderLeftColor;
      const afterCaret = getComputedStyle(content).caretColor;
      block.style.removeProperty("--code-block-focus");
      return {
        before,
        after,
        beforeCaret,
        afterCaret,
        codeTheme: block.dataset.codeTheme ?? null,
      };
    });
    expect(r, "代码块 CM 宿主未挂载").not.toBeNull();
    expect(r!.codeTheme, "默认代码高亮主题应为 light").toBe("light");

    // 光标边框：跟随 token（CM baseTheme 的 `.cm-cursor` 为 0-1-0，宿主主题必须压过它）。
    expect(r!.after, "光标边框色必须跟随 --code-block-focus").toBe("rgb(255, 0, 255)");
    expect(r!.after, "断言必须有区分力（token 覆写后取值应变化）").not.toBe(r!.before);

    // caret：归 CodeMirror（只读态 `caretColor: transparent !important`）→ 覆写 token 后读数不变
    expect(r!.afterCaret, "caret 由 CodeMirror 拥有，不应随 token 变化").toBe(r!.beforeCaret);
  });

  test("S17b 源码模式：字体来自 --editor-font、编辑器撑满宿主高度", async ({ page }) => {
    await openFile(page, "readme.md");
    await page.keyboard.press(`${MOD}+Alt+KeyS`);
    const host = page.getByTestId("source-mode-editor");
    await expect(host.locator(".cm-editor")).toBeVisible({ timeout: 5_000 });
    // #343 同类：源码模式宿主也要等内部节点齐（scroller / host 容器）再读尺寸
    await waitNodes(page, '[data-testid="source-mode-editor"]', [
      ".cm-editor",
      ".cm-scroller",
      ".source-mode-cm-host",
    ]);

    const r = await page.evaluate(() => {
      const hostEl = document.querySelector(".source-mode-editor") as HTMLElement | null;
      const editor = hostEl?.querySelector(".cm-editor") as HTMLElement | null;
      const scroller = hostEl?.querySelector(".cm-scroller") as HTMLElement | null;
      const cmHost = hostEl?.querySelector(".source-mode-cm-host") as HTMLElement | null;
      if (!hostEl || !editor || !scroller || !cmHost) return null;
      const probe = document.createElement("span");
      probe.style.fontFamily = "var(--editor-font)";
      hostEl.appendChild(probe);
      const expectedFont = getComputedStyle(probe).fontFamily;
      probe.remove();
      return {
        expectedFont,
        actualFont: getComputedStyle(scroller).fontFamily,
        editorHeight: editor.getBoundingClientRect().height,
        cmHostHeight: cmHost.getBoundingClientRect().height,
      };
    });
    expect(r, "源码模式 CM 宿主未挂载").not.toBeNull();

    // --editor-font 是系统字体栈，与 CodeMirror baseTheme 的 monospace 明显不同：
    // 若声明被压过，这里读到的就是 "monospace"。
    expect(r!.expectedFont).not.toBe("monospace");
    expect(r!.actualFont, "源码模式字体必须来自 --editor-font").toBe(r!.expectedFont);
    expect(
      Math.abs(r!.editorHeight - r!.cmHostHeight),
      "编辑器应撑满 .source-mode-cm-host（原 App.css height:100% 已迁入 CM 主题）",
    ).toBeLessThanOrEqual(2);
  });

  test("S17c frontmatter（dark）：行号栏右边框色来自 --content-frontmatter-gutter-border", async ({
    page,
  }) => {
    await openFile(page, "frontmatter-demo.md");
    await expect(page.locator(".frontmatter-cm .cm-editor")).toBeVisible({ timeout: 10_000 });
    // #343 同类：frontmatter 宿主要等行号栏也在，再切主题并读边框色
    await waitNodes(page, ".frontmatter-block", [".cm-editor", ".cm-gutters"]);
    // 切深色：light 下 --content-frontmatter-gutter-border 就等于 --border，不具区分力
    await page.locator('.topbar-btn[title="主题"]').click();
    await page.locator(".export-item", { hasText: "深色" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");

    const r = await page.evaluate(() => {
      const block = document.querySelector(".frontmatter-block") as HTMLElement | null;
      const gutters = block?.querySelector(".cm-gutters") as HTMLElement | null;
      if (!block || !gutters) return null;
      const probe = document.createElement("span");
      probe.style.borderRight = "1px solid var(--content-frontmatter-gutter-border)";
      const probe2 = document.createElement("span");
      probe2.style.borderRight = "1px solid var(--border)";
      block.append(probe, probe2);
      const out = {
        expected: getComputedStyle(probe).borderRightColor,
        borderOnly: getComputedStyle(probe2).borderRightColor,
        actual: getComputedStyle(gutters).borderRightColor,
      };
      probe.remove();
      probe2.remove();
      return out;
    });
    expect(r, "frontmatter CM 宿主未挂载").not.toBeNull();

    // 两个 token 在 dark 下取值不同（#343f39 vs #2b3531），断言才有区分力
    expect(r!.expected).not.toBe(r!.borderOnly);
    expect(
      r!.actual,
      "frontmatter 行号栏边框色必须来自 --content-frontmatter-gutter-border",
    ).toBe(r!.expected);
  });

  // #472 阻塞项 1：移除 oneDarkTheme 后必须恢复 dark facet，并用应用 token 覆盖选区/面板基础样式
  test("S17f 墨夜代码块：选中文本与选区底对比度 ≥4.5，dark facet 生效", async ({ page }) => {
    await openFile(page, "readme.md");
    // #477 起默认代码块主题为 light（纸页）；显式切到 oneDark 保留墨夜 dark facet 覆盖
    await openSettings(page);
    await page.locator(".settings-select").selectOption("oneDark");
    await page.locator(".settings-backdrop").click({ position: { x: 5, y: 5 } });
    await insertCodeBlock(page);
    await expect(page.locator(".code-block")).toHaveAttribute("data-code-theme", "oneDark");
    await waitCodeBlockCm(page);
    await expect(page.locator(".code-block-cm .cm-editor")).toBeVisible({ timeout: 10_000 });
    await page.locator(".code-block-cm .cm-content").click();
    await page.keyboard.type("const value = 1;");
    // 代码块键位不含 defaultKeymap（无 Mod-a selectAll），用行首/行尾选择整行
    await page.keyboard.press("End");
    await page.keyboard.press("Shift+Home");
    await waitCodeBlockCm(page, [".cm-selectionLayer .cm-selectionBackground"]);

    const r = await readSelection(page, ".code-block", "--code-block-bg");
    expect(r, "代码块选区未渲染（drawSelection 图层缺失）").not.toBeNull();
    // 修复前：选区底为 CM baseTheme 的浅色 #d7d4f0，与墨夜文字对比度约 1.02:1
    expect(r!.selectionBg, "选区底仍落回 CM baseTheme 浅色值 #d7d4f0").not.toBe("rgb(215, 212, 240)");
    const ratio = contrastRatio(r!.textColor, r!.selectionBg, r!.backdrop);
    expect(ratio, `墨夜代码块选中文字对比度 ${ratio.toFixed(2)}:1 < 4.5`).toBeGreaterThanOrEqual(4.5);
  });

  // #472 阻塞项 1：暗色源码模式的选区与 Ctrl+F 搜索面板跟随应用主题
  test("S17g 暗色源码模式：选区对比度 ≥4.5、搜索面板为深色且文字达 AA", async ({ page }) => {
    await openFile(page, "readme.md");
    await page.locator('.topbar-btn[title="主题"]').click();
    await page.locator(".export-item", { hasText: "深色" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await page.keyboard.press(`${MOD}+Alt+KeyS`);
    const host = page.getByTestId("source-mode-editor");
    await expect(host.locator(".cm-editor")).toBeVisible({ timeout: 5_000 });
    await waitNodes(page, '[data-testid="source-mode-editor"]', [".cm-editor", ".cm-content"]);

    await host.locator(".cm-content").click();
    await page.keyboard.press(`${MOD}+a`);
    await waitNodes(page, '[data-testid="source-mode-editor"]', [
      ".cm-selectionLayer .cm-selectionBackground",
    ]);

    const sel = await readSelection(page, '[data-testid="source-mode-editor"]', "--editor-bg");
    expect(sel, "源码模式选区未渲染").not.toBeNull();
    expect(sel!.selectionBg, "选区底仍落回 CM baseTheme 浅色值 #d7d4f0").not.toBe("rgb(215, 212, 240)");
    const selRatio = contrastRatio(sel!.textColor, sel!.selectionBg, sel!.backdrop);
    expect(selRatio, `暗色源码模式选中文字对比度 ${selRatio.toFixed(2)}:1 < 4.5`).toBeGreaterThanOrEqual(4.5);

    // Ctrl+F 打开 CM 搜索面板
    await page.keyboard.press(`${MOD}+f`);
    const panels = host.locator(".cm-panels");
    await expect(panels).toBeVisible({ timeout: 5_000 });
    await waitNodes(page, '[data-testid="source-mode-editor"]', [".cm-panels", ".cm-textfield"]);

    const p = await page.evaluate(() => {
      const hostEl = document.querySelector('[data-testid="source-mode-editor"]') as HTMLElement | null;
      const panel = hostEl?.querySelector(".cm-panels") as HTMLElement | null;
      const input = hostEl?.querySelector(".cm-textfield") as HTMLElement | null;
      if (!hostEl || !panel || !input) return null;
      return {
        panelBg: getComputedStyle(panel).backgroundColor,
        panelColor: getComputedStyle(panel).color,
        inputBg: getComputedStyle(input).backgroundColor,
        inputColor: getComputedStyle(input).color,
      };
    });
    expect(p, "源码模式搜索面板未挂载").not.toBeNull();
    // 修复前：无 dark facet + 无显式覆盖 → 面板 #f5f5f5 黑字 / 输入框白底
    expect(p!.panelBg, "暗色源码模式搜索面板仍是 baseTheme 浅色 #f5f5f5").not.toBe("rgb(245, 245, 245)");
    expect(p!.panelColor, "暗色源码模式搜索面板文字仍是黑色").not.toBe("rgb(0, 0, 0)");
    expect(p!.inputBg, "暗色源码模式搜索输入框仍是白底").not.toBe("rgb(255, 255, 255)");
    const panelRatio = contrastRatio(p!.panelColor, p!.panelBg, p!.panelBg);
    const inputRatio = contrastRatio(p!.inputColor, p!.inputBg, p!.panelBg);
    expect(panelRatio, `搜索面板文字对比度 ${panelRatio.toFixed(2)}:1 < 4.5`).toBeGreaterThanOrEqual(4.5);
    expect(inputRatio, `搜索输入框文字对比度 ${inputRatio.toFixed(2)}:1 < 4.5`).toBeGreaterThanOrEqual(4.5);
  });

  // #472 阻塞项 2：数字 / 布尔 / 属性名的真实 DOM 计算色命中对应 --syntax-* token
  test("S17h 语法高亮：数字/布尔命中 --syntax-number，属性名命中 --syntax-property", async ({
    page,
  }) => {
    await openFile(page, "readme.md");
    await insertCodeBlock(page);
    await waitCodeBlockCm(page);
    await page.locator(".code-block-lang").click();
    await page.locator('.code-block-lang-menu [data-lang-option="javascript"]').click();
    await page.locator(".code-block-cm .cm-content").click();
    await page.keyboard.type("const obj = { key: 1, ok: true };");
    await expect
      .poll(
        () =>
          page.evaluate(() => {
            const line = document.querySelector(".code-block .cm-line");
            return line ? line.querySelectorAll("span").length : 0;
          }),
        { timeout: 10_000, message: "等待 JS 语法高亮 span 渲染" },
      )
      .toBeGreaterThan(4);

    const r = await page.evaluate(() => {
      const block = document.querySelector(".code-block") as HTMLElement | null;
      const line = block?.querySelector(".cm-line") as HTMLElement | null;
      if (!block || !line) return null;
      const probe = (token: string) => {
        const s = document.createElement("span");
        s.style.color = `var(${token})`;
        block.appendChild(s);
        const c = getComputedStyle(s).color;
        s.remove();
        return c;
      };
      const spans = [...line.querySelectorAll("span")].map((s) => ({
        text: s.textContent ?? "",
        color: getComputedStyle(s).color,
      }));
      return {
        number: probe("--syntax-number"),
        property: probe("--syntax-property"),
        type: probe("--syntax-type"),
        spans,
      };
    });
    expect(r, "代码块未挂载").not.toBeNull();
    const find = (text: string) => r!.spans.filter((s) => s.text === text).map((s) => s.color);
    const numberColors = find("1");
    const boolColors = find("true");
    const propColors = find("key");
    expect(numberColors.length, "未找到数字 token span").toBeGreaterThan(0);
    expect(boolColors.length, "未找到布尔 token span").toBeGreaterThan(0);
    expect(propColors.length, "未找到属性名 token span").toBeGreaterThan(0);
    for (const c of numberColors) expect(c, "数字应使用 --syntax-number").toBe(r!.number);
    for (const c of boolColors) expect(c, "布尔应使用 --syntax-number").toBe(r!.number);
    for (const c of propColors) expect(c, "属性名应使用 --syntax-property").toBe(r!.property);
    expect(r!.number, "代码块色板中 --syntax-number 不应等于 --syntax-type").not.toBe(r!.type);
  });

  // #472 第二轮评审阻塞项 1：frontmatter 的 dark facet 必须随主题实时切换（不重开文件）
  test("S17j frontmatter：主题实时切换更新 dark facet，切回浅色无残留", async ({ page }) => {
    await openFile(page, "frontmatter-demo.md");
    await expect(page.locator(".frontmatter-cm .cm-editor")).toBeVisible({ timeout: 10_000 });
    await waitNodes(page, ".frontmatter-block", [".cm-editor", ".cm-content", ".cm-gutters"]);

    const read = () =>
      page.evaluate(() => {
        const block = document.querySelector(".frontmatter-block") as HTMLElement | null;
        const editor = block?.querySelector(".cm-editor") as HTMLElement | null;
        const content = block?.querySelector(".cm-content") as HTMLElement | null;
        if (!block || !editor || !content) return null;
        const probe = document.createElement("span");
        probe.style.backgroundColor = "var(--bg-subtle)";
        block.appendChild(probe);
        const backdrop = getComputedStyle(probe).backgroundColor;
        probe.remove();
        return {
          theme: document.documentElement.getAttribute("data-theme"),
          caret: getComputedStyle(content).caretColor,
          color: getComputedStyle(content).color,
          backdrop,
          // 去掉焦点态类，只比较 baseTheme/dark facet 带来的类差异
          editorClass: editor.className
            .split(/\s+/)
            .filter((c) => c && c !== "cm-focused")
            .sort()
            .join(" "),
        };
      });

    const light = await read();
    expect(light, "frontmatter CM 宿主未挂载").not.toBeNull();
    expect(light!.theme).toBe("light");
    expect(light!.caret, "浅色下 frontmatter 光标应为黑色（CM &light 规则）").toBe("rgb(0, 0, 0)");
    const lightRatio = contrastRatio(light!.color, light!.backdrop, light!.backdrop);
    expect(lightRatio, `浅色 frontmatter 文字对比度 ${lightRatio.toFixed(2)}:1 < 4.5`).toBeGreaterThanOrEqual(4.5);

    // 不重开文件，主题菜单切深色
    await page.locator('.topbar-btn[title="主题"]').click();
    await page.locator('[data-theme-option="builtin:dark"]').click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await expect
      .poll(async () => (await read())?.caret, { timeout: 5_000, message: "等待 frontmatter dark facet 重配" })
      .toBe("rgb(255, 255, 255)");

    const dark = await read();
    expect(dark!.caret, "深色下 frontmatter 光标应翻白（dark facet 已重配）").toBe("rgb(255, 255, 255)");
    expect(dark!.backdrop, "frontmatter 背景应随主题变深").not.toBe(light!.backdrop);
    expect(dark!.editorClass, "dark facet 应改变 CM baseTheme 类").not.toBe(light!.editorClass);
    const darkRatio = contrastRatio(dark!.color, dark!.backdrop, dark!.backdrop);
    expect(darkRatio, `深色 frontmatter 文字对比度 ${darkRatio.toFixed(2)}:1 < 4.5`).toBeGreaterThanOrEqual(4.5);

    // 切回浅色：不能残留 dark facet
    await page.locator('.topbar-btn[title="主题"]').click();
    await page.locator('[data-theme-option="builtin:light"]').click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    await expect
      .poll(async () => (await read())?.caret, { timeout: 5_000, message: "等待 frontmatter dark facet 移除" })
      .toBe("rgb(0, 0, 0)");
    const back = await read();
    expect(back!.caret, "切回浅色后光标应回到黑色").toBe("rgb(0, 0, 0)");
    expect(back!.editorClass, "切回浅色后不应残留 dark facet 类").toBe(light!.editorClass);
  });

  // #472 第二轮评审阻塞项 2：非选中搜索命中沿用 --syntax-*，命中底透明度必须让每个语法色都达 AA
  test("S17i 源码模式非选中搜索命中：浅/深色下命中文字对比度 ≥4.5", async ({ page }) => {
    await openFile(page, "readme.md");
    await page.keyboard.press(`${MOD}+Alt+KeyS`);
    const host = page.getByTestId("source-mode-editor");
    await expect(host.locator(".cm-editor")).toBeVisible({ timeout: 5_000 });
    await waitNodes(page, '[data-testid="source-mode-editor"]', [".cm-editor", ".cm-content"]);

    await host.locator(".cm-content").click();
    await page.keyboard.press(`${MOD}+a`);
    await page.keyboard.type("# alpha alpha");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await page.keyboard.type("<!-- alpha comment -->");
    await page.keyboard.press(`${MOD}+f`);
    await expect(host.locator(".cm-panels")).toBeVisible({ timeout: 5_000 });
    // CM 搜索面板在 change/keyup 时提交查询：fill 后补一次按键触发 commit
    // （直接 type 可能因面板自动聚焦的帧时序把字符打进编辑器）
    const searchInput = host.locator(".cm-textfield").first();
    await searchInput.fill("alpha");
    await searchInput.press("End");
    await expect
      .poll(() => host.locator(".cm-searchMatch:not(.cm-searchMatch-selected)").count(), {
        timeout: 10_000,
        message: "等待非选中搜索命中渲染",
      })
      .toBeGreaterThan(0);

    const readMatches = () =>
      page.evaluate(() => {
        const hostEl = document.querySelector(
          '[data-testid="source-mode-editor"]',
        ) as HTMLElement | null;
        if (!hostEl) return null;
        const probe = document.createElement("span");
        probe.style.backgroundColor = "var(--editor-bg)";
        hostEl.appendChild(probe);
        const backdrop = getComputedStyle(probe).backgroundColor;
        probe.remove();
        const marks = [
          ...hostEl.querySelectorAll(".cm-searchMatch:not(.cm-searchMatch-selected)"),
        ] as HTMLElement[];
        const samples: { text: string; color: string; bg: string }[] = [];
        for (const mark of marks) {
          const markBg = getComputedStyle(mark).backgroundColor;
          const walker = document.createTreeWalker(mark, NodeFilter.SHOW_TEXT);
          let node = walker.nextNode();
          while (node) {
            const text = (node.textContent ?? "").trim();
            const el = node.parentElement;
            if (text && el) {
              samples.push({ text, color: getComputedStyle(el).color, bg: markBg });
            }
            node = walker.nextNode();
          }
        }
        return { backdrop, samples };
      });

    const assertMatches = async (label: string) => {
      const r = await readMatches();
      expect(r, "源码模式宿主未挂载").not.toBeNull();
      const samples = r!.samples.filter((s) => s.text.includes("alpha"));
      expect(samples.length, `${label} 未找到命中文字样本`).toBeGreaterThanOrEqual(2);
      // 命中文字仍沿用语法色（至少关键字/注释两种），证明不是靠统一前景色绕过
      expect(new Set(samples.map((s) => s.color)).size, `${label} 应出现多种语法色`).toBeGreaterThanOrEqual(2);
      for (const s of samples) {
        const ratio = contrastRatio(s.color, s.bg, r!.backdrop);
        expect(
          ratio,
          `${label} 命中「${s.text}」颜色 ${s.color} on ${s.bg} 对比度 ${ratio.toFixed(2)}:1 < 4.5`,
        ).toBeGreaterThanOrEqual(4.5);
      }
      return samples;
    };

    const lightSamples = await assertMatches("浅色源码模式");
    const lightColors = new Set(lightSamples.map((s) => s.color));

    await page.locator('.topbar-btn[title="主题"]').click();
    await page.locator('[data-theme-option="builtin:dark"]').click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await expect
      .poll(async () => {
        const r = await readMatches();
        return r ? r.samples.filter((s) => !lightColors.has(s.color)).length : 0;
      }, { timeout: 5_000, message: "等待命中文字切换到深色语法色板" })
      .toBeGreaterThan(0);

    await assertMatches("深色源码模式");
  });
});
