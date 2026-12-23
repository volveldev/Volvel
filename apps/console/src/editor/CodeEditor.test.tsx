// @vitest-environment happy-dom
import { cleanup, render, waitFor } from "@testing-library/react";
import type { RefObject } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { CodeEditor, type CodeEditorHandle, TabHint } from "./CodeEditor.tsx";

afterEach(cleanup);

test("p31 fc: the editor says how to leave it with the keyboard, while it has focus", () => {
  const { container } = render(<TabHint />);
  const hint = container.querySelector("[data-tab-hint]");
  expect(hint?.textContent).toContain("Ctrl+M");
  expect(hint?.className).toContain("focus-within");
});

// A stand-in for Monaco, with only what the editor component touches, so that the path a real
// browser takes can be run: the unit tests otherwise use the plain text box.
const fake = vi.hoisted(() => {
  const state = {
    focused: 0,
    changed: undefined as ((event: object) => void) | undefined,
    options: [] as Record<string, unknown>[],
    actions: [] as { keybindings?: number[]; precondition?: string; run(e: unknown): void }[],
  };
  const model = {
    text: "",
    getValue() {
      return this.text;
    },
    setValue(next: string) {
      this.text = next;
    },
    getPositionAt: () => ({ lineNumber: 1, column: 1 }),
    getOffsetAt: () => 0,
    getLineCount: () => 1,
    getLineMaxColumn: () => 1,
    getLineContent: () => "",
    canUndo: () => false,
    canRedo: () => false,
    pushStackElement() {},
    pushEditOperations(_s: unknown, ops: { text: string }[]) {
      this.text = ops[0]?.text ?? "";
      state.changed?.({ changes: [] });
    },
    dispose() {},
  };
  const none = { dispose() {} };
  const created = {
    focus() {
      state.focused++;
    },
    hasTextFocus: () => false,
    getValue: () => model.text,
    setValue: (t: string) => model.setValue(t),
    updateOptions() {},
    addCommand() {},
    addAction(action: (typeof state.actions)[number]) {
      state.actions.push(action);
      return none;
    },
    getSelections: () => [],
    getSelection: () => null,
    onDidChangeCursorPosition: () => none,
    onDidChangeModelContent: (then: (event: object) => void) => {
      state.changed = then;
      return none;
    },
    onDidBlurEditorText: () => none,
    onDidContentSizeChange: () => none,
    getContentHeight: () => 0,
    createDecorationsCollection: () => ({ set() {}, clear() {} }),
    dispose() {},
  };
  const monaco = {
    Uri: { parse: (s: string) => ({ toString: () => s }) },
    KeyMod: { CtrlCmd: 1 },
    KeyCode: { Enter: 1, KeyS: 2, KeyK: 3, F1: 4 },
    Range: class {},
    MarkerSeverity: { Error: 8, Warning: 4, Info: 2 },
    languages: { registerFoldingRangeProvider: () => none },
    editor: {
      getModel: () => null,
      createModel: (text: string) => {
        model.text = text;
        return model;
      },
      create: (_host: unknown, options: Record<string, unknown>) => {
        state.options.push(options);
        return created;
      },
      onDidChangeMarkers: () => none,
      getModelMarkers: () => [],
      setModelMarkers() {},
    },
  };
  return { state: Object.assign(state, { text: () => model.text }), monaco };
});
vi.mock("./monaco.ts", () => ({
  monaco: fake.monaco,
  applyTheme: () => {},
  setEnvTypes: () => {},
}));

