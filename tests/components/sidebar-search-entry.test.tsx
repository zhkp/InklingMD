// 侧栏全局搜索可见入口 + 快速打开入口位置（#500 复审）
// 全局搜索：侧栏 header 放大镜按钮（低占位、带 tooltip 快捷键与 aria-keyshortcuts）。
// 快速打开：键盘优先的导航动作，不设常驻侧栏行、也不塞进「更多操作」菜单；
// 可见入口在全局搜索面板页脚/空态切换与快捷键说明里按需给出。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Sidebar } from "../../src/components/Sidebar/Sidebar";
import { useWorkspace } from "../../src/store/workspace";
import { formatBinding } from "../../src/store/shortcuts";

beforeEach(() => {
  useWorkspace.setState({
    rootPath: null,
    workspaceMode: null,
    tree: null,
    workspaceLoading: false,
    recentFiles: [],
    bookmarks: [],
  });
});

afterEach(() => cleanup());

describe("Sidebar 全局搜索可见入口（#500）", () => {
  it("header 放大镜按钮打开全局搜索，tooltip 带快捷键", () => {
    const onOpenGlobalSearch = vi.fn();
    render(<Sidebar onNewDocument={vi.fn()} onOpenGlobalSearch={onOpenGlobalSearch} />);

    const search = screen.getByRole("button", { name: "全局搜索" });
    expect(search.tagName).toBe("BUTTON");
    expect(search.getAttribute("title")).toBe(
      `全局搜索 (${formatBinding("mod+shift+f")})`,
    );
    expect(search.getAttribute("aria-keyshortcuts")).toMatch(
      /^(Control|Meta)\+Shift\+F$/,
    );
    fireEvent.click(search);
    expect(onOpenGlobalSearch).toHaveBeenCalledTimes(1);
  });

  it("侧栏不常驻快速打开行：文件树上方不额外占用视觉层级", () => {
    render(<Sidebar onNewDocument={vi.fn()} onOpenGlobalSearch={vi.fn()} />);
    expect(screen.queryByRole("button", { name: "快速打开文件" })).toBeNull();
    expect(document.querySelector(".sidebar-quick-open")).toBeNull();
  });

  it("全局搜索入口复用线性图标组尺寸（与打开文件夹按钮同为 16px SVG）", () => {
    render(<Sidebar onNewDocument={vi.fn()} onOpenGlobalSearch={vi.fn()} />);
    const search = screen.getByRole("button", { name: "全局搜索" });
    const folder = screen.getByRole("button", { name: "打开文件夹" });
    expect(search.firstElementChild?.getAttribute("width")).toBe(
      folder.firstElementChild?.getAttribute("width"),
    );
    expect(search.firstElementChild?.getAttribute("height")).toBe(
      folder.firstElementChild?.getAttribute("height"),
    );
    expect(search.firstElementChild?.getAttribute("width")).toBe("16");
  });
});
