import { describe, expect, it } from "vitest";
import { rewriteWithReport, themePrefix } from "../../src/theme/typora/rewrite";
import { EDITOR_PREFIX } from "../../src/theme/typora/selector";
import { hashThemeCss, normalizeThemeCss } from "../../src/theme/typora/normalize";
import {
  classifyToken,
  isRejectedToken,
  loadTokenWhitelist,
} from "../../src/theme/typora/tokens";
import type { ThemeDiagnostic, ThemeRewriteContext } from "../../src/theme/typora/types";

/** Windows 形态的 convertFileSrc 期望值基准（台账 #4 实测：`http://asset.localhost/<encodeURIComponent(path)>`） */
const toAssetUrl = (abs: string) => `http://asset.localhost/${encodeURIComponent(abs)}`;

const THEME_DIR = "C:\\Users\\x\\AppData\\Roaming\\inklingmd\\themes\\demo";

function ctx(overrides: Partial<ThemeRewriteContext> = {}): ThemeRewriteContext {
  return {
    themeId: "user:demo",
    themeDir: THEME_DIR,
    toAssetUrl,
    ...overrides,
  };
}

function run(css: string, overrides: Partial<ThemeRewriteContext> = {}) {
  const diags: ThemeDiagnostic[] = [];
  const result = rewriteWithReport(css, ctx({ onDiagnostic: (d) => diags.push(d), ...overrides }));
  return { ...result, diagnostics: [...diags] };
}

/** assetProtocol.scope 的实际根（$APPDATA）：`../` 指向同包资源时仍可加载 */
const ASSET_ROOT = "C:\\Users\\x\\AppData\\Roaming\\inklingmd";

describe("#306 流水线第 0 步：规范化与内容哈希（N11-1 / N12）", () => {
  it("剥 BOM + 剥表首 @charset + 统一 LF", () => {
    const raw = "\uFEFF@charset \"UTF-8\";\r\n#write h1 { color: red; }\r\n";
    const { css, diagnostics } = normalizeThemeCss(raw);
    expect(css.startsWith("\uFEFF")).toBe(false);
    expect(css).not.toContain("@charset");
    expect(css).not.toContain("\r");
    expect(diagnostics.map((d) => d.kind)).toEqual(
      expect.arrayContaining(["normalize-bom", "normalize-charset", "normalize-eol"]),
    );
  });

  it("带 BOM / 不带 BOM 的同一主题得到**同一个 hash**（G9 快照一致性）", () => {
    const a = normalizeThemeCss("\uFEFF#write h1 { color: red; }\n").css;
    const b = normalizeThemeCss("#write h1 { color: red; }\r\n").css;
    expect(hashThemeCss(a)).toBe(hashThemeCss(b));
  });

  it("hash 对内容敏感（不同主题不得同 key）", () => {
    expect(hashThemeCss("a{}")).not.toBe(hashThemeCss("b{}"));
  });
});

describe("#306 C7 解析失败 → 整包拒绝", () => {
  it("未闭合块：返回空串 + parse-error 诊断（不注入半解析产物）", () => {
    const { css, rejected, diagnostics } = run("#write h1 { color: red;");
    expect(rejected).toBe(true);
    expect(css).toBe("");
    expect(diagnostics.some((d) => d.kind === "parse-error")).toBe(true);
  });
});

