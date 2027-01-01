// #498 新建文档入口可发现性：
// - 侧栏「+」菜单：新建文档 / 新建文件 / 新建文件夹，无工作区时智能禁用并提示；
// - 顶栏更多菜单：新建文档入口；
// - 快捷键帮助列出 Ctrl/Cmd+N 并标识固定（保留）快捷键；自定义面板展示固定清单；
// - 草稿标识一致：标签页 / 顶栏同名「未命名 N」，保存指示器明示未落盘草稿与另存为出口。

import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Sidebar } from "../../src/components/Sidebar/Sidebar";
import { MoreMenu } from "../../src/components/Topbar/MoreMenu";
import { EditorTopbar } from "../../src/components/Topbar/EditorTopbar";
import { SaveIndicator } from "../../src/components/Topbar/SaveIndicator";
import { TabsBar } from "../../src/components/Tabs/TabsBar";
import { ShortcutsHelp } from "../../src/components/Shortcuts/ShortcutsHelp";
import { ShortcutsCustomize } from "../../src/components/Shortcuts/ShortcutsCustomize";
import { TREE_ACTION_EVENT } from "../../src/components/Sidebar/treeShared";
import { useWorkspace, type OpenTab } from "../../src/store/workspace";
import { formatBinding } from "../../src/store/shortcuts";
import { untitledLabel } from "../../src/lib/path-utils";
import type { FileNode } from "../../src/lib/fs";

function dir(path: string, children: FileNode[] = []): FileNode {
  return { name: path.split("/").pop() ?? path, path, is_dir: true, children };
}

function makeTab(overrides: Partial<OpenTab> = {}): OpenTab {
  return {
    path: "/workspace/a.md",
    docId: "doc-a",
    content: "",
    cursorPos: null,
    scrollTop: 0,
    dirty: false,
    isUntitled: false,
    lastSavedAt: null,
    ...overrides,
  };
}

const baseState = {
  rootPath: "/workspace",
  workspaceMode: "folder" as const,
  tree: null as FileNode | null,
  workspaceLoading: false,
  recentFiles: [],
  bookmarks: [],
  expandedDirs: new Set<string>(["/workspace"]),
  loadedDirs: new Set<string>(["/workspace"]),
  loadingDirs: new Set<string>(),
  directoryErrors: new Map<string, string>(),
  openTabs: [] as OpenTab[],
  activeTabPath: null as string | null,
  currentFile: null as string | null,
  currentContent: "",
  dirty: false,
  saving: false,
  saveError: null as string | null,
  conflictPending: false,
  lastSavedAt: null as number | null,
  splitFile: null as string | null,
  splitContent: "",
};

beforeEach(() => {
  useWorkspace.setState({ ...baseState });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("#498 侧栏「+」新建菜单", () => {
  it("无工作区：菜单可见，新建文档可用，新建文件/文件夹禁用并给出提示", () => {
    useWorkspace.setState({ tree: null, workspaceMode: null, rootPath: null });
    const onNewDocument = vi.fn();
    render(<Sidebar onNewDocument={onNewDocument} />);

    const trigger = screen.getByRole("button", { name: "新建" });
    expect(trigger).toHaveAttribute("aria-haspopup", "menu");
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(trigger);

    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("menu", { name: "新建" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: /^新建文档/ })).toBeEnabled();
    expect(screen.getByRole("menuitem", { name: /^新建文件$/ })).toBeDisabled();
    expect(screen.getByRole("menuitem", { name: /^新建文件夹$/ })).toBeDisabled();
    expect(screen.getByText("打开文件夹后可用")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("menuitem", { name: /^新建文档/ }));
    expect(onNewDocument).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("menu", { name: "新建" })).toBeNull();
  });

  it("已打开工作区：新建文件/文件夹派发文件树行内新建事件（根目录，file/dir）", () => {
    useWorkspace.setState({ tree: dir("/workspace", []) });
    render(<Sidebar onNewDocument={() => {}} />);
    const events: unknown[] = [];
    const listener = (e: Event) => events.push((e as CustomEvent).detail);
    window.addEventListener(TREE_ACTION_EVENT, listener);

    fireEvent.click(screen.getByRole("button", { name: "新建" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /^新建文件$/ }));
    expect(screen.queryByRole("menu", { name: "新建" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "新建" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /^新建文件夹$/ }));

    expect(events).toEqual([
      { type: "new", parentPath: "/workspace", kind: "file" },
      { type: "new", parentPath: "/workspace", kind: "dir" },
    ]);
    window.removeEventListener(TREE_ACTION_EVENT, listener);
  });

  it("键盘可达：打开即聚焦首项，方向键移动，Esc 关闭并把焦点还给触发按钮", () => {
    useWorkspace.setState({ tree: dir("/workspace", []) });
    render(<Sidebar onNewDocument={() => {}} />);
    const trigger = screen.getByRole("button", { name: "新建" });
    fireEvent.click(trigger);

    const menu = screen.getByRole("menu", { name: "新建" });
    expect(document.activeElement?.textContent).toContain("新建文档");

    fireEvent.keyDown(menu, { key: "ArrowDown" });
    expect(document.activeElement?.textContent).toContain("新建文件");

    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("menu", { name: "新建" })).toBeNull();
    expect(trigger).toHaveFocus();
  });
});

