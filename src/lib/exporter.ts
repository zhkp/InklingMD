// 导出功能：HTML / PDF / PNG / 富文本复制
//
// 四路共用同一条产出管线（#372 + #373 一起设计，避免每种格式各清一遍、口径漂移）：
//   ① `buildExportSnapshot`：克隆编辑器 DOM，**结构性清除**编辑态控件；代码块 /
//      frontmatter / Mermaid 的内容改以 ProseMirror 文档为准重建
//      （CodeMirror 按视口虚拟化行、Mermaid 视口外不渲染，克隆 DOM 都不完整）。
//   ② `ExportResourceProcessor`：把 `asset:` / `asset.localhost` 运行时地址换成可移植形式。
//   ③ 各格式按自己的**落点**决定 inline 还是 sidecar：只有桌面端 HTML 导出有磁盘落点，
//      PDF（桌面端当前 WebView 打印副本 / 浏览器独立打印窗口）/ PNG（离屏容器）/
//      剪贴板（外部程序）一律内联。
//   ④ 剪贴板专属后处理（仅 copyRichText）：flattenTaskItemsForClipboard 展开任务项块级
//      包装并抑制无序任务项的 UA 列表圆点（无应用 CSS 时静态复选框与正文同行）；
//      HTML / PDF / PNG 保持带样式网格布局。
//
// HTML：内联**当前文档的样式表**（含当前主题），打包成独立可打开的 html 文件；
//       桌面端超过内联预算的大资源旁挂到 `<name>_assets/` 并写相对路径。
// PDF：桌面端在当前 WebView 注入只用于打印的副本（@media print 隐藏应用本体），
//       由 WebView2 原生打印面板完成「另存为 PDF / 打印」；浏览器端打开独立打印窗口。
//       两条路径都在图片解码就绪后再触发打印（#495：桌面端不再依赖 window.open）。
// 这样不依赖外部 Pandoc，绿色版开箱即用。
// #226：独立文档的主题跟随与「打印不裁切」口径见 `./exportTheme.ts`。

import type { Editor } from "@milkdown/kit/core";
import { editorViewCtx } from "@milkdown/kit/core";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { save } from "@tauri-apps/plugin-dialog";
import { flushMarkdownPublishersForPath } from "../components/Editor/markdown-publisher";
import { flushActiveHydration } from "../components/Editor/tab-editor-cache";
import { useWorkspace } from "../store/workspace";
import { createDir, resolvePathFromDocument, writeBinaryFile } from "./fs";
import { showMessage } from "./dialogs";
import { copyPlainText } from "./clipboard";
import { parseOutline } from "./outline";
import {
  buildThemedStandaloneHTML,
  collectDocumentCss,
  currentThemeDescriptor,
} from "./exportTheme";
import { buildExportSnapshot, flattenTaskItemsForClipboard } from "./exportSnapshot";
import {
  ExportResourceProcessor,
  findRuntimeUrls,
  formatResourceWarnings,
  processDomResources,
  type ResourceMode,
} from "./exportResources";
import { disposePrintArtifacts, mountPrintRoot, type MountedPrintRoot } from "./exportPrint";
import { useExportFeedback, type PdfFeedbackActions } from "../store/exportFeedback";
import {
  pdfEmptyContentError,
  pdfPopupBlockedError,
  pdfPopupClosedError,
  pdfPopupOpenFailedError,
  pdfPopupWriteFailedError,
  pdfPrepareFailedError,
  pdfPrintFailedError,
  pdfPrintUnavailableError,
} from "./pdfErrors";

/** 离屏容器 / 打印副本 / 独立打印窗口里等待图片加载解码的上限（沿用 3s 实测口径） */
const IMAGE_WAIT_MS = 3000;

/** 一次导出的备料结果：正文克隆 + 该次导出的资源处理器 */
interface PreparedExport {
  /** 已清理编辑态控件、已完成资源可移植化改写的正文根元素（克隆，不是编辑器的 DOM） */
  root: HTMLElement;
  processor: ExportResourceProcessor;
  /** 快照阶段的可读降级告知（Mermaid / 公式未渲染） */
  notes: string[];
}

/**
 * 产出导出正文：① 清理编辑态控件并按文档重建内容 → ② 资源可移植化改写。
 *
 * `mode` 由落点决定：只有桌面端 HTML 导出能把大资源旁挂到磁盘，其余三路一律内联。
 * sidecar 模式必须**先**拿到最终保存路径：旁挂目录名跟随用户实际保存的文件名
 * （对话框里可能改名），落点不同目录名就不同。
 */
async function prepareExportBody(
  getEditor: () => Editor | undefined,
  mode: ResourceMode,
  sidecarDir?: string,
  isCancelled?: () => boolean,
): Promise<PreparedExport | null> {
  if (isCancelled?.()) return null;
  const editor = getEditor();
  if (!editor) return null;
  const view = editor.action((ctx) => {
    const v = ctx.get(editorViewCtx);
    // 只补齐被导出编辑器的水合（#431 评审）：产物只克隆它的 DOM/doc，
    // 分屏另一侧的大文档不该为一次导出被同步插完。
    flushActiveHydration(v);
    return v;
  });
  if (!view) return null;

  const snapshot = await buildExportSnapshot({
    liveRoot: view.dom,
    doc: view.state.doc,
    nodeDOM: (pos) => view.nodeDOM(pos),
    // 等待 KaTeX 的那一两秒里用户仍可能继续打字：克隆前的文档/位置必须重新读，
    // 否则「旧文档的位置 + 新 DOM 的元素」会按错位的下标重建块。
    getState: () => ({ doc: view.state.doc, nodeDOM: (pos) => view.nodeDOM(pos) }),
  });
  if (isCancelled?.()) return null;
  const processor = new ExportResourceProcessor({
    mode,
    documentPath: useWorkspace.getState().currentFile ?? "",
    sidecarDir,
  });
  await processDomResources(snapshot.root, processor);
  if (isCancelled?.()) return null;
  return { root: snapshot.root, processor, notes: snapshot.notes };
}

