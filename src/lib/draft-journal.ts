// 草稿日志（#365 / #378 / #409，设计 §8.1-§8.3）
//
// 目标：崩溃 / 断电 / 被 kill 之后，用户最后一次编辑的内容仍有**文件级**副本可找回。
// 职责：
//   - 每次输入后 1.2s 把 tab 内容落到 `recovery/<windowLabel>/drafts/<key>.json`；
//   - 保存成功 / 关闭 tab 立即删掉对应草稿；
//   - 正常退出写 `cleanExit: true`，放弃退出写 `false`（恢复面板据此判断，PR-5b）；
//   - #409 配额：单条草稿 10MB（按序列化后的 JSON 的 UTF-8 字节），超限跳过 + 非阻塞提示；
//     总量 32MB 饱和（配额检查淘汰后仍超限）时，停止为盘上尚无副本的新文档建副本并提示一次；
//   - 记录每次写盘结果（`ok` / `oversize` / `quota` / `error`），供退出链路区分「主动跳过」与「写盘故障」。
//
// 为什么落在文件而不是 localStorage：桌面端 localStorage 与 2MB 量级绑定，
// 一份 10MB 文档根本存不进去；文件后端还能给出「写入失败」这种可判断的结果。

import { invoke, isTauri } from "@tauri-apps/api/core";

/** 设计 §8.2：输入停止 1.2s 后落盘 */
export const DRAFT_DEBOUNCE_MS = 1_200;

/** 设计 §8.3：桌面单条草稿上限，按**序列化后的 JSON** 的 UTF-8 字节计（信封也计入） */
export const DRAFT_MAX_BYTES = 10 * 1024 * 1024;
/** 设计 §8.3：桌面临时草稿总量上限；超了只淘汰「已 handled 的 crashed 会话副本」 */
const DRAFT_TOTAL_BYTES = 32 * 1024 * 1024;
let maxDraftTotalBytes = DRAFT_TOTAL_BYTES;

/** 当前生效的总量上限（配额检查用它，测试可缩小） */
export function draftTotalBytes(): number {
  return maxDraftTotalBytes;
}

/** 单测用：缩小总量上限，避免为了越过 32MB 在测试里造几十兆正文 */
export function __setDraftTotalBytes(next: number | null): void {
  maxDraftTotalBytes = next ?? DRAFT_TOTAL_BYTES;
  // 改了上限就等于换了一套判定：与 `__setDraftMaxBytes` 对称，饱和态、盘上快照与去重历史必须重来
  quotaSaturated = false;
  onDiskDraftFiles = null;
  quotaSaturatedNotified.clear();
}

/**
 * 总量饱和态（设计 §8.3）：配额检查整轮淘汰后仍超上限（可淘汰预算 + 枚举不完整
 * 窗口的已知字节）时置 true。
 * 此时 `writeDraftNow` 只为**盘上已有副本**的 path 刷新，不再为新 path 建副本。
 */
let quotaSaturated = false;
/** 当前窗口 `drafts/` 里实际存在的文件名（配额检查枚举时同步；null = 未知，按无副本处理） */
let onDiskDraftFiles: Set<string> | null = null;
/** 饱和提示按 path 只出一次；与单条超限提示（`oversizeNotified`）各自独立去重 */
const quotaSaturatedNotified = new Set<string>();

/**
 * 配额检查结果同步（`session-recovery.enforceDraftQuota` 调用）：
 * 饱和态 + 当前窗口盘上现有副本文件名。回到上限内时顺带重新武装饱和提示——
 * 下次再饱和要重新告诉用户。
 *
 * 饱和只在配额检查点解除（启动 / 失焦 / 退出 flush）：保存或关闭 tab 清掉副本后，
 * 最迟等到下一次检查才恢复新增——期间对无副本新文档的拦截是刻意的（总量未复核）。
 *
 * `incomplete`：首轮有窗口目录列不出来，其字节**完全未知**（二轮扣掉的已知字节不进
 * 这个参数——它们仍计入 `saturated` 判据）。未知字节不能用来**解除**已饱和态：
 * fail-open 只体现在从未饱和过的进程上（不知道就别声称超额）。
 */
export function syncDraftQuotaState(next: {
  saturated: boolean;
  draftFiles: Set<string> | null;
  incomplete?: boolean;
}): void {
  quotaSaturated = next.incomplete ? quotaSaturated || next.saturated : next.saturated;
  onDiskDraftFiles = next.draftFiles;
  if (!quotaSaturated) quotaSaturatedNotified.clear();
}

/** 单测用：当前是否处于总量饱和态 */
export function __draftQuotaSaturated(): boolean {
  return quotaSaturated;
}

/** 提示文案用的是设计口径（10MB），故意不跟随 `__setDraftMaxBytes` 的测试注入 */
const DRAFT_MAX_MB = DRAFT_MAX_BYTES / (1024 * 1024);

/**
 * 一次写盘的结果。
 *
 * `oversize` / `quota` 是「主动跳过」，与 IO 失败必须分开：把它们算成写盘故障会让
 * `journalHealth` 误降，其它明明有副本的文档在退出确认里也会被说成「永久丢失」。
 */
type DraftWriteOutcome = "ok" | "oversize" | "quota" | "error" | "privacy";
export const lastDraftWriteOutcome = new Map<string, DraftWriteOutcome>();

