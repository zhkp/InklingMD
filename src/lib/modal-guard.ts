// 遮挡式模态的全局只读探针（#500 复审）
// window 层全局快捷键已由 App 注入 isModalOpen 守卫，但 CodeMirror keymap
// （Mod-f / Mod-r）与源码查找面板内 keydown 在到达 window 之前就会执行，
// 需要这些入口也能判断「当前是否有遮挡式模态打开」。由 App 挂载时注册探针，
// 未挂载（独立渲染/单测）时默认视为无模态。

type OpenModalProbe = () => boolean;

let openModalProbe: OpenModalProbe | null = null;

/** App 挂载时注入当前模态判定（activeModal 六模态 + 文件冲突 / PDF 反馈等阻断模态） */
export function setOpenModalProbe(probe: OpenModalProbe | null): void {
  openModalProbe = probe;
}

/** 当前是否有遮挡式模态打开（探针未注册时返回 false） */
export function isOpenModalBlocking(): boolean {
  return openModalProbe ? openModalProbe() : false;
}
