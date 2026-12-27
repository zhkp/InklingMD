import { describe, it, expect, vi, beforeEach } from "vitest";
import { exportOutline, copyMarkdown, waitForImages } from "../../src/lib/exporter";
import { useWorkspace } from "../../src/store/workspace";
import { ISSUE_382_OUTLINE_MARKDOWN } from "../fixtures/issue382Outline";

describe("exporter lib unit tests", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  /** 拦截 downloadBlob 的产物，返回 exportOutline 实际写出的 Blob */
  function captureOutlineDownload() {
    const blobs: Blob[] = [];
    const createObjectURL = vi.fn((blob: Blob) => {
      blobs.push(blob);
      return "blob:mock-url";
    });
    (
      globalThis as unknown as { URL: { createObjectURL: unknown; revokeObjectURL: unknown } }
    ).URL.createObjectURL = createObjectURL;
    (
      globalThis as unknown as { URL: { createObjectURL: unknown; revokeObjectURL: unknown } }
    ).URL.revokeObjectURL = vi.fn();

    let clicked = false;
    let downloadedFileName = "";
    const origCreateElement = document.createElement.bind(document);
    vi.spyOn(document, "createElement").mockImplementation((tag: string) => {
      const el = origCreateElement(tag);
      if (tag === "a") {
        el.click = () => {
          clicked = true;
          downloadedFileName = (el as HTMLAnchorElement).download;
        };
      }
      return el;
    });

    return {
      blobs,
      createObjectURL,
      clicked: () => clicked,
      fileName: () => downloadedFileName,
    };
  }

  it("copyMarkdown should write content to clipboard", async () => {
    useWorkspace.setState({ currentContent: "# Test Content\n\nHello World" });
    const writeTextSpy = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: writeTextSpy,
      },
      configurable: true,
      writable: true,
    });

    const success = await copyMarkdown();
    expect(success).toBe(true);
    expect(writeTextSpy).toHaveBeenCalledWith("# Test Content\n\nHello World");
  });

  it("waitForImages：超时仍未完结的图片返回 false 并移除监听（由调用方表面化降级）", async () => {
    const img = {
      complete: false,
      decode: vi.fn().mockResolvedValue(undefined),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    };
    const root = { querySelectorAll: () => [img] } as unknown as ParentNode;
    vi.useFakeTimers();
    try {
      let settled = false;
      const result = waitForImages(root, 3000).then((ready) => {
        settled = true;
        return ready;
      });
      await vi.advanceTimersByTimeAsync(2999);
      expect(settled, "2999ms 不得提前结算").toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(await result).toBe(false);
      expect(img.removeEventListener).toHaveBeenCalledWith("load", expect.any(Function));
      expect(img.removeEventListener).toHaveBeenCalledWith("error", expect.any(Function));
    } finally {
      vi.useRealTimers();
    }
  });

  it("waitForImages：全部就绪时清掉超时计时器（无悬挂 timer）", async () => {
    const img = {
      complete: true,
      decode: vi.fn().mockResolvedValue(undefined),
    };
    const root = { querySelectorAll: () => [img] } as unknown as ParentNode;
    vi.useFakeTimers();
    try {
      expect(await waitForImages(root, 3000)).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("waitForImages：没有图片时立即返回 true", async () => {
    const root = { querySelectorAll: () => [] } as unknown as ParentNode;
    expect(await waitForImages(root, 3000)).toBe(true);
  });

  it("waitForImages：已完结但加载失败的图片不拖满超时", async () => {
    const img = document.createElement("img");
    Object.defineProperty(img, "complete", { value: true });
    Object.defineProperty(img, "naturalWidth", { value: 0 });
    const root = { querySelectorAll: () => [img] } as unknown as ParentNode;
    vi.useFakeTimers();
    try {
      let settled = false;
      void waitForImages(root, 3000).then(() => {
        settled = true;
      });
      await vi.advanceTimersByTimeAsync(10);
      expect(settled, "complete 的坏图应立即结算，而不是等满 3s").toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("exportOutline should parse outline structure and trigger download in browser", async () => {
    const md = `${ISSUE_382_OUTLINE_MARKDOWN}\n# foo_bar_baz`;
    useWorkspace.setState({
      currentContent: md,
      currentFile: "/notes/sample.md",
    });

    const download = captureOutlineDownload();

    await exportOutline();

    expect(download.clicked()).toBe(true);
    expect(download.fileName()).toBe("sample-outline.md");
    expect(download.createObjectURL).toHaveBeenCalled();
    expect(download.blobs).toHaveLength(1);

    const exportedMarkdown = await download.blobs[0].text();
    expect(exportedMarkdown).toContain("\n- foo_bar_baz\n");
    expect(exportedMarkdown).toContain("\n# foo_bar_baz");
    // 目录用可见文本，第二段「原始标题结构」必须是 Markdown 原文（可直接当新文档骨架）
    const expectedMarkdown = [
      "# sample 目录",
      "",
      "- Title 1 guide code",
      "  - Title 2 diagram",
      "- foo_bar_baz",
      "",
      "---",
      "",
      "## 原始标题结构",
      "",
      "# **Title 1** [guide](guide.md) `code`",
      "## ~~Title 2~~ ![diagram](diagram.svg)",
      "# foo_bar_baz",
    ].join("\n");
    expect(exportedMarkdown).toBe(expectedMarkdown);
  });

  it("exportOutline 不改写标题里的字面 * / ~~ 与行内代码字符", async () => {
    useWorkspace.setState({
      currentContent: [
        "# 2 * 3 * 4 = 24",
        "## A ~~ x ~~ B",
        "### 使用 `a*` 和 `b*` 通配",
        "#### 5*3*2",
        "##### **bold *italic***",
        "###### ~a~~",
      ].join("\n"),
      currentFile: "/notes/literal.md",
    });

    const download = captureOutlineDownload();
    await exportOutline();

    expect(download.blobs).toHaveLength(1);
    // 期望值直接按渲染口径写成字面量，不从解析函数推导，避免实现与断言同源漂移
    const exportedMarkdown = await download.blobs[0].text();
    expect(exportedMarkdown).toBe(
      [
        "# literal 目录",
        "",
        "- 2 * 3 * 4 = 24",
        "  - A ~~ x ~~ B",
        "    - 使用 a* 和 b* 通配",
        "      - 532",
        "        - bold italic",
        "          - ~a~~",
        "",
        "---",
        "",
        "## 原始标题结构",
        "",
        "# 2 * 3 * 4 = 24",
        "## A ~~ x ~~ B",
        "### 使用 `a*` 和 `b*` 通配",
        "#### 5*3*2",
        "##### **bold *italic***",
        "###### ~a~~",
      ].join("\n"),
    );
  });

  it("exportOutline 的「原始标题结构」保留 Markdown 原文（PR #434 评审）", async () => {
    useWorkspace.setState({
      currentContent: [
        "# **Title 1** [guide](guide.md) `code`",
        "## 5*3*2",
        "### 见 ~[文档](https://example.com/a_(b))~ 说明",
        "#### 使用 `a*` 通配",
      ].join("\n"),
      currentFile: "/notes/raw.md",
    });

    const download = captureOutlineDownload();
    await exportOutline();

    expect(download.blobs).toHaveLength(1);
    // 目录段用可见文本；「原始标题结构」段必须是原文，能直接作为新文档骨架
    expect(await download.blobs[0].text()).toBe(
      [
        "# raw 目录",
        "",
        "- Title 1 guide code",
        "  - 532",
        "    - 见 文档 说明",
        "      - 使用 a* 通配",
        "",
        "---",
        "",
        "## 原始标题结构",
        "",
        "# **Title 1** [guide](guide.md) `code`",
        "## 5*3*2",
        "### 见 ~[文档](https://example.com/a_(b))~ 说明",
        "#### 使用 `a*` 通配",
      ].join("\n"),
    );
  });

  it("exportOutline 对引用式图片套链接只留 alt（PR #434 复审 4）", async () => {
    useWorkspace.setState({
      currentContent: [
        "# [![alt][img]](u)",
        "## 参考 [![logo][img]](u) 与 [文档](v)",
        "",
        "[img]: a.png",
      ].join("\n"),
      currentFile: "/notes/ref-image.md",
    });

    const download = captureOutlineDownload();
    await exportOutline();

    expect(download.blobs).toHaveLength(1);
    const exportedMarkdown = await download.blobs[0].text();
    const [toc] = exportedMarkdown.split("## 原始标题结构");
    expect(toc).toBe(
      ["# ref-image 目录", "", "- alt", "  - 参考 logo 与 文档", "", "---", "", ""].join("\n"),
    );
    expect(toc).not.toContain("[alt](u)");
    expect(toc).not.toContain("[logo](u)");
  });

  it("exportOutline 的目录段不出现 `](` 与反斜杠（PR #434 复审 3）", async () => {
    useWorkspace.setState({
      currentContent: [
        "# [https://example.com/a](官网)",
        "## 注意：www.example.com\\*",
        "### [[文档](docs/a.md)](u)",
      ].join("\n"),
      currentFile: "/notes/link-url.md",
    });

    const download = captureOutlineDownload();
    await exportOutline();

    expect(download.blobs).toHaveLength(1);
    const exportedMarkdown = await download.blobs[0].text();
    // 目录段：链接语法与转义都不可见；链接套链接时外层按字面量保留
    expect(exportedMarkdown).toBe(
      [
        "# link-url 目录",
        "",
        "- https://example.com/a",
        "  - 注意：www.example.com*",
        "    - [文档](u)",
        "",
        "---",
        "",
        "## 原始标题结构",
        "",
        "# [https://example.com/a](官网)",
        "## 注意：www.example.com\\*",
        "### [[文档](docs/a.md)](u)",
      ].join("\n"),
    );
    // 「原始标题结构」段本来就是原文（含 `](官网)`、`\*`），所以只对目录段断言
    const [toc] = exportedMarkdown.split("## 原始标题结构");
    expect(toc).not.toContain("](官");
    expect(toc).not.toContain("\\*");
  });

  it("exportOutline 对「强调包裹 URL」的标题目录段与原文段都正确（PR #434 复审 2）", async () => {
    useWorkspace.setState({
      currentContent: ["# *详见 https://example.com/a*", "## **重点 https://example.com**"].join("\n"),
      currentFile: "/notes/link-emphasis.md",
    });

    const download = captureOutlineDownload();
    await exportOutline();

    expect(download.blobs).toHaveLength(1);
    // 裸链接按 GFM 裁掉尾部标点后，`*` 仍在链接之外，强调能闭合：
    // 目录段去掉定界符，「原始标题结构」段保留原文。
    expect(await download.blobs[0].text()).toBe(
      [
        "# link-emphasis 目录",
        "",
        "- 详见 https://example.com/a",
        "  - 重点 https://example.com",
        "",
        "---",
        "",
        "## 原始标题结构",
        "",
        "# *详见 https://example.com/a*",
        "## **重点 https://example.com**",
      ].join("\n"),
    );
  });

  it("exportOutline 的链接目标含成对括号时只留可见文本", async () => {
    useWorkspace.setState({
      currentContent: "# [guide](https://example.com/path_(part))",
      currentFile: "/notes/link.md",
    });

    const download = captureOutlineDownload();
    await exportOutline();

    expect(download.blobs).toHaveLength(1);
    // 关键点：不能出现 `guide)`（未处理成对括号时会把内层 `)` 之后的内容留在文本里）
    expect(await download.blobs[0].text()).toBe(
      [
        "# link 目录",
        "",
        "- guide",
        "",
        "---",
        "",
        "## 原始标题结构",
        "",
        "# [guide](https://example.com/path_(part))",
      ].join("\n"),
    );
  });

  it("exportOutline 引用标签含转义标点时按原始写法匹配", async () => {
    useWorkspace.setState({
      currentContent: [
        "# [escaped][a\\!b]",
        "## [a\\!b]",
        "",
        "[a\\!b]: https://example.com/a",
      ].join("\n"),
      currentFile: "/notes/escaped-ref.md",
    });

    const download = captureOutlineDownload();
    await exportOutline();

    expect(download.blobs).toHaveLength(1);
    expect(await download.blobs[0].text()).toBe(
      [
        "# escaped-ref 目录",
        "",
        "- escaped",
        "  - a!b",
        "",
        "---",
        "",
        "## 原始标题结构",
        "",
        "# [escaped][a\\!b]",
        "## [a\\!b]",
      ].join("\n"),
    );
  });

  it("exportOutline 按全文链接定义表解析引用式链接", async () => {
    useWorkspace.setState({
      currentContent: [
        "# [ref text][ref]",
        "## [shortcut]",
        "### [undefined-ref][nope]",
        "",
        "[ref]: https://example.com/ref",
        "[shortcut]: https://example.com/shortcut",
      ].join("\n"),
      currentFile: "/notes/ref.md",
    });

    const download = captureOutlineDownload();
    await exportOutline();

    expect(download.blobs).toHaveLength(1);
    // 不能出现 `[ref text][ref]` / `[shortcut]`；未定义的引用按字面量保留
    expect(await download.blobs[0].text()).toBe(
      [
        "# ref 目录",
        "",
        "- ref text",
        "  - shortcut",
        "    - [undefined-ref][nope]",
        "",
        "---",
        "",
        "## 原始标题结构",
        "",
        "# [ref text][ref]",
        "## [shortcut]",
        "### [undefined-ref][nope]",
      ].join("\n"),
    );
  });
});