/** 当前文件名（去掉扩展名），作为导出文件默认名 */
function getBaseName(): string {
  const f = useWorkspace.getState().currentFile;
  if (!f) return "untitled";
  return f.split(/[\\/]/).pop()!.replace(/\.md$/i, "") || "untitled";
}

/**
 * 导出/复制只读当前文档：先发布它的待发编辑，需读 store 正文的入口
 * （复制 Markdown / Word / 大纲 / 富文本纯文本回退）因此拿到最新内容。
 * 分屏停在自己的文件上，不该为一次导出被顺带同步全文序列化（#438）。
 */
function flushExportSourcePublisher(): void {
  const { activeTabPath } = useWorkspace.getState();
  if (activeTabPath) flushMarkdownPublishersForPath(activeTabPath);
}

/** 保存对话框返回的路径 → 去掉目录与 `.html` 后缀的文件名（旁挂目录以此命名） */
function savedBaseName(path: string): string {
  return path.split(/[\\/]/).pop()!.replace(/\.html?$/i, "") || "untitled";
}

/**
 * 生成导出用的独立 HTML 文档（#226 §4.2）：
 * - 内联**当前文档的样式表**（原样、保持顺序，含各表的 `@layer` 归属）→ 主题/自定义 CSS 一并跟随；
 * - 样式表里的 `url()`（主题字体、背景图）同样经处理器改写，否则产物离开应用即缺字体（#372）；
 * - 层序声明与 `index.html` 同句；纸张骨架未分层且只写结构属性（不盖主题颜色）；
 * - 正文包回 `.editor-scroll > .milkdown`，并在 `<html>` 上写 `data-theme` / `data-theme-id`。
 */
async function buildStandaloneHTML(
  prepared: PreparedExport,
  bodyHTML: string,
  title: string,
): Promise<string> {
  const sheets = await collectExportCss(prepared.processor);
  return buildThemedStandaloneHTML(bodyHTML, title, sheets, currentThemeDescriptor(), escapeHTML);
}

/** 收集当前文档的样式表并做资源可移植化改写 */
async function collectExportCss(processor: ExportResourceProcessor): Promise<string[]> {
  const { sheets, skipped } = await collectDocumentCss();
  if (skipped.length > 0) {
    // 不静默：取不到样式表时给出可排查线索（导出产物会少那部分样式）
    console.warn(`[export] ${skipped.length} 个样式表未能内联：${skipped.join("; ")}`);
  }
  const out: string[] = [];
  for (const sheet of sheets) out.push(await processor.processCss(sheet));
  return out;
}

/**
 * 导出结束后的统一告知：资源降级 + 快照降级 + 兜底探针命中，全部可见。
 * 「静默产出不完整的导出」比多一次弹窗糟糕得多（#372/#373 验收口径）。
 */
async function reportDegradation(prepared: PreparedExport, artifact: string): Promise<void> {
  const unique = collectDegradationLines(prepared, artifact);
  if (unique.length === 0) return;
  try {
    await showMessage(formatResourceWarnings(unique), { kind: "warning" });
  } catch {
    // 告知失败不改变导出/复制结果：产物已经写出，不能因为弹窗异常再报一次失败
  }
}

/** 收集本次导出的可读降级告知（PDF 弹窗内展示，其余格式走 reportDegradation） */
function collectDegradationLines(prepared: PreparedExport, artifact?: string): string[] {
  const lines = [
    ...prepared.processor.warnings.map((w) => `${w.ref}：${w.reason}`),
    ...prepared.notes,
    ...(artifact
      ? findRuntimeUrls(artifact).map(
          (url) => `${url}：仍指向应用运行时地址，离开本应用后无法加载`,
        )
      : []),
  ];
  return [...new Set(lines)];
}

/**
 * 把超过内联预算的大资源写到 HTML 旁的 `<name>_assets/`。
 * HTML 因此仍可独立分发（整个目录一起拷走即可），又不必把大图 base64 进文本。
 */
async function writeSidecars(
  htmlPath: string,
  sidecarDir: string,
  prepared: PreparedExport,
): Promise<void> {
  const { sidecars, warnings } = prepared.processor;
  if (sidecars.length === 0) return;
  let dirPath: string;
  try {
    dirPath = await resolvePathFromDocument(htmlPath, sidecarDir);
  } catch (e) {
    // 路径解析失败时 HTML 已经写出：不能整次导出抛错，逐条登记不落盘的资源
    const reason = `旁挂资源目录路径解析失败（${e instanceof Error ? e.message : String(e)}）`;
    for (const file of sidecars) warnings.push({ ref: file.relativeUrl, reason });
    return;
  }
  try {
    await createDir(dirPath);
  } catch {
    // 目录已存在即可（重复导出到同一位置）；真正的权限/IO 问题会在下面的写入里报出来
  }
  for (const file of sidecars) {
    let target: string;
    try {
      target = await resolvePathFromDocument(htmlPath, ...file.relativePath.split("/"));
    } catch (e) {
      warnings.push({
        ref: file.relativeUrl,
        reason: `旁挂资源路径解析失败（${e instanceof Error ? e.message : String(e)}）`,
      });
      continue;
    }
    try {
      await writeBinaryFile(target, file.data);
    } catch (e) {
      warnings.push({
        ref: file.relativeUrl,
        reason: `写入旁挂资源失败（${e instanceof Error ? e.message : String(e)}）`,
      });
    }
  }
}

/**
 * 等待容器内所有 `<img>` 加载/解码完成（带超时保护）。
 * 导出产物里的本地图片已内联为 data URL，解码很快；远程图片受网络影响，
 * 故必须有超时——导出不能无限等待。
 *
 * @returns `true`：预算内全部图片已加载并解码完成（无图也算完成）；
 *          `false`：超时仍有图片未完结。PDF 两路（桌面打印副本 / 浏览器弹窗）会据此
 *          追加可见降级告知，不把超时当成就绪；PNG 导出沿用既有的有界等待后继续截图。
 */
