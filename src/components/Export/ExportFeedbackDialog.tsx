// PDF 导出进度 / 结果 / 错误的应用内弹窗（#495）
//
// 设计意图（墨纸·青瓷）：
// - 进度态：三步「整理版式 → 资源就绪 → 打开打印」只做必要提示，不阻塞输入法以外的干扰；
// - 错误态：标题用真实原因（不甩锅「弹窗拦截」），给主操作（在当前窗口打印 / 重试）
//   与可复制的诊断信息；暗色主题下沿用 --bg-elevated / --border / --accent / --shadow-lg；
// - 完成态：若存在降级告知（缺图 / 图表回退等）完整列出且不自动关闭，否则 3s 后轻收。

import { useEffect, useMemo, useRef, useState } from "react";
import { useExportFeedback } from "../../store/exportFeedback";
import { buildPdfErrorReport } from "../../lib/pdfErrors";
import { copyPlainText } from "../../lib/clipboard";
import { isTauri } from "@tauri-apps/api/core";
import { IconAlertTriangle, IconCheck, IconCopy, IconFileText, IconX } from "../icons";
import "./ExportFeedbackDialog.css";

const STEPS = [
  { id: "preparing", label: "整理版式" },
  { id: "waiting-assets", label: "资源就绪" },
  { id: "printing", label: "打开打印" },
] as const;

const DONE_AUTO_DISMISS_MS = 3000;

function currentStepIndex(phase: string): number {
  if (phase === "preparing") return 0;
  if (phase === "waiting-assets") return 1;
  if (phase === "printing") return 2;
  return STEPS.length;
}

