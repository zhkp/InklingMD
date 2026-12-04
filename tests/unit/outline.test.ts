// 大纲解析单元测试
// 覆盖 parseOutline（Markdown 标题解析 + 围栏代码块跳过）
// 和 findActiveHeadingIndex（二分查找定位当前激活标题）

import { describe, it, expect } from "vitest";
import { fromMarkdown } from "mdast-util-from-markdown";
import {
  parseOutline,
  extractMarkdownOutline,
  findActiveHeadingIndex,
  isSameMarkdownOutline,
  MAX_FRONTMATTER_SCAN_LINES,
  type EditorOutlineHeading,
} from "../../src/lib/outline";
import { ISSUE_382_OUTLINE_MARKDOWN } from "../fixtures/issue382Outline";

describe("parseOutline", () => {
  it("解析 ATX 风格标题 # ~ ######", () => {
    const md = "# H1\n## H2\n### H3\n#### H4\n##### H5\n###### H6";
    const hs = parseOutline(md);
    expect(hs).toHaveLength(6);
    expect(hs.map((h) => h.level)).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it("提取标题文本（去除 # 前缀）", () => {
    const hs = parseOutline("# 标题一\n## 标题二");
    expect(hs[0].text).toBe("标题一");
    expect(hs[1].text).toBe("标题二");
  });

  it("去除尾部 # 标记", () => {
    const hs = parseOutline("# 标题 ##\n## 副标题 ###");
    expect(hs[0].text).toBe("标题");
    expect(hs[1].text).toBe("副标题");
  });

  it("跳过围栏代码块内的 # 行（``` 围栏）", () => {
    const md = "# 真标题\n```\n# 这是代码注释\n## 也是代码\n```\n## 真副标题";
    const hs = parseOutline(md);
    expect(hs).toHaveLength(2);
    expect(hs[0].text).toBe("真标题");
    expect(hs[1].text).toBe("真副标题");
  });

  it("跳过波浪线围栏代码块内的 # 行（~~~ 围栏）", () => {
    const md = "# 真标题\n~~~\n# 代码内标题\n~~~\n## 真副标题";
    const hs = parseOutline(md);
    expect(hs).toHaveLength(2);
  });

  it("不同围栏标记互不干扰（``` 不闭合 ~~~）", () => {
    const md = "```\n~~~\n# 仍在代码块内\n```\n# 真标题";
    const hs = parseOutline(md);
    expect(hs).toHaveLength(1);
    expect(hs[0].text).toBe("真标题");
  });

  it("跳过空标题（# 后无内容）", () => {
    const md = "# \n## 真标题\n###   ";
    const hs = parseOutline(md);
    expect(hs).toHaveLength(1);
    expect(hs[0].text).toBe("真标题");
  });

  it("level 超过 6 的不匹配（# 7 个不算是标题）", () => {
    const md = "####### 七个井号不是标题\n# 真标题";
    const hs = parseOutline(md);
    expect(hs).toHaveLength(1);
    expect(hs[0].text).toBe("真标题");
  });

  it("要求 # 后有空格", () => {
    const md = "#无空格不是标题\n# 有空格是标题";
    const hs = parseOutline(md);
    expect(hs).toHaveLength(1);
    expect(hs[0].text).toBe("有空格是标题");
  });

  it("计算标题在原文中的字符偏移", () => {
    const md = "前言\n\n# 标题";
    const hs = parseOutline(md);
    expect(hs[0].offset).toBe(4); // "前言\n\n" = 4 字符
  });

  it("为每个标题生成 id（含序号和 slug）", () => {
    const hs = parseOutline("# Hello World\n## Foo Bar");
    expect(hs[0].id).toBe("h-0-hello-world");
    expect(hs[1].id).toBe("h-1-foo-bar");
  });

  it("空文本返回空数组", () => {
    expect(parseOutline("")).toEqual([]);
  });

  it("无标题的纯文本返回空数组", () => {
    expect(parseOutline("这是一段普通文本\n没有标题")).toEqual([]);
  });

  it("支持中文标题", () => {
    const hs = parseOutline("# 第一章 引言\n## 1.1 背景");
    expect(hs[0].text).toBe("第一章 引言");
    expect(hs[1].text).toBe("1.1 背景");
  });

  it("preserves underscores inside words in sidebar and exported headings", () => {
    const md =
      "# foo_bar_baz\n## foo__bar__baz\n### _foo_bar_baz_\n#### __foo_bar_baz__";
    const sidebar = extractMarkdownOutline(md);
    const exported = parseOutline(md);
    const expected = [
      { level: 1, text: "foo_bar_baz" },
      { level: 2, text: "foo__bar__baz" },
      { level: 3, text: "foo_bar_baz" },
      { level: 4, text: "foo_bar_baz" },
    ];

    expect(sidebar[0].text).toBe("foo_bar_baz");
    expect(exported[0].text).toBe("foo_bar_baz");
    expect(sidebar.map(({ level, text }) => ({ level, text }))).toEqual(expected);
    expect(exported.map(({ level, text }) => ({ level, text }))).toEqual(expected);
    expect(exported.map(({ id }) => id)).toEqual(sidebar.map(({ id }) => id));
    expect(exported.map(({ offset }) => offset)).toEqual(
      sidebar.map(({ pos }) => pos),
    );
  });

  it("缩进的 # 不算标题", () => {
    const md = "  # 缩进标题\n# 真标题";
    const hs = parseOutline(md);
    // 缩进 2 空格或制表符的不算 ATX 标题（CommonMark 规范允许最多 3 空格，但 trim() 会匹配）
    expect(hs).toHaveLength(2);
  });

  it("extractMarkdownOutline 返回与 EditorOutlineHeading 一致的结构", () => {
    const md = "# 标题一\n内容\n## 标题二\n更多内容";
    const hs = extractMarkdownOutline(md);
    expect(hs).toHaveLength(2);
    expect(hs[0]).toMatchObject({
      index: 0,
      level: 1,
      text: "标题一",
      pos: 0,
      id: "h-0-标题一",
    });
    expect(hs[1]).toMatchObject({
      index: 1,
      level: 2,
      text: "标题二",
      id: "h-1-标题二",
    });
    expect(hs[1].pos).toBeGreaterThan(0);
  });

  it("frontmatter 超限触发的当前行继续解析，并保持两种 API 的原文位置", () => {
    const md = `---\n${"metadata: value\n".repeat(MAX_FRONTMATTER_SCAN_LINES)}# **Cutoff title**`;
    const expectedOffset = md.indexOf("# **Cutoff title**");
    const sidebar = extractMarkdownOutline(md);
    const exported = parseOutline(md);

    expect(sidebar).toHaveLength(1);
    expect(sidebar[0]).toMatchObject({
      level: 1,
      text: "Cutoff title",
      pos: expectedOffset,
      line: MAX_FRONTMATTER_SCAN_LINES + 2,
    });
    expect(exported).toHaveLength(1);
    expect(exported[0]).toMatchObject({
      level: sidebar[0].level,
      text: sidebar[0].text,
      offset: expectedOffset,
      id: sidebar[0].id,
    });
  });

  it("未闭合 frontmatter 超过行数上限自动退出，不影响后续标题解析", () => {
    const md =
      "---\ntitle: 未闭合\n" +
      "line\n".repeat(110) +
      "# 正常标题\n正文内容";
    const hs = extractMarkdownOutline(md);
    expect(hs.length).toBeGreaterThan(0);
    expect(hs[0].text).toBe("正常标题");
    const exported = parseOutline(md);
    expect(exported.map(({ level, text, offset }) => [level, text, offset])).toEqual(
      hs.map(({ level, text, pos }) => [level, text, pos]),
    );
  });
});

describe("Issue #382 outline parser consistency", () => {
  it("keeps sidebar and export headings aligned while preserving source locations", () => {
    const sidebar = extractMarkdownOutline(ISSUE_382_OUTLINE_MARKDOWN);
    const exported = parseOutline(ISSUE_382_OUTLINE_MARKDOWN);
    const expected = [
      { level: 1, text: "Title 1 guide code" },
      { level: 2, text: "Title 2 diagram" },
    ];

    expect(sidebar.map(({ level, text }) => ({ level, text }))).toEqual(expected);
    expect(exported.map(({ level, text }) => ({ level, text }))).toEqual(expected);
    expect(exported.map(({ id }) => id)).toEqual(sidebar.map(({ id }) => id));
    expect(exported.map(({ offset }) => offset)).toEqual(
      sidebar.map(({ pos }) => pos),
    );
    expect(sidebar.map(({ line }) => line)).toEqual([4, 10]);
    expect(sidebar.map(({ pos }) => pos)).toEqual([
      ISSUE_382_OUTLINE_MARKDOWN.indexOf("# **Title 1**"),
      ISSUE_382_OUTLINE_MARKDOWN.indexOf("## ~~Title 2~~"),
    ]);
  });
});

describe("Issue #382 outline inline text cleanup", () => {
  it("保留字面量 * / ~~ 与行内代码内的字符（与渲染口径一致）", () => {
    const md = [
      "# 2 * 3 * 4 = 24",
      "# A ~~ x ~~ B",
      "# 使用 `a*` 和 `b*` 通配",
      "# 5*3*2",
      "# **Title 1** [guide](guide.md) `code`",
      "# 2 ** 3 ** 4",
      "# 填空：___",
      "# a\\*b\\*c",
      "# ***both***",
      "# **bold *italic***",
      "# *italic **bold***",
      "# ***a* b**",
      "# **a*b**",
      "# *a**b*",
      "# ~a~~",
      "# ~~a~",
      "# 1~2~~3",
      "# a*~~b~~*c",
      "# X*~~a~~*",
      "# 使用 ``a*b`` 通配",
      "# [guide](https://example.com/path_(part))",
      "# 见 [guide](https://example.com/a_(b)) 说明",
      "# ![图](https://example.com/a_(b).png)",
      "# [t](u \"title\")",
      "# [t]()",
      "# [a [b] c](u)",
      "# [![alt](img.png)](u)",
      "# [未闭合](u",
      "# a*©*b",
      "# a*+*b",
      "# C++ *and* Rust",
    ].join("\n");
    const expected = [
      "2 * 3 * 4 = 24",
      "A ~~ x ~~ B",
      "使用 a* 和 b* 通配",
      "532",
      "Title 1 guide code",
      "2 ** 3 ** 4",
      "填空：___",
      "a*b*c",
      "both",
      "bold italic",
      "italic bold",
      "a b",
      "a*b",
      "a**b",
      "~a~~",
      "~~a~",
      "1~2~~3",
      "abc",
      "Xa",
      "使用 a*b 通配",
      "guide",
      "见 guide 说明",
      "图",
      "t",
      "t",
      "a [b] c",
      "alt",
      "[未闭合](u",
      "a*©*b",
      "a*+*b",
      "C++ and Rust",
    ];

    // 渲染口径由 mdast-util-from-markdown 实测给出：两侧有空白的定界符不能开/闭，
    // 行内代码内容按字面量渲染。侧栏与导出必须与之一致，且互不漂移。
    expect(extractMarkdownOutline(md).map(({ text }) => text)).toEqual(expected);
    expect(parseOutline(md).map(({ text }) => text)).toEqual(expected);
  });

  it("字面量分隔符不改变 id 与索引，两种 API 仍一一对应", () => {
    const md = "# 2 * 3 * 4 = 24\n## A ~~ x ~~ B";
    const sidebar = extractMarkdownOutline(md);
    const exported = parseOutline(md);

    expect(exported.map(({ id }) => id)).toEqual(sidebar.map(({ id }) => id));
    expect(exported.map(({ offset }) => offset)).toEqual(
      sidebar.map(({ pos }) => pos),
    );
    expect(sidebar.map(({ index }) => index)).toEqual([0, 1]);
  });

  it("交叉定界符只保留先解析的一对（与渲染器一致）", () => {
    const md = ["# *foo _bar* baz_", "# _foo *bar_ baz*", "# *foo **bar* baz**"].join("\n");
    const expected = ["foo _bar baz_", "foo *bar baz*", "foo bar baz"];

    expect(extractMarkdownOutline(md).map(({ text }) => text)).toEqual(expected);
    expect(parseOutline(md).map(({ text }) => text)).toEqual(expected);
  });

  it("行内代码/转义字符紧邻定界符时按原文判定 flanking（PR #434 评审）", () => {
    // 渲染器判定 flanking 时行内代码定界的 ` 与转义字符都还在原位：
    // `` 见*`code`*示例 `` 的第一个 `*` 后邻是 `（标点）不能开强调，所以 `*` 在编辑器里可见，
    // 大纲也必须保留。早期用 `\u0000N\u0000` 占位符的做法把邻居变成「词内字符」，会误删这些 `*`。
    const md = [
      "# 见*`code`*示例",
      "# 用**`npm`**安装",
      "# 第*`一`*章",
      "# a*\\`b\\`*c",
      "# _a_\\[b\\]",
    ].join("\n");
    const expected = ["见*code*示例", "用**npm**安装", "第*一*章", "a*`b`*c", "a[b]"];

    expect(extractMarkdownOutline(md).map(({ text }) => text)).toEqual(expected);
    expect(parseOutline(md).map(({ text }) => text)).toEqual(expected);
  });

  it("转义后的 `!` 是可见字符，不当图片标记；代码段里的空白仍让裸目标非法", () => {
    const md = [
      "# \\![a](b)",
      "# \\![alt][ref]",
      "# a [t]((`b c`)) b",
      "# ![alt][ref]",
      "",
      "[ref]: https://example.com/ref",
    ].join("\n");
    // 渲染口径：`\!` 留下可见的 `!` 后再接普通链接；裸目标地址不接受空白，
    // 行内代码包住的空白同样非法（`\u0001` 影子串不能把空白藏起来）。
    const expected = ["!a", "!alt", "a [t]((b c)) b", "alt"];

    expect(extractMarkdownOutline(md).map(({ text }) => text)).toEqual(expected);
    expect(parseOutline(md).map(({ text }) => text)).toEqual(expected);
  });

  it("链接文本是嵌套作用域，强调定界符不跨边界配对（PR #434 复审）", () => {
    const md = [
      "# *foo [bar*](/url)",
      "# [a*b](c)*d",
      "# *a [b](c) d*",
      "# [*a*](b)",
      "# a [b~c](u)~d",
    ].join("\n");
    // 渲染口径：链接文本内部的定界符只在本段内配对，所以 `*foo [bar*](/url)` 的两个 `*`
    // 在编辑器里都可见；`*a [b](c) d*` 的 `*` 在链接外，可以跨过整个链接配对。
    const expected = ["*foo bar*", "a*b*d", "a b d", "a", "a b~c~d"];

    expect(extractMarkdownOutline(md).map(({ text }) => text)).toEqual(expected);
    expect(parseOutline(md).map(({ text }) => text)).toEqual(expected);
  });

  it("只剥一层闭合序列：`# #` 是空标题，`# # #` 的内容是 `#`", () => {
    const md = ["# #", "## ##", "### ###", "# # #", "# ## ##", "#### 真标题"].join("\n");
    const sidebar = extractMarkdownOutline(md);
    const exported = parseOutline(md);

    // 渲染口径：只有紧邻行尾的那一串 `#` 是闭合序列，剩下的仍是内容
    expect(sidebar.map(({ text }) => text)).toEqual(["#", "##", "真标题"]);
    expect(exported.map(({ text }) => text)).toEqual(["#", "##", "真标题"]);
    expect(exported.map(({ raw }) => raw)).toEqual(["#", "##", "真标题"]);
  });

  it("自动链接内部按字面量保留，尖括号不外泄（PR #434 复审）", () => {
    const md = [
      "# 见 <https://exam.com/a*b*c> 说明",
      "# 见 https://exam.com/a*b*c 说明",
      "# <user@example.com>",
      "# 见 www.exam.com/a*b*c 说明",
      "# 见 <https://a.b/`x`> 说明",
      "# <https://a.b/\\*>",
    ].join("\n");
    // 渲染口径：自动链接内部是单个文本 token，`*` 不参与强调配对；
    // 尖括号形式只保留 URL 文本，裸链接字面量原样保留。
    // 反引号与反斜杠在自动链接内部同样是字面量，不能被当成代码段/转义删掉。
    const expected = [
      "见 https://exam.com/a*b*c 说明",
      "见 https://exam.com/a*b*c 说明",
      "user@example.com",
      "见 www.exam.com/a*b*c 说明",
      "见 https://a.b/`x` 说明",
      "https://a.b/\\*",
    ];

    expect(extractMarkdownOutline(md).map(({ text }) => text)).toEqual(expected);
    expect(parseOutline(md).map(({ text }) => text)).toEqual(expected);
  });

  it("裸链接按 GFM 规则裁掉尾部标点，包裹 URL 的强调照常配对（PR #434 复审 2）", () => {
    const md = [
      "# *详见 https://example.com/a*",
      "# **重点 https://example.com**",
      "# ~~见 https://example.com~~",
      "# _见 https://example.com_",
      "# *详见 www.example.com*",
      "# *详见 https://a.b* 与 *另一处*",
      "# *详见 https://a.b*).",
      "# 见 https://a.b/c*.)",
      "# 见 https://a.b_ 说明",
      "# 见 https://my_site.com/`x`",
    ].join("\n");
    // 渲染口径：`*` `_` `~` 等尾部标点与不配对的 `)` 都不属于裸链接，强调标记仍在链接之外；
    // 域名段含 `_` 时整条不是自动链接（`https://my_site.com/`x`` 里的反引号按行内代码处理）。
    const expected = [
      "详见 https://example.com/a",
      "重点 https://example.com",
      "见 https://example.com",
      "见 https://example.com",
      "详见 www.example.com",
      "详见 https://a.b 与 另一处",
      "详见 https://a.b).",
      "见 https://a.b/c*.)",
      "见 https://a.b_ 说明",
      "见 https://my_site.com/x",
    ];

    expect(extractMarkdownOutline(md).map(({ text }) => text)).toEqual(expected);
    expect(parseOutline(md).map(({ text }) => text)).toEqual(expected);
  });

  it("已知偏差：标点随机串里的配对与渲染器不同（方向逐条见下，非单向）", () => {
    // 这三条由 PR #434 复审 2 测出，根因是上游三套状态机没有逐字复现：
    // ① `_@.b\w(a_/[-("`：**多删可见字符**。GFM 邮箱自动链接字面量会把紧邻前面的 `_`
    //    回溯成邮箱本地部分（`_@.b` 整体进链接），本实现只认尖括号邮箱，这个 `_` 仍参与配对；
    // ② `w][](#`©)_w_-(`b`：**双向混合**。micromark 的 label 解析在代码段与裸括号交错时
    //    丢掉 `[]()` 并保留反引号，本实现反过来；
    // ③ `w :[*~w<. *©.-~*`：**双向混合**。同字符 `~` 先成对后 `discardInnerOpeners` 丢弃中间的
    //    `*` 开串，`*` 于是配到更外层；micromark 在同一位置选了更靠内的 `*` 对；
    // ④ `**#www.a.b/r*s**见`：**多保留定界符**。GFM 裸链接的结束边界在「非 ASCII 紧贴」场景
    //    比 micromark 短，路径里的 `*` 仍参与配对；micromark 把整段吃进 URL，两对 `**` 都不成立。
    // 这些形态都只在纯标点 / URL 紧贴标记的串里出现（正常文档无自然入口），双路断言把当前
    // 输出钉住，上游规则一旦改动导致漂移，这条用例会先红。
    const md = [
      "# _@.b\\w(a_/[-(",
      "# w][](#`©)_w_-(`b",
      "# w :[*~w<. *©.-~*",
      "# **#www.a.b/r*s**见",
    ].join("\n");
    const expected = ["@.b\\w(a/[-(", "w][](#©)_w_-(b", "w :[w<. *©.-", "**#www.a.b/r*s**见"];

    expect(extractMarkdownOutline(md).map(({ text }) => text)).toEqual(expected);
    expect(parseOutline(md).map(({ text }) => text)).toEqual(expected);
  });

  it("ATX 尾部闭合序列必须由空白引出（`# C#` / `# a\\#` 不吃字符）", () => {
    const md = ["# C#", "## a\\#", "### 标题 ##", "#### 标题#"].join("\n");
    const sidebar = extractMarkdownOutline(md);
    const exported = parseOutline(md);

    // 渲染口径：`#` 前没有空格就不是闭合序列，`\#` 是转义出来的字面量。
    expect(sidebar.map(({ text }) => text)).toEqual(["C#", "a#", "标题", "标题#"]);
    expect(exported.map(({ text }) => text)).toEqual(["C#", "a#", "标题", "标题#"]);
    // raw 是导出骨架用的原文，不能把 `#` 与转义反斜杠吃掉
    expect(exported.map(({ raw }) => raw)).toEqual(["C#", "a\\#", "标题", "标题#"]);
  });

  it("parseOutline 带回标题原文 raw，供导出还原骨架", () => {
    const md = [
      "# **Title 1** [guide](guide.md) `code`",
      "## 5*3*2",
      "### 见 ~[文档](u)~ 说明",
      "#### 标题 ##",
    ].join("\n");
    const exported = parseOutline(md);

    expect(exported.map(({ raw }) => raw)).toEqual([
      "**Title 1** [guide](guide.md) `code`",
      "5*3*2",
      "见 ~[文档](u)~ 说明",
      "标题",
    ]);
    // 可见文本仍然清洗过，两者不能混用
    expect(exported.map(({ text }) => text)).toEqual([
      "Title 1 guide code",
      "532",
      "见 文档 说明",
      "标题",
    ]);
  });

  it("链接标题里的转义引号不截断扫描，转义标点还原为字面量", () => {
    const md = [
      "# [guide](url \"the \\\"guide\\\" page\")",
      "# [guide](u\\)v)",
      "# He said \\\"hi\\\"",
      "# cost \\$5",
    ].join("\n");
    const expected = ["guide", "guide", 'He said "hi"', "cost $5"];

    expect(extractMarkdownOutline(md).map(({ text }) => text)).toEqual(expected);
    expect(parseOutline(md).map(({ text }) => text)).toEqual(expected);
  });

  it("转义反引号按字面量保留，不被当作行内代码定界符", () => {
    const md = [
      "# a \\`b\\` c",
      "# a \\\\`code` b",
      "# a \\` `code` b",
      "# a `code \\` b` c",
      "# a \\``` b",
    ].join("\n");
    const expected = [
      "a `b` c",
      "a \\code b",
      "a ` code b",
      "a code \\ b` c",
      "a ``` b",
    ];

    expect(extractMarkdownOutline(md).map(({ text }) => text)).toEqual(expected);
    expect(parseOutline(md).map(({ text }) => text)).toEqual(expected);
  });

  it("跨行链接定义（目标写在下一行）同样生效", () => {
    const md = [
      "# [text][ref]",
      "# [angle][ang]",
      "# [missing][none]",
      "",
      "[ref]:",
      "  /url",
      "[ang]:",
      "  <https://example.com/a_(b)>",
      "[none]:",
    ].join("\n");
    const expected = ["text", "angle", "[missing][none]"];

    expect(extractMarkdownOutline(md).map(({ text }) => text)).toEqual(expected);
    expect(parseOutline(md).map(({ text }) => text)).toEqual(expected);
  });

  it("引用标签按原始写法匹配（转义标点、行内代码）", () => {
    const md = [
      "# [text][a\\!b]",
      "# [a\\!b][]",
      "# [a\\!b]",
      "# [text][a\\!b\\*c]",
      "# [text][a\\[b\\]]",
      "# [text][a `b` c]",
      "# [a `b` c]",
      "# ![alt][a\\!b]",
      "# [plain-miss][a!b]",
      "",
      "[a\\!b]: https://example.com/a",
      "[a\\!b\\*c]: https://example.com/b",
      "[a\\[b\\]]: https://example.com/c",
      "[a `b` c]: https://example.com/d",
    ].join("\n");
    // 渲染口径：标签按原始写法（含反斜杠转义）匹配，转义与未转义不算同一标签；
    // 未命中时整体按字面量保留（转义字符仍按可见文本还原）。
    const expected = [
      "text",
      "a!b",
      "a!b",
      "text",
      "text",
      "text",
      "a b c",
      "alt",
      "[plain-miss][a!b]",
    ];

    expect(extractMarkdownOutline(md).map(({ text }) => text)).toEqual(expected);
    expect(parseOutline(md).map(({ text }) => text)).toEqual(expected);
  });

  it("裸链接目标里的嵌套圆括号按配对表跳过", () => {
    const md = [
      "# a [t](u(v)w) b",
      "# a [t](u(v) b",
      "# a [t](u)v) b",
      "# a [t](u(v)) b",
      "# a [t](<u v>) b",
      "# a [t](u \"a (b) c\") b",
      "# a [t]( ) b",
      "# a [t]( u ) b",
      "# a [t](u(v(w))z) b",
      "# a [t](u(v(w)) b",
      "# a [t]((a b)) b",
      "# a [t](u(v w)) b",
      "# a [t](a(b c)d) b",
      "# a [t](u(v) \"t (x)\") b",
    ].join("\n");
    const expected = [
      "a t b",
      "a [t](u(v) b",
      "a tv) b",
      "a t b",
      "a t b",
      "a t b",
      "a t b",
      "a t b",
      "a t b",
      "a [t](u(v(w)) b",
      "a [t]((a b)) b",
      "a [t](u(v w)) b",
      "a [t](a(b c)d) b",
      "a t b",
    ];

    expect(extractMarkdownOutline(md).map(({ text }) => text)).toEqual(expected);
    expect(parseOutline(md).map(({ text }) => text)).toEqual(expected);
  });

  it("引用式图片的标签不是独立链接，不能把外层链接判成「套链接」（PR #434 复审 4）", () => {
    // `![alt][img]` 的后半段 `[img]` 是**标签**，不是独立的引用式链接。
    // 若把它收成候选，它会落在外层链接的文本里，让外层整段变字面量（曾输出 `[alt](u)`）。
    const md = [
      "# [![alt][img]](u)",
      "# [见 ![alt][img] 说明](u)",
      "# ***[![alt][img]](u)***",
      "# 参考 [![logo][img]](u) 与 [文档](v)",
      "# [见 [img] 说明](u)",
      "# ![alt][img]",
      "# [[a]][ref]",
      "",
      "[img]: a.png",
      "[a]: c.png",
      "[ref]: b.png",
    ].join("\n");
    // 前 4 条是引用式图片套在外层链接里（图片不屏蔽外层）；
    // 第 5 条是真·链接套链接（外层保留字面量）；第 6 条是没有外层链接的引用式图片；
    // 第 7 条：外层被拒后它的标签 `[ref]` 是普通文本，按独立引用式链接解析（`[a]ref`）。
    const expected = [
      "alt",
      "见 alt 说明",
      "alt",
      "参考 logo 与 文档",
      "[见 img 说明](u)",
      "alt",
      "[a]ref",
    ];

    expect(extractMarkdownOutline(md).map(({ text }) => text)).toEqual(expected);
    expect(parseOutline(md).map(({ text }) => text)).toEqual(expected);
  });

  it("裸链接不越过已不可见的位置：链接文本以 URL 结尾、URL 后紧跟转义（PR #434 复审 3）", () => {
    const md = [
      "# [https://example.com/a](官网)",
      "# 见 [https://example.com/a](官网) 说明",
      "# 参考 [https://example.com/docs](官方文档)",
      "# [www.example.com](u)",
      "# 注意：www.example.com\\*",
    ].join("\n");
    // 渲染口径：`](官网)` 是链接语法（不可见），反斜杠是转义（只留 `*`）——
    // 裸链接的扫描必须在这些位置收尾，不能把它们「复活」成可见字符。
    const expected = [
      "https://example.com/a",
      "见 https://example.com/a 说明",
      "参考 https://example.com/docs",
      "www.example.com",
      "注意：www.example.com*",
    ];

    expect(extractMarkdownOutline(md).map(({ text }) => text)).toEqual(expected);
    expect(parseOutline(md).map(({ text }) => text)).toEqual(expected);
  });

  it("内层链接的目标区越出外层 `]` 时，外层同样不成立（#441 复核）", () => {
    // 内层 `[b](x](y)` 把外层的 `]` 吃进自己的目标区：外层已不是完整链接，
    // 按渲染器口径整体按字面量保留（旧实现只比文本区、会误判外层成立）。
    const md = [
      "# [[b](x](y))",
      "# [见 [b](x](y) 说明]",
      "# [[b](x](y)](u)",
      "# [a [[b](c](d)) e]",
    ].join("\n");
    const expected = ["[b", "见 [b](x 说明]", "[b](x](u)", "[a [b e]"];

    expect(extractMarkdownOutline(md).map(({ text }) => text)).toEqual(expected);
    expect(parseOutline(md).map(({ text }) => text)).toEqual(expected);
  });

  it("链接不能套链接：外层按字面量保留，图片套在链接里仍成立（PR #434 复审 3）", () => {
    const md = [
      "# [[文档](docs/a.md)](u)",
      "# [[文档](https://a.b/c_(d)) 说明](u)",
      "# [见 [文档](a.md) 说明](u)",
      "# [![alt](img.png)](u)",
      "# [[a](b)](/x[z](u)/y)",
    ].join("\n");
    // 渲染口径：CommonMark 不允许链接套链接，内层成立后外层 `[` / `](u)` 是可见字面量；
    // 图片可以套在链接里，两层语法都不可见。
    // 最后一条：外层被拒后它的 `(…)` 只是普通文本，里面的 `[z](u)` 照常成立。
    const expected = ["[文档](u)", "[文档 说明](u)", "[见 文档 说明](u)", "alt", "[a](/xz/y)"];

    expect(extractMarkdownOutline(md).map(({ text }) => text)).toEqual(expected);
    expect(parseOutline(md).map(({ text }) => text)).toEqual(expected);
  });

  it("裸链接尾部大量 `)` 的裁剪是单趟（不随 `)` 个数二次增长）", () => {
    // 旧实现每裁一个 `)` 就从 run 起点重数一遍括号，4 000 个 `)` 约 21.6ms 且每次翻倍 ×4。
    // `)` 必须留在末尾才会真正进入裁剪循环（否则第一个字符就 break，用例测不到被修路径）；
    // 不配对的 `)` 不属于链接，但仍可见，所以期望文本与输入相同。
    const text = `见 https://a.b${")".repeat(4000)}`;
    const started = performance.now();
    const sidebar = extractMarkdownOutline(`# ${text}`);
    const exported = parseOutline(`# ${text}`);
    const elapsed = performance.now() - started;

    expect(sidebar.map(({ text: value }) => value)).toEqual([text]);
    expect(exported.map(({ text: value }) => value)).toEqual([text]);
    expect(elapsed).toBeLessThan(50);
  });

  it("链接密集/深嵌套标题按单趟裁决，不退化为 O(n²)（#441）", () => {
    // 候选裁决与目标区过滤曾对每个候选全量扫一遍已成立列表，1.5 万个兄弟链接要 2.2s；
    // 现在改成栈 + 滑动窗口，同为 O(k)。
    const cases: Array<[string, string]> = [
      ["[a](b)".repeat(15000), "a".repeat(15000)],
      [`${"[".repeat(15000)}${"]".repeat(15000)}`, `${"[".repeat(15000)}${"]".repeat(15000)}`],
    ];

    for (const [text, expected] of cases) {
      const started = performance.now();
      const sidebar = extractMarkdownOutline(`# ${text}`);
      const exported = parseOutline(`# ${text}`);
      const elapsed = performance.now() - started;

      expect(sidebar.map(({ text: value }) => value)).toEqual([expected]);
      expect(exported.map(({ text: value }) => value)).toEqual([expected]);
      expect(elapsed).toBeLessThan(500);
    }
  });

  it("深嵌套折叠引用 `[text][]` 不逐层整段切片，保持单趟规模（#441 复核）", () => {
    // 折叠引用的标签就是文本区本身，对外层 `[` 直接整段切片是 O(k²)：
    // 1.5 万层（约 60k 字符）旧实现实测 636ms 且随层数翻倍约 ×2～3；
    // 超过 999 字符的文本不是合法引用标签，应按上限跳过切片。
    const text = `${"[".repeat(15000)}x${"][]".repeat(15000)}`;
    const started = performance.now();
    const sidebar = extractMarkdownOutline(`# ${text}`);
    const exported = parseOutline(`# ${text}`);
    const elapsed = performance.now() - started;

    expect(sidebar.map(({ text: value }) => value)).toEqual([text]);
    expect(exported.map(({ text: value }) => value)).toEqual([text]);
    expect(elapsed).toBeLessThan(500);
  });

  it("大量未闭合开括号/链接前缀按单趟扫描，不重复扫描后缀", () => {
    // 三种形态都会让旧实现逐个候选扫到行尾：未闭合 `[`、无收尾 `)` 的 `[a](`、
    // 带未闭合目标的 `[a](x`。修复前 30k 规模约 1.5–2.3s，修复后应在数毫秒内。
    const texts = [
      `${"[".repeat(30000)}tail`,
      `${"[a](".repeat(7500)}tail`,
      `${"[a](x".repeat(7500)}tail`,
    ];

    for (const text of texts) {
      const started = performance.now();
      const sidebar = extractMarkdownOutline(`# ${text}`);
      const exported = parseOutline(`# ${text}`);
      const elapsed = performance.now() - started;

      expect(sidebar.map(({ text: value }) => value)).toEqual([text]);
      expect(exported.map(({ text: value }) => value)).toEqual([text]);
      expect(elapsed).toBeLessThan(500);
    }
  });

  it("引用式链接/图片按全文定义表脱壳，未定义时保留方括号", () => {
    const md = [
      "# [text][ref]",
      "# [text][]",
      "# [text]",
      "# [a][Foo]",
      "# [**b**][r]",
      "# ![alt][img]",
      "# [missing][nope]",
      "# [undefined]",
      "# [inFence]",
      "```",
      "[inFence]: https://example.com/fenced",
      "```",
      "",
      "[ref]: https://example.com/ref",
      "[text]: https://example.com/text",
      "[foo]: https://example.com/foo",
      "[r]: https://example.com/r",
      "[img]: pic.png",
    ].join("\n");
    // 渲染口径：完整的 / 折叠的 / 短引用都解析成链接文本；大小写不敏感；围栏内的定义不算；
    // 未定义的引用整体按字面量保留。图片按既有口径取 alt 文本。
    const expected = [
      "text",
      "text",
      "text",
      "a",
      "b",
      "alt",
      "[missing][nope]",
      "[undefined]",
      "[inFence]",
    ];

    expect(extractMarkdownOutline(md).map(({ text }) => text)).toEqual(expected);
    expect(parseOutline(md).map(({ text }) => text)).toEqual(expected);
  });

  it("引用标签超过 999 字符时不脱壳：短式 / 显式 / 折叠三种形态一致（#441 复核）", () => {
    // CommonMark 引用标签上限 999 字符：超长标签即使定义存在也不算链接，整段按字面量保留。
    const label = "a".repeat(1000);
    const md = [
      `# [${label}]`,
      `# [t][${label}]`,
      `# [${label}][]`,
      "",
      `[${label}]: /u`,
    ].join("\n");
    const expected = [`[${label}]`, `[t][${label}]`, `[${label}][]`];

    expect(extractMarkdownOutline(md).map(({ text }) => text)).toEqual(expected);
    expect(parseOutline(md).map(({ text }) => text)).toEqual(expected);
  });
});

describe("Issue #443：未完成行内目标回落引用式（mdast oracle）", () => {
  type MdastNode = {
    type: string;
    value?: string;
    alt?: string | null;
    children?: MdastNode[];
  };

  // 渲染口径 oracle：用 mdast（CommonMark）现场取各标题的可见文本，
  // 图片按 alt、链接按文本。钉住用例的期望值必须与它一致。
  function mdastHeadingTexts(md: string): string[] {
    const collect = (node: MdastNode): string => {
      if (node.type === "image" || node.type === "imageReference") {
        return node.alt ?? "";
      }
      if (typeof node.value === "string") return node.value;
      return (node.children ?? []).map(collect).join("");
    };
    const texts: string[] = [];
    const walk = (node: MdastNode): void => {
      if (node.type === "heading") {
        texts.push((node.children ?? []).map(collect).join(""));
        return;
      }
      for (const child of node.children ?? []) walk(child);
    };
    walk(fromMarkdown(md) as unknown as MdastNode);
    return texts;
  }

  function expectBothPaths(md: string, expected: string[]): void {
    const sidebar = extractMarkdownOutline(md).map(({ text }) => text);
    const exported = parseOutline(md).map(({ text }) => text);

    expect(mdastHeadingTexts(md)).toEqual(expected);
    expect(sidebar).toEqual(expected);
    expect(exported).toEqual(expected);
  }

  it("`](` 行内目标解析失败时回落短式引用（issue 表格 + 相邻形态）", () => {
    const md = [
      "# [x](", // 目标未完成
      "# [x]( ", // 目标只有空白
      "# [x](u", // 目标未闭合
      "# a[x](", // 前缀文本 + 未完成目标
      "# [x](()", // 成对括号吃掉收尾 `)`
      "# ![x](", // 图片 alt 口径
      "# [x](u v)", // 裸目标含空白
      '# [x](u "t"', // title 未闭合
      "# [x](<", // 尖括号目标未闭合
      "# [x](<a b>", // 尖括号目标带空白（无效）
      "# [x](u [y]", // 失败点之后的独立短式引用照常成立
      "# [x]()", // 有效空目标优先，不被回落覆盖
      "# [see [x]( note](u)", // 内层回落后外层按「链接套链接」被拒
      "# [x\\*y](", // 转义标点标签
      "# [[x](u", // 外层 `[` 未配对
      "# [x](u)[y](", // 有效行内链接之后的失败回落
      "# [X](", // 标签大小写不敏感
      "# *[x](u*", // 回落后强调仍正常配对
      "# [a]([x](", // 外层失败 + 内层失败都回落
      "# ![a [x](](u)", // 图片 alt 内的短式引用
      "",
      "[x]: /x",
      "[y]: /y",
      "[a]: /a",
      "[x\\*y]: /u",
    ].join("\n");
    const expected = [
      "x(",
      "x(",
      "x(u",
      "ax(",
      "x(()",
      "x(",
      "x(u v)",
      'x(u "t"',
      "x(<",
      "x(<a b>",
      "x(u y",
      "x",
      "[see x( note](u)",
      "x*y(",
      "[x(u",
      "xy(",
      "X(",
      "x(u",
      "a(x(",
      "a x(",
    ];

    expectBothPaths(md, expected);
  });

  it("显式 `[label]` 未命中定义时不回落短式（与渲染器一致）", () => {
    const md = [
      "# [x][nope]", // 显式标签未定义：整体字面量，不退回短式 `[x]`
      "# [x][", // 后半段标签未闭合
      "# [x][ ]", // 标签只有空白
      "# [x][]", // 折叠引用仍按文本标签成立
      "# ![x][nope]",
      "",
      "[x]: /x",
    ].join("\n");
    const expected = ["[x][nope]", "[x][", "[x][ ]", "x", "![x][nope]"];

    expectBothPaths(md, expected);
  });

  it("文档没有对应定义时整段仍是字面量（缺口只在定义存在时）", () => {
    const md = ["# [x](", "# [x](u", "# [x](()", "# ![x](", "# [x](u [y]"].join("\n");
    const expected = ["[x](", "[x](u", "[x](()", "![x](", "[x](u [y]"];

    expectBothPaths(md, expected);
  });
});

describe("findActiveHeadingIndex", () => {
  // 构造测试用 headings 数组（pos 按升序，模拟真实文档）
  function makeHeadings(positions: number[]): EditorOutlineHeading[] {
    return positions.map((pos, i) => ({
      index: i,
      level: i + 1,
      text: `标题${i}`,
      pos,
      nodeId: null,
      id: `h-${i}`,
    }));
  }

  it("空数组返回 null", () => {
    expect(findActiveHeadingIndex([], 100)).toBeNull();
  });

  it("选区在第一个标题之前返回 null", () => {
    const hs = makeHeadings([50, 100, 200]);
    expect(findActiveHeadingIndex(hs, 30)).toBeNull();
  });

  it("选区正好在标题位置返回该标题", () => {
    const hs = makeHeadings([50, 100, 200]);
    expect(findActiveHeadingIndex(hs, 100)).toBe(1);
  });

  it("选区在两个标题之间返回前一个", () => {
    const hs = makeHeadings([50, 100, 200]);
    expect(findActiveHeadingIndex(hs, 150)).toBe(1);
  });

  it("选区超过最后一个标题返回最后一个", () => {
    const hs = makeHeadings([50, 100, 200]);
    expect(findActiveHeadingIndex(hs, 500)).toBe(2);
  });

  it("短路：选区等于最后一个标题位置", () => {
    const hs = makeHeadings([50, 100, 200]);
    expect(findActiveHeadingIndex(hs, 200)).toBe(2);
  });

  it("大量标题时二分查找正确", () => {
    const positions = Array.from({ length: 100 }, (_, i) => (i + 1) * 10);
    const hs = makeHeadings(positions);
    // 选区在 pos=550 处，应落在第 55 个标题（index 54，pos=550）
    expect(findActiveHeadingIndex(hs, 555)).toBe(54);
    expect(findActiveHeadingIndex(hs, 555)).toBe(54);
    // 边界
    expect(findActiveHeadingIndex(hs, 10)).toBe(0);
    expect(findActiveHeadingIndex(hs, 1000)).toBe(99);
  });

  it("单个标题", () => {
    const hs = makeHeadings([100]);
    expect(findActiveHeadingIndex(hs, 50)).toBeNull();
    expect(findActiveHeadingIndex(hs, 100)).toBe(0);
    expect(findActiveHeadingIndex(hs, 200)).toBe(0);
  });
});

describe("isSameMarkdownOutline（#375 源码模式发布去重）", () => {
  const md = "# 章节 1\n\n正文。\n\n## 小节 1.1\n\n内容。\n";

  it("重新解析但结构未变时判定相同", () => {
    expect(
      isSameMarkdownOutline(
        extractMarkdownOutline(md),
        extractMarkdownOutline(md),
      ),
    ).toBe(true);
  });

  it("仅修改标题后的正文：标题集合不变", () => {
    const edited = `${md}新增正文段落。\n`;
    expect(
      isSameMarkdownOutline(
        extractMarkdownOutline(md),
        extractMarkdownOutline(edited),
      ),
    ).toBe(true);
  });

  it("标题文本、层级或数量变化时判定不同", () => {
    const base = extractMarkdownOutline(md);
    expect(
      isSameMarkdownOutline(base, extractMarkdownOutline(md.replace("小节 1.1", "小节 1.2"))),
    ).toBe(false);
    expect(
      isSameMarkdownOutline(base, extractMarkdownOutline(md.replace("## 小节 1.1", "### 小节 1.1"))),
    ).toBe(false);
    expect(
      isSameMarkdownOutline(base, extractMarkdownOutline(`${md}\n# 章节 2\n`)),
    ).toBe(false);
  });

  it("在标题上方插入内容导致行号变化时判定不同", () => {
    const shifted = `前言段落。\n\n${md}`;
    expect(
      isSameMarkdownOutline(
        extractMarkdownOutline(md),
        extractMarkdownOutline(shifted),
      ),
    ).toBe(false);
  });

  it("空大纲相同、与有标题不同", () => {
    const empty = extractMarkdownOutline("纯文本");
    expect(isSameMarkdownOutline(empty, extractMarkdownOutline("另一段纯文本"))).toBe(true);
    expect(isSameMarkdownOutline(empty, extractMarkdownOutline(md))).toBe(false);
  });
});
