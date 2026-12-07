// 崩溃恢复（#365 / #378 第二片）
//
// 数据来源：`recovery/<windowLabel>/session.json`（上次是否正常退出）+ `drafts/*.json`。
// 四件事：
//   1. `beginSession()`：本次启动先落一个 `cleanExit:false` 的会话标记；
//   2. `findRecoverableDrafts()`：上次不是正常退出 → 把草稿读出来交给用户决定；
//   3. `applyRecovery()`：把草稿恢复成 tab，并从 checkpoint 取回光标/滚动（#378）；
//   4. `cleanupExpiredDrafts()`：只清「已归档会话里被用户处理过」且超 7 天的；
//      本次会话的、未处理过的崩溃副本、pinned 一律保留；同时回收 `fullyHandled=true`、
//      超 7 天、归档自证 `draftsEnumerated === true`、**且归档内 `draftPaths` 在 `drafts/`
//      中已无对应文件**的旧 `crashed-*.json`。缺 `draftsEnumerated` 的旧归档与
//      `draftsEnumerated === false` 一律不回收（旧版枚举会静默漏掉读失败的草稿，
//      `draftPaths` 快照不能证明「没有漏掉的草稿」，删账本即产孤儿）；
//      `drafts/` 列不出来时整体跳过回收（#409 第一片）。
//      末尾顺带执行一次总量配额校准（32MB，超限按 updatedAt LRU 淘汰已 handled 的
//      崩溃会话副本；配额淘汰不计入其返回值，#409 第二片）。
//
// 恢复入口**不自动恢复**：用户必须明确选择「恢复 / 丢弃」，否则一份过期草稿会
// 悄悄覆盖他已经改过的文件。

import { isTauri } from "@tauri-apps/api/core";
import type { SessionTab } from "./session-tabs";
import { appDataRoot } from "./appDataRoot";
import {
  adoptDraft,
  clearOnDiskDraftSnapshot,
  currentSessionId,
  currentSessionStartedAt,
  currentWindowLabel,
  draftFileKey,
  draftTotalBytes,
  draftWritesAllowed,
  drainDraftWrites,
  ensureWindowLabel,
  forgetDeletedDraftFiles,
  syncDraftQuotaState,
  trackDraftDeletion,
} from "./draft-journal";
import { detectEol } from "./eol";
import { createDocId } from "./doc-identity";
import { readCursorCheckpoint } from "./cursor-checkpoint";
import { useWorkspace, type OpenTab } from "../store/workspace";
import { withPathLock } from "../store/workspace/shared";

/** 设计 §8.3：7 天 TTL（是否可清还取决于会话归属与 handled，见 cleanupExpiredDrafts） */
export const DRAFT_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export interface RecoverableDraft {
  draftId: string;
  /**
   * 写这份草稿的会话：清理与「已处理」判定都按会话维度，不能跨会话按路径匹配。
   *
   * `""` 是旧版草稿的哨兵（归档里没有 `sessionId`，无法归属任何会话）：仍会出现在
   * `listDrafts()` / `findRecoverableDrafts()` 里供用户恢复或手动丢弃，但
   * `cleanupExpiredDrafts()` 永不自动清理、`markDraftsHandled()` 直接跳过。
   */
  sessionId: string;
  tabPath: string;
  /** 文档身份（`DraftFile.docId`）：改名只换 path 不换它，孤儿判定靠它认同一份文档 */
  docId?: string;
  isUntitled: boolean;
  title: string;
  content: string;
  pinned: boolean;
  updatedAt: number;
  /**
   * 这份副本写在哪个窗口 label 的 `recovery/<label>/drafts/` 下。
   *
   * 副窗口的 label 随机且不复用（`newWindow`），它的草稿必须按 label 定位目录才能
   * 列出 / 丢弃；缺省（或等于当前 label）时按当前窗口处理。
   */
  windowLabel?: string;
}

/** 归档的一次「未正常退出」会话（`recovery/<label>/crashed-<startedAt>.json`） */
export interface CrashedSession {
  version: 1;
  sessionId: string;
  windowLabel: string;
  startedAt: number;
  archivedAt: number;
  cleanExit: false;
  /** 归档时属于该会话的草稿路径（用于判断「是否全部处理完」） */
  draftPaths: string[];
  /**
   * 已处理的草稿：**本实现存的是 `tabPath`**（设计 §8.1 写的是 draft id，
   * 目前 draftId 就是 `base64url(tabPath)`，两者等价；改名时要一起改）。
   */
  handledDraftIds: string[];
  fullyHandled: boolean;
  /**
   * 归档那一刻的草稿枚举是否**可信**（同一次 `listDraftsDetailed()` 里取恢复区路径、
   * 列目录、逐条读取/解析与必需字段校验都成功，且每条草稿都能归属会话）。
   *
   * 不可信的原因：列目录失败、某条草稿读不出来 / 解析失败、缺 `content` 或 `tabPath`
   * （该条被跳过）、缺 `sessionId`（无法归属会话，但仍保留在列表里供用户恢复或丢弃）。
   * 不可信时 `draftPaths` 可能漏掉真实存在的草稿；此时 `fullyHandled` 不能当作
   * 「已全部处理」（无论 `draftPaths` 是否为空），否则账本被回收后漏掉的草稿永远失去
   * 会话归属（永不清理）。
   * 旧归档没有该字段 → 视为不可信，**一律不回收**（不进入 `draftPaths` 残留检查：
   * 那份快照本身就可能漏掉草稿，残留检查放行反而是漏洞）。
   */
  draftsEnumerated?: boolean;
  /**
   * 该会话结束时打开的 tab（来自当时的 `session.tabs`）。
   *
   * 缺字段 = 旧版本归档或那次没写成功，**不得据此判孤儿**；有字段时可以证明
   * 「这条草稿的 tab 在会话结束时已经关了」——那种残留只可能是删除失败。
   */
  tabs?: SessionTab[];
  /**
   * 上面那份 tab 账的写入时刻（`session.json.savedAt`）。
   *
   * 账是 1s 防抖写的，可能比草稿旧：账里没有某个 tab 不代表会话结束时它没开
   * （新开 tab 后 <1s 被杀就会这样）。只有「账不旧于草稿」时才能用它判孤儿。
   */
  tabsSavedAt?: number;
}

interface RecoveryDirEntry {
  name: string;
  isDir: boolean;
  /** 文件字节数：总量配额用它求和（`list_dir_files` 本来就返回） */
  size?: number;
  /** 文件 mtime（微秒）：旧归档缺 `archivedAt` 时用它判龄 */
  mtimeUs?: number;
}

export interface RecoveryIo {
  appDataDir(): Promise<string>;
  readTextFile(path: string): Promise<string>;
  writeTextFile(
    path: string,
    content: string,
    options?: { createParents?: boolean; durability?: "sync" | "none" },
  ): Promise<void>;
  listDir(path: string, options?: { includeTemps?: boolean }): Promise<RecoveryDirEntry[]>;
  deletePath(path: string): Promise<void>;
}

const defaultIo: RecoveryIo = {
  // #404：恢复区根与应用数据根同源（便携 → exe 同级 data/），否则 write_recovery_file 判越界
  appDataDir: appDataRoot,
  async readTextFile(path) {
    // 草稿正文按 10MB 计，序列化后必然超过 `read_text_file` 的 10MB 护栏；
    // 走恢复区专用读取通道（12MB + 恢复区路径守卫），否则大草稿会被静默跳过
    const { readRecoveryFile } = await import("./fs");
    return readRecoveryFile(path);
  },
  async writeTextFile(path, content, options) {
    const { writeRecoveryFile } = await import("./fs");
    await writeRecoveryFile(path, content, options?.durability === "sync" ? "sync" : "none");
  },
  async listDir(path, options) {
    // `list_dir_files` 只列一层，正好是草稿目录需要的粒度（`drafts/*.json`）；
    // 临时文件默认被过滤，清理孤儿 temp 时才显式要求列出
    const { listDirFiles } = await import("./fs");
    const entries = await listDirFiles(path, options?.includeTemps === true);
    return entries.map((e) => ({
      name: e.name,
      isDir: e.isDir,
      size: e.size,
      mtimeUs: e.mtimeUs,
    }));
  },
  async deletePath(path) {
    const { deletePath } = await import("./fs");
    await deletePath(path);
  },
};

let io: RecoveryIo = defaultIo;

