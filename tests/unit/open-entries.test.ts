import { beforeEach, describe, expect, it, vi } from "vitest";

const { isTauriMock, openDialogMock, showMessageMock } = vi.hoisted(() => ({
  isTauriMock: vi.fn(),
  openDialogMock: vi.fn(),
  showMessageMock: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({ isTauri: isTauriMock }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: openDialogMock }));
vi.mock("../../src/lib/dialogs", () => ({ showMessage: showMessageMock }));

import { openStandaloneFileEntry, openWorkspaceEntry } from "../../src/lib/openEntries";
import { useUI } from "../../src/store/ui";

beforeEach(() => {
  useUI.setState({ sidebarVisible: false });
  isTauriMock.mockReset().mockReturnValue(true);
  openDialogMock.mockReset();
  showMessageMock.mockReset().mockResolvedValue(undefined);
});

describe("共享空状态 / 侧边栏打开流程", () => {
  it("浏览器模式沿用 mock 工作区和 mock Markdown 文件", async () => {
    isTauriMock.mockReturnValue(false);
    const openWorkspace = vi.fn().mockResolvedValue(undefined);
    const openFileStandalone = vi.fn().mockResolvedValue(undefined);

    await openWorkspaceEntry(openWorkspace);
    await openStandaloneFileEntry(openFileStandalone);

    expect(openWorkspace).toHaveBeenCalledWith("/mock-workspace");
    expect(openFileStandalone).toHaveBeenCalledWith("/mock-workspace/intro.md");
    expect(openDialogMock).not.toHaveBeenCalled();
  });

  it("桌面文件夹选择器只接受单目录并打开所选路径", async () => {
    openDialogMock.mockResolvedValue("/notes");
    const openWorkspace = vi.fn().mockResolvedValue(undefined);

    await openWorkspaceEntry(openWorkspace);

    expect(openDialogMock).toHaveBeenCalledWith({ directory: true, multiple: false });
    expect(openWorkspace).toHaveBeenCalledWith("/notes");
  });

  it("桌面文件选择器限定 Markdown 扩展名，取消时不打开", async () => {
    openDialogMock.mockResolvedValueOnce("/notes/guide.markdown").mockResolvedValueOnce(null);
    const openFileStandalone = vi.fn().mockResolvedValue(undefined);

    await openStandaloneFileEntry(openFileStandalone);
    await openStandaloneFileEntry(openFileStandalone);

    expect(openDialogMock).toHaveBeenCalledWith({
      directory: false,
      multiple: false,
      filters: [{ name: "Markdown", extensions: ["md", "markdown"] }],
    });
    expect(openFileStandalone).toHaveBeenCalledTimes(1);
    expect(openFileStandalone).toHaveBeenCalledWith("/notes/guide.markdown");
  });

  it("文件夹打开成功后显示侧边栏", async () => {
    openDialogMock.mockResolvedValue("/notes");
    const openWorkspace = vi.fn().mockResolvedValue(undefined);

    await openWorkspaceEntry(openWorkspace);

    expect(useUI.getState().sidebarVisible).toBe(true);
  });

  it("取消或打开失败时保持侧边栏可见性不变", async () => {
    openDialogMock.mockResolvedValueOnce(null).mockResolvedValueOnce("/notes");
    await openWorkspaceEntry(vi.fn().mockResolvedValue(undefined));
    await openWorkspaceEntry(vi.fn().mockRejectedValue(new Error("boom")));

    expect(useUI.getState().sidebarVisible).toBe(false);
  });

  it("选择或读取失败时保留统一错误提示", async () => {
    openDialogMock.mockRejectedValue(new Error("permission denied"));

    await openWorkspaceEntry(vi.fn());
    await openStandaloneFileEntry(vi.fn());

    expect(showMessageMock).toHaveBeenNthCalledWith(1, "打开工作区失败：permission denied", {
      kind: "error",
    });
    expect(showMessageMock).toHaveBeenNthCalledWith(2, "打开文件失败：permission denied", {
      kind: "error",
    });
  });
});
