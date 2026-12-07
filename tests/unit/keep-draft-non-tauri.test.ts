// 非 Tauri（Web / preview）下的 keepDraftOnClose（#409）
//
// 浏览器端没有文件型草稿通道：没有副本可留，但也不能因此挡住关闭
// （否则用户点「保留副本」会得到一个永远关不掉的标签页）。

import { beforeEach, describe, expect, it, vi } from "vitest";

const { writeRecoveryFileMock } = vi.hoisted(() => ({
  writeRecoveryFileMock: vi.fn(async () => undefined),
}));

vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => false, invoke: vi.fn() }));
vi.mock("../../src/lib/fs", () => ({
  writeRecoveryFile: writeRecoveryFileMock,
  readRecoveryFile: vi.fn(),
  deletePath: vi.fn(),
}));

import { keepDraftOnClose } from "../../src/lib/draft-journal";

beforeEach(() => {
  writeRecoveryFileMock.mockClear();
});

describe("#409 非 Tauri 下的保留副本", () => {
  it("没有草稿通道时不写盘，但放行关闭（返回 true）", async () => {
    await expect(
      keepDraftOnClose({ path: "/w/a.md", isUntitled: false, content: "留一份" }),
    ).resolves.toBe(true);
    expect(writeRecoveryFileMock).not.toHaveBeenCalled();
  });
});
