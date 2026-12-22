/**
 * #226 §3 自研内置主题的**静态断言**（防漏覆盖 / 防「只做变量覆盖」被破）：
 * 数量与身份、必需 token、只允许 `:root` 变量块、token 必须已存在于白名单、值形态合法（挡住拼写错误）、
 * 成对互指、以及「注入后落在 `@layer theme`」的行为断言。
 */
import { describe, expect, it } from "vitest";
import { BUILTIN_SELF_THEMES, REQUIRED_OVERRIDES } from "../../src/theme/builtin-themes";
import { BUILTIN_THEMES, getTheme, isBuiltinThemeId, listThemes, themeModeOf } from "../../src/theme/registry";
import { applyTheme, currentInjectedThemeCss } from "../../src/theme/session";
import whitelist from "../../src/theme/token-whitelist.json";
import {
  appRuleTokens,
  builtinThemeTokens,
  contrastRatio,
  cssTokenDeclarations,
  parseColor,
  type RGBA,
} from "../helpers/theme-color";

const knownTokens = new Set<string>([
  ...(whitelist.base as string[]),
  ...(whitelist.shell as string[]),
  ...(whitelist.content as string[]),
]);

/** 取出 `--token: value;` 声明（值可跨行续行，这里按行匹配足够：本文件的值都是单行） */
function declarations(css: string): { prop: string; value: string }[] {
  return [...css.matchAll(/^\s*(--[\w-]+)\s*:\s*([^;]+);/gm)].map((m) => ({
    prop: m[1],
    value: m[2].trim(),
  }));
}

describe("#226 自研内置主题：数量、身份与成对关系", () => {
  it("至少 4 套，全部是 builtin:* 且 mode 合法", () => {
    expect(BUILTIN_SELF_THEMES.length).toBeGreaterThanOrEqual(4);
    for (const t of BUILTIN_SELF_THEMES) {
      expect(t.id).toMatch(/^builtin:[a-z0-9-]+$/);
      expect(["light", "dark"]).toContain(t.mode);
      expect(t.source).toBe("builtin");
      expect(t.name.trim().length).toBeGreaterThan(0);
      expect(isBuiltinThemeId(t.id)).toBe(true);
      expect(themeModeOf(t.id)).toBe(t.mode);
    }
  });

  it("四类风格都有落点：亮色技术风 / 暗色技术风 / 暖色阅读风 / 高对比", () => {
    const ids = BUILTIN_SELF_THEMES.map((t) => t.id);
    expect(ids).toContain("builtin:tech");
    expect(ids).toContain("builtin:tech-dark");
    expect(ids).toContain("builtin:sepia");
    expect(ids).toContain("builtin:contrast");
  });

  it("成对变体双向互指（tech ↔ tech-dark），且内置清单包含全部自研主题", () => {
    expect(getTheme("builtin:tech")?.variantOf).toBe("builtin:tech-dark");
    expect(getTheme("builtin:tech-dark")?.variantOf).toBe("builtin:tech");
    const ids = listThemes().map((t) => t.id);
    for (const t of BUILTIN_SELF_THEMES) expect(ids).toContain(t.id);
    expect(BUILTIN_THEMES.length).toBe(2 + BUILTIN_SELF_THEMES.length);
  });

  it("载体是构建期文本（kind=text）→ 同步可得、不走快照（零闪烁）", () => {
    for (const t of BUILTIN_SELF_THEMES) {
      expect(t.css?.kind).toBe("text");
    }
  });
});

