// #472 评审阻塞项 3：本次配色改动的 WCAG AA 对比度核算（token × 背景状态矩阵）。
//
// 数值全部从 App.css / 组件 CSS / builtin-themes.ts 的真实声明解析，不在测试里复制颜色；
// hover / active 的半透明底按 source-over 合成后再算对比度，避免「静息态达标、hover 态掉线」。
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parse } from "postcss";
import {
  appThemeTokens,
  codeBlockTokens,
  contrastRatio,
  parseColor,
  type TokenResolver,
} from "../helpers/theme-color";

const light = appThemeTokens("light");
const dark = appThemeTokens("dark");

/** 前景 token 对「底色 token + 叠加层」的对比度 */
function ratioOn(
  theme: TokenResolver,
  fgToken: string,
  baseToken: string,
  layerTokens: string[] = [],
): number {
  const bg = theme.layeredBg(
    baseToken,
    layerTokens.map((token) => ({ token })),
  );
  return contrastRatio(theme.get(fgToken), bg);
}

function expectAA(label: string, ratio: number): void {
  expect(ratio, `${label} 对比度 ${ratio.toFixed(2)}:1 低于 WCAG AA 4.5:1`).toBeGreaterThanOrEqual(
    4.5,
  );
}

/** 取某个 CSS 文件里指定选择器的声明值（空白归一化选择器） */
function declOf(file: string, selector: string, prop: string): string | undefined {
  const root = parse(readFileSync(resolve(process.cwd(), file), "utf8"));
  let result: string | undefined;
  root.walkRules((rule) => {
    if (rule.selector.replace(/\s+/g, " ").trim() !== selector) return;
    rule.walkDecls(prop, (d) => {
      result = d.value.trim();
    });
  });
  return result;
}

describe("#472 阻塞项 3：改动处 CSS 规则真的换用了达标 token", () => {
  it(".tt-btn:hover 使用 --accent-hover（浅色 hover 底上 ≥4.5）", () => {
    expect(declOf("src/components/Editor/TableToolbar.css", ".tt-btn:hover", "color")).toBe(
      "var(--accent-hover)",
    );
  });

  it.each([
    ["src/components/Tabs/TabsBar.css", ".tab-description"],
    ["src/components/Sidebar/Sidebar.css", ".recent-header"],
    ["src/components/QuickOpen/QuickOpenPanel.css", ".qo-item-dir"],
    ["src/components/GlobalSearch/GlobalSearchPanel.css", ".gs-line"],
  ])("%s 的 %s 保留 --text-muted（hover/active 底上仍达 AA）", (file, selector) => {
    expect(declOf(file, selector, "color")).toBe("var(--text-muted)");
  });

  it("文件树加载失败行 hover 使用 --danger on --shell-danger-subtle", () => {
    expect(declOf("src/components/Sidebar/Sidebar.css", ".tree-row-error", "color")).toBe(
      "var(--danger)",
    );
    expect(
      declOf("src/components/Sidebar/Sidebar.css", ".tree-row-error:hover", "background"),
    ).toBe("var(--shell-danger-subtle)");
  });
});

