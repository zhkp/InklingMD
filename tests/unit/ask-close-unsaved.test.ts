// 关闭未保存 tab 的三选一（#409）
//
// Web / E2E（非 Tauri）没有原生 message 对话框：必须回退到 window.confirm，
// 否则关闭确认根本不出现——「静默丢弃」就是这么回来的。

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/lib/fs", () => ({ isTauri: () => false }));

import { askCloseUnsaved } from "../../src/lib/dialogs";

const opts = { save: "保存并关闭", discard: "丢弃修改", cancel: "取消" };

beforeEach(() => {
  vi.restoreAllMocks();
});

describe("#409 askCloseUnsaved（Web 回退）", () => {
  it("确认 → 保存并关闭（不会静默丢弃）", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);

    await expect(askCloseUnsaved("「a.md」有未保存的修改。", opts)).resolves.toBe("save");
    expect(confirm).toHaveBeenCalledWith("「a.md」有未保存的修改。");
  });

  it("取消 / 弹窗不出现 → 取消关闭", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(false);

    await expect(askCloseUnsaved("「a.md」有未保存的修改。", opts)).resolves.toBe("cancel");
  });
});