describe("#306 §C3（G8）：变量白名单拒绝 + 私有变量作用域收敛", () => {
  const css = `:root {
  --shell-bg: #000;      /* 外壳层：拒绝 */
  --text: #fff;          /* 基础变量：拒绝 */
  --my-private: #0f0;    /* 主题私有：保留 */
}
#write p { color: var(--my-private); background: var(--shell-bg); }`;

  it("拒绝集内的声明被删除，私有变量声明保留（四种输入形态）", () => {
    const { css: out, diagnostics } = run(css);
    expect(out).toContain("--my-private");
    expect(out).not.toContain("--shell-bg:");
    expect(out).not.toContain("--text:");
    const rejected = diagnostics.filter((d) => d.kind === "rejected-token").map((d) => d.target);
    expect(rejected).toEqual(expect.arrayContaining(["--shell-bg", "--text"]));
  });

  it("只引用未声明（跨规则引用）时不做引用侧改写：var() 保留，交由应用基线兜底", () => {
    const { css: out } = run(`#write p { color: var(--shell-bg, #123456); }`);
    expect(out).toContain("var(--shell-bg, #123456)");
  });

  it("既声明又被同规则引用：声明删除、引用保留（落到应用基线值）", () => {
    const { css: out } = run(`:root { --shell-bg: #000; } #write p { color: var(--shell-bg); }`);
    expect(out).not.toContain("--shell-bg:");
    expect(out).toContain("var(--shell-bg)");
  });

  it("私有变量被登记为「作用域收敛」，且声明落在编辑区前缀下", () => {
    const { css: out, diagnostics } = run(css);
    // :root 被收敛为编辑区前缀（2 段），私有变量声明在该块内
    const blocks = out.split("}");
    const scopedRoot = blocks.find((b) => b.includes(EDITOR_PREFIX) && b.includes("--my-private"));
    expect(scopedRoot).toBeTruthy();
    expect(diagnostics.some((d) => d.kind === "private-token-scoped" && d.target === "--my-private")).toBe(
      true,
    );
  });

  it("--content-* 允许覆盖（G4），且不会被拒绝", () => {
    const { css: out, diagnostics } = run(":root { --content-link: #f00; }");
    expect(out).toContain("--content-link: #f00");
    expect(diagnostics.some((d) => d.kind === "rejected-token")).toBe(false);
  });

  it("#479 垂直节奏 token 精确收归 base（拒绝集）优先于 --content- 前缀", () => {
    const whitelist = loadTokenWhitelist();
    const rejected = [
      "--content-line-height",
      "--content-paragraph-gap",
      "--content-list-item-gap",
      "--content-heading-h2-top",
      "--content-spacing-balanced-line-height",
      "--content-spacing-compact-paragraph-gap",
      "--content-block-gap",
    ];
    for (const token of rejected) {
      expect(classifyToken(token, whitelist), token).toBe("base");
      expect(isRejectedToken(token, whitelist), token).toBe(true);
    }
    // 主题仍可覆盖的普通内容 token 不被误伤
    expect(classifyToken("--content-link", whitelist)).toBe("content");
    expect(isRejectedToken("--content-link", whitelist)).toBe(false);
  });

  it("#479 第三方主题声明垂直节奏 token → 剥离 + rejected-token 诊断（唯一权威是应用预设）", () => {
    const spacingTokens = [
      "--content-line-height",
      "--content-paragraph-gap",
      "--content-list-gap",
      "--content-list-item-gap",
      "--content-nested-list-gap",
      "--content-block-gap",
      "--content-quote-gap",
      "--content-quote-padding-y",
      "--content-quote-paragraph-gap",
      "--content-rule-gap",
      "--content-table-gap",
      "--content-table-cell-padding-y",
      "--content-heading-h1-top",
      "--content-heading-h2-top",
      "--content-heading-h3-top",
      "--content-heading-h4-top",
      "--content-heading-h5-top",
      "--content-heading-h6-top",
      "--content-spacing-relaxed-line-height",
      "--content-spacing-balanced-line-height",
      "--content-spacing-compact-line-height",
    ];
    const decls = spacingTokens.map((t) => `${t}: 1.4;`).join(" ");
    const { css: out, diagnostics } = run(
      `:root { ${decls} }\n#write p { line-height: var(--content-line-height); }`,
    );
    for (const token of spacingTokens) {
      expect(out, `${token} 的声明必须被剥离`).not.toContain(`${token}:`);
      expect(
        diagnostics.some((d) => d.kind === "rejected-token" && d.target === token),
        `${token} 必须产生 rejected-token 诊断`,
      ).toBe(true);
    }
    // 引用式 var() 保留：运行时自然解析到应用预设值（拒绝赋值 + 引用兜底）
    expect(out).toContain("var(--content-line-height)");
  });
});

describe("#306 §C4（G12）：仅 theme 层剥 !important", () => {
  it("剥离主题的 !important 并登记为已知差异", () => {
    const { css: out, diagnostics } = run("#write h1 { color: red !important; }");
    expect(out).not.toContain("!important");
    expect(diagnostics.filter((d) => d.kind === "stripped-important")).toHaveLength(1);
  });
});