/**
 * 隐私模式（#409 §8.7「不把正文写到磁盘」）：为 false 时草稿通道完全关闭。
 *
 * 关闭时**不产生任何正文文件**：防抖写被取消、`writeDraftNow` 直接返回 false
 * （outcome 记 `privacy`，退出确认据此如实提示「没有恢复副本」）。设置层在切换时
 * 还会清掉当前窗口已有的副本（见 `purgeWindowDrafts`）。
 */
let draftWritesEnabled = true;

export function setDraftWritesEnabled(enabled: boolean): void {
  draftWritesEnabled = enabled;
  if (!enabled) cancelPendingDrafts();
}

export function draftWritesAllowed(): boolean {
  return draftWritesEnabled;
}

/**
 * 隐私清理后丢掉所有按 path 的登记：文件已删、盘上快照也已过期；
 * 留着会让重新开启草稿通道后的第一次写沿用旧键 / 旧 pinned 标记。
 */
export function clearOnDiskDraftSnapshot(): void {
  onDiskDraftFiles = null;
  draftKeys.clear();
  pinnedPaths.clear();
  pinnedChecked.clear();
  journaled.clear();
  lastDraftWriteOk.clear();
  lastDraftWriteOutcome.clear();
  adoptedSources.clear();
}

/**
 * 隐私清理后，只忘掉**确实已删除**的副本对应的按 path 登记。
 *
 * 删除失败的路径必须保留登记（`journaled` / `draftKeys`），保存成功或下次清理才能
 * 继续把残留正文删掉；但已删成功的不清，退出确认会凭一条历史 `true` 放行。
 */
export function forgetDeletedDraftFiles(deletedFileNames: ReadonlySet<string>): void {
  for (const [tabPath, key] of [...draftKeys.entries()]) {
    if (!deletedFileNames.has(`${key}.json`)) continue;
    forgetDraftPathState(tabPath);
    adoptedSources.delete(tabPath);
  }
  // 快照里同步移除已删文件名：中止清理时不会按过期快照把已删副本当成还在，
  // 也不会把仍存在的副本一起置为「未知」而让饱和门禁误拦。
  for (const name of deletedFileNames) onDiskDraftFiles?.delete(name);
}

/**
 * draftId(tabPath) → 盘上是否存在可信副本（退出确认据此判断「有没有副本」）。
 *
 * 写入点：`writeDraftNow` 写成功即 true；`flushAllDrafts` 再按本次结果覆盖
 * （超限但旧副本仍在时保持 true，见 `keepsOldCopy`）。
 * 清理点：`clearDraft` 真的删掉副本后 delete —— 否则一条历史 `true` 会让
 * `countDraftlessTabs()` 把「副本已不存在」的 tab 误判成有副本、放行退出。
 */
export const lastDraftWriteOk = new Map<string, boolean>();

let maxDraftBytes = DRAFT_MAX_BYTES;
/** 超限提示按 path 只出一次；重新写成功后清掉，文档再次变大时才会再提示 */
const oversizeNotified = new Set<string>();

const defaultNotify = (text: string): void => {
  void import("../store/ui").then(({ useUI }) => useUI.getState().showNotice(text));
};
let notify = defaultNotify;

/** 单测用：替换非阻塞提示通道（默认转发到全局提示条） */
export function __setNoticeSink(next: ((text: string) => void) | null): void {
  notify = next ?? defaultNotify;
}

/** 单测用：缩小上限，便于用小字符串覆盖多字节 / 信封 / 边界 */
export function __setDraftMaxBytes(next: number | null): void {
  maxDraftBytes = next ?? DRAFT_MAX_BYTES;
  // 改了上限就等于换了一套判定：提示去重必须重新武装，避免用例之间互相污染
  oversizeNotified.clear();
}

/**
 * 草稿在恢复面板里的标题：未命名 tab 用「未命名 N」（与标签栏同一口径），
 * 否则取文件名。所有写盘路径（防抖 / flush / 关闭保留）共用，避免同一份内容
 * 在不同来源的副本里显示成 `untitled-1`。
 */
export function draftTitle(tab: { path: string; isUntitled: boolean }): string {
  if (tab.isUntitled) {
    const n = /(\d+)$/.exec(tab.path)?.[1];
    return n ? `未命名 ${n}` : "未命名";
  }
  return tab.path.split(/[\\/]/).pop() ?? tab.path;
}

export interface DraftFile {
  version: 1;
  draftId: string;
  sessionId: string;
  tabPath: string;
  /**
   * 文档身份（`OpenTab.docId`）。
   *
   * 站内改名只改 path、保留 docId，而草稿文件名仍按 path 生成：孤儿判定若只按
   * `tabPath` 认人，改名后的旧路径草稿会被当成「tab 已关闭」的残留删掉。写入时带上
   * docId，读侧据此把「同一份文档的两个路径」认成同一个人。
   */
  docId?: string;
  isUntitled: boolean;
  title: string;
  content: string;
  pinned: boolean;
  updatedAt: number;
}

