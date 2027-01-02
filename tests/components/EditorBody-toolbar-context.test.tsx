// EditorBody 工具栏上下文/活动面板选择（#499）：
// - 主/分屏各自上报上下文，工具栏跟随最后交互面板
// - 关闭分屏后重开另一文件不残留旧 splitContext
// - 主面板源码模式 + 分屏富文本：工具栏仍渲染且固定指向分屏（主面板点击不改变目标）
// - 两侧都源码模式或无分屏时：工具栏不渲染

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";
import { EditorBody, type EditorBodyProps } from "../../src/components/Editor/EditorBody";
import { DEFAULT_TOOLBAR_CONTEXT, type ToolbarContext } from "../../src/components/Editor/toolbar-context";

type ContextCb = (context: ToolbarContext) => void;

const captured = vi.hoisted(() => ({
  mainContextCb: undefined as ContextCb | undefined,
  splitContextCb: undefined as ContextCb | undefined,
  splitActivate: undefined as (() => void) | undefined,
  toolbarProps: null as { getEditor: () => unknown; context: ToolbarContext } | null,
}));

vi.mock("../../src/components/Editor/Editor", () => ({
  MarkdownEditor: (props: { onToolbarContextChange?: ContextCb }) => {
    captured.mainContextCb = props.onToolbarContextChange;
    return <div data-testid="main-editor" />;
  },
}));

vi.mock("../../src/components/Editor/SplitPane", () => ({
  SplitPane: (props: { onToolbarContextChange?: ContextCb; onActivate?: () => void }) => {
    captured.splitContextCb = props.onToolbarContextChange;
    captured.splitActivate = props.onActivate;
    return <div data-testid="split-pane" onMouseDownCapture={props.onActivate} />;
  },
}));

vi.mock("../../src/components/Editor/TableToolbar", () => ({
  TableToolbar: (props: { getEditor: () => unknown; context: ToolbarContext }) => {
    captured.toolbarProps = props;
    return (
      <div
        data-testid="toolbar"
        data-strong={String(props.context.strong)}
        data-task={String(props.context.taskItem)}
        data-in-table={String(props.context.inTable)}
        data-label={props.context.blockLabel}
      />
    );
  },
}));

vi.mock("../../src/components/Editor/SearchPanel", () => ({
  SearchPanel: () => null,
}));

const ctx = (patch: Partial<ToolbarContext> = {}): ToolbarContext => ({
  ...DEFAULT_TOOLBAR_CONTEXT,
  ...patch,
});

const mainGetEditor = () => undefined;
const splitGetEditor = () => undefined;

function baseProps(overrides: Partial<EditorBodyProps> = {}): EditorBodyProps {
  return {
    currentFile: "/a.md",
    splitFile: null,
    mainSourceMode: false,
    splitSourceMode: false,
    mainRevision: 0,
    splitRevision: 0,
    editorZoom: 1,
    searchOpen: false,
    searchShowReplace: false,
    setSearchOpen: vi.fn(),
    setSearchShowReplace: vi.fn(),
    onEditorReady: vi.fn(),
    onSplitEditorReady: vi.fn(),
    getEditor: mainGetEditor,
    getSplitEditor: splitGetEditor,
    ...overrides,
  };
}

beforeEach(() => {
  captured.mainContextCb = undefined;
  captured.splitContextCb = undefined;
  captured.splitActivate = undefined;
  captured.toolbarProps = null;
});

