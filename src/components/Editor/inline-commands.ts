// 行内格式命令（#499）：供工具栏加粗 / 斜体 / 删除线 / 行内代码按钮复用。
// - 加粗/斜体/删除线走 prosemirror-commands 的 toggleMark：有选区切换选区 mark，
//   空选区切换 storedMarks（点击后继续输入即为该格式），与 Milkdown 键盘快捷键行为一致。
// - 行内代码与 Milkdown toggleInlineCodeCommand 同口径（与其它 mark 互斥），
//   但额外支持空选区设置 storedMarks，避免用户未选文字时点击出现「无反应」的死按钮。

import { toggleMark } from "@milkdown/kit/prose/commands";
import type { EditorView } from "@milkdown/kit/prose/view";

export type InlineMarkName = "strong" | "emphasis" | "strike_through" | "inlineCode";

export function toggleInlineFormat(view: EditorView, name: InlineMarkName): void {
  const { state } = view;
  const markType = state.schema.marks[name];
  if (!markType) return;

  if (name !== "inlineCode") {
    toggleMark(markType)(state, (tr) => view.dispatch(tr), view);
    view.focus();
    return;
  }

  const { selection } = state;

  // 空选区：切换 storedMarks（点击后输入的行内代码与加粗等一致）
  if (selection.empty) {
    const $pos = selection.$from;
    if (!$pos.parent.type.allowsMarkType(markType)) {
      view.focus();
      return;
    }
    // MarkType.isInSet 未命中时返回 undefined（不是 null），必须用真值判断
    const active = Boolean(markType.isInSet(state.storedMarks ?? $pos.marks()));
    const tr = state.tr;
    if (active) {
      tr.removeStoredMark(markType);
    } else {
      // 行内代码与其它 mark 互斥（同 Milkdown toggleInlineCodeCommand 口径）
      for (const mark of Object.values(state.schema.marks)) {
        if (mark !== markType) tr.removeStoredMark(mark);
      }
      tr.addStoredMark(markType.create());
    }
    view.dispatch(tr);
    view.focus();
    return;
  }

  // 非空选区：遍历全部 ranges（CellSelection 跨单元格时与 toggleMark 口径一致），
  // 已含行内代码则全部移除；否则移除其它 mark 后添加（互斥）
  const { ranges } = selection;
  const has = ranges.some((range) =>
    state.doc.rangeHasMark(range.$from.pos, range.$to.pos, markType),
  );
  const tr = state.tr;
  for (const range of ranges) {
    const rangeFrom = range.$from.pos;
    const rangeTo = range.$to.pos;
    if (has) {
      tr.removeMark(rangeFrom, rangeTo, markType);
    } else {
      for (const mark of Object.values(state.schema.marks)) {
        if (mark !== markType) tr.removeMark(rangeFrom, rangeTo, mark);
      }
      tr.addMark(rangeFrom, rangeTo, markType.create());
    }
  }
  view.dispatch(tr);
  view.focus();
}