describe("#306 §C9（G7-b）：资源 url() 重写 + @import 内联", () => {
  it("相对路径按**主题目录**解析并重写为 asset 绝对 URL；data/http/绝对路径不重写", () => {
    const { css: out, diagnostics } = run(
      `#write p {
  background: url("img/bg.png");
  border-image: url('../up.png') 30;
  cursor: url(icons/cur.cur), auto;
  list-style-image: url(/abs.png);
  mask: url(data:image/png;base64,AAA);
  background-image: image-set(url("img/a.png") 1x, url("img/b.png") 2x);
}`,
      { assetRoot: ASSET_ROOT },
    );
    expect(out).toContain(`url("${toAssetUrl(`${THEME_DIR}\\img\\bg.png`)}")`);
    // `../up.png` 解析到同包（$APPDATA 内）→ 仍重写，可加载（原文单引号形态保留）
    expect(out).toContain(`url('${toAssetUrl("C:\\Users\\x\\AppData\\Roaming\\inklingmd\\themes\\up.png")}')`);
    // 裸 url() 形态保持裸写（convertFileSrc 产物已编码，无空格/括号）
    expect(out).toContain(`url(${toAssetUrl(`${THEME_DIR}\\icons\\cur.cur`)})`);
    expect(out).toContain("url(/abs.png)"); // 绝对路径不重写（§C9 边界）
    expect(out).toContain("url(data:image/png;base64,AAA)"); // data: 不重写
    expect(out).toContain(`url("${toAssetUrl(`${THEME_DIR}\\img\\a.png`)}")`); // image-set 多候选
    expect(out).toContain(`url("${toAssetUrl(`${THEME_DIR}\\img\\b.png`)}")`);
    expect(diagnostics.some((d) => d.kind === "rewritten-url")).toBe(true);
  });

  it("越出 asset 根的相对路径降级（登记 dropped-url，不重写为 asset URL）", () => {
    const { css: out, diagnostics } = run("#write p { background: url('../../../../secret.png'); }", {
      assetRoot: ASSET_ROOT,
    });
    expect(diagnostics.some((d) => d.kind === "dropped-url")).toBe(true);
    expect(out).not.toContain(toAssetUrl("C:\\Users\\x\\secret.png"));
  });

  it("@font-face 的多候选 src 与 format() 保留，local() 永不重写", () => {
    const { css: out } = run(`@font-face {
  font-family: "DemoFont";
  src: local("DemoFont"), url("fonts/demo.woff2") format("woff2"), url("fonts/demo.woff") format("woff");
}`);
    expect(out).toContain('local("DemoFont")');
    expect(out).toContain('format("woff2")');
    expect(out).toContain(`url("${toAssetUrl(`${THEME_DIR}\\fonts\\demo.woff2`)}") format("woff2")`);
    expect(out).toContain(`url("${toAssetUrl(`${THEME_DIR}\\fonts\\demo.woff`)}") format("woff")`);
  });

  it("本地 @import 读取并内联（不得重写为 asset URL，P1-6）", () => {
    const importPath = `${THEME_DIR}\\part.css`;
    const sources = new Map<string, string>([[importPath, "@import \"nested.css\";\n#write h2 { color: blue; }"]]);
    const nestedPath = `${THEME_DIR}\\nested.css`;
    sources.set(nestedPath, "#write h3 { color: green; }");
    const { css: out, diagnostics } = run('@import "part.css";\n#write h1 { color: red; }', {
      importSources: sources,
    });
    expect(out).not.toContain("@import");
    expect(out).not.toContain("http://asset.localhost");
    expect(out).toContain(`${EDITOR_PREFIX} h2`);
    expect(out).toContain(`${EDITOR_PREFIX} h3`); // 递归内联
    expect(diagnostics.filter((d) => d.kind === "inlined-import")).toHaveLength(2);
  });

  it("远程 @import 丢弃并登记", () => {
    const { css: out, diagnostics } = run('@import url("https://fonts.googleapis.com/css?family=X");');
    expect(out).not.toContain("fonts.googleapis.com");
    expect(diagnostics.some((d) => d.kind === "dropped-import")).toBe(true);
  });

  it("@import 循环引用被拦截（不成环）", () => {
    const a = `${THEME_DIR}\\a.css`;
    const b = `${THEME_DIR}\\b.css`;
    const sources = new Map<string, string>([
      [a, '@import "b.css";\n#write h2 { color: blue; }'],
      [b, '@import "a.css";\n#write h3 { color: green; }'],
    ]);
    const { css: out, diagnostics } = run('@import "a.css";', { importSources: sources });
    expect(out).toContain(`${EDITOR_PREFIX} h2`);
    expect(out).toContain(`${EDITOR_PREFIX} h3`);
    expect(diagnostics.some((d) => d.kind === "dropped-import" && d.reason.includes("循环"))).toBe(true);
  });

  it("@import 递归深度上限生效", () => {
    const sources = new Map<string, string>();
    for (let i = 0; i < 10; i++) {
      sources.set(`${THEME_DIR}\\d${i}.css`, `@import "d${i + 1}.css";\n#write h2 { color: blue; }`);
    }
    const { diagnostics } = run('@import "d0.css";', { importSources: sources, maxImportDepth: 3 });
    expect(diagnostics.some((d) => d.kind === "dropped-import" && d.reason.includes("深度"))).toBe(true);
  });
});