export async function waitForImages(root: ParentNode, timeoutMs: number): Promise<boolean> {
  const images = Array.from(root.querySelectorAll("img"));
  if (images.length === 0) return true;
  /** 超时要能中止仍在等待的监听，避免从不触发的 load/error 永久挂着 */
  const aborts: (() => void)[] = [];
  const tasks = images.map((img) => {
    const decode = () => ("decode" in img ? img.decode().catch(() => {}) : Promise.resolve());
    // `complete` 已为 true 但 `naturalWidth === 0` 是**加载失败**：load/error 事件
    // 早已错过，再挂监听只会白等满超时（每张坏图 3s）
    if (img.complete) return decode();
    return new Promise<void>((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        img.removeEventListener("load", finish);
        img.removeEventListener("error", finish);
        void decode().then(resolve);
      };
      const abort = () => {
        if (done) return;
        done = true;
        img.removeEventListener("load", finish);
        img.removeEventListener("error", finish);
        resolve();
      };
      img.addEventListener("load", finish);
      img.addEventListener("error", finish);
      aborts.push(abort);
    });
  });
  // 返回是否在预算内全部完结：超时返回 false，由调用方作为可见降级告知（不静默当就绪）
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => {
      for (const abort of aborts) abort();
      resolve(false);
    }, timeoutMs);
  });
  const allReady = Promise.all(tasks).then(() => true);
  const result = await Promise.race([allReady, timedOut]);
  // 全部就绪（或提前失败）时清掉未触发的超时计时器，避免 3s 悬挂定时器
  if (timer !== undefined) clearTimeout(timer);
  return result;
}

