// PDF 导出错误模型与诊断文本（#495）
//
// 错误提示必须说清**真实原因 + 用户下一步能做什么**，不能把桌面端能力缺失
// 误报成「请检查浏览器弹窗拦截」。错误码同时进入「复制错误信息」的内容。

import type { PdfFeedbackError } from "../store/exportFeedback";

export const PDF_ERROR_CODES = {
  popupBlocked: "PDF_POPUP_BLOCKED",
  popupOpenFailed: "PDF_POPUP_OPEN_FAILED",
  popupClosed: "PDF_POPUP_CLOSED",
  popupWriteFailed: "PDF_POPUP_WRITE_FAILED",
  printUnavailable: "PDF_PRINT_UNAVAILABLE",
  printFailed: "PDF_PRINT_FAILED",
  prepareFailed: "PDF_EXPORT_FAILED",
  emptyContent: "PDF_EMPTY_CONTENT",
} as const;

export function pdfPopupBlockedError(
  detail = 'window.open("", "_blank") 返回 null（浏览器拦截了新窗口）',
): PdfFeedbackError {
  return {
    code: PDF_ERROR_CODES.popupBlocked,
    title: "浏览器拦截了打印窗口",
    message:
      "当前浏览器阻止了新的打印窗口。已整理好的内容不会丢失，可以直接在当前窗口继续打印。",
    hints: [
      "点击「在当前窗口打印」立即继续，版式与独立窗口一致。",
      "若想改用独立窗口：允许本站点弹出窗口后点击「重试」。",
    ],
    detail,
  };
}

export function pdfPopupOpenFailedError(reason: string): PdfFeedbackError {
  return {
    code: PDF_ERROR_CODES.popupOpenFailed,
    title: "无法打开打印窗口",
    message:
      "浏览器拒绝了打开打印窗口的请求。已整理好的内容不会丢失，可以直接在当前窗口继续打印。",
    hints: [
      "点击「在当前窗口打印」立即继续，版式与独立窗口一致。",
      "也可以检查浏览器对本站点的弹窗权限后点击「重试」。",
    ],
    detail: reason,
  };
}

export function pdfPopupClosedError(
  detail = "打印窗口在打印完成前被关闭",
): PdfFeedbackError {
  return {
    code: PDF_ERROR_CODES.popupClosed,
    title: "打印窗口已关闭",
    message:
      "独立打印窗口在打印完成前被关闭了。如果尚未保存 PDF，可以重试，或直接在当前窗口打印。",
    hints: ["点击「在当前窗口打印」可绕过独立窗口继续。"],
    detail,
  };
}

export function pdfPopupWriteFailedError(reason: string): PdfFeedbackError {
  return {
    code: PDF_ERROR_CODES.popupWriteFailed,
    title: "打印页面写入失败",
    message:
      "打印窗口无法写入排版内容。可以重试，或直接在当前窗口打印。",
    hints: ["点击「在当前窗口打印」可绕过独立窗口继续。"],
    detail: reason,
  };
}

export function pdfPrintUnavailableError(): PdfFeedbackError {
  return {
    code: PDF_ERROR_CODES.printUnavailable,
    title: "当前环境无法调起打印",
    message:
      "应用没有提供系统打印接口，无法打开打印面板。请确认窗口已完整加载后重试。",
    detail: "window.print 不是函数",
  };
}

export function pdfPrintFailedError(reason: string): PdfFeedbackError {
  return {
    code: PDF_ERROR_CODES.printFailed,
    title: "无法调起系统打印",
    message:
      "调用系统打印面板时出错。可以重试；如果仍然失败，可先「导出 HTML」后在浏览器里打印。",
    detail: reason,
  };
}

export function pdfPrepareFailedError(reason: string): PdfFeedbackError {
  return {
    code: PDF_ERROR_CODES.prepareFailed,
    title: "PDF 内容整理失败",
    message:
      "生成打印版式时出错。请重试；若持续失败，可先「导出 HTML」再在浏览器中打印。",
    detail: reason,
  };
}

export function pdfEmptyContentError(): PdfFeedbackError {
  return {
    code: PDF_ERROR_CODES.emptyContent,
    title: "没有可导出的内容",
    message: "当前编辑器里没有可打印的正文。请打开或写入内容后再试。",
  };
}

export interface PdfErrorEnvironment {
  desktop: boolean;
  userAgent: string;
  time?: Date;
}

/** 生成可复制的诊断文本（错误码、原因、建议、环境与时间） */
export function buildPdfErrorReport(
  error: PdfFeedbackError,
  env: PdfErrorEnvironment,
): string {
  const lines = [
    "InklingMD PDF 导出诊断信息",
    `错误码：${error.code}`,
    `标题：${error.title}`,
    `说明：${error.message}`,
  ];
  if (error.hints?.length) {
    lines.push("建议：", ...error.hints.map((hint) => `- ${hint}`));
  }
  if (error.detail) lines.push(`详情：${error.detail}`);
  lines.push(
    `运行环境：${env.desktop ? "桌面端（Tauri / WebView2）" : "浏览器"}`,
    `时间：${(env.time ?? new Date()).toISOString()}`,
    `UA：${env.userAgent}`,
  );
  return lines.join("\n");
}