export function __setRecoveryIo(next: RecoveryIo | null): void {
  io = next ?? defaultIo;
}

function sepOf(base: string): string {
  return base.includes("\\") ? "\\" : "/";
}

function pathsForLabel(
  base: string,
  label: string,
): { dir: string; session: string; drafts: string } {
  const sep = sepOf(base);
  const dir = `${base.replace(/[\\/]+$/, "")}${sep}recovery${sep}${label}`;
  return { dir, session: `${dir}${sep}session.json`, drafts: `${dir}${sep}drafts` };
}

async function sessionPaths(): Promise<{ dir: string; session: string; drafts: string }> {
  await ensureWindowLabel();
  return pathsForLabel(await io.appDataDir(), currentWindowLabel());
}

/** `recovery/` 根：各窗口按 label 各占一个子目录，总量配额必须跨它们求和 */
function recoveryRootFrom(base: string): string {
  return `${base.replace(/[\\/]+$/, "")}${sepOf(base)}recovery`;
}

interface SessionMarker {
  version?: number;
  windowLabel?: string;
  /** 会话身份：归档与 cleaned-up 都靠它区分「哪一次运行」 */
  sessionId?: string;
  startedAt?: number;
  cleanExit?: boolean;
  savedAt?: number;
  /**
   * 本次会话打开过的 tab（数组顺序 = 设计 §8.1 的 `tabOrder`：按激活时间升序，
   * **末尾为最近使用**；含 isDirty / docId / lastAccess）。写入侧见 `updateSessionTabs`；
   * 缺字段的旧标记按「未知」处理，不得据此判孤儿。
   */
  tabs?: SessionTab[];
}