describe("#226 自研内置主题：只做 token 覆盖，不漏覆盖、不出幽灵 token", () => {
  it.each(BUILTIN_SELF_THEMES.map((t) => [t.id, t] as const))("%s 覆盖必需 token", (_id, theme) => {
    const css = theme.css?.kind === "text" ? theme.css.text : "";
    const props = new Set(declarations(css).map((d) => d.prop));
    for (const required of REQUIRED_OVERRIDES) {
      expect(props.has(required), `${theme.id} 缺少 ${required}`).toBe(true);
    }
  });

  it.each(BUILTIN_SELF_THEMES.map((t) => [t.id, t] as const))("%s 只含 :root 变量块（不写选择器/at-rule）", (_id, theme) => {
    const css = theme.css?.kind === "text" ? theme.css.text : "";
    // 去掉变量声明行后，剩下的应当只有 `:root {` 与 `}`
    const skeleton = css
      .replace(/^\s*--[\w-]+\s*:\s*[^;]+;/gm, "")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    expect(skeleton).toEqual([":root {", "}"]);
    expect(css).not.toMatch(/@(media|import|layer|keyframes|font-face)/i);
    expect(css).not.toMatch(/[.#][\w-]+\s*\{/);
  });

  it.each(BUILTIN_SELF_THEMES.map((t) => [t.id, t] as const))("%s 覆盖的 token 必须已存在于白名单（不出幽灵 token）", (_id, theme) => {
    const css = theme.css?.kind === "text" ? theme.css.text : "";
    for (const { prop } of declarations(css)) {
      expect(knownTokens.has(prop), `${theme.id} 里的 ${prop} 不在 token 白名单`).toBe(true);
    }
  });

  it.each(BUILTIN_SELF_THEMES.map((t) => [t.id, t] as const))("%s 的值形态合法（挡住拼写错误，如 #095janvier）", (_id, theme) => {
    const css = theme.css?.kind === "text" ? theme.css.text : "";
    for (const { prop, value } of declarations(css)) {
      const ok =
        /^#[0-9a-f]{3,8}$/i.test(value) ||
        /^rgba?\([\d\s.,%]+\)$/i.test(value) ||
        /^var\(--[\w-]+\)$/i.test(value) ||
        /^\d+(\.\d+)?(px|rem|em|s|ms)$/i.test(value) ||
        // 字体栈（`--content-font` / `--editor-font` 一类）
        /^[\w\s"',-]+,\s*(serif|sans-serif|monospace)$/i.test(value) ||
        // 阴影/聚焦环等**多段值**：以长度开头（含无单位的 0），如 `0 0 0 3px #0033cc`
        /^-?[\d.]+(px|rem|em|%|s|ms)?(\s|$)/.test(value);
      expect(ok, `${theme.id} 的 ${prop}: ${value} 形态可疑`).toBe(true);
    }
  });
});

// #472 评审阻塞项 4：内置主题必须随新 token 体系同步，否则会出现
// 高对比分隔线失效 / tech·sepia 辅助文字不达 AA / Mermaid 背景脱离主题。
describe("#472 内置主题与新增 token 体系同步", () => {
  it.each(BUILTIN_SELF_THEMES.map((t) => [t.id, t] as const))(
    "%s 的 --text-faint 在书桌底 / 浮层底 / hover 行底 / active 行底均 ≥4.5:1",
    (_id, theme) => {
      const r = builtinThemeTokens(theme.id);
      const fg = r.get("--text-faint");
      const cases: [string, RGBA][] = [
        ["sidebar-bg", r.layeredBg("--sidebar-bg", [])],
        ["bg-elevated", r.layeredBg("--bg-elevated", [])],
        ["editor-bg", r.layeredBg("--editor-bg", [])],
        ["sidebar hover", r.layeredBg("--sidebar-bg", [{ token: "--row-hover-bg" }])],
        ["elevated active", r.layeredBg("--bg-elevated", [{ token: "--accent-subtle" }])],
      ];
      for (const [label, bg] of cases) {
        const ratio = contrastRatio(fg, bg);
        expect(
          ratio,
          `${theme.id} 的 --text-faint (${fg}) 在 ${label} 上仅 ${ratio.toFixed(2)}:1`,
        ).toBeGreaterThanOrEqual(4.5);
      }
    },
  );

  it("高对比主题：--border-subtle / --shell-chrome-border 均为纯黑（细分隔线与顶栏分界不消失）", () => {
    const css = BUILTIN_SELF_THEMES.find((t) => t.id === "builtin:contrast")!.css;
    const decls = cssTokenDeclarations(css?.kind === "text" ? css.text : "");
    expect(decls["--border-subtle"]).toBe("#000000");
    expect(decls["--shell-chrome-border"]).toBe("#000000");
    const r = builtinThemeTokens("builtin:contrast");
    expect(r.get("--border-subtle")).toBe(r.get("--border"));
    // 常规基线里该 token 透明（否则会把「不再画线」的设计改回双线）
    expect(appRuleTokens(':root, [data-theme="light"]').get("--shell-chrome-border")).toBe(
      "transparent",
    );
    expect(appRuleTokens('[data-theme="dark"]').get("--shell-chrome-border")).toBe("transparent");
  });

  it("Mermaid 背景跟随主题：--content-mermaid-bg 走 var(--bg-subtle)，内置主题覆盖即同步", () => {
    // 两个基线的原始声明必须是 var(--bg-subtle)，否则内置主题覆盖 --bg-subtle 不会传导
    expect(appRuleTokens(':root, [data-theme="light"]').get("--content-mermaid-bg")).toBe(
      "var(--bg-subtle)",
    );
    expect(appRuleTokens('[data-theme="dark"]').get("--content-mermaid-bg")).toBe(
      "var(--bg-subtle)",
    );
    for (const theme of BUILTIN_SELF_THEMES) {
      const raw = cssTokenDeclarations(theme.css?.kind === "text" ? theme.css.text : "");
      // 不在主题里写死 Mermaid 背景，避免与 --bg-subtle 双份真相
      expect(raw["--content-mermaid-bg"], `${theme.id} 不应直接覆盖 --content-mermaid-bg`).toBeUndefined();
      const r = builtinThemeTokens(theme.id);
      expect(
        r.get("--content-mermaid-bg"),
        `${theme.id} 下 Mermaid 背景应与 --bg-subtle 同步`,
      ).toBe(r.get("--bg-subtle"));
    }
  });
});

// #478 评审阻塞项：欢迎页的空状态三 token（光晕核心/外圈、主按钮投影）必须随内置主题强调色同步，
// 否则 MD 后缀与主按钮跟随主题 --accent，而光晕/投影仍停留在基线青瓷绿 → 同屏两套强调色。
describe("#478 内置主题与欢迎页空状态 token（光晕 / 主按钮投影）同步", () => {
  const EMPTY_TOKENS = ["--empty-aura-core", "--empty-aura-mid", "--empty-action-shadow"] as const;
  /** 浅/深基线的青瓷绿 rgba 片段（内置主题下不得残留） */
  const BASELINE_CELADON = ["13, 110, 99", "99, 210, 190"];
  const ALPHA = {
    light: { core: 0.14, mid: 0.05, shadow: 0.45 },
    dark: { core: 0.22, mid: 0.08, shadow: 0.4 },
  } as const;

  const toRecord = (map: Map<string, string>): Record<string, string> => {
    const out: Record<string, string> = {};
    map.forEach((value, key) => {
      out[key] = value;
    });
    return out;
  };

  function expectSyncedWithAccent(
    label: string,
    decls: Record<string, string>,
    mode: "light" | "dark",
  ): void {
    const accent = parseColor(decls["--accent"]);
    const rgb = `${accent[0]}, ${accent[1]}, ${accent[2]}`;
    for (const token of EMPTY_TOKENS) {
      expect(decls[token], `${label} 缺少 ${token}`).toBeTruthy();
    }
    const core = parseColor(decls["--empty-aura-core"]);
    const mid = parseColor(decls["--empty-aura-mid"]);
    expect(core.slice(0, 3), `${label} 光晕核心色相必须与 --accent 一致`).toEqual(
      accent.slice(0, 3),
    );
    expect(mid.slice(0, 3), `${label} 光晕外圈色相必须与 --accent 一致`).toEqual(
      accent.slice(0, 3),
    );
    expect(core[3]).toBeCloseTo(ALPHA[mode].core, 5);
    expect(mid[3]).toBeCloseTo(ALPHA[mode].mid, 5);
    expect(decls["--empty-action-shadow"], `${label} 主按钮投影必须使用主题强调色`).toContain(
      `rgba(${rgb}, ${ALPHA[mode].shadow})`,
    );
    if (label.startsWith("builtin:")) {
      for (const token of EMPTY_TOKENS) {
        for (const celadon of BASELINE_CELADON) {
          expect(decls[token], `${label} 的 ${token} 残留基线青瓷绿（${celadon}）`).not.toContain(
            celadon,
          );
        }
      }
    }
  }

  it.each(BUILTIN_SELF_THEMES.map((t) => [t.id, t] as const))(
    "%s 的三个空状态 token 与主题 --accent 同步且无青瓷绿残留",
    (_id, theme) => {
      const raw = cssTokenDeclarations(theme.css?.kind === "text" ? theme.css.text : "");
      expectSyncedWithAccent(theme.id, raw, theme.mode);
    },
  );

  it("浅 / 深基线自身的三个 token 与基线 --accent 同源（青瓷）", () => {
    expectSyncedWithAccent(
      "baseline:light",
      toRecord(appRuleTokens(':root, [data-theme="light"]')),
      "light",
    );
    expectSyncedWithAccent(
      "baseline:dark",
      toRecord(appRuleTokens('[data-theme="dark"]')),
      "dark",
    );
  });

  it("内置主题叠加解析后的光晕/投影不再落在基线青瓷绿上", () => {
    for (const theme of BUILTIN_SELF_THEMES) {
      const r = builtinThemeTokens(theme.id);
      for (const token of ["--empty-aura-core", "--empty-aura-mid", "--empty-action-shadow"]) {
        const value = r.get(token);
        expect(value, `${theme.id} 的 ${token} 仍是基线值`).not.toMatch(/13, 110, 99|99, 210, 190/);
      }
    }
  });
});

describe("#226 自研内置主题：注入落在 @layer theme（层序与优先级不变）", () => {
  /** 注入是**微任务派发**（`#225` 的写样式范式）→ 断言前让出一轮，避免读到尚未写入的空内容 */
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

  it("applyTheme 后产物包在 @layer theme 内，且 data-theme = 该主题的 mode", async () => {
    const theme = getTheme("builtin:tech-dark")!;
    applyTheme(theme, { persist: false });
    // 属性是同步写的（反 FOUC 依赖这一点），CSS 文本是微任务派发
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    expect(document.documentElement.getAttribute("data-theme-id")).toBe("builtin:tech-dark");
    await flush();
    const injected = currentInjectedThemeCss() ?? "";
    expect(injected).toContain("@layer theme");
    // 自研主题是受信内容：直接注入（不经 #306 选择器收敛），故 `:root` 变量保留原样
    expect(injected).toContain(":root");
    expect(injected).toContain("--editor-bg");

    // 回到基线：内置基线 css.kind = none → 卸载主题样式
    applyTheme(getTheme("builtin:light")!, { persist: false });
    await flush();
    expect(currentInjectedThemeCss()).toBe(null);
    expect(document.documentElement.getAttribute("data-theme-id")).toBe("builtin:light");
  });
});
