import { isTauri } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { showMessage } from "./dialogs";
import { useUI } from "../store/ui";
import { useWorkspace } from "../store/workspace";

type OpenWorkspace = (path: string) => Promise<void>;
type OpenFileStandalone = (path: string) => Promise<void>;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 空状态与侧边栏共用的文件夹打开流程；打开成功后保证侧边栏可见，取消或失败时保持原状。 */
export async function openWorkspaceEntry(
  openWorkspace: OpenWorkspace = useWorkspace.getState().openWorkspace,
): Promise<void> {
  try {
    const target = isTauri()
      ? await open({ directory: true, multiple: false })
      : "/mock-workspace";
    if (typeof target !== "string") {
      return;
    }
    await openWorkspace(target);
    // 仅打开文件夹不会打开任何文件，侧边栏隐藏时结果不可见
    useUI.getState().setSidebarVisible(true);
  } catch (error) {
    await showMessage(`打开工作区失败：${errorMessage(error)}`, { kind: "error" });
  }
}

/** 空状态与侧边栏共用的单 Markdown 文件打开流程。 */
export async function openStandaloneFileEntry(
  openFileStandalone: OpenFileStandalone = useWorkspace.getState().openFileStandalone,
): Promise<void> {
  try {
    if (!isTauri()) {
      await openFileStandalone("/mock-workspace/intro.md");
      return;
    }
    const selected = await open({
      directory: false,
      multiple: false,
      filters: [{ name: "Markdown", extensions: ["md", "markdown"] }],
    });
    if (typeof selected === "string") {
      await openFileStandalone(selected);
    }
  } catch (error) {
    await showMessage(`打开文件失败：${errorMessage(error)}`, { kind: "error" });
  }
}
