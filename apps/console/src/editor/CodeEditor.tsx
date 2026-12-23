import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import { openHelp } from "../help/store.ts";
import { isBeautifyKey } from "../kit/Beautify.tsx";
import { openPalette } from "../kit/keys.ts";
import { completionKeys } from "./completionKeys.ts";
import { plainEditorOnly } from "./plain.ts";

export interface CodeEditorProps {
  /** Names the editor for screen readers: "Source of orders/sync". */
  label: string;
  value: string;
  onChange?: (value: string) => void;
  language: "typescript" | "json" | "yaml" | "xml" | "plaintext" | "sql" | "markdown";
  /** Identifies the document. Change it to open another one in the same editor. */
  path: string;
  readOnly?: boolean;
  /** A CSS length. */
  height?: string;
  /**
   * For code that uses the SDK: declarations that give it the workspace's own names (its tables,
   * events, variables and connections), so that `ctx.table("orders")` completes and is checked.
   * The same for every editor on the page: the last given are used.
   */
  declarations?: string | undefined;
  /** A line to scroll to and select when the document opens, such as where something is defined. */
  revealLine?: number | undefined;
  /**
   * Called on ⌘↵ or Ctrl+Enter while the code has focus. Monaco keeps that key
   * for itself otherwise, so a page-level shortcut never sees it.
   */
  onRun?: (() => void) | undefined;
  /** Called on ⌘S or Ctrl+S while the code has focus, in place of the browser saving the page. */
  onSave?: (() => void) | undefined;
  /** Called with the editor's diagnostics each time they change: type errors and the like. */
  onMarkers?: ((markers: Marker[]) => void) | undefined;
  /**
   * Problems found by something other than the editor, to mark on their lines:
   * a page of documentation is checked by the code that will serve it, not by
   * a language service. They are shown beside the editor's own, never in place of them.
   */
  problems?: readonly Marker[] | undefined;
  /** Wraps long lines, for prose. Code is left to scroll. */
  wrap?: boolean | undefined;
  /**
   * A place to show: the editor scrolls to it, selects the line and takes focus.
   * A new `at` asks again for the same line.
   */
  reveal?: { line: number; column?: number; at: number } | undefined;
  /** Filled with a way to work the editor from outside: undo, redo, and text put where the cursor is. */
  handle?: RefObject<CodeEditorHandle | null> | undefined;
  /** Called as the cursor moves, with its line and column, counted from 1. */
  onCursor?: ((at: { line: number; column: number }) => void) | undefined;
  /** Called when what can be undone or redone changes. */
  onHistory?: ((can: { undo: boolean; redo: boolean }) => void) | undefined;
  /** Called when `/` is typed at the start of an empty line: a writer asking what to insert. */
  onSlash?: (() => void) | undefined;
  /**
   * For a page with a top of its own between two lines of `---`: folds it, and
   * says beside it what it holds. The top is still the text's, and opens again.
   */
  frontmatter?: { hint: string } | undefined;
  /**
   * For a field in a form: as tall as the code, from `rows` lines to `maxRows`, then it scrolls,
   * and the page scrolls on past it. Line numbers show once it holds more than a few lines.
   * Takes the place of `height`.
   */
  fit?: { rows: number; maxRows: number } | undefined;
  /** For a field in a form: what ties the editor to its label, its hint and its error. */
  control?:
    | {
        id: string;
        name?: string | undefined;
        describedBy?: string | undefined;
        required?: boolean | undefined;
        invalid?: boolean | undefined;
      }
    | undefined;
  /** The focus left the code. */
  onBlur?: (() => void) | undefined;
  /** Called on Shift+Alt+F while the code has focus: "Beautify". */
  onBeautify?: (() => void) | undefined;
  /** Shown, and not taken into a form's tab order differently: read only, and dimmed. */
  disabled?: boolean | undefined;
}

/** Up to this many lines, a field's code shows no line numbers. */
const FEW_LINES = 3;

/** The code's font size, in pixels: 13, times the person's text size. */
function codeFontSize(): number {
  return Math.round(
    13 *
      (Number.parseFloat(
        getComputedStyle(document.documentElement).getPropertyValue("--vx-type-scale"),
      ) || 1),
  );
}