function escapeHTML(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** 导出为 HTML 文件（保存到用户选择的位置） */
export async function exportHTML(
  getEditor: () => Editor | undefined,
): Promise<void> {
  flushExportSourcePublisher();
  const name = getBaseName();
  const desktop = isTauri();
  // 先问落点再备料：用户取消时不该白读一遍全部图片字节。
  const path = desktop
    ? await save({
        defaultPath: `${name}.html`,
        filters: [{ name: "HTML", extensions: ["html"] }],
      })
    : null;
  if (desktop && !path) return; // 用户取消：不产生任何文件

  // 旁挂目录名跟随**最终保存的文件名**：用户可能在对话框里改名，
  // 目录若仍按文档名，就会出现 `final.html` + `report_assets/` 的错配，
  // 且两份不同文档同名导出时会共用同一个目录、互相覆盖同名资源。
  const sidecarDir = `${(desktop && path ? savedBaseName(path) : name)}_assets`;

  const prepared = await prepareExportBody(getEditor, desktop ? "sidecar" : "inline", sidecarDir);
  if (!prepared) return;
  const bodyHTML = prepared.root.innerHTML;
  if (!bodyHTML) return;
  const fullHTML = await buildStandaloneHTML(prepared, bodyHTML, name);

  if (desktop) {
    // 导出产物「丢了能重做」，不必掉电保证：省掉数据 + 目录两次 fsync
    await invoke<void>("write_text_file", {
      filePath: path,
      content: fullHTML,
      durability: "none",
    });
    await writeSidecars(path!, sidecarDir, prepared);
  } else {
    // 浏览器：触发下载
    downloadBlob(new Blob([fullHTML], { type: "text/html" }), `${name}.html`);
  }
  await reportDegradation(prepared, fullHTML);
}

/** PDF 导出的备料结果（独立打印窗口与当前窗口打印共用） */
interface PdfContent {
  prepared: PreparedExport;
  bodyHTML: string;
  name: string;
}

/** 统一错误详情文本：异常保留名称 / 消息 / 栈，非异常原样转字符串 */
function pdfErrorDetail(error: unknown): string {
  if (error instanceof Error) {
    return `${error.name}: ${error.message}${error.stack ? `\n${error.stack}` : ""}`;
  }
  return String(error);
}

/** 等一帧，让进度态先渲染出来再进入阻塞式系统打印面板 */
function nextPaint(): Promise<void> {
  return new Promise((resolve) => {
    const raf = (globalThis as { requestAnimationFrame?: (cb: () => void) => number })
      .requestAnimationFrame;
    if (typeof raf !== "function") {
      setTimeout(resolve, 0);
      return;
    }
    // 后台标签 / 弹窗抢占焦点时 rAF 可能被节流：50ms 兜底保证打印一定触发
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = () => {
      if (timer !== undefined) clearTimeout(timer);
      resolve();
    };
    timer = setTimeout(finish, 50);
    // rAF 是 Window 的方法：脱离 receiver 调用在浏览器/WebView2 会抛 Illegal invocation
    raf.call(globalThis, finish);
  });
}

/**
 * 一次 PDF 导出的取消令牌（#516 复审）。
 * 令牌只负责置 `cancelled` 并通知监听器（清理打印副本 / 关闭孤立窗口 / 解除等待），
 * 不直接操作 store 或 DOM；反馈弹窗关闭与 inert/焦点还原由组件取消按钮的 `dismiss()` 完成。
 * 导出流程在每个 await 后检查 `cancelled`，丢弃结果，不进入 done/error，也不触发 window.print。
 */
interface PdfCancelToken {
  cancelled: boolean;
  cancel: () => void;
  onCancel: (listener: () => void) => () => void;
}

function createPdfCancelToken(): PdfCancelToken {
  const listeners = new Set<() => void>();
  const token: PdfCancelToken = {
    cancelled: false,
    cancel: () => {
      if (token.cancelled) return;
      token.cancelled = true;
      for (const listener of Array.from(listeners)) {
        listeners.delete(listener);
        try {
          listener();
        } catch {}
      }
    },
    onCancel: (listener) => {
      if (token.cancelled) {
        listener();
        return () => {};
      }
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
  return token;
}

/** 产出 PDF 正文：内联资源（打印落点没有磁盘目录）；取消后返回 null 交由调用方静默退出 */
async function preparePdfContent(
  getEditor: () => Editor | undefined,
  token?: PdfCancelToken,
): Promise<PdfContent | null> {
  if (token?.cancelled) return null;
  const prepared = await prepareExportBody(
    getEditor,
    "inline",
    undefined,
    token ? () => token.cancelled : undefined,
  );
  if (token?.cancelled) return null;
  if (!prepared) return null;
  const bodyHTML = prepared.root.innerHTML;
  if (!bodyHTML) return null;
  return { prepared, bodyHTML, name: getBaseName() };
}

/**
 * 独立打印窗口的等待页：跟随当前主题，不出现刺眼白屏。
 * 主题 CSS 变量属于不可信输入：只把静态骨架写进文档，token 值经 CSSOM
 * `style.setProperty` 落到文档根（不拼进 HTML 文本，`</style>` 之类值无法截断文档）。
 */
const PREPARING_POPUP_CSS = `
html, body { height: 100%; margin: 0; }
body {
  display: grid;
  place-items: center;
  background: var(--pdf-bg, canvas);
  color: var(--pdf-fg, CanvasText);
  font-family: var(--pdf-ui, system-ui, sans-serif);
}
.prepare-card {
  max-width: 420px;
  padding: 28px 30px;
  border: 1px solid var(--pdf-border, transparent);
  border-radius: 18px;
  text-align: center;
}
.prepare-kicker {
  font-size: 11px;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: var(--pdf-muted, CanvasText);
  margin-bottom: 10px;
}
.prepare-title {
  margin: 0 0 10px;
  font-family: var(--pdf-display, Georgia, serif);
  font-size: 24px;
  font-weight: 600;
}
.prepare-desc {
  margin: 0 0 18px;
  font-size: 13px;
  line-height: 1.7;
  color: var(--pdf-muted, CanvasText);
}
.prepare-bar {
  height: 3px;
  border-radius: 999px;
  overflow: hidden;
  background: var(--pdf-border, transparent);
}
.prepare-bar span {
  display: block;
  width: 38%;
  height: 100%;
  border-radius: inherit;
  background: var(--pdf-accent, CanvasText);
  animation: prepare-sweep 1.35s ease-in-out infinite;
}
@keyframes prepare-sweep {
  from { transform: translateX(-110%); }
  to { transform: translateX(275%); }
}
@media (prefers-reduced-motion: reduce) {
  .prepare-bar span { animation: none; width: 100%; }
}
`;

function buildPdfPreparingShell(title: string): string {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${escapeHTML(title)} — 正在准备 PDF</title>
<style>${PREPARING_POPUP_CSS}</style>
</head>
<body>
<main class="prepare-card" role="status" aria-live="polite">
  <div class="prepare-kicker">InklingMD · PDF</div>
  <h1 class="prepare-title">正在准备 PDF…</h1>
  <p class="prepare-desc">正在整理版式与本地图片，完成后会自动打开打印窗口。</p>
  <div class="prepare-bar" aria-hidden="true"><span></span></div>
</main>
</body>
</html>`;
}

/** 写入主题化等待页：静态骨架 + CSSOM 注入当前主题 token */
function writePreparingPopup(win: Window, title: string): void {
  const doc = win.document;
  doc.open();
  doc.write(buildPdfPreparingShell(title));
  doc.close();
  try {
    const html = doc.documentElement;
    if (!html?.style || typeof html.style.setProperty !== "function") return;
    const styles = getComputedStyle(document.documentElement);
    const token = (name: string) => styles.getPropertyValue(name).trim();
    html.style.setProperty("--pdf-bg", token("--editor-bg") || "canvas");
    html.style.setProperty("--pdf-fg", token("--text") || "CanvasText");
    html.style.setProperty("--pdf-muted", token("--text-muted") || "CanvasText");
    html.style.setProperty("--pdf-accent", token("--accent") || "CanvasText");
    html.style.setProperty("--pdf-border", token("--border") || "transparent");
    html.style.setProperty("--pdf-display", token("--display-font") || "Georgia, serif");
    html.style.setProperty("--pdf-ui", token("--content-font") || "system-ui, sans-serif");
  } catch {
    // 主题 token 读取失败退回静态骨架的系统色，不影响等待页可用
  }
}

function writePopupDocument(win: Window, html: string): void {
  win.document.open();
  win.document.write(html);
  win.document.close();
}

/** 弹窗被用户关闭的信号（与写文档失败区分分类） */
class PopupClosedError extends Error {
  constructor() {
    super("打印窗口已关闭");
    this.name = "PopupClosedError";
  }
}

type WindowLoadOutcome = "loaded" | "timeout" | "closed";

/**
 * 等独立窗口里的文档进入 load（就绪则立即返回）。
 * 加超时 + pagehide/closed 轮询：文档含慢/不可达外部资源时不能无限等 load，
 * 用户提前关闭窗口时要立即收敛，否则进度弹窗会卡在「等待资源就绪」。
 *
 * @returns `"loaded"`：load 正常完成；`"timeout"`：超时未完成（调用方须作为可见降级
 *          告知，不能静默当就绪打印缺图 PDF）；`"closed"`：pagehide / 关窗 / 读取异常。
 */
function waitForWindowLoad(win: Window, timeoutMs: number): Promise<WindowLoadOutcome> {
  return new Promise((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let poll: ReturnType<typeof setInterval> | undefined;
    const onLoad = () => finish("loaded");
    const onPageHide = () => finish("closed");
    const finish = (outcome: WindowLoadOutcome) => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      if (poll !== undefined) clearInterval(poll);
      try {
        win.removeEventListener("load", onLoad);
        win.removeEventListener("pagehide", onPageHide);
      } catch {}
      resolve(outcome);
    };
    timer = setTimeout(() => finish("timeout"), timeoutMs);
    try {
      if (win.closed) {
        finish("closed");
        return;
      }
      if (win.document.readyState === "complete") {
        finish("loaded");
        return;
      }
      win.addEventListener("load", onLoad, { once: true });
      win.addEventListener("pagehide", onPageHide, { once: true });
      poll = setInterval(() => {
        if (win.closed) finish("closed");
      }, 50);
    } catch {
      finish("closed");
    }
  });
}

/** 显式关闭窗口（best-effort），关闭前不关心是否已关闭 */
function closeWindowSafely(win: Window | null | undefined): void {
  try {
    if (win && !win.closed) win.close();
  } catch {}
}

/**
 * 桌面端 / 回退路径：在当前 WebView 挂打印副本并调用 window.print()。
 *
 * 清理时机绑定 afterprint（Chromium / WebView2 在打印面板关闭后派发），
 * 不提前移除 DOM，否则打印可能拿到空白页；异常时立刻清理。
 * 取消令牌贯穿准备/等待资源/打印三阶段：令牌触发即清理副本与样式并解除等待，
 * 弹窗由组件 dismiss 关闭，不会永久锁在忙碌态，也不会在 afterprint 不派发的环境里卡死。
 */
async function runInPlacePrint(
  content: PdfContent,
  warnings: string[],
  actions: PdfFeedbackActions,
  beginDetail: string,
  token: PdfCancelToken = createPdfCancelToken(),
): Promise<void> {
  if (token.cancelled) return;
  const feedback = useExportFeedback.getState();
  let mounted: MountedPrintRoot | null = null;
  let settled = false;
  let resolveWait: (() => void) | null = null;
  let onAfterPrint: (() => void) | null = null;
  let offToken: (() => void) | null = null;
  const cleanup = () => {
    mounted?.dispose();
    mounted = null;
  };
  const detach = () => {
    if (onAfterPrint) window.removeEventListener("afterprint", onAfterPrint);
    onAfterPrint = null;
  };
  const detachToken = () => {
    offToken?.();
    offToken = null;
  };
  const finish = (outcome: "done" | "cancel") => {
    if (settled) return;
    settled = true;
    detachToken();
    detach();
    cleanup();
    if (outcome === "done") useExportFeedback.getState().completePdf(warnings);
    resolveWait?.();
  };
  feedback.beginPdf(beginDetail, { ...actions, cancel: () => token.cancel() });
  offToken = token.onCancel(() => finish("cancel"));

  try {
    if (settled) return;
    mounted = mountPrintRoot(content.prepared.root);
    feedback.updatePdf("waiting-assets", "正在等待图片与字体就绪，避免打印出空白页…");
    // 打印前确保资源就位（#372 / #495 验收项）：脚本已内联图片，仍显式等解码
    const imagesReady = await waitForImages(mounted.root, IMAGE_WAIT_MS);
    if (settled) return;
    if (!imagesReady) {
      warnings.push(
        "打印图片等待超时：仍有图片未加载完成，打印结果可能缺图",
      );
    }
    if (typeof window.print !== "function") {
      settled = true;
      detachToken();
      cleanup();
      useExportFeedback.getState().failPdf(pdfPrintUnavailableError(), actions);
      return;
    }
    feedback.updatePdf(
      "printing",
      "打印窗口已打开：请在系统打印面板中选择「另存为 PDF」或您的打印机。",
    );
    await nextPaint();
    if (settled) return;
    await new Promise<void>((resolve) => {
      resolveWait = resolve;
      onAfterPrint = () => finish("done");
      window.addEventListener("afterprint", onAfterPrint, { once: true });
      try {
        window.print();
      } catch (e) {
        if (settled) {
          resolve();
          return;
        }
        settled = true;
        detachToken();
        detach();
        cleanup();
        useExportFeedback.getState().failPdf(pdfPrintFailedError(pdfErrorDetail(e)), actions);
        resolve();
      }
    });
  } catch (e) {
    if (settled || token.cancelled) return;
    settled = true;
    detachToken();
    detach();
    cleanup();
    useExportFeedback.getState().failPdf(pdfPrintFailedError(pdfErrorDetail(e)), actions);
  }
}

/** 桌面端（Tauri / WebView2）：不再调用 window.open，直接在当前 WebView 打印 */
async function exportPdfInPlace(
  getEditor: () => Editor | undefined,
  retry: () => void,
): Promise<void> {
  const token = createPdfCancelToken();
  const actions: PdfFeedbackActions = { retry, cancel: () => token.cancel() };
  const feedback = useExportFeedback.getState();
  feedback.beginPdf("正在整理当前文档的版式与本地图片…", actions);
  let content: PdfContent | null;
  try {
    content = await preparePdfContent(getEditor, token);
  } catch (e) {
    if (token.cancelled) return;
    feedback.failPdf(pdfPrepareFailedError(pdfErrorDetail(e)), actions);
    return;
  }
  if (token.cancelled) return;
  if (!content) {
    feedback.failPdf(pdfEmptyContentError(), actions);
    return;
  }
  const warnings = collectDegradationLines(content.prepared, content.bodyHTML);
  await runInPlacePrint(content, warnings, actions, "正在准备可打印版式…", token);
}

/**
 * 浏览器端：在点击当下同步打开独立打印窗口（保住用户手势，避免异步后被拦截），
 * 先写主题化等待页，内容就绪后换成完整独立文档并触发打印。
 * 被拦截时不甩锅：错误弹窗明确说明原因，并把「在当前窗口打印」作为主操作。
 * 取消令牌贯穿准备/等待资源/打印三阶段：取消即关闭孤立窗口并静默退出。
 */
async function exportPdfViaPopup(
  getEditor: () => Editor | undefined,
  retry: () => void,
): Promise<void> {
  const feedback = useExportFeedback.getState();
  const token = createPdfCancelToken();
  let activePopup: Window | null = null;
  token.onCancel(() => closeWindowSafely(activePopup));
  feedback.beginPdf("正在整理当前文档的版式与本地图片…", {
    retry,
    cancel: () => token.cancel(),
  });
  let win: Window | null = null;
  let openErrorDetail: string | null = null;
  try {
    win = window.open("", "_blank");
  } catch (e) {
    win = null;
    openErrorDetail = pdfErrorDetail(e);
  }
  if (win) {
    activePopup = win;
    try {
      writePreparingPopup(win, getBaseName());
    } catch {
      // 等待页写失败不致命：内容生成后会再写一次完整文档
    }
  }

  let content: PdfContent | null;
  try {
    content = await preparePdfContent(getEditor, token);
  } catch (e) {
    if (token.cancelled) return;
    closeWindowSafely(win);
    feedback.failPdf(pdfPrepareFailedError(pdfErrorDetail(e)), { retry });
    return;
  }
  if (token.cancelled) return;
  if (!content) {
    closeWindowSafely(win);
    feedback.failPdf(pdfEmptyContentError(), { retry });
    return;
  }
  const inPlaceWarnings = collectDegradationLines(content.prepared, content.bodyHTML);
  const fallback = {
    label: "在当前窗口打印",
    run: () =>
      void runInPlacePrint(content!, inPlaceWarnings, { retry }, "正在准备可打印版式…"),
  };
  if (!win) {
    feedback.failPdf(
      openErrorDetail ? pdfPopupOpenFailedError(openErrorDetail) : pdfPopupBlockedError(),
      { retry, fallback },
    );
    return;
  }
  const popup = win;
  if (popup.closed) {
    feedback.failPdf(pdfPopupClosedError(), { retry, fallback });
    return;
  }

  let fullHTML: string;
  try {
    feedback.updatePdf("preparing", "正在生成独立打印页面…");
    fullHTML = await buildStandaloneHTML(content.prepared, content.bodyHTML, content.name);
  } catch (e) {
    if (token.cancelled) {
      closeWindowSafely(popup);
      return;
    }
    closeWindowSafely(popup);
    feedback.failPdf(pdfPrepareFailedError(pdfErrorDetail(e)), { retry });
    return;
  }
  if (token.cancelled) {
    closeWindowSafely(popup);
    return;
  }
  // 独立文档的内联 CSS 也可能残留运行时地址：以完整产物为准收集降级告知
  const popupWarnings = collectDegradationLines(content.prepared, fullHTML);

  // 阶段一：写入文档 + 等 load + 等图片解码（失败归为「写入/加载」类）
  try {
    if (popup.closed) throw new PopupClosedError();
    writePopupDocument(popup, fullHTML);
    feedback.updatePdf("waiting-assets", "正在等待打印页面中的图片与字体就绪…");
    const loadOutcome = await waitForWindowLoad(popup, IMAGE_WAIT_MS);
    if (token.cancelled) {
      closeWindowSafely(popup);
      return;
    }
    if (popup.closed || loadOutcome === "closed") throw new PopupClosedError();
    // 打印前确保资源就位（#372 验收项）：`load` 之后仍显式等一次图片解码
    const imagesReady = await waitForImages(popup.document, IMAGE_WAIT_MS);
    if (token.cancelled) {
      closeWindowSafely(popup);
      return;
    }
    if (popup.closed) throw new PopupClosedError();
    if (loadOutcome === "timeout" || !imagesReady) {
      // 超时不能当成「已就绪」静默打印：作为降级告知挂在完成态，不自动收起
      const pendingParts: string[] = [];
      if (loadOutcome === "timeout") pendingParts.push("页面加载未完成");
      if (!imagesReady) pendingParts.push("仍有图片未加载完成");
      popupWarnings.push(
        `打印页面资源等待超时：${pendingParts.join("、")}，打印结果可能缺图`,
      );
    }
  } catch (e) {
    if (token.cancelled) {
      closeWindowSafely(popup);
      return;
    }
    const closed = popup.closed || e instanceof PopupClosedError;
    closeWindowSafely(popup);
    feedback.failPdf(
      closed ? pdfPopupClosedError(pdfErrorDetail(e)) : pdfPopupWriteFailedError(pdfErrorDetail(e)),
      { retry, fallback },
    );
    return;
  }

  // 阶段二：调用打印（接口缺失/抛错与写入失败分别归因）
  feedback.updatePdf(
    "printing",
    "打印窗口已打开：请在打印面板中选择「另存为 PDF」或您的打印机。",
  );
  let settled = false;
  let resolveWait: (() => void) | null = null;
  let onAfterPrint: (() => void) | null = null;
  let onPopupClose: (() => void) | null = null;
  let offToken: (() => void) | null = null;
  const detach = () => {
    try {
      if (onAfterPrint) popup.removeEventListener("afterprint", onAfterPrint);
      if (onPopupClose) popup.removeEventListener("pagehide", onPopupClose);
    } catch {}
    onAfterPrint = null;
    onPopupClose = null;
  };
  const detachToken = () => {
    offToken?.();
    offToken = null;
  };
  const finish = (outcome: "done" | "cancel" | "closed") => {
    if (settled) return;
    settled = true;
    detachToken();
    detach();
    if (outcome === "done") {
      useExportFeedback.getState().completePdf(popupWarnings);
    } else if (outcome === "closed") {
      // pagehide 只说明弹窗被关掉，不等于打印/保存成功；按「已关闭」反馈
      useExportFeedback
        .getState()
        .failPdf(pdfPopupClosedError("打印窗口在打印完成前被关闭（pagehide）"), {
          retry,
          fallback,
        });
    }
    closeWindowSafely(popup);
    resolveWait?.();
  };
  offToken = token.onCancel(() => finish("cancel"));
  if (settled) return;
  try {
    await nextPaint();
  } catch (e) {
    if (!settled) {
      settled = true;
      detachToken();
      detach();
      closeWindowSafely(popup);
      feedback.failPdf(pdfPrintFailedError(pdfErrorDetail(e)), { retry, fallback });
    }
    return;
  }
  if (settled) return;
  if (popup.closed) {
    settled = true;
    detachToken();
    detach();
    feedback.failPdf(pdfPopupClosedError(), { retry, fallback });
    return;
  }
  if (typeof popup.print !== "function") {
    settled = true;
    detachToken();
    detach();
    closeWindowSafely(popup);
    feedback.failPdf(pdfPrintUnavailableError(), { retry, fallback });
    return;
  }
  await new Promise<void>((resolve) => {
    resolveWait = resolve;
    onAfterPrint = () => finish("done");
    onPopupClose = () => finish(token.cancelled ? "cancel" : "closed");
    try {
      popup.addEventListener("afterprint", onAfterPrint, { once: true });
      // 用户直接关掉打印窗口不能把进度弹窗卡在「打印中」，但也不能误报打印完成
      popup.addEventListener("pagehide", onPopupClose, { once: true });
      popup.focus();
      popup.print();
    } catch (e) {
      if (settled) {
        resolve();
        return;
      }
      settled = true;
      detachToken();
      detach();
      closeWindowSafely(popup);
      useExportFeedback
        .getState()
        .failPdf(pdfPrintFailedError(pdfErrorDetail(e)), { retry, fallback });
      resolve();
    }
  });
}

/**
 * 导出为 PDF：
 * - 桌面端（Tauri / WebView2）：当前 WebView 注入打印副本 + window.print()（#495）
 * - 浏览器端：独立打印窗口 + window.print()，被拦截时可在当前窗口继续
 * 全程通过应用内弹窗反馈进度 / 结果 / 错误，失败给出真实原因与可执行操作。
 */
export async function exportPDF(
  getEditor: () => Editor | undefined,
): Promise<void> {
  flushExportSourcePublisher();
  disposePrintArtifacts();
  const retry = () => void exportPDF(getEditor);
  if (isTauri()) {
    await exportPdfInPlace(getEditor, retry);
  } else {
    await exportPdfViaPopup(getEditor, retry);
  }
}

function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

/** 复制当前 Markdown 源码到剪贴板（纯文本） */
export async function copyMarkdown(): Promise<boolean> {
  flushExportSourcePublisher();
  const content = useWorkspace.getState().currentContent;
  return copyPlainText(content);
}

/** 检查系统是否安装 pandoc（仅桌面端有效） */
export async function checkPandoc(): Promise<boolean> {
  if (!isTauri()) return false;
  try {
    return await invoke<boolean>("pandoc_check");
  } catch {
    return false;
  }
}

/**
 * 导出为 Word（.docx），走 Pandoc
 * - 仅桌面端可用：浏览器端无法调用本地 pandoc
 * - 未安装 pandoc 时返回错误，由调用方提示用户安装
 */
export async function exportDocx(): Promise<{
  ok: boolean;
  error?: string;
}> {
  flushExportSourcePublisher();
  if (!isTauri()) {
    return { ok: false, error: "Word 导出仅在桌面端可用（需调用 Pandoc）" };
  }
  const installed = await checkPandoc();
  if (!installed) {
    return {
      ok: false,
      error: "未检测到 Pandoc，请先安装：https://pandoc.org/installing.html",
    };
  }
  const content = useWorkspace.getState().currentContent;
  if (!content) return { ok: false, error: "无内容可导出" };
  const name = getBaseName();
  const currentFile = useWorkspace.getState().currentFile;

  try {
    const resourceDir = currentFile
      ? await resolvePathFromDocument(currentFile)
      : null;
    const path = await save({
      defaultPath: `${name}.docx`,
      filters: [{ name: "Word 文档", extensions: ["docx"] }],
    });
    if (!path) return { ok: false };

    await invoke<void>("pandoc_export_docx", {
      markdown: content,
      outputPath: path,
      resourceDir,
    });
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/** 复制编辑器渲染结果为富文本（text/html + text/plain 回退） */
export async function copyRichText(
  getEditor: () => Editor | undefined,
): Promise<boolean> {
  flushExportSourcePublisher();
  // 剪贴板内容会被粘进任意外部程序：既不能带编辑器控件（#373），也不能带 asset 运行时
  // 地址（#372）——外部程序里没有这个协议，图片会整片丢失。没有磁盘落点，故一律内联。
  // #479 产品决策：剪贴板只写语义内容片段（root.innerHTML），不带 <style> / data-content-spacing /
  // 行内间距，粘贴后的排版沿用目标程序自己的样式；需要与编辑器一致的档位请用导出 HTML/PDF/PNG。
  // 该决策由 tests/e2e/content-spacing.spec.ts「剪贴板富文本是纯内容片段」锁定。
  const prepared = await prepareExportBody(getEditor, "inline");
  if (!prepared) return false;
  // 剪贴板无应用 CSS：展开任务项的块级包装，保证静态复选框与首段正文同行（#496 评审 5）
  flattenTaskItemsForClipboard(prepared.root);
  const html = prepared.root.innerHTML;
  if (!html) return false;
  const text = useWorkspace.getState().currentContent;
  try {
    const htmlBlob = new Blob([html], { type: "text/html" });
    const textBlob = new Blob([text], { type: "text/plain" });
    await navigator.clipboard.write([
      new ClipboardItem({
        "text/html": htmlBlob,
        "text/plain": textBlob,
      }),
    ]);
  } catch {
    // ClipboardItem 不支持时回退到纯文本
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      return false;
    }
  }
  // 告知放在剪贴板写入的 try 之外：弹窗失败不能再走进 catch，
  // 用纯文本覆盖已经写好的富文本。
  await reportDegradation(prepared, html);
  return true;
}

/**
 * 导出为 PNG 长图：用 html2canvas 把编辑器渲染结果截图。
 * - 在离屏容器中以「只读展示样式」渲染一份完整文档副本，避免编辑态属性干扰
 * - 为离屏容器注入 .editor-scroll .milkdown 类及 data-theme，保持与当前主题及编辑器样式一致
 * - 增加所有 <img> 元素 decode/load 异步就绪等待与超时机制，避免长图导出时图片空白
 * - 仅桌面端保存到用户选择路径；浏览器端触发下载
 */
export async function exportPNG(
  getEditor: () => Editor | undefined,
): Promise<void> {
  flushExportSourcePublisher();
  const { default: html2canvas } = await import("html2canvas");
  // 离屏容器没有磁盘落点 → 只能内联。内联同时解决了 asset 地址取不到的问题（#372）：
  // html2canvas 要把图片画进 canvas，而 asset 协议在打包后连 fetch 都被 CSP 挡掉。
  const prepared = await prepareExportBody(getEditor, "inline");
  if (!prepared) return;
  const bodyHTML = prepared.root.innerHTML;
  if (!bodyHTML) return;
  const name = getBaseName();

  // 获取当前主题模式
  const currentTheme = document.documentElement.getAttribute("data-theme") || "light";

  // 离屏三层结构对齐真实编辑器 DOM：[data-theme] > .editor-scroll > .milkdown。
  // App.css 的排版规则都是 ".editor-scroll .milkdown ..." / "[data-theme=dark] .editor-scroll ..."
  // 后代选择器，必须复刻真实嵌套层级才能命中（同一元素挂两个类无法匹配后代选择器），
  // 这样 Callout/代码块/Mermaid/表格等自定义块在导出图中保留边框与配色。
  const themeRoot = document.createElement("div");
  themeRoot.setAttribute("data-theme", currentTheme);
  // #226：连同 `data-theme-id` 一起复刻（与真实编辑器 DOM 属性一致；它只是元数据锚点，
  // 但少了它，将来任何按 `[data-theme-id=…]` 写的规则在导出图里都会静默失效 → 现在起对齐）。
  // 注意：**不再注入第二份主题 CSS**（A-4 禁止）——离屏容器在同一文档内，
  // `<head>` 里已有的 `#inkling-theme`（`.editor-scroll .milkdown …` 后代选择器）天然命中它。
  const currentThemeId = document.documentElement.getAttribute("data-theme-id");
  if (currentThemeId) themeRoot.setAttribute("data-theme-id", currentThemeId);
  // #479：把行段间距档位显式复刻到离屏容器（与 data-theme / data-theme-id 同口径，不依赖继承）
  const currentSpacing = document.documentElement.getAttribute("data-content-spacing");
  if (currentSpacing) themeRoot.setAttribute("data-content-spacing", currentSpacing);
  themeRoot.style.cssText =
    "position:fixed;left:-99999px;top:0;width:820px;box-sizing:border-box;";

  const scroll = document.createElement("div");
  scroll.className = "editor-scroll";

  const milkdown = document.createElement("div");
  milkdown.className = "milkdown";
  milkdown.innerHTML = bodyHTML;

  scroll.appendChild(milkdown);
  themeRoot.appendChild(scroll);
  document.body.appendChild(themeRoot);

  // 等待离屏容器内所有图片加载/解码完成（带 3s 超时保护）
  // 返回值仅 PDF 两路用于「超时降级告知」；PNG 沿用既有有界等待后继续截图
  await waitForImages(themeRoot, IMAGE_WAIT_MS);

  try {
    // 背景色取 .milkdown 实际计算的 --editor-bg（跟随主题），取不到时回退白底
    const computedBg = getComputedStyle(milkdown).backgroundColor;
    const bgColor = computedBg && computedBg !== "rgba(0, 0, 0, 0)" && computedBg !== "transparent"
      ? computedBg
      : "#ffffff";
    const canvas = await html2canvas(themeRoot, {
      backgroundColor: bgColor,
      scale: 2, // 2 倍清晰度
      useCORS: true,
      logging: false,
    });
    const blob: Blob = await new Promise((resolve, reject) =>
      canvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error("toBlob 失败"))),
        "image/png",
      ),
    );

    if (isTauri()) {
      const path = await save({
        defaultPath: `${name}.png`,
        filters: [{ name: "PNG 图片", extensions: ["png"] }],
      });
      if (!path) return;
      const buf = new Uint8Array(await blob.arrayBuffer());
      await writeBinaryFile(path, buf);
    } else {
      downloadBlob(blob, `${name}.png`);
    }
  } finally {
    document.body.removeChild(themeRoot);
  }
  await reportDegradation(prepared, bodyHTML);
}

