// #477：预装 Typora 主题经兼容层改写后，不得产生命中 `.code-block` 外壳且覆盖结构属性的规则。
// 覆盖全部预装主题（notion / notion-dark / lapis / lapis-dark / drake / drake-dark）与
// 第三方主题常见写法：主体规则只允许白名单 `--code-block-*` content token（其余自定义属性与
// 结构声明一律丢弃），伪元素规则整条丢弃。
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parse } from "postcss";
import { rewriteWithReport } from "../../src/theme/typora/rewrite";
import { isCodeBlockShellSelector } from "../../src/theme/typora/selector";
import { classifyToken, loadTokenWhitelist } from "../../src/theme/typora/tokens";

const THEMES_DIR = resolve(process.cwd(), "src-tauri", "resources", "themes");
const BUNDLED_THEMES = [
  "notion.css",
  "notion-dark.css",
  "lapis.css",
  "lapis-dark.css",
  "drake.css",
  "drake-dark.css",
] as const;

const ASSET_URL = (abs: string) => `http://asset.localhost/${encodeURIComponent(abs)}`;

/** 预读本地 @import 目标（如 lapis-dark.css -> lapis.css），让改写产物覆盖继承规则 */
function preloadThemeImports(css: string, sources: Map<string, string>): void {
  const re = /@import\s+(?:url\(\s*)?["']([^"')]+)["']/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(css))) {
    const target = m[1];
    if (/^(data|blob|https?|asset|file):/i.test(target) || target.startsWith("/")) continue;
    const abs = resolve(THEMES_DIR, target);
    if (sources.has(abs)) continue;
    try {
      const content = readFileSync(abs, "utf8");
      sources.set(abs, content);
      preloadThemeImports(content, sources);
    } catch {
      // 目标缺失：交由流水线按降级丢弃
    }
  }
}

function rewriteTheme(fileOrCss: string, themeId: string) {
  const css = fileOrCss.includes("{") ? fileOrCss : readFileSync(resolve(THEMES_DIR, fileOrCss), "utf8");
  const importSources = new Map<string, string>();
  if (!fileOrCss.includes("{")) preloadThemeImports(css, importSources);
  return rewriteWithReport(css, {
    themeId,
    themeDir: THEMES_DIR,
    toAssetUrl: ASSET_URL,
    assetRoot: THEMES_DIR,
    importSources,
  });
}

interface ShellViolation {
  selector: string;
  declaration: string;
}

const SHELL_TOKEN_WHITELIST = loadTokenWhitelist();
const isShellAllowedToken = (prop: string): boolean =>
  prop.startsWith("--code-block-") && classifyToken(prop, SHELL_TOKEN_WHITELIST) === "content";

/** 检查改写产物：命中 `.code-block` 外壳的规则只能是白名单 `--code-block-*` content token，且不得带伪元素 */
function findShellViolations(css: string): ShellViolation[] {
  const violations: ShellViolation[] = [];
  parse(css).walkRules((rule) => {
    if (!isCodeBlockShellSelector(rule.selector)) return;
    if (/:{1,2}(before|after|first-line|first-letter)\b/i.test(rule.selector)) {
      violations.push({ selector: rule.selector, declaration: "pseudo-element" });
    }
    rule.walkDecls((decl) => {
      if (!isShellAllowedToken(decl.prop)) {
        violations.push({ selector: rule.selector, declaration: `${decl.prop}: ${decl.value}` });
      }
    });
  });
  return violations;
}

