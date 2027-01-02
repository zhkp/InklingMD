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
  builtinThemeTokens,
  codeBlockTokens,
  composite,
  contrastRatio,
  parseColor,
  type TokenResolver,
} from "../helpers/theme-color";
import { BUILTIN_SELF_THEMES } from "../../src/theme/builtin-themes";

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

/** 非文本 UI 组件（分隔条 / 图标）≥ 3:1（WCAG 1.4.11） */
function expectUI(label: string, ratio: number): void {
  expect(
    ratio,
    `${label} 对比度 ${ratio.toFixed(2)}:1 低于非文本对比度 3:1（WCAG 1.4.11）`,
  ).toBeGreaterThanOrEqual(3);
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

describe("#473 新增 UI 对比度矩阵（分隔条 / 宽度浮层 / 代码块复制）", () => {
  it("分隔条 hover 青瓷线（--accent）对三列相邻底色 ≥3:1（浅/暗 + 内置主题）", () => {
    const themes: [string, TokenResolver][] = [
      ["浅色基线", light],
      ["深色基线", dark],
      ["技术（亮）", builtinThemeTokens("builtin:tech")],
      ["技术（暗）", builtinThemeTokens("builtin:tech-dark")],
      ["纸感阅读", builtinThemeTokens("builtin:sepia")],
      ["高对比", builtinThemeTokens("builtin:contrast")],
    ];
    for (const [name, theme] of themes) {
      for (const base of ["--sidebar-bg", "--editor-bg", "--outline-bg"]) {
        expectUI(`${name} 分隔条 --accent on ${base}`, ratioOn(theme, "--accent", base));
      }
    }
  });

  it("宽度浮层文字 / 复位按钮 / 右键菜单 hover 在浅/暗与 4 套内置主题下均达 AA", () => {
    const themes: [string, TokenResolver][] = [
      ["浅色", light],
      ["深色", dark],
      ["技术（亮）", builtinThemeTokens("builtin:tech")],
      ["技术（暗）", builtinThemeTokens("builtin:tech-dark")],
      ["纸感阅读", builtinThemeTokens("builtin:sepia")],
      ["高对比", builtinThemeTokens("builtin:contrast")],
    ];
    for (const [name, theme] of themes) {
      expectAA(`${name} 浮层说明文字`, ratioOn(theme, "--text-muted", "--bg-elevated"));
      expectAA(`${name} 浮层读数`, ratioOn(theme, "--text", "--bg-elevated"));
      expectAA(`${name} 浮层复位按钮`, ratioOn(theme, "--accent", "--bg-elevated"));
      expectAA(`${name} 浮层复位按钮 hover`, ratioOn(theme, "--accent-hover", "--bg-elevated"));
      expectAA(`${name} 已恢复默认回执`, ratioOn(theme, "--accent", "--bg-elevated"));
      expectAA(`${name} 菜单文字`, ratioOn(theme, "--text", "--bg-elevated"));
      expectAA(
        `${name} 菜单 hover（--accent-hover on --accent-subtle over --bg-elevated）`,
        ratioOn(theme, "--accent-hover", "--bg-elevated", ["--accent-subtle"]),
      );
    }
  });

  it("浮层文字 on 浮层底叠加 hover 时不掉线（--text / --accent-hover on --accent-subtle over --bg-elevated）", () => {
    for (const theme of [light, dark]) {
      expectAA("浮层 hover 文字", ratioOn(theme, "--text", "--bg-elevated", ["--accent-subtle"]));
      expectAA(
        "浮层按钮 hover 底",
        ratioOn(theme, "--accent-hover", "--bg-elevated", ["--accent-subtle"]),
      );
    }
  });

  const copyScopes: { name: string; theme: TokenResolver }[] = [
    { name: "墨夜代码块（浅色应用）", theme: codeBlockTokens("oneDark", "light") },
    { name: "墨夜代码块（暗色应用）", theme: codeBlockTokens("oneDark", "dark") },
    { name: "纸页代码块（浅色应用）", theme: codeBlockTokens("light", "light") },
    { name: "纸页代码块（暗色应用）", theme: codeBlockTokens("light", "dark") },
    { name: "跟随主题代码块（浅色）", theme: codeBlockTokens("none", "light") },
    { name: "跟随主题代码块（暗色）", theme: codeBlockTokens("none", "dark") },
  ];

  it.each(copyScopes)("$name：复制图标静息色 --code-block-muted on 工具栏底 ≥3:1", ({ theme, name }) => {
    expectUI(
      `${name} 复制图标静息`,
      contrastRatio(theme.get("--code-block-muted"), theme.get("--code-block-toolbar-bg")),
    );
  });

  it.each(copyScopes)("$name：复制按钮 hover 文字 on --code-block-control-bg ≥3:1", ({ theme, name }) => {
    expectUI(
      `${name} 复制按钮 hover`,
      contrastRatio(theme.get("--code-block-text"), theme.get("--code-block-control-bg")),
    );
  });

  it.each(copyScopes)("$name：复制成功色 --code-block-focus on 工具栏底 / 12% 染色底 ≥3:1", ({ theme, name }) => {
    const toolbarBg = theme.get("--code-block-toolbar-bg");
    const focus = theme.get("--code-block-focus");
    expectUI(`${name} 成功图标`, contrastRatio(focus, toolbarBg));
    const focusRgba = parseColor(focus);
    const tinted = composite([focusRgba[0], focusRgba[1], focusRgba[2], 0.12], toolbarBg);
    expectUI(`${name} 成功图标 on 12% 聚焦色底`, contrastRatio(focus, tinted));
  });

  it.each(copyScopes)("$name：复制失败图标 --danger on 工具栏底 ≥3:1", ({ theme, name }) => {
    expectUI(
      `${name} 失败图标`,
      contrastRatio(theme.get("--danger"), theme.get("--code-block-toolbar-bg")),
    );
  });
});

describe("#477 代码卡片与编辑纸面的区分度门禁（外壳层次不靠极淡描边）", () => {
  // 约定阈值：外边框对编辑纸面 ≥1.8:1（旧值 light 1.39:1 / oneDark 1.42:1；不刺眼但可辨），
  // 自有配色（纸页/墨夜）表面相对纸面需有可见层次（≥1.03:1）+ 工具栏内高光；
  // 不使用大模糊 box-shadow（M-rich 文档每节都有代码块，软件光栅化会拖慢 scroll 帧）。
  const CODE_CARD_BORDER_MIN_CONTRAST = 1.8;
  const CODE_CARD_SURFACE_MIN_CONTRAST = 1.03;
  const cardScopes: {
    name: string;
    theme: TokenResolver;
    distinctSurface: boolean;
  }[] = [
    { name: "纸页代码块（浅色应用）", theme: codeBlockTokens("light", "light"), distinctSurface: true },
    { name: "纸页代码块（暗色应用）", theme: codeBlockTokens("light", "dark"), distinctSurface: true },
    { name: "墨夜代码块（浅色应用）", theme: codeBlockTokens("oneDark", "light"), distinctSurface: true },
    { name: "墨夜代码块（暗色应用）", theme: codeBlockTokens("oneDark", "dark"), distinctSurface: true },
    { name: "跟随主题代码块（浅色）", theme: codeBlockTokens("none", "light"), distinctSurface: false },
    { name: "跟随主题代码块（暗色）", theme: codeBlockTokens("none", "dark"), distinctSurface: false },
  ];

  it.each(cardScopes)("$name：卡片描边对 --editor-bg ≥1.8:1、工具栏内高光，表面层次符合约定", ({
    theme,
    name,
    distinctSurface,
  }) => {
    const borderRatio = contrastRatio(
      theme.get("--code-block-border"),
      theme.get("--editor-bg"),
    );
    expect(
      borderRatio,
      `${name} 描边 ${theme.get("--code-block-border")} 对纸面 ${theme.get("--editor-bg")} 对比度 ${borderRatio.toFixed(2)}:1 < ${CODE_CARD_BORDER_MIN_CONTRAST}:1`,
    ).toBeGreaterThanOrEqual(CODE_CARD_BORDER_MIN_CONTRAST);

    if (distinctSurface) {
      const surfaceRatio = contrastRatio(
        theme.get("--code-block-bg"),
        theme.get("--editor-bg"),
      );
      expect(
        surfaceRatio,
        `${name} 表面 ${theme.get("--code-block-bg")} 对纸面 ${theme.get("--editor-bg")} 区分度 ${surfaceRatio.toFixed(2)}:1 < ${CODE_CARD_SURFACE_MIN_CONTRAST}:1`,
      ).toBeGreaterThanOrEqual(CODE_CARD_SURFACE_MIN_CONTRAST);
    }
    // 三种代码配色都以无 blur 的工具栏内高光实现层次；卡片不使用 box-shadow 投影（scroll-M-rich perf 门禁）
    expect(
      theme.get("--code-block-toolbar-shadow").trim().toLowerCase(),
      `${name} 缺少工具栏内高光`,
    ).not.toBe("none");
  });

  it("代码卡片外壳样式消费约定 token：圆角体系 / 外边框 / 工具栏分隔线与内高光，且不加大模糊投影", () => {
    const card = ".editor-scroll .milkdown .code-block";
    expect(declOf("src/App.css", card, "border-radius")).toBe("var(--radius-md)");
    expect(declOf("src/App.css", card, "border")).toBe("1px solid var(--code-block-border)");
    // perf 守卫：代码卡片不得加高开销外投影（scroll-M-rich 帧间隔门禁）
    expect(declOf("src/App.css", card, "box-shadow")).toBeUndefined();
    expect(declOf("src/App.css", `${card}-toolbar`, "border-bottom")).toBe(
      "1px solid var(--code-block-divider)",
    );
    expect(declOf("src/App.css", `${card}-toolbar`, "box-shadow")).toBe(
      "var(--code-block-toolbar-shadow)",
    );
    expect(declOf("src/App.css", `${card}-lang`, "border-radius")).toBe("var(--radius-sm)");
  });
});

describe("#498 新建入口与草稿提示对比度矩阵", () => {
  it("欢迎页主按钮「新建文档」文字（--accent-fg on --accent）在浅/深基线达 AA", () => {
    expectAA("light 主按钮", contrastRatio(light.get("--accent-fg"), light.get("--accent")));
    expectAA("dark 主按钮", contrastRatio(dark.get("--accent-fg"), dark.get("--accent")));
  });

  it("侧栏「+」图标 / 草稿保存提示 / 菜单说明 / 固定标签在浅/深基线均达标", () => {
    for (const [name, theme] of [
      ["light", light],
      ["dark", dark],
    ] as const) {
      // 侧栏 + 图标：--accent on --sidebar-bg ≥3:1；hover 底上 --accent-hover 达 AA
      expectUI(`${name} 侧栏新建图标`, ratioOn(theme, "--accent", "--sidebar-bg"));
      expectAA(
        `${name} 侧栏新建图标 hover`,
        ratioOn(theme, "--accent-hover", "--sidebar-bg", ["--accent-subtle"]),
      );
      // 草稿保存提示（顶栏可点击按钮）：静息与 hover 均达 AA
      expectAA(`${name} 草稿保存提示`, ratioOn(theme, "--accent", "--topbar-bg"));
      expectAA(`${name} 草稿保存提示 hover`, ratioOn(theme, "--accent-hover", "--topbar-bg"));
      // 菜单静态说明 / 禁用项文字（--text-muted on --bg-elevated）
      expectAA(`${name} 菜单说明文字`, ratioOn(theme, "--text-muted", "--bg-elevated"));
      // 菜单 hover / focus-visible 实际生效色（Sidebar.css）：
      // 主文字/图标切 --accent，副说明切 --accent-hover，底为 --accent-subtle over --bg-elevated
      expectAA(
        `${name} 菜单 hover 主文字`,
        ratioOn(theme, "--accent", "--bg-elevated", ["--accent-subtle"]),
      );
      expectAA(
        `${name} 菜单 hover 副说明`,
        ratioOn(theme, "--accent-hover", "--bg-elevated", ["--accent-subtle"]),
      );
      // 键帽与「固定」标记：--text-muted on --bg-subtle
      expectAA(`${name} 键帽/固定标签`, ratioOn(theme, "--text-muted", "--bg-subtle"));
    }
  });

  it("Sidebar.css 新建按钮/菜单的 hover 规则确实使用上述 token（防止测试与实际样式脱节）", () => {
    const file = "src/components/Sidebar/Sidebar.css";
    expect(
      declOf(file, '.sidebar-btn-new:hover, .sidebar-btn-new[aria-expanded="true"]', "background"),
    ).toBe("var(--accent-subtle)");
    expect(
      declOf(file, '.sidebar-btn-new:hover, .sidebar-btn-new[aria-expanded="true"]', "color"),
    ).toBe("var(--accent-hover)");
    expect(
      declOf(file, ".sidebar-new-item:hover:not(:disabled), .sidebar-new-item:focus-visible", "background"),
    ).toBe("var(--accent-subtle)");
    expect(
      declOf(file, ".sidebar-new-item:hover:not(:disabled), .sidebar-new-item:focus-visible", "color"),
    ).toBe("var(--accent)");
    expect(
      declOf(
        file,
        ".sidebar-new-item:hover:not(:disabled) .sidebar-new-sub, .sidebar-new-item:focus-visible .sidebar-new-sub",
        "color",
      ),
    ).toBe("var(--accent-hover)");
    expect(
      declOf(file, ".sidebar-new-item:hover:not(:disabled) svg, .sidebar-new-item:focus-visible svg", "color"),
    ).toBe("var(--accent)");
  });
});

describe("#499 格式工具栏：激活态 / 菜单 / 危险项对比度与 token 消费", () => {
  it("CSS 规则消费约定 token（激活态 / 菜单项 / 危险项）", () => {
    const css = "src/components/Editor/TableToolbar.css";
    expect(declOf(css, ".tt-btn.tt-active, .tt-btn.tt-active:hover", "background")).toBe(
      "var(--accent-subtle)",
    );
    expect(declOf(css, ".tt-btn.tt-active, .tt-btn.tt-active:hover", "color")).toBe(
      "var(--accent-hover)",
    );
    expect(
      declOf(css, ".tt-menu-item:hover, .tt-menu-item:focus-visible", "background"),
    ).toBe("var(--accent-subtle)");
    expect(declOf(css, ".tt-menu-item:hover, .tt-menu-item:focus-visible", "color")).toBe(
      "var(--accent-hover)",
    );
    expect(declOf(css, ".tt-menu-item.tt-danger", "color")).toBe("var(--danger)");
    expect(
      declOf(css, ".tt-menu-item.tt-danger:hover, .tt-menu-item.tt-danger:focus-visible", "background"),
    ).toBe("var(--shell-danger-subtle-hover)");
    expect(declOf(css, ".tt-menu-item-hint", "color")).toBe("var(--text-muted)");
  });

  it("浅/深色基线：激活态与菜单 hover / 危险项 / 菜单文字全部达 AA", () => {
    for (const [name, theme] of [
      ["light", light],
      ["dark", dark],
    ] as const) {
      expectAA(
        `${name} 激活态 --accent-hover on --accent-subtle over --editor-bg`,
        ratioOn(theme, "--accent-hover", "--editor-bg", ["--accent-subtle"]),
      );
      expectAA(
        `${name} 菜单 hover --accent-hover on --accent-subtle over --bg-elevated`,
        ratioOn(theme, "--accent-hover", "--bg-elevated", ["--accent-subtle"]),
      );
      expectAA(
        `${name} 菜单危险项 --danger on --bg-elevated`,
        ratioOn(theme, "--danger", "--bg-elevated"),
      );
      expectAA(
        `${name} 菜单危险项 hover --danger on --shell-danger-subtle-hover over --bg-elevated`,
        ratioOn(theme, "--danger", "--bg-elevated", ["--shell-danger-subtle-hover"]),
      );
      expectAA(`${name} 菜单文字 --text on --bg-elevated`, ratioOn(theme, "--text", "--bg-elevated"));
      expectAA(
        `${name} 菜单说明 --text-muted on --bg-elevated`,
        ratioOn(theme, "--text-muted", "--bg-elevated"),
      );
      expectAA(
        `${name} 菜单分组 --text-faint on --bg-elevated`,
        ratioOn(theme, "--text-faint", "--bg-elevated"),
      );
    }
  });

  it("全部自研内置主题：激活态 / 菜单 hover / 危险项仍达 AA", () => {
    for (const theme of BUILTIN_SELF_THEMES) {
      const resolver = builtinThemeTokens(theme.id);
      expectAA(
        `${theme.id} 激活态 --accent-hover on --accent-subtle over --editor-bg`,
        ratioOn(resolver, "--accent-hover", "--editor-bg", ["--accent-subtle"]),
      );
      expectAA(
        `${theme.id} 菜单 hover --accent-hover on --accent-subtle over --bg-elevated`,
        ratioOn(resolver, "--accent-hover", "--bg-elevated", ["--accent-subtle"]),
      );
      expectAA(
        `${theme.id} 菜单危险项 --danger on --bg-elevated`,
        ratioOn(resolver, "--danger", "--bg-elevated"),
      );
      expectAA(
        `${theme.id} 菜单危险项 hover --danger on --shell-danger-subtle-hover over --bg-elevated`,
        ratioOn(resolver, "--danger", "--bg-elevated", ["--shell-danger-subtle-hover"]),
      );
    }
  });
});
