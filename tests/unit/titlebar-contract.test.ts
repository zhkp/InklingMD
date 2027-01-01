// #476：Windows / Linux 无边框窗口配置、App 接线与标题栏主题契约（源码/配置锚定）。
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  appThemeTokens,
  builtinThemeTokens,
  contrastRatio,
  cssTokenDeclarations,
  type TokenResolver,
} from "../helpers/theme-color";
import { BUILTIN_SELF_THEMES } from "../../src/theme/builtin-themes";

function read(rel: string): string {
  return readFileSync(resolve(process.cwd(), rel), "utf8");
}

const WINDOW_FIELDS_OWNED_BY_TITLEBAR = ["decorations", "shadow"] as const;
const CLOSE_HOVER_TOKENS = [
  "--shell-titlebar-close-hover-bg",
  "--shell-titlebar-close-hover-fg",
] as const;

function assertContrast(label: string, tokens: TokenResolver): void {
  const bg = tokens.layeredBg("--sidebar-bg", []);
  for (const fgToken of ["--text", "--text-muted"] as const) {
    const ratio = contrastRatio(tokens.get(fgToken), bg);
    expect(ratio, `${label} 的 ${fgToken} 在 --sidebar-bg 上对比度 ${ratio.toFixed(2)}:1 低于 4.5:1`).toBeGreaterThanOrEqual(4.5);
  }
  const closeRatio = contrastRatio(
    tokens.get("--shell-titlebar-close-hover-fg"),
    tokens.get("--shell-titlebar-close-hover-bg"),
  );
  expect(closeRatio, `${label} 关闭按钮 hover 对比度 ${closeRatio.toFixed(2)}:1 低于 4.5:1`).toBeGreaterThanOrEqual(4.5);
}

