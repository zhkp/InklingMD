// 保存状态指示器：显示文件已删除 / 保存失败 / 冲突 / 保存中 / 草稿未落盘 / 未保存 / 已保存时间
import { useWorkspace } from "../../store/workspace";
import { formatBinding } from "../../store/shortcuts";

interface SaveIndicatorProps {
  /** 窄编辑区紧凑模式：只显示「未保存草稿」，完整另存为提示保留在 title（#498 Codex 评审） */
  compact?: boolean;
}

export function SaveIndicator({ compact = false }: SaveIndicatorProps) {
  const dirty = useWorkspace((s) => s.dirty);
  const saving = useWorkspace((s) => s.saving);
  const saveError = useWorkspace((s) => s.saveError);
  const conflictPending = useWorkspace((s) => s.conflictPending);
  const lastSavedAt = useWorkspace((s) => s.lastSavedAt);
  const saveCurrent = useWorkspace((s) => s.saveCurrent);
  const deletedOnDisk = useWorkspace(
    (s) => s.openTabs.find((t) => t.path === s.activeTabPath)?.deletedOnDisk ?? false,
  );
  const isUntitled = useWorkspace(
    (s) => s.openTabs.find((t) => t.path === s.activeTabPath)?.isUntitled ?? false,
  );
  const saveShortcut = formatBinding("mod+s");

  if (deletedOnDisk) {
    // #363：文件已不在磁盘原处，自动保存已暂停；点击由用户选择重新创建 / 另存为
    return (
      <button
        type="button"
        className="save-indicator save-error"
        title="文件已在磁盘上被删除或移动，自动保存已暂停。点击选择重新创建或另存为"
        onClick={() => void saveCurrent({ interactive: true })}
      >
        文件已删除（已暂停自动保存）
      </button>
    );
  }
  if (saveError) {
    return <span className="save-indicator save-error">保存失败：{saveError}</span>;
  }
  if (conflictPending) {
    // #188：冲突入口是「自动保存已暂停」的关键操作点，改真实 <button>
    // 以获得原生键盘可达性（Tab 聚焦 + Enter/Space 激活）与无障碍语义
    return (
      <button
        type="button"
        className="save-indicator save-error"
        title="文件被外部程序修改，自动保存已暂停。点击进行冲突处理"
        onClick={() => void saveCurrent({ interactive: true })}
      >
        外部冲突（已暂停自动保存）
      </button>
    );
  }
  if (saving) return <span className="save-indicator">保存中…</span>;
  if (isUntitled) {
    // 未命名草稿：永远尚未落盘，无论是否已输入内容都要明示去向（#498）。
    // 点击等同 Ctrl/Cmd+S 另存为，给出可见的出口而不只是状态文字。
    return (
      <button
        type="button"
        className="save-indicator save-draft"
        title={`尚未保存到磁盘，点击或按 ${saveShortcut} 另存为`}
        onClick={() => void saveCurrent({ interactive: true })}
      >
        <span className="save-draft-label">未保存草稿</span>
        {!compact && (
          <span className="save-draft-detail">· {saveShortcut} 另存为</span>
        )}
      </button>
    );
  }
  if (dirty) return <span className="save-indicator">未保存</span>;
  if (lastSavedAt) {
    const t = new Date(lastSavedAt).toLocaleTimeString();
    return <span className="save-indicator save-ok">已保存 {t}</span>;
  }
  return <span className="save-indicator" />;
}