/** 路径 → 文件名（含 `/` `\` 的路径不能直接当文件名；base64url 可逆且无分隔符） */
export function draftFileKey(tabPath: string): string {
  const b64 = btoa(unescape(encodeURIComponent(tabPath)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  return b64;
}

function newId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/** 未初始化前先落到 `main`；`ensureWindowLabel()` 会在首次 IO 前替换成真实窗口 label */
let windowLabel = "main";
let labelReady: Promise<void> | null = null;
let sessionId = newId();
/** 本次运行开始时间：会话标记里记它，归档文件名才能稳定指向「哪一次运行」 */
const sessionStartedAt = Date.now();

/**
 * 首次写盘前把窗口 label 换成真实的（`getCurrentWindow().label`）。
 *
 * 多窗口是真实功能（`newWindow.ts` 用 `WebviewWindow` 建 `inkling-<ts>-<rand>`），
 * 若所有窗口都写 `recovery/main/`，窗口 B 正常退出会用 `cleanExit:true` 覆盖 A 的
 * `false`，下次启动就看不到 A 的草稿。
 */
export async function ensureWindowLabel(): Promise<void> {
  labelReady ??= (async () => {
    if (!isTauri()) return;
    try {
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      const label = getCurrentWindow().label;
      if (label) windowLabel = label;
    } catch {
      // 拿不到窗口对象（E2E / 浏览器前缀）：沿用 main
    }
  })();
  return labelReady;
}

/** 会话内「tabPath → 草稿是否已落盘」的记账（只用于判断要不要清理） */
const journaled = new Set<string>();
const timers = new Map<string, number>();

/**
 * 单测注入点：默认走 Tauri IPC，测试里可以替换成内存实现。
 *
 * 本模块只负责写 / 清；`readFile` 仅用于判断「盘上这份是不是用户显式保留的副本」
 * （pinned），不承担恢复面板的草稿读取——那由 `session-recovery` 的
 * `defaultIo.readTextFile` 走 `read_recovery_file`（12MB + 恢复区守卫）。
 */
export interface JournalIo {
  writeTextFile(
    path: string,
    content: string,
    options?: { createParents?: boolean; durability?: "sync" | "none" },
  ): Promise<void>;
  appDataDir(): Promise<string>;
  removeFile(path: string): Promise<void>;
  /**
   * 读回草稿（只为判断 `pinned`：清理时不能误删用户显式保留的副本）。
   *
   * 可选：只有测试会替换 IO，未提供时按「没有 pinned 标记」处理（生产实现一定有）。
   */
  readFile?(path: string): Promise<string>;
}

const defaultIo: JournalIo = {
  async writeTextFile(path, content, options) {
    // 走恢复区专用通道（`write_recovery_file`）：它固定 createParents、不需要 expected，
    // 与文档保存的 `write_text_file` 契约分开，避免误用到「可能被外部程序改写」的路径上
    const { writeRecoveryFile } = await import("./fs");
    await writeRecoveryFile(path, content, options?.durability === "sync" ? "sync" : "none");
  },
  async appDataDir() {
    // #404：与应用数据根同源（便携模式下去掉 `@tauri-apps/api/path` 的系统目录假设）
    const { appDataRoot } = await import("./appDataRoot");
    return appDataRoot();
  },
  async removeFile(path) {
    // 命令名必须与 Rust 注册表 / `fs.deletePath` 一致（`delete_path`）；
    // 写错只会静默失败，草稿永远删不掉
    await invoke("delete_path", { path });
  },
  async readFile(path) {
    const { readRecoveryFile } = await import("./fs");
    return readRecoveryFile(path);
  },
};

/** 本次会话里被显式保留（pinned）的 path：普通写盘不得把它降级回 false */
const pinnedPaths = new Set<string>();
/** 已经读过盘上 pinned 标记的 path（每个会话只多付一次读） */
const pinnedChecked = new Set<string>();

let io: JournalIo = defaultIo;

/** 单测用：替换 IO 并重置会话状态 */
export function __setJournalIo(next: JournalIo | null): void {
  io = next ?? defaultIo;
  journaled.clear();
  lastDraftWriteOutcome.clear();
  lastDraftWriteOk.clear();
  oversizeNotified.clear();
  pinnedPaths.clear();
  pinnedChecked.clear();
  writeChains.clear();
  draftKeys.clear();
  adoptedSources.clear();
  quotaSaturated = false;
  onDiskDraftFiles = null;
  quotaSaturatedNotified.clear();
  for (const timer of timers.values()) window.clearTimeout(timer);
  timers.clear();
}

/** 单测用：重置 session / 窗口 label（生产走 `ensureWindowLabel`） */
export function __resetSession(windowLabelOverride?: string): void {
  windowLabel = windowLabelOverride ?? "main";
  labelReady = windowLabelOverride ? Promise.resolve() : null;
  sessionId = newId();
  // 隐私模式是设置层投射到本模块的运行期状态：测试重置会话时一并恢复默认
  draftWritesEnabled = true;
}

export function currentSessionId(): string {
  return sessionId;
}

/** 本次运行的开始时间（会话标记里记它，归档文件名 `crashed-<startedAt>` 用） */
export function currentSessionStartedAt(): number {
  return sessionStartedAt;
}

export function currentWindowLabel(): string {
  return windowLabel;
}

async function recoveryDir(): Promise<string> {
  await ensureWindowLabel();
  const base = await io.appDataDir();
  const sep = base.includes("\\") ? "\\" : "/";
  return `${base.replace(/[\\/]+$/, "")}${sep}recovery${sep}${windowLabel}`;
}

function draftFilePath(dir: string, key: string): string {
  const sep = dir.includes("\\") ? "\\" : "/";
  return `${dir}${sep}drafts${sep}${key}.json`;
}

/** 在已含 `drafts` 的目录里拼文件名（`draftFilePath` 会再加一层 `drafts`，不能混用） */
function draftFileIn(draftsDir: string, key: string): string {
  const sep = draftsDir.includes("\\") ? "\\" : "/";
  return `${draftsDir}${sep}${key}.json`;
}

/** 指定窗口 label 的 `drafts/` 目录（跨 label 收编副本用） */
async function draftsDirFor(label: string): Promise<string> {
  const base = await io.appDataDir();
  const sep = base.includes("\\") ? "\\" : "/";
  return `${base.replace(/[\\/]+$/, "")}${sep}recovery${sep}${label}${sep}drafts`;
}

/** 收编失败时记下源 label：后续 force 清理再试一次，避免副本永远留在别人目录里 */
const adoptedSources = new Map<string, { label: string; draftId: string }>();

async function deleteAdoptedSource(tabPath: string): Promise<void> {
  const src = adoptedSources.get(tabPath);
  if (!src) return;
  adoptedSources.delete(tabPath);
  try {
    await io.removeFile(draftFileIn(await draftsDirFor(src.label), src.draftId));
  } catch {
    // 删不掉就留着：下次启动仍会提示，不会静默丢内容
  }
}

/**
 * 本次会话里 tabPath → 草稿文件名键。
 *
 * 未命名 tab 的 path（`untitled-N`）会被**复用**：若文件名仍由 path 决定，新文档的
 * 自动草稿会覆盖用户关闭时保留的那份副本，并且继承它的 `pinned`。因此未命名的键
 * 带一段随机后缀，与 path 解耦；有路径的文档仍用 `draftFileKey(path)`（跨会话稳定，
 * 才能继续沿用盘上的 pinned 标记）。
 */
const draftKeys = new Map<string, string>();

function newDraftKey(tab: { path: string; isUntitled: boolean }): string {
  const base = draftFileKey(tab.path);
  if (!tab.isUntitled) {
    draftKeys.set(tab.path, base);
    return base;
  }
  const key = `${base}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  draftKeys.set(tab.path, key);
  return key;
}

function draftKeyOf(tabPath: string): string {
  return draftKeys.get(tabPath) ?? draftFileKey(tabPath);
}

/**
 * 排一次草稿落盘（1.2s 防抖，按 tabPath 独立）。
 *
 * 没写成功**不抛**：草稿是尽力而为的最后一道防线，不能因为它失败就打断编辑。
 */
export function scheduleDraft(tab: {
  path: string;
  isUntitled: boolean;
  title?: string;
  content: string;
  docId?: string;
}): void {
  // 隐私模式：不排任何写盘任务
  if (!isTauri() || !draftWritesEnabled) return;
  const key = tab.path;
  const existing = timers.get(key);
  if (existing !== undefined) window.clearTimeout(existing);
  const timer = window.setTimeout(() => {
    timers.delete(key);
    void writeDraftNow(tab).catch(() => undefined);
  }, DRAFT_DEBOUNCE_MS);
  timers.set(key, timer);
}

/**
 * 同一 path 的草稿写必须串行：1.2s 防抖写可能已在途，而关闭时的 pinned 写若并发执行，
 * 完成顺序可能反过来，把盘上那份覆盖回 `pinned:false` + 旧正文（副本就丢了）。
 * `clearDraft` 也进同一条链，避免「删除之后在途写把副本复活」。
 */
const writeChains = new Map<string, Promise<unknown>>();

function enqueueDraftWrite<T>(tabPath: string, task: () => Promise<T>): Promise<T> {
  const prev = writeChains.get(tabPath);
  // 前一次失败也要继续（失败语义由任务自己的返回值表达）
  const run = prev ? prev.then(task, task) : task();
  const tracked = run.catch(() => undefined);
  writeChains.set(tabPath, tracked);
  // 落定后从表里移除：`drainDraftWrites` 靠「表里没有未完成的链」判断在途写已清空。
  // 若期间又有新任务入链，表里已经是新 promise，这里不能误删。
  void tracked.then(() => {
    if (writeChains.get(tabPath) === tracked) writeChains.delete(tabPath);
  });
  return run;
}

/**
 * 等所有已排队的草稿写落定（隐私清理前调用）。
 *
 * `setDraftWritesEnabled(false)` 只取消了防抖定时器；已经越过隐私守卫、正卡在
 * 路径解析 / IO 上的写仍会继续落盘。清理方必须先等它们全部结束再删文件，
 * 否则刚清掉的正文会被这些写重新写回。等待期间新排入的任务也一并等。
 */
export async function drainDraftWrites(): Promise<void> {
  while (writeChains.size > 0) {
    await Promise.all([...writeChains.values()]);
  }
}

/**
 * 隐私清理当前正在删除的那份正文（按文件路径精确匹配）。
 *
 * 删除与写入是两条异步链：检查「隐私已关闭」与 `deletePath` 完成之间，用户可能
 * 重新打开草稿通道并写出**同名**副本。写盘前等这次删除落定，新内容就一定落在
 * 删除之后（同名文件被重建），不会被清理顺手带走。只拦同一路径的写：其它文档的
 * 写不会被无关删除拖住（同路径的退出 flush 本来就应该排在删除之后）。
 */
let draftDeletionTarget: string | null = null;
let draftDeletionDone: Promise<void> = Promise.resolve();

/** 隐私清理用：登记一次正文删除；同路径写盘在落笔前会等它结束 */
export function trackDraftDeletion<T>(filePath: string, run: () => Promise<T>): Promise<T> {
  // 屏障必须在启动删除**之前**挂上：删除函数内部可能同步触发的写也要看到它
  let release!: () => void;
  draftDeletionTarget = filePath;
  draftDeletionDone = new Promise<void>((resolve) => {
    release = resolve;
  });
  const finish = () => {
    if (draftDeletionTarget === filePath) draftDeletionTarget = null;
    release();
  };
  let task: Promise<T>;
  try {
    task = run();
  } catch (err) {
    finish();
    throw err;
  }
  void task.then(finish, finish);
  return task;
}

/** 写盘前等待同名文件的隐私删除；等待后调用方必须重新检查 `draftWritesEnabled` */
async function waitForDraftDeletion(filePath: string): Promise<void> {
  if (draftDeletionTarget === filePath) await draftDeletionDone;
}

/** 立即写一份草稿（退出前的 flush 与测试用这条） */
export function writeDraftNow(
  tab: { path: string; isUntitled: boolean; title?: string; content: string; docId?: string },
  options: { durability?: "sync" | "none"; pinned?: boolean } = {},
): Promise<boolean> {
  return enqueueDraftWrite(tab.path, () => writeDraftNowUnlocked(tab, options));
}

async function writeDraftNowUnlocked(
  tab: { path: string; isUntitled: boolean; title?: string; content: string; docId?: string },
  options: { durability?: "sync" | "none"; pinned?: boolean },
): Promise<boolean> {
  if (!isTauri()) return false;
  // 隐私模式：正文一律不落盘；返回 false 是事实（没有副本），退出确认据此提示
  if (!draftWritesEnabled) return rejectPrivacy(tab.path);
  // 快路径：UTF-8 字节数恒 ≥ UTF-16 字符数，字符数已经超上限就不必真的序列化
  // （否则一份几十 MB 的文档会先被 JSON.stringify 再拒绝，白吃一份内存）
  if (tab.content.length > maxDraftBytes) return rejectOversize(tab.path);
  try {
    // `draftFileKey` 用 `encodeURIComponent`：孤立代理项等非法路径会抛 URIError。
    // 放进 try 内，让这种路径只表现为「这条草稿没写成」，而不是让 flushAllDrafts 整体 reject。
    const knownKey = draftKeys.get(tab.path);
    const key = knownKey ?? newDraftKey(tab);
    const now = Date.now();
    // 盘上那份若是用户显式保留的副本，普通写盘不能把它降级回 pinned:false——
    // 否则一次 1.2s 防抖写就会让它重新受 TTL / 32MB 淘汰支配。每个会话每条 path 只读一次。
    // 未命名 tab 复用 path 时拿到的是**新键**（knownKey 为空），绝不能沿用别人的 pinned；
    // 有路径的文档键跨会话稳定，重启后仍要沿用。
    let pinned = options.pinned ?? pinnedPaths.has(tab.path);
    if (!pinned && !pinnedChecked.has(tab.path) && (knownKey !== undefined || !tab.isUntitled)) {
      const found = await isDraftPinned(key);
      if (found === true) {
        pinned = true;
        pinnedPaths.add(tab.path);
        pinnedChecked.add(tab.path);
      } else if (found === false) {
        pinnedChecked.add(tab.path);
      }
      // found === null（这次没读到）：不入「已检查」，下一次写还要再确认
    }
    const draft: DraftFile = {
      version: 1,
      draftId: key,
      sessionId,
      tabPath: tab.path,
      // 改名后 path 会变、docId 不变：孤儿判定靠它把两条路径认成同一份文档
      ...(tab.docId ? { docId: tab.docId } : {}),
      isUntitled: tab.isUntitled,
      title: tab.title ?? draftTitle(tab),
      content: tab.content,
      // #409 §7.2：关闭时显式保留的副本要打上 pinned —— TTL 清理与 32MB 淘汰都豁免它
      pinned,
      updatedAt: now,
    };
    const payload = JSON.stringify(draft);
    // 设计 §8.3 的 10MB 按**序列化后的 JSON** 计：信封（tabPath / title / 时间戳）
    // 与被转义的字符都算在内。只量 content 会放过「正文刚好 10MB + 信封」的文件，
    // 而那种文件正好会被 12MB 的恢复区读取上限兜住、但已经超出配额承诺
    if (utf8Bytes(payload) > maxDraftBytes) return rejectOversize(tab.path);
    // 设计 §8.3：总量饱和后不再为盘上尚无副本的新 path 建副本（刷新已有副本不受影响）。
    // `journaled` 只记本次会话写成功过的；跨会话遗留的副本由配额检查同步的盘上文件名兜住。
    if (quotaSaturated && !journaled.has(tab.path) && !onDiskDraftFiles?.has(`${key}.json`)) {
      return rejectQuotaSaturated(tab.path);
    }
    const dir = await recoveryDir();
    const filePath = draftFilePath(dir, key);
    // 隐私清理可能正在删除同名副本：等这次删除落定再写；等待期间开关可能又打开，
    // 落笔前必须复核，否则会违背「隐私开启后不产生正文副本」。
    await waitForDraftDeletion(filePath);
    if (!draftWritesEnabled) return rejectPrivacy(tab.path);
    // 等待期间清理可能已忘掉这条 path 的键（删的是同名旧副本）：写盘前重新登记，
    // 否则未命名 tab 的随机键丢失，之后保存 / 关闭清不到这份刚写下的副本。
    draftKeys.set(tab.path, key);
    await io.writeTextFile(filePath, payload, {
      createParents: true,
      // 草稿要能扛住「进程被杀」；掉电由退出时的 Sync flush 兜底（§7.3）
      durability: options.durability ?? "none",
    });
    journaled.add(tab.path);
    lastDraftWriteOutcome.set(tab.path, "ok");
    lastDraftWriteOk.set(tab.path, true);
    // 重新写成功 = 副本恢复更新：下次再超限要重新提示，否则用户会以为副本还在写
    oversizeNotified.delete(tab.path);
    return true;
  } catch {
    lastDraftWriteOutcome.set(tab.path, "error");
    return false;
  }
}

/** 序列化后 JSON 的 UTF-8 字节数（多字节字符按真实字节算，不按字符数） */
function utf8Bytes(text: string): number {
  return new TextEncoder().encode(text).length;
}

/** 隐私模式：正文一律不落盘；返回 false 是事实（没有副本），退出确认据此提示 */
function rejectPrivacy(tabPath: string): false {
  lastDraftWriteOutcome.set(tabPath, "privacy");
  lastDraftWriteOk.set(tabPath, false);
  return false;
}

/**
 * 单条超限：不写盘、只提示一次。
 *
 * 不删已有草稿：文档变大前写下的那份副本仍是用户唯一可找回的内容，
 * 删掉就把「副本偏旧」变成「完全没有副本」。
 */
function rejectOversize(tabPath: string): false {
  lastDraftWriteOutcome.set(tabPath, "oversize");
  if (!oversizeNotified.has(tabPath)) {
    oversizeNotified.add(tabPath);
    notify(`该文档超过 ${DRAFT_MAX_MB} MB，未建立崩溃恢复副本`);
  }
  return false;
}

/**
 * 总量饱和：不为尚无副本的新文档建副本、只提示一次。
 *
 * 与单条超限分开一个 outcome：两者都是「主动跳过」、都不算写盘故障，
 * 但文案与去重历史各自独立（这篇文档可能只是总量满，并非超 10MB）。
 */
function rejectQuotaSaturated(tabPath: string): false {
  lastDraftWriteOutcome.set(tabPath, "quota");
  if (!quotaSaturatedNotified.has(tabPath)) {
    quotaSaturatedNotified.add(tabPath);
    notify("已达恢复副本上限，最新文档未建立副本");
  }
  return false;
}

/**
 * 盘上这份草稿是否被用户显式保留（pinned）。
 *
 * 三态：`true` / `false` / `null`（读不出来）。调用方必须区分「确认没写过」与
 * 「这次没读到」——后者不能当成「没有副本」，否则一次瞬时 IO 失败就能把
 * pinned 副本降级或删掉。
 */
async function isDraftPinned(key: string): Promise<boolean | null> {
  if (!io.readFile) return null;
  try {
    const dir = await recoveryDir();
    const raw = await io.readFile(draftFilePath(dir, key));
    const parsed = JSON.parse(raw) as { pinned?: unknown };
    return parsed?.pinned === true;
  } catch {
    return null;
  }
}

/**
 * 忘掉某 path 在本会话的全部按 path 记账（草稿文件本体是否保留由调用方决定）。
 *
 * 关闭态释放与隐私清理共用同一份清单：只清一部分会让退出确认凭 `lastDraftWriteOk`
 * 的残留 true 把「副本已不存在」的新文档误判成有副本；`journaled` 残留则会让复用的
 * `untitled-N` 绕过总量饱和门禁（#452 复审阻塞项 1）。
 */
function forgetDraftPathState(tabPath: string): void {
  draftKeys.delete(tabPath);
  pinnedPaths.delete(tabPath);
  pinnedChecked.delete(tabPath);
  journaled.delete(tabPath);
  lastDraftWriteOk.delete(tabPath);
  lastDraftWriteOutcome.delete(tabPath);
  oversizeNotified.delete(tabPath);
  quotaSaturatedNotified.delete(tabPath);
}

/**
 * 删掉对应草稿（保存成功 / 关闭 tab / 重载磁盘 / 正常退出）。
 *
 * `force`：内容已经安全落盘（保存成功），副本确实没有价值了，pinned 也一并清。
 * 不传时 **pinned 副本会被跳过**——它是用户关闭时明确要求保留的内容，
 * 「正常退出清掉已保存 tab 的草稿」不能顺手把别人要留的副本删了。
 */
export function clearDraft(
  tabPath: string,
  options: { force?: boolean; releaseOnKeep?: boolean } = {},
): Promise<void> {
  // 取消防抖必须在入链之前同步做：链忙时若把取消推迟到任务内，已排队的定时器
  // 可能先到点，把写排到删除之后，被丢弃的副本会重新出现在盘上。
  const timer = timers.get(tabPath);
  if (timer !== undefined) {
    window.clearTimeout(timer);
    timers.delete(tabPath);
  }
  // 与写盘同一个链：删完再让在途写执行会把副本复活
  return enqueueDraftWrite(tabPath, () => clearDraftUnlocked(tabPath, options));
}

async function clearDraftUnlocked(
  tabPath: string,
  options: { force?: boolean; releaseOnKeep?: boolean },
): Promise<void> {
  if (!isTauri()) return;
  const timer = timers.get(tabPath);
  if (timer !== undefined) {
    window.clearTimeout(timer);
    timers.delete(tabPath);
  }
  const key = draftKeyOf(tabPath);
  if (
    !options.force &&
    (pinnedPaths.has(tabPath) ||
      (!pinnedChecked.has(tabPath) && (await isDraftPinned(key)) === true))
  ) {
    // 保留副本只有「保存成功」或用户在恢复面板显式丢弃才能清
    if (options.releaseOnKeep) {
      // 关闭后这个 path 会被新文档复用（`untitled-N` 按第一个空闲编号）：per-path
      // 登记若跟着留下，新文档会拿到旧键与残留的 pinned 标记，直接覆写这份副本。
      // 文件本体保留，只释放内存登记。
      forgetDraftPathState(tabPath);
      // 源 label 的收编记录也要清：否则新文档将来的 force 清理会删掉别人的保留副本
      adoptedSources.delete(tabPath);
    }
    return;
  }
  if (options.force) {
    // force = 内容已安全落盘：提示历史无条件重置。删除失败时盘上可能还残留一份旧副本，
    // 但那是「上次保留副本」的文件，不能让它的存在压住同一文档再次超限的提示。
    oversizeNotified.delete(tabPath);
    quotaSaturatedNotified.delete(tabPath);
  }
  if (!journaled.has(tabPath)) {
    // 从未写成功过：没有副本可删。非 force 时清掉提示历史后直接返回；
    // force 继续按固定键尝试删除上次「保留副本」留下的 pinned 文件（删不掉自然吞掉）。
    if (!options.force) {
      oversizeNotified.delete(tabPath);
      quotaSaturatedNotified.delete(tabPath);
      return;
    }
  }
  try {
    const dir = await recoveryDir();
    await io.removeFile(draftFilePath(dir, key));
    // 只有真的删成功才清记账：否则后续 clearDraft 会直接 return，永远不再重试
    journaled.delete(tabPath);
    // 副本已不存在：写盘成功表必须同步清掉，否则退出确认会凭一条历史 true 放行
    lastDraftWriteOk.delete(tabPath);
    // 盘上副本快照同步移除：否则饱和门禁会凭过期快照把「副本已删的文档」当成已有副本放行
    onDiskDraftFiles?.delete(`${key}.json`);
    // 这份文档的副本已删：路径可以被新文档复用，新文档要拿新键
    draftKeys.delete(tabPath);
    // 副本确实删掉了才重置提示历史：删失败时盘上还留着旧副本，不能假装「没有副本」
    oversizeNotified.delete(tabPath);
    quotaSaturatedNotified.delete(tabPath);
    // 副本真的没了：pinned 追踪同步清掉，重开同一路径时按「没有保留副本」处理
    pinnedPaths.delete(tabPath);
    pinnedChecked.delete(tabPath);
    await deleteAdoptedSource(tabPath);
  } catch {
    // 删不掉就留着：启动时的清理器（PR-5b）会按 TTL 处理
  }
}

/**
 * 让某个 tabPath 接手一份已存在的草稿文件（恢复流程用）。
 *
 * 未命名 tab 的草稿键带随机后缀、不随 path 走：恢复出的 tab 若拿不到来源 `draftId`，
 * 它第一次编辑就会写成**另一个新文件**，而保存成功时的 `clearDraft(force)` 只删得掉
 * 新文件——原保留副本会永远留在盘上（pinned 豁免 TTL / 配额，每次启动都提示）。
 * 绑定后：编辑写回同一文件，保存成功能把这份副本一并清掉。
 */
export async function adoptDraft(
  tabPath: string,
  draftId: string,
  options: { pinned?: boolean; windowLabel?: string } = {},
): Promise<void> {
  if (!draftId) return;
  await ensureWindowLabel();
  // 隐私模式：正文一律不落盘。跨窗口副本不得收编（复制 / 删除源文件都是正文文件操作，
  // 同样违背承诺）；也不得把本窗口登记成「盘上有副本」——恢复出来的 tab 没有可信副本，
  // 退出确认必须如实提示。只绑定键，不声称任何盘上副本（源文件保持原样）。
  if (!draftWritesEnabled) {
    draftKeys.set(tabPath, draftId);
    pinnedChecked.delete(tabPath);
    pinnedPaths.delete(tabPath);
    journaled.delete(tabPath);
    lastDraftWriteOk.set(tabPath, false);
    return;
  }
  draftKeys.set(tabPath, draftId);
  pinnedChecked.delete(tabPath);
  // 盘上确实有这份副本：必须登记，否则恢复后**不编辑直接保存**时
  // `clearDraft(force)` 会以「本会话没写过」为由早退，副本永远留在盘上
  journaled.add(tabPath);
  lastDraftWriteOk.set(tabPath, true);
  if (options.pinned) pinnedPaths.add(tabPath);
  else pinnedPaths.delete(tabPath);

  // 其它窗口 label 的副本：收编到当前 label（同键），再删源文件。
  // 否则后续写入 / force 清理都只作用于当前目录，源副本永远清不掉、每次启动都提示。
  const label = options.windowLabel;
  if (!label || label === windowLabel) return;
  // 收编也是一次正文复制：进同一条写链，隐私清理的 drain 才能等到它；
  // 排队期间隐私开关可能被打开，轮到本任务时再确认一次，不能再产生副本。
  await enqueueDraftWrite(tabPath, async () => {
    if (!draftWritesEnabled) {
      journaled.delete(tabPath);
      lastDraftWriteOk.set(tabPath, false);
      pinnedPaths.delete(tabPath);
      return;
    }
    const srcFile = draftFileIn(await draftsDirFor(label), draftId);
    const dstFile = draftFilePath(await recoveryDir(), draftId);
    // 隐私清理可能正在删除目标路径：等这次删除落定再复制；等待期间开关可能又打开
    await waitForDraftDeletion(dstFile);
    if (!draftWritesEnabled) {
      journaled.delete(tabPath);
      lastDraftWriteOk.set(tabPath, false);
      pinnedPaths.delete(tabPath);
      return;
    }
    // 等待期间清理可能已忘掉这条 path 的登记：复制前重新登记，避免新副本无法被清理
    draftKeys.set(tabPath, draftId);
    journaled.add(tabPath);
    lastDraftWriteOk.set(tabPath, true);
    if (options.pinned) pinnedPaths.add(tabPath);
    try {
      if (io.readFile) {
        const raw = await io.readFile(srcFile);
        await io.writeTextFile(dstFile, raw, { createParents: true, durability: "none" });
        // 复制期间开关可能被打开：源文件是此刻唯一的既有副本，不能再删；
        // 刚复制到当前窗口的副本由随后 drain 的隐私清理删掉。
        if (!draftWritesEnabled) return;
      }
      await io.removeFile(srcFile);
    } catch {
      // 收编失败不影响恢复本身：源文件仍在，后续 force 清理会再试（见 clearDraftUnlocked）
      adoptedSources.set(tabPath, { label, draftId });
    }
  });
}

/**
 * 释放「保留副本后关闭」的 path→草稿键 / pinned 内存登记。
 *
 * 单关写完副本、tab 立即关闭，可以立刻释放；批量关闭后只对**已不在 openTabs 里**的
 * path 释放（仍打开的 tab 必须保留登记，否则后续自动写会换新键，副本失联）。
 */
async function releaseKeptDraftRegistration(tabPath: string): Promise<void> {
  // 取消防抖必须在入链之前同步做（与 `clearDraft` 同口径）：链忙时若把取消推迟，
  // 已排队的定时器可能先到点，给已关闭的 `untitled-N` 写出非 pinned 孤儿草稿
  const timer = timers.get(tabPath);
  if (timer !== undefined) {
    window.clearTimeout(timer);
    timers.delete(tabPath);
  }
  // 与写盘同一条链：在途 / 已排队的写先落定，再清登记；否则写完成后的
  // `journaled.add` / `lastDraftWriteOk.set(true)` 会在释放之后把 stale 状态加回来
  await enqueueDraftWrite(tabPath, async () => {
    forgetDraftPathState(tabPath);
    // 新 pinned 副本已经写下：源 label 里那份（若没收编成功）已被取代，删掉避免双份
    await deleteAdoptedSource(tabPath);
  });
}

/** 批量「保留副本」关闭后，只对**已不在 `openTabs` 里**的 path 释放登记（见 `releaseKeptDraftRegistration`） */
export function releaseKeptDraftRegistrations(paths: Iterable<string>): void {
  for (const tabPath of paths) void releaseKeptDraftRegistration(tabPath);
}

/**
 * 关闭标签页但保留副本（#409 §7.2 `close-keep-draft`）。
 *
 * 顺序：先取消该 path 的防抖写（否则 1.2s 后一次普通写会把 `pinned` 覆盖回 false），
 * 再**同步落盘**并打上 `pinned`。返回是否真的写成功——失败时调用方不能关 tab，
 * 不能承诺一个没落盘的副本。
 *
 * `releaseRegistration`：默认 true（单关语义）。批量关闭传 false：写成功也先保留
 * path→草稿键 / pinned 登记；等整批关闭成功、且该 path 确实不在 `openTabs` 里之后，
 * 才由调用方对它调 `releaseKeptDraftRegistrations`（仍打开的不得释放）。
 */
export async function keepDraftOnClose(
  tab: {
    path: string;
    isUntitled: boolean;
    title?: string;
    content: string;
    docId?: string;
  },
  options: { releaseRegistration?: boolean } = {},
): Promise<boolean> {
  // 浏览器 / 预览环境没有文件型草稿通道：没有副本可留，也不该因此挡住关闭
  if (!isTauri()) return true;
  // 隐私模式：写副本就违背「不把正文写到磁盘」，如实返回失败
  if (!draftWritesEnabled) return false;
  const timer = timers.get(tab.path);
  if (timer !== undefined) {
    window.clearTimeout(timer);
    timers.delete(tab.path);
  }
  const ok = await writeDraftNow(tab, { durability: "sync", pinned: true });
  if (ok && options.releaseRegistration !== false) {
    // 保留完这个 path 就没有活文档了：内存追踪与 path→key 都要清掉。
    // 否则 `untitled-N` 被新文档复用时，新草稿会写进（或被标成）用户刚保留的那份副本。
    await releaseKeptDraftRegistration(tab.path);
  }
  return ok;
}

/** 取消所有已排队的草稿写入（退出前先调，避免同一次输入写两遍） */
export function cancelPendingDrafts(): void {
  for (const [tabPath, timer] of [...timers.entries()]) {
    window.clearTimeout(timer);
    timers.delete(tabPath);
  }
}
