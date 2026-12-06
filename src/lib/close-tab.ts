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
import { draftTitle, draftWritesAllowed, keepDraftOnClose } from "./draft-journal";
import { askCloseUnsaved, askConfirmation, showMessage } from "./dialogs";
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
  // 另存为 / 未命名转正会把路径换掉：保存后不能再用旧 path 找这个 tab（会误判成「已关闭」
  // 而留在原地）。docId 是运行期身份，换路径时保留，用它重新定位。
  const docId = tab.docId;
  // 关窗 / Esc / 弹窗异常 / 平台返回未知值：一律按「取消」处理，绝不因为对话框报错丢内容
  let choice: "save" | "discard" | "cancel" = "cancel";
  try {
    choice = await askCloseUnsaved(`「${name}」有未保存的修改。`, {
      title: "关闭标签页",
      save: SAVE,
      discard: DISCARD,
      cancel: CANCEL,
    });
  } catch {
    return false;
  }
  if (choice === "cancel") return false;

  if (choice === "save") {
    try {
      await useWorkspace.getState().saveTab(filePath, { interactive: true });
    } catch {
      // 保存失败：保持打开，错误已由 store 标记在 tab 上
      return false;
    }
    const tabs = useWorkspace.getState().openTabs;
    const fresh =
      (docId ? tabs.find((t) => t.docId === docId) : undefined) ??
      tabs.find((t) => t.path === filePath);
    // 找不到 = 保存期间已被合并 / 关闭：没有内容要丢，直接放行
    if (!fresh) return true;
    if (fresh.dirty) return false;
    useWorkspace.getState().closeTab(fresh.path);
    return true;
  }

  // 丢弃：先给一次「保留副本」的机会，避免关闭即永久丢失。
  // 隐私模式下不提供这个选项：写了副本就等于违背「不把正文写到磁盘」。
  if (!draftWritesAllowed()) {
    useWorkspace.getState().closeTab(filePath);
    return true;
  }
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
      // 草稿里带上文档身份：改名后孤儿判定靠它认「同一份文档」
      docId: tab.docId,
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

/** 批量保留副本的结果：`keptPaths` 只含**实际写成功 pinned 副本**的 path */
export type KeepCopiesForCloseResult =
  | { ok: true; keptPaths: ReadonlySet<string> }
  | { ok: false };

/**
 * 批量关闭前的「保留副本」步骤（#409 §7.2）：按序为每个有未保存内容的 tab
 * **立即**写 `pinned` 副本，全部成功才返回 `ok: true`。
 *
 * 任一失败（写盘错 / 超限）返回 `{ ok: false }`：调用方必须放弃整批关闭。已写成功的
 * 副本**保留登记**（不释放 path→草稿键 / pinned 追踪）——tab 还开着，后续自动写与保存
 * 必须继续管理这份副本，否则它会变成永远清不掉的孤儿。
 * 成功关闭后由调用方把 `keptPaths` 交给 store 跳过清理，并只对**已经不在 openTabs 里**的
 * path 调用 `releaseKeptDraftRegistrations`（漂移取消时全部登记保留）。
 * 隐私模式下不写任何副本（返回 `{ ok: false }`），由调用方跳过这个选项。
 */
export async function keepCopiesForClose(paths: string[]): Promise<KeepCopiesForCloseResult> {
  if (!draftWritesAllowed()) return { ok: false };
  const keptPaths = new Set<string>();
  for (const path of paths) {
    const tab = useWorkspace.getState().openTabs.find((t) => t.path === path);
    // 干净 tab 没有内容要保，也不需要副本
    if (!tab || !tab.dirty) continue;
    const content = tab.content;
    const untitled = !!tab.isUntitled;
    // 整批提交前不释放登记：中途失败时 tab 仍打开，释放会让它的后续写换新键、
    // 旧 pinned 副本从此无法被保存 / 关闭清理（#452 评审阻塞项 2）
    const ok = await keepDraftOnClose(
      {
        path,
        isUntitled: untitled,
        title: draftTitle({ path, isUntitled: untitled }),
        content,
        docId: tab.docId,
      },
      { releaseRegistration: false },
    );
    if (!ok) return { ok: false };
    keptPaths.add(path);
  }
  return { ok: true, keptPaths };
}

/** 批量关闭确认时的冻结快照：整个窗口的 tab 顺序与各关闭 tab 的正文 / dirty 状态 */
export interface ClosingBatchSnapshot {
  paths: readonly string[];
  closing: ReadonlyMap<string, { content: string; dirty: boolean }>;
}

/**
 * 异步写副本期间窗口状态是否已经变化。
 *
 * 关闭决定必须在确认时冻结：写盘期间新开 / 关闭 / 重排 tab，或编辑 / 保存了将被关闭的
 * tab，都不能按旧决定继续关——否则会关掉未确认的新 tab，或把写副本之后的修改一起关掉。
 */
export function closingBatchDrifted(
  snapshot: ClosingBatchSnapshot,
  openTabs: ReadonlyArray<{ path: string; content: string; dirty: boolean }>,
): boolean {
  if (
    openTabs.length !== snapshot.paths.length ||
    openTabs.some((tab, i) => tab.path !== snapshot.paths[i])
  ) {
    return true;
  }
  for (const [path, expected] of snapshot.closing) {
    const tab = openTabs.find((t) => t.path === path);
    if (!tab || tab.content !== expected.content || tab.dirty !== expected.dirty) return true;
  }
  return false;
}

/** 批量关闭后 kept path 的释放计划 */
export interface KeptDraftReleasePlan {
  /** 已没有活文档，可以释放登记 */
  released: Set<string>;
  /** 仍在 openTabs 里：必须保留 path→草稿键，并提示用户 */
  stillOpen: Set<string>;
}

/**
 * 根据**关闭后的实际 openTabs** 决定哪些 kept path 可以释放登记。
 *
 * 已不在 `openTabs` 里（关闭成功，或确认时就已经被用户关掉）：没有活文档，可释放；
 * 仍打开（close no-op / 只关掉一部分）：必须保留 path→草稿键，否则它下一次自动写
 * 会换新键，这份 pinned 副本就再也无法被保存 / 关闭清理。
 */
export function planKeptDraftRelease(
  keptPaths: ReadonlySet<string>,
  openTabs: ReadonlyArray<{ path: string }>,
): KeptDraftReleasePlan {
  const open = new Set(openTabs.map((tab) => tab.path));
  const released = new Set<string>();
  const stillOpen = new Set<string>();
  for (const path of keptPaths) {
    if (open.has(path)) stillOpen.add(path);
    else released.add(path);
  }
  return { released, stillOpen };
}
