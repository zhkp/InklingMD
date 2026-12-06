// 关闭标签页的用户决策（#409 §7.2 close-keep-draft）
//
// 这一层的失败模式都是「一关就丢内容」，所以断言必须落在：
// 关没关（closeTab 的调用与 keepDraft 参数）、副本有没有真的写（keepDraftOnClose）、
// 以及失败时 tab 是否保持打开。

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { OpenTab } from "../../src/store/workspace";

const mocks = vi.hoisted(() => ({
  askCloseUnsaved: vi.fn(),
  askConfirmation: vi.fn(),
  showMessage: vi.fn(async () => undefined),
  keepDraftOnClose: vi.fn(async () => true),
  flush: vi.fn(),
  closeTab: vi.fn(),
  saveTab: vi.fn(async () => undefined),
  /** 隐私模式开关：关闭时草稿通道不可用 */
  draftWritesAllowed: true,
}));

vi.mock("../../src/lib/dialogs", () => ({
  askCloseUnsaved: mocks.askCloseUnsaved,
  askConfirmation: mocks.askConfirmation,
  showMessage: mocks.showMessage,
}));
vi.mock("../../src/lib/draft-journal", () => ({
  keepDraftOnClose: mocks.keepDraftOnClose,
  draftWritesAllowed: () => mocks.draftWritesAllowed,
  // 与真实实现同口径：未命名 tab 用「未命名 N」，其它取文件名
  draftTitle: ({ path, isUntitled }: { path: string; isUntitled: boolean }) =>
    isUntitled ? `未命名 ${/(\d+)$/.exec(path)?.[1] ?? ""}`.trim() : (path.split("/").pop() ?? path),
}));
vi.mock("../../src/components/Editor/markdown-publisher", () => ({
  flushMarkdownPublishersForPath: mocks.flush,
}));

import { closeTabWithConfirm, keepCopiesForClose } from "../../src/lib/close-tab";
import { useWorkspace } from "../../src/store/workspace";

function tab(overrides: Partial<OpenTab> = {}): OpenTab {
  return {
    path: "/w/a.md",
    content: "未保存内容",
    dirty: true,
    isUntitled: false,
    lastSavedAt: null,
    diskContent: "",
    diskStat: { mtimeUs: 1, size: 0 },
    cursorPos: null,
    scrollTop: null,
    ...overrides,
  } as OpenTab;
}

function install(tabs: OpenTab[]) {
  useWorkspace.setState({
    openTabs: tabs,
    activeTabPath: tabs[0]?.path ?? null,
    closeTab: mocks.closeTab,
    saveTab: mocks.saveTab,
  } as never);
}

beforeEach(() => {
  mocks.askCloseUnsaved.mockReset();
  mocks.askConfirmation.mockReset();
  mocks.showMessage.mockReset();
  mocks.keepDraftOnClose.mockReset().mockResolvedValue(true);
  mocks.draftWritesAllowed = true;
  mocks.flush.mockReset();
  mocks.closeTab.mockReset();
  mocks.saveTab.mockReset().mockResolvedValue(undefined);
  install([]);
});

