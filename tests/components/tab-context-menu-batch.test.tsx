// 批量关闭「保留副本」的编排（#452 复审阻塞项 2）
//
// 这里验证 TabContextMenu.closeBatch 的真实调用顺序：写副本后先复核漂移，
// 漂移则整批取消；否则只关闭确认时冻结的 path，并且只释放实际已关闭的 kept path。
// 纯函数本身在 tests/unit/close-tab.test.ts 里覆盖，本文件只测组件接线。

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { OpenTab } from "../../src/store/workspace";

const mocks = vi.hoisted(() => ({
  keepCopiesForClose: vi.fn(),
  closingBatchDrifted: vi.fn(),
  releaseKeptDraftRegistrations: vi.fn(),
  askConfirmation: vi.fn(async () => true),
  showMessage: vi.fn(
    async (_text: string, _options?: { kind?: string; title?: string }) => undefined,
  ),
  askCloseUnsaved: vi.fn(),
  flush: vi.fn(),
}));

vi.mock("../../src/lib/dialogs", () => ({
  askCloseUnsaved: mocks.askCloseUnsaved,
  askConfirmation: mocks.askConfirmation,
  showMessage: mocks.showMessage,
}));
vi.mock("../../src/lib/draft-journal", () => ({
  draftWritesAllowed: () => true,
  draftTitle: ({ path, isUntitled }: { path: string; isUntitled: boolean }) =>
    isUntitled ? `未命名 ${/(\d+)$/.exec(path)?.[1] ?? ""}`.trim() : (path.split("/").pop() ?? path),
  keepDraftOnClose: vi.fn(async () => true),
  releaseKeptDraftRegistrations: mocks.releaseKeptDraftRegistrations,
}));
vi.mock("../../src/components/Editor/markdown-publisher", () => ({
  flushAllMarkdownPublishers: vi.fn(),
  flushMarkdownPublishersForPath: mocks.flush,
}));
vi.mock("../../src/lib/close-tab", async () => {
  const actual = await vi.importActual<typeof import("../../src/lib/close-tab")>(
    "../../src/lib/close-tab",
  );
  return {
    ...actual,
    keepCopiesForClose: mocks.keepCopiesForClose,
    closingBatchDrifted: mocks.closingBatchDrifted,
  };
});

import { TabContextMenu } from "../../src/components/Tabs/TabContextMenu";
import { __resetCloseDecisionLock } from "../../src/lib/close-tab";
import { useWorkspace } from "../../src/store/workspace";

function tab(path: string, dirty: boolean): OpenTab {
  return {
    path,
    content: `内容:${path}`,
    dirty,
    isUntitled: false,
    lastSavedAt: null,
    diskContent: "",
    diskStat: { mtimeUs: 1, size: 0 },
    cursorPos: null,
    scrollTop: null,
  } as OpenTab;
}

function installTabs(paths: string[], closeTabs: (paths: readonly string[]) => string[]): void {
  useWorkspace.setState({
    openTabs: paths.map((path, i) => tab(path, i === 0)),
    activeTabPath: paths[0],
    closeTabs: closeTabs as never,
  } as never);
}

beforeEach(() => {
  mocks.keepCopiesForClose.mockReset();
  mocks.closingBatchDrifted.mockReset();
  mocks.releaseKeptDraftRegistrations.mockReset();
  mocks.askConfirmation.mockReset().mockResolvedValue(true);
  mocks.askCloseUnsaved.mockReset().mockResolvedValue("cancel");
  mocks.showMessage.mockReset().mockResolvedValue(undefined);
  mocks.flush.mockReset();
  __resetCloseDecisionLock();
  useWorkspace.setState({ openTabs: [], activeTabPath: null } as never);
});