describe("#477 预装主题 .md-fences 外壳隔离", () => {
  it.each(BUNDLED_THEMES)("%s 改写产物不产生覆盖 .code-block 外壳结构的规则", (file) => {
    const original = readFileSync(resolve(THEMES_DIR, file), "utf8");
    // 前提：受影响预装主题确实携带 .md-fences 规则（或通过本地 @import 引入；防止空转断言）
    if (file !== "lapis-dark.css") {
      expect(original).toContain(".md-fences");
    } else {
      expect(original).toContain('@import "lapis.css"');
    }
    const result = rewriteTheme(file, `bundled:${file.replace(/\.css$/, "")}`);
    // lapis-dark 的外壳规则来自本地 @import：必须真的内联成功并参与隔离（防止负向断言空转）
    if (file === "lapis-dark.css") {
      expect(
        result.diagnostics.some(
          (d) => d.kind === "inlined-import" && d.target.includes("lapis.css"),
        ),
        "lapis-dark.css 必须成功内联 lapis.css（否则外壳隔离断言空转）",
      ).toBe(true);
    }
    const violations = findShellViolations(result.css);
    expect(
      violations,
      `${file} 仍存在覆盖代码块外壳结构的规则：\n${violations
        .map((v) => `  ${v.selector} → ${v.declaration}`)
        .join("\n")}`,
    ).toEqual([]);
    // 伪元素装饰一律不出现在外壳上（lapis 的顶部空行根因）
    expect(result.css).not.toMatch(/\.code-block:{1,2}(before|after)/);
  });

  it("notion 保留 inline code 样式，但不再把 .md-fences 规则映射到外壳", () => {
    const { css: out } = rewriteTheme("notion.css", "bundled:notion");
    // inline code 分支仍在（code, tt → code, code）
    expect(out).toContain(".editor-scroll .milkdown code");
    // 外壳规则不再包含 notion 的 border:none / border-radius / background-color
    expect(out).not.toMatch(/\.code-block\s*\{[^}]*border\s*:\s*none/);
    expect(out).not.toMatch(/\.code-block\s*\{[^}]*background-color\s*:\s*var\(--code-fence-bg-color\)/);
  });

  it("第三方主题可通过 .md-fences 自定义属性 token 表达配色，结构声明被丢弃", () => {
    const { css: out } = rewriteTheme(
      `.md-fences {
  border: none;
  border-radius: 2px;
  padding: 0.5rem;
  background: #123456;
  color: #abcdef;
  --editor-bg: #112233;
  --theme-private: red;
  --code-block-custom: red;
  --code-block-bg: #fffdf9;
  --code-block-border: #bfb096;
}
.md-fences::before {
  content: " ";
  display: block;
}
.code-block {
  border: none;
  background: #000000;
  --code-block-border: #bfb096;
}
.md-fences .md-lang {
  display: none;
  padding: 0;
  --code-block-bg: #fffdf9;
}
.code-block-toolbar {
  display: none;
  background: red;
  --code-block-toolbar-bg: #f0eade;
}
.code-block-cm {
  padding: 42px;
}
.code-block-copy {
  display: none;
}
.code-block-copy::before {
  content: " ";
  display: block;
}
:is(.md-fences:before, code) {
  content: " ";
  display: block;
}
:nth-child(2 of .md-fences) {
  border: none;
  --code-block-divider: #e6dccb;
}
li:nth-child(1 of .cm-s-inner) {
  color: red;
}`,
      "user:third-party-probe",
    );
    const violations = findShellViolations(out);
    expect(violations).toEqual([]);
    expect(out).toContain(".editor-scroll .milkdown .code-block");
    expect(out).toContain("--code-block-bg: #fffdf9");
    expect(out).toContain("--code-block-border: #bfb096");
    expect(out).not.toContain("#123456");
    expect(out).not.toContain("#abcdef");
    expect(out).not.toContain("#000000");
    expect(out).not.toContain("display: none");
    expect(out).not.toContain("padding: 42px");
    expect(out).not.toContain("background: red");
    expect(out).toContain("--code-block-toolbar-bg: #f0eade");
    expect(out).not.toContain("--editor-bg");
    expect(out).not.toContain("--theme-private");
    expect(out).not.toContain("--code-block-custom");
    expect(out).not.toContain("::before");
    expect(out).not.toContain(":before");
    expect(out).not.toContain(".cm-s-inner");
    expect(out).toContain(":nth-child(2 of .code-block)");
    expect(out).toContain("--code-block-divider: #e6dccb");
  });
});