test("a change made from a field beside the editor does not take the focus from the field", async () => {
  (globalThis as { __VOLVEL_PLAIN_EDITOR__?: boolean }).__VOLVEL_PLAIN_EDITOR__ = false;
  try {
    const handle: RefObject<CodeEditorHandle | null> = { current: null };
    const { getByLabelText, getByRole } = render(
      <>
        <input aria-label="Title" />
        <button type="button">Bold</button>
        <CodeEditor label="Source" value="a" language="markdown" path="p.md" handle={handle} />
      </>,
    );
    await waitFor(() => expect(handle.current).not.toBeNull());
    const field = getByLabelText("Title");
    field.focus();
    handle.current?.apply("ab");
    handle.current?.apply("abc");
    expect(document.activeElement).toBe(field);
    expect(fake.state.focused).toBe(0);
    // A toolbar button is not a place to type: the editor takes the focus back for it.
    getByRole("button", { name: "Bold" }).focus();
    handle.current?.apply("abcd");
    expect(fake.state.focused).toBe(1);
  } finally {
    (globalThis as { __VOLVEL_PLAIN_EDITOR__?: boolean }).__VOLVEL_PLAIN_EDITOR__ = true;
  }
});

test("text given from outside is not reported as a change, and a change made in the editor is (#1093)", async () => {
  (globalThis as { __VOLVEL_PLAIN_EDITOR__?: boolean }).__VOLVEL_PLAIN_EDITOR__ = false;
  try {
    const handle: RefObject<CodeEditorHandle | null> = { current: null };
    const onChange = vi.fn();
    const drawn = (value: string) => (
      <CodeEditor
        label="SQL"
        value={value}
        onChange={onChange}
        language="sql"
        path="q.sql"
        handle={handle}
      />
    );
    const { rerender } = render(drawn(""));
    await waitFor(() => expect(handle.current).not.toBeNull());
    // A query is read after its editor is there.
    rerender(drawn("b"));
    expect(fake.state.text()).toBe("b");
    expect(onChange).not.toHaveBeenCalled();
    handle.current?.apply("c");
    expect(onChange).toHaveBeenCalledWith("c");
  } finally {
    (globalThis as { __VOLVEL_PLAIN_EDITOR__?: boolean }).__VOLVEL_PLAIN_EDITOR__ = true;
  }
});

test("#633: in SQL, Enter at the end of a word is a new line; Tab or a choice made with the arrows takes a completion", async () => {
  (globalThis as { __VOLVEL_PLAIN_EDITOR__?: boolean }).__VOLVEL_PLAIN_EDITOR__ = false;
  try {
    fake.state.options.length = 0;
    fake.state.actions.length = 0;
    const handle: RefObject<CodeEditorHandle | null> = { current: null };
    render(
      <CodeEditor
        label="SQL"
        value="select * from visits"
        language="sql"
        path="m.sql"
        handle={handle}
      />,
    );
    await waitFor(() => expect(handle.current).not.toBeNull());
    // The list opens with nothing in focus, so Enter is Monaco's own new line, never the
    // first entry: `visits` stays `visits`, not `visit_requests`.
    expect(fake.state.options.at(-1)?.suggest).toEqual({ selectionMode: "never" });
    expect(fake.state.options.at(-1)?.acceptSuggestionOnEnter).toBeUndefined();
    // Tab takes the first entry while nothing is in focus; with one in focus (chosen with the
    // arrows, or asked for with Ctrl+Space) Monaco's own Tab and Enter take it.
    const tab = fake.state.actions.find((one) => one.keybindings?.includes(2));
    expect(tab?.precondition).toContain("suggestWidgetVisible");
    expect(tab?.precondition).toContain("!suggestWidgetHasFocusedSuggestion");
    const triggered: string[] = [];
    tab?.run({ trigger: (_s: string, id: string) => triggered.push(id) });
    expect(triggered).toEqual(["focusAndAcceptSuggestion"]);

    // Other languages keep Monaco's keys as they are.
    cleanup();
    fake.state.actions.length = 0;
    render(<CodeEditor label="Code" value="" language="typescript" path="a.ts" handle={handle} />);
    await waitFor(() => expect(fake.state.options.length).toBe(2));
    expect(fake.state.options.at(-1)?.suggest).toBeUndefined();
    expect(fake.state.actions).toEqual([]);
  } finally {
    (globalThis as { __VOLVEL_PLAIN_EDITOR__?: boolean }).__VOLVEL_PLAIN_EDITOR__ = true;
  }
});
