import { describe, expect, it } from "vitest";
import selectorParser from "postcss-selector-parser";
import {
  EDITOR_PREFIX,
  isCodeBlockShellSelector,
  rewriteSelectorListSplit,
} from "../../src/theme/typora/selector";
import type { ThemeDiagnostic } from "../../src/theme/typora/types";

const SHELL_EXCLUSION =
  ":where(:not(.code-block, .code-block-toolbar, .code-block-lang, .code-block-cm, .code-block-copy, .code-block-copy-icons, .code-block-copy-icon, .code-block-copy-live, .code-block-placeholder, .code-block *))";

/** 便捷：收集诊断并返回改写结果（普通分支 + #477 代码块外壳分支） */
function rewrite(selector: string): {
  out: string | null;
  shell: string | null;
  diags: ThemeDiagnostic[];
} {
  const diags: ThemeDiagnostic[] = [];
  const split = rewriteSelectorListSplit(selector, (d) => diags.push(d));
  return { out: split.normal, shell: split.shell, diags };
}

/** I1（G6）：输出选择器的 class/attr/id 计数不得超过基线对应规则（基线 = 前缀 + 原选择器） */
function specificityParts(selector: string): { classes: number; attrs: number; ids: number } {
  const stripped = selector.replace(/\[[^\]]*\]/g, (m) => " ".repeat(m.length));
  const classes = (selector.match(/\[/g) ?? []).length;
  const ids = (stripped.match(/#[\w-]+/g) ?? []).length;
  const classCount = (stripped.match(/\.[\w-]+/g) ?? []).length;
  return { classes: classCount, attrs: classes, ids };
}

describe("#306 S11 选择器三分类前缀收敛（§C1/§C2）", () => {
  describe("分类 A：可加前缀（含裸标签、#write 后代、文档级类名映射）", () => {
    const cases: [string, string | null][] = [
      ["#write h1", `${EDITOR_PREFIX} h1`],
      // §4.3 直系子翻译：Typora 的 `#write` 就是内容块的父亲，本应用 `.milkdown` 与内容块之间
      // 还隔着内容根 `.ProseMirror`（真实 DOM）→ `> X` 翻译为 `> * > X`（=「内容根的直系子」）
      ["#write > h1", `${EDITOR_PREFIX} > * > h1`],
      ["#write > h1:first-child", `${EDITOR_PREFIX} > * > h1:first-child`],
      ["#write > *", `${EDITOR_PREFIX} > * > *${SHELL_EXCLUSION}`],
      ["#write > ul > li", `${EDITOR_PREFIX} > * > ul > li`],
      // 紧凑写法（`#write>h3`）归一为「前缀 + 空格 + `>`」形态，与带空格写法输出一致
      ["#write>h3:before", `${EDITOR_PREFIX} > * > h3:before`],
      // `:has()` 内层是相对选择器：不加前缀，但 `>` 同样做真实内容根翻译
      ["#write:has(> table)", `${EDITOR_PREFIX}:has(> * > table)`],
      ["#write:has(table)", `${EDITOR_PREFIX}:has(table)`],
      ["#write:has(> table) > p", `${EDITOR_PREFIX}:has(> * > table) > * > p`],
      ["#write p", `${EDITOR_PREFIX} p`],
      ["#write ol li", `${EDITOR_PREFIX} ol li`],
      ["#write table thead th", `${EDITOR_PREFIX} table thead th`],
      ["#write strong", `${EDITOR_PREFIX} strong`],
      ["table", `${EDITOR_PREFIX} table`],
      ["img", `${EDITOR_PREFIX} img${SHELL_EXCLUSION}`],
      ["a", `${EDITOR_PREFIX} a`],
      ["hr", `${EDITOR_PREFIX} hr`],
      ["tt", `${EDITOR_PREFIX} code`],
      ["#write pre.md-meta-block", `${EDITOR_PREFIX} pre.frontmatter-block`],
      [".md-toc", `${EDITOR_PREFIX} .toc-block`],
      [".md-diagram-panel", `${EDITOR_PREFIX} .mermaid-block`],
      ["sup.md-footnote", `${EDITOR_PREFIX} sup.footnote-ref`],
      ["#write .md-footnote", `${EDITOR_PREFIX} .footnote-ref`],
      [".md-inline-math script", `${EDITOR_PREFIX} .math-inline script`],
      ["h1.md-focus", null],
      [".not-a-typora-class h2", `${EDITOR_PREFIX} .not-a-typora-class h2`],
      [".md-task-list-item > input", `${EDITOR_PREFIX} [data-item-type=task] > input`],
    ];
    it.each(cases)("%s → %s", (input, expected) => {
      expect(rewrite(input).out).toBe(expected);
    });
  });

  describe("#488 类名/标签映射只认自有键（不沿 Object.prototype 查找）", () => {
    const protoKeys = [
      "constructor",
      "toString",
      "valueOf",
      "hasOwnProperty",
      "isPrototypeOf",
      "propertyIsEnumerable",
      "toLocaleString",
      "__proto__",
    ];
    it.each(protoKeys)(".%s 与未映射普通类输出一致（不得改写成 native code）", (key) => {
      const { out, shell, diags } = rewrite(`.${key}`);
      expect(shell).toBeNull();
      expect(diags).toEqual([]);
      expect(out).not.toContain("native code");
      expect(out).toBe(`${EDITOR_PREFIX} .${key}${SHELL_EXCLUSION}`);
      // 与未映射普通类输出形态一致（仅类名不同）：前缀 + 原类名 + 零特异性外壳排除
      expect(out).toBe(rewrite(".unmapped-plain-class").out!.replace(".unmapped-plain-class", `.${key}`));
    });

    it("原型链同名类名与真实映射共存时各自正确", () => {
      expect(rewrite(".md-toc.constructor").out).toBe(`${EDITOR_PREFIX} .toc-block.constructor`);
      expect(rewrite(".md-task-list-item.toString").out).toBe(
        `${EDITOR_PREFIX} [data-item-type=task].toString`,
      );
    });

    it("嵌套 :is() 内层同样不命中原型链", () => {
      const { out } = rewrite(":is(.constructor, .toString)");
      expect(out).not.toContain("native code");
      expect(out).toContain(`${EDITOR_PREFIX} .constructor`);
      expect(out).toContain(`${EDITOR_PREFIX} .toString`);
    });

    it("标签映射同样不命中原型链（constructor 标签保持原样）", () => {
      const { out } = rewrite("constructor");
      expect(out).toBe(`${EDITOR_PREFIX} constructor`);
    });
  });

  describe("分类 B：根级收敛为 2 段编辑区前缀", () => {
    const cases: [string, string][] = [
      ["#write", EDITOR_PREFIX],
      ["body", EDITOR_PREFIX],
      ["html", EDITOR_PREFIX],
      [":root", EDITOR_PREFIX],
      ["*", EDITOR_PREFIX],
      ["#write *", `${EDITOR_PREFIX} *${SHELL_EXCLUSION}`],
      ["html body", EDITOR_PREFIX],
      ["html body h1", `${EDITOR_PREFIX} h1`],
      ["body p", `${EDITOR_PREFIX} p`],
      [":root h1", `${EDITOR_PREFIX} h1`],
      [".typora-export h1", `${EDITOR_PREFIX} h1`],
      ["html.typora-export h1", `${EDITOR_PREFIX} h1`],
    ];
    it.each(cases)("%s → %s", (input, expected) => {
      expect(rewrite(input).out).toBe(expected);
    });

    it("根级收敛必须留下诊断（矩阵登记来源）", () => {
      const { diags } = rewrite("body");
      expect(diags.map((d) => d.kind)).toContain("scoped-root");
    });

    it("根级复合条件（body.custom）丢弃附加条件并登记", () => {
      const { out, diags } = rewrite("body.custom h1");
      expect(out).toBe(`${EDITOR_PREFIX} h1`);
      expect(diags.some((d) => d.kind === "scoped-root" && d.reason.includes(".custom"))).toBe(true);
    });
  });

  describe("分类 C：丢弃（CM5/CM 类、Typora 窗口级 UI、原生嵌套）", () => {
    const dropped: string[] = [
      ".cm-s-inner",
      ".CodeMirror",
      ".md-fences .CodeMirror",
      "#write .CodeMirror-code > *",
      ".on-focus-mode .CodeMirror.cm-s-inner:not(.CodeMirror-focused) *",
      "#typora-sidebar",
      ".mac-seamless-mode #typora-sidebar",
      "#top-titlebar",
      ".megamenu-menu-panel",
      ".outline-item",
      ".btn-default",
      ".dropdown-menu>li>a:hover",
      "#write > h3.md-focus:before",
      ".task-list",
      ".anchor",
      "& h1",
      ".md-rawblock-container",
    ];
    it.each(dropped)("丢弃：%s", (input) => {
      const { out, diags } = rewrite(input);
      expect(out).toBeNull();
      expect(diags.some((d) => d.kind === "dropped-selector")).toBe(true);
    });

    it("混合列表里只丢弃不可映射项，其余保留", () => {
      const { out } = rewrite(".btn-default, #write h1, .cm-s-inner");
      expect(out).toBe(`${EDITOR_PREFIX} h1`);
    });
  });

  describe("#477 代码块外壳隔离：主体命中 .md-fences 的选择器单独分流", () => {
    it(".md-fences 与根级写法进 shell 分支（不再进入普通声明流）", () => {
      const a = rewrite(".md-fences");
      expect(a.out).toBeNull();
      expect(a.shell).toBe(`${EDITOR_PREFIX} .code-block`);

      const b = rewrite("#write .md-fences");
      expect(b.out).toBeNull();
      expect(b.shell).toBe(`${EDITOR_PREFIX} .code-block`);

      const c = rewrite('.enable-diagrams pre.md-fences[lang="mermaid"]');
      expect(c.out).toBeNull();
      expect(c.shell).toBe(`${EDITOR_PREFIX} pre.code-block[lang="mermaid"]`);
    });

    it("外壳伪元素规则（:before / ::after）直接丢弃并登记", () => {
      for (const input of [
        ".md-fences:before",
        ".md-fences::after",
        ".md-fences:BEFORE",
        "#write .md-fences:before",
      ]) {
        const { out, shell, diags } = rewrite(input);
        expect(out).toBeNull();
        expect(shell).toBeNull();
        expect(diags.some((d) => d.kind === "dropped-selector" && d.reason.includes("伪元素"))).toBe(
          true,
        );
      }
    });

    it("应用类名 .code-block 直写同样进 shell 分支（第三方主题不能绕过 .md-fences 映射）", () => {
      const { out, shell } = rewrite(".code-block");
      expect(out).toBeNull();
      expect(shell).toBe(`${EDITOR_PREFIX} .code-block`);
    });

    it(":is()/:where()/:matches() 内的外壳伪元素同样判为 shell-pseudo 并丢弃", () => {
      for (const input of [
        ":is(.md-fences:before, code)",
        ":where(.md-fences::after)",
        ":matches(.md-fences:before)",
      ]) {
        const { out, shell, diags } = rewrite(input);
        expect(out).toBeNull();
        expect(shell).toBeNull();
        expect(diags.some((d) => d.kind === "dropped-selector" && d.reason.includes("伪元素"))).toBe(
          true,
        );
      }
    });

    it(":is(.md-fences, code) 整体归类 shell，防止结构声明泄露到外壳", () => {
      const { out, shell } = rewrite(":is(.md-fences, code)");
      expect(out).toBeNull();
      expect(shell).toContain(".code-block");
    });

    it("深层嵌套 :is() 包裹 .md-fences 仍判为 shell（不得 fail-open）", () => {
      const nest = (inner: string, depth: number) => {
        let out = inner;
        for (let i = 0; i < depth; i++) out = `:is(${out})`;
        return out;
      };
      const shellRes = rewrite(nest(".md-fences", 12));
      expect(shellRes.shell).toBeTruthy();
      expect(shellRes.shell).toContain(".code-block");

      // 负例：深层嵌套的非外壳选择器不得被误判为 shell
      const normalRes = rewrite(nest("h1", 12));
      expect(normalRes.shell).toBeNull();
      expect(normalRes.out).toContain("h1");

      // 深层嵌套里的外壳伪元素同样丢弃
      const pseudoRes = rewrite(nest(".md-fences:before", 12));
      expect(pseudoRes.out).toBeNull();
      expect(pseudoRes.shell).toBeNull();
      expect(pseudoRes.diags.some((d) => d.kind === "dropped-selector")).toBe(true);
    });

    it("深层嵌套 :is() 内的 CM / UI 违规类仍被丢弃（不得静默跳过）", () => {
      const nest = (inner: string, depth: number) => {
        let out = inner;
        for (let i = 0; i < depth; i++) out = `:is(${out})`;
        return out;
      };
      for (const bad of [".cm-s-inner", ".CodeMirror-gutters", "#typora-sidebar", ".outline-item"]) {
        const { out, shell, diags } = rewrite(nest(bad, 10));
        expect(out, `深层 ${bad} 必须被丢弃`).toBeNull();
        expect(shell).toBeNull();
        expect(diags.some((d) => d.kind === "dropped-selector")).toBe(true);
      }
    });

    it(":nth-child(... of S) 的 of 参数决定外壳主体：命中 shell / 伪元素丢弃", () => {
      const a = rewrite(":nth-child(2n+1 of .md-fences)");
      expect(a.out).toBeNull();
      expect(a.shell).toContain(":nth-child(2n+1 of .code-block)");

      const b = rewrite(":nth-last-child(odd of .md-fences, code)");
      expect(b.out).toBeNull();
      expect(b.shell).toContain(".code-block");

      const pseudo = rewrite(":nth-child(2 of .md-fences:before)");
      expect(pseudo.out).toBeNull();
      expect(pseudo.shell).toBeNull();
      expect(pseudo.diags.some((d) => d.kind === "dropped-selector" && d.reason.includes("伪元素"))).toBe(
        true,
      );

      // 负例：非 of 形态 / 非外壳 of 参数保持普通改写
      const normal = rewrite("li:nth-child(2n+1)");
      expect(normal.shell).toBeNull();
      expect(normal.out).toBe(`${EDITOR_PREFIX} li:nth-child(2n+1)`);
      const codeOnly = rewrite("li:nth-child(1 of code)");
      expect(codeOnly.shell).toBeNull();
      expect(codeOnly.out).toContain("li:nth-child(1 of code)");
    });

    it(":nth-child(... of S) 参数内的 CM / UI 违规类仍被丢弃（G1）", () => {
      const cases: [string, RegExp][] = [
        ["li:nth-child(1 of :is(.cm-s-inner, h1))", /\.cm-s-inner/],
        ["li:nth-child(1 of .CodeMirror-gutters)", /\.CodeMirror-gutters/],
        ["li:nth-child(1 of #typora-sidebar)", /#typora-sidebar/],
        ["li:nth-child(1 of .outline-item)", /\.outline-item/],
      ];
      for (const [input, token] of cases) {
        const { out, shell, diags } = rewrite(input);
        expect(out, `${input} 含违规类 ${token} 必须整条丢弃`).toBeNull();
        expect(shell).toBeNull();
        expect(
          diags.some((d) => d.kind === "dropped-selector" && token.test(d.reason)),
          `${input} 应登记含 ${token} 的 dropped-selector 诊断`,
        ).toBe(true);
      }
    });

    it("混合列表只分流外壳项，inline code 分支保持普通改写", () => {
      const { out, shell } = rewrite(".md-fences, code, tt");
      expect(shell).toBe(`${EDITOR_PREFIX} .code-block`);
      expect(out).toBe(`${EDITOR_PREFIX} code, ${EDITOR_PREFIX} code`);
    });

    it(".md-fences 后代规则（.md-fences .md-lang / .md-fences div）按外壳子树隔离；兄弟规则保留普通分支", () => {
      for (const [input, expectedShell] of [
        [".md-fences .md-lang", `${EDITOR_PREFIX} .code-block .code-block-lang`],
        [".md-fences div", `${EDITOR_PREFIX} .code-block div`],
        [".md-fences > .md-lang", `${EDITOR_PREFIX} .code-block > .code-block-lang`],
      ] as const) {
        const { out, shell } = rewrite(input);
        expect(out, `${input} 不应走 normal`).toBeNull();
        expect(shell).toBe(expectedShell);
      }
      const sibling = rewrite(".md-fences + p");
      expect(sibling.shell).toBeNull();
      expect(sibling.out).toBe(`${EDITOR_PREFIX} .code-block + p`);
    });

    it("外壳内部布局节点（语言栏/工具栏/CM 宿主/复制按钮）直接写同样走 shell 隔离", () => {
      for (const [input, expectedShell] of [
        [".md-lang", `${EDITOR_PREFIX} .code-block-lang`],
        [".code-block-lang", `${EDITOR_PREFIX} .code-block-lang`],
        [".code-block-toolbar", `${EDITOR_PREFIX} .code-block-toolbar`],
        [".code-block-cm", `${EDITOR_PREFIX} .code-block-cm`],
        [".code-block-copy", `${EDITOR_PREFIX} .code-block-copy`],
      ] as const) {
        const { out, shell, diags } = rewrite(input);
        expect(out, `${input} 不应走 normal`).toBeNull();
        expect(shell).toBe(expectedShell);
        expect(isCodeBlockShellSelector(shell!), `${input} 产物应被不变量判为外壳规则`).toBe(true);
        expect(diags.some((d) => d.kind === "dropped-selector")).toBe(false);
      }
      for (const input of [
        ".md-lang:before",
        ".md-fences .md-lang::after",
        ".code-block-toolbar:before",
        ".code-block-copy::after",
      ]) {
        const { out, shell, diags } = rewrite(input);
        expect(out, `${input} 的伪元素规则应被隔离`).toBeNull();
        expect(shell, `${input} 外壳伪元素规则应整条丢弃`).toBeNull();
        expect(
          diags.some((d) => d.kind === "dropped-selector" && d.reason.includes("伪元素")),
          `${input} 应登记伪元素丢弃诊断`,
        ).toBe(true);
      }
    });

    it("普通分支追加零特异性完整外壳排除：不抬高特异性且不重复追加", () => {
      const div = rewrite("div");
      expect(div.out).toBe(`${EDITOR_PREFIX} div${SHELL_EXCLUSION}`);
      expect(div.out).not.toContain("div:not(");
      // `:where(...)` 特异性为 0：剔除零特异性排除后 class/id 计数与朴素形态一致
      const withoutZeroWhere = (s: string) => s.replace(/:where\(.*\)$/, "");
      const naive = specificityParts(`${EDITOR_PREFIX} div`);
      const actual = specificityParts(withoutZeroWhere(div.out!));
      expect(actual.classes).toBeLessThanOrEqual(naive.classes);
      expect(actual.ids).toBeLessThanOrEqual(naive.ids);
      const star = rewrite("#write > *");
      expect(star.out).toBe(`${EDITOR_PREFIX} > * > *${SHELL_EXCLUSION}`);
      expect(specificityParts(withoutZeroWhere(star.out!)).classes).toBeLessThanOrEqual(
        specificityParts(`${EDITOR_PREFIX} > * > *`).classes,
      );
      // 已确定不可能命中外壳的普通选择器（非 div/内部标签/已知非外壳映射）不附加
      expect(rewrite(".md-math-block").out).toBe(`${EDITOR_PREFIX} .math-display`);
      expect(rewrite("h1:not(.foo)").out).toBe(`${EDITOR_PREFIX} h1:not(${EDITOR_PREFIX} .foo)`);
      // 伪元素规则排除条件位于伪元素之前（合法 CSS）
      expect(rewrite("div::before").out).toBe(
        `${EDITOR_PREFIX} div${SHELL_EXCLUSION}::before`,
      );
      expect(isCodeBlockShellSelector(div.out!)).toBe(false);
    });
  });

  describe("§C2 边界：:is()/:not() 内层参数与条件规则", () => {
    it(":is() 的每个内层参数都要加前缀", () => {
      const { out } = rewrite(":is(h1, h2)");
      expect(out).toBe(
        `${EDITOR_PREFIX} :is(${EDITOR_PREFIX} h1, ${EDITOR_PREFIX} h2)`,
      );
    });

    it(":not() 内层同样加前缀，且不影响外层", () => {
      const { out } = rewrite("#write h1:not(.foo)");
      expect(out).toBe(`${EDITOR_PREFIX} h1:not(${EDITOR_PREFIX} .foo)`);
    });

    it("内层的 CM 类被丢弃时保留其它参数", () => {
      const { out } = rewrite(":is(.cm-s-inner, h1)");
      expect(out).toBe(`${EDITOR_PREFIX} :is(${EDITOR_PREFIX} h1)`);
    });
  });

  describe("§4.3 直系子语义（`>` 不允许静默失效或误命中内容根）", () => {
    it("`#write > X` 不再打到内容根（`.milkdown` 的直系子）", () => {
      const { out } = rewrite("#write > div");
      expect(out).toBe(`${EDITOR_PREFIX} > * > div${SHELL_EXCLUSION}`);
      // 反例形态（评审实测的误命中原型）：`.milkdown > div` 会命中内容根 `.ProseMirror`
      expect(out).not.toBe(`${EDITOR_PREFIX} > div`);
    });

    it("翻译只发生在 `>`，`+` / `~` / 后代组合子保持原样", () => {
      expect(rewrite("#write + p").out).toBe(`${EDITOR_PREFIX} + p`);
      expect(rewrite("#write ~ p").out).toBe(`${EDITOR_PREFIX} ~ p`);
      expect(rewrite("#write p").out).toBe(`${EDITOR_PREFIX} p`);
    });

    it("翻译必须留下诊断（矩阵登记来源，不允许静默）", () => {
      const { diags } = rewrite("#write > h1");
      const hit = diags.filter(
        (d) => d.kind === "scoped-root" && d.reason.includes("§4.3 直系子翻译"),
      );
      expect(hit.length).toBeGreaterThanOrEqual(1);
      expect(hit[0].target).toBe("#write > h1");
    });

    it("`> *` 形态：`#write > *` 映射为内容根的直系子（仍是「一层」语义）", () => {
      expect(rewrite("#write > *").out).toBe(`${EDITOR_PREFIX} > * > *${SHELL_EXCLUSION}`);
    });

    it("`:has()` 内层不加前缀（相对选择器）；**仅当主体是内容根**时 `>` 才翻译", () => {
      expect(rewrite("#write:has(> table)").out).toBe(`${EDITOR_PREFIX}:has(> * > table)`);
      expect(rewrite("#write:has(p)").out).toBe(`${EDITOR_PREFIX}:has(p)`);
      const { diags } = rewrite("#write:has(> table)");
      expect(diags.some((d) => d.reason.includes("§4.3 直系子翻译"))).toBe(true);
      // CSS 伪类名大小写不敏感：:HAS 的根级搬运与直系子翻译必须与小写一致
      expect(rewrite("#write:HAS(> table)").out).toBe(`${EDITOR_PREFIX}:HAS(> * > table)`);
      const upper = rewrite("#write:HAS(> table)");
      expect(upper.diags.some((d) => d.reason.includes("§4.3 直系子翻译"))).toBe(true);
    });

    it("主体不是内容根的 `:has()`：内层保持原样（内容根之下与 Typora 同构）", () => {
      // 内容根之下没有多出来的那一层 → 加 `> * >` 会把「命中」变成「不命中」
      expect(rewrite("p:has(> img)").out).toBe(`${EDITOR_PREFIX} p:has(> img)`);
      expect(rewrite("h1:has(> a)").out).toBe(`${EDITOR_PREFIX} h1:has(> a)`);
      expect(rewrite("p:has(> code)").out).not.toContain("> *");
      expect(rewrite("#write p:has(> code)").out).toBe(`${EDITOR_PREFIX} p:has(> code)`);
      // 外层组合子照常翻译，内层不动
      expect(rewrite("#write > p:has(> img)").out).toBe(`${EDITOR_PREFIX} > * > p:has(> img)`);
      expect(rewrite("#write > h1:has(> a)").out).toBe(`${EDITOR_PREFIX} > * > h1:has(> a)`);
      // 嵌套：外层（主体=内容根）翻译，内层（主体=内容块）不翻译
      expect(rewrite("#write:has(> div:has(> img))").out).toBe(
        `${EDITOR_PREFIX}:has(> * > div:has(> img))`,
      );
      // 多个根级别名连续时，`:has()` 主体仍是内容根 → 翻译
      expect(rewrite("html body:has(> div)").out).toBe(`${EDITOR_PREFIX}:has(> * > div)`);
    });
  });

  describe("#489 根级剥离不误吞裸 :has() 主体、不残留组合子", () => {
    /** 顶层选择器结构合法性：非空、首尾不为组合子、无相邻组合子（尾随 `>` 会令整条规则失效） */
    function expectValidSelector(selector: string | null): void {
      expect(selector).not.toBeNull();
      selectorParser((root) => {
        expect(root.nodes.length).toBeGreaterThan(0);
        for (const sel of root.nodes) {
          expect(sel.type).toBe("selector");
          if (sel.type !== "selector") continue;
          const nodes = sel.nodes;
          expect(nodes.length).toBeGreaterThan(0);
          expect(nodes[0].type).not.toBe("combinator");
          expect(nodes[nodes.length - 1].type).not.toBe("combinator");
          for (let i = 1; i < nodes.length; i++) {
            const adjacent = nodes[i].type === "combinator" && nodes[i - 1].type === "combinator";
            expect(adjacent, `${selector} 含相邻组合子`).toBe(false);
          }
        }
      }).processSync(selector!);
      expect(selector!).not.toMatch(/[>+~]\s*$/);
    }

    it("`#write > :has(> code)`：保留 :has 主体，前导 `>` 翻译为 `> * >`，无尾随组合子", () => {
      const { out, shell } = rewrite("#write > :has(> code)");
      expect(out).toBe(`${EDITOR_PREFIX} > * > :has(> code)${SHELL_EXCLUSION}`);
      expect(shell).toBeNull();
      expectValidSelector(out);
      // 主体是内容块（非内容根）的 `:has()` 内层不翻译
      expect(out).not.toContain(":has(> * > code)");
    });

    it("`#write > :has(.md-fences)`：内层类名映射后仍是合法选择器", () => {
      const { out, shell } = rewrite("#write > :has(.md-fences)");
      expect(out).toBe(`${EDITOR_PREFIX} > * > :has(.code-block)${SHELL_EXCLUSION}`);
      expect(shell).toBeNull();
      expectValidSelector(out);
    });

    it("`#write > :has(> table)` 输出合法选择器", () => {
      const { out } = rewrite("#write > :has(> table)");
      expect(out).toBe(`${EDITOR_PREFIX} > * > :has(> table)${SHELL_EXCLUSION}`);
      expectValidSelector(out);
    });

    it("独立 `:has(> code)` 按内容主体加前缀（不收敛为根、不做根级 `>` 翻译）", () => {
      const { out, shell } = rewrite(":has(> code)");
      expect(out).toBe(`${EDITOR_PREFIX} :has(> code)${SHELL_EXCLUSION}`);
      expect(shell).toBeNull();
      expectValidSelector(out);
      expect(out).not.toContain(":has(> * > code)");
    });

    it("`*:has(> code)` 同样不当作根级别名", () => {
      const { out } = rewrite("*:has(> code)");
      expect(out).toBe(`${EDITOR_PREFIX} *:has(> code)${SHELL_EXCLUSION}`);
      expectValidSelector(out);
    });

    it("全为根级 compound 的选择器（含 `>`）收敛为纯前缀，不残留组合子", () => {
      for (const input of ["body > #write", "html > body", "html body > #write"]) {
        const { out } = rewrite(input);
        expect(out, input).toBe(EDITOR_PREFIX);
        expectValidSelector(out);
      }
    });

    it("剥离后悬空尾随组合子被清理", () => {
      expect(rewrite("#write > h1 >").out).toBe(`${EDITOR_PREFIX} > * > h1`);
      expect(rewrite("#write >").out).toBe(EDITOR_PREFIX);
      expectValidSelector(rewrite("#write > h1 >").out);
      expectValidSelector(rewrite("#write >").out);
    });

    it("`:root:has(...)` 仍按根级搬运并做根级 `>` 翻译", () => {
      expect(rewrite(":root:has(> div)").out).toBe(`${EDITOR_PREFIX}:has(> * > div)`);
    });

    it("`*:root` 仍按根级收敛（通配符不否定已有根锚点）", () => {
      expect(rewrite("*:root").out).toBe(EDITOR_PREFIX);
      expect(rewrite("*:root:has(> div)").out).toBe(`${EDITOR_PREFIX}:has(> * > div)`);
    });

    it("混合形态以 `:root` 为锚点时同样收敛并丢弃附加条件", () => {
      expect(rewrite(":root.custom h1").out).toBe(`${EDITOR_PREFIX} h1`);
      const { out, diags } = rewrite(":root.custom:has(> div)");
      expect(out).toBe(`${EDITOR_PREFIX}:has(> * > div)`);
      expect(diags.some((d) => d.kind === "scoped-root" && d.reason.includes(".custom"))).toBe(true);
    });
  });

  describe("I1 不变量（G6）：输出前缀恒为 2 段，且特异性不超过基线形态", () => {
    const inputs = [
      "#write",
      "body",
      "html body h1",
      "#write > h3:before",
      "#write > h1",
      "#write:has(> table)",
      "table",
      "#write table thead th",
      ":is(h1, h2)",
      "#write blockquote p:first-child",
    ];
    it.each(inputs)("%s 的输出不含 .editor / .ProseMirror 段且前缀为 2 段", (input) => {
      const { out } = rewrite(input);
      expect(out).not.toBeNull();
      expect(out!).not.toContain(".editor ");
      expect(out!).not.toContain(".ProseMirror");
      // 前缀后必须紧跟空白 / 组合子 / 伪类
      // （`#write>h3` 这类紧凑写法产出 `prefix>h3`；`#write:has(...)` 产出 `prefix:has(...)`）
      expect(out === EDITOR_PREFIX || /^\.editor-scroll \.milkdown[\s>+~:]/.test(out!)).toBe(true);
      // 前缀只有两个 class（.editor-scroll .milkdown）
      const prefixSegments = out!.slice(0, EDITOR_PREFIX.length).split(/\s+/);
      expect(prefixSegments).toEqual([".editor-scroll", ".milkdown"]);
    });

    it("外壳分支输出（.md-fences）同样满足 2 段前缀不变量", () => {
      const { shell } = rewrite(".md-fences");
      expect(shell).toBe(`${EDITOR_PREFIX} .code-block`);
      expect(shell!).not.toContain(".editor ");
      expect(shell!).not.toContain(".ProseMirror");
    });

    it("前缀深度不变量：输出的 class 计数不超过「前缀 + 原选择器」的朴素形态", () => {
      const input = "#write table thead th";
      const naive = `${EDITOR_PREFIX} ${input.replace("#write ", "")}`;
      const { out } = rewrite(input);
      const a = specificityParts(out!);
      const b = specificityParts(naive);
      expect(a.classes).toBeLessThanOrEqual(b.classes);
      expect(a.ids).toBeLessThanOrEqual(b.ids);
      expect(a.attrs).toBeLessThanOrEqual(b.attrs);
      expect(a.ids).toBe(0);
    });
  });
});