describe("#472 阻塞项 3：浅色基线对比度矩阵", () => {
  it("表格工具栏 hover：--accent-hover on --content-table-toolbar-hover ≥4.5", () => {
    expect(light.get("--content-table-toolbar-hover")).toBe(light.get("--btn-hover-bg"));
    expectAA("tt-btn:hover", ratioOn(light, "--accent-hover", "--content-table-toolbar-hover"));
  });

  it("表格工具栏危险 hover：--danger on --shell-danger-subtle-hover over --editor-bg ≥4.5", () => {
    expectAA(
      "tt-danger:hover",
      ratioOn(light, "--danger", "--editor-bg", ["--shell-danger-subtle-hover"]),
    );
  });

  it("快照健康告警：--warning on --sidebar-bg / hover 行底 ≥4.5", () => {
    expectAA("snapshot-health-warning", ratioOn(light, "--warning", "--sidebar-bg"));
    expectAA(
      "snapshot-health-warning:hover",
      ratioOn(light, "--warning", "--sidebar-bg", ["--row-hover-bg"]),
    );
  });

  it("文件树错误行 hover：--danger on --shell-danger-subtle over --sidebar-bg ≥4.5", () => {
    expectAA(
      "tree-row-error:hover",
      ratioOn(light, "--danger", "--sidebar-bg", ["--shell-danger-subtle"]),
    );
  });

  it("标签描述/最近标题/路径/行号：--text-muted on 书桌底、hover 行底、active 行底 ≥4.5", () => {
    for (const [label, base, layers] of [
      ["sidebar", "--sidebar-bg", []],
      ["sidebar hover", "--sidebar-bg", ["--row-hover-bg"]],
      ["elevated", "--bg-elevated", []],
      ["elevated hover", "--bg-elevated", ["--row-hover-bg"]],
      ["elevated active", "--bg-elevated", ["--accent-subtle"]],
    ] as const) {
      expectAA(`--text-muted on ${label}`, ratioOn(light, "--text-muted", base, [...layers]));
    }
  });

  it("--text-faint 的剩余使用场景（编辑器/浮层/书桌底）≥4.5", () => {
    for (const base of ["--editor-bg", "--bg-elevated", "--bg-subtle", "--sidebar-bg"]) {
      expectAA(`--text-faint on ${base}`, ratioOn(light, "--text-faint", base));
    }
  });
});

describe("#472 阻塞项 3：深色基线对比度矩阵", () => {
  it("表格工具栏 hover / 危险 hover ≥4.5", () => {
    expectAA(
      "tt-btn:hover",
      ratioOn(dark, "--accent-hover", "--editor-bg", ["--content-table-toolbar-hover"]),
    );
    expectAA(
      "tt-danger:hover",
      ratioOn(dark, "--danger", "--editor-bg", ["--shell-danger-subtle-hover"]),
    );
  });

  it("快照健康告警：--warning on --sidebar-bg / hover 行底 ≥4.5", () => {
    expectAA("snapshot-health-warning", ratioOn(dark, "--warning", "--sidebar-bg"));
    expectAA(
      "snapshot-health-warning:hover",
      ratioOn(dark, "--warning", "--sidebar-bg", ["--row-hover-bg"]),
    );
  });

  it("文件树错误行 hover：--danger on --shell-danger-subtle over --sidebar-bg ≥4.5", () => {
    expectAA(
      "tree-row-error:hover",
      ratioOn(dark, "--danger", "--sidebar-bg", ["--shell-danger-subtle"]),
    );
  });

  it("快速打开目录 / 全局搜索行号：--text-muted on 浮层、hover 行底、active 行底 ≥4.5", () => {
    for (const [label, layers] of [
      ["elevated", []],
      ["elevated hover", ["--row-hover-bg"]],
      ["elevated active", ["--accent-subtle"]],
    ] as const) {
      expectAA(
        `--text-muted on ${label}`,
        ratioOn(dark, "--text-muted", "--bg-elevated", [...layers]),
      );
    }
  });

  it("--text-faint 的剩余使用场景 ≥4.5", () => {
    for (const base of ["--editor-bg", "--bg-elevated", "--bg-subtle", "--sidebar-bg"]) {
      expectAA(`--text-faint on ${base}`, ratioOn(dark, "--text-faint", base));
    }
  });
});

