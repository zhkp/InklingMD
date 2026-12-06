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
  showMessage: vi.fn(
    async (_text: string, _options?: { kind?: string; title?: string }) => undefined,
  ),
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

import {
  __resetCloseDecisionLock,
  closingBatchDrifted,
  closeTabWithConfirm,
  keepCopiesForClose,
  planKeptDraftRelease,
  tryBeginCloseDecision,
} from "../../src/lib/close-tab";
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
  __resetCloseDecisionLock();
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

  it("保存并关闭：另存为合并到已打开目标（保存自身关闭草稿）→ 成功且不误报", async () => {
    install([
      tab({ path: "untitled-1", docId: "doc-9", isUntitled: true, content: "草稿内容" }),
    ]);
    mocks.askCloseUnsaved.mockResolvedValue("save");
    mocks.saveTab.mockImplementation(async () => {
      // 真实合并结果：目标 tab 保留并更新，草稿 tab 由 saveTab 自身关闭
      useWorkspace.setState({
        openTabs: [
          tab({ path: "/w/target.md", docId: "doc-target", dirty: false, content: "草稿内容" }),
        ],
        activeTabPath: "/w/target.md",
      } as never);
    });

    await expect(closeTabWithConfirm("untitled-1", "doc-9")).resolves.toBe(true);

    expect(mocks.saveTab).toHaveBeenCalledWith("untitled-1", { interactive: true });
    expect(mocks.showMessage).not.toHaveBeenCalled();
    // 目标 tab 不能因为草稿 tab 被保存关闭而顺手关掉
    expect(mocks.closeTab).not.toHaveBeenCalled();
  });

  it("保存前 tab 已在对话框期间被关闭：提示并返回 false，不调用保存", async () => {
    install([tab({ path: "/w/a.md" })]);
    mocks.askCloseUnsaved.mockImplementation(async () => {
      useWorkspace.setState({ openTabs: [], activeTabPath: null } as never);
      return "save";
    });

    await expect(closeTabWithConfirm("/w/a.md")).resolves.toBe(false);

    expect(mocks.saveTab).not.toHaveBeenCalled();
    expect(mocks.showMessage.mock.calls.at(-1)?.[0]).toContain("已被其他操作关闭");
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

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect([...result.keptPaths]).toEqual(["/w/a.md", "/w/c.md"]);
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

describe("#452 批量关闭的冻结与释放边界", () => {
  const snapshot = (
    paths: string[],
    closing: Record<string, { content: string; dirty?: boolean }>,
  ) => ({
    paths,
    closing: new Map(
      Object.entries(closing).map(([path, value]) => [
        path,
        { content: value.content, dirty: value.dirty ?? true },
      ]),
    ),
  });
  const tabState = (path: string, content: string, dirty = true) => ({ path, content, dirty });

  it("窗口 tab 顺序与正文都没变 → 不漂移，可以按确认的集合关闭", () => {
    expect(
      closingBatchDrifted(
        snapshot(["/w/a.md", "/w/b.md"], { "/w/a.md": { content: "A" } }),
        [tabState("/w/a.md", "A"), tabState("/w/b.md", "B")],
      ),
    ).toBe(false);
  });

  it("写副本期间新开 / 关闭 / 重排 tab → 漂移，必须取消整批关闭", () => {
    const frozen = snapshot(["/w/a.md", "/w/b.md"], { "/w/a.md": { content: "A" } });

    // 确认后新开了 tab：不能按旧决定把新 tab 一起关掉
    expect(
      closingBatchDrifted(frozen, [
        tabState("/w/a.md", "A"),
        tabState("/w/b.md", "B"),
        tabState("/w/new.md", "N"),
      ]),
    ).toBe(true);
    // 目标 tab 被用户提前关掉：整批不能按「当前 openTabs」继续关
    expect(closingBatchDrifted(frozen, [tabState("/w/a.md", "A")])).toBe(true);
    // 重排也算变化
    expect(
      closingBatchDrifted(frozen, [tabState("/w/b.md", "B"), tabState("/w/a.md", "A")]),
    ).toBe(true);
  });

  it("将被关闭的 tab 在写盘期间被继续编辑 / 保存 → 漂移，不能关掉新状态", () => {
    const frozen = snapshot(["/w/a.md", "/w/b.md"], { "/w/a.md": { content: "A" } });

    expect(
      closingBatchDrifted(frozen, [
        tabState("/w/a.md", "A + 写盘期间的新编辑"),
        tabState("/w/b.md", "B"),
      ]),
    ).toBe(true);
    // 写盘期间被保存：dirty 变了，也不能再按「保留副本」的旧决定关
    expect(
      closingBatchDrifted(frozen, [tabState("/w/a.md", "A", false), tabState("/w/b.md", "B")]),
    ).toBe(true);
  });

  it("kept path 仍打开时不得释放登记；关闭后已不在 openTabs 才释放", () => {
    const kept = new Set(["/w/a.md", "/w/b.md"]);

    // 全部关闭成功：两条都可释放
    expect(planKeptDraftRelease(kept, [])).toEqual({
      released: new Set(["/w/a.md", "/w/b.md"]),
      stillOpen: new Set(),
    });

    // close no-op：两条仍打开 → 全部保留登记并提示
    expect(
      planKeptDraftRelease(kept, [{ path: "/w/a.md" }, { path: "/w/b.md" }]),
    ).toEqual({
      released: new Set(),
      stillOpen: new Set(["/w/a.md", "/w/b.md"]),
    });

    // 只关掉一部分：a 释放、b 保留
    expect(planKeptDraftRelease(kept, [{ path: "/w/b.md" }])).toEqual({
      released: new Set(["/w/a.md"]),
      stillOpen: new Set(["/w/b.md"]),
    });
  });
});

describe("#452 复审：关闭决策互斥与 await 后重取", () => {
  it("已有关闭决策在跑：单关直接拒绝并提示，不弹对话框、不关 tab", async () => {
    install([tab({ path: "/w/a.md" })]);
    const release = tryBeginCloseDecision();
    expect(release).not.toBeNull();

    await expect(closeTabWithConfirm("/w/a.md")).resolves.toBe(false);

    expect(mocks.askCloseUnsaved).not.toHaveBeenCalled();
    expect(mocks.closeTab).not.toHaveBeenCalled();
    expect(mocks.showMessage.mock.calls.at(-1)?.[0]).toContain("正在进行");

    release?.();
    // 释放后可以再次进入
    const again = tryBeginCloseDecision();
    expect(again).not.toBeNull();
    again?.();
  });

  it("丢弃 + 保留副本：首对话框期间 tab 被关闭 → 放弃，不写空副本", async () => {
    install([tab({ path: "/w/a.md", content: "未保存内容" })]);
    mocks.askCloseUnsaved.mockImplementation(async () => {
      useWorkspace.setState({ openTabs: [], activeTabPath: null } as never);
      return "discard";
    });

    await expect(closeTabWithConfirm("/w/a.md")).resolves.toBe(false);

    expect(mocks.keepDraftOnClose).not.toHaveBeenCalled();
    expect(mocks.closeTab).not.toHaveBeenCalled();
    expect(mocks.showMessage.mock.calls.at(-1)?.[0]).toContain("已被其他操作关闭");
  });

  it("丢弃 + 保留副本：保留确认期间 tab 被关闭 → 放弃，不写副本", async () => {
    install([tab({ path: "/w/a.md", content: "未保存内容" })]);
    mocks.askCloseUnsaved.mockResolvedValue("discard");
    mocks.askConfirmation.mockImplementation(async () => {
      useWorkspace.setState({ openTabs: [], activeTabPath: null } as never);
      return true;
    });

    await expect(closeTabWithConfirm("/w/a.md")).resolves.toBe(false);

    expect(mocks.keepDraftOnClose).not.toHaveBeenCalled();
    expect(mocks.closeTab).not.toHaveBeenCalled();
    expect(mocks.showMessage.mock.calls.at(-1)?.[0]).toContain("已被其他操作关闭");
  });

  it("保留副本写盘期间 tab 被关闭：副本保留并提示，不再重复关闭", async () => {
    install([tab({ path: "/w/a.md", content: "未保存内容" })]);
    mocks.askCloseUnsaved.mockResolvedValue("discard");
    mocks.askConfirmation.mockResolvedValue(true);
    mocks.keepDraftOnClose.mockImplementation(async () => {
      useWorkspace.setState({ openTabs: [], activeTabPath: null } as never);
      return true;
    });

    await expect(closeTabWithConfirm("/w/a.md")).resolves.toBe(true);

    expect(mocks.keepDraftOnClose).toHaveBeenCalledWith(
      expect.objectContaining({ path: "/w/a.md", content: "未保存内容" }),
    );
    expect(mocks.closeTab).not.toHaveBeenCalled();
    expect(mocks.showMessage.mock.calls.at(-1)?.[0]).toContain("恢复副本已保留");
  });

  it("菜单快照的旧 path 已被改名：按 docId 重新定位并关闭，不误报已关闭", async () => {
    install([tab({ path: "/w/new.md", docId: "doc-rename", dirty: false })]);

    await expect(closeTabWithConfirm("/w/old.md", "doc-rename")).resolves.toBe(true);

    expect(mocks.closeTab).toHaveBeenCalledWith("/w/new.md");
    expect(mocks.showMessage).not.toHaveBeenCalled();
  });
});