describe("#498 顶栏更多菜单新建文档", () => {
  function MoreMenuHarness({ onNewDocument }: { onNewDocument: () => void }) {
    const [open, setOpen] = useState(false);
    return (
      <MoreMenu
        open={open}
        onOpenChange={setOpen}
        zenMode={false}
        onToggleZen={() => {}}
        onNewDocument={onNewDocument}
        onOpenShortcuts={() => {}}
        onOpenSettings={() => {}}
      />
    );
  }

  it("菜单含「新建文档」并展示快捷键提示，点击触发新建并收起菜单", () => {
    const onNewDocument = vi.fn();
    render(<MoreMenuHarness onNewDocument={onNewDocument} />);
    fireEvent.click(screen.getByRole("button", { name: "更多操作" }));

    const item = screen.getByRole("menuitem", { name: /^新建文档/ });
    expect(item.textContent).toContain(formatBinding("mod+n"));
    fireEvent.click(item);

    expect(onNewDocument).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("menu")).toBeNull();
  });
});

describe("#498 快捷键帮助与固定快捷键清单", () => {
  it("帮助面板列出「新建未命名草稿」与 Ctrl/Cmd+N，并标记为固定快捷键", () => {
    render(<ShortcutsHelp onClose={() => {}} />);
    const desc = screen.getByText("新建未命名草稿");
    const row = desc.closest(".shortcuts-row");
    expect(row?.textContent).toContain(formatBinding("mod+n"));
    expect(desc.closest(".shortcuts-desc")?.textContent).toContain("固定");
    expect(screen.getAllByTitle("固定快捷键，不可自定义").length).toBeGreaterThan(0);
  });

  it("自定义面板展示固定（保留）快捷键清单，包含 Ctrl/Cmd+N 新建未命名草稿", () => {
    render(<ShortcutsCustomize onClose={() => {}} />);
    expect(screen.getByText("固定快捷键（不可修改）")).toBeInTheDocument();
    const reserved = screen.getByRole("region", { name: "固定快捷键" });
    expect(reserved.textContent).toContain("新建未命名草稿");
    expect(reserved.textContent).toContain(formatBinding("mod+n"));
  });
});

describe("#498 草稿标识一致与未落盘提示", () => {
  const untitled: OpenTab = makeTab({
    path: "untitled-2",
    isUntitled: true,
    dirty: false,
    content: "",
  });

  beforeEach(() => {
    useWorkspace.setState({
      ...baseState,
      openTabs: [untitled],
      activeTabPath: "untitled-2",
      currentFile: "untitled-2",
      currentContent: "",
    });
  });

  it("untitledLabel 与标签页同一口径", () => {
    expect(untitledLabel("untitled-7")).toBe("未命名 7");
    expect(untitledLabel("untitled")).toBe("未命名");
  });

  it("保存指示器把未命名草稿明示为未落盘并提供另存为出口", () => {
    const saveCurrent = vi.fn().mockResolvedValue(undefined);
    useWorkspace.setState({ saveCurrent });
    render(<SaveIndicator />);
    const btn = screen.getByRole("button", { name: /未保存草稿/ });
    expect(btn.textContent).toContain(formatBinding("mod+s"));
    expect(btn.textContent).toContain("另存为");
    expect(btn.getAttribute("title")).toContain("尚未保存到磁盘");

    fireEvent.click(btn);
    expect(saveCurrent).toHaveBeenCalledWith({ interactive: true });
  });

  it("顶栏与标签页同名「未命名 2」且 title 说明尚未保存到磁盘", () => {
    const { container } = render(
      <EditorTopbar
        currentFile="untitled-2"
        sourceMode={false}
        onToggleSourceMode={() => {}}
        onToggleZenMode={() => {}}
        onToggleSidebar={() => {}}
        onNewDocument={() => {}}
        onOpenShortcuts={() => {}}
        onOpenSettings={() => {}}
        getEditor={() => undefined}
      />,
    );
    const file = container.querySelector(".topbar-file");
    expect(file?.textContent).toBe("未命名 2");
    expect(file?.getAttribute("title")).toContain("尚未保存到磁盘");

    cleanup();
    render(<TabsBar />);
    const tab = screen.getByRole("tab");
    expect(tab.textContent).toContain("未命名 2");
    expect(tab.getAttribute("title")).toContain("尚未保存到磁盘");
  });
});
