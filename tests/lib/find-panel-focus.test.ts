// 查找面板关闭后的编辑器回焦调度（#500 复审）：
// 覆盖下一帧回焦、重复调度取消旧帧、同帧面板重开/遮挡式模态出现时放弃回焦。

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cancelEditorFocusFrame,
  scheduleEditorFocus,
} from "../../src/lib/find-panel-focus";

const originalRaf = window.requestAnimationFrame;
const originalCaf = window.cancelAnimationFrame;

function installFrameQueue() {
  let nextId = 0;
  const frames = new Map<number, FrameRequestCallback>();
  const requestAnimationFrame = vi.fn((cb: FrameRequestCallback) => {
    const id = ++nextId;
    frames.set(id, (time: number) => {
      frames.delete(id);
      cb(time);
    });
    return id;
  });
  const cancelAnimationFrame = vi.fn((id: number) => {
    frames.delete(id);
  });
  window.requestAnimationFrame = requestAnimationFrame as unknown as typeof window.requestAnimationFrame;
  window.cancelAnimationFrame = cancelAnimationFrame as unknown as typeof window.cancelAnimationFrame;
  return { frames, requestAnimationFrame, cancelAnimationFrame };
}

afterEach(() => {
  window.requestAnimationFrame = originalRaf;
  window.cancelAnimationFrame = originalCaf;
  vi.restoreAllMocks();
});

describe("scheduleEditorFocus", () => {
  it("下一帧在面板已关且无遮挡模态时把焦点还给编辑器", () => {
    const { frames, requestAnimationFrame } = installFrameQueue();
    const frameRef = { current: null as number | null };
    const focusEditor = vi.fn();

    scheduleEditorFocus({
      frameRef,
      isPanelOpen: () => false,
      isModalBlocking: () => false,
      focusEditor,
    });

    expect(requestAnimationFrame).toHaveBeenCalledTimes(1);
    expect(frames.size).toBe(1);
    expect(frameRef.current).not.toBeNull();
    expect(focusEditor).not.toHaveBeenCalled();

    const run = [...frames.values()][0];
    run(100);
    expect(focusEditor).toHaveBeenCalledTimes(1);
    expect(frameRef.current).toBeNull();
    expect(frames.size).toBe(0);
  });

  it("重复调度先取消旧帧，仅最新一次生效", () => {
    const { frames, cancelAnimationFrame } = installFrameQueue();
    const frameRef = { current: null as number | null };
    const focusEditor = vi.fn();
    const deps = {
      frameRef,
      isPanelOpen: () => false,
      isModalBlocking: () => false,
      focusEditor,
    };

    scheduleEditorFocus(deps);
    const firstId = [...frames.keys()][0];
    scheduleEditorFocus(deps);

    expect(cancelAnimationFrame).toHaveBeenCalledWith(firstId);
    expect(frames.size).toBe(1);
    const run = [...frames.values()][0];
    run(200);
    expect(focusEditor).toHaveBeenCalledTimes(1);
    expect(frameRef.current).toBeNull();
  });

  it("同帧内面板被 Ctrl/Cmd+F 重开：放弃回焦，避免抢走新面板焦点", () => {
    const { frames } = installFrameQueue();
    let panelOpen = false;
    const frameRef = { current: null as number | null };
    const focusEditor = vi.fn();

    scheduleEditorFocus({
      frameRef,
      isPanelOpen: () => panelOpen,
      isModalBlocking: () => false,
      focusEditor,
    });
    panelOpen = true;

    [...frames.values()][0](100);
    expect(focusEditor).not.toHaveBeenCalled();
    expect(frameRef.current).toBeNull();
  });

  it("同帧内出现遮挡式模态/阻断弹窗：放弃回焦", () => {
    const { frames } = installFrameQueue();
    const frameRef = { current: null as number | null };
    const focusEditor = vi.fn();

    scheduleEditorFocus({
      frameRef,
      isPanelOpen: () => false,
      isModalBlocking: () => true,
      focusEditor,
    });

    [...frames.values()][0](100);
    expect(focusEditor).not.toHaveBeenCalled();
    expect(frameRef.current).toBeNull();
  });

  it("卸载/取消：取消待执行帧且清理引用，不触发回焦", () => {
    const { frames, cancelAnimationFrame } = installFrameQueue();
    const frameRef = { current: null as number | null };
    const focusEditor = vi.fn();

    scheduleEditorFocus({
      frameRef,
      isPanelOpen: () => false,
      isModalBlocking: () => false,
      focusEditor,
    });
    const id = [...frames.keys()][0];
    cancelEditorFocusFrame(frameRef);

    expect(cancelAnimationFrame).toHaveBeenCalledWith(id);
    expect(frameRef.current).toBeNull();
    expect(frames.size).toBe(0);
    expect(focusEditor).not.toHaveBeenCalled();
  });
});
