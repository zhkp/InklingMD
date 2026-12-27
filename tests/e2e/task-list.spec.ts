// E2E：任务列表复选框、键盘交互与布局（issue #496 + 评审修订 1/3/4/5）
//
// 验收场景（真实 Chromium）：
// - T1–T4：可访问复选框渲染、点击切换落盘、关闭重开保持、Tab + Space/Enter、点击不抢焦点选区；
// - T5/T6：嵌套/有序任务切换落盘；普通列表不受影响；
// - T7：输入 `- [ ] ` 把普通列表项升级为任务项；
// - T8/T9：Enter 切分任务项（末尾 / 段中）——新项必须未勾选、原项状态不变；
// - T10/T11：混合有序列表序号连续（AX 树 ListMarker 真实渲染值）、混合无序圆点与复选框同列；
// - T12：10+ 项与 100.+ 序号不溢出/不换行；引用块与表格单元格内不越出容器；
// - T13：禁用态没有强调色 hover。
//
// mock 侧写盘落在 MOCK_FILE_CONTENT（fs.ts 浏览器分支），通过 Vite dev
// 模块导入读取同一实例（同 eol-crlf-preserve.spec.ts 的注入口径）。

import { test, expect, type Locator, type Page } from "@playwright/test";
import { MOD, openFile, openMockWorkspace } from "./helpers";

const TODO_PATH = "/mock-workspace/notes/todo.md";
const IS_MAC = process.platform === "darwin";

/** 读取 mock 磁盘上指定路径的当前内容（与页面同一模块实例） */
async function readMockContent(page: Page, path: string): Promise<string> {
  return page.evaluate(async (p) => {
    const { MOCK_FILE_CONTENT } = (await import(
      // @ts-ignore Vite dev 专用绝对模块路径（运行时可用，TS 无对应声明）
      "/src/lib/mockFs.ts"
    )) as typeof import("../../src/lib/mockFs");
    return MOCK_FILE_CONTENT[p] ?? "";
  }, path);
}

/** 注入 fixture：必须在 goto 后、打开动作读取内容槽之前完成 */
async function seedMockContent(page: Page, path: string, content: string): Promise<void> {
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

/** T5 起多个用例需要把 todo.md 换成新 fixture：关闭当前 tab 后从文件树重开 */
async function reopenTodoWith(page: Page, content: string): Promise<void> {
  await seedMockContent(page, TODO_PATH, content);
  if ((await page.locator(".tab").count()) > 0) {
    await page.locator(".tab-active .tab-close").click();
    await expect(page.locator(".tab")).toHaveCount(0);
  }
  await openFile(page, "todo.md");
}

const taskItems = (page: Page) => page.locator('.ProseMirror li[data-item-type="task"]');
/** 取「本任务项自己的」复选框（嵌套子项的按钮在父 li 内，须限定直接子级） */
const checkboxIn = (scope: Locator) => scope.locator(':scope > .task-item-row > button[role="checkbox"]');
/** 取「本任务项自己的」复选框视觉方框（单条 :scope 选择器，避免在 :scope 之后继续链式解析） */
const boxIn = (scope: Locator) =>
  scope.locator(':scope > .task-item-row > button[role="checkbox"] > .task-checkbox-box');

/**
 * 读取浏览器渲染出来的列表序号（Accessibility 树 ListMarker 节点的 name）。
 * 这是 UA list-item 计数器的真实渲染结果，能验证「混合有序列表序号不重启」
 * 这类只在 ::marker 上体现的问题。
 */
async function listMarkerNames(page: Page): Promise<string[]> {
  const client = await page.context().newCDPSession(page);
  try {
    const { nodes } = (await client.send("Accessibility.getFullAXTree")) as {
      nodes: Array<{ role?: { value?: string }; name?: { value?: string } }>;
    };
    return nodes
      .filter((n) => n.role?.value === "ListMarker")
      .map((n) => (n.name?.value ?? "").trim());
  } finally {
    await client.detach();
  }
}

/**
 * 等待 DOM 选区落到指定字符偏移，并等 ProseMirror 的 state.selection 追上：
 * 方向键 / Home / End 走浏览器原生选区变化，PM 在 selectionchange 后异步（flushSoon ~20ms）
 * 才把 DOM 选区读回 state；只等 DOM 到位就按 Enter 会在慢机上切在旧位置（Linux CI 实测）。
 */
async function caretOffset(page: Page, expected: number): Promise<void> {
  await expect
    .poll(() => page.evaluate(() => window.getSelection()?.anchorOffset ?? -1), {
      timeout: 5_000,
    })
    .toBe(expected);
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() =>
          requestAnimationFrame(() => setTimeout(resolve, 120)),
        );
      }),
  );
}