describe("#452 批量关闭保留副本的编排", () => {
  it("写副本期间状态漂移 → 不关闭、不释放登记，并提示取消", async () => {
    const closeTabs = vi.fn(() => []);
    installTabs(["/w/a.md", "/w/b.md", "/w/keep.md"], closeTabs);
    mocks.keepCopiesForClose.mockResolvedValue({ ok: true, keptPaths: new Set(["/w/a.md"]) });
    mocks.closingBatchDrifted.mockReturnValue(true);

    render(<TabContextMenu tab={tab("/w/keep.md", false)} x={0} y={0} onClose={() => {}} />);
    fireEvent.click(screen.getByText("关闭其他"));

    await waitFor(() => expect(mocks.showMessage).toHaveBeenCalled());
    expect(mocks.showMessage.mock.calls.at(-1)?.[0]).toContain("已取消关闭");
    // 快照必须覆盖整个窗口的顺序 + 每个待关闭 tab 的状态，且比较发生在 flush 之后
    expect(mocks.closingBatchDrifted).toHaveBeenCalledWith(
      {
        paths: ["/w/a.md", "/w/b.md", "/w/keep.md"],
        closing: new Map([
          ["/w/a.md", { content: "内容:/w/a.md", dirty: true }],
          ["/w/b.md", { content: "内容:/w/b.md", dirty: false }],
        ]),
      },
      expect.anything(),
    );
    expect(mocks.flush).toHaveBeenCalledWith("/w/a.md");
    // 快照比较必须发生在「写副本之后的那次 flush」之后：freshTabs 在 closeBatch 之前
    // 也会 flush，所以要比较 keepCopiesForClose 调用序之后的 flush，而不是第一次 flush
    const keepOrder = mocks.keepCopiesForClose.mock.invocationCallOrder[0];
    const flushesAfterWrites = mocks.flush.mock.calls.filter(
      (_, i) => mocks.flush.mock.invocationCallOrder[i] > keepOrder,
    );
    expect(flushesAfterWrites.map((call) => call[0])).toEqual(["/w/a.md", "/w/b.md"]);
    expect(mocks.flush.mock.invocationCallOrder.at(-1)).toBeLessThan(
      mocks.closingBatchDrifted.mock.invocationCallOrder[0],
    );
    expect(closeTabs).not.toHaveBeenCalled();
    expect(mocks.releaseKeptDraftRegistrations).not.toHaveBeenCalled();
    expect(useWorkspace.getState().openTabs.map((t) => t.path)).toEqual([
      "/w/a.md",
      "/w/b.md",
      "/w/keep.md",
    ]);
  });

  it("无漂移 → 只关闭冻结集合，且只释放实际关闭的 kept path", async () => {
    const closeTabs = vi.fn((paths: readonly string[]) => {
      useWorkspace.setState(
        (state) => ({ openTabs: state.openTabs.filter((t) => !paths.includes(t.path)) }) as never,
      );
      return [...paths];
    });
    installTabs(["/w/a.md", "/w/b.md", "/w/keep.md"], closeTabs);
    mocks.keepCopiesForClose.mockResolvedValue({ ok: true, keptPaths: new Set(["/w/a.md"]) });
    mocks.closingBatchDrifted.mockReturnValue(false);

    render(<TabContextMenu tab={tab("/w/keep.md", false)} x={0} y={0} onClose={() => {}} />);
    fireEvent.click(screen.getByText("关闭其他"));

    await waitFor(() => expect(mocks.releaseKeptDraftRegistrations).toHaveBeenCalled());
    expect(closeTabs).toHaveBeenCalledWith(["/w/a.md", "/w/b.md"], {
      keepDraftPaths: new Set(["/w/a.md"]),
    });
    expect(mocks.releaseKeptDraftRegistrations).toHaveBeenCalledWith(new Set(["/w/a.md"]));
    expect(useWorkspace.getState().openTabs.map((t) => t.path)).toEqual(["/w/keep.md"]);
    // 没有「部分关闭」告警
    expect(mocks.showMessage).not.toHaveBeenCalled();
  });

  it("锚点 tab 已消失：关闭其他 / 关闭右侧 整批 no-op，不退化成关闭全部", async () => {
    const closeTabs = vi.fn((paths: readonly string[]) => [...paths]);
    installTabs(["/w/a.md", "/w/b.md"], closeTabs);
    mocks.keepCopiesForClose.mockResolvedValue({ ok: true, keptPaths: new Set(["/w/a.md"]) });
    mocks.closingBatchDrifted.mockReturnValue(false);
    const onClose = vi.fn();

    const first = render(
      <TabContextMenu tab={tab("/w/gone.md", false)} x={0} y={0} onClose={onClose} />,
    );
    fireEvent.click(screen.getByText("关闭其他"));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(closeTabs).not.toHaveBeenCalled();
    expect(mocks.askConfirmation).not.toHaveBeenCalled();

    first.unmount();
    onClose.mockClear();
    render(<TabContextMenu tab={tab("/w/gone.md", false)} x={0} y={0} onClose={onClose} />);
    fireEvent.click(screen.getByText("关闭右侧"));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(closeTabs).not.toHaveBeenCalled();
    expect(mocks.askConfirmation).not.toHaveBeenCalled();
  });

  it("批次写副本进行中：单关被拒绝并提示，不会在批次下方关闭 tab", async () => {
    const closeTabs = vi.fn(() => []);
    installTabs(["/w/a.md", "/w/b.md", "/w/keep.md"], closeTabs);
    let resolveKeep!: (value: { ok: true; keptPaths: Set<string> }) => void;
    mocks.keepCopiesForClose.mockReturnValue(
      new Promise((resolve) => {
        resolveKeep = resolve;
      }),
    );
    mocks.closingBatchDrifted.mockReturnValue(false);

    render(<TabContextMenu tab={tab("/w/keep.md", false)} x={0} y={0} onClose={() => {}} />);
    fireEvent.click(screen.getByText("关闭其他"));
    await waitFor(() => expect(mocks.keepCopiesForClose).toHaveBeenCalled());
    const messagesBefore = mocks.showMessage.mock.calls.length;

    fireEvent.click(screen.getByText("关闭"));
    await waitFor(() => expect(mocks.showMessage.mock.calls.length).toBeGreaterThan(messagesBefore));
    expect(mocks.showMessage.mock.calls.at(-1)?.[0]).toContain("正在进行");
    expect(mocks.askCloseUnsaved).not.toHaveBeenCalled();
    expect(useWorkspace.getState().openTabs).toHaveLength(3);

    // 同一时刻再次点批量项：同样被拒，不会启动第二个批次
    fireEvent.click(screen.getByText("关闭其他"));
    await waitFor(() => expect(mocks.showMessage.mock.calls.at(-1)?.[0]).toContain("正在进行"));
    expect(mocks.keepCopiesForClose).toHaveBeenCalledTimes(1);

    resolveKeep({ ok: true, keptPaths: new Set(["/w/a.md"]) });
    // 批次收尾：closeTabs 是 no-op → 仍打开的 kept tab 保留登记并提示
    await waitFor(() =>
      expect(mocks.showMessage.mock.calls.at(-1)?.[0]).toContain("部分标签页未能关闭"),
    );
  });

  it("单关决策进行中：批量项被拒绝并提示，不会越过对话框关闭 tab", async () => {
    const closeTabs = vi.fn((paths: readonly string[]) => [...paths]);
    installTabs(["/w/a.md", "/w/b.md"], closeTabs);
    let resolveChoice!: (value: string) => void;
    mocks.askCloseUnsaved.mockReturnValue(
      new Promise((resolve) => {
        resolveChoice = resolve;
      }),
    );

    render(<TabContextMenu tab={tab("/w/a.md", true)} x={0} y={0} onClose={() => {}} />);
    fireEvent.click(screen.getByText("关闭"));
    await waitFor(() => expect(mocks.askCloseUnsaved).toHaveBeenCalled());

    fireEvent.click(screen.getByText("关闭其他"));
    await waitFor(() => expect(mocks.showMessage).toHaveBeenCalled());
    expect(mocks.showMessage.mock.calls.at(-1)?.[0]).toContain("正在进行");
    expect(closeTabs).not.toHaveBeenCalled();

    resolveChoice("cancel");
  });

  it("store 关闭 no-op → 保留登记并提示用户，不释放仍打开的 kept path", async () => {
    // 模拟 closeTabs 因竞争 / 实现缺陷没有关掉任何 tab
    const closeTabs = vi.fn(() => []);
    installTabs(["/w/a.md", "/w/b.md", "/w/keep.md"], closeTabs);
    mocks.keepCopiesForClose.mockResolvedValue({ ok: true, keptPaths: new Set(["/w/a.md"]) });
    mocks.closingBatchDrifted.mockReturnValue(false);

    render(<TabContextMenu tab={tab("/w/keep.md", false)} x={0} y={0} onClose={() => {}} />);
    fireEvent.click(screen.getByText("关闭其他"));

    await waitFor(() => expect(mocks.showMessage).toHaveBeenCalled());
    expect(mocks.showMessage.mock.calls.at(-1)?.[0]).toContain("部分标签页未能关闭");
    expect(mocks.releaseKeptDraftRegistrations).not.toHaveBeenCalled();
    expect(useWorkspace.getState().openTabs.map((t) => t.path)).toEqual([
      "/w/a.md",
      "/w/b.md",
      "/w/keep.md",
    ]);
  });
});
