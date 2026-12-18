// 偏好设置面板（模态）
// 集中展示可由用户开关的编辑器行为，直接读写 settings store，实时生效。

import { useEffect, useState } from "react";
import { useSettings, type CodeBlockTheme } from "../../store/settings";
import type { ContentSpacing } from "../../theme/content-spacing";
import { IconX } from "../icons";
import "./SettingsPanel.css";
import { RecoveryPanel } from "../Recovery/RecoveryPanel";
import {
  applyRecovery,
  discardDrafts,
  listDraftsForUi,
  markDraftsHandled,
  type RecoverableDraft,
} from "../../lib/session-recovery";

const CODE_THEME_OPTIONS: { value: CodeBlockTheme; label: string }[] = [
  { value: "oneDark", label: "墨夜（暖炭底高亮）" },
  { value: "light", label: "纸页（暖纸底高亮）" },
  { value: "none", label: "无高亮" },
];

const CONTENT_SPACING_OPTIONS: {
  value: ContentSpacing;
  label: string;
  description: string;
}[] = [
  { value: "relaxed", label: "宽松", description: "舒展从容，适合精读与演示" },
  { value: "balanced", label: "适中", description: "均衡耐读 · 推荐" },
  { value: "compact", label: "紧凑", description: "一屏更多内容，适合资料密集的长文" },
];