/** 页面内读取 --accent 的解析后 rgb 值（避免在测试里硬编码颜色） */
async function accentRgb(page: Page): Promise<string> {
  return page.evaluate(() => {
    const probe = document.createElement("span");
    probe.style.color = "var(--accent)";
    document.body.appendChild(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    return color;
  });
}

test.describe("任务列表复选框渲染与交互（#496）", () => {
  test.beforeEach(async ({ page }) => {
    await openMockWorkspace(page);
    await openFile(page, "todo.md");
  });

  test("T1 任务项渲染真实复选框：状态 / 可访问名称 / 点击热区 / 完成态视觉", async ({ page }) => {
    const items = taskItems(page);
    await expect(items).toHaveCount(3);

    const boxes = items.locator('button[role="checkbox"]');
    await expect(boxes).toHaveCount(3);
    await expect(boxes.nth(0)).toHaveAttribute("aria-checked", "true");
    await expect(boxes.nth(1)).toHaveAttribute("aria-checked", "false");
    await expect(boxes.nth(2)).toHaveAttribute("aria-checked", "false");
    await expect(boxes.nth(0)).toHaveAttribute("aria-label", "任务1");
    await expect(boxes.nth(1)).toHaveAttribute("aria-label", "任务2");
    await expect(boxes.nth(0)).toBeEnabled();

    // 点击热区 ≥ 24×24，视觉方框 18×18
    const hit = await boxes.nth(0).boundingBox();
    expect(hit).not.toBeNull();
    expect(hit!.width).toBeGreaterThanOrEqual(24);
    expect(hit!.height).toBeGreaterThanOrEqual(24);
    const visual = await boxes.nth(0).locator(".task-checkbox-box").boundingBox();
    expect(visual!.width).toBeCloseTo(18, 0);
    expect(visual!.height).toBeCloseTo(18, 0);

    // 完成态不只靠颜色：删除线 + 勾选图形；未完成项无删除线、无勾
    const doneText = items.nth(0).locator(".task-item-body p");
    const todoText = items.nth(1).locator(".task-item-body p");
    await expect(doneText).toHaveCSS("text-decoration-line", "line-through");
    await expect(todoText).toHaveCSS("text-decoration-line", "none");
    await expect(boxes.nth(0).locator(".task-checkbox-box svg")).toHaveCSS("opacity", "1");
    await expect(boxes.nth(1).locator(".task-checkbox-box svg")).toHaveCSS("opacity", "0");
    const doneColor = await doneText.evaluate((el) => getComputedStyle(el).color);
    const todoColor = await todoText.evaluate((el) => getComputedStyle(el).color);
    expect(doneColor).not.toBe(todoColor);
  });

  test("T2 点击切换 → Ctrl+S 落盘 → 关闭标签重开保持", async ({ page }) => {
    const second = taskItems(page).nth(1);
    await checkboxIn(second).click();
    await expect(checkboxIn(second)).toHaveAttribute("aria-checked", "true");
    await expect(second).toHaveAttribute("data-checked", "true");

    await page.keyboard.press(`${MOD}+s`);
    await expect.poll(() => readMockContent(page, TODO_PATH)).toContain("[x] 任务2");
    let written = await readMockContent(page, TODO_PATH);
    expect(written).not.toContain("[ ] 任务2");
    expect(written).toContain("[x] 任务1");

    const first = taskItems(page).nth(0);
    await checkboxIn(first).click();
    await expect(checkboxIn(first)).toHaveAttribute("aria-checked", "false");
    await expect(first).toHaveAttribute("data-checked", "false");

    await page.keyboard.press(`${MOD}+s`);
    await expect.poll(async () => (await readMockContent(page, TODO_PATH)).includes("[ ] 任务1")).toBe(
      true,
    );
    written = await readMockContent(page, TODO_PATH);
    expect(written).toContain("[ ] 任务1");
    expect(written).toContain("[x] 任务2");

    await page.locator(".tab-active .tab-close").click();
    await expect(page.locator(".tab")).toHaveCount(0);
    await openFile(page, "todo.md");
    const reopened = taskItems(page);
    await expect(reopened).toHaveCount(3);
    await expect(checkboxIn(reopened.nth(0))).toHaveAttribute("aria-checked", "false");
    await expect(checkboxIn(reopened.nth(1))).toHaveAttribute("aria-checked", "true");
    await expect(checkboxIn(reopened.nth(2))).toHaveAttribute("aria-checked", "false");
  });

  test("T3 键盘可达：Tab 聚焦复选框（焦点环可见），Space/Enter 切换", async ({ page }) => {
    await page.locator(".ProseMirror h1").click();
    await expect(page.locator(".ProseMirror")).toHaveClass(/ProseMirror-focused/);
    await page.keyboard.press("Tab");

    const focused = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      return { role: el?.getAttribute("role"), tag: el?.tagName, label: el?.getAttribute("aria-label") };
    });
    expect(focused).toEqual({ role: "checkbox", tag: "BUTTON", label: "任务1" });

    const first = checkboxIn(taskItems(page).nth(0));
    await expect(first).toBeFocused();
    const shadow = await first.evaluate((el) => getComputedStyle(el).boxShadow);
    expect(shadow, "键盘聚焦应有可见焦点环（--ring）").not.toBe("none");

    await page.keyboard.press("Tab");
    const second = checkboxIn(taskItems(page).nth(1));
    await expect(second).toBeFocused();

    await page.keyboard.press("Space");
    await expect(second).toHaveAttribute("aria-checked", "true");
    await expect(taskItems(page).nth(1)).toHaveAttribute("data-checked", "true");

    await page.keyboard.press("Enter");
    await expect(second).toHaveAttribute("aria-checked", "false");
    await expect(taskItems(page).nth(1)).toHaveAttribute("data-checked", "false");

    await expect(taskItems(page).nth(0).locator(".task-item-body p")).toHaveText("任务1");
    await expect(taskItems(page).nth(1).locator(".task-item-body p")).toHaveText("任务2");
    await expect(taskItems(page)).toHaveCount(3);
  });

  test("T4 点击复选框不抢编辑器焦点与选区，可继续输入", async ({ page }) => {
    const second = taskItems(page).nth(1);
    const para = second.locator(".task-item-body p");
    await para.click();
    await expect(page.locator(".ProseMirror")).toHaveClass(/ProseMirror-focused/);

    const before = await page.evaluate(() => {
      const sel = window.getSelection();
      return {
        anchorOffset: sel?.anchorOffset ?? -1,
        activeClass: (document.activeElement as HTMLElement | null)?.className ?? "",
      };
    });
    expect(before.activeClass).toContain("ProseMirror");

    await checkboxIn(second).click();
    await expect(checkboxIn(second)).toHaveAttribute("aria-checked", "true");

    const after = await page.evaluate(() => {
      const sel = window.getSelection();
      return {
        anchorOffset: sel?.anchorOffset ?? -1,
        activeClass: (document.activeElement as HTMLElement | null)?.className ?? "",
        focused: document.querySelector(".ProseMirror")?.classList.contains("ProseMirror-focused") ?? false,
      };
    });
    expect(after.activeClass).toContain("ProseMirror");
    expect(after.focused).toBe(true);
    expect(after.anchorOffset).toBe(before.anchorOffset);

    await page.keyboard.type("!");
    await expect(para).toContainText("!");
  });

  test("T5 嵌套任务与有序任务列表同样可切换并正确写盘（有序序号由 UA 渲染）", async ({ page }) => {
    await reopenTodoWith(page, "- [ ] 父任务\n  - [x] 子任务\n\n1. [ ] 第一步\n2. [x] 第二步\n");

    const items = taskItems(page);
    await expect(items).toHaveCount(4);

    // 嵌套：子任务 li 位于父任务 li 内，复选框比父项更靠右（层级缩进可见）
    const parent = items.nth(0);
    const child = parent.locator("li.task-item");
    await expect(child).toHaveCount(1);
    const parentBox = await boxIn(parent).boundingBox();
    const childBox = await boxIn(child).boundingBox();
    expect(childBox!.x).toBeGreaterThan(parentBox!.x + 24);
    await expect(checkboxIn(child)).toHaveAttribute("aria-checked", "true");

    // 有序任务项：DOM 不再自带序号列；序号由 UA ::marker 渲染，AX 树可读到 1./2.
    const ordered = page.locator('.ProseMirror li.task-item[data-list-type="ordered"]');
    await expect(ordered).toHaveCount(2);
    await expect(page.locator(".ProseMirror .task-item-ordinal")).toHaveCount(0);
    const orderedStyles = await ordered.evaluateAll((els) =>
      els.map((el) => {
        const cs = getComputedStyle(el);
        return { display: cs.display, listStyleType: cs.listStyleType };
      }),
    );
    expect(orderedStyles).toEqual([
      { display: "list-item", listStyleType: "decimal" },
      { display: "list-item", listStyleType: "decimal" },
    ]);
    expect(await listMarkerNames(page)).toEqual(["1.", "2."]);

    await checkboxIn(child).click();
    await expect(checkboxIn(child)).toHaveAttribute("aria-checked", "false");
    await expect(checkboxIn(parent)).toHaveAttribute("aria-checked", "false");
    await checkboxIn(ordered.nth(0)).click();
    await expect(checkboxIn(ordered.nth(0))).toHaveAttribute("aria-checked", "true");

    await page.keyboard.press(`${MOD}+s`);
    await expect
      .poll(async () => (await readMockContent(page, TODO_PATH)).includes("[x] 第一步"))
      .toBe(true);
    const written = await readMockContent(page, TODO_PATH);
    expect(written).toContain("[ ] 父任务");
    expect(written).toContain("[ ] 子任务");
    expect(written).toContain("[x] 第一步");
    expect(written).toContain("[x] 第二步");
    expect(written).toMatch(/\n\s*1\.\s*\[x\]\s*第一步/);
  });

  test("T6 普通列表项没有复选框，也未被标记为任务项", async ({ page }) => {
    await openFile(page, "readme.md");

    const items = page.locator(".ProseMirror li");
    await expect(items).toHaveCount(2);
    await expect(page.locator('.ProseMirror [role="checkbox"]')).toHaveCount(0);
    await expect(page.locator('.ProseMirror li[data-item-type="task"]')).toHaveCount(0);
    await expect(items.nth(0)).toContainText("桌面端会调用真实文件系统");
  });
});