describe("#409 关闭标签页：保存 / 丢弃 / 取消 + 保留副本", () => {
  it("没有未保存内容：不弹窗，直接关闭", async () => {
    install([tab({ dirty: false })]);

    await expect(closeTabWithConfirm("/w/a.md")).resolves.toBe(true);
    expect(mocks.askCloseUnsaved).not.toHaveBeenCalled();
    expect(mocks.closeTab).toHaveBeenCalledWith("/w/a.md");
  });

  it("关闭前先 flush 该文档的发布队列（否则 dirty 会读到旧值）", async () => {
    install([tab()]);
    mocks.askCloseUnsaved.mockResolvedValue("cancel");

    await closeTabWithConfirm("/w/a.md");
    expect(mocks.flush).toHaveBeenCalledWith("/w/a.md");
  });

  it("选「取消」→ 不关闭", async () => {
    install([tab()]);
    mocks.askCloseUnsaved.mockResolvedValue("cancel");

    await expect(closeTabWithConfirm("/w/a.md")).resolves.toBe(false);
    expect(mocks.closeTab).not.toHaveBeenCalled();
  });

  it("弹窗抛错 → 按取消处理，绝不关闭", async () => {
    install([tab()]);
    mocks.askCloseUnsaved.mockRejectedValue(new Error("dialog unavailable"));

    await expect(closeTabWithConfirm("/w/a.md")).resolves.toBe(false);
    expect(mocks.closeTab).not.toHaveBeenCalled();
  });

  it("平台返回未知值 / 空值 → 按取消处理，不落进丢弃分支", async () => {
    install([tab()]);
    mocks.askCloseUnsaved.mockResolvedValue("cancel");

    await expect(closeTabWithConfirm("/w/a.md")).resolves.toBe(false);
    expect(mocks.closeTab).not.toHaveBeenCalled();
    expect(mocks.askConfirmation).not.toHaveBeenCalled();
  });

  it("未命名 tab 的副本标题是可读的「未命名 N」，不是 untitled-1", async () => {
    install([tab({ path: "untitled-1", isUntitled: true })]);
    mocks.askCloseUnsaved.mockResolvedValue("discard");
    mocks.askConfirmation.mockResolvedValue(true);

    await closeTabWithConfirm("untitled-1");

    expect(mocks.keepDraftOnClose).toHaveBeenCalledWith({
      path: "untitled-1",
      isUntitled: true,
      title: "未命名 1",
      content: "未保存内容",
    });
  });

  it("选「保存并关闭」→ 保存成功后才关", async () => {
    install([tab()]);
    mocks.askCloseUnsaved.mockResolvedValue("save");
    // 保存成功后 tab 变干净
    mocks.saveTab.mockImplementation(async () => {
      useWorkspace.setState({ openTabs: [tab({ dirty: false })] } as never);
    });

    await expect(closeTabWithConfirm("/w/a.md")).resolves.toBe(true);
    expect(mocks.saveTab).toHaveBeenCalledWith("/w/a.md", { interactive: true });
    expect(mocks.closeTab).toHaveBeenCalledWith("/w/a.md");
  });

  it("另存为改变路径后按 docId 找到 tab 并关闭（不能留在原地）", async () => {
    install([tab({ path: "untitled-1", isUntitled: true, docId: "doc-7" })]);
    mocks.askCloseUnsaved.mockResolvedValue("save");
    // 另存为：路径从 untitled-1 换成真实路径，docId 保留（store 的行为）
    mocks.saveTab.mockImplementation(async () => {
      useWorkspace.setState({
        openTabs: [
          tab({ path: "/w/saved.md", isUntitled: false, dirty: false, docId: "doc-7" }),
        ],
        activeTabPath: "/w/saved.md",
      } as never);
    });

    await expect(closeTabWithConfirm("untitled-1")).resolves.toBe(true);
    expect(mocks.closeTab).toHaveBeenCalledWith("/w/saved.md");
  });

  it("保存期间 tab 已被合并 / 关闭：放行 true，不误报失败", async () => {
    install([tab({ docId: "doc-8" })]);
    mocks.askCloseUnsaved.mockResolvedValue("save");
    mocks.saveTab.mockImplementation(async () => {
      useWorkspace.setState({ openTabs: [], activeTabPath: null } as never);
    });

    await expect(closeTabWithConfirm("/w/a.md")).resolves.toBe(true);
    expect(mocks.closeTab).not.toHaveBeenCalled();
  });

  it("选「保存并关闭」但保存后仍 dirty（写盘失败）→ 不关闭", async () => {
    install([tab()]);
    mocks.askCloseUnsaved.mockResolvedValue("save");

    await expect(closeTabWithConfirm("/w/a.md")).resolves.toBe(false);
    expect(mocks.closeTab).not.toHaveBeenCalled();
  });

  it("选「丢弃」但不要副本 → 直接关闭（不带 keepDraft）", async () => {
    install([tab()]);
    mocks.askCloseUnsaved.mockResolvedValue("discard");
    mocks.askConfirmation.mockResolvedValue(false);

    await expect(closeTabWithConfirm("/w/a.md")).resolves.toBe(true);
    expect(mocks.keepDraftOnClose).not.toHaveBeenCalled();
    expect(mocks.closeTab).toHaveBeenCalledWith("/w/a.md");
  });

  it("隐私模式：丢弃关闭不再询问「保留副本」（写副本就违背不写盘）", async () => {
    mocks.draftWritesAllowed = false;
    install([tab()]);
    mocks.askCloseUnsaved.mockResolvedValue("discard");

    await expect(closeTabWithConfirm("/w/a.md")).resolves.toBe(true);
    expect(mocks.askConfirmation).not.toHaveBeenCalled();
    expect(mocks.keepDraftOnClose).not.toHaveBeenCalled();
    expect(mocks.closeTab).toHaveBeenCalledWith("/w/a.md");
  });

  it("选「丢弃」并要求保留副本 → 先写 pinned 副本，再带 keepDraft 关闭", async () => {
    install([tab()]);
    mocks.askCloseUnsaved.mockResolvedValue("discard");
    mocks.askConfirmation.mockResolvedValue(true);

    await expect(closeTabWithConfirm("/w/a.md")).resolves.toBe(true);
    expect(mocks.keepDraftOnClose).toHaveBeenCalledWith({
      path: "/w/a.md",
      isUntitled: false,
      title: "a.md",
      content: "未保存内容",
    });
    expect(mocks.closeTab).toHaveBeenCalledWith("/w/a.md", { keepDraft: true });
  });

  it("保留副本写不出来 → 提示且不关闭（不能承诺一个没落盘的副本）", async () => {
    install([tab()]);
    mocks.askCloseUnsaved.mockResolvedValue("discard");
    mocks.askConfirmation.mockResolvedValue(true);
    mocks.keepDraftOnClose.mockResolvedValue(false);

    await expect(closeTabWithConfirm("/w/a.md")).resolves.toBe(false);
    expect(mocks.showMessage).toHaveBeenCalled();
    expect(mocks.closeTab).not.toHaveBeenCalled();
  });
});

