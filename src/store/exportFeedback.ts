// PDF 导出进度与错误反馈（#495）
//
// 导出流程是命令式的（exporter.ts），但进度与错误必须以**应用内弹窗**呈现：
// 原生 message 框在暗色主题下突兀，且无法提供重试 / 回退 / 复制诊断信息。
// 这里只存状态，组件（ExportFeedbackDialog）负责渲染，exporter 负责推进阶段。

import { create } from "zustand";

export type PdfFeedbackPhase =
  | "idle"
  | "preparing"
  | "waiting-assets"
  | "printing"
  | "done"
  | "error";

export interface PdfFeedbackError {
  /** 稳定的机器可读错误码（复制诊断时一并带出） */
  code: string;
  title: string;
  message: string;
  /** 可操作的建议（用户视角，不甩锅给「弹窗拦截」） */
  hints?: string[];
  /** 原始错误细节（异常消息 / 调用返回等），用于复制与展开查看 */
  detail?: string;
}

export interface PdfFeedbackActions {
  retry?: () => void;
  fallback?: { label: string; run: () => void };
  /**
   * 打印阶段用户主动结束等待（#495 复审）：
   * 个别运行环境调起打印后不派发 afterprint，不能把弹窗永久锁在「打印中」；
   * 取消同时清理打印副本 / 关闭孤立打印窗口。
   */
  cancel?: () => void;
}

export interface PdfFeedbackSnapshot {
  phase: PdfFeedbackPhase;
  detail: string;
  warnings: string[];
  error: PdfFeedbackError | null;
  actions: PdfFeedbackActions;
}

const IDLE: PdfFeedbackSnapshot = {
  phase: "idle",
  detail: "",
  warnings: [],
  error: null,
  actions: {},
};

interface ExportFeedbackState {
  pdf: PdfFeedbackSnapshot;
  beginPdf: (detail: string, actions?: PdfFeedbackActions) => void;
  updatePdf: (
    phase: "preparing" | "waiting-assets" | "printing",
    detail: string,
  ) => void;
  completePdf: (warnings?: string[]) => void;
  failPdf: (error: PdfFeedbackError, actions?: PdfFeedbackActions) => void;
  dismissPdf: () => void;
}

export const useExportFeedback = create<ExportFeedbackState>((set) => ({
  pdf: IDLE,
  beginPdf: (detail, actions = {}) =>
    set({
      pdf: {
        phase: "preparing",
        detail,
        warnings: [],
        error: null,
        actions,
      },
    }),
  updatePdf: (phase, detail) =>
    set((s) => {
      // 只允许忙碌阶段之间推进：错误/完成态一旦落入，不再被迟到回调覆盖
      if (
        s.pdf.phase !== "preparing" &&
        s.pdf.phase !== "waiting-assets" &&
        s.pdf.phase !== "printing"
      ) {
        return s;
      }
      return { pdf: { ...s.pdf, phase, detail, error: null } };
    }),
  completePdf: (warnings = []) =>
    set((s) => ({
      pdf: {
        ...s.pdf,
        phase: "done",
        detail: "",
        warnings,
        error: null,
        actions: {},
      },
    })),
  failPdf: (error, actions = {}) =>
    set({
      pdf: {
        phase: "error",
        detail: error.message,
        warnings: [],
        error,
        actions,
      },
    }),
  dismissPdf: () => set({ pdf: IDLE }),
}));
