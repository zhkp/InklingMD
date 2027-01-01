// #398：浏览器品牌资源与空状态真实渲染 / 交互回归。
import { expect, test } from "@playwright/test";

test("favicon、ICO 回退与 Apple touch icon 均可加载，不再引用 Vite", async ({ page }) => {
  await page.goto("/");
  const icons = page.locator('head link[rel="icon"]');
  await expect(icons).toHaveCount(2);
  await expect(icons.nth(0)).toHaveAttribute("href", "/favicon.svg");
  await expect(icons.nth(0)).toHaveAttribute("type", "image/svg+xml");
  await expect(icons.nth(1)).toHaveAttribute("href", "/favicon.ico");
  await expect(icons.nth(1)).toHaveAttribute("sizes", "any");
  await expect(page.locator('head link[rel="apple-touch-icon"]')).toHaveAttribute(
    "href",
    "/apple-touch-icon.png",
  );
  await expect(page.locator('head link[href="/vite.svg"]')).toHaveCount(0);

  for (const path of ["/favicon.svg", "/favicon.ico", "/apple-touch-icon.png", "/logo.svg"]) {
    const response = await page.request.get(path);
    expect(response.ok(), `${path} 应可加载`).toBe(true);
    expect((await response.body()).byteLength, `${path} 不应为空`).toBeGreaterThan(0);
  }

  const apple = await page.evaluate(async () => {
    const image = new Image();
    image.src = "/apple-touch-icon.png";
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext("2d")!;
    context.drawImage(image, 0, 0);
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    let minAlpha = 255;
    for (let offset = 3; offset < pixels.length; offset += 4) {
      minAlpha = Math.min(minAlpha, pixels[offset]);
    }
    const corner = (x: number, y: number) => {
      const offset = (y * canvas.width + x) * 4;
      return [...pixels.slice(offset, offset + 4)];
    };
    return {
      minAlpha,
      corners: [
        corner(0, 0),
        corner(canvas.width - 1, 0),
        corner(0, canvas.height - 1),
        corner(canvas.width - 1, canvas.height - 1),
      ],
    };
  });
  expect(apple.minAlpha, "Apple touch icon 全像素必须不透明").toBe(255);
  for (const corner of apple.corners) {
    expect(corner[3], "Apple touch icon 圆角外区域必须不透明").toBe(255);
    expect(
      corner.slice(0, 3).every((channel) => channel >= 240),
      "Apple touch icon 圆角外区域应为白色或近白色，不得出现黑角",
    ).toBe(true);
  }
});

for (const mode of ["light", "dark"] as const) {
  test(`空状态在 ${mode} 主题以品牌字标为主视觉，文案布局与打开侧边栏行为不变`, async ({ page }) => {
    await page.addInitScript((themeMode) => {
      localStorage.setItem("inkling-theme", `builtin:${themeMode}`);
      localStorage.setItem(
        "inkling-ui",
        JSON.stringify({ sidebarVisible: false, outlineVisible: true }),
      );
    }, mode);
    await page.goto("/");

    await expect(page.locator("html")).toHaveAttribute("data-theme", mode);
    const emptyState = page.locator(".empty-state");
    await expect(emptyState).toBeVisible();
    // 欢迎页不放 Logo 图标：主视觉是放大后的品牌字标
    await expect(emptyState.locator("img")).toHaveCount(0);

    const title = emptyState.getByRole("heading", { name: "InklingMD" });
    const description = emptyState.locator("p");
    await expect(title).toBeVisible();
    const wordmark = await title.evaluate(async (element) => {
      await document.fonts.ready;
      const style = getComputedStyle(element);
      return {
        fontFamily: style.fontFamily,
        fontSize: Number.parseFloat(style.fontSize),
        frauncesLoaded: document.fonts.check('600 72px "Fraunces"', "InklingMD"),
      };
    });
    expect(wordmark.fontFamily).toContain("Fraunces");
    expect(wordmark.frauncesLoaded, "随包 Fraunces 字标字体应已加载，而不是回退到系统衬线").toBe(true);
    expect(wordmark.fontSize, "字标应放大为主视觉（≥ 48px）").toBeGreaterThanOrEqual(48);
    await expect(title).toHaveText("InklingMD");
    // 强调色落在「MD」后缀上（与主按钮同一个 --accent token），不再有装饰短线
    const accent = title.locator(".empty-state-wordmark-accent");
    await expect(accent).toHaveText("MD");
    const accentColor = await accent.evaluate((element) => getComputedStyle(element).color);
    const primaryBg = await emptyState
      .getByRole("button", { name: "新建文档", exact: true })
      .evaluate((element) => getComputedStyle(element).backgroundColor);
    expect(accentColor).toBe(primaryBg);
    const headingAfter = await title.evaluate(
      (element) => getComputedStyle(element, "::after").content,
    );
    expect(headingAfter).toBe("none");
    await expect(description).toHaveText(
      "新建一篇文档，或打开文件夹 / Markdown 文件",
    );
    await expect(emptyState).toHaveCSS("background-image", "none");
    const aura = await emptyState.evaluate((element) => {
      const style = getComputedStyle(element, "::before");
      return {
        backgroundImage: style.backgroundImage,
        pointerEvents: style.pointerEvents,
        animationName: style.animationName,
      };
    });
    expect(aura.backgroundImage).toContain("radial-gradient");
    expect(aura.backgroundImage).toMatch(/(?:transparent|rgba\(0, 0, 0, 0\)) 70%\)$/);
    expect(aura.pointerEvents).toBe("none");
    expect(aura.animationName).toBe("empty-aura-breathe");
    await expect(emptyState.getByRole("button", { name: "新建文档", exact: true })).toBeVisible();
    await expect(emptyState.getByRole("button", { name: "打开文件夹", exact: true })).toBeVisible();
    await expect(emptyState.getByRole("button", { name: "打开文件", exact: true })).toBeVisible();
    const titleBox = await title.boundingBox();
    const descriptionBox = await description.boundingBox();
    expect(titleBox && descriptionBox && titleBox.y + titleBox.height <= descriptionBox.y).toBe(
      true,
    );

    const openSidebar = emptyState.getByRole("button", { name: "打开侧边栏" });
    await expect(openSidebar).toBeVisible();
    await openSidebar.click();
    await expect(page.locator(".sidebar")).toBeVisible();
    await expect(openSidebar).toHaveCount(0);
  });
}

