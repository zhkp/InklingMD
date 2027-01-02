// SearchPanel 组件测试
// 验证：渲染查找框、展开替换框、输入触发搜索、点击替换/全部按钮调用对应方法
// 通过 mock getEditor 返回假的 editor.action，捕获 dispatch 的 meta 验证调用

import { describe, it, expect, vi, beforeEach } from "vitest";
import { StrictMode } from "react";
import { render, screen, fireEvent } from "@testing-library/react";
import { SearchPanel } from "../../src/components/Editor/SearchPanel";
import { setOpenModalProbe } from "../../src/lib/modal-guard";

// 构造假 editor：action 回调里捕获 view 引用，view.dispatch 记录 meta
function makeFakeEditor() {
  const dispatches: unknown[] = [];
  const view = {
    state: {
      tr: {
        setMeta: vi.fn().mockReturnThis(),
        replaceWith: vi.fn().mockReturnThis(),
      },
      schema: {
        text: vi.fn((s: string) => ({ text: s })),
      },
    },
    dispatch: vi.fn((tr: unknown) => dispatches.push(tr)),
  };
  const editor = {
    action: vi.fn((cb: (ctx: unknown) => void) => {
      // 给 cb 注入一个 ctx，ctx.get(editorViewCtx) 返回 view
      cb({ get: () => view });
    }),
  };
  return { editor, view, dispatches };
}

// mock search 模块的 getState 返回值
vi.mock("../../src/components/Editor/search", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/components/Editor/search")>();
  return {
    ...actual,
    // getState 返回假数据：3 个匹配，当前第 1 个
    searchKey: {
      ...actual.searchKey,
      getState: () => ({
        opts: { find: "test", replace: "ok", caseSensitive: false, useRegex: false },
        matches: [
          { from: 0, to: 4 },
          { from: 10, to: 14 },
          { from: 20, to: 24 },
        ],
        current: 0,
      }),
    },
    replaceCurrent: vi.fn(),
    replaceAll: vi.fn().mockReturnValue(3),
    scrollToCurrent: vi.fn(),
  };
});

beforeEach(() => {
  vi.clearAllMocks();
});