/** The height of a line of code in a field, in pixels. The same in the editor and in the text box. */
const fieldLine = (size: number) => Math.round(size * 1.5);

/** The space above and below the code, in pixels. */
const PAD = 10;

/**
 * The space below a field's code that can be changed, in pixels: room for the line that says how
 * Tab works, so it never covers the last line.
 */
const HINT_ROOM = 28;

/** The element of Monaco's that takes the keys: a text area, or an edit context where the browser has one. */
function typingElement(host: HTMLElement | null): HTMLElement | null {
  return (
    host?.querySelector<HTMLElement>(".native-edit-context, textarea.inputarea, textarea") ?? null
  );
}

/** Whether a text field outside the editor is being typed in. */
function otherFieldHasFocus(inside: HTMLElement | null): boolean {
  const now = document.activeElement;
  if (!(now instanceof HTMLElement) || inside?.parentElement?.contains(now)) return false;
  return now.matches("input, textarea, select, [contenteditable='true']");
}

/** The editor, worked from outside. Every change it makes is a step that Undo takes back. */
export interface CodeEditorHandle {
  undo(): void;
  redo(): void;
  /** Where the selection starts and ends, as offsets into the text. */
  selection(): { start: number; end: number };
  /**
   * Makes the text this, as one step of the history, changing only what
   * differs, and puts the selection where it is given.
   */
  apply(next: string, select?: { start: number; end: number }): void;
  focus(): void;
  /** Opens the editor's own search, with the selection in it. Does nothing where only the text box is drawn. */
  find(): void;
}

/** Who the problems given from outside belong to, among the document's markers. */
const GIVEN = "volvel";

/** One diagnostic of the code, as the editor's language service reports it. */
export interface Marker {
  line: number;
  column: number;
  message: string;
  severity: "error" | "warning" | "info";
}

/**
 * A code editor. Monaco is fetched the first time one is shown. Until it
 * arrives, and wherever it cannot load, a plain text box holds the same text,
 * so the code is never out of reach.
 */