export function SettingsPanel({ onClose }: { onClose: () => void }) {
  const formulaAutoNumber = useSettings((s) => s.formulaAutoNumber);
  const codeBlockTheme = useSettings((s) => s.codeBlockTheme);
  const contentSpacing = useSettings((s) => s.contentSpacing);
  const focusMode = useSettings((s) => s.focusMode);
  const typewriterMode = useSettings((s) => s.typewriterMode);
  const autoPair = useSettings((s) => s.autoPair);
  const spellcheck = useSettings((s) => s.spellcheck);
  const privacyNoDraftOnDisk = useSettings((s) => s.privacyNoDraftOnDisk);
  const setFormulaAutoNumber = useSettings((s) => s.setFormulaAutoNumber);
  const setCodeBlockTheme = useSettings((s) => s.setCodeBlockTheme);
  const setContentSpacing = useSettings((s) => s.setContentSpacing);
  const setFocusMode = useSettings((s) => s.setFocusMode);
  const setTypewriterMode = useSettings((s) => s.setTypewriterMode);
  const setAutoPair = useSettings((s) => s.setAutoPair);
  const setSpellcheck = useSettings((s) => s.setSpellcheck);
  const setPrivacyNoDraftOnDisk = useSettings((s) => s.setPrivacyNoDraftOnDisk);
  const reset = useSettings((s) => s.reset);

  // 恢复面板：打开时才读盘（正常情况下 recovery/ 目录可能还不存在）
  const [recoveryOpen, setRecoveryOpen] = useState(false);
  const [recoveryDrafts, setRecoveryDrafts] = useState<RecoverableDraft[]>([]);

  // Esc 键关闭面板
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="settings-backdrop" onClick={onClose}>
      <div className="settings-modal" onClick={(e) => e.stopPropagation()}>
        <div className="settings-header">
          <span className="settings-title">偏好设置</span>
          <button className="settings-close" onClick={onClose} title="关闭">
            <IconX size={15} />
          </button>
        </div>
        <div className="settings-body">
          <section className="settings-group" aria-labelledby="settings-writing-title">
            <h3 className="settings-group-title" id="settings-writing-title">写作</h3>
            <label className="settings-row">
              <div className="settings-label">
                <span className="settings-name">专注模式</span>
                <span className="settings-desc">弱化非当前段落，聚焦当前内容</span>
              </div>
              <input
                type="checkbox"
                className="settings-toggle"
                checked={focusMode}
                onChange={(e) => setFocusMode(e.target.checked)}
              />
            </label>

            <label className="settings-row">
              <div className="settings-label">
                <span className="settings-name">打字机模式</span>
                <span className="settings-desc">当前编辑行始终保持在视窗垂直居中</span>
              </div>
              <input
                type="checkbox"
                className="settings-toggle"
                checked={typewriterMode}
                onChange={(e) => setTypewriterMode(e.target.checked)}
              />
            </label>

            <label className="settings-row">
              <div className="settings-label">
                <span className="settings-name">自动配对补全</span>
                <span className="settings-desc">输入括号/引号自动配对，光标置中；选中文字输入符号则包裹</span>
              </div>
              <input
                type="checkbox"
                className="settings-toggle"
                checked={autoPair}
                onChange={(e) => setAutoPair(e.target.checked)}
              />
            </label>

            <label className="settings-row">
              <div className="settings-label">
                <span className="settings-name">拼写检查</span>
                <span className="settings-desc">浏览器原生拼写检查（红波浪线）</span>
              </div>
              <input
                type="checkbox"
                className="settings-toggle"
                checked={spellcheck}
                onChange={(e) => setSpellcheck(e.target.checked)}
              />
            </label>
          </section>

          <section className="settings-group" aria-labelledby="settings-typography-title">
            <h3 className="settings-group-title" id="settings-typography-title">排版</h3>
            <div className="settings-spacing">
              <div className="settings-label">
                <span className="settings-name">行段间距</span>
                <span className="settings-desc" id="content-spacing-description">
                  调节正文行高与段落、标题、列表之间的留白节奏，实时生效
                </span>
              </div>
              <div
                className="spacing-options"
                role="radiogroup"
                aria-label="行段间距"
                aria-describedby="content-spacing-description"
              >
                {CONTENT_SPACING_OPTIONS.map((option) => (
                  <label
                    className="spacing-option"
                    data-spacing={option.value}
                    key={option.value}
                  >
                    <input
                      type="radio"
                      name="content-spacing"
                      className="spacing-option-input"
                      value={option.value}
                      checked={contentSpacing === option.value}
                      aria-label={`${option.label}：${option.description}`}
                      onChange={() => setContentSpacing(option.value)}
                    />
                    <span className="spacing-preview" aria-hidden="true">
                      <span className="spacing-preview-paragraph">
                        墨落纸面，字句成行。<br />让思绪自然舒展。
                      </span>
                      <span className="spacing-preview-paragraph">
                        留白有序，段落分明。<br />阅读回到内容本身。
                      </span>
                    </span>
                    <span className="spacing-option-label">{option.label}</span>
                    <span className="spacing-option-description">{option.description}</span>
                  </label>
                ))}
              </div>
            </div>

            <div className="settings-row settings-row-select">
              <div className="settings-label">
                <span className="settings-name">代码块语法高亮主题</span>
                <span className="settings-desc">独立于应用明暗模式的代码配色</span>
              </div>
              <select
                className="settings-select"
                value={codeBlockTheme}
                onChange={(e) => setCodeBlockTheme(e.target.value as CodeBlockTheme)}
              >
                {CODE_THEME_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </div>

            <label className="settings-row">
              <div className="settings-label">
                <span className="settings-name">公式自动编号</span>
                <span className="settings-desc">块级公式按文档顺序自动编号 (1)(2)…</span>
              </div>
              <input
                type="checkbox"
                className="settings-toggle"
                checked={formulaAutoNumber}
                onChange={(e) => setFormulaAutoNumber(e.target.checked)}
              />
            </label>
          </section>

          <section className="settings-group" aria-labelledby="settings-privacy-title">
            <h3 className="settings-group-title" id="settings-privacy-title">数据与隐私</h3>
            <label className="settings-row">
              <div className="settings-label">
                <span className="settings-name">隐私模式：不把正文写到磁盘</span>
                <span className="settings-desc">
                  关闭崩溃恢复副本；开启时会清掉本窗口已保留的副本，崩溃后未保存内容无法找回
                </span>
              </div>
              <input
                type="checkbox"
                className="settings-toggle"
                checked={privacyNoDraftOnDisk}
                onChange={(e) => setPrivacyNoDraftOnDisk(e.target.checked)}
              />
            </label>

            <div className="settings-row">
              <div className="settings-label">
                <span className="settings-name">恢复未保存内容</span>
                <span className="settings-desc">
                  查看崩溃 / 强制结束后留下的草稿副本，可选择性恢复或丢弃（只有标记为已处理、且超过 7 天的才会被清理）。
                </span>
              </div>
              <button
                onClick={async () => {
                  setRecoveryDrafts(await listDraftsForUi());
                  setRecoveryOpen(true);
                }}
              >
                查看副本
              </button>
            </div>
          </section>
        </div>
        {recoveryOpen && (
          <RecoveryPanel
            drafts={recoveryDrafts}
            onClose={() => setRecoveryOpen(false)}
            onRestore={async (selected) => {
              // 恢复**不删**草稿：已打开且 dirty 的 tab 不会被合并（内容只在草稿里），
              // 新建的恢复 tab 在下一次编辑前也没有新副本——删了就是净丢内容。
              // 草稿由「保存成功」或 TTL 清理收尾（与启动弹窗同一契约）。
              await applyRecovery(selected);
              // 恢复**不标 handled**：草稿留到「保存成功」或用户显式丢弃
              setRecoveryOpen(false);
            }}
            onDiscard={async (selected) => {
              await discardDrafts(selected);
              await markDraftsHandled(selected);
              setRecoveryDrafts(await listDraftsForUi());
            }}
          />
        )}
        <div className="settings-footer">
          <button className="settings-reset" onClick={reset}>
            恢复默认
          </button>
        </div>
      </div>
    </div>
  );
}

export default SettingsPanel;
