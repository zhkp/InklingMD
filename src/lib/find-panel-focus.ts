// 查找面板关闭后的编辑器回焦调度（#500 复审）
// 关闭查找面板（Ctrl/Cmd+F 开关、Esc、关闭按钮）后，下一帧再把焦点还给编辑器；
// 期间若面板被重新打开或出现遮挡式模态/阻断弹窗，则放弃回焦，避免抢走新焦点。

export interface ScheduleEditorFocusOptions {
  /** 进行中的回焦帧引用（便于重复调用/卸载时取消） */
  frameRef: { current: number | null };
  /** 当前查找面板是否仍处于打开状态（同帧内被 Ctrl/Cmd+F 重开） */
  isPanelOpen: () => boolean;
  /** 当前是否有遮挡式模态/阻断弹窗 */
  isModalBlocking: () => boolean;
  /** 真正把焦点交给编辑器 */
  focusEditor: () => void;
}

/** 取消待执行的旧回焦帧 */
export function cancelEditorFocusFrame(frameRef: { current: number | null }): void {
  if (frameRef.current !== null) {
    cancelAnimationFrame(frameRef.current);
    frameRef.current = null;
  }
}

/** 调度一次编辑器回焦；重复调用会先取消旧帧 */
export function scheduleEditorFocus(options: ScheduleEditorFocusOptions): void {
  const { frameRef, isPanelOpen, isModalBlocking, focusEditor } = options;
  cancelEditorFocusFrame(frameRef);
  frameRef.current = requestAnimationFrame(() => {
    frameRef.current = null;
    if (isPanelOpen() || isModalBlocking()) return;
    focusEditor();
  });
}
