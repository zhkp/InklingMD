// #438：删除文件关闭 tab 前的 Markdown 发布 flush 必须按「将被关闭的文档」收敛
//
// 真实 publisher 插件 + 真实 EditorState/EditorView + store.onFileDeleted：
// 分屏停在自己的文件上时，删除主面板文件不应把它的待发编辑顺带同步序列化；
// 被删文件（即将关闭的 tab）自身仍须在快照采集前 flush，快照内容是最后编辑。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Schema } from "@milkdown/kit/prose/model";
import { EditorState } from "@milkdown/kit/prose/state";
import { EditorView } from "@milkdown/kit/prose/view";
import { markdownPublisherPlugin } from "../../src/components/Editor/markdown-publisher";
import { useWorkspace } from "../../src/store/workspace";
import { loadDeletedSnapshots } from "../../src/store/workspace/shared";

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
  localStorage.clear();
  useWorkspace.setState({
    rootPath: null,
    workspaceMode: null,
    openTabs: [
      { path: "/w/del.md", docId: "doc-del", content: "/w/del.md#0", dirty: true },
      { path: "/w/split.md", docId: "doc-split", content: "/w/split.md#0", dirty: true },
    ] as never,
    activeTabPath: "/w/del.md",
    currentFile: "/w/del.md",
    currentContent: "/w/del.md#0",
    dirty: true,
  } as never);
});

afterEach(() => {
  for (const v of views.splice(0)) v.destroy();
  vi.useRealTimers();
  document.body.innerHTML = "";
  localStorage.clear();
});

describe("onFileDeleted 的 publisher flush 作用域（#438）", () => {
  it("只发布将被关闭的文档：分屏的待发编辑不被同步序列化，快照拿到最后编辑", () => {
    const del = registerPublisher("/w/del.md");
    const split = registerPublisher("/w/split.md");
    del.bump(1);
    split.bump(1);

    useWorkspace.getState().onFileDeleted("/w/del.md");

    // 被删文件即将关闭：先 flush 再采集快照，内容是最后编辑而非发布前旧内容
    expect(del.onChange).toHaveBeenCalledTimes(1);
    expect(del.onChange).toHaveBeenCalledWith("/w/del.md#1");
    const snapshots = loadDeletedSnapshots();
    expect(snapshots).toHaveLength(1);
    expect(snapshots[0].path).toBe("/w/del.md");
    expect(snapshots[0].content).toBe("/w/del.md#1");

    // 分屏停在自己的文件上：与本次删除无关，不得被顺带全文序列化
    expect(split.serialize).not.toHaveBeenCalled();
    expect(split.onChange).not.toHaveBeenCalled();

    // 分屏的待发编辑仍在自己的防抖窗口内，随后正常发布
    vi.advanceTimersByTime(200);
    expect(split.onChange).toHaveBeenCalledTimes(1);
    expect(split.onChange).toHaveBeenCalledWith("/w/split.md#1");

    // 被删文件的 tab 已关闭，剩余 tab 按既有契约接管激活
    expect(useWorkspace.getState().openTabs.map((t) => t.path)).toEqual(["/w/split.md"]);
    expect(useWorkspace.getState().activeTabPath).toBe("/w/split.md");
  });

  it("删除与所有 tab 无关的文件：两侧待发编辑都不被同步序列化", () => {
    const main = registerPublisher("/w/a.md");
    const split = registerPublisher("/w/split.md");
    main.bump(1);
    split.bump(1);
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

    useWorkspace.getState().onFileDeleted("/w/other.md");

    expect(main.serialize).not.toHaveBeenCalled();
    expect(split.serialize).not.toHaveBeenCalled();
    expect(loadDeletedSnapshots()).toHaveLength(0);
    expect(useWorkspace.getState().openTabs.map((t) => t.path)).toEqual([
      "/w/a.md",
      "/w/split.md",
    ]);
  });

  it("目录删除：范围内每个 tab 各自 flush（含发布前 clean 的），范围外不参与", () => {
    const a = registerPublisher("/w/notes/a.md");
    const b = registerPublisher("/w/notes/b.md");
    const outside = registerPublisher("/w/outside.md");
    a.bump(1);
    b.bump(1);
    outside.bump(1);
    useWorkspace.setState({
      openTabs: [
        { path: "/w/notes/a.md", docId: "doc-a", content: "/w/notes/a.md#0", dirty: true },
        // b 在 store 里仍是 clean：只有 flush 发布后它才变 dirty、进入备份集合
        { path: "/w/notes/b.md", docId: "doc-b", content: "/w/notes/b.md#0", dirty: false },
        { path: "/w/outside.md", docId: "doc-out", content: "/w/outside.md#0", dirty: true },
      ] as never,
      activeTabPath: "/w/notes/a.md",
      currentFile: "/w/notes/a.md",
      currentContent: "/w/notes/a.md#0",
      dirty: true,
    } as never);

    useWorkspace.getState().onFileDeleted("/w/notes");

    // 范围内两个 tab 各自按自己的路径 flush 后才采集快照
    expect(a.onChange).toHaveBeenCalledWith("/w/notes/a.md#1");
    expect(b.onChange).toHaveBeenCalledWith("/w/notes/b.md#1");
    const snapshots = new Map(loadDeletedSnapshots().map((s) => [s.path, s.content]));
    expect(snapshots.get("/w/notes/a.md")).toBe("/w/notes/a.md#1");
    expect(snapshots.get("/w/notes/b.md")).toBe("/w/notes/b.md#1");
    // 范围外的 tab 不被顺带序列化，也不会被关闭
    expect(outside.serialize).not.toHaveBeenCalled();
    expect(outside.onChange).not.toHaveBeenCalled();
    expect(useWorkspace.getState().openTabs.map((t) => t.path)).toEqual(["/w/outside.md"]);
  });
});