/**
 * 导出文档大纲：只保留标题层级，生成只含标题的 markdown 文件，可作为目录使用。
 * - 标题层级用缩进列表表示，便于一眼看出层级关系
 * - 同时输出原始 # 语法，兼容 GitHub 等渲染器
 */
export async function exportOutline(): Promise<void> {
  flushExportSourcePublisher();
  const content = useWorkspace.getState().currentContent;
  if (!content) return;
  const name = getBaseName();
  const headings = parseOutline(content);

  // 用缩进列表表示层级：H1 顶层，每深一级缩进 2 空格
  const lines: string[] = [`# ${name} 目录`, ""];
  for (const h of headings) {
    const indent = "  ".repeat(Math.max(0, h.level - 1));
    lines.push(`${indent}- ${h.text}`);
  }
  // 末尾附原始标题语法，便于直接作为新文档骨架（必须用原文，不能用清洗后的可见文本）
  lines.push("", "---", "", "## 原始标题结构", "");
  for (const h of headings) {
    lines.push(`${"#".repeat(h.level)} ${h.raw}`);
  }
  const md = lines.join("\n");

  if (isTauri()) {
    const path = await save({
      defaultPath: `${name}-outline.md`,
      filters: [{ name: "Markdown", extensions: ["md"] }],
    });
    if (!path) return;
    await invoke<void>("write_text_file", {
      filePath: path,
      content: md,
      durability: "none",
    });
  } else {
    downloadBlob(new Blob([md], { type: "text/markdown" }), `${name}-outline.md`);
  }
}
