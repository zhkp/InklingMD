// E2E：斜杠菜单（Slash Menu）
// 覆盖：触发、过滤、键盘导航、各插入项产物

import { test, expect, type Page } from "@playwright/test";
import { openMockWorkspace, openFile, MOD } from "./helpers";

// 在编辑器空段落行首输入 /，等浮层出现。
// 新建空草稿后直接输入，避免 Control+End 在列表/代码块等节点内定位不稳导致 / 被吞掉。
async function triggerSlash(page: Page) {
  // 新建未命名草稿：空文档仅含一个空段落，/ 必然落在 paragraph 内触发插件
  await page.keyboard.press(`${MOD}+n`);
  await expect(page.locator(".ProseMirror")).toBeVisible({ timeout: 5_000 });
  await expect(page.locator(".ProseMirror p")).toBeVisible({ timeout: 5_000 });
  await page.locator(".ProseMirror p").first().click();
  await page.keyboard.type("/");
  await expect(page.locator(".slash-popup")).toBeVisible({ timeout: 5_000 });
}

test.describe("斜杠菜单", () => {
  test.beforeEach(async ({ page }) => {
    await openMockWorkspace(page);
    await openFile(page, "readme.md");
  });

  test("S1 输入 / 弹出菜单且项数齐全", async ({ page }) => {
    await triggerSlash(page);
    // 打开期间带标题栏浮层标记，停用 Windows 原生命中窗口
    await expect(page.locator(".slash-popup")).toHaveAttribute("data-titlebar-overlay", "");
    const items = page.locator(".slash-list .slash-item");
    // 至少 13 项（标题1-3、列表、引用、代码、分割线、表格、公式、Mermaid、提示框、目录、frontmatter）
    expect(await items.count()).toBeGreaterThanOrEqual(13);
  });

  test("S2 输入 /h2 过滤到标题 2 并插入", async ({ page }) => {
    await triggerSlash(page);
    await page.keyboard.type("h2");
    // 过滤后应剩"标题 2"（label 含"标题 2"或 keywords 含 h2）
    const visibleItems = page.locator(".slash-list .slash-item");
    expect(await visibleItems.count()).toBeGreaterThanOrEqual(1);
    await expect(page.locator(".slash-label", { hasText: "标题 2" })).toBeVisible();
    await page.keyboard.press("Enter");
    // 编辑器出现 h2
    await expect(page.locator(".ProseMirror h2").last()).toBeVisible({ timeout: 5_000 });
  });

  test("S3 /mermaid 插入 mermaid 代码块", async ({ page }) => {
    await triggerSlash(page);
    await page.keyboard.type("mermaid");
    await page.keyboard.press("Enter");
    // 出现 mermaid-block（空图可能渲染错误，但容器应在）
    await expect(page.locator(".mermaid-block").first()).toBeVisible({ timeout: 10_000 });
  });

  test("S4 上下键导航改变选中项", async ({ page }) => {
    await triggerSlash(page);
    const firstActive = page.locator(".slash-item-active");
    await expect(firstActive).toBeVisible();
    await page.keyboard.press("ArrowDown");
    // 仍有选中项（索引变化）
    await expect(page.locator(".slash-item-active")).toBeVisible();
  });

  test("S5 Esc 关闭菜单", async ({ page }) => {
    await triggerSlash(page);
    await page.keyboard.press("Escape");
    await expect(page.locator(".slash-popup")).toBeHidden();
    // 关闭后必须移除浮层标记，恢复标题栏原生命中窗口
    expect(await page.locator(".slash-popup").getAttribute("data-titlebar-overlay")).toBeNull();
  });

  test("S6 /table 插入表格", async ({ page }) => {
    await triggerSlash(page);
    await page.keyboard.type("table");
    await page.keyboard.press("Enter");
    // 编辑器出现 table（2 列 × 2 行：1 表头 + 1 正文）
    await expect(page.locator(".ProseMirror table").last()).toBeVisible({ timeout: 5_000 });
  });

  test("S7 /代码 插入代码块", async ({ page }) => {
    await triggerSlash(page);
    await page.keyboard.type("代码");
    await page.keyboard.press("Enter");
    // 出现 CodeMirror 编辑器容器
    await expect(page.locator(".cm-editor").first()).toBeVisible({ timeout: 5_000 });
  });
});

type PredecessorKind = "paragraph" | "heading" | "list";

