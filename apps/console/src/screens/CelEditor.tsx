import { beautifyExpression, type CheckOptions } from "@volvel/manifest";
import {
  type MutableRefObject,
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { type CelSource, celMarkers } from "../editor/celCompletion.ts";
import { useMonaco } from "../editor/useMonaco.ts";
import { useLater } from "../kit/later.ts";

/** How long after the last key the editor checks the expression. */
export const CHECK_DELAY_MS = 150;

/** How many editors are open: while any is, the page says so (see styles.css). */
let editors = 0;

export interface CelEditorHandle {
  /** Writes `text` at the cursor, or over what is selected. */
  insert: (text: string) => void;
  focus: () => void;
  /** Lays out its maps and lists ("Beautify"), as one change that one undo takes back. */
  beautify: () => void;
}

/**
 * One expression in a code editor that knows the flow: Monaco with the CEL language where it can
 * load, and a plain text box where it cannot (and until it has), so that what is typed still saves.
 * Used in the form (a single line that wraps and grows to six) and in the large view.
 */
export function CelEditor({
  value,
  onChange,
  label,
  name,
  source,
  check,
  big = false,
  readOnly = false,
  autoFocus = true,
  inset = false,
  onCommit,
  onCancel,
  onBlur,
  handle,
  describedBy,
}: {
  value: string;
  onChange: (value: string) => void;
  /** Names the editor for a screen reader. */
  label: string;
  name?: string | undefined;
  source: CelSource;
  /** What the checker holds the expression to (the kind it must give, the map shape it is read against): the one the field's problems are listed with. */
  check?: CheckOptions | undefined;
  /** The large view: several lines, a fixed height that fills its place. */
  big?: boolean;
  readOnly?: boolean;
  autoFocus?: boolean;
  /** Drawn inside a box that has the border and the focus ring: the expression field's (#220). */
  inset?: boolean;
  /** Enter, in the single-line editor. */
  onCommit?: (() => void) | undefined;
  /** Escape. */
  onCancel?: (() => void) | undefined;
  /** The focus left the editor and its suggestions. */
  onBlur?: (() => void) | undefined;
  handle?: MutableRefObject<CelEditorHandle | null> | undefined;
  describedBy?: string | undefined;
}) {
  const modules = useMonaco();
  const id = useId().replace(/[^a-z0-9]/gi, "");
  const host = useRef<HTMLDivElement>(null);
  const [px, setPx] = useState<number>();
  const latest = useRef({ value, onChange, source, check, onCommit, onCancel, onBlur, label });
  latest.current = { value, onChange, source, check, onCommit, onCancel, onBlur, label };
  const insertAt = useRef<(text: string) => void>(() => {});
  const focusIt = useRef<() => void>(() => {});
  const beautifyIt = useRef<() => void>(() => {});
  const remark = useRef<() => void>(() => {});
  const echoes = useRef<string[]>([]);
  const syncValue = useRef<(value: string) => void>(() => {});
  const plain = useRef<HTMLTextAreaElement>(null);
  const ready = typeof modules === "object";

  useImperativeHandle(handle ?? { current: null }, () => ({
    insert: (text) => insertAt.current(text),
    focus: () => focusIt.current(),
    beautify: () => beautifyIt.current(),
  }));

  // A layout effect: the editor is made and takes the focus in the same commit that draws its place,
  // so a key pressed the moment the place appears is typed in it, not into the page.
  useLayoutEffect(() => {
    if (typeof modules !== "object" || !host.current) return;
    const { monaco: loaded, cel } = modules;
    const { monaco, applyTheme } = loaded;
    applyTheme();
    document.body.classList.add("vx-cel");
    editors += 1;
    const uri = monaco.Uri.parse(`file:///expression/${id}.cel`);
    const model = monaco.editor.createModel(latest.current.value, cel.CEL, uri);
    const unscope = cel.setCelScope(uri, () => latest.current.source);
    const size = Math.round(
      13 *
        (Number.parseFloat(
          getComputedStyle(document.documentElement).getPropertyValue("--vx-type-scale"),
        ) || 1),
    );
    const created = monaco.editor.create(host.current, {
      model,
      readOnly,
      automaticLayout: true,
      ariaLabel: latest.current.label,
      fontSize: size,
      fontFamily: getComputedStyle(document.documentElement).getPropertyValue("--vx-font-code"),
      lineNumbers: "off",
      glyphMargin: false,
      folding: false,
      lineDecorationsWidth: 8,
      lineNumbersMinChars: 0,
      minimap: { enabled: false },
      overviewRulerLanes: 0,
      overviewRulerBorder: false,
      hideCursorInOverviewRuler: true,
      renderLineHighlight: "none",
      scrollBeyondLastLine: false,
      wordWrap: "on",
      wrappingIndent: "same",
      contextmenu: false,
      scrollbar: {
        vertical: big ? "auto" : "hidden",
        horizontal: "hidden",
        alwaysConsumeMouseWheel: false,
      },
      // In the form the suggestions are drawn outside the inspector, which scrolls and would clip them. In the large view they stay inside it: a dialog makes what is outside it inert.
      fixedOverflowWidgets: !big,
      quickSuggestions: { other: true, comments: false, strings: false },
      suggestOnTriggerCharacters: true,
      wordBasedSuggestions: "off",
      acceptSuggestionOnEnter: "on",
      tabCompletion: "on",
      padding: { top: 8, bottom: 8 },
      accessibilitySupport: "auto",
    } as Parameters<typeof monaco.editor.create>[1]);
    // The line is as tall as its text, to six lines.
    const lineHeight = created.getOption(monaco.editor.EditorOption.lineHeight);
    const most = lineHeight * 6 + 16;
    const fit = () => {
      if (big) return;
      setPx(Math.min(Math.max(created.getContentHeight(), lineHeight + 16), most));
    };
    fit();
    const sizing = created.onDidContentSizeChange(fit);

    const mark = () => {
      const { source: now, check: wants } = latest.current;
      cel.setCelMarkers(model, celMarkers(model.getValue(), now, wants));
    };
    remark.current = mark;
    syncValue.current = (next) => {
      if (model.getValue() !== next) model.setValue(next);
    };
    mark();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const typing = created.onDidChangeModelContent(() => {
      const next = model.getValue();
      // Remembered, so that this text coming back as `value` is known for what it is.
      echoes.current.push(next);
      if (echoes.current.length > 200) echoes.current.shift();
      latest.current.onChange(next);
      clearTimeout(timer);
      timer = setTimeout(mark, CHECK_DELAY_MS);
    });
    if (!big) {
      // Enter commits when no suggestion is waiting to be taken; Escape goes back to the chips.
      created.addCommand(
        monaco.KeyCode.Enter,
        () => latest.current.onCommit?.(),
        "!suggestWidgetVisible",
      );
      created.addCommand(
        monaco.KeyCode.Escape,
        () => latest.current.onCancel?.(),
        "!suggestWidgetVisible",
      );
    }
    insertAt.current = (text) => {
      const at = created.getSelection();
      if (!at) return;
      created.executeEdits("data", [{ range: at, text, forceMoveMarkers: true }]);
      created.focus();
    };
    focusIt.current = () => created.focus();
    beautifyIt.current = () => {
      const text = model.getValue();
      const result = beautifyExpression(text);
      if (result.ok && result.text !== text) {
        created.pushUndoStop();
        created.executeEdits("beautify", [{ range: model.getFullModelRange(), text: result.text }]);
        created.pushUndoStop();
      }
      created.focus();
    };
    // Shift+Alt+F everywhere, as the console's shortcut list says: Monaco's own format key is another on Linux.
    created.addCommand(monaco.KeyMod.Shift | monaco.KeyMod.Alt | monaco.KeyCode.KeyF, () =>
      beautifyIt.current(),
    );
    let leaving: ReturnType<typeof setTimeout> | undefined;
    const blurred = created.onDidBlurEditorWidget(() => {
      clearTimeout(leaving);
      // Taking a suggestion with the mouse moves the focus for a moment.
      leaving = setTimeout(() => {
        if (!created.hasWidgetFocus()) latest.current.onBlur?.();
      }, 120);
    });
    if (autoFocus) {
      created.focus();
      const end = model.getPositionAt(model.getValueLength());
      created.setPosition(end);
    }
    const media = matchMedia("(prefers-color-scheme: dark)");
    media.addEventListener("change", applyTheme);
    const watching = new MutationObserver(applyTheme);
    watching.observe(document.documentElement, { attributeFilter: ["data-theme"] });
    return () => {
      clearTimeout(timer);
      clearTimeout(leaving);
      media.removeEventListener("change", applyTheme);
      watching.disconnect();
      typing.dispose();
      sizing.dispose();
      blurred.dispose();
      unscope();
      insertAt.current = () => {};
      focusIt.current = () => {};
      beautifyIt.current = () => {};
      remark.current = () => {};
      syncValue.current = () => {};
      created.dispose();
      model.dispose();
      editors -= 1;
      if (editors <= 0) document.body.classList.remove("vx-cel");
    };
  }, [modules, id, big, readOnly, autoFocus]);

  // What was written elsewhere (an undo, a click on a name in the list) reaches the model.
  // Text typed here comes back as `value` a render or more later. By then the model may be several
  // keys ahead, and setting it to the older text would drop what was typed since: so what this
  // editor sent is not written back. Anything else is news from outside.
  useEffect(() => {
    const at = echoes.current.indexOf(value);
    if (at >= 0) {
      echoes.current.splice(0, at + 1);
      return;
    }
    echoes.current.length = 0;
    syncValue.current(value);
  }, [value]);

  // Checked again when what it is checked against changes.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the scope and the kind asked for are what change
  useEffect(() => {
    remark.current();
  }, [source.scope, source.samples, check]);

  const { onFrame } = useLater();
  const insertPlain = useCallback(
    (text: string) => {
      const box = plain.current;
      if (!box) return;
      const from = box.selectionStart;
      const to = box.selectionEnd;
      const next = box.value.slice(0, from) + text + box.value.slice(to);
      latest.current.onChange(next);
      onFrame(() => {
        box.focus();
        box.setSelectionRange(from + text.length, from + text.length);
      });
    },
    [onFrame],
  );
  if (!ready) {
    insertAt.current = insertPlain;
    focusIt.current = () => plain.current?.focus();
    beautifyIt.current = () => {
      const result = beautifyExpression(latest.current.value);
      if (result.ok) latest.current.onChange(result.text);
      plain.current?.focus();
    };
  }

  if (!ready) {
    return (
      <textarea
        ref={plain}
        name={name}
        aria-label={label}
        aria-describedby={describedBy}
        // biome-ignore lint/a11y/noAutofocus: the person opened this editor to type in it
        autoFocus={autoFocus}
        readOnly={readOnly}
        rows={big ? 8 : Math.min(6, Math.max(1, value.split("\n").length))}
        value={value}
        spellCheck={false}
        onChange={(event) => onChange(event.currentTarget.value)}
        onBlur={() => onBlur?.()}
        onKeyDown={(event) => {
          if (!big && event.key === "Enter" && !event.shiftKey) {
            event.preventDefault();
            onCommit?.();
          } else if (event.key === "Escape" && !big) {
            event.preventDefault();
            event.stopPropagation();
            onCancel?.();
          }
        }}
        className={`block w-full resize-none px-3 py-2 font-mono text-code text-ink outline-none ${inset ? "rounded-control border-0 bg-transparent" : "rounded-control border border-line-control bg-field focus:border-action focus-visible:ring-2 focus-visible:ring-ring"} ${big ? "h-full min-h-48" : ""}`}
      />
    );
  }
  return (
    <div
      ref={host}
      data-cel-editor=""
      // `nokey`: the canvas listens for Space (to pan) and Backspace on the whole page, and passes over a text box. Monaco's input is not one, so it is named here.
      aria-describedby={describedBy}
      style={big ? undefined : { height: px ?? 36 }}
      className={`nokey min-w-0 overflow-hidden rounded-control ${inset ? "" : "border border-line-control bg-sunken focus-within:border-action focus-within:ring-2 focus-within:ring-ring"} ${big ? "size-full min-h-48" : ""}`}
    />
  );
}
