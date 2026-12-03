import { describe, it, expect, vi } from "vitest";
import { copyMarkdown } from "../../src/lib/exporter";
import { useWorkspace } from "../../src/store/workspace";
import * as publisherModule from "../../src/components/Editor/markdown-publisher";

describe("Issue #94: Exporter flush publisher", () => {
  it("读取 store 前先发布活跃文档的防抖编辑，且不做全局 flush（#438）", async () => {
    const scopedSpy = vi.spyOn(publisherModule, "flushMarkdownPublishersForPath");
    const allSpy = vi.spyOn(publisherModule, "flushAllMarkdownPublishers");
    useWorkspace.setState({ activeTabPath: "/w/a.md", currentContent: "# Latest Content" });

    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    const ok = await copyMarkdown();
    expect(ok).toBe(true);
    // 导出只读当前文档：只发布它，分屏停在别的文件时不参与（#438）
    expect(scopedSpy).toHaveBeenCalledWith("/w/a.md");
    expect(allSpy).not.toHaveBeenCalled();
    expect(writeText).toHaveBeenCalledWith("# Latest Content");

    scopedSpy.mockRestore();
    allSpy.mockRestore();
  });
});
