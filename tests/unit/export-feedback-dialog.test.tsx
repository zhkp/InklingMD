// #495 PDF 导出反馈弹窗组件测试：
// 进度态不可误关、错误态展示真实原因/错误码/复制诊断与主操作、完成后按是否有降级决定自动收起。

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { copyMock, isTauriMock } = vi.hoisted(() => ({
  copyMock: vi.fn().mockResolvedValue(true),
  isTauriMock: vi.fn(() => false),
}));

vi.mock("../../src/lib/clipboard", () => ({ copyPlainText: copyMock }));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: isTauriMock }));

import { ExportFeedbackDialog } from "../../src/components/Export/ExportFeedbackDialog";
import { useExportFeedback } from "../../src/store/exportFeedback";
import { pdfPopupBlockedError } from "../../src/lib/pdfErrors";

beforeEach(() => {
  useExportFeedback.getState().dismissPdf();
  copyMock.mockReset().mockResolvedValue(true);
  isTauriMock.mockReturnValue(false);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("#495 ExportFeedbackDialog", () => {
  it("进度态：三步进度逐步推进，忙碌时 Esc / 点遮罩都不会误关", () => {
    const cancel = vi.fn();
    useExportFeedback.getState().beginPdf("正在整理当前文档的版式与本地图片…", { cancel });
    render(<ExportFeedbackDialog />);
    let dialog = document.querySelector<HTMLElement>(".export-feedback-dialog")!;
    expect(dialog.getAttribute("data-phase")).toBe("preparing");
    expect(screen.getByRole("heading", { level: 3 }).textContent).toBe("正在准备 PDF");
    expect(screen.getByText("正在整理当前文档的版式与本地图片…")).toBeInTheDocument();
    const steps = Array.from(dialog.querySelectorAll(".export-feedback-step")).map((el) => ({
      label: el.querySelector(".export-feedback-step-label")?.textContent,
      state: el.getAttribute("data-state"),
    }));
    expect(steps).toEqual([
      { label: "整理版式", state: "active" },
      { label: "资源就绪", state: "pending" },
      { label: "打开打印", state: "pending" },
    ]);
    expect(screen.queryByRole("button", { name: "关闭" })).toBeNull();
    expect(screen.getByRole("button", { name: "取消" })).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.mouseDown(document.querySelector(".export-feedback-backdrop")!);
    expect(useExportFeedback.getState().pdf.phase).toBe("preparing");

    act(() => {
      useExportFeedback.getState().updatePdf("printing", "打印窗口已打开：请选择「另存为 PDF」。");
    });
    dialog = document.querySelector<HTMLElement>(".export-feedback-dialog")!;
    expect(screen.getByRole("heading", { level: 3 }).textContent).toBe("打印窗口已打开");
    const states = Array.from(dialog.querySelectorAll(".export-feedback-step")).map((el) =>
      el.getAttribute("data-state"),
    );
    expect(states).toEqual(["done", "done", "active"]);
  });

  it("错误态：展示真实原因、建议与错误码；复制错误信息带上环境；回退为主操作，重试为次操作", async () => {
    const retry = vi.fn();
    const fallback = vi.fn();
    useExportFeedback.getState().failPdf(pdfPopupBlockedError(), {
      retry,
      fallback: { label: "在当前窗口打印", run: fallback },
    });
    render(<ExportFeedbackDialog />);
    const dialog = document.querySelector<HTMLElement>(".export-feedback-dialog")!;
    expect(dialog.getAttribute("data-phase")).toBe("error");
    expect(screen.getByRole("heading", { level: 3 }).textContent).toBe("浏览器拦截了打印窗口");
    expect(document.querySelector(".export-feedback-desc")?.textContent).toContain(
      "已整理好的内容不会丢失",
    );
    const hints = Array.from(dialog.querySelectorAll(".export-feedback-hints li")).map(
      (el) => el.textContent,
    );
    expect(hints.join("\n")).toContain("点击「在当前窗口打印」立即继续");
    expect(dialog.querySelector(".export-feedback-code")?.textContent).toBe("PDF_POPUP_BLOCKED");
    expect(dialog.textContent).not.toContain("无法打开新窗口，请检查浏览器弹窗拦截设置");

    const copyBtn = screen.getByRole("button", { name: /复制错误信息/ });
    await act(async () => {
      fireEvent.click(copyBtn);
    });
    expect(copyMock).toHaveBeenCalledTimes(1);
    const report = copyMock.mock.calls[0][0] as string;
    expect(report).toContain("错误码：PDF_POPUP_BLOCKED");
    expect(report).toContain("标题：浏览器拦截了打印窗口");
    expect(report).toContain("运行环境：浏览器");
    expect(report).toContain("UA：");
    expect(await screen.findByRole("button", { name: /已复制/ })).toBeInTheDocument();

    const fallbackBtn = screen.getByRole("button", { name: "在当前窗口打印" });
    expect(fallbackBtn.className).toContain("export-feedback-btn-primary");
    const retryBtn = screen.getByRole("button", { name: "重试" });
    expect(retryBtn.className).not.toContain("export-feedback-btn-primary");

    fireEvent.click(fallbackBtn);
    expect(fallback).toHaveBeenCalledTimes(1);
    expect(useExportFeedback.getState().pdf.phase).toBe("idle");

    // 重新进入错误态再验证次级「重试」与 Esc 关闭
    act(() => {
      useExportFeedback.getState().failPdf(pdfPopupBlockedError(), {
        retry,
        fallback: { label: "在当前窗口打印", run: fallback },
      });
    });
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(retry).toHaveBeenCalledTimes(1);
    expect(useExportFeedback.getState().pdf.phase).toBe("idle");
  });

  it("错误态：只有重试时「重试」是主操作；Esc 可关闭", () => {
    const retry = vi.fn();
    useExportFeedback.getState().failPdf(
      { code: "PDF_X", title: "无法调起系统打印", message: "调用失败", detail: "boom" },
      { retry },
    );
    render(<ExportFeedbackDialog />);
    const retryBtn = screen.getByRole("button", { name: "重试" });
    expect(retryBtn.className).toContain("export-feedback-btn-primary");
    expect(screen.getByText("查看诊断详情")).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(useExportFeedback.getState().pdf.phase).toBe("idle");
  });

  it.each(["preparing", "waiting-assets", "printing"] as const)(
    "忙碌阶段 %s 提供「取消」次按钮：调用 actions.cancel 并关闭弹窗（不锁死用户）",
    (phase) => {
      const cancel = vi.fn();
      useExportFeedback.getState().beginPdf("正在整理当前文档的版式与本地图片…", { cancel });
      if (phase !== "preparing") {
        useExportFeedback.getState().updatePdf(
          phase,
          phase === "printing" ? "打印窗口已打开：请选择「另存为 PDF」。" : "正在等待资源就绪…",
        );
      }
      render(<ExportFeedbackDialog />);
      const cancelBtn = screen.getByRole("button", { name: "取消" });
      expect(cancelBtn.className).not.toContain("export-feedback-btn-primary");
      fireEvent.click(cancelBtn);
      expect(cancel).toHaveBeenCalledTimes(1);
      expect(useExportFeedback.getState().pdf.phase).toBe("idle");
    },
  );

  it("aria-modal 落到行为：背景兄弟节点 inert；Tab 焦点陷阱；关闭后还原背景并归还焦点", () => {
    render(
      <>
        <button id="outer-bg" type="button">背景按钮</button>
        <ExportFeedbackDialog />
      </>,
    );
    const bg = document.getElementById("outer-bg")!;
    bg.focus();
    act(() => {
      useExportFeedback.getState().beginPdf("正在整理…");
    });
    expect(bg.getAttribute("inert")).toBe("");
    expect(bg.getAttribute("aria-hidden")).toBe("true");

    act(() => {
      useExportFeedback.getState().completePdf([]);
    });
    const dialog = document.querySelector<HTMLElement>(".export-feedback-dialog")!;
    const doneBtn = screen.getByRole("button", { name: "完成" });
    const closeBtn = screen.getByRole("button", { name: "关闭" });
    doneBtn.focus();
    fireEvent.keyDown(doneBtn, { key: "Tab" });
    expect(document.activeElement, "Tab 从最后一项环绕到第一项（关闭按钮）").toBe(closeBtn);
    fireEvent.keyDown(closeBtn, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(doneBtn);
    expect(dialog.contains(document.activeElement)).toBe(true);

    fireEvent.click(doneBtn);
    expect(useExportFeedback.getState().pdf.phase).toBe("idle");
    expect(bg.hasAttribute("inert")).toBe(false);
    expect(bg.hasAttribute("aria-hidden")).toBe(false);
    expect(document.activeElement, "关闭后焦点归还打开前的触发元素").toBe(bg);
  });

  it("打开后新挂载的背景兄弟（如自动保存触发的冲突弹窗）同样被 inert，抢焦点会被拉回对话框", async () => {
    render(<ExportFeedbackDialog />);
    act(() => {
      useExportFeedback.getState().completePdf([]);
    });
    const dialog = document.querySelector<HTMLElement>(".export-feedback-dialog")!;
    const late = document.createElement("button");
    late.textContent = "后挂载按钮";
    // dialog 的父节点是遮罩；再往上一层才是可被 inert 的兄弟层（App 中为 .app-shell）
    dialog.parentElement!.parentElement!.appendChild(late);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(late.getAttribute("inert")).toBe("");
    expect(late.getAttribute("aria-hidden")).toBe("true");
    late.focus();
    expect(dialog.contains(document.activeElement)).toBe(true);
  });

  it("完成态无降级：3s 后自动收起，也可立即点「完成」", () => {
    vi.useFakeTimers();
    useExportFeedback.getState().completePdf([]);
    render(<ExportFeedbackDialog />);
    expect(screen.getByRole("heading", { level: 3 }).textContent).toBe("打印面板已关闭");
    expect(screen.getByText(/若您在打印面板中选择了「另存为 PDF」/)).toBeInTheDocument();
    expect(screen.getByText(/若取消了打印，可重新导出/)).toBeInTheDocument();
    const dialogText = document.querySelector(".export-feedback-dialog")!.textContent ?? "";
    expect(dialogText).not.toContain("已完成");
    expect(dialogText).not.toContain("已保存");
    act(() => {
      vi.advanceTimersByTime(2999);
    });
    expect(useExportFeedback.getState().pdf.phase).toBe("done");
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(useExportFeedback.getState().pdf.phase).toBe("idle");
    expect(document.querySelector(".export-feedback-dialog")).toBeNull();
  });

  it("完成态有降级：完整列出告警且不自动收起，点「完成」才关闭", () => {
    vi.useFakeTimers();
    useExportFeedback.getState().completePdf(["assets/a.png：读取源文件失败", "图表已回退为源码"]);
    render(<ExportFeedbackDialog />);
    expect(screen.getByText("以下内容未能完整导出")).toBeInTheDocument();
    expect(screen.getByText("assets/a.png：读取源文件失败")).toBeInTheDocument();
    expect(screen.getByText("图表已回退为源码")).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(10_000);
    });
    expect(useExportFeedback.getState().pdf.phase).toBe("done");
    fireEvent.click(screen.getByRole("button", { name: "完成" }));
    expect(useExportFeedback.getState().pdf.phase).toBe("idle");
  });
});
