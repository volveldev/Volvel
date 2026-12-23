import { exactJson, heldProblem, longNumberProblem } from "@volvel/widgets/internal/json";
import { ChevronDown, ChevronUp } from "lucide-react";
import type { ChangeEvent, KeyboardEvent, ReactNode } from "react";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { SelectAll, selectionState } from "./SelectAll.tsx";
import { SuggestInput, type Suggestions, type SuggestSplit } from "./SuggestInput.tsx";
import { TermText, Toggletip, useGlossaryMatch } from "./Term.tsx";

export interface GridColumn {
  name: string;
  /** What the heading says. The name, when left out. */
  label?: string | undefined;
  /** What the column holds, behind a small ⓘ beside its heading. */
  description?: string | undefined;
  /** What the column holds: text, integer, number, boolean, timestamp, date, json and so on. */
  type: string;
  /** Lets a cell be changed in place. */
  editable?: boolean;
  /**
   * The grid asks `editor` for the control that changes this column's cell, in place of a box
   * to type the raw value in. A cell the screen draws itself (a chip, a name) can then be changed too.
   */
  control?: boolean;
  /** A yes/no cell can go back to having no value: it goes empty, yes, no, empty. */
  clearable?: boolean;
  sortable?: boolean;
  filterable?: boolean;
  /** What the filter box offers to pick from as it is typed in, such as an enum's values. */
  choices?: readonly string[] | undefined;
  /**
   * How to read the values the column holds, for the filter box's list (`SuggestInput`): opened
   * by pressing the box, typing or Down, with the most common values before anything is typed.
   * Keep it the same function between draws. It takes the place of `choices`.
   */
  suggest?: ((search: string) => Promise<Suggestions>) | undefined;
}

/**
 * In a filter box, the value being typed: after the last `|`, and after a leading `!`, `!~` or
 * `not`. What comes before it stays when a value is taken from the list.
 */
export const filterTerm: SuggestSplit = (text) => {
  const bar = text.lastIndexOf("|");
  const before = bar < 0 ? "" : `${text.slice(0, bar + 1)} `;
  const rest = bar < 0 ? text : text.slice(bar + 1);
  const lead = /^\s*(?:!~|!=|!|not\s+containing\s+|not\s+)?\s*/i.exec(rest)?.[0] ?? "";
  return { head: `${before}${lead.trimStart()}`, term: rest.slice(lead.length).trim() };
};

/**
 * The box a column is filtered by, in both kinds of grid. A column that can read its values
 * (`suggest`) lists them in a popup as the box is used; one with choices (an enum's values)
 * offers them as it is typed in, from a list beside it.
 */
function FilterBox({
  column,
  value,
  invalid,
  onFilter,
  height,
  keepKeys = false,
}: {
  column: GridColumn;
  value: string;
  invalid: boolean;
  onFilter: ((column: string, text: string) => void) | undefined;
  height: string;
  /** The grid moves by the arrow keys: the box keeps them while it is typed in. */
  keepKeys?: boolean;
}) {
  const id = useId();
  const choices = column.choices && column.choices.length > 0 ? column.choices : undefined;
  if (column.suggest)
    return (
      <SuggestInput
        id={id}
        label={`Filter by ${column.label ?? column.name}`}
        value={value}
        load={column.suggest}
        split={filterTerm}
        popup
        compact={height}
        invalid={invalid}
        placeholder="Filter"
        onChange={(text) => onFilter?.(column.name, text)}
        onKeyDown={(event) => {
          if (keepKeys && keepsKey(event)) event.stopPropagation();
        }}
      />
    );
  return (
    <>
      <input
        aria-label={`Filter by ${column.label ?? column.name}`}
        aria-invalid={invalid ? true : undefined}
        list={choices ? id : undefined}
        placeholder="Filter"
        value={value}
        className={`${height} w-full min-w-20 rounded-inner border border-line-control bg-surface px-1.5 text-ink placeholder:text-ink-muted/60 aria-[invalid=true]:border-danger`}
        onChange={(event) => onFilter?.(column.name, event.currentTarget.value)}
        onKeyDown={(event) => {
          if (keepKeys && keepsKey(event)) event.stopPropagation();
          if (event.key === "Enter") event.currentTarget.blur();
        }}
      />
      {choices ? (
        <datalist id={id}>
          {choices.map((choice) => (
            <option key={choice} value={choice} />
          ))}
        </datalist>
      ) : null}
    </>
  );
}

/**
 * The ⓘ beside a column's heading that says what the column holds. Pressing it
 * does not sort. `term` is for a heading that is itself a button and so cannot
 * underline a word: a term of the glossary it uses is then explained here.
 */
function About({ column, term = false }: { column: GridColumn; term?: boolean }) {
  const name = column.label ?? column.name;
  const found = useGlossaryMatch(name);
  const meaning = term && found ? found : undefined;
  if (!column.description && !meaning) return null;
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: only keeps the press from reaching the heading, which sorts.
    // biome-ignore lint/a11y/useKeyWithClickEvents: the button inside takes the keys.
    <span
      className="ml-1 inline-flex align-middle font-normal normal-case"
      // Only the press: a key pressed here still reaches the page, so F1 and ⌘K work from it.
      onClick={(event) => event.stopPropagation()}
    >
      <Toggletip label={`About ${name}`} title={name}>
        {column.description}
        {meaning ? (
          <p className={column.description ? "m-0 mt-2" : "m-0"}>
            <span className="font-medium text-ink">{meaning.term}:</span> {meaning.short}
          </p>
        ) : null}
      </Toggletip>
    </span>
  );
}

