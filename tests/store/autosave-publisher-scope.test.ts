// 保存路径的 Markdown 发布 flush 必须按目标 path 收敛（#431 评审）
//
// 真实 publisher 插件 + 真实 EditorView + 真实 useAutoSave：
// 主面板按 Ctrl+S / 自动保存定时器到点时，分屏仍停在自己的文件上，
// 它的待发编辑不得被本次保存顺带同步全文序列化——那正是本 PR 要消除的长任务。
// 口径与 tests/store/switch-tab-publisher-scope.test.ts 一致。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { Schema } from "@milkdown/kit/prose/model";
import { EditorState } from "@milkdown/kit/prose/state";
import { EditorView } from "@milkdown/kit/prose/view";
import { markdownPublisherPlugin } from "../../src/components/Editor/markdown-publisher";
import { useAutoSave } from "../../src/lib/useAutoSave";
import { useWorkspace } from "../../src/store/workspace";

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

function registerPublisher(filePath: string) {
  const onChange = vi.fn();
  let markdown = `${filePath}#0`;
  const serialize = vi.fn(() => markdown);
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
    // 真实用户编辑：产生 doc 变更事务，进入 150ms 发布防抖窗口
    view.dispatch(view.state.tr.insertText("x", view.state.selection.from));
  };
  return { onChange, serialize, view, bump };
}

const saveTabMock = vi.fn(async () => {});

beforeEach(() => {
  vi.useFakeTimers();
  saveTabMock.mockClear();
  useWorkspace.setState({
    openTabs: [
      { path: "/docs/a.md", docId: "doc-a", revision: 0, content: "A", dirty: true, isUntitled: false },
      { path: "/docs/split.md", docId: "doc-split", revision: 0, content: "S", dirty: false, isUntitled: false },
    ] as never,
    activeTabPath: "/docs/a.md",
    currentFile: "/docs/a.md",
    currentContent: "A",
    dirty: true,
    saveTab: saveTabMock as never,
  } as never);
});

afterEach(() => {
  for (const v of views.splice(0)) v.destroy();
  vi.useRealTimers();
  document.body.innerHTML = "";
});

describe("保存路径的 publisher flush 作用域（#431 评审）", () => {
  it("Ctrl+S 只发布被保存的文档，分屏的待发编辑不被同步序列化", () => {
    const main = registerPublisher("/docs/a.md");
    const split = registerPublisher("/docs/split.md");
    main.bump(1);
    split.bump(1);

    const { unmount } = renderHook(() => useAutoSave());
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "s", ctrlKey: true, bubbles: true, cancelable: true }),
    );

    // 目标文档立刻发布，保存读到的是最新内容
    expect(main.onChange).toHaveBeenCalledTimes(1);
    expect(main.onChange).toHaveBeenCalledWith("/docs/a.md#1");
    expect(saveTabMock).toHaveBeenCalledWith("/docs/a.md", { interactive: true });
    // 分屏不参与这次保存
    expect(split.serialize).not.toHaveBeenCalled();
    expect(split.onChange).not.toHaveBeenCalled();

    // 分屏的待发编辑仍在自己的防抖窗口内，随后正常发布
    vi.advanceTimersByTime(200);
    expect(split.onChange).toHaveBeenCalledTimes(1);
    expect(split.onChange).toHaveBeenCalledWith("/docs/split.md#1");
    unmount();
  });

  it("自动保存定时器到点只发布该 path，分屏大文档不被顺带序列化", async () => {
    const main = registerPublisher("/docs/a.md");
    const split = registerPublisher("/docs/split.md");
    const { unmount } = renderHook(() => useAutoSave());

    // 主文档的 2s 自动保存在 t=2000 到点；分屏在到点前 100ms 产生待发编辑
    await act(async () => {
      vi.advanceTimersByTime(1900);
    });
    split.bump(1);
    await act(async () => {
      vi.advanceTimersByTime(100);
    });

    expect(saveTabMock).toHaveBeenCalledWith("/docs/a.md", { interactive: false });
    expect(split.serialize).not.toHaveBeenCalled();
    expect(split.onChange).not.toHaveBeenCalled();

    // 分屏自己的 150ms 防抖仍照常发布
    await act(async () => {
      vi.advanceTimersByTime(200);
    });
    expect(split.onChange).toHaveBeenCalledTimes(1);
    expect(split.onChange).toHaveBeenCalledWith("/docs/split.md#1");
    expect(main.onChange).not.toHaveBeenCalled();
    unmount();
  });
});