describe("SearchPanel", () => {
  it("渲染查找输入框", () => {
    const { editor } = makeFakeEditor();
    render(<SearchPanel getEditor={() => editor as any} onClose={() => {}} showReplace={false} onShowReplaceChange={() => {}} />);
    expect(screen.getByPlaceholderText("查找")).toBeInTheDocument();
    // 查找面板定位在标题栏右上角，必须带浮层标记以停用原生命中窗口
    expect(document.querySelector(".search-panel")).toHaveAttribute("data-titlebar-overlay", "");
  });

  it("showReplace=false 不显示替换框，点击展开按钮调用 onShowReplaceChange", () => {
    const { editor } = makeFakeEditor();
    const onShow = vi.fn();
    const { container } = render(<SearchPanel getEditor={() => editor as any} onClose={() => {}} showReplace={false} onShowReplaceChange={onShow} />);
    expect(screen.queryByPlaceholderText("替换")).not.toBeInTheDocument();
    const expandBtn = container.querySelector(".search-toggle-expand");
    expect(expandBtn).not.toBeNull();
    fireEvent.click(expandBtn!);
    expect(onShow).toHaveBeenCalledWith(true);
  });

  it("showReplace=true 显示替换框", () => {
    const { editor } = makeFakeEditor();
    render(<SearchPanel getEditor={() => editor as any} onClose={() => {}} showReplace={true} onShowReplaceChange={() => {}} />);
    expect(screen.getByPlaceholderText("替换")).toBeInTheDocument();
  });

  it("显示匹配计数", () => {
    const { editor } = makeFakeEditor();
    render(<SearchPanel getEditor={() => editor as any} onClose={() => {}} showReplace={false} onShowReplaceChange={() => {}} />);
    // mock 的 getState 返回 current=0（第1个），matches=3
    expect(screen.getByText(/1\/3/)).toBeInTheDocument();
  });

  it("Esc 关闭面板", () => {
    const { editor } = makeFakeEditor();
    const onClose = vi.fn();
    render(<SearchPanel getEditor={() => editor as any} onClose={onClose} showReplace={false} onShowReplaceChange={() => {}} />);
    fireEvent.keyDown(screen.getByPlaceholderText("查找"), { key: "Escape" });
    expect(onClose).toHaveBeenCalled();
  });

  it("Enter 触发下一个", () => {
    const { editor, view } = makeFakeEditor();
    render(<SearchPanel getEditor={() => editor as any} onClose={() => {}} showReplace={false} onShowReplaceChange={() => {}} />);
    fireEvent.keyDown(screen.getByPlaceholderText("查找"), { key: "Enter" });
    expect(view.dispatch).toHaveBeenCalled();
  });

  it("Shift+Enter 触发上一个", () => {
    const { editor, view } = makeFakeEditor();
    render(<SearchPanel getEditor={() => editor as any} onClose={() => {}} showReplace={false} onShowReplaceChange={() => {}} />);
    fireEvent.keyDown(screen.getByPlaceholderText("查找"), { key: "Enter", shiftKey: true });
    expect(view.dispatch).toHaveBeenCalled();
  });

  it("点击「全部」按钮调用 replaceAll", async () => {
    const { editor } = makeFakeEditor();
    const { replaceAll } = await import("../../src/components/Editor/search");
    render(<SearchPanel getEditor={() => editor as any} onClose={() => {}} showReplace={true} onShowReplaceChange={() => {}} />);
    fireEvent.click(screen.getByTitle("全部替换"));
    expect(replaceAll).toHaveBeenCalled();
  });

  it("点击「替换」按钮调用 replaceCurrent", async () => {
    const { editor } = makeFakeEditor();
    const { replaceCurrent } = await import("../../src/components/Editor/search");
    render(<SearchPanel getEditor={() => editor as any} onClose={() => {}} showReplace={true} onShowReplaceChange={() => {}} />);
    fireEvent.click(screen.getByTitle("替换当前"));
    expect(replaceCurrent).toHaveBeenCalled();
  });

  it("点击关闭按钮调用 onClose", () => {
    const { editor } = makeFakeEditor();
    const onClose = vi.fn();
    render(<SearchPanel getEditor={() => editor as any} onClose={onClose} showReplace={false} onShowReplaceChange={() => {}} />);
    fireEvent.click(screen.getByTitle("关闭"));
    expect(onClose).toHaveBeenCalled();
  });

  it("切换大小写敏感", () => {
    const { editor } = makeFakeEditor();
    render(<SearchPanel getEditor={() => editor as any} onClose={() => {}} showReplace={false} onShowReplaceChange={() => {}} />);
    const caseBtn = screen.getByTitle("区分大小写");
    expect(caseBtn).not.toHaveClass("active");
    fireEvent.click(caseBtn);
    expect(caseBtn).toHaveClass("active");
  });

  it("切换正则模式", () => {
    const { editor } = makeFakeEditor();
    render(<SearchPanel getEditor={() => editor as any} onClose={() => {}} showReplace={false} onShowReplaceChange={() => {}} />);
    const regexBtn = screen.getByTitle("正则表达式");
    expect(regexBtn).not.toHaveClass("active");
    fireEvent.click(regexBtn);
    expect(regexBtn).toHaveClass("active");
  });

  it("同一编辑器卸载后重开：恢复上次查找/替换词与选项（Ctrl+F 开关语义），且不移动选区/滚动", async () => {
    const { editor } = makeFakeEditor();
    const first = render(
      <SearchPanel
        getEditor={() => editor as any}
        onClose={() => {}}
        showReplace={true}
        onShowReplaceChange={() => {}}
      />,
    );
    fireEvent.change(screen.getByPlaceholderText("查找"), { target: { value: "mock" } });
    fireEvent.change(screen.getByPlaceholderText("替换"), { target: { value: "MOCK" } });
    fireEvent.click(screen.getByTitle("区分大小写"));
    expect(screen.getByTitle("区分大小写")).toHaveClass("active");
    first.unmount();

    const { scrollToCurrent } = await import("../../src/components/Editor/search");
    vi.mocked(scrollToCurrent).mockClear();

    // StrictMode 下 effect 会 setup→cleanup→setup 双执行：恢复首轮仍不得移动选区/滚动
    render(
      <StrictMode>
        <SearchPanel
          getEditor={() => editor as any}
          onClose={() => {}}
          showReplace={true}
          onShowReplaceChange={() => {}}
        />
      </StrictMode>,
    );
    expect(screen.getByPlaceholderText("查找")).toHaveValue("mock");
    expect(screen.getByPlaceholderText("替换")).toHaveValue("MOCK");
    expect(screen.getByTitle("区分大小写")).toHaveClass("active");
    // 恢复词会重建高亮/计数，但首轮不得把光标和视口拽到匹配处
    expect(scrollToCurrent).not.toHaveBeenCalled();

    // 用户真正改动查找选项后才滚动到当前匹配
    fireEvent.click(screen.getByTitle("区分大小写"));
    expect(scrollToCurrent).toHaveBeenCalled();
  });

  it("查找状态按文件隔离：同一编辑器切到别的文件不继承上一文件的查询", () => {
    const { editor } = makeFakeEditor();
    const a = render(
      <SearchPanel
        filePath="/docs/a.md"
        getEditor={() => editor as any}
        onClose={() => {}}
        showReplace={true}
        onShowReplaceChange={() => {}}
      />,
    );
    fireEvent.change(screen.getByPlaceholderText("查找"), { target: { value: "from-a" } });
    fireEvent.change(screen.getByPlaceholderText("替换"), { target: { value: "A" } });
    a.unmount();

    const b = render(
      <SearchPanel
        filePath="/docs/b.md"
        getEditor={() => editor as any}
        onClose={() => {}}
        showReplace={true}
        onShowReplaceChange={() => {}}
      />,
    );
    expect(screen.getByPlaceholderText("查找")).toHaveValue("");
    expect(screen.getByPlaceholderText("替换")).toHaveValue("");
    b.unmount();

    // 回到文件 A 时恢复 A 的记录
    render(
      <SearchPanel
        filePath="/docs/a.md"
        getEditor={() => editor as any}
        onClose={() => {}}
        showReplace={true}
        onShowReplaceChange={() => {}}
      />,
    );
    expect(screen.getByPlaceholderText("查找")).toHaveValue("from-a");
    expect(screen.getByPlaceholderText("替换")).toHaveValue("A");
  });

  it("Esc 关闭时阻止冒泡（禅模式下不会同一次 Esc 既关面板又退出禅模式）", () => {
    const { editor } = makeFakeEditor();
    const onClose = vi.fn();
    const outerKeyDown = vi.fn();
    render(
      <div onKeyDown={outerKeyDown}>
        <SearchPanel
          getEditor={() => editor as any}
          onClose={onClose}
          showReplace={true}
          onShowReplaceChange={() => {}}
        />
      </div>,
    );
    fireEvent.keyDown(screen.getByPlaceholderText("查找"), { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(outerKeyDown).not.toHaveBeenCalled();

    // 替换框内的 Esc 走同一个根部处理
    fireEvent.keyDown(screen.getByPlaceholderText("替换"), { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(outerKeyDown).not.toHaveBeenCalled();
  });

  it("遮挡式模态打开时 Esc 与查找动作让位：不关后台面板、不操作后台编辑器", async () => {
    const { editor, view } = makeFakeEditor();
    const onClose = vi.fn();
    const outerKeyDown = vi.fn();
    setOpenModalProbe(() => true);
    try {
      render(
        <div onKeyDown={outerKeyDown}>
          <SearchPanel
            getEditor={() => editor as any}
            onClose={onClose}
            showReplace={true}
            onShowReplaceChange={() => {}}
          />
        </div>,
      );
      const findInput = screen.getByPlaceholderText("查找");
      fireEvent.keyDown(findInput, { key: "Escape" });
      // Esc 继续冒泡给顶层模态（由模态自己关闭），面板不关闭
      expect(onClose).not.toHaveBeenCalled();
      expect(outerKeyDown).toHaveBeenCalledTimes(1);

      // Enter / Shift+Enter 导航与替换按钮不在后台移动选区或改文档
      const { replaceCurrent, replaceAll } = await import("../../src/components/Editor/search");
      vi.mocked(replaceCurrent).mockClear();
      vi.mocked(replaceAll).mockClear();
      view.dispatch.mockClear();
      fireEvent.keyDown(findInput, { key: "Enter" });
      fireEvent.keyDown(findInput, { key: "Enter", shiftKey: true });
      fireEvent.click(screen.getByTitle("替换当前"));
      fireEvent.click(screen.getByTitle("全部替换"));
      expect(view.dispatch).not.toHaveBeenCalled();
      expect(replaceCurrent).not.toHaveBeenCalled();
      expect(replaceAll).not.toHaveBeenCalled();
    } finally {
      setOpenModalProbe(null);
    }
  });

  it("按编辑器的文件状态上限淘汰最久未写入项，避免长会话线性增长", () => {
    const { editor } = makeFakeEditor();
    const renderFor = (filePath: string) =>
      render(
        <SearchPanel
          filePath={filePath}
          getEditor={() => editor as any}
          onClose={() => {}}
          showReplace={false}
          onShowReplaceChange={() => {}}
        />,
      );
    for (let i = 0; i < 51; i++) {
      const view = renderFor(`/docs/f${i}.md`);
      fireEvent.change(screen.getByPlaceholderText("查找"), { target: { value: `q${i}` } });
      view.unmount();
    }
    // 第 0 个文件已被淘汰：重开为空
    const first = renderFor("/docs/f0.md");
    expect(screen.getByPlaceholderText("查找")).toHaveValue("");
    first.unmount();
    // 最近写入的第 50 个文件仍在
    renderFor("/docs/f50.md");
    expect(screen.getByPlaceholderText("查找")).toHaveValue("q50");
  });
});