export interface GridSort {
  column: string;
  descending: boolean;
}

export interface GridProps<Row extends Record<string, unknown>> {
  /** Names the grid for screen readers: "Rows of orders". */
  label: string;
  columns: GridColumn[];
  rows: Row[];
  rowKey: (row: Row) => string;
  /** What the rows are sorted by: one column, or several, the first most important. */
  sort?: GridSort | GridSort[] | undefined;
  /**
   * Called with the column whose header was pressed, and whether Shift was held: a press with
   * Shift adds the column to the sort, or turns it the other way, and one without starts again.
   */
  onSort?: (column: string, additive: boolean) => void;
  /** What is typed in the filter row, by column. */
  filters?: Record<string, string>;
  onFilter?: (column: string, text: string) => void;
  /** What cannot be read in a filter box, by column. The box is marked, and the screen says what. */
  filterErrors?: Record<string, string>;
  /**
   * Saves one changed cell. A rejection's message is shown in the cell. `from` is the value the
   * person began from, which `row` may no longer hold: it can be read again while they type.
   */
  onEdit?: (row: Row, column: string, value: unknown, from: unknown) => Promise<unknown>;
  /**
   * The row of the cell being changed is not among `rows` any more: it was deleted, or a filter
   * leaves it out. What the person changed was not saved, and its cell is gone: `typed` is what
   * they typed or chose. Say so. Not called when they had changed nothing.
   */
  onEditLost?: (column: string, typed: string) => void;
  /**
   * The control that changes a cell of a column with `control`: a choice, a date, a row of
   * another table. `save` stores the value and closes it, `cancel` closes it with nothing changed.
   * `from` is the value the person began from.
   * Return undefined for the grid's own box. `changed` tells the grid what was chosen, in words,
   * for `onEditLost`.
   */
  editor?: (edit: {
    row: Row;
    column: GridColumn;
    value: unknown;
    save: (next: unknown, from: unknown) => Promise<void>;
    cancel: () => void;
    changed: (chosen: string) => void;
  }) => ReactNode | undefined;
  /** Replaces how a cell is shown. Return undefined to keep the grid's own rendering. */
  cell?: (row: Row, column: GridColumn) => ReactNode | undefined;
  rowActions?: (row: Row) => ReactNode;
  /** The key of the row that is chosen. */
  selectedKey?: string | undefined;
  /** Lets one row be chosen, and is called with it. Each row gets a button to choose it by. */
  onSelect?: ((row: Row) => void) | undefined;
  /** Shown in place of the rows when there are none. */
  empty: ReactNode;
  /**
   * `grid` follows the WAI-ARIA grid pattern: the grid is one tab stop, arrow
   * keys move between cells, Enter or F2 edits a cell and Escape puts it back,
   * the header stays in view and the first column stays put. Left out, each
   * value to change is a button of its own, as tenant apps have it.
   */
  navigation?: "grid";
  /**
   * With `navigation="grid"`: whether the first column stays in view when the
   * grid is scrolled sideways. It does unless this says otherwise.
   */
  lockFirst?: boolean;
  /**
   * The grid is the one scroller of a screen that fills the window: it takes the height
   * left, in a parent that is a column with `min-h-0`, and scrolls inside it, with its header
   * row and filters pinned. Without it, it is as tall as its rows, to 70% of the window.
   */
  fill?: boolean;
  /** Row height, with `navigation="grid"`: compact rows are 28 px. */
  density?: "compact" | "standard";
  /** Rows chosen with checkboxes, with `navigation="grid"`, for something done to all of them. */
  checked?: Set<string>;
  onCheck?: (next: Set<string>) => void;
}

const NUMERIC = new Set(["integer", "number"]);

/** The sort as a list, whether it was given as one column or several. */
const sortsOf = (sort: GridSort | GridSort[] | undefined): GridSort[] =>
  sort === undefined ? [] : Array.isArray(sort) ? sort : [sort];

/**
 * Whether a key typed into a field of the grid stays there. The grid's own keys do;
 * the page's, F1 for help and ⌘K for the palette, go on to the shortcuts above.
 */
