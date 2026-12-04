// 关闭标签页的用户决策（#409 §7.2 close-keep-draft）
//
// 关闭一个还有未保存修改的 tab 时，先让用户选「保存并关闭 / 丢弃修改 / 取消」；
// 选了丢弃再给一次「保留副本」的机会——副本以 `pinned` 落盘，TTL 清理与 32MB
// 淘汰都豁免它，下次启动能在「保留的副本」里找回。
//
// 为什么不在 store 里做：`closeTab` 是同步的纯状态操作，弹窗与会话 IO 属于 UI 层，
// 混进 store 会让所有调用方（含批量关闭、文件树删除）都被迫异步。

import { flushMarkdownPublishersForPath } from "../components/Editor/markdown-publisher";
import { useWorkspace } from "../store/workspace";
import { draftTitle, keepDraftOnClose } from "./draft-journal";
import { askConfirmation, showMessage } from "./dialogs";
import { baseName } from "./path-utils";

const SAVE = "保存并关闭";
const DISCARD = "丢弃修改";
const CANCEL = "取消";

/**
 * 关闭单个 tab；有未保存修改时走用户决策。
 *
 * 返回是否真的关掉了。任何失败（保存不成功、副本写不出来、弹窗异常）都保持 tab 打开：
 * 关掉就等于丢内容，宁可让用户重试。
 */
export async function closeTabWithConfirm(filePath: string): Promise<boolean> {
  // 关闭前先 flush 该文档的待发编辑，否则「有没有未保存内容」会读旧值
  flushMarkdownPublishersForPath(filePath);
  const tab = useWorkspace.getState().openTabs.find((t) => t.path === filePath);
  if (!tab) return true;
  if (!tab.dirty) {
    useWorkspace.getState().closeTab(filePath);
    return true;
  }

  const name = baseName(filePath);
  let choice: string;
  try {
    const { message } = await import("@tauri-apps/plugin-dialog");
    choice = await message(`「${name}」有未保存的修改。`, {
      title: "关闭标签页",
      kind: "warning",
      buttons: { yes: SAVE, no: DISCARD, cancel: CANCEL },
    });
  } catch {
    // 弹窗异常一律按「取消关闭」处理：绝不因为对话框报错丢内容
    return false;
  }
  // 关窗 / Esc / 平台返回未知值：除明确选择外一律不关
  if (choice !== SAVE && choice !== "Yes" && choice !== DISCARD && choice !== "No") return false;

  if (choice === SAVE || choice === "Yes") {
    try {
      await useWorkspace.getState().saveTab(filePath, { interactive: true });
    } catch {
      // 保存失败：保持打开，错误已由 store 标记在 tab 上
      return false;
    }
    const fresh = useWorkspace.getState().openTabs.find((t) => t.path === filePath);
    if (!fresh || fresh.dirty) return false;
    useWorkspace.getState().closeTab(filePath);
    return true;
  }

  // 丢弃：先给一次「保留副本」的机会，避免关闭即永久丢失
  let keep = false;
  try {
    keep = await askConfirmation(
      `要保留一份「${name}」的恢复副本吗？保留后可在「设置 → 恢复未保存内容」里找回。`,
      { title: "保留恢复副本", kind: "warning" },
    );
  } catch {
    keep = false;
  }
  if (keep) {
    const untitled = freshTabIsUntitled(filePath);
    const ok = await keepDraftOnClose({
      path: filePath,
      isUntitled: untitled,
      // 未命名 tab 的 path 是 `untitled-N`：与崩溃副本共用同一套标题口径
      title: draftTitle({ path: filePath, isUntitled: untitled }),
      content: useWorkspace.getState().openTabs.find((t) => t.path === filePath)?.content ?? "",
    });
    if (!ok) {
      await showMessage(
        "无法建立恢复副本（可能已超过恢复空间上限或写盘失败），标签页未关闭。",
        { kind: "error", title: "关闭失败" },
      );
      return false;
    }
    useWorkspace.getState().closeTab(filePath, { keepDraft: true });
    return true;
  }

  useWorkspace.getState().closeTab(filePath);
  return true;
}

function freshTabIsUntitled(filePath: string): boolean {
  return useWorkspace.getState().openTabs.some((t) => t.path === filePath && t.isUntitled);
}