export function ExportFeedbackDialog() {
  const pdf = useExportFeedback((s) => s.pdf);
  const dismiss = useExportFeedback((s) => s.dismissPdf);
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");
  const primaryRef = useRef<HTMLButtonElement | null>(null);
  const dialogRef = useRef<HTMLElement | null>(null);
  const backdropRef = useRef<HTMLDivElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const { phase, detail, warnings, error, actions } = pdf;

  const isOpen = phase !== "idle";
  const busy =
    phase === "preparing" || phase === "waiting-assets" || phase === "printing";
  const isError = phase === "error";
  const isDone = phase === "done";

  const report = useMemo(() => {
    if (!error) return "";
    return buildPdfErrorReport(error, {
      desktop: isTauri(),
      userAgent: typeof navigator !== "undefined" ? navigator.userAgent : "unknown",
    });
  }, [error]);

  // 进入完成态（无降级）自动收起；有降级告知时保持可见，等用户读完点「完成」
  useEffect(() => {
    if (!isDone || warnings.length > 0) return;
    const timer = window.setTimeout(() => dismiss(), DONE_AUTO_DISMISS_MS);
    return () => window.clearTimeout(timer);
  }, [isDone, warnings.length, dismiss]);

  // 模态语义落地（#495 复审）：背景兄弟节点 inert + aria-hidden（含打开后新挂载的
  // 浮层，如自动保存触发的冲突弹窗；用 MutationObserver 持续覆盖），关闭后还原并归还焦点。
  useEffect(() => {
    if (!isOpen) return;
    const backdrop = backdropRef.current;
    if (!backdrop) return;
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const parent = backdrop.parentElement;
    const touched = new Map<Element, { hadInert: boolean; prevAria: string | null }>();
    const inertSibling = (el: Element) => {
      if (el === backdrop || touched.has(el)) return;
      touched.set(el, {
        hadInert: el.hasAttribute("inert"),
        prevAria: el.getAttribute("aria-hidden"),
      });
      el.setAttribute("inert", "");
      el.setAttribute("aria-hidden", "true");
    };
    let observer: MutationObserver | null = null;
    if (parent) {
      for (const child of Array.from(parent.children)) inertSibling(child);
      observer = new MutationObserver((records) => {
        for (const record of records) {
          for (const node of Array.from(record.addedNodes)) {
            if (node instanceof Element) inertSibling(node);
          }
        }
      });
      observer.observe(parent, { childList: true });
    }
    // 后台浮层（如冲突弹窗）可能主动抢焦点：焦点一旦落到对话框外就拉回来
    const onFocusIn = (e: FocusEvent) => {
      const dialog = dialogRef.current;
      if (!dialog) return;
      if (e.target instanceof Node && dialog.contains(e.target)) return;
      (primaryRef.current ?? dialog).focus();
    };
    document.addEventListener("focusin", onFocusIn, true);
    return () => {
      observer?.disconnect();
      document.removeEventListener("focusin", onFocusIn, true);
      for (const [el, prev] of touched) {
        if (!prev.hadInert) el.removeAttribute("inert");
        if (prev.prevAria === null) el.removeAttribute("aria-hidden");
        else el.setAttribute("aria-hidden", prev.prevAria);
      }
      const prev = previousFocusRef.current;
      if (prev && prev.isConnected) prev.focus();
    };
  }, [isOpen]);

  // 打开后把焦点交给主操作；忙碌态（取消为次按钮、不作默认焦点）落在对话框容器上，
  // 键盘/读屏不落到背景
  useEffect(() => {
    if (!isOpen) return;
    const timer = window.setTimeout(() => {
      if (primaryRef.current) primaryRef.current.focus();
      else dialogRef.current?.focus();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [isOpen, isError, isDone]);

  // Esc 只在非忙碌态可关闭，避免整理途中误触把反馈关掉
  useEffect(() => {
    if (phase === "idle" || busy) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      dismiss();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [phase, busy, dismiss]);

  useEffect(() => {
    setCopyState("idle");
  }, [phase, error?.code]);

  if (phase === "idle") return null;

  const title = isError
    ? (error?.title ?? "导出失败")
    : isDone
      ? "打印面板已关闭"
      : phase === "printing"
        ? "打印窗口已打开"
        : phase === "waiting-assets"
          ? "正在等待资源就绪"
          : "正在准备 PDF";
  // afterprint 无法区分「另存为 PDF」与「取消」：完成态只能给中性说明，不得声称已保存
  const description = isError
    ? (error?.message ?? "")
    : isDone
      ? "若您在打印面板中选择了「另存为 PDF」，文件将保存到您选择的位置；若取消了打印，可重新导出。"
      : detail;

  const handleCopy = async () => {
    if (!error) return;
    const ok = await copyPlainText(report);
    setCopyState(ok ? "copied" : "failed");
  };

  const closeOnBackdrop = () => {
    if (!busy) dismiss();
  };

  /** aria-modal 的前提：Tab / Shift+Tab 必须被限制在对话框内（与 QuickOpenPanel 同口径） */
  const handleDialogKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== "Tab") return;
    const dialog = dialogRef.current;
    if (!dialog) return;
    const focusables = Array.from(
      dialog.querySelectorAll<HTMLElement>(
        'button:not([disabled]), summary, [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      ),
    );
    if (focusables.length === 0) {
      e.preventDefault();
      dialog.focus();
      return;
    }
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const active = document.activeElement;
    const inside = active instanceof HTMLElement && dialog.contains(active);
    if (e.shiftKey) {
      if (!inside || active === first || active === dialog) {
        e.preventDefault();
        last.focus();
      }
      return;
    }
    if (!inside || active === last) {
      e.preventDefault();
      first.focus();
    }
  };

  const stepIndex = currentStepIndex(phase);

  return (
    <div
      className="export-feedback-backdrop"
      data-titlebar-overlay=""
      ref={backdropRef}
      onMouseDown={(e) => {
        if (e.target !== e.currentTarget) return;
        // 阻止 mousedown 默认把焦点落到 body（aria-modal 焦点不应短暂逃逸）
        e.preventDefault();
        closeOnBackdrop();
      }}
    >
      <section
        className="export-feedback-dialog"
        data-phase={phase}
        role="dialog"
        aria-modal="true"
        aria-labelledby="export-feedback-title"
        aria-describedby="export-feedback-desc"
        tabIndex={-1}
        ref={dialogRef}
        onKeyDown={handleDialogKeyDown}
      >
        <header className="export-feedback-head">
          <div className="export-feedback-mark" aria-hidden="true">
            {isError ? (
              <IconAlertTriangle size={20} />
            ) : (
              <IconFileText size={20} />
            )}
          </div>
          <div className="export-feedback-heading">
            <span className="export-feedback-eyebrow">导出 PDF</span>
            <h3 id="export-feedback-title" className="export-feedback-title">
              {title}
            </h3>
          </div>
          {!busy && (
            <button
              type="button"
              className="export-feedback-close"
              onClick={dismiss}
              title="关闭"
              aria-label="关闭"
            >
              <IconX size={15} />
            </button>
          )}
        </header>

        <div className="export-feedback-body">
          <p
            id="export-feedback-desc"
            className="export-feedback-desc"
            aria-live={busy ? "polite" : undefined}
          >
            {description}
          </p>

          {busy && (
            <ol className="export-feedback-steps" aria-label="导出进度">
              {STEPS.map((step, index) => {
                const state =
                  index < stepIndex ? "done" : index === stepIndex ? "active" : "pending";
                return (
                  <li
                    key={step.id}
                    className="export-feedback-step"
                    data-state={state}
                    aria-current={state === "active" ? "step" : undefined}
                  >
                    <span className="export-feedback-step-dot" aria-hidden="true">
                      {state === "done" ? <IconCheck size={10} /> : null}
                    </span>
                    <span className="export-feedback-step-label">{step.label}</span>
                    {index < STEPS.length - 1 && (
                      <span className="export-feedback-step-line" aria-hidden="true" />
                    )}
                  </li>
                );
              })}
            </ol>
          )}

          {isError && error?.hints && error.hints.length > 0 && (
            <ul className="export-feedback-hints">
              {error.hints.map((hint) => (
                <li key={hint}>{hint}</li>
              ))}
            </ul>
          )}

          {isError && error && (
            <div className="export-feedback-diag">
              <span className="export-feedback-code" title="错误码">
                {error.code}
              </span>
              <button
                type="button"
                className="export-feedback-copy"
                data-state={copyState}
                onClick={() => void handleCopy()}
              >
                {copyState === "copied" ? (
                  <>
                    <IconCheck size={12} />
                    已复制
                  </>
                ) : copyState === "failed" ? (
                  "复制失败，请展开下方详情手动复制"
                ) : (
                  <>
                    <IconCopy size={12} />
                    复制错误信息
                  </>
                )}
              </button>
            </div>
          )}

          {isError && error && report && (
            <details className="export-feedback-details">
              <summary>查看诊断详情</summary>
              <pre>{report}</pre>
            </details>
          )}

          {warnings.length > 0 && (
            <div className="export-feedback-warnings">
              <div className="export-feedback-warnings-title">
                <IconAlertTriangle size={14} />
                以下内容未能完整导出
              </div>
              <ul>
                {warnings.map((w) => (
                  <li key={w}>{w}</li>
                ))}
              </ul>
            </div>
          )}
        </div>

        <footer className="export-feedback-actions">
          {busy && actions.cancel && (
            <button
              type="button"
              className="export-feedback-btn"
              onClick={() => {
                actions.cancel?.();
                dismiss();
              }}
            >
              取消
            </button>
          )}
          {isError && (
            <>
              {actions.retry && (
                <button
                  type="button"
                  ref={actions.fallback ? undefined : primaryRef}
                  className={
                    actions.fallback
                      ? "export-feedback-btn"
                      : "export-feedback-btn export-feedback-btn-primary"
                  }
                  onClick={() => {
                    dismiss();
                    actions.retry?.();
                  }}
                >
                  重试
                </button>
              )}
              {actions.fallback && (
                <button
                  type="button"
                  ref={primaryRef}
                  className="export-feedback-btn export-feedback-btn-primary"
                  onClick={() => {
                    dismiss();
                    actions.fallback?.run();
                  }}
                >
                  {actions.fallback.label}
                </button>
              )}
              {!actions.retry && !actions.fallback && (
                <button
                  type="button"
                  ref={primaryRef}
                  className="export-feedback-btn export-feedback-btn-primary"
                  onClick={dismiss}
                >
                  知道了
                </button>
              )}
            </>
          )}
          {isDone && (
            <button
              type="button"
              ref={primaryRef}
              className="export-feedback-btn export-feedback-btn-primary"
              onClick={dismiss}
            >
              完成
            </button>
          )}
        </footer>
      </section>
    </div>
  );
}

export default ExportFeedbackDialog;