export function keepsKey(event: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey">): boolean {
  if (event.key === "F1") return false;
  return !((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k");
}

const pad2 = (n: number) => String(n).padStart(2, "0");

/**
 * A stored moment as the reader's own clock shows it, `2026-06-01 09:00` (with seconds when it
 * has some). The same text is shown in a cell being edited and in the row's inspector, and
 * read back by `instantFromText`: a time is shown, typed and filtered in one zone (D21).
 */
export function localWall(instant: string, separator = " "): string {
  const at = new Date(instant);
  if (Number.isNaN(at.getTime())) return instant;
  const day = `${at.getFullYear()}-${pad2(at.getMonth() + 1)}-${pad2(at.getDate())}`;
  const time = `${pad2(at.getHours())}:${pad2(at.getMinutes())}`;
  return `${day}${separator}${time}${at.getSeconds() === 0 ? "" : `:${pad2(at.getSeconds())}`}`;
}

/** What hovering a time says: the moment in UTC, so a time is never only the reader's guess. */
export const utcOf = (instant: string): string | undefined => {
  const at = new Date(instant);
  return Number.isNaN(at.getTime()) ? undefined : `${at.toISOString()} (UTC)`;
};

/**
 * Text typed for a moment, as the instant it means: with a zone (`2026-06-01T09:00:00Z`,
 * `+02:00`) as written, and without one in the reader's own zone. A moment that does not exist
 * (31 February, 25:00) is refused, not moved to another.
 */
export function instantFromText(text: string): string {
  const said = "Enter a date and time that exists, such as 2026-06-01 09:00.";
  const zoned = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/i.test(
    text,
  );
  const local = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(text);
  if (zoned) {
    const at = new Date(text.replace(" ", "T"));
    if (Number.isNaN(at.getTime())) throw new Error(said);
    return at.toISOString();
  }
  if (!local) throw new Error(said);
  const [year, month, day, hour = 0, minute = 0, second = 0] = local
    .slice(1)
    .map((part) => (part === undefined ? undefined : Number(part))) as number[];
  const at = new Date(year as number, (month as number) - 1, day as number, hour, minute, second);
  // A day or hour that does not exist comes out as another: the text must read back as it was.
  if (
    Number.isNaN(at.getTime()) ||
    at.getFullYear() !== year ||
    at.getMonth() !== (month as number) - 1 ||
    at.getDate() !== day ||
    at.getHours() !== hour ||
    at.getMinutes() !== minute
  )
    throw new Error(said);
  return at.toISOString();
}

/** The text of a value that is read and edited as the same text. */
function asTyped(type: string, value: unknown): string | undefined {
  if (value === null || value === undefined) return "";
  // Several of a column's values, as they are typed: with commas between.
  if (type === "enum_list" && Array.isArray(value)) return value.join(", ");
  if (type === "json" || typeof value === "object") return exactJson(value);
  return undefined;
}

/** A stored value as text a person can read and edit. */
export function showValue(type: string, value: unknown): string {
  const written = asTyped(type, value);
  if (written !== undefined) return written;
  if (type === "boolean") return value ? "Yes" : "No";
  if (type === "timestamp" && typeof value === "string") {
    const at = new Date(value);
    if (!Number.isNaN(at.getTime())) {
      return at.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
    }
  }
  return String(value);
}

/** The text a cell is edited as: the stored value, not its friendly form. */
function editText(type: string, value: unknown): string {
  const written = asTyped(type, value);
  if (written !== undefined) return written;
  if (type === "timestamp" && typeof value === "string") return localWall(value);
  return String(value);
}

/**
 * Whether the text of an editor still says what it said when the editor opened. The text does not
 * always hold all of a value (the parts of a second, a digit past the last one shown), so text that
 * nobody changed is not read back with `parseValue`: the value stays as it is and is not sent. A
 * moment is compared by its minute, which is what a date field shows and gives back.
 */
export function isUntouched(type: string, text: string, opened: string): boolean {
  const said = (one: string) => (type === "timestamp" ? one.replace(" ", "T").slice(0, 16) : one);
  return said(text) === said(opened);
}

/**
 * Turns typed text into a value of the column's type. Empty text means no value.
 * Throws with a message for text that cannot be that type.
 */
export function parseValue(type: string, text: string, held?: unknown): unknown {
  const trimmed = text.trim();
  if (trimmed === "") return null;
  if (NUMERIC.has(type)) {
    const number = Number(trimmed);
    if (Number.isNaN(number)) throw new Error("Enter a number.");
    if (type === "integer" && !Number.isInteger(number)) throw new Error("Enter a whole number.");
    return number;
  }
  if (type === "boolean") {
    if (/^(true|yes|y|1)$/i.test(trimmed)) return true;
    if (/^(false|no|n|0)$/i.test(trimmed)) return false;
    throw new Error("Enter yes or no.");
  }
  if (type === "enum_list") {
    return trimmed
      .split(",")
      .map((one) => one.trim())
      .filter(Boolean);
  }
  if (type === "json") {
    let value: unknown;
    try {
      value = JSON.parse(trimmed);
    } catch {
      throw new Error(heldProblem(held) ?? "Enter valid JSON.");
    }
    const problem = longNumberProblem(trimmed, held);
    if (problem) throw new Error(problem);
    return value;
  }
  if (type === "timestamp") return instantFromText(trimmed);
  if (type === "date") {
    const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
    const at = day ? new Date(Date.UTC(Number(day[1]), Number(day[2]) - 1, Number(day[3]))) : null;
    if (
      !day ||
      !at ||
      at.getUTCFullYear() !== Number(day[1]) ||
      at.getUTCMonth() !== Number(day[2]) - 1 ||
      at.getUTCDate() !== Number(day[3])
    )
      throw new Error("Enter a day that exists, such as 2026-06-01.");
    return trimmed;
  }
  return type === "text" ? text : trimmed;
}

/** Why a cell's value was not saved. It wraps: a cell keeps its value on one line, and would cut this. */
const CellError = ({ error }: { error: string | undefined }) =>
  error ? (
    <span role="alert" className="text-meta whitespace-normal text-danger">
      {error}
    </span>
  ) : null;

/** A text box gives every line break as `\n`: a text that held `\r\n` gets its own back. */
export function withItsBreaks(text: string, held: unknown): string {
  const own = typeof held === "string" && /\r\n/.test(held) && !/(^|[^\r])\n/.test(held);
  return own ? text.replace(/\r?\n/g, "\r\n") : text;
}

function EditableCell<Row extends Record<string, unknown>>({
  row,
  column,
  shown,
  onEdit,
  editing,
  onEnd,
  onGone,
  editor,
}: {
  row: Row;
  column: GridColumn;
  shown: ReactNode;
  onEdit: NonNullable<GridProps<Row>["onEdit"]>;
  editor?: GridProps<Row>["editor"];
  /** Set by a navigable grid, which decides when a cell is edited. */
  editing?: boolean;
  /** Called when editing ends; `back` is true when focus should return to the cell. */
  onEnd?: (back: boolean) => void;
  /** Called when the cell leaves the page while it is changed, with what was typed and not saved. */
  onGone?: (typed: string | undefined) => void;
}) {
  const [own, setText] = useState<string>();
  // Set by Escape: the blur that follows as the input goes must not save what was typed.
  const cancelled = useRef(false);
  const controlled = editing !== undefined;
  const text = controlled
    ? editing && column.type !== "boolean"
      ? (own ?? editText(column.type, row[column.name]))
      : undefined
    : own;
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const hint = useId();
  const value = row[column.name];
  // The value that what is typed began from. The row can get another one meanwhile, from someone
  // else: only what the person changed is saved.
  const from = useRef(value);
  if (own === undefined) from.current = value;

  // What is changed and not saved, for a cell whose row leaves the page. A save on its way then
  // decides: it is lost only when that is refused.
  const chosen = useRef<string>(undefined);
  if (!editing) chosen.current = undefined;
  const now = useRef({ typed: own, editing, busy, onGone });
  useLayoutEffect(() => {
    now.current = { typed: own, editing, busy, onGone };
  });
  const gone = useRef(false);
  useLayoutEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
      const { typed, editing: open, busy: saving, onGone: tell } = now.current;
      if (open) tell?.(saving || cancelled.current ? undefined : (typed ?? chosen.current));
    };
  }, []);
  /** Saves a value, and gives whether it went through. */
  const send = async (next: unknown, began: unknown) => {
    const typed = own ?? chosen.current;
    setBusy(true);
    setError(undefined);
    try {
      await onEdit(row, column.name, next, began);
      setText(undefined);
      onEnd?.(true);
    } catch (caught) {
      if (gone.current) now.current.onGone?.(typed);
      setError((caught as Error).message);
      throw caught;
    } finally {
      setBusy(false);
    }
  };
  // The control is disabled while its value is saved, which takes the keyboard from it. Refused, the
  // person goes on where they were, unless they have gone somewhere else.
  const cell = useRef<HTMLSpanElement>(null);
  const saving = useRef(false);
  useEffect(() => {
    const ended = saving.current && !busy;
    saving.current = busy;
    if (!ended || !controlled || error === undefined) return;
    const frame = requestAnimationFrame(() => {
      if (document.activeElement && document.activeElement !== document.body) return;
      cell.current?.querySelector<HTMLElement>("input, textarea, select")?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [busy, controlled, error]);
  // A refusal is said in the cell.
  const save = (next: unknown) => send(next, from.current).catch(() => {});

  // In a navigable grid, a yes/no cell is not typed into: Enter, F2 and a double-click all toggle
  // it here, and a refusal is said in the cell instead of being dropped.
  const toggling = useRef<() => void>(() => {});
  toggling.current = () => {
    onEnd?.(false);
    // A cell that may be empty goes round: empty, yes, no, empty.
    void save(
      column.clearable ? (value === true ? false : value === false ? null : true) : value !== true,
    );
  };
  const flipping = controlled && editing === true && column.type === "boolean";
  useEffect(() => {
    if (flipping) toggling.current();
  }, [flipping]);

  if (column.type === "boolean" && !controlled) {
    return (
      <span className="flex flex-col gap-0.5">
        <input
          type="checkbox"
          className="size-4 accent-(--vx-action)"
          checked={value === true}
          disabled={busy}
          aria-label={column.name}
          onChange={(event) => save(event.currentTarget.checked)}
        />
        <CellError error={error} />
      </span>
    );
  }

  const control =
    controlled && editing === true && column.control && editor
      ? editor({
          row,
          column,
          value,
          save: send,
          cancel: () => onEnd?.(true),
          changed: (one) => {
            chosen.current = one;
          },
        })
      : undefined;
  if (control !== undefined) {
    return (
      <span ref={cell} className="flex min-w-0 flex-col gap-0.5" aria-busy={busy || undefined}>
        {control}
        <CellError error={error} />
      </span>
    );
  }
  if (text === undefined && controlled) {
    return (
      <span className="flex min-w-0 flex-col gap-0.5">
        {/* Cut short with its cell, which ends a long value in an ellipsis. */}
        <span className="block truncate">{shown}</span>
        <CellError error={error} />
      </span>
    );
  }
  if (text === undefined) {
    return (
      <button
        type="button"
        title="Change this value"
        className={`-mx-1.5 block min-h-6 w-[calc(100%+0.75rem)] cursor-text rounded-inner px-1.5 text-inherit hover:bg-sunken ${
          NUMERIC.has(column.type) ? "text-right" : "text-left"
        }`}
        onClick={() => setText(editText(column.type, value))}
      >
        {shown}
      </button>
    );
  }

  const commit = () => {
    if (cancelled.current) {
      cancelled.current = false;
      return;
    }
    const typed = withItsBreaks(text, from.current);
    if (own === undefined || typed === editText(column.type, from.current)) {
      setText(undefined);
      onEnd?.(false);
      return;
    }
    try {
      return save(parseValue(column.type, typed, from.current));
    } catch (caught) {
      setError((caught as Error).message);
    }
  };
  // A text can run over lines, which an <input> drops without a word: it is edited in a text box.
  const lines = column.type === "text" ? text.split(/\r?\n/).length : 0;
  const field = {
    autoFocus: true,
    "aria-label": column.name,
    "aria-invalid": error !== undefined,
    value: text,
    disabled: busy,
    onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
      setText(event.currentTarget.value),
    onBlur: commit,
    onKeyDown: (event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      // The grid's own keys are not for a cell being edited. The page's are: F1 and ⌘K go on.
      if (keepsKey(event)) event.stopPropagation();
      // Shift and Enter is a new line, where there can be one.
      if (event.key === "Enter" && !(lines > 0 && event.shiftKey)) {
        if (lines > 0) event.preventDefault();
        event.currentTarget.blur();
      }
      if (event.key === "Escape") {
        // What was there before is put back, and the cell keeps focus.
        cancelled.current = true;
        setError(undefined);
        setText(undefined);
        onEnd?.(true);
      }
    },
  };
  const look =
    "-mx-1.5 w-[calc(100%+0.75rem)] min-w-24 rounded-inner border border-action bg-surface px-1.5 text-ink";
  return (
    <span ref={cell} className="flex flex-col gap-0.5">
      {lines > 0 ? (
        <textarea
          {...field}
          rows={Math.min(lines, 6)}
          aria-describedby={lines > 1 ? hint : undefined}
          className={`${look} block resize-none whitespace-pre py-1 ${lines > 1 ? "overflow-auto" : "overflow-hidden"}`}
          onFocus={(event) => {
            cancelled.current = false;
            // As in an input: what is typed goes on from the end.
            const end = event.currentTarget.value.length;
            event.currentTarget.setSelectionRange(end, end);
          }}
        />
      ) : (
        <input
          {...field}
          className={`${look} h-7`}
          onFocus={() => {
            cancelled.current = false;
          }}
        />
      )}
      {lines > 1 ? (
        <span id={hint} className="whitespace-normal text-meta text-ink-muted">
          Enter saves. Shift+Enter adds a line.
        </span>
      ) : null}
      <CellError error={error} />
    </span>
  );
}

/**
 * The grid of `navigation="grid"`: one tab stop, cells reached by the keys of
 * the WAI-ARIA grid pattern, a header that stays in view and a first column
 * that stays put.
 *
 * | Key | Does |
 * | Arrows | Move one cell |
 * | Home, End | The row's first or last cell; with Ctrl, the grid's |
 * | Page Up, Page Down | Ten rows |
 * | Enter, F2 | Edit the cell; on a heading, sort by it; on a cell that cannot be edited, choose the row |
 * | Escape | Leave an edit and put back what was there |
 * | Space | Select the row, or clear it |
 */
function NavigableGrid<Row extends Record<string, unknown>>(props: GridProps<Row>) {
  const { columns, rows, filters, onFilter, onEdit, checked, onCheck } = props;
  const sorts = sortsOf(props.sort);
  const checking = checked !== undefined && onCheck !== undefined;
  const filterable = onFilter !== undefined && columns.some((column) => column.filterable);
  const offset = checking ? 1 : 0;
  const width = columns.length + offset;
  // Row 0 is the headings; rows 1 to n are the data. Column 0 is the checkbox when there is one.
  const [active, setActive] = useState({ r: 1, c: offset });
  const [editing, setEditing] = useState<string>();
  /**
   * The cell that is open now, for one whose save ends after another was opened. It is held by the
   * key of its row and its column: the rows can change places while it is open.
   */
  const open = useRef(editing);
  open.current = editing;
  const cellOf = (row: Row, column: GridColumn) => `${props.rowKey(row)}\n${column.name}`;
  /** The rows and columns shown now, for what ends later. */
  const shownNow = useRef({ props, offset });
  shownNow.current = { props, offset };
  const alive = useRef(false);
  useLayoutEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const table = useRef<HTMLTableElement>(null);
  const last = { r: rows.length, c: width - 1 };
  const at = {
    r: Math.min(active.r, last.r),
    c: Math.min(active.c, last.c),
  };
  /**
   * Gives focus back to a cell whose editing ended, where it is now, unless the person has gone
   * somewhere else. A cell that is gone gives it to the one in its place.
   */
  const focusBack = (key: string, name: string, was: { r: number; c: number }) =>
    requestAnimationFrame(() => {
      const { props: shown, offset: first } = shownNow.current;
      const row = shown.rows.findIndex((one) => shown.rowKey(one) === key);
      const column = shown.columns.findIndex((one) => one.name === name);
      const r = row >= 0 ? row + 1 : Math.min(was.r, shown.rows.length);
      const c = column >= 0 ? column + first : was.c;
      const cell = table.current?.querySelector<HTMLElement>(`[data-cell="${r}:${c}"]`);
      const now = document.activeElement;
      if (now && now !== document.body && !cell?.contains(now) && !now.closest("[role=dialog]"))
        return;
      setActive({ r, c });
      cell?.focus();
    });
  const focus = (r: number, c: number) => {
    const next = { r: Math.max(0, Math.min(r, last.r)), c: Math.max(0, Math.min(c, last.c)) };
    setActive(next);
    requestAnimationFrame(() =>
      table.current?.querySelector<HTMLElement>(`[data-cell="${next.r}:${next.c}"]`)?.focus(),
    );
  };
  const pad = props.density === "compact" ? "py-1" : "py-1.5";
  const lockFirst = props.lockFirst ?? true;
  const head = `border-b border-line-strong bg-sunken px-3 text-meta font-medium text-ink-subtle`;
  const all = rows.map((row) => props.rowKey(row));
  // The heading's box is checked when every row shown is, whatever else is checked.
  const everyChecked = checking && all.length > 0 && all.every((key) => checked.has(key));
  const toggle = (key: string) => {
    if (!checking) return;
    const next = new Set(checked);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    onCheck(next);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTableElement>) => {
    if (editing !== undefined) return;
    const { r, c } = at;
    const to: [number, number] | undefined = (() => {
      switch (event.key) {
        case "ArrowRight":
          return [r, c + 1];
        case "ArrowLeft":
          return [r, c - 1];
        case "ArrowDown":
          return [r + 1, c];
        case "ArrowUp":
          return [r - 1, c];
        case "Home":
          return [event.ctrlKey || event.metaKey ? 1 : r, 0];
        case "End":
          return [event.ctrlKey || event.metaKey ? last.r : r, last.c];
        case "PageDown":
          return [r + 10, c];
        case "PageUp":
          return [Math.max(1, r - 10), c];
        default:
          return undefined;
      }
    })();
    if (to) {
      event.preventDefault();
      focus(to[0], to[1]);
      return;
    }
    const column = columns[c - offset];
    const row = r > 0 ? rows[r - 1] : undefined;
    if (event.key === " " && row && checking) {
      event.preventDefault();
      toggle(props.rowKey(row));
      return;
    }
    if (event.key !== "Enter" && event.key !== "F2") return;
    event.preventDefault();
    if (r === 0) {
      if (column?.sortable) props.onSort?.(column.name, event.shiftKey);
      else if (c === 0 && checking) onCheck(everyChecked ? new Set() : new Set(all));
      return;
    }
    if (!row) return;
    if (column?.editable && onEdit && (column.control || props.cell?.(row, column) === undefined)) {
      setEditing(cellOf(row, column));
      return;
    }
    if (event.key === "Enter") props.onSelect?.(row);
  };

  const cellProps = (r: number, c: number) => ({
    "data-cell": `${r}:${c}`,
    tabIndex: at.r === r && at.c === c ? 0 : -1,
    onFocus: () => {
      if (at.r !== r || at.c !== c) setActive({ r, c });
    },
  });

  return (
    <div
      className={`scroll-pt-12 overflow-auto rounded-panel border border-line bg-surface ${
        props.fill ? "min-h-0 flex-1" : "max-h-[70vh]"
      }`}
    >
      <table
        ref={table}
        // biome-ignore lint/a11y/noNoninteractiveElementToInteractiveRole: a table navigated cell by cell is a grid (WAI-ARIA grid pattern)
        role="grid"
        aria-label={props.label}
        aria-rowcount={rows.length + (filterable ? 2 : 1)}
        aria-multiselectable={checking || undefined}
        className="w-full border-separate border-spacing-0 text-left"
        onKeyDown={onKeyDown}
      >
        <thead className="sticky top-0 layer-sticky">
          <tr>
            {checking ? (
              <th scope="col" className={`${head} sticky left-0 w-8 py-1`} {...cellProps(0, 0)}>
                <SelectAll
                  tabIndex={-1}
                  label="Select every row on this page"
                  // Centred on the line, not set on its baseline: the heading row is as tall as its words, not as a box standing on their baseline.
                  className="align-middle"
                  checked={selectionState(all.filter((key) => checked.has(key)).length, all.length)}
                  onChange={(every) => onCheck(every ? new Set(all) : new Set())}
                />
              </th>
            ) : null}
            {columns.map((column, index) => {
              const place = sorts.findIndex((one) => one.column === column.name);
              const sorted = place >= 0 ? sorts[place] : undefined;
              const pinned =
                lockFirst && index === 0 ? `sticky ${checking ? "left-8" : "left-0"}` : "";
              return (
                <th
                  key={column.name}
                  scope="col"
                  aria-sort={sorted ? (sorted.descending ? "descending" : "ascending") : undefined}
                  className={`${head} py-1 whitespace-nowrap ${pinned} ${
                    NUMERIC.has(column.type) ? "text-right" : ""
                  } ${column.sortable && props.onSort ? "cursor-pointer hover:text-ink" : ""}`}
                  onClick={(event) =>
                    column.sortable && props.onSort?.(column.name, event.shiftKey)
                  }
                  {...cellProps(0, index + offset)}
                >
                  <TermText>{column.label ?? column.name}</TermText>
                  <About column={column} />
                  {sorted ? (
                    <span aria-hidden="true" className="ml-1 inline-flex align-middle text-action">
                      {sorted.descending ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
                      {sorts.length > 1 ? <span className="text-meta">{place + 1}</span> : null}
                    </span>
                  ) : null}
                </th>
              );
            })}
          </tr>
          {filterable ? (
            <tr>
              {checking ? <td className={`${head} sticky left-0 pb-0.5`} /> : null}
              {columns.map((column, index) => (
                <td
                  key={column.name}
                  className={`${head} pb-0.5 font-normal ${lockFirst && index === 0 ? `sticky ${checking ? "left-8" : "left-0"}` : ""}`}
                >
                  {column.filterable ? (
                    <FilterBox
                      column={column}
                      value={filters?.[column.name] ?? ""}
                      invalid={props.filterErrors?.[column.name] !== undefined}
                      onFilter={onFilter}
                      height="h-6"
                      keepKeys
                    />
                  ) : null}
                </td>
              ))}
            </tr>
          ) : null}
        </thead>
        <tbody>
          {rows.length === 0 ? (
            <tr>
              <td colSpan={width} className="px-3 py-6 text-ink-muted">
                {props.empty}
              </td>
            </tr>
          ) : (
            rows.map((row, rowIndex) => {
              const r = rowIndex + 1;
              const key = props.rowKey(row);
              const chosen = props.selectedKey === key;
              const ticked = checking && checked.has(key);
              const ground = chosen ? "bg-selected" : ticked ? "bg-action-soft/40" : "bg-surface";
              return (
                <tr
                  key={key}
                  // The heading row, and the filter row when it is drawn, come first in `aria-rowcount`.
                  aria-rowindex={rowIndex + (filterable ? 3 : 2)}
                  aria-selected={checking ? ticked : chosen}
                  className={`${ground} hover:bg-sunken/60`}
                  onClick={(event) => {
                    if ((event.target as HTMLElement).closest("button, input, a, select, textarea"))
                      return;
                    props.onSelect?.(row);
                  }}
                >
                  {checking ? (
                    <td
                      className={`sticky left-0 w-8 border-line border-b px-3 ${pad} ${ground}`}
                      {...cellProps(r, 0)}
                    >
                      <input
                        type="checkbox"
                        tabIndex={-1}
                        aria-label={`Select row ${key}`}
                        className="size-4 accent-(--vx-action)"
                        checked={ticked}
                        onChange={() => toggle(key)}
                      />
                    </td>
                  ) : null}
                  {columns.map((column, index) => {
                    const c = index + offset;
                    const value = row[column.name];
                    const custom = props.cell?.(row, column);
                    const shown =
                      custom !== undefined ? (
                        custom
                      ) : value === null || value === undefined ? (
                        <span className="text-ink-subtle">empty</span>
                      ) : column.type === "timestamp" && typeof value === "string" ? (
                        <span title={utcOf(value)}>{showValue(column.type, value)}</span>
                      ) : (
                        showValue(column.type, value)
                      );
                    const here = cellOf(row, column);
                    return (
                      <td
                        key={column.name}
                        className={`max-w-80 truncate border-line border-b px-3 align-middle ${pad} ${
                          NUMERIC.has(column.type) ? "text-right tabular-nums" : ""
                        } ${lockFirst && index === 0 ? `sticky ${checking ? "left-8" : "left-0"} ${ground}` : ""}`}
                        onDoubleClick={() => {
                          if (
                            column.editable &&
                            onEdit &&
                            (column.control || custom === undefined)
                          ) {
                            setActive({ r, c });
                            setEditing(here);
                          }
                        }}
                        {...cellProps(r, c)}
                      >
                        {column.editable && onEdit && (column.control || custom === undefined) ? (
                          <EditableCell
                            row={row}
                            column={column}
                            shown={shown}
                            onEdit={onEdit}
                            {...(props.editor ? { editor: props.editor } : {})}
                            editing={editing === here}
                            onEnd={(back) => {
                              if (open.current !== here) return;
                              setEditing(undefined);
                              if (back) focusBack(key, column.name, { r, c });
                            }}
                            onGone={(typed) => {
                              // Not when the whole grid goes, which asks for itself.
                              queueMicrotask(() => {
                                if (!alive.current) return;
                                if (open.current === here) {
                                  setEditing(undefined);
                                  focusBack(key, column.name, { r, c });
                                }
                                if (typed !== undefined)
                                  shownNow.current.props.onEditLost?.(column.name, typed);
                              });
                            }}
                          />
                        ) : (
                          shown
                        )}
                      </td>
                    );
                  })}
                </tr>
              );
            })
          )}
        </tbody>
      </table>
    </div>
  );
}

/** Rows and columns of data, with sorting, a filter under each heading and editing in place. */
export function Grid<Row extends Record<string, unknown>>(props: GridProps<Row>) {
  return props.navigation === "grid" ? <NavigableGrid {...props} /> : <PlainGrid {...props} />;
}

/** The grid tenant apps have had: each value to change is a button of its own. */
function PlainGrid<Row extends Record<string, unknown>>(props: GridProps<Row>) {
  const { columns, rows, filters, onFilter, onEdit } = props;
  // This grid sorts by one column: of several, the first.
  const sort = sortsOf(props.sort)[0];
  const filterable = onFilter !== undefined && columns.some((column) => column.filterable);
  const choosing = props.onSelect !== undefined;
  const group = useId();
  const width = columns.length + (props.rowActions ? 1 : 0) + (choosing ? 1 : 0);
  const head = "border-b border-line bg-sunken/50 px-3 text-body-sm font-medium text-ink-muted";

  return (
    <div className="overflow-x-auto rounded-panel border border-line bg-surface">
      <table className="w-full border-collapse text-left" aria-label={props.label}>
        <thead>
          <tr>
            {choosing ? <th className={`${head} w-8 py-1`} /> : null}
            {columns.map((column) => {
              const sorted = sort?.column === column.name ? sort : undefined;
              const end = NUMERIC.has(column.type) ? "text-right" : "";
              return (
                <th
                  key={column.name}
                  scope="col"
                  aria-sort={sorted ? (sorted.descending ? "descending" : "ascending") : undefined}
                  className={`${head} py-1 whitespace-nowrap ${end}`}
                >
                  {column.sortable && props.onSort ? (
                    <button
                      type="button"
                      className="inline-flex items-center gap-1 font-medium text-inherit hover:text-ink"
                      onClick={(event) => props.onSort?.(column.name, event.shiftKey)}
                    >
                      {column.label ?? column.name}
                      <span
                        aria-hidden="true"
                        className={`inline-flex ${sorted ? "text-action" : "opacity-0"}`}
                      >
                        {sorted?.descending ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
                      </span>
                    </button>
                  ) : (
                    <TermText>{column.label ?? column.name}</TermText>
                  )}
                  <About column={column} term={Boolean(column.sortable && props.onSort)} />
                </th>
              );
            })}
            {props.rowActions ? <th className={`${head} py-1`} /> : null}
          </tr>
          {filterable ? (
            <tr>
              {choosing ? <th className={`${head} pb-2`} /> : null}
              {columns.map((column) => (
                <th key={column.name} className={`${head} pb-2 font-normal`}>
                  {column.filterable ? (
                    <FilterBox
                      column={column}
                      value={filters?.[column.name] ?? ""}
                      invalid={props.filterErrors?.[column.name] !== undefined}
                      onFilter={onFilter}
                      height="h-7"
                    />
                  ) : null}
                </th>
              ))}
              {props.rowActions ? <th className={`${head} pb-2`} /> : null}
            </tr>
          ) : null}
        </thead>
        <tbody>
          {rows.length === 0 ? (
            <tr>
              <td colSpan={width} className="px-3 py-6 text-ink-muted">
                {props.empty}
              </td>
            </tr>
          ) : (
            rows.map((row) => {
              const key = props.rowKey(row);
              const chosen = choosing && props.selectedKey === key;
              return (
                <tr
                  key={key}
                  aria-selected={choosing ? chosen : undefined}
                  className={`border-b border-line last:border-b-0 ${chosen ? "bg-action-soft/50" : ""} ${
                    choosing ? "cursor-pointer" : ""
                  }`}
                  onClick={(event) => {
                    // A press on something in the row that does its own thing is not a choice of the row.
                    if (
                      (event.target as HTMLElement).closest("button, input, a, select, textarea")
                    ) {
                      return;
                    }
                    props.onSelect?.(row);
                  }}
                >
                  {choosing ? (
                    <td className="w-8 px-3 py-1.5 align-middle">
                      <input
                        type="radio"
                        name={group}
                        aria-label="Select this row"
                        checked={chosen}
                        onChange={() => props.onSelect?.(row)}
                      />
                    </td>
                  ) : null}
                  {columns.map((column) => {
                    const value = row[column.name];
                    const custom = props.cell?.(row, column);
                    const shown =
                      custom !== undefined ? (
                        custom
                      ) : value === null || value === undefined ? (
                        <span className="text-ink-subtle">empty</span>
                      ) : column.type === "timestamp" && typeof value === "string" ? (
                        <span title={utcOf(value)}>{showValue(column.type, value)}</span>
                      ) : (
                        showValue(column.type, value)
                      );
                    return (
                      <td
                        key={column.name}
                        className={`max-w-80 truncate px-3 py-1.5 align-middle ${
                          NUMERIC.has(column.type) ? "text-right tabular-nums" : ""
                        }`}
                      >
                        {column.editable && onEdit && custom === undefined ? (
                          <EditableCell row={row} column={column} shown={shown} onEdit={onEdit} />
                        ) : (
                          shown
                        )}
                      </td>
                    );
                  })}
                  {props.rowActions ? (
                    <td className="px-3 py-1.5 text-right align-middle whitespace-nowrap">
                      {props.rowActions(row)}
                    </td>
                  ) : null}
                </tr>
              );
            })
          )}
        </tbody>
      </table>
    </div>
  );
}
