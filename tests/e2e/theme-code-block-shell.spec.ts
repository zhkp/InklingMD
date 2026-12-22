/**
 * #477 E2E：预装 Typora 主题与自定义 Typora 主题下，代码块外壳始终由应用设计体系统一拥有。
 *
 * 断言：
 * - notion / notion-dark / lapis / drake / drake-dark / 用户导入主题下 `.code-block` 计算样式：
 *   圆角 11px（--radius-md）、1px 边框、边框/底色来自 --code-block-* token、工具栏带内高光；
 * - 无 ::before / ::after 装饰（lapis 的 `.md-fences:before` 曾在卡片内顶部撑出空行）；
 * - 代码区第一行相对卡片顶部（.code-block）的纵向位置与内置基线一致（无额外顶部空白/内边距泄漏）；
 * - 主题切换（内置基线 ↔ 预装主题 ↔ 自定义主题）无需刷新、外壳样式一致；
 * - 自定义主题可通过 `--code-block-*` 自定义属性 token 表达代码块配色。
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test, expect, type Page } from "@playwright/test";
import { openFile, openMockWorkspace, insertCodeBlock } from "./helpers";
import type { MockThemeSeed } from "../../src/lib/mockThemes";

const APP_THEMES_ROOT = "/mock-appdata/themes";
const BUNDLED_ROOT = "/mock-resource/themes";
const REPO_THEMES_DIR = join("src-tauri", "resources", "themes");
const CUSTOM_THEME_ID = "user:custom-shell";

const CUSTOM_THEME_CSS = `:root { --custom-accent: #0d6e63; }
#write { padding: 24px; }
div { color: rgb(255, 0, 0); }
.md-math-block { color: rgb(0, 0, 255); }
button { display: none; }
select { visibility: hidden; }
.md-fences * { display: none; }
.md-fences div { visibility: hidden; }
.md-fences .md-lang { display: none; padding: 0; }
.md-fences .md-lang::before { content: "x"; display: block; }
.md-fences:before {
  content: " ";
  display: block;
  width: 100%;
  margin-bottom: -7px;
}
.md-fences {
  border: none;
  border-radius: 2px;
  padding: 0.5rem;
  background: #f7f6f3;
  color: #ec5757;
  --code-block-bg: #fefcf7;
}
.code-block-toolbar { display: none; }
.code-block-copy { display: none; }
.code-block-copy::before { content: "x"; display: block; }
.code-block-cm { padding: 42px; }
`;

function seed(): MockThemeSeed {
  const files: Record<string, string> = {};
  for (const name of readdirSync(REPO_THEMES_DIR)) {
    if (!name.endsWith(".css") && name !== "manifest.json") continue;
    files[`${BUNDLED_ROOT}/${name}`] = readFileSync(join(REPO_THEMES_DIR, name), "utf8");
  }
  files[`${APP_THEMES_ROOT}/custom-shell.css`] = CUSTOM_THEME_CSS;
  return { root: APP_THEMES_ROOT, bundledRoot: BUNDLED_ROOT, files };
}

async function seedThemes(page: Page): Promise<void> {
  await page.addInitScript((seedData) => {
    (window as unknown as { __inklingThemesMock?: unknown }).__inklingThemesMock = seedData;
  }, seed());
}

interface CardProbe {
  radius: string;
  borderWidth: string;
  borderColor: string;
  expectedBorderColor: string;
  bg: string;
  expectedBg: string;
  toolbarShadow: string;
  cmPadding: string;
  beforeContent: string;
  afterContent: string;
  lineTop: number | null;
  codeTheme: string | null;
}

async function readCard(page: Page): Promise<CardProbe | null> {
  return page.evaluate(() => {
    const block = document.querySelector(".code-block") as HTMLElement | null;
    if (!block) return null;
    const probe = document.createElement("span");
    probe.style.cssText =
      "background-color: var(--code-block-bg); border: 1px solid var(--code-block-border);";
    block.appendChild(probe);
    const probeCs = getComputedStyle(probe);
    const expectedBg = probeCs.backgroundColor;
    const expectedBorderColor = probeCs.borderTopColor;
    probe.remove();

    const cs = getComputedStyle(block);
    const toolbar = block.querySelector(".code-block-toolbar") as HTMLElement | null;
    const cm = block.querySelector(".code-block-cm") as HTMLElement | null;
    const firstLine = block.querySelector(".cm-line") as HTMLElement | null;
    return {
      radius: cs.borderTopLeftRadius,
      borderWidth: cs.borderTopWidth,
      borderColor: cs.borderTopColor,
      expectedBorderColor,
      bg: cs.backgroundColor,
      expectedBg,
      toolbarShadow: toolbar ? getComputedStyle(toolbar).boxShadow : "none",
      cmPadding: cm ? getComputedStyle(cm).paddingTop : "",
      beforeContent: getComputedStyle(block, "::before").content,
      afterContent: getComputedStyle(block, "::after").content,
      // #477 复核：基准取卡片顶部（.code-block）而非 .code-block-cm —— 顶部 padding /
      // 工具栏上方伪元素等外壳内部空白都会改变该距离，相对 .code-block-cm 会漏检
      lineTop:
        firstLine
          ? Math.round(
              (firstLine.getBoundingClientRect().top - block.getBoundingClientRect().top) * 100,
            ) / 100
          : null,
      codeTheme: block.dataset.codeTheme ?? null,
    };
  });
}

async function switchTheme(page: Page, id: string, mode: "light" | "dark"): Promise<void> {
  const beforeCss = await page.evaluate(
    () => document.getElementById("inkling-theme")?.textContent ?? "",
  );
  await page.locator('.topbar-btn[title="主题"]').click();
  await expect(page.locator(`[data-theme-option="${id}"]`)).toBeVisible();
  await page.locator(`[data-theme-option="${id}"]`).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme-id", id);
  await expect(page.locator("html")).toHaveAttribute("data-theme", mode);
  const currentCss = () =>
    page.evaluate(() => document.getElementById("inkling-theme")?.textContent ?? "");
  // 主题样式经微任务注入：等注入内容真正切到新主题（或内置基线清空）
  if (id.startsWith("bundled:") || id.startsWith("user:")) {
    await expect
      .poll(currentCss, { timeout: 10_000, message: `等待主题 ${id} 的样式注入` })
      .not.toBe(beforeCss);
    await expect
      .poll(currentCss, { timeout: 10_000, message: `等待主题 ${id} 进入 @layer theme` })
      .toContain("@layer theme");
  } else {
    await expect
      .poll(currentCss, { timeout: 5_000, message: "等待内置基线卸载主题样式" })
      .toBe("");
  }
  // 等一帧让样式重算与布局收敛后再读计算样式
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
}

function assertShell(card: CardProbe | null, label: string): CardProbe {
  expect(card, `${label} 代码块未挂载`).not.toBeNull();
  expect(card!.radius, `${label} 代码块圆角应为 --radius-md (11px)`).toBe("11px");
  expect(card!.borderWidth, `${label} 代码块应有 1px 边框`).toBe("1px");
  expect(card!.borderColor, `${label} 边框色应来自 --code-block-border`).toBe(
    card!.expectedBorderColor,
  );
  expect(card!.bg, `${label} 底色应来自 --code-block-bg`).toBe(card!.expectedBg);
  expect(card!.toolbarShadow, `${label} 工具栏应带内高光`).not.toBe("none");
  expect(card!.beforeContent, `${label} 不应出现 ::before 装饰/空白行`).toBe("none");
  expect(card!.afterContent, `${label} 不应出现 ::after 装饰`).toBe("none");
  // #477：默认代码块主题为暖纸「纸页」
  expect(card!.codeTheme, `${label} 默认代码块主题应为 light`).toBe("light");
  return card!;
}

test.describe("#477 代码块外壳在 Typora 主题切换下保持一致", () => {
  test("预装主题/自定义主题下外壳圆角、边框、底色、内高光与行高一致，lapis 无顶部空白", async ({
    page,
  }) => {
    await seedThemes(page);
    await openMockWorkspace(page);
    await openFile(page, "readme.md");
    await insertCodeBlock(page);
    await expect(page.locator(".code-block-cm .cm-editor")).toBeVisible({ timeout: 10_000 });
    await page.locator(".code-block-cm .cm-content").click();
    await page.keyboard.type("const value = 1;");
    await expect(page.locator(".code-block .cm-line").first()).toContainText("const value = 1;");

    // 内置基线：记录外壳样式与首行纵向位置（后续主题必须一致）
    const baseline = assertShell(await readCard(page), "内置浅色基线");
    expect(baseline.lineTop, "首行纵向位置应可测量").not.toBeNull();
    expect(baseline.bg, "默认纸页底色应为暖白卡片").toBe("rgb(255, 253, 249)");

    const cases: { id: string; mode: "light" | "dark"; label: string }[] = [
      { id: "bundled:notion", mode: "light", label: "notion" },
      { id: "bundled:notion-dark", mode: "dark", label: "notion-dark" },
      { id: "bundled:lapis", mode: "light", label: "lapis" },
      { id: "bundled:drake", mode: "light", label: "drake" },
      { id: "bundled:drake-dark", mode: "dark", label: "drake-dark" },
      { id: CUSTOM_THEME_ID, mode: "light", label: "自定义 Typora 主题" },
    ];

    for (const c of cases) {
      await switchTheme(page, c.id, c.mode);
      const card = assertShell(await readCard(page), c.label);
      expect(
        Math.abs((card.lineTop ?? -999) - baseline.lineTop!),
        `${c.label} 首行纵向位置不得偏移（lapis 顶部空白回归）`,
      ).toBeLessThanOrEqual(1);
      if (c.id === CUSTOM_THEME_ID) {
        // 自定义主题只能经 --code-block-* token 表达配色，结构声明被隔离
        expect(card.bg, "自定义主题 token 应生效").toBe("rgb(254, 252, 247)");
        // 内部布局节点（语言栏/工具栏/CM 宿主/复制按钮）与壳内后代不被主题结构声明改坏
        expect(card.cmPadding, "CM 宿主 padding 应保持应用默认").toBe(baseline.cmPadding);
        const internal = await page.evaluate(() => {
          const block = document.querySelector(".code-block") as HTMLElement;
          const toolbar = block.querySelector(".code-block-toolbar") as HTMLElement;
          const lang = block.querySelector(".code-block-lang") as HTMLElement;
          const copy = block.querySelector(".code-block-copy") as HTMLElement;
          const cm = block.querySelector(".code-block-cm") as HTMLElement;
          const math = document.createElement("div");
          math.className = "math-display";
          block.closest(".milkdown")!.appendChild(math);
          const mathColor = getComputedStyle(math).color;
          math.remove();
          return {
            toolbarDisplay: getComputedStyle(toolbar).display,
            toolbarVisibility: getComputedStyle(toolbar).visibility,
            langDisplay: getComputedStyle(lang).display,
            langVisibility: getComputedStyle(lang).visibility,
            copyDisplay: getComputedStyle(copy).display,
            copyVisibility: getComputedStyle(copy).visibility,
            copyBefore: getComputedStyle(copy, "::before").content,
            cmVisibility: getComputedStyle(cm).visibility,
            cmColor: getComputedStyle(cm).color,
            blockColor: getComputedStyle(block).color,
            langBefore: getComputedStyle(lang, "::before").content,
            mathColor,
          };
        });
        expect(internal.toolbarDisplay, "工具栏不得被主题隐藏").not.toBe("none");
        expect(internal.toolbarVisibility, "工具栏不得被主题隐藏").toBe("visible");
        expect(internal.langDisplay, "语言下拉不得被主题隐藏").not.toBe("none");
        expect(internal.langVisibility, "语言下拉不得被主题隐藏").toBe("visible");
        expect(internal.copyDisplay, "复制按钮不得被主题隐藏").not.toBe("none");
        expect(internal.copyVisibility, "复制按钮不得被主题隐藏").toBe("visible");
        expect(internal.copyBefore, "复制按钮不得出现主题伪元素").not.toBe('"x"');
        expect(internal.langBefore, "语言栏不得出现主题伪元素").not.toBe('"x"');
        expect(internal.cmVisibility, "CM 宿主不得被主题隐藏").toBe("visible");
        expect(internal.cmColor, "裸 div 规则不得作用于壳内节点").not.toBe("rgb(255, 0, 0)");
        expect(internal.blockColor, "裸 div 规则不得作用于外壳宿主").not.toBe("rgb(255, 0, 0)");
        // 零特异性排除不翻转主题内部层叠：.md-math-block 类规则仍压过裸 div 规则
        expect(internal.mathColor, "类规则应胜过裸 div 规则").toBe("rgb(0, 0, 255)");
      } else {
        expect(card.bg, `${c.label} 不应覆盖外壳底色 token`).toBe("rgb(255, 253, 249)");
      }
    }

    // 切回内置基线：无需刷新，外壳与初始基线逐项一致
    await switchTheme(page, "builtin:light", "light");
    const back = assertShell(await readCard(page), "切回内置浅色基线");
    expect(back).toEqual(baseline);
  });
});