describe("#409 批量关闭的保留副本步骤（keepCopiesForClose）", () => {
  it("按序为 dirty tab 写 pinned 副本；干净 tab 跳过，只回报实际写成功的 path", async () => {
    install([
      tab({ path: "/w/a.md", content: "A 未保存" }),
      tab({ path: "/w/b.md", content: "B 已保存", dirty: false }),
      tab({ path: "/w/c.md", content: "C 未保存" }),
    ]);

    const result = await keepCopiesForClose(["/w/a.md", "/w/b.md", "/w/c.md"]);

    expect(result).toEqual({ ok: true, keptPaths: new Set(["/w/a.md", "/w/c.md"]) });
    expect(mocks.keepDraftOnClose).toHaveBeenCalledTimes(2);
    // 整批提交前不释放登记：关闭成功后才由调用方统一收尾（#452 评审阻塞项 2）
    expect(mocks.keepDraftOnClose).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ path: "/w/a.md", content: "A 未保存", isUntitled: false, title: "a.md" }),
      { releaseRegistration: false },
    );
    expect(mocks.keepDraftOnClose).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ path: "/w/c.md", content: "C 未保存" }),
      { releaseRegistration: false },
    );
  });

  it("任一副本写失败即返回失败并停止（调用方不得关闭任何 tab）", async () => {
    install([tab({ path: "/w/a.md" }), tab({ path: "/w/b.md" })]);
    mocks.keepDraftOnClose.mockResolvedValueOnce(true).mockResolvedValueOnce(false);

    await expect(keepCopiesForClose(["/w/a.md", "/w/b.md"])).resolves.toEqual({ ok: false });
    expect(mocks.keepDraftOnClose).toHaveBeenCalledTimes(2);
  });

  it("隐私模式下不写任何副本", async () => {
    mocks.draftWritesAllowed = false;
    install([tab({ path: "/w/a.md" })]);

    await expect(keepCopiesForClose(["/w/a.md"])).resolves.toEqual({ ok: false });
    expect(mocks.keepDraftOnClose).not.toHaveBeenCalled();
  });
});
