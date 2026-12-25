// 偏好设置面板（模态）
// 集中展示可由用户开关的编辑器行为，直接读写 settings store，实时生效。

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useSettings, type CodeBlockTheme } from "../../store/settings";
import { useWorkspace } from "../../store/workspace";
import type { ContentSpacing } from "../../theme/content-spacing";
import { IconMaximize, IconX } from "../icons";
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
  { value: "light", label: "纸页（暖纸底高亮）" },
  { value: "oneDark", label: "墨夜（暖炭底高亮）" },
  { value: "none", label: "无高亮" },
];

const CONTENT_SPACING_OPTIONS: {
  value: ContentSpacing;
  label: string;
  description: string;
  recommended?: boolean;
}[] = [
  { value: "relaxed", label: "宽松", description: "舒展从容，适合精读与演示" },
  { value: "balanced", label: "适中", description: "均衡耐读，开箱默认", recommended: true },
  { value: "compact", label: "紧凑", description: "一屏更多，适合长文速读" },
];

/** 三档样张共用同一段真实内容：标题 / 两段正文 / 列表 / 引用，差异只来自行段间距本身。 */
function SpacingSpecimen({ value }: { value: ContentSpacing }) {
  return (
    <div
      className="spacing-page editor-scroll"
      data-content-spacing={value}
      aria-hidden="true"
    >
      <div className="milkdown spacing-page-sheet">
        <div className="ProseMirror spacing-page-prose">
          <h3>山居秋暝</h3>
          <p>空山新雨后，天气晚来秋。明月松间照，清泉石上流。</p>
          <p>竹喧归浣女，莲动下渔舟。</p>
          <ul>
            <li>松间明月</li>
            <li>石上清泉</li>
          </ul>
          <blockquote>
            <p>诗中有画，画中有诗。</p>
          </blockquote>
        </div>
      </div>
    </div>
  );
}

/**
 * 试读控制条：偏好设置退场后浮在真实文档上方，三档点击 / 方向键即时切换，
 * 让用户直接在复杂长文里比较行段节奏，不必反复开关设置面板。
 */
function SpacingTrialDock({
  value,
  onChange,
  onExit,
}: {
  value: ContentSpacing;
  onChange: (value: ContentSpacing) => void;
  onExit: () => void;
}) {
  return (
    <div className="spacing-trial" role="region" aria-label="行段间距试读">
      <div className="spacing-trial-title">
        <span className="spacing-trial-dot" aria-hidden="true" />
        <span className="spacing-trial-name">行段间距</span>
        <span className="spacing-trial-state">试读中</span>
      </div>
      <div className="spacing-trial-options" role="radiogroup" aria-label="行段间距（试读）">
        {CONTENT_SPACING_OPTIONS.map((option) => (
          <label className="spacing-trial-option" key={option.value} data-spacing={option.value}>
            <input
              type="radio"
              name="content-spacing-trial"
              className="spacing-trial-input"
              value={option.value}
              checked={value === option.value}
              aria-label={option.label}
              onChange={() => onChange(option.value)}
            />
            <span className="spacing-trial-pill">{option.label}</span>
          </label>
        ))}
      </div>
      <span className="spacing-trial-hint" aria-hidden="true">← → 切换 · Esc 返回</span>
      <button type="button" className="spacing-trial-done" onClick={onExit}>
        返回设置
      </button>
    </div>
  );
}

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

  // 行段间距试读：偏好设置退场，只留底部悬浮切换条，真实文档保持可见并即时重排
  const hasDocument = useWorkspace((s) => s.currentFile !== null);
  const [spacingTrial, setSpacingTrial] = useState(false);
  const bodyRef = useRef<HTMLDivElement>(null);
  const bodyScrollRef = useRef(0);
  const trialButtonRef = useRef<HTMLButtonElement>(null);
  const wasTrialingRef = useRef(false);

  // Esc：试读中先退回设置面板，否则关闭面板
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (spacingTrial) setSpacingTrial(false);
      else onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, spacingTrial]);

  // 进入试读：焦点交给当前档位，键盘可立即 ← → 切换
  useEffect(() => {
    if (!spacingTrial) return;
    document.querySelector<HTMLInputElement>(".spacing-trial-input:checked")?.focus();
  }, [spacingTrial]);

  // 退出试读：恢复面板滚动位置，焦点回到「在文档中试读」按钮
  useLayoutEffect(() => {
    if (spacingTrial) {
      wasTrialingRef.current = true;
      return;
    }
    if (!wasTrialingRef.current) return;
    wasTrialingRef.current = false;
    // preventScroll：聚焦按钮时别把刚恢复的面板滚动位置又拽到底部
    trialButtonRef.current?.focus({ preventScroll: true });
    if (bodyRef.current) bodyRef.current.scrollTop = bodyScrollRef.current;
  }, [spacingTrial]);

  const startSpacingTrial = () => {
    bodyScrollRef.current = bodyRef.current?.scrollTop ?? 0;
    setSpacingTrial(true);
  };

  if (spacingTrial) {
    return (
      <SpacingTrialDock
        value={contentSpacing}
        onChange={setContentSpacing}
        onExit={() => setSpacingTrial(false)}
      />
    );
  }

  return (
    <div className="settings-backdrop" data-titlebar-overlay="" onClick={onClose}>
      <div className="settings-modal" onClick={(e) => e.stopPropagation()}>
        <div className="settings-header">
          <span className="settings-title">偏好设置</span>
          <button className="settings-close" onClick={onClose} title="关闭">
            <IconX size={15} />
          </button>
        </div>
        <div className="settings-body" ref={bodyRef}>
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
                    <SpacingSpecimen value={option.value} />
                    <div className="spacing-option-meta">
                      <div className="spacing-option-heading">
                        <span className="spacing-option-label">{option.label}</span>
                        {option.recommended && (
                          <span className="spacing-option-badge">推荐</span>
                        )}
                      </div>
                      <span className="spacing-option-description">
                        {option.description}
                      </span>
                    </div>
                  </label>
                ))}
              </div>
              <div className="spacing-trial-entry">
                <button
                  type="button"
                  className="spacing-trial-open"
                  ref={trialButtonRef}
                  disabled={!hasDocument}
                  onClick={startSpacingTrial}
                  title={hasDocument ? undefined : "打开一篇文档后可在真实页面中试读"}
                >
                  <IconMaximize size={13} />
                  在文档中试读
                </button>
                <span className="spacing-trial-tip">
                  {hasDocument
                    ? "收起设置，在真实文档里切换三档，即时对比长文排版"
                    : "打开文档后可在真实页面中试读"}
                </span>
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
