// 关闭标签页的用户决策（#409 §7.2 close-keep-draft）
//
// 关闭一个还有未保存修改的 tab 时，先让用户选「保存并关闭 / 丢弃修改 / 取消」；
// 选了丢弃再给一次「保留副本」的机会——副本以 `pinned` 落盘，TTL 清理与 32MB
// 淘汰都豁免它，下次启动能在「保留的副本」里找回。
//
// 为什么不在 store 里做：`closeTab` 是同步的纯状态操作，弹窗与会话 IO 属于 UI 层，
// 混进 store 会让所有调用方（含批量关闭、文件树删除）都被迫异步。

import { flushMarkdownPublishersForPath } from "../components/Editor/markdown-publisher";
import { useWorkspace, type OpenTab } from "../store/workspace";
import { draftTitle, draftWritesAllowed, keepDraftOnClose } from "./draft-journal";
import { askCloseUnsaved, askConfirmation, showMessage } from "./dialogs";
import { baseName } from "./path-utils";

const SAVE = "保存并关闭";
const DISCARD = "丢弃修改";
const CANCEL = "取消";

let closeDecisionDepth = 0;

/**
 * 关闭决策（单关 / 批量）的全局互斥锁。
 *
 * 批量「保留副本」是一段没有模态遮罩的异步写盘窗口：菜单与 tab 栏仍可点击。若不串行，
 * 单关对话框会在批次把 tab 关掉之后才返回，随后按旧决定执行——「保存并关闭」变成
 * 静默不保存，「丢弃 + 保留副本」会用空正文覆盖批次刚写好的副本。因此所有关闭决策
 * 共用一把计数锁：已有决策在跑时，新决策直接拒绝并可见提示；不排队，避免用户改变
 * 主意后旧决策突然执行。
 */
export function tryBeginCloseDecision(): (() => void) | null {
  if (closeDecisionDepth > 0) return null;
  closeDecisionDepth += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    closeDecisionDepth = Math.max(0, closeDecisionDepth - 1);
  };
}

/** 并发关闭被拒绝时的统一可见提示 */
export async function notifyCloseBusy(): Promise<void> {
  await showMessage("另一个关闭操作正在进行中，请稍候再试。", {
    kind: "warning",
    title: "操作进行中",
  });
}

/** 仅供测试：清空互斥计数（各流程仍必须走 finally 释放） */
export function __resetCloseDecisionLock(): void {
  closeDecisionDepth = 0;
}

/** 按运行期身份重新定位 tab：另存为会换 path，docId 不变 */
function findTab(docId: string | undefined, filePath: string): OpenTab | undefined {
  const tabs = useWorkspace.getState().openTabs;
  return (
    (docId ? tabs.find((t) => t.docId === docId) : undefined) ??
    tabs.find((t) => t.path === filePath)
  );
}

async function notifyTabGone(): Promise<void> {
  await showMessage("标签页已被其他操作关闭，本次操作未执行。", {
    kind: "warning",
    title: "标签页已关闭",
  });
}

/**
 * 关闭单个 tab；有未保存修改时走用户决策。
 *
 * 返回是否真的关掉了。任何失败（保存不成功、副本写不出来、弹窗异常）都保持 tab 打开：
 * 关掉就等于丢内容，宁可让用户重试。
 *
 * 每个 await 之后都按 docId / path 重取 tab：对话框打开期间文件树删除等流程可能已经
 * 把它关掉；此时必须可见地放弃，不能拿空的当前状态继续执行。唯一例外是 `saveTab`
 * 合并到**已打开目标**：它会写入目标并自行关闭草稿 tab，属保存成功，不提示「未执行」。
 */
export async function closeTabWithConfirm(filePath: string, expectedDocId?: string): Promise<boolean> {
  const release = tryBeginCloseDecision();
  if (!release) {
    await notifyCloseBusy();
    return false;
  }
  try {
    return await closeTabWithConfirmLocked(filePath, expectedDocId);
  } finally {
    release();
  }
}

async function closeTabWithConfirmLocked(filePath: string, expectedDocId?: string): Promise<boolean> {
  // 关闭前先 flush 该文档的待发编辑，否则「有没有未保存内容」会读旧值
  flushMarkdownPublishersForPath(filePath);
  const tab = findTab(expectedDocId, filePath);
  if (!tab) {
    await notifyTabGone();
    return false;
  }
  if (!tab.dirty) {
    useWorkspace.getState().closeTab(tab.path);
    return true;
  }

  const name = baseName(tab.path);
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

  // 对话框期间 tab 可能已被其它流程关闭：重取后再做后续决策
  const afterDialog = findTab(docId, tab.path);
  if (!afterDialog) {
    await notifyTabGone();
    return false;
  }

  if (choice === "save") {
    try {
      await useWorkspace.getState().saveTab(afterDialog.path, { interactive: true });
    } catch {
      // 保存失败：保持打开，错误已由 store 标记在 tab 上
      return false;
    }
    const fresh = findTab(docId, afterDialog.path);
    if (!fresh) {
      // 保存成功但草稿 tab 消失 = saveTab 合并到已打开目标时自行关闭了草稿 tab
      // （普通另存为只换 path，仍能按 docId 找到）；「保存前被并发关闭」已由
      // afterDialog 重取与关闭决策锁覆盖，这里按成功处理。
      // 注：文件树删除不走关闭决策锁，若恰好落在 saveTab 的 await 窗口内，这里
      // 无法与合并区分；该路径先写删除快照并已向用户提示，内容有兜底。
      return true;
    }
    if (fresh.dirty) return false;
    useWorkspace.getState().closeTab(fresh.path);
    return true;
  }

  // 丢弃：先给一次「保留副本」的机会，避免关闭即永久丢失。
  // 隐私模式下不提供这个选项：写了副本就等于违背「不把正文写到磁盘」。
  if (!draftWritesAllowed()) {
    useWorkspace.getState().closeTab(afterDialog.path);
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
  // 第二个 await 之后同样重取：确认期间 tab 可能已被关闭
  const beforeKeep = findTab(docId, afterDialog.path);
  if (!beforeKeep) {
    await notifyTabGone();
    return false;
  }
  if (keep) {
    const ok = await keepDraftOnClose({
      path: beforeKeep.path,
      isUntitled: !!beforeKeep.isUntitled,
      // 未命名 tab 的 path 是 `untitled-N`：与崩溃副本共用同一套标题口径
      title: draftTitle({ path: beforeKeep.path, isUntitled: !!beforeKeep.isUntitled }),
      // 正文取**重取后的当前 tab**：绝不用 `?? ""` 给已关闭的 tab 写空副本
      content: beforeKeep.content,
      // 草稿里带上文档身份：改名后孤儿判定靠它认「同一份文档」
      docId: beforeKeep.docId,
    });
    if (!ok) {
      await showMessage(
        "无法建立恢复副本（可能已超过恢复空间上限或写盘失败），标签页未关闭。",
        { kind: "error", title: "关闭失败" },
      );
      return false;
    }
    const afterKeep = findTab(docId, beforeKeep.path);
    if (!afterKeep) {
      // 副本已经写好；tab 被其它流程关了，不再重复关闭，但必须给出可见说明
      await showMessage("标签页已被其他操作关闭；恢复副本已保留。", {
        kind: "info",
        title: "标签页已关闭",
      });
      return true;
    }
    useWorkspace.getState().closeTab(afterKeep.path, { keepDraft: true });
    return true;
  }

  useWorkspace.getState().closeTab(beforeKeep.path);
  return true;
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