describe("#306 §C10（I3/N9/N10）：全局名称前缀化 + 引用重写", () => {
  const prefix = themePrefix("user:demo");
  const css = `@keyframes fade-in { from { opacity: 0 } to { opacity: 1 } }
@keyframes cube-spin { from { transform: none } }
@counter-style demo-dots { system: cyclic; symbols: "•"; }
@property --demo-prop { syntax: "<color>"; inherits: false; initial-value: #000; }
@font-face { font-family: "DemoFont"; src: local("DemoFont"), url("f.woff2"); }
#write h1 { animation: 2s fade-in, 1s cube-spin; font-family: "DemoFont", "Segoe UI", sans-serif; font: 12px/1.4 DemoFont, serif; }
#write h2 { animation: 2s menu-in; font-family: "Segoe UI", serif; }`;

  it("keyframes / counter-style / font-face family 加前缀，@property 整个丢弃", () => {
    const { css: out, diagnostics } = run(css);
    expect(out).toContain(`@keyframes ${prefix}-fade-in`);
    expect(out).toContain(`@keyframes ${prefix}-cube-spin`);
    expect(out).toContain(`@counter-style ${prefix}-demo-dots`);
    expect(out).not.toContain("@property");
    expect(out).toContain(`font-family: "${prefix}-DemoFont"`);
    expect(diagnostics.some((d) => d.kind === "dropped-at-rule" && d.target.includes("@property"))).toBe(true);
  });

  it("负例①：回退链里的通用族/系统族名不被改名", () => {
    const { css: out } = run(css);
    expect(out).toContain('"Segoe UI"');
    expect(out).toContain("sans-serif");
    expect(out).toContain("serif");
    expect(out).not.toContain(`"${prefix}-Segoe UI"`);
  });

  it("负例②：引用未声明的 keyframes（复用应用侧）不被改名", () => {
    const { css: out } = run(css);
    // menu-in 是应用侧动画（主题未声明）→ 必须原样保留，否则动画静默消失
    expect(out).toContain("animation: 2s menu-in");
    expect(out).not.toContain(`${prefix}-menu-in`);
  });

  it("负例③：local() 里的字体名不被改名（系统字体名不属主题命名空间）", () => {
    const { css: out } = run(css);
    expect(out).toContain('local("DemoFont")');
    expect(out).not.toContain(`local("${prefix}-DemoFont")`);
  });

  it("animation 简写与逗号列表里的主题 keyframes 都同步改名", () => {
    const { css: out, diagnostics } = run(css);
    expect(out).toContain(`animation: 2s ${prefix}-fade-in, 1s ${prefix}-cube-spin`);
    expect(diagnostics.filter((d) => d.kind === "rewritten-ref").length).toBeGreaterThanOrEqual(3);
  });

  it("诊断区分「声明侧重命名」与「引用侧重写」（矩阵列口径）", () => {
    const { diagnostics } = run(css);
    // 声明侧（@font-face family / @keyframes / @counter-style）→ prefixed-name
    const declared = diagnostics.filter((d) => d.kind === "prefixed-name").map((d) => d.target);
    expect(declared).toContain("@font-face font-family: DemoFont");
    expect(declared).toContain("fade-in");
    expect(declared).toContain("cube-spin");
    expect(declared).toContain("demo-dots");
    // 引用侧（font-family / font / animation 用法）→ rewritten-ref，两列互不混淆
    const referenced = diagnostics.filter((d) => d.kind === "rewritten-ref").map((d) => d.target);
    expect(referenced.some((t) => t.startsWith("font-family: DemoFont"))).toBe(true);
    expect(referenced).not.toContain("@font-face font-family: DemoFont");
  });

  it("font 简写里的族名同样改名", () => {
    const { css: out } = run(css);
    expect(out).toContain(`font: 12px/1.4 "${prefix}-DemoFont", serif`);
  });
});