describe("#472 阻塞项 1：CodeMirror 选区 / 面板 / 搜索命中对比度矩阵", () => {
  const scopes: { name: string; theme: TokenResolver; textToken: string; bgToken: string }[] = [
    { name: "墨夜代码块 (oneDark)", theme: codeBlockTokens("oneDark"), textToken: "--code-block-text", bgToken: "--code-block-bg" },
    { name: "纸页代码块 (light)", theme: codeBlockTokens("light"), textToken: "--code-block-text", bgToken: "--code-block-bg" },
    { name: "浅色源码模式", theme: light, textToken: "--text", bgToken: "--editor-bg" },
    { name: "暗色源码模式", theme: dark, textToken: "--text", bgToken: "--editor-bg" },
  ];

  it.each(scopes)("$name：选中文字 on 选区底 ≥4.5，且不再落回 baseTheme 浅色选区 #d7d4f0", ({ theme, textToken, bgToken, name }) => {
    const selectionBg = theme.layeredBg(bgToken, [{ token: "--cm-selection-bg" }]);
    const ratio = contrastRatio(theme.get(textToken), selectionBg);
    expectAA(`${name} 选区`, ratio);
    // 区分力：修复前暗色宿主没有 dark facet，选区落到 CM baseTheme 的 #d7d4f0
    const legacy = parseColor("#d7d4f0");
    const same =
      Math.abs(selectionBg[0] - legacy[0]) < 2 &&
      Math.abs(selectionBg[1] - legacy[1]) < 2 &&
      Math.abs(selectionBg[2] - legacy[2]) < 2;
    expect(same, `${name} 选区底色仍等于旧 baseTheme 浅色值 #d7d4f0`).toBe(false);
  });

  it.each(scopes)("$name：搜索面板文字 on 面板底 ≥4.5（不再黑字/白底）", ({ theme, name }) => {
    expectAA(`${name} 面板`, contrastRatio(theme.get("--cm-panel-fg"), theme.get("--cm-panel-bg")));
  });

  it.each(scopes)("$name：当前搜索命中文字 on 选中命中底 ≥4.5", ({ theme, name }) => {
    expectAA(
      `${name} 搜索选中命中`,
      contrastRatio(
        theme.get("--cm-search-match-selected-fg"),
        theme.get("--cm-search-match-selected-bg"),
      ),
    );
  });

  // #472 第二轮评审阻塞项 2：非选中 .cm-searchMatch 不设置独立前景色，命中文字沿用 --syntax-*。
  // 因此命中底透明度必须保证「任意 --syntax-* × 命中底」都 ≥4.5:1，覆盖源码模式与两套代码块色板。
  const SYNTAX_TOKENS = [
    "--syntax-keyword",
    "--syntax-name",
    "--syntax-function",
    "--syntax-string",
    "--syntax-number",
    "--syntax-comment",
    "--syntax-operator",
    "--syntax-type",
    "--syntax-property",
    "--syntax-invalid",
  ];
  const searchScopes: { name: string; theme: TokenResolver; bgToken: string }[] = [
    { name: "浅色源码模式", theme: light, bgToken: "--editor-bg" },
    { name: "深色源码模式", theme: dark, bgToken: "--editor-bg" },
    { name: "墨夜代码块", theme: codeBlockTokens("oneDark"), bgToken: "--code-block-bg" },
    { name: "纸页代码块", theme: codeBlockTokens("light"), bgToken: "--code-block-bg" },
  ];
  for (const scope of searchScopes) {
    it.each(SYNTAX_TOKENS)(
      `${scope.name}：非选中搜索命中 %s on 命中底 ≥4.5`,
      (token) => {
        const bg = scope.theme.layeredBg(scope.bgToken, [{ token: "--cm-search-match-bg" }]);
        expectAA(
          `${scope.name} ${token} × 搜索命中底`,
          contrastRatio(scope.theme.get(token), bg),
        );
      },
    );
  }

  it("代码块行号（浅/深）达到 AA（修正 PR 描述的 6.39/6.39 误报）", () => {
    const oneDark = codeBlockTokens("oneDark");
    const paper = codeBlockTokens("light");
    expectAA(
      "墨夜行号",
      contrastRatio(oneDark.get("--code-block-muted"), oneDark.get("--code-block-gutter-bg")),
    );
    expectAA(
      "纸页行号",
      contrastRatio(paper.get("--code-block-muted"), paper.get("--code-block-gutter-bg")),
    );
  });
});