describe("#476 Windows / Linux 沉浸式标题栏契约", () => {
  it("Windows / Linux 平台配置把主窗口切为无边框（Windows 带阴影），其余窗口字段与基线逐项一致", () => {
    const base = JSON.parse(read("src-tauri/tauri.conf.json")) as {
      app: { windows: Array<Record<string, unknown>> };
    };
    expect(base.app.windows).toHaveLength(1);
    // 基线（非 Windows / Linux）保留原生窗口装饰，由平台文件单独覆写
    expect(base.app.windows[0].decorations).toBeUndefined();

    const cases = [
      { file: "src-tauri/tauri.windows.conf.json", shadow: true },
      { file: "src-tauri/tauri.linux.conf.json", shadow: undefined },
    ] as const;
    for (const { file, shadow } of cases) {
      const path = resolve(process.cwd(), file);
      expect(existsSync(path), `缺少平台配置：${file}`).toBe(true);
      const conf = JSON.parse(readFileSync(path, "utf8")) as {
        app: { windows: Array<Record<string, unknown>> };
      };
      expect(conf.app.windows, `${file} 应只有一个主窗口`).toHaveLength(1);

      const baseWindow = { ...base.app.windows[0] };
      const platformWindow = { ...conf.app.windows[0] };
      expect(platformWindow.decorations, `${file} 主窗口必须无边框`).toBe(false);
      expect(platformWindow.shadow, `${file} shadow 配置`).toBe(shadow);
      for (const field of WINDOW_FIELDS_OWNED_BY_TITLEBAR) {
        delete baseWindow[field];
        delete platformWindow[field];
      }
      expect(platformWindow, `${file} 其余窗口字段与基线不一致`).toEqual(baseWindow);
    }
  });

  it("App 的普通壳层与禅模式壳层都渲染 TitleBar（多窗口共用同一入口）", () => {
    const app = read("src/App.tsx");
    expect(app).toContain('import { TitleBar } from "./components/TitleBar/TitleBar"');
    expect(app.match(/<TitleBar \/>/g) ?? []).toHaveLength(2);
  });

  it("标题栏样式入口已导入（缺 import 时组件会退化成无样式块）", () => {
    expect(read("src/components/TitleBar/TitleBar.tsx")).toContain('import "./TitleBar.css"');
  });

  it("#481 Windows Snap Layout 由覆盖在最大化按钮上的原生命中窗口应答，且仅对 Windows 启用", () => {
    const rust = read("src-tauri/src/titlebar.rs");
    // 顶层窗口的 WM_NCHITTEST 会被 WebView2 子窗口抢先应答（返回 HTCLIENT），
    // Windows 11 永远看不到 HTMAXBUTTON —— 必须由独立的透明子窗口负责命中并转发鼠标语义。
    expect(rust).not.toContain("SetWindowSubclass");
    expect(rust).not.toContain("WS_EX_LAYERED");
    expect(rust).toContain("CreateWindowExW");
    expect(rust).toContain("WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS");
    expect(rust).toContain("WM_NCHITTEST");
    expect(rust).toContain("HTMAXBUTTON");
    expect(rust).toContain("WM_NCLBUTTONDOWN");
    expect(rust).toContain("WM_NCLBUTTONUP");
    expect(rust).toContain("WM_NCMOUSEMOVE");
    expect(rust).toContain("WM_NCMOUSELEAVE");
    expect(rust).toContain("TrackMouseEvent");
    expect(rust).toContain("WM_NCDESTROY");
    expect(rust).toContain("GetSystemMenu");
    expect(rust).toContain("TrackPopupMenuEx");
    expect(rust).toContain('#[cfg(target_os = "windows")]');
    // 子窗口接管鼠标后前端收不到 :hover/:active，悬停/按下状态必须回传
    expect(rust).toContain('"titlebar-maximize-pointer"');

    const frontend = read("src/components/TitleBar/TitleBar.tsx");
    expect(frontend).toContain("set_titlebar_maximize_rect");
    expect(frontend).toContain("show_titlebar_system_menu");
    expect(frontend).toContain("scaleFactor()");
    expect(frontend).toContain("onScaleChanged");
    expect(frontend).toContain('"titlebar-maximize-pointer"');
    expect(frontend).toContain("is-hover");
    expect(frontend).toContain("is-pressed");
    // 评审阻塞项：事件监听必须绑定当前窗口，不得使用无 target 的全局 listen
    expect(frontend).not.toMatch(/from\s*["']@tauri-apps\/api\/event["']/);
    expect(frontend).toMatch(/win\s*\.listen<MaximizePointerState>\(/);
    // 评审阻塞项：DOM 遮挡 / 浮层打开时清空原生命中区域，并随运行时浮层开关恢复
    expect(frontend).toContain("elementFromPoint");
    expect(frontend).toContain("MutationObserver");
    expect(frontend).toContain("data-titlebar-overlay");
    expect(read("src/components/Editor/image-node-view.ts")).toContain(
      'menu.setAttribute("data-titlebar-overlay", "")',
    );
    expect(read("src/components/Editor/slash-menu.ts")).toContain(
      'h.dom.setAttribute("data-titlebar-overlay", "")',
    );
    expect(read("src/components/Editor/slash-menu.ts")).toContain(
      'handle.dom.removeAttribute("data-titlebar-overlay")',
    );
    // 所有模态 / 下拉 / 右键菜单 / 瞬态选择器根节点都携带浮层标记，保证运行时统一停用原生命中窗口；
    // 按出现次数断言，避免多分支组件（如 ConflictDialog 的差异视图/普通视图）漏标其中之一。
    const overlayFiles: ReadonlyArray<readonly [string, number]> = [
      ["src/components/Settings/SettingsPanel.tsx", 1],
      ["src/components/Recovery/RecoveryPanel.tsx", 1],
      ["src/components/GlobalSearch/GlobalSearchPanel.tsx", 1],
      ["src/components/QuickOpen/QuickOpenPanel.tsx", 1],
      ["src/components/Shortcuts/ShortcutsHelp.tsx", 1],
      ["src/components/Shortcuts/ShortcutsCustomize.tsx", 1],
      ["src/components/Editor/LinkDialog.tsx", 1],
      ["src/components/FileConflict/ConflictDialog.tsx", 2],
      ["src/components/Sidebar/TreeContextMenu.tsx", 1],
      ["src/components/Sidebar/Sidebar.tsx", 1],
      ["src/components/Tabs/TabContextMenu.tsx", 1],
      ["src/components/Layout/PanelResizer.tsx", 1],
      ["src/components/Topbar/ExportMenu.tsx", 1],
      ["src/components/Topbar/ThemeMenu.tsx", 1],
      ["src/components/Topbar/MoreMenu.tsx", 1],
      ["src/components/Editor/TableToolbar.tsx", 1],
      ["src/components/Editor/SearchPanel.tsx", 1],
    ];
    for (const [overlayFile, expected] of overlayFiles) {
      const markerCount = read(overlayFile).split('data-titlebar-overlay=""').length - 1;
      expect(markerCount, `${overlayFile} 浮层标记数量不符`).toBe(expected);
    }
    // 原生命中窗口接管最大化按钮后原生 title 提示会消失：统一改为自绘 data-tip 气泡
    expect(frontend).toContain("data-tip");
    expect(frontend).not.toContain('title="');

    const css = read("src/components/TitleBar/TitleBar.css");
    expect(css).toMatch(
      /\.titlebar-btn:hover,\s*\.titlebar-btn\.is-hover\s*\{[^}]*background:\s*var\(--row-hover-bg\)[^}]*color:\s*var\(--text\)/s,
    );
    expect(css).toMatch(
      /\.titlebar-btn:active,\s*\.titlebar-btn\.is-pressed\s*\{[^}]*background:\s*var\(--row-active-bg\)[^}]*color:\s*var\(--text\)/s,
    );
    // 自绘提示气泡：文案来自 data-tip，反色取主题前景 / 底值，仅悬停 / 按下 / 焦点触发
    expect(css).toContain("content: attr(data-tip)");
    expect(css).toMatch(/\.titlebar-btn::after\s*\{[^}]*background:\s*var\(--text\)[^}]*color:\s*var\(--sidebar-bg\)/s);
    expect(css).toMatch(/\.titlebar-btn:focus-visible::after/);

    const lib = read("src-tauri/src/lib.rs");
    expect(lib).toContain("titlebar::set_titlebar_maximize_rect");
    expect(lib).toContain("titlebar::show_titlebar_system_menu");
    const capabilities = read("src-tauri/capabilities/default.json");
    expect(capabilities).toContain("allow-set-titlebar-maximize-rect");
    expect(capabilities).toContain("allow-show-titlebar-system-menu");
  });

  it("背景直接复用侧栏变量、无渐变、极淡中性分隔线；羽毛取强调色且无底托；标题与文件名标题同源", () => {
    const css = read("src/components/TitleBar/TitleBar.css");
    expect(css).toMatch(/\.app-titlebar\s*\{[^}]*height:\s*40px/s);
    expect(css).toMatch(/\.app-titlebar\s*\{[^}]*background:\s*var\(--sidebar-bg\)/s);
    expect(css).toMatch(/\.app-titlebar\s*\{[^}]*border-bottom:\s*1px solid var\(--border-subtle\)/s);
    expect(css).toMatch(/\.app-titlebar\s*\{[^}]*color:\s*var\(--text\)/s);
    // 去掉此前所有装饰性渐变 / 金色线
    expect(css).not.toMatch(/gradient\(/i);
    expect(css).not.toMatch(/--shell-titlebar-(?:bg|fg|line|rim|mark|feather)/);

    // 羽毛 18px、强调色、无圆形底与金边
    expect(css).toMatch(/\.titlebar-mark\s*\{[^}]*width:\s*18px[^}]*height:\s*18px[^}]*color:\s*var\(--accent\)/s);
    expect(css).not.toMatch(/\.titlebar-mark\s*\{[^}]*(?:background|border-radius|border:|box-shadow)/s);
    expect(css).toMatch(/\.titlebar-feather-spine\s*\{[^}]*stroke:\s*var\(--sidebar-bg\)/s);
    expect(css).toMatch(/\.titlebar-feather-barb\s*\{[^}]*stroke:\s*var\(--sidebar-bg\)/s);

    // 标题与 .topbar-file 同源衬线展示字，14px，取消宽字距
    const appCss = read("src/App.css");
    expect(appCss).toMatch(/\.topbar-file\s*\{[^}]*font-family:\s*var\(--display-font\)/s);
    expect(css).toMatch(/\.titlebar-title\s*\{[^}]*font-family:\s*var\(--display-font\)/s);
    expect(css).toMatch(/\.titlebar-title\s*\{[^}]*font-size:\s*14px/s);
    expect(css).toMatch(/\.titlebar-title\s*\{[^}]*letter-spacing:\s*0/s);
    expect(css).toMatch(/\.titlebar-title\s*\{[^}]*line-height:\s*1\.2/s);
    expect(css).toMatch(/\.titlebar-title\s*\{[^}]*color:\s*var\(--text\)/s);
    // 不得用 line-height:1 + overflow:hidden 裁掉小写 g 的下伸部
    const titleRule = /\.titlebar-title\s*\{([^}]*)\}/s.exec(css)?.[1] ?? "";
    expect(titleRule, "标题行盒过窄且裁剪溢出，会切掉小写 g 的下伸部").not.toMatch(
      /line-height:\s*1\s*;|overflow:\s*hidden/,
    );

    // 按钮 120ms 淡入；正常态用次级文字色，关闭悬停为红色；不做失焦变暗
    expect(css).toMatch(/\.titlebar-btn\s*\{[^}]*transition:[^}]*background-color 120ms/s);
    expect(css).toMatch(/\.titlebar-btn\s*\{[^}]*color:\s*var\(--text-muted\)/s);
    expect(css).toMatch(
      /\.titlebar-btn:hover,\s*\.titlebar-btn\.is-hover\s*\{[^}]*background:\s*var\(--row-hover-bg\)[^}]*color:\s*var\(--text\)/s,
    );
    expect(css).toMatch(
      /\.titlebar-btn-close:hover,\s*\.titlebar-btn-close:active\s*\{[^}]*background:\s*var\(--shell-titlebar-close-hover-bg\)[^}]*color:\s*var\(--shell-titlebar-close-hover-fg\)/s,
    );
    expect(css).not.toMatch(/app-titlebar-inactive/);
    expect(read("src/components/TitleBar/TitleBar.tsx")).not.toContain("onFocusChanged");
  });

  it("标题栏不新增背景/前景 token，且内置主题不写标题栏专属覆写（由现有主题变量自动适配）", () => {
    for (const mode of ["light", "dark"] as const) {
      const tokens = appThemeTokens(mode);
      for (const token of CLOSE_HOVER_TOKENS) {
        expect(tokens.raw.has(token), `${mode} 基线缺少 ${token}`).toBe(true);
      }
      for (const removed of [
        "--shell-titlebar-bg",
        "--shell-titlebar-bg-end",
        "--shell-titlebar-fg",
        "--shell-titlebar-line",
        "--shell-titlebar-mark-bg",
      ]) {
        expect(tokens.raw.has(removed), `不应再定义 ${removed}`).toBe(false);
      }
    }
    for (const theme of BUILTIN_SELF_THEMES) {
      const css = theme.css?.kind === "text" ? theme.css.text : "";
      const decls = cssTokenDeclarations(css);
      const titlebarKeys = Object.keys(decls).filter((key) => key.startsWith("--shell-titlebar-"));
      expect(titlebarKeys, `${theme.id} 不应单独覆写标题栏 token`).toEqual([]);
    }
  });

  it("浅色 / 深色基线与全部自研内置主题的标题栏文字、图标与关闭态均达 AA", () => {
    assertContrast("light 基线", appThemeTokens("light"));
    assertContrast("dark 基线", appThemeTokens("dark"));
    for (const theme of BUILTIN_SELF_THEMES) {
      assertContrast(theme.id, builtinThemeTokens(theme.id));
    }
  });
});