/** 读上次的会话标记；文件不存在 / 解析失败一律按「没有会话」处理（不猜） */
export async function readSessionMarker(): Promise<SessionMarker | null> {
  if (!isTauri()) return null;
  try {
    const { session } = await sessionPaths();
    const raw = await io.readTextFile(session);
    const parsed = JSON.parse(raw) as SessionMarker;
    return typeof parsed === "object" && parsed !== null ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * `session.json` 的写入链：防抖写与退出终态是**两个写者**，不串行化时退出写的
 * `cleanExit:true` 可能被随后到点的防抖写（旧标记 `cleanExit:false`）覆盖，
 * 下次启动就会把正常退出误判成崩溃。
 */
let markerChain: Promise<unknown> = Promise.resolve();
/** 退出开始后停止元数据写：终态必须最后落盘 */
let sessionTabsEnded = false;

export function endSessionTabsWrites(): void {
  sessionTabsEnded = true;
}

/**
 * 退出写失败、用户取消退出继续编辑时恢复写账。
 *
 * 不恢复的话本次会话的 `session.tabs` 从此停更：之后再崩溃，归档只能用旧账
 * （账龄守卫会兜住误删，但「账如实反映会话」失效）。
 */
export function resumeSessionTabsWrites(): void {
  sessionTabsEnded = false;
}

/** 仅供测试：重置写入链与退出标志 */
export function __resetSessionMarkerWrites(): void {
  sessionTabsEnded = false;
  markerChain = Promise.resolve();
}

function enqueueMarkerWrite<T>(task: () => Promise<T>): Promise<T> {
  const run = markerChain.then(task, task);
  markerChain = run.catch(() => undefined);
  return run;
}

/**
 * 把本次会话的 tab 元数据写进 `session.json`（#409 项 4 写入侧）。
 *
 * 只更新 `tabs` 与 `savedAt`，其余字段（`sessionId` / `startedAt` / `cleanExit`）原样保留。
 * 标记里的 `sessionId` 与当前会话不一致时**不写**——那说明这份标记属于另一个窗口或上一次
 * 运行，覆盖它会把别人的会话状态写坏（派生窗口与主窗口共用同一个 recovery 根）。
 */
export function updateSessionTabs(tabs: SessionTab[]): Promise<boolean> {
  return enqueueMarkerWrite(() => doUpdateSessionTabs(tabs));
}

async function doUpdateSessionTabs(tabs: SessionTab[]): Promise<boolean> {
  // 退出已经开始：终态由 markCleanExit / markUncleanExit 写，迟到的防抖写不得覆盖它
  if (sessionTabsEnded) return false;
  if (!isTauri()) return false;
  const marker = await readSessionMarker();
  if (!marker || marker.sessionId !== currentSessionId()) return false;
  try {
    const { session } = await sessionPaths();
    await io.writeTextFile(
      session,
      JSON.stringify({
        ...marker,
        version: 1,
        windowLabel: currentWindowLabel(),
        tabs,
        savedAt: Date.now(),
      }),
      { createParents: true, durability: "none" },
    );
    return true;
  } catch {
    // 元数据写不进去只影响孤儿判定（多留不少删），不能打断编辑
    return false;
  }
}

/**
 * 写会话标记终态（退出链路用）。与防抖写共用同一条链，保证终态最后落盘。
 */
export function writeSessionMarkerFile(
  cleanExit: boolean,
  durability: "sync" | "none" = "none",
  tabs?: SessionTab[],
): Promise<boolean> {
  return enqueueMarkerWrite(() => doWriteSessionMarkerFile(cleanExit, durability, tabs));
}

async function doWriteSessionMarkerFile(
  cleanExit: boolean,
  durability: "sync" | "none",
  tabs?: SessionTab[],
): Promise<boolean> {
  if (!isTauri()) return true; // 浏览器 / E2E：没有 recovery 目录，视为成功
  try {
    const { session } = await sessionPaths();
    await io.writeTextFile(
      session,
      JSON.stringify({
        version: 1,
        windowLabel: currentWindowLabel(),
        sessionId: currentSessionId(),
        startedAt: currentSessionStartedAt(),
        cleanExit,
        ...(tabs ? { tabs } : {}),
        savedAt: Date.now(),
      }),
      { createParents: true, durability },
    );
    return true;
  } catch {
    return false;
  }
}

/**
 * 本次启动先落 `cleanExit:false`，并**返回上一次的标记**。
 *
 * 顺序很重要：标记文件只有一份，若先写后读，读到的永远是自己刚写的 `false`，
 * 「上次正常退出不提示」就变成死代码。调用方必须用返回的旧标记去判断要不要恢复。
 */
export async function beginSession(now = Date.now()): Promise<SessionMarker | null> {
  if (!isTauri()) return null;
  const previous = await readSessionMarker();
  try {
    const { session } = await sessionPaths();
    await io.writeTextFile(
      session,
      JSON.stringify({
        version: 1,
        windowLabel: currentWindowLabel(),
        sessionId: currentSessionId(),
        startedAt: now,
        cleanExit: false,
        savedAt: now,
      }),
      { createParents: true, durability: "sync" },
    );
  } catch {
    // 写不进去也要把旧标记交回去：本次仍能恢复，只是这次崩溃不会有归档
    return previous;
  }
  // 归档必须在「读完旧标记、写完新标记」之后做；`sessionId` 相同说明那是本次
  // 运行自己刚写的（StrictMode 双跑 effect），不能自我归档
  await archivePreviousSession(previous, now);
  return previous;
}

/** tab 账的结构校验：**任一条**不可信就整份作废（返回 undefined） */
function validTabs(value: unknown): SessionTab[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: SessionTab[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object") return undefined;
    const tab = entry as Record<string, unknown>;
    if (typeof tab.path !== "string" || !tab.path) return undefined;
    out.push({
      path: tab.path,
      ...(typeof tab.docId === "string" && tab.docId ? { docId: tab.docId } : {}),
      isUntitled: !!tab.isUntitled,
      dirty: !!tab.dirty,
      lastAccess: typeof tab.lastAccess === "number" ? tab.lastAccess : 0,
    });
  }
  return out;
}

/**
 * 列出该窗口目录下的 `crashed-*.json` 归档。
 * `dirOverride` 供跨窗口配额使用；不传则用当前窗口的恢复区目录。
 */
async function crashedFiles(
  dirOverride?: string,
): Promise<Array<{ file: string; data: CrashedSession; mtimeUs: number }>> {
  try {
    const dir = dirOverride ?? (await sessionPaths()).dir;
    const sep = sepOf(dir);
    const out: Array<{ file: string; data: CrashedSession; mtimeUs: number }> = [];
    for (const entry of await io.listDir(dir)) {
      if (entry.isDir || !entry.name.startsWith("crashed-") || !entry.name.endsWith(".json")) {
        continue;
      }
      const file = `${dir}${sep}${entry.name}`;
      try {
        const raw = JSON.parse(await io.readTextFile(file)) as Partial<CrashedSession>;
        // 旧版本 / 半写坏的归档：缺数组字段就当空，别让整个清理抛 TypeError；
        // 但 draftPaths 非数组说明归档结构异常，绝不能保持 draftsEnumerated=true 放行回收
        if (!raw || typeof raw.sessionId !== "string") {
          // 没有 sessionId 就无法归属会话，只能跳过；归档侧不能静默
          console.warn("[recovery] 归档缺少 sessionId，已跳过:", file);
          continue;
        }
        const validDraftPaths = Array.isArray(raw.draftPaths) ? raw.draftPaths : null;
        if (!validDraftPaths) {
          console.warn("[recovery] 归档 draftPaths 非数组，视为不可信:", file);
        }
        out.push({
          file,
          mtimeUs: Number.isFinite(entry.mtimeUs) ? Number(entry.mtimeUs) : 0,
          data: {
            version: 1,
            sessionId: raw.sessionId,
            windowLabel: raw.windowLabel ?? "",
            startedAt: Number(raw.startedAt ?? 0),
            archivedAt: Number(raw.archivedAt ?? 0),
            cleanExit: false,
            draftPaths: validDraftPaths ?? [],
            handledDraftIds: Array.isArray(raw.handledDraftIds) ? raw.handledDraftIds : [],
            fullyHandled: !!raw.fullyHandled,
            // tab 账必须**整体可信**：任一 entry 结构不对就整份当「没有账」
            // （逐条 filter 会把坏数据变成「权威空账」，进而把该会话的草稿全判孤儿）
            tabs: validTabs(raw.tabs),
            tabsSavedAt:
              typeof raw.tabsSavedAt === "number" && Number.isFinite(raw.tabsSavedAt)
                ? raw.tabsSavedAt
                : undefined,
            draftsEnumerated: validDraftPaths
              ? typeof raw.draftsEnumerated === "boolean"
                ? raw.draftsEnumerated
                : undefined
              : false,
          },
        });
      } catch (err) {
        // 单条损坏跳过：不让一个坏归档拖垮清理；但归档侧不能静默，要留诊断线索
        console.warn("[recovery] 归档读取/解析失败，已跳过:", file, err);
      }
    }
    return out;
  } catch (err) {
    // 恢复区目录列不出来：对调用方等价于「没有归档」（草稿一律走 !crash 保留，不会误删），
    // 但三个流程都会因此看不到账本，必须留痕
    console.warn("[recovery] 读取恢复区目录失败，本次看不到任何归档:", err);
    return [];
  }
}

/**
 * 把上一次「未正常退出」的会话归档成 `crashed-<startedAt>.json`。
 *
 * `draftPaths` 只收**属于该会话**的草稿（按 DraftFile.sessionId 过滤），
 * 这样「已处理」判定才不会被后来会话的同名路径污染。
 *
 * 唯一例外：旧版本写的标记没有 `sessionId`（`legacy-*` 分支），只能把
 * 「不是本次会话」的草稿都收进来——这类归档的 handled 匹配会失准，
 * 所以清理时对它们只保留不清（见 `cleanupExpiredDrafts` 的 `!crash` 分支）。
 */
export async function archivePreviousSession(
  previous: SessionMarker | null,
  now = Date.now(),
): Promise<string | null> {
  if (!previous || previous.cleanExit !== false) return null;
  // 同一次运行自己刚写的标记：不归档（StrictMode 会双跑 effect）
  if (previous.sessionId && previous.sessionId === currentSessionId()) return null;

  const rawStartedAt = Number(previous.startedAt ?? previous.savedAt ?? now);
  // 非数字会让文件名变成 `crashed-NaN.json`，不同会话互相覆盖
  const startedAt = Number.isFinite(rawStartedAt) ? rawStartedAt : now;
  const legacySession = !previous.sessionId;
  const sessionId = previous.sessionId ?? `legacy-${startedAt}`;
  const { dir } = await sessionPaths();
  // 枚举与「可信度」必须来自同一次读取：另起一次 listDir 探针只能证明那一刻可读，
  // 不能代表真正产出 draftPaths 的这次枚举。枚举不完整时绝不能写
  // 「空 draftPaths + fullyHandled=true」，否则账本被回收后漏掉的草稿永远没有会话归属。
  const { drafts: liveDrafts, enumerated: draftsEnumerated } = await listDraftsDetailed();
  const draftPaths = liveDrafts
    .filter((d) => (legacySession ? d.sessionId !== currentSessionId() : d.sessionId === sessionId))
    .map((d) => d.tabPath);

  const sep = sepOf(dir);
  const file = `${dir}${sep}crashed-${startedAt}.json`;
  const payload: CrashedSession = {
    version: 1,
    sessionId,
    windowLabel: currentWindowLabel(),
    startedAt,
    archivedAt: now,
    cleanExit: false,
    draftPaths,
    draftsEnumerated,
    handledDraftIds: [],
    // 会话结束时的 tab 账跟着归档走：孤儿判定唯一的「这个 tab 当时没开」证据。
    // 同时记下账的写入时刻——账比草稿旧时不能判孤儿（防抖窗口内新开的 tab 会漏记）
    ...(Array.isArray(previous.tabs)
      ? {
          tabs: previous.tabs,
          tabsSavedAt: Number(previous.savedAt ?? previous.startedAt ?? 0),
        }
      : {}),
    // 没有草稿可处理、且枚举可信的归档才算「处理完」，否则会永远留着或过早回收
    fullyHandled: draftsEnumerated && draftPaths.length === 0,
  };
  try {
    await io.writeTextFile(file, JSON.stringify(payload), {
      createParents: true,
      durability: "sync",
    });
    return file;
  } catch {
    return null;
  }
}

/**
 * 标记这些草稿已被用户**丢弃**。
 *
 * 只用于「丢弃」：**恢复路径不得调用**——内容此刻只在编辑器里，标成已处理会让下次
 * 启动的 TTL 清理删掉唯一副本（调用点见 `useStartupRecovery` 与 `SettingsPanel`）。
 *
 * 按**会话**写入各自的归档：旧归档里的同名路径不能给新会话的草稿授权删除。
 * `sessionId` 为空（旧版草稿，无法归属会话）的直接跳过。跳过不会导致误删：没有归档
 * 可写的草稿由 `cleanupExpiredDrafts` 的 `!crash` 分支保留（无归档时无法证明不是唯一副本）。
 */
export async function markDraftsHandled(
  drafts: Array<Pick<RecoverableDraft, "sessionId" | "tabPath"> & { windowLabel?: string }>,
  now = Date.now(),
): Promise<void> {
  if (drafts.length === 0) return;
  await ensureWindowLabel();
  const currentLabel = currentWindowLabel();
  const bySession = new Map<string, string[]>();
  for (const draft of drafts) {
    if (!draft.sessionId) continue;
    // 别的窗口的归档在它自己的 label 目录下：本次只删文件，不动那份账本
    //（那个窗口的账本在它下次启动时仍会做残留检查，不会误删未处理的内容）
    if (draft.windowLabel && draft.windowLabel !== currentLabel) continue;
    bySession.set(draft.sessionId, [...(bySession.get(draft.sessionId) ?? []), draft.tabPath]);
  }
  if (bySession.size === 0) return;

  for (const { file, data } of await crashedFiles()) {
    const paths = bySession.get(data.sessionId);
    if (!paths) continue; // 不碰别的会话的归档
    const handled = new Set([...(data.handledDraftIds ?? []), ...paths]);
    try {
      await io.writeTextFile(
        file,
        JSON.stringify({
          ...data,
          handledDraftIds: [...handled],
          // 枚举不完整（draftsEnumerated === false）时可能漏掉同会话其它草稿，
          // 无论已知 draftPaths 是否为空都不得标成 fullyHandled；
          // 空 draftPaths 且枚举状态未知（旧归档）同样保守维持 false。
          fullyHandled:
            data.draftsEnumerated === false
              ? false
              : data.draftPaths.length === 0
                ? data.draftsEnumerated === true
                : data.draftPaths.every(
                    (p) => typeof p === "string" && p.length > 0 && handled.has(p),
                  ),
          handledAt: now,
        }),
        { createParents: true, durability: "sync" },
      );
    } catch {
      // 写不进去就宁可下次再问一次，也不假装已处理
    }
  }
}

/**
 * 读出所有草稿（含内容）；只有上次非正常退出时才有意义。
 *
 * `enumerated=false` 表示这次枚举**不完整**：读目录失败（含取恢复区路径失败）、
 * 某条草稿读不出来 / 解析失败 / 缺 `content` 或 `tabPath`（跳过该条），
 * 或缺 `sessionId`（保留以 `sessionId: ""` 返回供用户恢复/丢弃，但无法归属会话）。
 * 归档据此决定能否声明「已枚举完整」——否则会把 `fullyHandled` 写成 true，
 * 账本被回收后漏掉的那份草稿永远没有会话归属。
 *
 * `draftsDirOverride` 供跨窗口配额枚举其它 label 的 `drafts/`；不传则用当前窗口路径。
 * `labelOverride` 用于把来源窗口记进 `windowLabel`（丢弃时要按它定位目录）。
 */
async function listDraftsDetailed(
  draftsDirOverride?: string,
  labelOverride?: string,
): Promise<{
  drafts: RecoverableDraft[];
  enumerated: boolean;
}> {
  if (!isTauri()) return { drafts: [], enumerated: false };
  let names: string[];
  let draftsDir: string;
  let dirSep: string;
  try {
    // 取路径与列目录都属于枚举本身：任何一步失败都不能对外声称「没有草稿」
    draftsDir = draftsDirOverride ?? (await sessionPaths()).drafts;
    dirSep = sepOf(await io.appDataDir());
    const entries = await io.listDir(draftsDir);
    names = entries.filter((e) => !e.isDir && e.name.endsWith(".json")).map((e) => e.name);
  } catch (err) {
    // 目录不存在（从没崩溃过）在 Rust 侧返回空表、不会走到这里；走到这里说明真失败了
    console.warn("[recovery] 读取草稿目录失败，本次枚举不可信:", err);
    return { drafts: [], enumerated: false };
  }
  const out: RecoverableDraft[] = [];
  let enumerated = true;
  for (const name of names) {
    try {
      const raw = await io.readTextFile(`${draftsDir}${dirSep}${name}`);
      const parsed = JSON.parse(raw) as Partial<RecoverableDraft>;
      if (!parsed || typeof parsed.content !== "string" || typeof parsed.tabPath !== "string") {
        // 正文或路径缺失：无法恢复，跳过且这次枚举不可信
        enumerated = false;
        console.warn("[recovery] 草稿缺少正文或路径，已跳过且本次枚举不可信:", name);
        continue;
      }
      const sessionId =
        typeof parsed.sessionId === "string" && parsed.sessionId !== "" ? parsed.sessionId : "";
      if (!sessionId) {
        // 旧版草稿可能没有 sessionId：仍以空串保留到列表供恢复或手动丢弃，
        // 但无法确定归属哪个会话，本次枚举不可信（归档侧不能据此声称完整）
        enumerated = false;
        console.warn("[recovery] 草稿缺少 sessionId，无法归属会话，本次枚举不可信:", name);
      }
      out.push({
        // 文件名就是唯一身份：未命名 tab 的键带随机后缀，与 `tabPath` 不一致，
        // 以文件内 `draftId` 为准也可能被旧数据写坏（历史测试 / 手工副本），
        // 而枚举到的文件名一定是真实可删的那一个。
        draftId: name.replace(/\.json$/, ""),
        sessionId,
        tabPath: parsed.tabPath,
        // 改名只换 path、docId 不变：孤儿判定靠它把两条路径认成同一份文档
        ...(typeof parsed.docId === "string" && parsed.docId ? { docId: parsed.docId } : {}),
        isUntitled: !!parsed.isUntitled,
        title: parsed.title ?? parsed.tabPath,
        content: parsed.content,
        pinned: !!parsed.pinned,
        updatedAt: Number(parsed.updatedAt ?? 0),
        windowLabel: labelOverride ?? currentWindowLabel(),
      });
    } catch (err) {
      // 单条损坏不影响其它：跳过，但这次枚举不再完整（要有诊断线索，不能静默）
      enumerated = false;
      console.warn("[recovery] 草稿读取/解析失败，本次枚举不可信:", name, err);
    }
  }
  return { drafts: out.sort((a, b) => b.updatedAt - a.updatedAt), enumerated };
}

/** 读出所有草稿（含内容）；只有上次非正常退出时才有意义（仅当前窗口 label） */
export async function listDrafts(): Promise<RecoverableDraft[]> {
  return (await listDraftsDetailed()).drafts;
}

/**
 * 列出其它窗口 label 下「已保留」的副本。
 *
 * 副窗口（`newWindow`）的 label 随机且不复用，它的 pinned 副本不会出现在主窗口的
 * `listDrafts()` 里，也没法丢弃——却照样计入 32MB 总量。这里把它们带 label 一起捞出来，
 * 启动提示与设置面板才能显示，丢弃时也能定位到各自目录。
 */
async function listPinnedDraftsFromOtherWindows(): Promise<RecoverableDraft[]> {
  if (!isTauri()) return [];
  let base: string;
  try {
    base = await io.appDataDir();
  } catch (err) {
    console.warn("[recovery] 读取应用数据目录失败，跳过其它窗口的保留副本:", err);
    return [];
  }
  await ensureWindowLabel();
  const current = currentWindowLabel();
  let labels: string[];
  try {
    labels = (await io.listDir(recoveryRootFrom(base)))
      .filter((entry) => entry.isDir)
      .map((entry) => entry.name);
  } catch {
    // 根目录不存在（从没写过草稿）：没有别的窗口
    return [];
  }
  const out: RecoverableDraft[] = [];
  for (const label of labels) {
    if (label === current) continue;
    const { drafts } = await listDraftsDetailed(pathsForLabel(base, label).drafts, label);
    out.push(...drafts.filter((draft) => draft.pinned));
  }
  return out;
}

/** 设置面板 / 启动提示用：当前窗口的全部草稿 + 其它窗口的 pinned 副本 */
export async function listDraftsForUi(): Promise<RecoverableDraft[]> {
  const [own, pinnedElsewhere] = await Promise.all([
    listDrafts(),
    listPinnedDraftsFromOtherWindows(),
  ]);
  return [...own, ...pinnedElsewhere].sort((a, b) => b.updatedAt - a.updatedAt);
}

/**
 * 找出「值得提示恢复」的草稿。
 *
 * 上次正常退出（`cleanExit === true`）→ 只返回 `pinned` 副本：正常退出时草稿已被
 * markCleanExit 清掉，残留的崩溃副本只可能是删除失败的，不该拿它打扰用户；
 * 但「关闭时显式保留」的副本必须一直可见（#409 §7.2），否则用户关掉 tab 后
 * 重启就再也找不到自己要求保留的内容。
 */
export async function findRecoverableDrafts(
  previousMarker?: SessionMarker | null,
): Promise<RecoverableDraft[]> {
  // 传进来就用它（启动流程里 `beginSession()` 已经把标记覆盖成 false 了）
  const marker = previousMarker ?? (await readSessionMarker());
  // 副窗口留下的 pinned 副本也要能看到，否则「关闭时保留」在那边等于石沉大海
  const drafts = await listDraftsForUi();
  // 上次正常退出：崩溃副本已被清掉，残留的只可能是删除失败的，不该拿它打扰用户；
  // 但「关闭时显式保留」的 pinned 副本必须一直可见（#409 §7.2），
  // 否则用户关掉 tab 后重启就再也找不到自己要求保留的内容。
  if (marker?.cleanExit !== false) return drafts.filter((draft) => draft.pinned);
  return drafts;
}

export async function discardDrafts(drafts: RecoverableDraft[]): Promise<number> {
  if (!isTauri()) return 0;
  const base = await io.appDataDir();
  const sep = sepOf(base);
  const { drafts: ownDraftsDir } = await sessionPaths();
  let deleted = 0;
  for (const draft of drafts) {
    // 其它窗口的副本按它自己的 label 定位目录，否则删的是当前窗口的同名文件
    const draftsDir =
      draft.windowLabel && draft.windowLabel !== currentWindowLabel()
        ? pathsForLabel(base, draft.windowLabel).drafts
        : ownDraftsDir;
    try {
      // 文件名以 `draftId`（枚举时读到的文件名）为准：未命名 tab 的键带随机后缀，
      // 再按 tabPath 反推会删错文件 / 删不掉
      await io.deletePath(`${draftsDir}${sep}${draft.draftId}.json`);
      deleted += 1;
    } catch {
      // 删不掉就留着：下次启动还会提示，不会静默丢内容
    }
  }
  return deleted;
}

/** 隐私清理结果：`unknown` = 枚举失败，盘上是否还有副本无法确认 */
export interface PurgeDraftsResult {
  deleted: number;
  failed: number;
  unknown: boolean;
}

/** 串行化：同一窗口可能同时被本地开关与 storage 同步触发，两次枚举会删同一批文件 */
let purgeChain: Promise<unknown> = Promise.resolve();

/**
 * 隐私模式开启时清掉**当前窗口**已落盘的全部副本（#409 §8.7）。
 *
 * 包括 `pinned`：用户刚选择「不把正文写到磁盘」，留着旧副本与这个承诺冲突。
 * 只动当前 label 的目录，其它窗口有自己的设置与目录。
 *
 * 直接调用者契约：调用前必须已关闭草稿通道（`draftWritesAllowed() === false`）。
 * 清理期间通道若被重新打开（用户关闭隐私），本次清理立即中止：已删除的文件同步
 * 清登记，未删的原样保留；不会把关闭后新写出的副本当成清理对象。
 */
export function purgeWindowDrafts(): Promise<PurgeDraftsResult> {
  const run = purgeChain.then(() => purgeWindowDraftsUnlocked());
  purgeChain = run.catch(() => undefined);
  return run;
}

async function purgeWindowDraftsUnlocked(): Promise<PurgeDraftsResult> {
  if (!isTauri()) return { deleted: 0, failed: 0, unknown: false };
  // 先等在途写落定：隐私开关只挡住了新写；已经越过守卫的写会继续落盘，
  // 不等它们结束就删，刚清掉的正文会被重新写回来。
  await drainDraftWrites();
  // 等待期间用户可能已经关闭隐私（草稿通道重新打开）：本次清理必须放弃，
  // 否则会把关闭之后新写出的正文一并删掉。不枚举、不清登记、不改配额。
  if (draftWritesAllowed()) return { deleted: 0, failed: 0, unknown: false };
  let draftsDir: string;
  let entries: RecoveryDirEntry[];
  try {
    ({ drafts: draftsDir } = await sessionPaths());
    // 一并列出临时文件：原子写崩溃留下的 `.name.tmp.*` 里同样是正文，隐私清理必须带走
    entries = await io.listDir(draftsDir, { includeTemps: true });
  } catch (err) {
    // 列不出目录 ≠ 没有副本：调用方不能把这次清理当成「已清空」
    console.warn("[recovery] 隐私清理：无法枚举草稿目录，盘上副本可能仍在:", err);
    return { deleted: 0, failed: 0, unknown: true };
  }
  const sep = sepOf(draftsDir);
  const deletedFiles = new Set<string>();
  let deleted = 0;
  let failed = 0;
  for (const entry of entries) {
    if (entry.isDir) continue;
    const isDraft = entry.name.endsWith(".json");
    const isTemp = isRecoveryTempName(entry.name);
    if (!isDraft && !isTemp) continue;
    // 删除过程中用户可能关闭隐私：立即中止，后面的文件不再删。
    // 已删掉的文件要同步忘掉登记（否则退出确认会凭旧 true 误判有副本）；
    // 未删的保留登记，后续保存 / 下次清理还能继续处理。
    if (draftWritesAllowed()) {
      if (deleted > 0) forgetDeletedDraftFiles(deletedFiles);
      return { deleted, failed, unknown: false };
    }
    try {
      // 删除也要与同路径写盘串行：检查通过后到 deletePath 完成之间，用户可能重新
      // 打开草稿通道并写出同名副本；写盘路径会等这次删除落定后再写。
      const filePath = `${draftsDir}${sep}${entry.name}`;
      await trackDraftDeletion(filePath, () => io.deletePath(filePath));
      if (isDraft) deletedFiles.add(entry.name);
      deleted += 1;
    } catch (err) {
      // 文件被占用 / 权限失败时正文仍留在盘上：必须留痕并让设置层告诉用户
      failed += 1;
      console.warn("[recovery] 隐私清理：删除草稿失败，正文可能仍在盘上:", entry.name, err);
    }
  }
  // 末次删除期间用户也可能关闭隐私：不能再按「全部清空」抹掉新写副本的登记
  if (draftWritesAllowed()) {
    if (deleted > 0) forgetDeletedDraftFiles(deletedFiles);
    return { deleted, failed, unknown: false };
  }
  // 全部删成功就丢弃所有按 path 的登记；有删不掉的副本时只忘掉已删成功的——
  // 残留路径必须保留登记，保存成功或下次清理才能继续删；已删路径若不清，
  // 退出确认会凭一条历史 true 误判「还有副本」。
  if (failed === 0) clearOnDiskDraftSnapshot();
  else forgetDeletedDraftFiles(deletedFiles);
  // 目录刚被清空：重新核算总量，否则旧的饱和态会继续拒绝当前窗口的新文档
  await enforceDraftQuota();
  return { deleted, failed, unknown: false };
}

/** 原子写的临时文件：`.name.tmp.<pid/时间戳>`（`list_dir_files` 默认过滤，清理时才枚举） */
function isRecoveryTempName(name: string): boolean {
  return name.startsWith(".") && name.includes(".tmp.");
}

/**
 * 清理孤儿临时文件（#409 §8.3）。**分级**：只删超过 TTL 的。
 *
 * 崩溃 / 断电可能留下 `.<file>.tmp.*`；它们不是草稿（枚举默认过滤），但里面同样是正文。
 * TTL 内的临时文件可能是别的窗口或本窗口正在写的那一次（删除会打断在途写），
 * 一律保留；超过 TTL 已不可能是任何在途写，视为无主删除。返回删除条数。
 */
export async function cleanupOrphanTemps(
  now = Date.now(),
  ttlMs = DRAFT_TTL_MS,
): Promise<number> {
  if (!isTauri()) return 0;
  let dirs: string[];
  try {
    const { dir, drafts } = await sessionPaths();
    // label 根目录也可能有 session.json 的临时残留
    dirs = [drafts, dir];
  } catch {
    return 0;
  }
  let deleted = 0;
  for (const dir of dirs) {
    let entries: RecoveryDirEntry[];
    try {
      entries = await io.listDir(dir, { includeTemps: true });
    } catch {
      // 列不出来（目录不存在 / 权限）：没有可清的，不据此判定任何状态
      continue;
    }
    const sep = sepOf(dir);
    for (const entry of entries) {
      if (entry.isDir || !isRecoveryTempName(entry.name)) continue;
      // mtime 缺失按「刚刚」处理：宁可不删，也不删一个可能还在写的临时文件
      const mtimeUs = entry.mtimeUs ?? 0;
      const mtimeMs = mtimeUs > 0 ? mtimeUs / 1000 : now;
      if (now - mtimeMs <= ttlMs) continue;
      try {
        await io.deletePath(`${dir}${sep}${entry.name}`);
        deleted += 1;
      } catch {
        // 删不掉留着：下次启动还会再清
      }
    }
  }
  return deleted;
}

/**
 * 把草稿恢复成 tab。
 *
 * 恢复出来的 tab 一律 `dirty: true`。对**有路径**的草稿会读一次当前磁盘内容作为基线
 * （`diskContent` / `diskStat` / `diskMtime`）——之后磁盘若再变更，保存会走
 * 「将覆盖外部修改」的冲突确认；文件已不存在则留空基线，保存被 `mustExist` 拒绝，
 * 不会静默覆盖用户在这期间对文件的修改。
 */
export async function applyRecovery(
  drafts: RecoverableDraft[],
): Promise<{ restored: number; restoredPaths: string[] }> {
  if (drafts.length === 0) return { restored: 0, restoredPaths: [] };
  const { readDocument } = await import("./fs");
  const createdTabs: OpenTab[] = [];
  /** 合并进已打开 tab 的 path：内容已被接手，但仍要排除在本次 TTL 清理之外 */
  const mergedPaths: string[] = [];
  for (const draft of drafts) {
    // 单 path 一把锁（#409 §4.3）：读盘快照 / 合并 / 建 tab 属同一个临界区，
    // 否则并发 openFile 会在「读盘完成到建 tab 之间」插进来，建出两个同 path tab。
    // `withPathLock` 在正常结束与抛错时都会释放（tail 的 then 双分支），不会挂住该 path。
    const outcome = await withPathLock(
      draft.tabPath,
      async (): Promise<"created" | "merged" | "kept"> => {
        // 锁内复查：等待锁期间这个 path 可能已被别的入口打开，转合并分支
        if (useWorkspace.getState().openTabs.some((t) => t.path === draft.tabPath)) {
          const cursor = await readCursorCheckpoint(draft.tabPath);
          if (mergeDraftIntoExistingTabLocked(draft, cursor) === "merged") {
            // 这份 tab 之后写到哪个草稿文件，必须仍是这份副本（否则它永远清不掉）
            await adoptDraft(draft.tabPath, draft.draftId, {
              pinned: draft.pinned,
              windowLabel: draft.windowLabel,
            });
            return "merged";
          }
          return "kept";
        }

        // 有路径的草稿必须先取一次「当前磁盘基线」：否则 `saveTab` 的一致性预检
        // 因为基线为空而永远判「没冲突」，用户点恢复再保存就会静默覆盖外部改动
        let diskContent: string | undefined;
        let diskStat: { mtimeUs: number; size: number } | undefined;
        let diskMtime: number | undefined;
        let eol: ReturnType<typeof detectEol> | undefined;
        if (!draft.isUntitled) {
          try {
            // 成对读取（内容与 stat 同源），且与建 tab 同处锁内
            const snapshot = await readDocument(draft.tabPath);
            diskContent = snapshot.content;
            diskStat = snapshot.stat;
            diskMtime = snapshot.stat.mtimeUs / 1000;
            // 换行风格必须跟磁盘一致：恢复出的 tab 没有这份元信息时，
            // 保存会用 LF 重写整份 CRLF 文件（#401 刚做完的换行保真就白做了）
            eol = detectEol(snapshot.content);
          } catch {
            // 文件已不在：留空基线，保存时会走「必须存在」的写盘并被拒
          }
        }
        // 绑定来源副本：恢复出的 tab 编辑时写回同一文件，保存成功才清得掉它；
        // 其它窗口的副本会被收编到当前 label
        await adoptDraft(draft.tabPath, draft.draftId, {
          pinned: draft.pinned,
          windowLabel: draft.windowLabel,
        });
        // #378：光标/滚动与草稿正文分开存，恢复时从 checkpoint 取回（没有就保持 null）
        const cursor = await readCursorCheckpoint(draft.tabPath);
        const restoredTab: OpenTab = {
          path: draft.tabPath,
          docId: createDocId(),
          content: draft.content,
          dirty: true,
          isUntitled: draft.isUntitled,
          lastSavedAt: null,
          cursorPos: cursor?.pos ?? null,
          scrollTop: cursor?.scrollTop ?? null,
          diskContent,
          diskStat,
          diskMtime,
          // 与 openFile 同源：不填就会按 LF 写回，整份 CRLF 文件被重写
          ...(eol && eol.eol !== null ? { eol: eol.eol } : {}),
          ...(eol?.mixed ? { eolMixed: true } : {}),
          ...(eol ? { finalNewline: eol.finalNewline } : {}),
          // 用户还没动过：不排自动保存（否则 2s 后把停机期间的外部修改静默覆盖）
          recovered: true,
        };
        if (useWorkspace.getState().openTabWithSnapshot(restoredTab)) {
          createdTabs.push(restoredTab);
          return "created";
        }
        // 锁内已存在（理论不可达，防御）：回到合并语义，不建重复 tab
        if (mergeDraftIntoExistingTabLocked(draft, cursor) === "merged") {
          await adoptDraft(draft.tabPath, draft.draftId, {
            pinned: draft.pinned,
            windowLabel: draft.windowLabel,
          });
          return "merged";
        }
        return "kept";
      },
    );
    if (outcome === "merged") mergedPaths.push(draft.tabPath);
  }

  // 恢复期间 tab 已逐个进入标签栏，用户可能在这期间关掉它们，也可能编辑，或在关闭后
  // 重新打开同 path 的新 tab（那是另一份文档）。结束激活前必须按 docId 在当前 openTabs
  // 里找回恢复出的 tab：把 activeTabPath 指向已关闭的 tab 后，saveTab 找不到目标会直接
  // return，Ctrl+S 静默无效；只按 path 匹配则会认错重新打开的 tab，用旧对象镜像还会
  // 回滚用户刚编辑的内容。也**不能**用进入函数时的快照整体替换 openTabs：循环里的合并
  // 分支改过它。全部恢复 tab 都不在了就保持当前激活状态。
  const latestTabs = useWorkspace.getState().openTabs;
  const first = createdTabs
    .map((tab) => latestTabs.find((t) => t.docId === tab.docId))
    .find((tab) => tab !== undefined);
  if (first) {
    useWorkspace.setState({
      activeTabPath: first.path,
      // 与 mainTabPatch 的约定一致：无标题草稿也有虚拟路径（untitled-N）
      currentFile: first.path,
      currentContent: first.content,
      dirty: first.dirty,
      saving: !!first.saving,
      saveError: first.saveError ?? null,
      conflictPending: !!first.conflictPending,
      lastSavedAt: first.lastSavedAt,
    } as never);
  }
  return {
    restored: createdTabs.length,
    restoredPaths: [...createdTabs.map((tab) => tab.path), ...mergedPaths],
  };
}

/**
 * 把草稿合并进**已打开**的 tab（锁内实现）。
 *
 * 只在该 tab 是干净的（没有本地修改）时合并：否则用户手上有一份可能更新的内容，
 * 用草稿覆盖它就是拿旧副本砸新内容。保留草稿文件，交给「保存成功」或 TTL 收尾。
 *
 * 只能由已持锁的调用方使用（`applyRecovery` 在同一把 `withPathLock` 里直接调它，
 * 避免重复取锁死锁）。
 */
function mergeDraftIntoExistingTabLocked(
  draft: RecoverableDraft,
  cursor: { pos: number | null; scrollTop: number | null } | null = null,
): "merged" | "kept-existing" {
  const state = useWorkspace.getState();
  const tab = state.openTabs.find((t) => t.path === draft.tabPath);
  if (!tab) return "kept-existing";
  if (tab.dirty || tab.content === draft.content) return "kept-existing";

  // 设计 §8.2 合并路径也要恢复光标；但**本次会话已经设过光标**时以本次为准，
  // 不拿上次会话的位置覆盖用户当前视口
  const restoreCursor = tab.cursorPos === null && tab.scrollTop === null && cursor !== null;
  const openTabs = state.openTabs.map((t) =>
    t.path === draft.tabPath
        ? {
            ...t,
            content: draft.content,
            dirty: true,
            recovered: true,
            ...(restoreCursor ? { cursorPos: cursor.pos, scrollTop: cursor.scrollTop } : {}),
          }
        : t,
  );
  const isActive = state.activeTabPath === draft.tabPath;
  useWorkspace.setState({
    openTabs,
    ...(isActive ? { currentContent: draft.content, dirty: true } : {}),
  } as never);
  return "merged";
}

/**
 * 只清三类草稿（设计 §8.3）；返回删除条数。
 *
 * ① 属于某个**已归档会话**、该会话已把这条标记为 handled，**且已超 TTL**；
 * ② 孤儿：同属已归档会话，但该归档带着会话结束时的 `session.tabs` 账，且这条草稿的
 *    `tabPath`（或同一份文档的 `docId`）不在账里——tab 在会话结束时已关，残留只可能
 *    是删除失败。账必须不旧于草稿（`tabsSavedAt >= updatedAt`），结构必须整体可信；
 * ③ 无归档的草稿**仍一律保留**（无法证明它不是唯一副本；死 label 的活由跨窗口判活
 *    另行处理）。
 *
 * 本次会话的草稿永不自动清；已归档但**未处理**的崩溃副本也永不自动清
 * ——否则「很久没打开」就等于自动丢用户内容。`pinned` 一律豁免。
 * `exclude` 是本次刚恢复的 path（内容此刻只在编辑器里）。
 *
 * 另外按设计 §8.3 回收旧归档：`fullyHandled=true`、超 TTL、归档自证 `draftsEnumerated === true`、
 * **且该会话的草稿已全部不在磁盘上**才删。未 fullyHandled 的归档是「哪些草稿已处理」的唯一
 * 账本；删除失败、本次刚恢复（`exclude`）或合并进已打开 tab 的草稿仍占着副本，账本一删它们
 * 就成了永久孤儿。缺 `draftsEnumerated` 的旧归档（旧版枚举会在草稿读失败时静默漏掉它）与
 * `=== false` 一律不回收：它们的 `draftPaths` 不能证明「没有漏掉的草稿」，回收就可能造孤儿。
 *
 * 末尾执行一次总量配额校准（`enforceDraftQuota`：32MB / 按 `updatedAt` LRU 淘汰已 handled
 * 的崩溃会话副本），上一次会话可能留下超过上限的副本。
 *
 * 返回删除的**草稿**条数；归档回收与配额淘汰都不计入。
 */
export async function cleanupExpiredDrafts(
  now = Date.now(),
  ttlMs = DRAFT_TTL_MS,
  options: { exclude?: Set<string> } = {},
): Promise<number> {
  const drafts = await listDrafts();
  const crashes = await crashedFiles();
  const archived = new Map<string, CrashedSession>();
  for (const { data } of crashes) archived.set(data.sessionId, data);
  const current = currentSessionId();

  const expired = drafts.filter((d) => {
    if (d.pinned || d.updatedAt <= 0 || now - d.updatedAt <= ttlMs) return false;
    if (options.exclude?.has(d.tabPath)) return false;
    if (!d.sessionId || d.sessionId === current) return false;
    const crash = archived.get(d.sessionId);
    // 没有归档（归档写失败 / 旧版本残留 / 死 label）：一律保留——无法证明它不是
    // 用户唯一的副本；宁可占盘也不误删。孤儿判定只走「有归档且带账」这一条
    if (!crash) return false;
    // 有归档：只在「用户已处理这条」时清
    if ((crash.handledDraftIds ?? []).includes(d.tabPath)) return true;
    // 归档带着那次会话的 tab 账、且这条草稿的 tab 不在其中 → 会话结束时这个 tab
    // 已经关了（丢弃 / 保留后关闭），残留只可能是删除失败；保留的副本是 pinned，
    // 上面已经滤掉。缺 tabs 的旧归档一律不动（无法证明）。
    if (!Array.isArray(crash.tabs)) return false;
    // 账比草稿旧：账里没有它可能只是还没写（1s 防抖 + 新开 tab），不能判孤儿
    const tabsSavedAt = crash.tabsSavedAt ?? 0;
    if (tabsSavedAt < d.updatedAt) return false;
    // 站内改名只换 path、docId 不变：两条路径必须认成同一份文档，否则改名后的
    // 旧路径草稿会被当成「tab 已关闭」的残留删掉（未处理的崩溃副本永不该自动清）
    return !crash.tabs.some((tab) => tab.path === d.tabPath || (!!d.docId && tab.docId === d.docId));
  });
  const removed = expired.length === 0 ? 0 : await discardDrafts(expired);

  // 归档回收的前提比「fullyHandled + 超 TTL」更严：该会话的草稿必须真的都不在磁盘上。
  // `discardDrafts` 只返回成功条数、失败被吞，`exclude` 又会让本次刚恢复的草稿留下来；
  // 只看 fullyHandled 就删账本，这些残留草稿之后会落进 `!crash` 分支永久保留。
  const reclaimable = crashes.filter(({ data, mtimeUs }) => {
    if (!data.fullyHandled) return false;
    // 归档必须「自证」枚举完整才可能回收：`draftsEnumerated` 只有本版本归档时才会写 true。
    // 旧归档缺该字段，其 `draftPaths` 是旧版 `listDrafts()` 静默漏掉读失败草稿后的快照，
    // 即使非空也不能证明「该会话的草稿已全部不在磁盘」；漏掉的那条一旦失去账本就落进
    // `!crash` 分支永久不再清理。同理 `draftsEnumerated === false` 也一律保留账本。
    if (data.draftsEnumerated !== true) return false;
    const stampedAt = data.archivedAt > 0
      ? data.archivedAt
      : mtimeUs > 0
        ? Math.floor(mtimeUs / 1000)
        : 0;
    return stampedAt > 0 && now - stampedAt > ttlMs;
  });
  if (reclaimable.length > 0) {
    let alive: Set<string> | null = null;
    try {
      const { drafts: draftsDir } = await sessionPaths();
      alive = new Set(
        (await io.listDir(draftsDir)).filter((e) => !e.isDir).map((e) => e.name),
      );
    } catch (err) {
      // 列不出草稿目录就不回收：宁可多留账本，也不能让残留草稿变孤儿
      console.warn("[recovery] 列出草稿目录失败，跳过旧归档回收:", err);
    }
    if (alive) {
      const present = alive;
      for (const { file, data } of reclaimable) {
        let stillPresent: boolean;
        try {
          // 显式校验每条路径为非空字符串再映射，防止 encodeURIComponent 将 null/number/object
          // 隐式转成字符串后查无此文件，绕过坏归档保护而删掉损坏账本
          const keys = data.draftPaths.map((p) => {
            if (typeof p !== "string" || p.length === 0) {
              throw new TypeError(`invalid draft path: ${String(p)}`);
            }
            return draftFileKey(p);
          });
          // 该会话还有草稿在磁盘上（删除失败 / 本次刚恢复 / pinned / 未 handled）→ 账本必须留着。
          // 未命名 tab 的文件名在键后带随机后缀，按前缀匹配，否则会漏判「副本还在」
          const names = [...present];
          stillPresent = keys.some(
            (k) => present.has(`${k}.json`) || names.some((n) => n.startsWith(`${k}-`)),
          );
        } catch (err) {
          // 坏归档里的路径算不出文件名（如孤立代理项、非字符串或空字符串）：不回收，等人工处理
          console.warn("[recovery] 归档 draftPaths 无法映射为文件名，跳过回收:", file, err);
          continue;
        }
        if (stillPresent) continue;
        try {
          await io.deletePath(file);
        } catch (err) {
          // 删不掉就留到下次；清理是尽力而为，但不能静默吞掉
          console.warn("[recovery] 旧归档删除失败，保留到下次清理:", file, err);
        }
      }
    }
  }
  // 启动清理顺带做一次总量校准：上一次会话可能留下超过 32MB 的副本
  await enforceDraftQuota();
  // 顺带清孤儿临时文件（原子写崩溃残留）：只删超过 TTL 的，见 cleanupOrphanTemps
  await cleanupOrphanTemps(now, ttlMs);
  return removed;
}

/**
 * 草稿的 LRU 排序键：`updatedAt`（最近一次写入）。
 *
 * 设计写的是 last-access，但候选只包含「用户已处理过、副本因删除失败留下的」crashed
 * 会话草稿——处理之后不会再有访问把它推新；启动时的列表读取若刷新时间戳，反而会把
 * 全部候选重置成当前时间、让 LRU 失效。对这批只写不读的副本，写入时间就是最后活跃
 * 时间，故直接用 `updatedAt`，不再维护一个与它恒等的镜像字段。
 */
function draftAccessTime(draft: RecoverableDraft): number {
  return draft.updatedAt;
}

/**
 * 总量配额（#409 第二片）：`drafts/` 总字节超过 32MB 时，按最近写入时间（LRU）淘汰
 * **已 handled 的 crashed 会话副本**。返回删除条数。
 *
 * 白名单（永不淘汰）：本次会话的未保存副本（用户还在编辑）、`pinned`、
 * 未被用户处理过的 crash 副本、没有归档归属的孤儿（无法判定是否已处理）。
 * 只删文件、不回写归档账本：`handledDraftIds` 记录的是「用户已处理」，
 * 副本被淘汰不代表处理事实失效；归档回收另有 `drafts/` 残留检查兜底。
 *
 * 成本控制：先列 `recovery/` 根一次、再每个 label 的 `drafts/` 各列一次求和
 * （1 + N 次 IPC，只取 `size` 不读正文）；**没超上限就直接返回**。
 *
 * 饱和态（设计 §8.3）：一轮淘汰后仍超上限（可淘汰预算 + 枚举不完整窗口的已知字节；
 * 候选耗尽 / 删除失败 / 全是受保护副本）时，经 `syncDraftQuotaState` 置饱和态——
 * `writeDraftNow` 随即停止为盘上尚无副本的新文档建副本并一次性提示；配额回到上限内的
 * 下一轮检查会自动解除。
 *
 * 32MB 是跨所有窗口 label 的**桌面总量**，不是每个窗口各一份。
 */
export async function enforceDraftQuota(): Promise<number> {
  if (!isTauri()) return 0;
  let base: string;
  let root: string;
  try {
    base = await io.appDataDir();
    root = recoveryRootFrom(base);
  } catch (err) {
    // 解析不出恢复区根：宁可这次不淘汰，也不能凭猜测删副本
    console.warn("[recovery] 解析恢复区路径失败，跳过总量配额检查:", err);
    return 0;
  }

  // 32MB 是**桌面总量**：各窗口按 label 各占一个子目录，只算当前窗口会让
  // 上限随窗口数线性放大，残留的旧 label 副本也永远不计数。
  let labels: string[];
  try {
    const entries = await io.listDir(root);
    labels = entries.filter((e) => e.isDir).map((e) => e.name);
  } catch (err) {
    console.warn("[recovery] 读取恢复区目录失败，跳过总量配额检查:", err);
    return 0;
  }
  await ensureWindowLabel();
  const currentLabel = currentWindowLabel();
  if (!labels.includes(currentLabel)) labels.push(currentLabel);

  // 第一轮只做目录统计（每个窗口一次 listDir），不读任何正文
  const windows: Array<{
    label: string;
    dir: string;
    draftsDir: string;
    sizes: Map<string, number>;
    /** 该窗口 `drafts/` 里现有的全部草稿文件名：饱和态下判断「盘上是否已有副本」 */
    files: Set<string>;
    bytes: number;
  }> = [];
  let total = 0;
  /** 首轮有窗口目录列不出来：其字节**完全未知**，total 不能用来解除饱和态（见 syncDraftQuotaState） */
  let incomplete = false;
  /** 二轮枚举不完整窗口的**已知**字节（首轮 size 求和）：不进淘汰预算，但文件仍在盘上，要计入饱和判据 */
  let droppedBytes = 0;
  for (const label of labels) {
    const paths = pathsForLabel(base, label);
    try {
      const entries = (await io.listDir(paths.drafts)).filter(
        (e) => !e.isDir && e.name.endsWith(".json"),
      );
      // 只统计拿到真实字节数的条目：缺 size 的条目既不能算总量、也不能当候选
      // （兜成 0 会让「删了却不减总量」，进而多删后面的候选）
      const sizes = new Map(
        entries
          .filter((e) => Number.isFinite(e.size) && Number(e.size) >= 0)
          .map((e) => [e.name, Number(e.size)] as const),
      );
      let bytes = 0;
      for (const size of sizes.values()) bytes += size;
      total += bytes;
      windows.push({
        label,
        dir: paths.dir,
        draftsDir: paths.drafts,
        sizes,
        files: new Set(entries.map((e) => e.name)),
        bytes,
      });
    } catch (err) {
      // 单个窗口目录列不出来：只跳过它，总量按已知部分判定。少算只会少删（淘汰方向安全），
      // 但作为写入侧闸门会 fail-open 成「没超额」——所以它只在从未饱和过的进程上允许判为
      // 未超额，已置位的饱和态不得据此解除（见 syncDraftQuotaState 的 incomplete 参数）
      incomplete = true;
      console.warn("[recovery] 读取草稿目录失败，跳过该窗口的总量统计:", label, err);
    }
  }
  const currentWindowFiles = windows.find((w) => w.label === currentLabel)?.files ?? null;
  if (total <= draftTotalBytes()) {
    // 未超上限（或已回到上限内）：解除饱和态，新文档恢复建副本
    syncDraftQuotaState({ saturated: false, draftFiles: currentWindowFiles, incomplete });
    return 0;
  }

  const current = currentSessionId();
  const candidates: Array<{
    file: string;
    /** 所属窗口的文件名集合：删除成功后同步，饱和态的「盘上已有副本」判断不拿过期快照 */
    files: Set<string>;
    fileName: string;
    size: number;
    access: number;
    /** 快照时这份草稿归属的会话：删除前用它判断文件有没有被任何窗口重写 */
    sessionId: string;
  }> = [];
  for (const { label, dir, draftsDir, sizes, files, bytes } of windows) {
    // 超了才需要会话归属；某个窗口枚举不完整只跳过该窗口，其余窗口仍可淘汰
    const { drafts, enumerated } = await listDraftsDetailed(draftsDir);
    if (!enumerated) {
      // 这一层没有候选，它的字节也不能再占淘汰预算：否则其它窗口的可删副本会被删光
      // 也回不到上限内（跨窗口 LRU 失真、删得比必要多）。
      // 但字节是首轮 size 求和的**已知**值、文件仍在盘上——饱和判据必须加回去，
      // 否则「低估值 ≤ 上限」会让写入侧 fail-open，盘上超限却继续无限建副本。
      total -= bytes;
      droppedBytes += bytes;
      console.warn("[recovery] 草稿枚举不完整，跳过该窗口的总量淘汰:", label);
      continue;
    }
    const archives = await crashedFiles(dir);
    const handledBySession = new Map<string, Set<string>>();
    for (const { data } of archives) {
      if (!data.sessionId) continue;
      const set = handledBySession.get(data.sessionId) ?? new Set<string>();
      for (const p of data.handledDraftIds ?? []) {
        if (typeof p === "string" && p.length > 0) set.add(p);
      }
      handledBySession.set(data.sessionId, set);
    }
    const sep = sepOf(draftsDir);
    for (const draft of drafts) {
      // 本次会话的副本永不淘汰（窗口自己的活草稿）
      if (!draft.sessionId || draft.sessionId === current || draft.pinned) continue;
      if (!handledBySession.get(draft.sessionId)?.has(draft.tabPath)) continue;
      // 文件名以枚举读到的 `draftId` 为准：未命名 tab 的键带随机后缀，按 tabPath
      // 反推会漏掉这些副本（它们也不该被当候选淘汰，但缺 size 时不能兜 0）
      const fileName = `${draft.draftId}.json`;
      const size = sizes.get(fileName);
      if (size === undefined) continue;
      candidates.push({
        file: `${draftsDir}${sep}${fileName}`,
        files,
        fileName,
        size,
        access: draftAccessTime(draft),
        sessionId: draft.sessionId,
      });
    }
  }

  // 最久未访问的先淘汰；删到刚好回到上限内即停，不多删
  candidates.sort((a, b) => a.access - b.access);
  let removed = 0;
  for (const candidate of candidates) {
    if (total <= draftTotalBytes()) break;
    // 文件名只由 tabPath 决定，跨会话、跨窗口同名：枚举快照之后该 path 可能已被
    // **任意一个窗口**的防抖写覆盖（不只是本窗口）。删之前比对快照里的 sessionId，
    // 变了就说明这份文件已经换成别人的活副本，不能删。
    try {
      const raw = await io.readTextFile(candidate.file);
      const parsed = JSON.parse(raw) as { sessionId?: unknown };
      if (parsed?.sessionId !== candidate.sessionId) {
        console.warn("[recovery] 候选草稿已被重写，跳过淘汰:", candidate.file);
        continue;
      }
    } catch (err) {
      // 读不出来（已被删/损坏）就不动它：宁可总量多留，也不删无法确认归属的文件
      console.warn("[recovery] 候选草稿无法复核归属，跳过淘汰:", candidate.file, err);
      continue;
    }
    try {
      await io.deletePath(candidate.file);
      total -= candidate.size;
      candidate.files.delete(candidate.fileName);
      removed += 1;
    } catch (err) {
      // 删不掉就跳过：总量可能仍超，但不能因此中断或抛给调用方
      console.warn("[recovery] 草稿淘汰失败，保留到下次配额检查:", candidate.file, err);
    }
  }
  // 淘汰完仍超上限（候选耗尽 / 删除失败 / 全是受保护副本）→ 置饱和态：
  // 写入侧停止为新文档建副本并一次性提示；下一轮检查回到上限内会自动解除。
  // 饱和判据用「可淘汰预算 + 枚举不完整窗口的已知字节」：磁盘真实占用超限就该饱和，
  // 不能因为一部分文件无法归属会话就假装没超（那部分字节同样占着 32MB）
  syncDraftQuotaState({
    saturated: total + droppedBytes > draftTotalBytes(),
    draftFiles: currentWindowFiles,
    incomplete,
  });
  if (removed > 0) {
    const mb = Math.round(draftTotalBytes() / (1024 * 1024));
    console.warn(`[recovery] 草稿总量超过 ${mb}MB，已淘汰 ${removed} 份已处理的崩溃副本`);
  }
  return removed;
}