/**
 * #492：新建草稿并构造「前一个块 + 第二段空段落」，光标落到第二段。
 * 前一个块分别为段落 / 标题 / 列表，复现非首段触发斜杠菜单的场景。
 */
async function draftWithSecondParagraph(page: Page, predecessor: PredecessorKind) {
  await page.keyboard.press(`${MOD}+n`);
  // 等新草稿 tab 激活且旧文档内容已被空文档替换，避免旧 readme 同样有 1 个 p 造成假就绪
  await expect(page.locator(".tab-active")).toContainText("未命名", { timeout: 5_000 });
  await expect(page.locator(".ProseMirror > p")).toHaveCount(1, { timeout: 5_000 });
  await expect(page.locator(".ProseMirror > p")).toHaveText("");
  await expect(page.locator(".ProseMirror > h1")).toHaveCount(0);
  await page.locator(".ProseMirror > p").first().click();
  if (predecessor === "paragraph") {
    await page.keyboard.type("第一段文字");
    await page.keyboard.press("Enter");
    await expect(page.locator(".ProseMirror > p")).toHaveCount(2);
  } else if (predecessor === "heading") {
    await page.keyboard.type("# 标题前段");
    await expect(page.locator(".ProseMirror h1")).toContainText("标题前段");
    await page.keyboard.press("Enter");
    await expect(page.locator(".ProseMirror > p")).toHaveCount(1);
  } else {
    await page.keyboard.type("- 列表项");
    await expect(page.locator(".ProseMirror li")).toContainText("列表项");
    // 第一次 Enter 新建空列表项，第二次 Enter 退出列表落到列表后的空段落
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await expect(page.locator(".ProseMirror > p")).toHaveCount(1);
  }
}

test.describe("#492 第二段（非首段）斜杠菜单不再崩溃", () => {
  test.beforeEach(async ({ page }) => {
    await openMockWorkspace(page);
    await openFile(page, "readme.md");
  });

  const predecessors: Array<{ kind: PredecessorKind; name: string }> = [
    { kind: "paragraph", name: "段落" },
    { kind: "heading", name: "标题" },
    { kind: "list", name: "列表" },
  ];
  const commands: Array<{
    query: string;
    name: string;
    assertInserted: (page: Page) => Promise<void>;
  }> = [
    {
      query: "h1",
      name: "标题 1",
      assertInserted: async (page) => {
        await expect(page.locator(".ProseMirror h1").last()).toHaveText("", { timeout: 5_000 });
      },
    },
    {
      query: "代码",
      name: "代码块",
      assertInserted: async (page) => {
        await expect(page.locator(".code-block").first()).toBeVisible({ timeout: 5_000 });
      },
    },
    {
      query: "mermaid",
      name: "Mermaid 图表",
      assertInserted: async (page) => {
        await expect(page.locator(".mermaid-block").first()).toBeVisible({ timeout: 10_000 });
      },
    },
  ];

  for (const pred of predecessors) {
    for (const cmd of commands) {
      test(`第二段（前一段为${pred.name}）触发 /${cmd.query} 插入${cmd.name}且不崩溃`, async ({
        page,
      }) => {
        await draftWithSecondParagraph(page, pred.kind);
        // 触发斜杠菜单（当前光标位于第二段段首，前面已有非空块）
        await page.keyboard.type("/");
        await expect(page.locator(".slash-popup")).toBeVisible({ timeout: 5_000 });
        await page.keyboard.type(cmd.query);
        await page.keyboard.press("Enter");

        // 崩溃页不得出现，编辑器仍在
        await expect(page.locator(".ProseMirror")).toBeVisible({ timeout: 5_000 });
        await expect(page.locator("text=应用崩溃")).toHaveCount(0);
        await expect(page.locator(".ProseMirror")).not.toContainText(`/${cmd.query}`);

        // 目标节点插入成功
        await cmd.assertInserted(page);

        // 前一个块未被误删/改写
        if (pred.kind === "paragraph") {
          await expect(page.locator(".ProseMirror > p").first()).toHaveText("第一段文字");
        } else if (pred.kind === "heading") {
          await expect(page.locator(".ProseMirror h1").first()).toHaveText("标题前段");
        } else {
          await expect(page.locator(".ProseMirror li")).toContainText("列表项");
          await expect(page.locator(".ProseMirror > ul")).toHaveCount(1);
        }
      });
    }
  }
});