export function CodeEditor({
  label,
  value,
  onChange,
  language,
  path,
  readOnly: readOnlyGiven = false,
  height = "28rem",
  declarations,
  revealLine,
  onRun,
  onSave,
  onMarkers,
  problems,
  wrap = false,
  reveal,
  handle,
  onCursor,
  onHistory,
  onSlash,
  frontmatter,
  fit,
  control,
  onBlur,
  onBeautify,
  disabled = false,
}: CodeEditorProps) {
  const host = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<"loading" | "ready" | "plain">("loading");
  /** A field's height, in pixels, as tall as its code: measured by Monaco once it is there. */
  const [fitted, setFitted] = useState<number>();
  /** The same, measured in the text box while Monaco is on its way. */
  const [plainHeight, setPlainHeight] = useState<number>();
  const plainBox = useRef<HTMLTextAreaElement>(null);
  const readOnly = readOnlyGiven || disabled;
  const fits = fit !== undefined;
  const fitRows = fit?.rows ?? 0;
  const fitMax = fit?.maxRows ?? 0;
  const beautifies = onBeautify !== undefined;
  const padBottom = fits && !readOnly ? HINT_ROOM : PAD;
  const latest = useRef({
    value,
    onChange,
    revealLine,
    onRun,
    onSave,
    onMarkers,
    label,
    onCursor,
    onHistory,
    onSlash,
    frontmatter,
    control,
    onBlur,
    onBeautify,
    wrap,
  });
  latest.current = {
    value,
    onChange,
    revealLine,
    onRun,
    onSave,
    onMarkers,
    label,
    onCursor,
    onHistory,
    onSlash,
    frontmatter,
    control,
    onBlur,
    onBeautify,
    wrap,
  };
  /** Sets the hint beside a folded top. Set once the editor is there. */
  const hintTop = useRef<() => void>(() => {});
  /** The text box's own history, while Monaco is not there: what it held before each change. */
  const past = useRef<string[]>([]);
  const ahead = useRef<string[]>([]);
  const wanted = useRef<{ start: number; end: number }>(undefined);
  const runs = onRun !== undefined;
  const saves = onSave !== undefined;
  const goTo = useRef<(line: number, column: number) => void>(() => {});
  /** What the editor reported lately, oldest first. */
  const typed = useRef<string[]>([]);
  /** Set while text given from outside is put in: it is not reported back as a change. */
  const putting = useRef(false);
  /** Marks problems given from outside on the document. Set once the editor is there. */
  const mark = useRef<(problems: readonly Marker[]) => void>(() => {});
  const editor = useRef<{
    getValue(): string;
    setValue(text: string): void;
    hasTextFocus(): boolean;
    updateOptions(options: object): void;
    dispose(): void;
  }>(null);
  /** Ties the element that takes the keys to the field's label, hint and error. Set once the editor is there. */
  const tieUp = useRef<() => void>(() => {});
  /** Replaces the text with what is given, as an undoable step. Set once the editor is there. */
  const replace = useRef<(next: string, select?: { start: number; end: number }) => void>(() => {});

  useEffect(() => {
    if (declarations === undefined || plainEditorOnly()) return;
    let gone = false;
    import("./monaco.ts").then(({ setEnvTypes }) => {
      if (!gone) setEnvTypes(declarations);
    });
    return () => {
      gone = true;
    };
  }, [declarations]);
  useEffect(() => {
    let gone = false;
    let cleanup = () => {};
    if (plainEditorOnly()) {
      setState("plain");
      return;
    }
    import("./monaco.ts").then(
      ({ monaco, applyTheme }) => {
        if (gone || !host.current) return;
        applyTheme();
        const uri = monaco.Uri.parse(`file:///${path}`);
        const model =
          monaco.editor.getModel(uri) ??
          monaco.editor.createModel(latest.current.value, language, uri);
        if (model.getValue() !== latest.current.value) model.setValue(latest.current.value);
        const keys = completionKeys(language);
        const size = codeFontSize();
        // A field in a form: as tall as its code, numbered once it has more than a few lines,
        // and the page scrolls on past it.
        const numbered = () => model.getLineCount() > FEW_LINES;
        const field = fits
          ? {
              lineHeight: fieldLine(size),
              lineNumbers: numbered() ? "on" : "off",
              folding: numbered(),
              lineNumbersMinChars: 3,
              lineDecorationsWidth: 8,
              glyphMargin: false,
              overviewRulerLanes: 0,
              overviewRulerBorder: false,
              hideCursorInOverviewRuler: true,
              renderLineHighlightOnlyWhenFocus: true,
              ariaRequired: latest.current.control?.required === true,
              scrollbar: { alwaysConsumeMouseWheel: false },
              // Plain text in a field is a certificate or a key: one long word a line, wrapped at the
              // field's edge rather than after each slash or plus.
              ...(language === "plaintext"
                ? { wordWrapBreakAfterCharacters: "", wordWrapBreakBeforeCharacters: "" }
                : {}),
            }
          : {};
        const created = monaco.editor.create(host.current, {
          ...keys.options,
          model,
          readOnly,
          automaticLayout: true,
          minimap: { enabled: false },
          fontSize: size,
          scrollBeyondLastLine: false,
          tabSize: 2,
          wordWrap: latest.current.wrap ? "on" : "off",
          ariaLabel: latest.current.label,
          padding: { top: PAD, bottom: padBottom },
          ...field,
        } as Parameters<typeof monaco.editor.create>[1]);
        editor.current = created;
        // The label, the hint and the error point at the element that takes the keys.
        const tie = () => {
          const typing = typingElement(host.current);
          const given = latest.current.control;
          if (!typing || !given) return;
          typing.id = given.id;
          if (given.describedBy) typing.setAttribute("aria-describedby", given.describedBy);
          else typing.removeAttribute("aria-describedby");
          if (given.invalid) typing.setAttribute("aria-invalid", "true");
          else typing.removeAttribute("aria-invalid");
        };
        tieUp.current = tie;
        tie();
        const fitting = fits
          ? created.onDidContentSizeChange(() => {
              setFitted(created.getContentHeight());
              const lines = numbered();
              created.updateOptions({ lineNumbers: lines ? "on" : "off", folding: lines });
            })
          : undefined;
        if (fits) setFitted(created.getContentHeight());
        const leaving = created.onDidBlurEditorText(() => latest.current.onBlur?.());
        if (beautifies) {
          // Shift+Alt+F everywhere, as the console's shortcut list says: Monaco's own format key is another on Linux.
          created.addCommand(monaco.KeyMod.Shift | monaco.KeyMod.Alt | monaco.KeyCode.KeyF, () =>
            latest.current.onBeautify?.(),
          );
        }
        const line = latest.current.revealLine;
        if (line && line <= model.getLineCount()) {
          created.revealLineInCenter(line);
          created.setSelection(new monaco.Range(line, 1, line, model.getLineMaxColumn(line)));
        }
        if (runs) {
          created.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () =>
            latest.current.onRun?.(),
          );
        }
        if (saves) {
          created.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () =>
            latest.current.onSave?.(),
          );
        }
        for (const action of keys.actions) created.addAction(action);
        // The editor keeps ⌘K for its own chords; the console's palette is worth more here.
        created.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyK, openPalette);
        // F1 is the editor's own list of commands. Here it is help, as everywhere else in the console.
        created.addCommand(monaco.KeyCode.F1, () => openHelp());
        goTo.current = (to, column) => {
          const at = Math.min(Math.max(1, to), model.getLineCount());
          created.revealLineInCenter(at);
          created.setSelection(new monaco.Range(at, 1, at, model.getLineMaxColumn(at)));
          created.setPosition({ lineNumber: at, column: Math.max(1, column) });
          created.focus();
        };
        const history = () =>
          latest.current.onHistory?.({ undo: model.canUndo(), redo: model.canRedo() });
        const select = (at: { start: number; end: number }) => {
          const start = model.getPositionAt(at.start);
          const end = model.getPositionAt(at.end);
          created.setSelection(
            new monaco.Range(start.lineNumber, start.column, end.lineNumber, end.column),
          );
          created.revealPositionInCenterIfOutsideViewport(end);
        };
        replace.current = (next, at) => {
          const now = model.getValue();
          if (now === next) {
            if (at) select(at);
            return;
          }
          // Only what differs is replaced, so that marks and folds elsewhere stay where they are.
          let head = 0;
          while (head < now.length && head < next.length && now[head] === next[head]) head++;
          let tail = 0;
          while (
            tail < now.length - head &&
            tail < next.length - head &&
            now[now.length - 1 - tail] === next[next.length - 1 - tail]
          )
            tail++;
          const from = model.getPositionAt(head);
          const to = model.getPositionAt(now.length - tail);
          model.pushStackElement();
          model.pushEditOperations(
            created.getSelections(),
            [
              {
                range: new monaco.Range(from.lineNumber, from.column, to.lineNumber, to.column),
                text: next.slice(head, next.length - tail),
              },
            ],
            () => null,
          );
          model.pushStackElement();
          if (at) select(at);
        };
        if (handle) {
          handle.current = {
            undo: () => {
              created.trigger("toolbar", "undo", null);
              created.focus();
            },
            redo: () => {
              created.trigger("toolbar", "redo", null);
              created.focus();
            },
            selection: () => {
              const at = created.getSelection();
              if (!at) return { start: 0, end: 0 };
              return {
                start: model.getOffsetAt(at.getStartPosition()),
                end: model.getOffsetAt(at.getEndPosition()),
              };
            },
            apply: (next, at) => {
              replace.current(next, at);
              // A field beside the editor, such as a page's details, writes through here as it is
              // typed in: the editor takes the focus for a button's change, never from a field.
              if (!otherFieldHasFocus(host.current)) created.focus();
            },
            focus: () => created.focus(),
            find: () => {
              created.focus();
              created.trigger("toolbar", "actions.find", null);
            },
          };
        }
        const cursor = created.onDidChangeCursorPosition((moved) =>
          latest.current.onCursor?.({
            line: moved.position.lineNumber,
            column: moved.position.column,
          }),
        );
        // The top of a page folds, and says what it holds.
        const tops = monaco.languages.registerFoldingRangeProvider("markdown", {
          provideFoldingRanges: (folded) => {
            if (folded !== model || folded.getLineContent(1).trim() !== "---") return [];
            for (let line = 2; line <= folded.getLineCount(); line++) {
              if (folded.getLineContent(line).trim() === "---") return [{ start: 1, end: line }];
            }
            return [];
          },
        });
        const hint = created.createDecorationsCollection();
        hintTop.current = () => {
          const said = latest.current.frontmatter?.hint;
          hint.set(
            said && model.getLineContent(1).trim() === "---"
              ? [
                  {
                    range: new monaco.Range(1, 1, 1, 1),
                    options: {
                      after: { content: `  ${said}`, inlineClassName: "vx-editor-hint" },
                    },
                  },
                ]
              : [],
          );
        };
        hintTop.current();
        if (latest.current.frontmatter) {
          // Folded once the folding model has read the page.
          setTimeout(() => {
            if (!gone) created.trigger("open", "editor.fold", { selectionLines: [0] });
          }, 50);
        }
        history();
        // The language service's diagnostics for this document, each time they change.
        const SEVERITY: Record<number, Marker["severity"]> = {
          [monaco.MarkerSeverity.Error]: "error",
          [monaco.MarkerSeverity.Warning]: "warning",
        };
        mark.current = (given) =>
          monaco.editor.setModelMarkers(
            model,
            GIVEN,
            given.map((one) => {
              const line = Math.min(Math.max(1, one.line), model.getLineCount());
              return {
                startLineNumber: line,
                startColumn: Math.max(1, one.column),
                endLineNumber: line,
                // To the end of the line: where on it the problem ends is not known.
                endColumn: model.getLineMaxColumn(line),
                message: one.message,
                severity:
                  one.severity === "error"
                    ? monaco.MarkerSeverity.Error
                    : one.severity === "warning"
                      ? monaco.MarkerSeverity.Warning
                      : monaco.MarkerSeverity.Info,
              };
            }),
          );
        const report = () =>
          latest.current.onMarkers?.(
            monaco.editor
              .getModelMarkers({ resource: uri })
              // What was given from outside is the caller's already.
              .filter((marker) => marker.owner !== GIVEN)
              .filter((marker) => marker.severity >= monaco.MarkerSeverity.Warning)
              .map((marker) => ({
                line: marker.startLineNumber,
                column: marker.startColumn,
                message: marker.message,
                severity: SEVERITY[marker.severity] ?? "info",
              })),
          );
        const marking = monaco.editor.onDidChangeMarkers((changed) => {
          if (changed.some((one) => one.toString() === uri.toString())) report();
        });
        report();
        const listening = created.onDidChangeModelContent((changed) => {
          // Nobody typed it: an editor would show what it has just opened as not saved.
          if (putting.current) return history();
          // A slash typed on a line that holds nothing else asks what to insert. It is taken out.
          const only = changed.changes.length === 1 ? changed.changes[0] : undefined;
          if (only?.text === "/" && latest.current.onSlash && !changed.isUndoing) {
            const line = only.range.startLineNumber;
            if (model.getLineContent(line).trim() === "/") {
              setTimeout(() => {
                if (model.getLineContent(line).trim() !== "/") return;
                const column = model.getLineContent(line).indexOf("/") + 1;
                model.pushEditOperations(
                  created.getSelections(),
                  [{ range: new monaco.Range(line, column, line, column + 1), text: "" }],
                  () => null,
                );
                latest.current.onSlash?.();
              }, 0);
            }
          }
          const now = created.getValue();
          // Remembered, so that this text coming back as `value` is known for what it is.
          typed.current.push(now);
          if (typed.current.length > 200) typed.current.shift();
          latest.current.onChange?.(now);
          history();
        });
        // The theme follows the system and the person's own choice.
        const media = matchMedia("(prefers-color-scheme: dark)");
        media.addEventListener("change", applyTheme);
        const watching = new MutationObserver(applyTheme);
        watching.observe(document.documentElement, { attributeFilter: ["data-theme"] });
        cleanup = () => {
          fitting?.dispose();
          leaving.dispose();
          tieUp.current = () => {};
          cursor.dispose();
          tops.dispose();
          hint.clear();
          hintTop.current = () => {};
          replace.current = () => {};
          if (handle) handle.current = null;
          marking.dispose();
          goTo.current = () => {};
          mark.current = () => {};
          listening.dispose();
          media.removeEventListener("change", applyTheme);
          watching.disconnect();
          created.dispose();
          model.dispose();
          editor.current = null;
        };
        setState("ready");
      },
      () => {
        if (!gone) setState("plain");
      },
    );
    return () => {
      gone = true;
      cleanup();
    };
    // The label is not here: it changes as a path is typed, and a new editor would lose the undo history.
  }, [path, language, readOnly, runs, saves, handle, fits, beautifies, padBottom]);

  // Wrapping is changed on the editor there is, so that turning it on or off keeps the undo history.
  useEffect(() => {
    editor.current?.updateOptions({ wordWrap: wrap ? "on" : "off" });
  }, [wrap]);

  // Problems given from outside are marked once the editor is there, and each time they change.
  useEffect(() => {
    if (state === "ready") mark.current(problems ?? []);
  }, [problems, state]);

  // A place asked for is shown, in Monaco or, where it is not loaded, in the text box.
  useEffect(() => {
    if (!reveal) return;
    if (state === "ready") {
      goTo.current(reveal.line, reveal.column ?? 1);
      return;
    }
    const box = host.current?.parentElement?.querySelector("textarea");
    if (!box) return;
    const lines = box.value.split("\n");
    const start =
      lines.slice(0, Math.max(0, reveal.line - 1)).join("\n").length + (reveal.line > 1 ? 1 : 0);
    box.focus();
    box.setSelectionRange(start, start + (lines[reveal.line - 1]?.length ?? 0));
  }, [reveal, state]);

  useEffect(() => {
    editor.current?.updateOptions({ ariaLabel: label });
  }, [label]);

  const tiedBy = control ? `${control.id} ${control.describedBy ?? ""} ${control.invalid}` : "";
  // biome-ignore lint/correctness/useExhaustiveDependencies: the ids and the error are read from `latest` when they change.
  useEffect(() => {
    if (state === "ready") tieUp.current();
  }, [tiedBy, state]);

  // Text set from outside, such as a draft that was reloaded, replaces what the editor shows.
  // Text the editor itself reported is not from outside, even when it arrives late: someone
  // typing faster than the page draws has already typed past it, and putting it back would
  // lose what they typed since and send the cursor to the start.
  // It is a step of the history, so that Undo takes back a change made from outside, such as
  // one made by a form beside the editor.
  useEffect(() => {
    const current = editor.current;
    if (!current || current.getValue() === value) return;
    if (current.hasTextFocus() && typed.current.includes(value)) return;
    typed.current = [];
    putting.current = true;
    try {
      replace.current(value);
    } finally {
      putting.current = false;
    }
  }, [value]);

  const said = frontmatter?.hint;
  // biome-ignore lint/correctness/useExhaustiveDependencies: the hint is read from `latest` when it changes.
  useEffect(() => {
    if (state === "ready") hintTop.current();
  }, [said, state]);

  // The text box works from outside too, with a history of its own.
  useEffect(() => {
    if (!handle || state === "ready") return;
    const box = () => host.current?.parentElement?.querySelector("textarea") ?? null;
    const change = (next: string) => {
      past.current.push(latest.current.value);
      ahead.current = [];
      latest.current.onChange?.(next);
      latest.current.onHistory?.({ undo: true, redo: false });
    };
    handle.current = {
      undo: () => {
        const before = past.current.pop();
        if (before === undefined) return;
        ahead.current.push(latest.current.value);
        latest.current.onChange?.(before);
        latest.current.onHistory?.({ undo: past.current.length > 0, redo: true });
      },
      redo: () => {
        const after = ahead.current.pop();
        if (after === undefined) return;
        past.current.push(latest.current.value);
        latest.current.onChange?.(after);
        latest.current.onHistory?.({ undo: true, redo: ahead.current.length > 0 });
      },
      selection: () => {
        const found = box();
        return found
          ? { start: found.selectionStart, end: found.selectionEnd }
          : { start: 0, end: 0 };
      },
      apply: (next, at) => {
        if (next !== latest.current.value) change(next);
        wanted.current = at;
      },
      focus: () => box()?.focus(),
      find: () => box()?.focus(),
    };
  }, [handle, state]);

  // A selection asked for in the text box is set once its text is there.
  useEffect(() => {
    const at = wanted.current;
    if (!at || state === "ready") return;
    wanted.current = undefined;
    const found = host.current?.parentElement?.querySelector("textarea");
    found?.focus();
    found?.setSelectionRange(at.start, at.end);
  });

  // A field is as tall as its code. Until Monaco has measured it, the text box measures its own
  // text, with the same font, line height and padding, so the page does not move when it arrives.
  // biome-ignore lint/correctness/useExhaustiveDependencies: new text is the reason to measure again
  useLayoutEffect(() => {
    const box = plainBox.current;
    if (!fits || state === "ready" || !box) return;
    const was = box.style.height;
    box.style.height = "0px";
    const measured = box.scrollHeight;
    box.style.height = was;
    if (measured > 0) setPlainHeight(measured);
  }, [fits, state, value]);
  let boxHeight: string = height;
  let lineHeight: number | undefined;
  if (fit) {
    const size = codeFontSize();
    lineHeight = fieldLine(size);
    const lines = Math.min(Math.max(value.split("\n").length, fitRows), fitMax);
    const least = fitRows * lineHeight + PAD + padBottom;
    const most = fitMax * lineHeight + PAD + padBottom;
    const px =
      state === "ready" && fitted !== undefined
        ? Math.min(Math.max(fitted, least), most)
        : Math.min(Math.max(plainHeight ?? lines * lineHeight + PAD + padBottom, least), most);
    // The well's own border, above and below.
    boxHeight = `${px + 2}px`;
  }
  const fieldLook = fit
    ? `border-line-control focus-within:border-action focus-within:ring-2 focus-within:ring-ring ${control?.invalid ? "border-danger" : ""} ${disabled ? "opacity-60" : ""}`
    : "border-line";

  return (
    // A recessed well (07 §7.5), as code is.
    <div
      data-well
      className={`group/well relative overflow-hidden rounded-control border bg-sunken ${fieldLook}`}
      style={{ height: boxHeight }}
    >
      {state === "ready" ? null : (
        <textarea
          ref={plainBox}
          aria-label={label}
          id={control?.id}
          name={control?.name}
          aria-describedby={control?.describedBy}
          aria-invalid={control?.invalid || undefined}
          required={control?.required}
          disabled={disabled}
          value={value}
          onKeyDown={(event) => {
            if (onBeautify && isBeautifyKey(event)) {
              event.preventDefault();
              onBeautify();
              return;
            }
            if (!(event.metaKey || event.ctrlKey)) return;
            if (event.key === "s" && onSave) {
              event.preventDefault();
              onSave();
            } else if (event.key === "Enter" && onRun) {
              event.preventDefault();
              onRun();
            }
          }}
          onBlur={() => onBlur?.()}
          readOnly={readOnly || state === "loading"}
          spellCheck={false}
          wrap={wrap ? "soft" : "off"}
          onChange={(event) => {
            past.current.push(value);
            ahead.current = [];
            onHistory?.({ undo: true, redo: false });
            onChange?.(event.currentTarget.value);
          }}
          onSelect={(event) => {
            const box = event.currentTarget;
            const before = box.value.slice(0, box.selectionStart).split("\n");
            onCursor?.({ line: before.length, column: (before.at(-1)?.length ?? 0) + 1 });
          }}
          style={
            lineHeight === undefined
              ? undefined
              : {
                  lineHeight: `${lineHeight}px`,
                  fontSize: codeFontSize(),
                  paddingTop: PAD,
                  paddingBottom: padBottom,
                }
          }
          className={`size-full resize-none bg-transparent font-mono text-code text-ink outline-none ${fit ? "px-3" : "p-3"}`}
        />
      )}
      <div ref={host} className={state === "ready" ? "size-full" : "hidden"} />
      {state === "ready" && !readOnly ? <TabHint /> : null}
    </div>
  );
}

/**
 * The editor takes Tab for indenting, so the keyboard would stay in it. Said while it has focus,
 * in the corner, as other code editors do: Ctrl+M makes Tab move on, and again takes it back.
 */
export function TabHint() {
  return (
    <p
      data-tab-hint=""
      className="pointer-events-none absolute right-2 bottom-1 m-0 hidden rounded-control bg-raised px-2 py-0.5 text-meta text-ink-muted shadow-overlay group-focus-within/well:block"
    >
      Tab indents. Press Ctrl+M, then Tab, to move on.
    </p>
  );
}
