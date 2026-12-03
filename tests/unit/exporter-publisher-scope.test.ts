// #438：导出/复制只发布当前文档的待发编辑
//
// 真实 publisher 插件 + store.currentContent：复制 Markdown 前必须把活跃文档的
// 防抖编辑发布进 store；分屏停在自己的文件上，其待发编辑不得被这次导出
// 顺带同步全文序列化（全局 flush 会为大文档制造几十 ms 的长任务）。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Schema } from "@milkdown/kit/prose/model";
import { EditorState } from "@milkdown/kit/prose/state";
import { EditorView } from "@milkdown/kit/prose/view";
import { markdownPublisherPlugin } from "../../src/components/Editor/markdown-publisher";
import { useWorkspace } from "../../src/store/workspace";
import { copyMarkdown } from "../../src/lib/exporter";

vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => false,
  convertFileSrc: (path: string) => path,
}));

const schema = new Schema({
  nodes: {
    doc: { content: "paragraph+" },
    paragraph: {
      content: "text*",
      toDOM: () => ["p", 0],
      parseDOM: [{ tag: "p" }],
    },
    text: { group: "inline" },
  },
});

const views: EditorView[] = [];
const writeText = vi.fn().mockResolvedValue(undefined);

function registerPublisher(filePath: string) {
  let markdown = `${filePath}#0`;
  const serialize = vi.fn(() => markdown);
  // 与 EditorBody 的真实接线一致：发布结果写回 store
  const onChange = vi.fn((md: string) => {
    useWorkspace.getState().setContentFor(filePath, md);
  });
  const plugin = markdownPublisherPlugin({
    serialize,
    getLastSynced: () => `${filePath}#0`,
    setLastSynced: () => {},
    getFilePath: () => filePath,
    onChange,
  });
  const dom = document.createElement("div");
  document.body.append(dom);
  const doc = schema.nodes.doc.create(null, schema.nodes.paragraph.create());
  const view = new EditorView(dom, {
    state: EditorState.create({ doc, plugins: [plugin] }),
  });
  views.push(view);
  serialize.mockClear();
  const bump = (id: number) => {
    markdown = `${filePath}#${id}`;
    // 真实用户编辑：产生 doc 变更事务，进入发布防抖窗口
    view.dispatch(view.state.tr.insertText("x", view.state.selection.from));
  };
  return { onChange, serialize, view, bump };
}

beforeEach(() => {
  vi.useFakeTimers();
  writeText.mockClear();
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText },
    configurable: true,
  });
  useWorkspace.setState({
    openTabs: [
      { path: "/w/a.md", docId: "doc-a", content: "/w/a.md#0", dirty: true },
      { path: "/w/split.md", docId: "doc-split", content: "/w/split.md#0", dirty: true },
    ] as never,
    activeTabPath: "/w/a.md",
    currentFile: "/w/a.md",
    currentContent: "/w/a.md#0",
    dirty: true,
  } as never);
});

afterEach(() => {
  for (const v of views.splice(0)) v.destroy();
  vi.useRealTimers();
  document.body.innerHTML = "";
});

describe("导出复制的 publisher flush 作用域（#438）", () => {
  it("复制 Markdown 先发布活跃文档，分屏的待发编辑不被同步序列化", async () => {
    const active = registerPublisher("/w/a.md");
    const split = registerPublisher("/w/split.md");
    active.bump(1);
    split.bump(1);

    const ok = await copyMarkdown();

    expect(ok).toBe(true);
    // 剪贴板拿到的是 flush 后的最后编辑，而非防抖窗口内的旧内容
    expect(writeText).toHaveBeenCalledWith("/w/a.md#1");
    expect(active.onChange).toHaveBeenCalledTimes(1);
    expect(active.onChange).toHaveBeenCalledWith("/w/a.md#1");

    // 分屏与本次导出无关：不得被顺带全文序列化
    expect(split.serialize).not.toHaveBeenCalled();
    expect(split.onChange).not.toHaveBeenCalled();

    // 分屏的待发编辑仍在自己的防抖窗口内，随后正常发布
    vi.advanceTimersByTime(200);
    expect(split.onChange).toHaveBeenCalledTimes(1);
    expect(split.onChange).toHaveBeenCalledWith("/w/split.md#1");
  });
});