describe("#306 §C2：条件规则递归 + Typora 专有 at-rule", () => {
  it("@media 内部规则同样前缀化（含 @media print）", () => {
    const { css: out } = run("@media print { #write h1 { color: red; } }");
    expect(out).toContain("@media print");
    expect(out).toContain(`${EDITOR_PREFIX} h1`);
  });

  it("@include-when-export 翻译为 @media print 并递归改写（真实主题实测存在）", () => {
    const { css: out, diagnostics } = run("@include-when-export { #write code { color: red; } }");
    expect(out).toContain("@media print");
    expect(out).toContain(`${EDITOR_PREFIX} code`);
    expect(diagnostics.some((d) => d.target === "@include-when-export")).toBe(true);
  });

  it("@layer 丢弃（防止注入应用的层命名空间）；未知 at-rule 保守丢弃", () => {
    const { css: out, diagnostics } = run("@layer base { #write h1 { color: red } } @weird x { a: b }");
    expect(out).not.toContain("@layer");
    expect(out).not.toContain("@weird");
    expect(diagnostics.filter((d) => d.kind === "dropped-at-rule").length).toBeGreaterThanOrEqual(2);
  });

  it("#488 的 at-rule 处置同样只认自有键：@constructor / @__proto__ 走未登记分支", () => {
    for (const name of ["constructor", "toString", "hasOwnProperty", "__proto__"]) {
      const { css: out, diagnostics } = run(`@${name} x { a: b }`);
      expect(out).not.toContain(`@${name}`);
      const diag = diagnostics.find((d) => d.kind === "dropped-at-rule");
      expect(diag).toBeDefined();
      expect(diag!.target).toBe(`@${name.toLowerCase()}`);
      expect(typeof diag!.reason).toBe("string");
      expect(diag!.reason).toContain("未登记的 at-rule");
    }
  });

  it("@keyframes 内部的步进选择器（0% / from）不被前缀化", () => {
    const { css: out } = run("@keyframes dice { 0% { opacity: 0 } 100% { opacity: 1 } }");
    expect(out).toContain("0%");
    expect(out).toContain("100%");
    expect(out).not.toContain(`${EDITOR_PREFIX} 0%`);
  });
});

describe("#306 G1 + 作用域隔离：CM5 类与 Typora 窗口级 UI 规则被丢弃", () => {
  it("主题里的 .cm-* / .CodeMirror-* 规则一律丢弃（语法高亮归 codeBlockTheme）", () => {
    const { css: out, diagnostics } = run(
      ".cm-s-inner { color: red; } .CodeMirror-gutters { background: #000; } #write h1 { color: blue; }",
    );
    expect(out).not.toContain(".cm-");
    expect(out).not.toContain(".CodeMirror");
    expect(out).toContain(`${EDITOR_PREFIX} h1`);
    expect(diagnostics.filter((d) => d.kind === "dropped-selector").length).toBeGreaterThanOrEqual(2);
  });

  it("裸标签选择器被加前缀（隔离失效的常见来源）", () => {
    const { css: out } = run("table { border-collapse: collapse } img { border-radius: 4px }");
    expect(out).toContain(`${EDITOR_PREFIX} table`);
    expect(out).toContain(`${EDITOR_PREFIX} img`);
  });
});