test.describe("新建任务项（#496 输入规则升级）", () => {
  test("T7 输入 `- [ ] ` 把普通列表项升级为可切换的任务项", async ({ page }) => {
    await openMockWorkspace(page);
    await openFile(page, "readme.md");
    await page.keyboard.press(`${MOD}+n`);
    await expect(page.locator(".ProseMirror p")).toBeVisible({ timeout: 5_000 });
    await page.locator(".ProseMirror p").first().click();

    await page.keyboard.type("- ");
    await expect(page.locator(".ProseMirror li")).toHaveCount(1);
    await expect(page.locator('.ProseMirror button[role="checkbox"]')).toHaveCount(0);

    await page.keyboard.type("[ ] ");
    const checkbox = page.locator('.ProseMirror button[role="checkbox"]');
    await expect(checkbox).toHaveCount(1);
    await expect(checkbox).toHaveAttribute("aria-checked", "false");
    await expect(checkbox).toHaveAttribute("aria-label", "任务项");

    await page.keyboard.type("新任务");
    await expect(checkbox).toHaveAttribute("aria-label", "新任务");

    await checkbox.click();
    await expect(checkbox).toHaveAttribute("aria-checked", "true");
  });
});

test.describe("Enter 切分任务项（#496 评审 1）", () => {
  test.beforeEach(async ({ page }) => {
    await openMockWorkspace(page);
    await openFile(page, "todo.md");
  });

  test("T8 已完成项末尾按 Enter：新项未勾选，原项保持已完成，Ctrl+S 落盘 [ ]", async ({ page }) => {
    // 光标放到已勾选的「任务1」末尾：以 DOM 选区偏移为准（避免固定按键次数在负载下丢键）
    await taskItems(page).nth(0).locator(".task-item-body p").click();
    await page.keyboard.press(IS_MAC ? "Meta+ArrowRight" : "End");
    await caretOffset(page, 3); // 「任务1」= 3 个字符
    await page.keyboard.press("Enter");

    const items = taskItems(page);
    await expect(items).toHaveCount(4);
    // 顺序：任务1（已完成）→ 新项（未勾选）→ 任务2 → 任务3
    await expect(checkboxIn(items.nth(0))).toHaveAttribute("aria-checked", "true");
    await expect(checkboxIn(items.nth(1))).toHaveAttribute("aria-checked", "false");
    await expect(items.nth(1)).toHaveAttribute("data-checked", "false");
    await expect(checkboxIn(items.nth(2))).toHaveAttribute("aria-checked", "false");

    // 继续输入正文（新项为空，aria-label 先回退「任务项」）
    await expect(checkboxIn(items.nth(1))).toHaveAttribute("aria-label", "任务项");
    await page.keyboard.type("新待办");
    await expect(checkboxIn(items.nth(1))).toHaveAttribute("aria-label", "新待办");

    await page.keyboard.press(`${MOD}+s`);
    await expect.poll(() => readMockContent(page, TODO_PATH)).toContain("[ ] 新待办");
    const written = await readMockContent(page, TODO_PATH);
    expect(written).toContain("[x] 任务1");
    expect(written).not.toContain("[x] 新待办");
  });

  test("T9 光标在已完成项中间按 Enter：前段保持已完成，后段（新项）未勾选并落盘", async ({ page }) => {
    // 「任务1」：光标移到开头后逐字符右移 → 「任务|1」（每步以 DOM 选区偏移确认）
    await taskItems(page).nth(0).locator(".task-item-body p").click();
    await page.keyboard.press(IS_MAC ? "Meta+ArrowLeft" : "Home");
    await caretOffset(page, 0);
    for (let target = 1; target <= 2; target++) {
      await page.keyboard.press("ArrowRight");
      await caretOffset(page, target);
    }
    await page.keyboard.press("Enter");

    const items = taskItems(page);
    await expect(items).toHaveCount(4);
    await expect(checkboxIn(items.nth(0))).toHaveAttribute("aria-checked", "true");
    await expect(items.nth(0).locator(".task-item-body p")).toHaveText("任务");
    await expect(checkboxIn(items.nth(1))).toHaveAttribute("aria-checked", "false");
    await expect(items.nth(1).locator(".task-item-body p")).toHaveText("1");
    await expect(checkboxIn(items.nth(2))).toHaveAttribute("aria-checked", "false");

    await page.keyboard.press(`${MOD}+s`);
    await expect.poll(() => readMockContent(page, TODO_PATH)).toContain("[ ] 1");
    const written = await readMockContent(page, TODO_PATH);
    expect(written).toContain("[x] 任务");
    // 原项「任务1」已被切成两项：不再存在完整行
    expect(written).not.toContain("[x] 任务1");
  });
});

