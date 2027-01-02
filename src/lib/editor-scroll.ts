// 编辑器滚动定位辅助（#500 复审）
// Milkdown 下 ProseMirror 自身认定的滚动容器与真实滚动宿主 `.editor-scroll` 不一致，
// `tr.scrollIntoView()` 不会真正移动编辑区视口（同类问题见 #136 源码模式退出恢复）。
// 这里用 `coordsAtPos` 换算目标位置在 `.editor-scroll` 中的真实 scrollTop，并校正
// editorZoom（CSS zoom）后的坐标缩放，让全局搜索命中跳转后编辑区可见地滚到命中行。

import type { EditorView } from "@milkdown/kit/prose/view";

/**
 * 读取滚动容器的有效 zoom（editorZoom != 100% 时 `.editor-scroll` 带 CSS zoom）。
 * 优先取 computed zoom（标准返回数值 "1.25"，旧实现返回百分比 "125%"），
 * 不可用时用「视口高度 / 布局高度」几何推断，最终兜底 1。
 * 源码模式切换恢复也复用同一换算，避免两份私有实现漂移（#500 复审）。
 */
export function getScrollZoom(el: HTMLElement, rect: DOMRect): number {
  try {
    const raw = window.getComputedStyle(el).zoom;
    if (typeof raw === "string" && raw.trim()) {
      const parsed = parseFloat(raw);
      if (Number.isFinite(parsed) && parsed > 0) {
        return raw.trim().endsWith("%") ? parsed / 100 : parsed;
      }
    }
  } catch {
    // 走几何兜底
  }
  if (el.clientHeight > 0 && rect.height > 0) {
    const inferred = rect.height / el.clientHeight;
    if (Number.isFinite(inferred) && inferred > 0) return inferred;
  }
  return 1;
}

/** 每个编辑滚动容器当前进行中的缓动帧（连续跳转时取消上一帧，避免两段动画打架） */
const scrollFrames = new WeakMap<HTMLElement, number>();
const SCROLL_DURATION_MS = 260;

/** 取消该滚动容器上进行中的缓动帧 */
function cancelEditorScroll(scroller: HTMLElement): void {
  const previous = scrollFrames.get(scroller);
  if (previous !== undefined) {
    cancelAnimationFrame(previous);
    scrollFrames.delete(scroller);
  }
}

/** 短时缓动滚动（与大纲面板的 280ms 同量级）：避免长文档原生 smooth 滚动耗时过长 */
function animateEditorScroll(scroller: HTMLElement, targetTop: number): void {
  cancelEditorScroll(scroller);
  const reduceMotion =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const startTop = scroller.scrollTop;
  const maxTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
  const endTop = Math.max(0, Math.min(targetTop, maxTop));
  if (reduceMotion || Math.abs(endTop - startTop) < 1) {
    scroller.scrollTop = endTop;
    scrollFrames.delete(scroller);
    return;
  }
  const startTime = performance.now();
  const step = (now: number) => {
    if (!scroller.isConnected) {
      scrollFrames.delete(scroller);
      return;
    }
    const progress = Math.min((now - startTime) / SCROLL_DURATION_MS, 1);
    const eased = 1 - Math.pow(1 - progress, 3);
    scroller.scrollTop = startTop + (endTop - startTop) * eased;
    if (progress < 1) {
      scrollFrames.set(scroller, requestAnimationFrame(step));
    } else {
      scroller.scrollTop = endTop;
      scrollFrames.delete(scroller);
    }
  };
  scrollFrames.set(scroller, requestAnimationFrame(step));
}

/**
 * 将 ProseMirror 文档位置滚动到编辑区视口内（约上三分之一处）。
 * 若目标已在视口安全边距内，不打扰当前滚动位置。
 */
export function scrollProsePosIntoView(view: EditorView, pos: number): void {
  if (!view.dom.isConnected) return;
  const scroller = view.dom.closest<HTMLElement>(".editor-scroll");
  if (!scroller || !scroller.isConnected) return;
  // 新的定位请求一开始就接管该容器：先停掉进行中的旧缓动；否则在「目标已在
  // 视口内」等早退路径下旧动画会继续把视口拽向旧目标（#500 复审）
  cancelEditorScroll(scroller);

  const clamped = Math.max(0, Math.min(pos, view.state.doc.content.size));
  let coords: { top: number; bottom: number };
  try {
    coords = view.coordsAtPos(clamped);
  } catch {
    return;
  }
  if (!coords) return;

  const rect = scroller.getBoundingClientRect();
  const zoom = getScrollZoom(scroller, rect);
  const posTop = scroller.scrollTop + (coords.top - rect.top) / zoom;
  const posBottom = scroller.scrollTop + (coords.bottom - rect.top) / zoom;
  const viewTop = scroller.scrollTop;
  const viewBottom = viewTop + scroller.clientHeight;
  const margin = 24;
  if (posTop >= viewTop + margin && posBottom <= viewBottom - margin) return;

  // 命中行放到视口约 30% 处：上下文可见，且长文档里比「贴底/贴顶」更容易阅读
  const desired = posTop - scroller.clientHeight * 0.3;
  animateEditorScroll(scroller, desired);
}