describe("#477 代码块外壳隔离：.md-fences 结构声明丢弃、仅保留白名单 token", () => {
  it("主体规则的结构声明全部丢弃并登记 isolated-shell，仅保留白名单 --code-block-* token", () => {
    const { css: out, diagnostics } = run(`.md-fences {
  border: none;
  border-radius: 4px;
  padding: 2px 4px 0;
  margin: 15px 0;
  background: #f7f6f3;
  color: #ec5757;
  font-family: monospace;
  font-size: 0.975em;
  font-weight: 500;
  --code-block-bg: #fffdf9;
  --code-block-border: #bfb096;
}`);
    expect(out).toContain(`${EDITOR_PREFIX} .code-block`);
    expect(out).toContain("--code-block-bg: #fffdf9");
    expect(out).toContain("--code-block-border: #bfb096");
    for (const prop of [
      "border",
      "border-radius",
      "padding",
      "margin",
      "background",
      "color",
      "font-family",
      "font-size",
      "font-weight",
    ]) {
      expect(out, `结构声明 ${prop} 不应出现在外壳规则里`).not.toMatch(
        new RegExp(`^\\s*${prop}\\s*:`, "m"),
      );
    }
    const isolated = diagnostics.filter((d) => d.kind === "isolated-shell");
    expect(isolated).toHaveLength(9);
    expect(isolated.every((d) => d.reason.includes("#477"))).toBe(true);
  });

  it("混合列表 .md-fences, code, tt 只丢弃外壳分支，inline code 样式完整保留", () => {
    const { css: out, diagnostics } = run(
      `.md-fences, code, tt {
  border: none;
  border-radius: 4px;
  padding: 2px 4px;
  background-color: #f7f6f3;
  color: #ec5757;
}`,
    );
    expect(out).not.toContain(".code-block");
    expect(out).toContain(`${EDITOR_PREFIX} code`);
    expect(out).toContain("border-radius: 4px");
    expect(out).toContain("background-color: #f7f6f3");
    expect(diagnostics.filter((d) => d.kind === "isolated-shell")).toHaveLength(5);
  });

  it("外壳伪元素规则整条丢弃（lapis .md-fences:before 不再撑出空行）", () => {
    const { css: out, diagnostics } = run(
      `.md-fences:before {
  content: ' ';
  display: block;
  width: 100%;
  margin-bottom: -7px;
}`,
    );
    expect(out.trim()).toBe("");
    expect(
      diagnostics.some((d) => d.kind === "dropped-selector" && d.reason.includes("伪元素")),
    ).toBe(true);
  });

  it("外壳规则里的越权 token 赋值仍按 G8 拒绝；剩余无可用声明时整条规则移除", () => {
    const { css: out, diagnostics } = run(".md-fences { --text: #fff; border: none; }");
    expect(out.trim()).toBe("");
    expect(
      diagnostics.some((d) => d.kind === "rejected-token" && d.target === "--text"),
    ).toBe(true);
  });

  it("外壳伪类规则（:hover）同样只保留 token，结构声明丢弃", () => {
    const { css: out } = run(
      ".md-fences:hover { box-shadow: 0 0 10px red; border-color: red; --code-block-focus: #0d6e63; }",
    );
    expect(out).toContain(`${EDITOR_PREFIX} .code-block:hover`);
    expect(out).toContain("--code-block-focus: #0d6e63");
    expect(out).not.toContain("box-shadow");
    expect(out).not.toContain("border-color");
  });

  it("第三方主题直写 .code-block / :is(.md-fences:before) 同样被隔离", () => {
    const { css: out, diagnostics } = run(
      `.code-block { border: none; background: red; --code-block-bg: #fefcf7; }
:is(.md-fences:before, code) { content: " "; display: block; }`,
    );
    expect(out).toContain(`${EDITOR_PREFIX} .code-block`);
    expect(out).toContain("--code-block-bg: #fefcf7");
    expect(out).not.toMatch(/^\s*(border|background|content|display)\s*:/m);
    expect(out).not.toContain(":before");
    expect(diagnostics.filter((d) => d.kind === "isolated-shell")).toHaveLength(2);
  });

  it("混合列表含白名单 --code-block-* token：外壳分支单前缀且同一源声明不重复处置/诊断", () => {
    const { css: out, diagnostics } = run(
      `.md-fences, code { --code-block-bg: #fffdf9 !important; --text: #fff; border: none; }`,
    );
    expect(out).not.toContain(".editor-scroll .milkdown .editor-scroll .milkdown");
    expect(out).toContain(`${EDITOR_PREFIX} .code-block`);
    // 同一源声明只诊断一次（G12 / G8 / #477）
    expect(diagnostics.filter((d) => d.kind === "stripped-important")).toHaveLength(1);
    expect(diagnostics.filter((d) => d.kind === "rejected-token")).toHaveLength(1);
    expect(diagnostics.filter((d) => d.kind === "isolated-shell")).toHaveLength(1);

    const shellStart = out.indexOf(`${EDITOR_PREFIX} .code-block`);
    expect(shellStart).toBeGreaterThan(0);
    const normalBlock = out.slice(0, shellStart);
    const shellBlock = out.slice(shellStart);
    // 正常分支（inline code）保留结构声明与合法 token，越权 token 已删
    expect(normalBlock).toContain("--code-block-bg: #fffdf9");
    expect(normalBlock).toMatch(/\bborder:\s*none;/);
    expect(normalBlock).not.toContain("--text");
    expect(normalBlock).not.toContain("!important");
    // 外壳分支只保留白名单 --code-block-* token，不残留结构声明 / 越权 token
    expect(shellBlock).toContain("--code-block-bg: #fffdf9");
    expect(shellBlock).not.toMatch(/\bborder\s*:/);
    expect(shellBlock).not.toContain("--text");
  });

  it("外壳主体只保留 --code-block-* 白名单 token；其他自定义属性被丢弃并登记", () => {
    const shellOnly = run(
      `.md-fences { --radius-md: 2px; --editor-bg: #000; --theme-private: red; --code-block-custom: red; --code-block-bg: #fffdf9; }
.code-block { --editor-bg: #111; --code-block-border: #bfb096; }`,
    );
    expect(shellOnly.css).toContain("--code-block-bg: #fffdf9");
    expect(shellOnly.css).toContain("--code-block-border: #bfb096");
    expect(shellOnly.css).not.toContain("--radius-md");
    expect(shellOnly.css).not.toContain("--editor-bg");
    expect(shellOnly.css).not.toContain("--theme-private");
    // 前缀像 --code-block-* 但不在白名单 content 列表的变量同样丢弃（白名单契约，不只是前缀）
    expect(shellOnly.css).not.toContain("--code-block-custom");
    expect(shellOnly.diagnostics.filter((d) => d.kind === "rejected-token")).toHaveLength(1);
    expect(
      shellOnly.diagnostics.some((d) => d.kind === "rejected-token" && d.target === "--radius-md"),
    ).toBe(true);
    const shellOnlyIsolatedTargets = shellOnly.diagnostics
      .filter((d) => d.kind === "isolated-shell")
      .map((d) => d.target);
    expect(shellOnlyIsolatedTargets).toHaveLength(4);
    expect(shellOnlyIsolatedTargets).toEqual(
      expect.arrayContaining([
        "--editor-bg: #000",
        "--theme-private: red",
        "--code-block-custom: red",
        "--editor-bg: #111",
      ]),
    );

    const mixed = run(
      `.md-fences, code { --editor-bg: #000; --theme-private: red; --code-block-custom: red; --radius-md: 2px; --code-block-bg: #fffdf9; border: none; }`,
    );
    expect(mixed.css).not.toContain("--radius-md");
    const shellStart = mixed.css.indexOf(`${EDITOR_PREFIX} .code-block`);
    expect(shellStart).toBeGreaterThan(0);
    const normalBlock = mixed.css.slice(0, shellStart);
    const shellBlock = mixed.css.slice(shellStart);
    expect(normalBlock).toContain("--editor-bg: #000");
    expect(normalBlock).toContain("--theme-private: red");
    expect(normalBlock).toContain("--code-block-custom: red");
    expect(normalBlock).toMatch(/\bborder:\s*none;/);
    expect(shellBlock).not.toContain("--editor-bg");
    expect(shellBlock).not.toContain("--theme-private");
    expect(shellBlock).not.toContain("--code-block-custom");
    expect(shellBlock).toContain("--code-block-bg: #fffdf9");
    expect(shellBlock).not.toMatch(/\bborder\s*:/);
    expect(
      mixed.diagnostics.filter((d) => d.kind === "rejected-token"),
    ).toHaveLength(1);
    expect(
      mixed.diagnostics.some((d) => d.kind === "rejected-token" && d.target === "--radius-md"),
    ).toBe(true);
    const mixedIsolatedTargets = mixed.diagnostics
      .filter((d) => d.kind === "isolated-shell")
      .map((d) => d.target);
    expect(mixedIsolatedTargets).toHaveLength(4);
    expect(mixedIsolatedTargets).toEqual(
      expect.arrayContaining([
        "border: none",
        "--editor-bg: #000",
        "--theme-private: red",
        "--code-block-custom: red",
      ]),
    );
  });

  it("9 层嵌套 :is(.md-fences) 仍被隔离（不得漏出结构声明）", () => {
    let nested = ".md-fences";
    for (let i = 0; i < 9; i++) nested = `:is(${nested})`;
    const { css: out, diagnostics } = run(
      `${nested} { border: 2px solid red; background: #fff; --code-block-bg: #fefcf7; }`,
    );
    expect(out).toContain("--code-block-bg: #fefcf7");
    expect(out).not.toMatch(/\bborder:\s*2px/);
    expect(out).not.toMatch(/\bbackground:\s*#fff/);
    expect(diagnostics.filter((d) => d.kind === "isolated-shell")).toHaveLength(2);
  });

  it("外壳内部布局节点（语言栏/工具栏/CM 宿主/复制按钮）结构声明丢弃、仅保留白名单 token", () => {
    const { css: out, diagnostics } = run(
      `.md-fences .md-lang { display: none; padding: 0; --code-block-bg: #fffdf9; }
.code-block-toolbar { display: none; background: red; --code-block-toolbar-bg: #f0eade; }
.code-block-cm { padding: 42px; --code-block-bg: #fffdf9; }
.code-block-copy { display: none; }
.code-block-copy::before { content: " "; display: block; }`,
    );
    expect(out).toContain(`${EDITOR_PREFIX} .code-block .code-block-lang`);
    expect(out).toContain("--code-block-bg: #fffdf9");
    expect(out).toContain("--code-block-toolbar-bg: #f0eade");
    expect(out).not.toContain("display: none");
    expect(out).not.toContain("padding: 0");
    expect(out).not.toContain("padding: 42px");
    expect(out).not.toContain("background: red");
    expect(out).not.toContain("::before");
    expect(out).not.toMatch(/\.code-block-copy\s*\{/);
    const isolated = diagnostics.filter((d) => d.kind === "isolated-shell");
    expect(isolated.map((d) => d.target)).toEqual(
      expect.arrayContaining(["display: none", "padding: 0", "background: red", "padding: 42px"]),
    );
    expect(
      diagnostics.some((d) => d.kind === "dropped-selector" && d.reason.includes("伪元素")),
    ).toBe(true);
  });

  it("普通分支外壳排除为零特异性 :where(:not(...))，不抬高主题规则特异性", () => {
    const { css: out } = run(
      `div { color: rgb(255, 0, 0); }
.md-math-block { color: rgb(0, 0, 255); }`,
    );
    expect(out).toContain(
      `${EDITOR_PREFIX} div:where(:not(.code-block, .code-block-toolbar, .code-block-lang, .code-block-cm, .code-block-copy, .code-block-copy-icons, .code-block-copy-icon, .code-block-copy-live, .code-block-placeholder, .code-block *))`,
    );
    expect(out).not.toContain("div:not(");
    expect(out).toContain(`${EDITOR_PREFIX} .math-display`);
    expect(out).not.toContain(".math-display:where(:not(");
  });

  it(":nth-child(... of S) 命中 .md-fences 外壳时同样隔离；参数内 CM/UI 类整条丢弃", () => {
    const { css: out, diagnostics } = run(
      `:nth-child(2n+1 of .md-fences) { border: none; background: red; --code-block-bg: #fefcf7; }
li:nth-child(1 of :is(.cm-s-inner, h1)) { color: red; }
li:nth-child(1 of #typora-sidebar) { color: red; }`,
    );
    expect(out).toContain("--code-block-bg: #fefcf7");
    expect(out).toContain(":nth-child(2n+1 of .code-block)");
    expect(out).not.toMatch(/\bborder:\s*none/);
    expect(out).not.toMatch(/\bbackground:\s*red/);
    expect(out).not.toContain(".cm-s-inner");
    expect(out).not.toContain("#typora-sidebar");
    expect(diagnostics.filter((d) => d.kind === "isolated-shell")).toHaveLength(2);
    expect(diagnostics.some((d) => d.kind === "dropped-selector" && d.reason.includes(".cm-"))).toBe(
      true,
    );
    expect(diagnostics.some((d) => d.kind === "dropped-selector" && d.reason.includes("#typora-sidebar"))).toBe(
      true,
    );
  });
});
