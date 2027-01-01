// 侧栏搜索 / 快速打开可见入口（#500）
// 无需键盘即可从界面发现并打开全局搜索与 Quick Open，且可访问名称/焦点样式齐全。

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

describe("Sidebar 搜索 / 快速打开可见入口（#500）", () => {
  it("header 放大镜按钮打开全局搜索，tooltip 带快捷键", () => {
    const onOpenGlobalSearch = vi.fn();
    render(
      <Sidebar
        onNewDocument={vi.fn()}
        onOpenGlobalSearch={onOpenGlobalSearch}
        onOpenQuickOpen={vi.fn()}
      />,
    );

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

  it("侧栏提供可见的快速打开按钮与 P 快捷键键帽提示", () => {
    const onOpenQuickOpen = vi.fn();
    render(
      <Sidebar
        onNewDocument={vi.fn()}
        onOpenGlobalSearch={vi.fn()}
        onOpenQuickOpen={onOpenQuickOpen}
      />,
    );

    const quick = screen.getByRole("button", { name: "快速打开文件" });
    expect(quick.tagName).toBe("BUTTON");
    expect(quick.getAttribute("title")).toBe(
      `快速打开文件 (${formatBinding("mod+p")})`,
    );
    expect(quick.querySelector(".sidebar-kbd")?.textContent).toBe(
      formatBinding("mod+p"),
    );
    expect(quick.getAttribute("aria-keyshortcuts")).toMatch(
      /^(Control|Meta)\+P$/,
    );
    fireEvent.click(quick);
    expect(onOpenQuickOpen).toHaveBeenCalledTimes(1);
  });

  it("入口复用线性图标组尺寸（与打开文件夹按钮同为 16px SVG）", () => {
    render(
      <Sidebar
        onNewDocument={vi.fn()}
        onOpenGlobalSearch={vi.fn()}
        onOpenQuickOpen={vi.fn()}
      />,
    );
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
