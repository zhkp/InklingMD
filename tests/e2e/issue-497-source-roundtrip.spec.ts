// E2E：源码模式往返不产生副作用 + 编辑后写盘保持外部语法兼容（issue #497）

import { test, expect, type Page } from "@playwright/test";
import { MOD, openFile, openMockWorkspace } from "./helpers";

const FILE_PATH = "/mock-workspace/notes/readme.md";

/** issue #497 复现夹具：callout + 紧凑任务列表 + [TOC] */
const FIDELITY_DOC = [
  "> [!TIP]",
  "> 这是一条提示。",
  "",
  "- [x] 已完成",
  "- [ ] 未完成",
  "",
  "[TOC]",
  "",
].join("\n");

async function readMockContent(page: Page, path: string) {
  return page.evaluate(async (p) => {
    const { MOCK_FILE_CONTENT } = (await import(
      // @ts-ignore Vite dev 专用绝对模块路径（运行时可用，TS 无对应声明）
      "/src/lib/mockFs.ts"
    )) as typeof import("../../src/lib/mockFs");
    return MOCK_FILE_CONTENT[p];
  }, path);
}

async function seedMockContent(page: Page, path: string, content: string) {
  await page.evaluate(
    async ({ p, c }) => {
      const { MOCK_FILE_CONTENT } = (await import(
        // @ts-ignore Vite dev 专用绝对模块路径
        "/src/lib/mockFs.ts"
      )) as typeof import("../../src/lib/mockFs");
      MOCK_FILE_CONTENT[p] = c;
    },
    { p: path, c: content },
  );
}

test.describe("源码模式往返无副作用（#497）", () => {
  test("打开后仅切换源码 → 富文本，不标脏、不自动保存、磁盘字节完全不变", async ({
    page,
  }) => {
    await openMockWorkspace(page);
    await seedMockContent(page, FILE_PATH, FIDELITY_DOC);
    await openFile(page, "readme.md");
    // 打开后编辑器解析/规范化不应改写磁盘
    expect(await readMockContent(page, FILE_PATH)).toBe(FIDELITY_DOC);

    const toggle = page.locator('.topbar-btn[title*="源代码模式"]');
    await toggle.click();
    await expect(page.getByTestId("source-mode-editor")).toBeVisible({ timeout: 10_000 });
    await toggle.click();
    await expect(page.locator(".ProseMirror")).toBeVisible({ timeout: 10_000 });

    // 进入 → 退出后的规范化发布防抖窗口（150ms）内不得出现「未保存」
    await page.waitForTimeout(400);
    await expect(page.getByText("未保存")).toHaveCount(0);

    // 越过自动保存 2s 防抖窗口：若误标脏会在这里写盘
    await page.waitForTimeout(2500);
    expect(await readMockContent(page, FILE_PATH)).toBe(FIDELITY_DOC);
    await expect(page.getByText("未保存")).toHaveCount(0);
  });

  test("真实编辑后保存：callout/[TOC]/紧凑任务列表语法保持外部工具可识别", async ({
    page,
  }) => {
    await openMockWorkspace(page);
    await seedMockContent(page, FILE_PATH, FIDELITY_DOC);
    await openFile(page, "readme.md");

    const toggle = page.locator('.topbar-btn[title*="源代码模式"]');
    await toggle.click();
    await expect(page.getByTestId("source-mode-editor")).toBeVisible({ timeout: 10_000 });
    await toggle.click();
    await expect(page.locator(".ProseMirror")).toBeVisible({ timeout: 10_000 });

    // 在提示框正文里做一次真实编辑并保存
    const calloutParagraph = page
      .locator(".ProseMirror .callout-content p")
      .filter({ hasText: "这是一条提示。" });
    await calloutParagraph.click();
    await page.keyboard.type("（已编辑）");
    await page.keyboard.press(`${MOD}+s`);

    const written = (await readMockContent(page, FILE_PATH)) ?? "";
    expect(written).toContain("> [!TIP]\n> ");
    expect(written).toContain("这是一条提示。");
    expect(written).toContain("（已编辑）");
    expect(written).toContain("- [x] 已完成\n- [ ] 未完成");
    expect(written).toContain("[TOC]");
    // 不允许出现被转义的语法或丢失原文 bullet 风格
    expect(written).not.toMatch(/\\\[/);
    expect(written).not.toContain("* [x]");
    expect(written).not.toContain(">\n> 这是一条提示");
  });
});