// #478 评审阻塞项：欢迎页强调色四处（MD 后缀 / 主按钮底色 / 光晕渐变 / 主按钮投影）
// 必须在自研内置主题下同步跟随主题 --accent，不允许光晕与投影仍停留在基线青瓷绿。
const SELF_THEME_ACCENTS = [
  { id: "builtin:tech", accent: "rgb(11, 107, 203)" },
  { id: "builtin:tech-dark", accent: "rgb(76, 194, 255)" },
  { id: "builtin:sepia", accent: "rgb(162, 84, 42)" },
  { id: "builtin:contrast", accent: "rgb(0, 51, 204)" },
] as const;

for (const theme of SELF_THEME_ACCENTS) {
  test(`${theme.id} 主题下空状态字标 / 主按钮 / 光晕 / 投影同用主题强调色`, async ({ page }) => {
    await page.addInitScript((themeId) => {
      localStorage.setItem("inkling-theme", themeId);
      localStorage.setItem(
        "inkling-ui",
        JSON.stringify({ sidebarVisible: true, outlineVisible: true }),
      );
    }, theme.id);
    await page.goto("/");
    await expect(page.locator("html")).toHaveAttribute("data-theme-id", theme.id);
    const emptyState = page.locator(".empty-state");
    await expect(emptyState).toBeVisible();

    const accent = theme.accent;
    // "rgb(r, g, b)" → "rgba(r, g, b, "（计算样式里半透明色以 rgba 呈现的前缀）
    const accentRgbaPrefix = accent.replace("rgb(", "rgba(").replace(")", ", ");
    const mdColor = emptyState.locator(".empty-state-wordmark-accent");
    const primary = emptyState.getByRole("button", { name: "新建文档", exact: true });
    await expect
      .poll(() => mdColor.evaluate((element) => getComputedStyle(element).color))
      .toBe(accent);
    expect(await primary.evaluate((element) => getComputedStyle(element).backgroundColor)).toBe(
      accent,
    );
    const aura = await emptyState.evaluate(
      (element) => getComputedStyle(element, "::before").backgroundImage,
    );
    const shadow = await primary.evaluate((element) => getComputedStyle(element).boxShadow);
    expect(aura).toContain(accentRgbaPrefix);
    expect(shadow).toContain(accentRgbaPrefix);
    for (const celadon of ["13, 110, 99", "99, 210, 190"]) {
      expect(aura).not.toContain(celadon);
      expect(shadow).not.toContain(celadon);
    }
  });
}

test("空状态主动作复用浏览器 mock 的文件夹与单文件打开流程", async ({ page }) => {
  await page.goto("/");
  const emptyState = page.locator(".empty-state");

  await emptyState.getByRole("button", { name: "打开文件夹", exact: true }).click();
  await expect(page.locator(".sidebar-title")).toHaveText("mock-workspace");
  await expect(emptyState).toBeVisible();

  await emptyState.getByRole("button", { name: "打开文件", exact: true }).click();
  await expect(page.locator(".topbar-file")).toHaveText("intro.md");
  await expect(emptyState).toHaveCount(0);
});

test("侧边栏隐藏时从空状态打开文件夹会自动显示侧边栏", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem(
      "inkling-ui",
      JSON.stringify({ sidebarVisible: false, outlineVisible: true }),
    );
  });
  await page.goto("/");

  await page
    .locator(".empty-state")
    .getByRole("button", { name: "打开文件夹", exact: true })
    .click();

  await expect(page.locator(".sidebar")).toBeVisible();
  await expect(page.locator(".sidebar-title")).toHaveText("mock-workspace");
  await expect(page.locator(".sidebar-tree").getByText("mock-workspace")).toBeVisible();
});

test("减少动态时空状态光晕静止且没有容器背景", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  const emptyState = page.locator(".empty-state");
  const aura = await emptyState.evaluate((element) => {
    const style = getComputedStyle(element, "::before");
    return {
      animationDuration: style.animationDuration,
      animationIterationCount: style.animationIterationCount,
    };
  });

  await expect(emptyState).toHaveCSS("background-image", "none");
  expect(Number.parseFloat(aura.animationDuration)).toBeLessThanOrEqual(0.001);
  expect(aura.animationIterationCount).toBe("1");
});