describe("EditorBody × 工具栏活动面板与上下文（#499）", () => {
  it("工具栏跟随最后交互面板：点分屏用分屏上下文/编辑器，点主面板切回主编辑器", () => {
    const { rerender } = render(<EditorBody {...baseProps({ splitFile: null })} />);
    // 模拟在会话中打开分屏（splitFile 由 null 变为文件）
    rerender(<EditorBody {...baseProps({ splitFile: "/b.md" })} />);

    act(() => {
      captured.mainContextCb?.(ctx({ strong: true, blockLabel: "段落" }));
      captured.splitContextCb?.(ctx({ taskItem: true, blockLabel: "列表项" }));
    });
    // 新开分屏默认指向分屏
    expect(screen.getByTestId("toolbar")).toHaveAttribute("data-task", "true");
    expect(captured.toolbarProps?.getEditor).toBe(splitGetEditor);

    fireEvent.mouseDown(screen.getByTestId("main-editor"));
    expect(screen.getByTestId("toolbar")).toHaveAttribute("data-strong", "true");
    expect(screen.getByTestId("toolbar")).toHaveAttribute("data-task", "false");
    expect(captured.toolbarProps?.getEditor).toBe(mainGetEditor);

    fireEvent.mouseDown(screen.getByTestId("split-pane"));
    expect(screen.getByTestId("toolbar")).toHaveAttribute("data-task", "true");
    expect(captured.toolbarProps?.getEditor).toBe(splitGetEditor);
  });

  it("关闭分屏后重开另一文件：不残留旧分屏的上下文（taskItem/inTable/blockLabel）", () => {
    const { rerender } = render(<EditorBody {...baseProps({ splitFile: null })} />);
    rerender(<EditorBody {...baseProps({ splitFile: "/a.md" })} />);
    act(() => {
      captured.splitContextCb?.(ctx({ taskItem: true, inTable: true, blockLabel: "列表项" }));
    });
    expect(screen.getByTestId("toolbar")).toHaveAttribute("data-task", "true");
    expect(screen.getByTestId("toolbar")).toHaveAttribute("data-in-table", "true");

    // 关闭分屏
    rerender(<EditorBody {...baseProps({ splitFile: null })} />);
    expect(screen.queryByTestId("split-pane")).toBeNull();
    expect(screen.getByTestId("toolbar")).toHaveAttribute("data-task", "false");
    expect(screen.getByTestId("toolbar")).toHaveAttribute("data-in-table", "false");

    // 用另一个文件重开分屏：新编辑器尚未上报上下文前，工具栏必须是默认上下文
    rerender(<EditorBody {...baseProps({ splitFile: "/b.md" })} />);
    expect(screen.getByTestId("split-pane")).toBeInTheDocument();
    expect(screen.getByTestId("toolbar")).toHaveAttribute("data-task", "false");
    expect(screen.getByTestId("toolbar")).toHaveAttribute("data-in-table", "false");
    expect(screen.getByTestId("toolbar")).toHaveAttribute("data-label", "块");
    expect(captured.toolbarProps?.getEditor).toBe(splitGetEditor);
  });

  it("主面板源码模式 + 分屏富文本：工具栏仍渲染并固定指向分屏，点击主面板不改变目标", () => {
    const { rerender } = render(<EditorBody {...baseProps({ splitFile: null })} />);
    rerender(
      <EditorBody
        {...baseProps({
          splitFile: "/b.md",
          mainSourceMode: true,
          splitSourceMode: false,
        })}
      />,
    );
    act(() => {
      captured.mainContextCb?.(ctx({ strong: true }));
      captured.splitContextCb?.(ctx({ taskItem: true }));
    });
    expect(screen.getByTestId("toolbar")).toBeInTheDocument();
    expect(screen.getByTestId("toolbar")).toHaveAttribute("data-task", "true");
    expect(captured.toolbarProps?.getEditor).toBe(splitGetEditor);

    // 主面板被点击/聚焦也不得把工具栏导向源码模式下挂空文档的主编辑器
    fireEvent.mouseDown(screen.getByTestId("main-editor"));
    expect(screen.getByTestId("toolbar")).toHaveAttribute("data-task", "true");
    expect(captured.toolbarProps?.getEditor).toBe(splitGetEditor);

    // 分屏也切到源码模式：两侧都无富文本，工具栏卸载
    rerender(
      <EditorBody
        {...baseProps({
          splitFile: "/b.md",
          mainSourceMode: true,
          splitSourceMode: true,
        })}
      />,
    );
    expect(screen.queryByTestId("toolbar")).toBeNull();
  });

  it("主面板源码模式且无分屏：工具栏不渲染", () => {
    render(<EditorBody {...baseProps({ mainSourceMode: true })} />);
    expect(screen.queryByTestId("toolbar")).toBeNull();
  });
});