test.describe("混合列表布局（#496 评审 3/4）", () => {
  test("T10 混合有序列表：任务项与普通项共用同一序号序列（1./2./3./4.），普通项不从 1 重启", async ({
    page,
  }) => {
    await openMockWorkspace(page);
    await openFile(page, "todo.md");
    await reopenTodoWith(
      page,
      "1. [ ] 任务一\n2. 普通第二项\n3. [x] 任务三\n4. 普通第四项\n",
    );

    // 所有 li 都是 list-item（无一退出计数器）；有序任务项保留 decimal 标记
    const info = await page.evaluate(() =>
      Array.from(document.querySelectorAll<HTMLElement>(".ProseMirror ol > li")).map((li) => {
        const cs = getComputedStyle(li);
        return {
          cls: li.classList.contains("task-item"),
          display: cs.display,
          listStyleType: cs.listStyleType,
          label: li.dataset.label,
        };
      }),
    );
    expect(info).toEqual([
      { cls: true, display: "list-item", listStyleType: "decimal", label: "1." },
      { cls: false, display: "list-item", listStyleType: "decimal", label: "2." },
      { cls: true, display: "list-item", listStyleType: "decimal", label: "3." },
      { cls: false, display: "list-item", listStyleType: "decimal", label: "4." },
    ]);

    // 浏览器真实渲染出来的序号（Accessibility 树 ListMarker）：1./2./3./4. 连续
    expect(await listMarkerNames(page)).toEqual(["1.", "2.", "3.", "4."]);
  });

  test("T11 混合无序列表：普通圆点与复选框同一视觉列，正文左缘对齐，复选框→正文 ≥ 8px", async ({
    page,
  }) => {
    await openMockWorkspace(page);
    await openFile(page, "todo.md");
    await reopenTodoWith(page, "- 普通一\n- [ ] 任务二\n- 普通三\n- [x] 任务四\n");

    const geo = await page.evaluate(() => {
      const fmt = (n: number) => +n.toFixed(2);
      const ul = document.querySelector<HTMLElement>(".ProseMirror > ul")!;
      const items = Array.from(ul.querySelectorAll<HTMLElement>(":scope > li"));
      return items.map((li) => {
        const r = li.getBoundingClientRect();
        const p = li.querySelector<HTMLElement>(".task-item-body > p, :scope > p")!;
        const range = document.createRange();
        range.selectNodeContents(p);
        const textLeft = range.getClientRects()[0].left;
        const box = li.querySelector<HTMLElement>(".task-checkbox-box");
        if (box) {
          const b = box.getBoundingClientRect();
          return {
            kind: "task",
            textLeft: fmt(textLeft),
            centerX: fmt((b.left + b.right) / 2),
            boxRight: fmt(b.right),
          };
        }
        const dot = getComputedStyle(li, "::before");
        const width = parseFloat(dot.width);
        const left = parseFloat(dot.left);
        return {
          kind: "plain",
          textLeft: fmt(textLeft),
          centerX: fmt(r.left + left + width / 2),
          boxRight: null as number | null,
          dotBg: dot.backgroundColor,
          dotWidth: fmt(width),
        };
      });
    });
    expect(geo.map((g) => g.kind)).toEqual(["plain", "task", "plain", "task"]);

    // 两列同轴：普通圆点中心 == 任务复选框中心
    const centers = geo.map((g) => g.centerX);
    for (const c of centers) expect(c).toBeCloseTo(centers[0], 0);
    expect(new Set(centers).size).toBe(1);

    // 正文左缘对齐（普通项与任务项文本起点一致）
    expect(geo[1].textLeft).toBeCloseTo(geo[0].textLeft, 1);
    expect(geo[3].textLeft).toBeCloseTo(geo[2].textLeft, 1);

    // 复选框视觉方框右缘 → 正文左缘 ≥ 8px
    for (const g of geo) {
      if (g.kind !== "task") continue;
      expect(g.textLeft - (g.boxRight as number)).toBeGreaterThanOrEqual(8);
    }
  });

  test("T12 10+ 项与 100.+ 有序任务：序号不溢出、不换行；引用块与表格单元格内不越出容器", async ({
    page,
  }) => {
    await openMockWorkspace(page);
    await openFile(page, "todo.md");
    const dozen = Array.from({ length: 12 }, (_, i) => `${i + 1}. [ ] 第${i + 1}项`).join("\n");
    await reopenTodoWith(
      page,
      [
        dozen,
        "",
        // 段落分隔：让后面的 100. 另起一个 start=100 的有序列表
        "分隔段落。",
        "",
        "100. [ ] 第一百项",
        "101. [x] 第一百零一项",
        "",
        "> - [ ] 引用里的任务",
        "> 1. [x] 引用有序任务",
        "",
      ].join("\n"),
    );

    // 1) 12 项有序任务：序号 1..12 全部渲染，所有 li 单行不换行（高度 < 2 行）
    const markers = await listMarkerNames(page);
    expect(markers.slice(0, 12)).toEqual(Array.from({ length: 12 }, (_, i) => `${i + 1}.`));
    expect(markers).toContain("100.");
    expect(markers).toContain("101.");
    const heights = await page.evaluate(() =>
      Array.from(document.querySelectorAll<HTMLElement>(".ProseMirror ol > li")).map((li) => {
        const cs = getComputedStyle(li);
        const lineHeight = parseFloat(cs.lineHeight);
        return { h: li.getBoundingClientRect().height, lineHeight };
      }),
    );
    for (const { h, lineHeight } of heights) {
      expect(h).toBeLessThan(lineHeight * 2);
    }

    // 2) 100. 序号列容纳 3 位数：gutter(44px) ≥ 序号文字宽 + ≥8px 留白（用 marker 的真实字体量宽）
    const hundred = await page.evaluate(() => {
      const li = Array.from(document.querySelectorAll<HTMLElement>(".ProseMirror ol > li")).find(
        (el) => el.dataset.label === "100.",
      )!;
      const cs = getComputedStyle(li);
      const marker = getComputedStyle(li, "::marker");
      const ol = li.closest("ol")!;
      const canvas = document.createElement("canvas");
      const c2d = canvas.getContext("2d")!;
      c2d.font = `${marker.fontSize} ${marker.fontFamily}`;
      const markerWidth = c2d.measureText("100.").width;
      const liLeft = li.getBoundingClientRect().left;
      const gut = parseFloat(getComputedStyle(ol).paddingLeft);
      const box = li.querySelector<HTMLElement>(".task-checkbox-box")!.getBoundingClientRect();
      return {
        markerWidth,
        gutter: gut,
        liLeft,
        boxLeft: box.left,
        boxWidth: box.width,
        display: cs.display,
        listStyleType: cs.listStyleType,
      };
    });
    expect(hundred.display).toBe("list-item");
    expect(hundred.listStyleType).toBe("decimal");
    expect(hundred.markerWidth).toBeLessThanOrEqual(hundred.gutter - 8);
    // 序号在 gutter 内（内容左缘前），复选框在内容盒起点、与序号不重叠
    expect(hundred.boxLeft).toBeGreaterThanOrEqual(hundred.liLeft + 2);
    expect(hundred.boxWidth).toBeCloseTo(18, 0);

    // 3) 引用块：任务行只到列表自身 gutter，不侵入引用内边距、不贴引用竖线
    const quote = await page.evaluate(() => {
      const q = document.querySelector<HTMLElement>(".ProseMirror blockquote")!;
      const qcs = getComputedStyle(q);
      const qRect = q.getBoundingClientRect();
      const contentLeft = qRect.left + parseFloat(qcs.borderLeftWidth) + parseFloat(qcs.paddingLeft);
      const rows = Array.from(q.querySelectorAll<HTMLElement>("li.task-item")).map((li) => {
        const row = li.querySelector<HTMLElement>(":scope > .task-item-row")!;
        const box = li.querySelector<HTMLElement>(".task-checkbox-box")!.getBoundingClientRect();
        return {
          rowLeft: row.getBoundingClientRect().left,
          boxLeft: box.left,
          liLeft: li.getBoundingClientRect().left,
        };
      });
      return { contentLeft, borderLeft: parseFloat(qcs.borderLeftWidth), paddingLeft: parseFloat(qcs.paddingLeft), rows };
    });
    expect(quote.rows).toHaveLength(2);
    expect(quote.borderLeft).toBeGreaterThanOrEqual(2);
    expect(quote.paddingLeft).toBeGreaterThanOrEqual(19);
    for (const row of quote.rows) {
      expect(row.rowLeft).toBeGreaterThanOrEqual(quote.contentLeft - 0.5);
      expect(row.boxLeft).toBeGreaterThanOrEqual(quote.contentLeft);
      expect(row.liLeft).toBeGreaterThanOrEqual(quote.contentLeft);
    }

    // 4) 表格单元格内放同样的任务列表 DOM（Milkdown table_cell 只允许 paragraph，
    //    这里验证 CSS 契约）：复选框/行都不越出单元格内容区
    const table = await page.evaluate(() => {
      const taskHtml = document.querySelector<HTMLElement>(".ProseMirror li.task-item")!.outerHTML;
      const fixture = document.createElement("div");
      fixture.className = "ProseMirror probe-table-fixture";
      fixture.innerHTML = `<table><tbody><tr><td><ul>${taskHtml}</ul></td></tr></tbody></table>`;
      document.querySelector(".editor-scroll .milkdown")!.appendChild(fixture);
      const td = fixture.querySelector<HTMLElement>("td")!;
      const tdcs = getComputedStyle(td);
      const tdRect = td.getBoundingClientRect();
      const contentLeft = tdRect.left + parseFloat(tdcs.borderLeftWidth) + parseFloat(tdcs.paddingLeft);
      const ul = fixture.querySelector<HTMLElement>("ul")!;
      const row = fixture.querySelector<HTMLElement>(".task-item-row")!;
      const box = fixture.querySelector<HTMLElement>(".task-checkbox-box")!.getBoundingClientRect();
      const result = {
        tdLeft: tdRect.left,
        contentLeft,
        ulLeft: ul.getBoundingClientRect().left,
        rowLeft: row.getBoundingClientRect().left,
        boxLeft: box.left,
      };
      fixture.remove();
      return result;
    });
    expect(table.rowLeft).toBeGreaterThanOrEqual(table.contentLeft - 1);
    expect(table.boxLeft).toBeGreaterThanOrEqual(table.contentLeft);
    expect(table.ulLeft).toBeGreaterThanOrEqual(table.tdLeft);
  });

  test("T13 禁用态复选框没有强调色 hover / active 视觉", async ({ page }) => {
    await openMockWorkspace(page);
    await openFile(page, "todo.md");
    const second = taskItems(page).nth(1);
    const button = checkboxIn(second);
    const box = boxIn(second);
    const accent = await accentRgb(page);
    const neutralBorder = await box.evaluate((el) => getComputedStyle(el).borderColor);
    expect(neutralBorder).not.toBe(accent);

    // 可用态 hover：描边变为强调色（证明 hover 规则本身生效）
    await button.hover();
    await expect.poll(() => box.evaluate((el) => getComputedStyle(el).borderColor)).toBe(accent);

    // 禁用后 hover：不再出现强调色描边/底色
    await button.evaluate((el) => {
      (el as HTMLButtonElement).disabled = true;
    });
    await page.mouse.move(0, 0);
    await button.hover();
    await expect.poll(() => box.evaluate((el) => getComputedStyle(el).borderColor)).toBe(neutralBorder);
    await expect(box).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  });
});
