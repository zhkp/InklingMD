import { expect, test } from "@playwright/test";
import { MOD, openFile, openMockWorkspace } from "./helpers";

test("链接对话框在浅色和深色主题下使用应用主题样式", async ({ page }) => {
  await openMockWorkspace(page);
  await openFile(page, "readme.md");

  await page.locator(".ProseMirror").click();
  await page.keyboard.press(`${MOD}+KeyK`);

  const dialog = page.locator(".link-dialog-modal");
  await expect(dialog).toBeVisible();
  // 「墨纸 · 青瓷」浅色基线：--bg-elevated #fffdf8 / --text #1f2421 / --btn-bg #ebe4d6
  await expect(dialog).toHaveCSS("background-color", "rgb(255, 253, 248)");
  await expect(dialog.locator("h3")).toHaveCSS("color", "rgb(31, 36, 33)");
  await expect(page.getByRole("button", { name: "取消" })).toHaveCSS(
    "background-color",
    "rgb(235, 228, 214)",
  );
  await page.getByRole("button", { name: "取消" }).click();

  await page.locator('.topbar-btn[title="主题"]').click();
  await page.locator(".export-item", { hasText: "深色" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");

  await page.locator(".ProseMirror").click();
  await page.keyboard.press(`${MOD}+KeyK`);
  await expect(dialog).toBeVisible();
  // 「墨纸 · 青瓷」深色基线：--bg-elevated #1e2723 / --text #d8d4c9 / --btn-bg #27302c
  await expect(dialog).toHaveCSS("background-color", "rgb(30, 39, 35)");
  await expect(dialog.locator("h3")).toHaveCSS("color", "rgb(216, 212, 201)");
  await expect(page.getByRole("button", { name: "取消" })).toHaveCSS(
    "background-color",
    "rgb(39, 48, 44)",
  );

  await page.addStyleTag({
    content: `[data-theme="dark"] {
      --accent: #ffffff;
      --accent-fg: #000000;
      --ring: 0 0 0 3px rgb(255, 0, 0);
    }`,
  });
  const confirm = page.getByRole("button", { name: "确认插入" });
  await expect(confirm).toHaveCSS("background-color", "rgb(255, 255, 255)");
  await expect(confirm).toHaveCSS("color", "rgb(0, 0, 0)");

  const urlInput = page.getByLabel("链接地址 (URL)");
  await urlInput.focus();
  await expect(urlInput).toHaveCSS("box-shadow", "rgb(255, 0, 0) 0px 0px 0px 3px");

  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
});
