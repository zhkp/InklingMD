// 更多功能收纳下拉菜单：新建文档、全屏/禅模式、快捷键帮助、偏好设置
import { useRef } from "react";
import { useMenuA11y } from "../../hooks/useMenuA11y";
import { formatBinding } from "../../store/shortcuts";
import {
  IconFilePlus,
  IconMaximize,
  IconHelpCircle,
  IconSettings,
  IconMoreHorizontal,
} from "../icons";

interface MoreMenuProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  zenMode: boolean;
  onToggleZen: () => void;
  /** 新建未命名草稿（#498：顶栏也可直接开始写） */
  onNewDocument: () => void;
  onOpenShortcuts: () => void;
  onOpenSettings: () => void;
}

export function MoreMenu({
  open,
  onOpenChange,
  zenMode,
  onToggleZen,
  onNewDocument,
  onOpenShortcuts,
  onOpenSettings,
}: MoreMenuProps) {
  const menuRef = useRef<HTMLDivElement | null>(null);
  // #188：打开聚焦首项 + 方向键导航
  useMenuA11y({ ref: menuRef, enabled: open, focusFirstOnOpen: true });

  return (
    <div className="export-menu">
      <button
        className="topbar-btn"
        onClick={() => onOpenChange(!open)}
        title="更多操作"
        aria-label="更多操作"
        aria-haspopup="menu"
        aria-expanded={open}
      >
        <IconMoreHorizontal size={16} />
      </button>
      {open && (
        <>
          <div className="export-backdrop" data-titlebar-overlay="" onClick={() => onOpenChange(false)} />
          <div className="export-dropdown" role="menu" ref={menuRef}>
            <button
              className="export-item"
              role="menuitem"
              onClick={() => {
                onOpenChange(false);
                onNewDocument();
              }}
            >
              <IconFilePlus size={14} />
              新建文档
              <span className="export-item-hint">{formatBinding("mod+n")}</span>
            </button>
            <div className="export-sep" />
            <button
              className={`export-item${zenMode ? " export-item-active" : ""}`}
              role="menuitem"
              onClick={() => {
                onOpenChange(false);
                onToggleZen();
              }}
            >
              <IconMaximize size={14} />
              {zenMode ? "退出禅模式" : "禅模式"}
            </button>
            <div className="export-sep" />
            <button
              className="export-item" role="menuitem"
              onClick={() => {
                onOpenChange(false);
                onOpenShortcuts();
              }}
            >
              <IconHelpCircle size={14} />
              快捷键说明
            </button>
            <button
              className="export-item" role="menuitem"
              onClick={() => {
                onOpenChange(false);
                onOpenSettings();
              }}
            >
              <IconSettings size={14} />
              偏好设置
            </button>
          </div>
        </>
      )}
    </div>
  );
}
