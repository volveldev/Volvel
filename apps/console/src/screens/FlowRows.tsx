import { checkExpression, type ScopeKind, type ScopeType } from "@volvel/manifest";
import { Button, IconButton, MoveButtons, TextField, useFlip, useKeys } from "@volvel/ui";
import { Plus, X } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { describeType, valueAtPath } from "../kit/celScope.ts";
import { CelField } from "./CelField.tsx";
import { useFlowScope } from "./FlowScope.tsx";

/**
 * Rows of a name and an expression, the one list a step's panel draws wherever it names values:
 * the fields an approver is shown, the values a Set step works out, the headers an Answer sends
 * (POLISH-002, POLISH-013). Each row is a labelled group with its name, its moves, its removal
 * and its expression; Add puts the cursor in the new row's name, and Remove in the row that took
 * its place.
 */

export interface NamedRow {
  name: string;
  /** A CEL expression; empty while the row is new. */
  value: string;
}

/** What draws a row's name, when it is not a plain box. */
export interface NameInput {
  name: string;
  label: string;
  value: string;
  error: string | undefined;
  onChange: (value: string) => void;
}

export function NamedRows({
  rows,
  onChange,
  listLabel,
  itemWord,
  addLabel,
  max,
  fewest = 0,
  nameLabel = "Name",
  namePrefix = "name",
  nameProblem,
  normalise,
  nameInput,
  fresh,
  expressionOf,
  meta,
  below,
  empty,
  unfinished,
  actions,
  notes,
}: {
  rows: readonly NamedRow[];
  onChange: (rows: NamedRow[]) => void;
  /** What the list is called to a screen reader: "Values", "Headers". */
  listLabel: string;
  /** One row, in a word: "value", "header", "field". */
  itemWord: string;
  /** The Add button's words. */
  addLabel: string;
  /** The most rows a step takes. */
  max: number;
  /** The fewest rows the list keeps: the last one cannot be removed below this. */
  fewest?: number;
  nameLabel?: string;
  /** The start of each name box's `name`: `name-0`, `label-0`. */
  namePrefix?: string;
  /** Why a row's name cannot be used, or nothing. */
  nameProblem: (rows: readonly NamedRow[], at: number) => string | undefined;
  /** What a typed name becomes, as it is typed. */
  normalise?: (typed: string) => string;
  /** The name's control, when it is not a text box (a header's list of names). */
  nameInput?: (props: NameInput) => ReactNode;
  /** The row Add puts at the end. */
  fresh: (rows: readonly NamedRow[]) => NamedRow;
  /** Where the row's expression sits in its step (`values/total`), and what it must give. */
  expressionOf: (
    row: NamedRow,
    at: number,
  ) => {
    field: string;
    expect?: ScopeKind | undefined;
    label?: string;
    placeholder?: string;
    /** Whether what it gives is worked out against the run under it. */
    preview?: boolean;
  };
  /** Beside the expression's label: what it gives. */
  meta?: (row: NamedRow, at: number) => ReactNode;
  /** Under the row's expression. */
  below?: (row: NamedRow, at: number) => ReactNode;
  /** Said when there are no rows. */
  empty: ReactNode;
  /** Said under a row whose expression is empty. */
  unfinished: string;
  /** More buttons beside Add. */
  actions?: ReactNode;
  /** Under the list. */
  notes?: ReactNode;
}) {
  const keys = useKeys(rows.length);
  const flip = useFlip<HTMLUListElement>(keys.keys.join(" "));
  const box = useRef<HTMLDivElement>(null);
  // Where the cursor goes once the rows are drawn after an Add or a Remove.
  const [focusAt, setFocusAt] = useState<{ at: number; turn: number }>();
  useEffect(() => {
    if (!focusAt) return;
    // Each row's name box: the first input a person types in, not a hidden one a list keeps.
    const rowsNow = box.current?.querySelectorAll<HTMLElement>("[data-row-name]");
    const row = rowsNow?.[Math.min(focusAt.at, (rowsNow?.length ?? 0) - 1)];
    const target = row?.querySelector<HTMLElement>(
      "input:not([type=hidden]):not([aria-hidden=true])",
    );
    if (target) {
      target.focus();
      if (target instanceof HTMLInputElement) target.select();
    } else box.current?.querySelector<HTMLElement>("[data-row-add]")?.focus();
  }, [focusAt]);
  const put = (at: number, change: Partial<NamedRow>) =>
    onChange(rows.map((row, index) => (index === at ? { ...row, ...change } : row)));
  const full = rows.length >= max;
  const word = (row: NamedRow, at: number) => row.name || `${itemWord} ${at + 1}`;
  return (
    <div ref={box} className="flex min-w-0 flex-col gap-2">
      {rows.length === 0 ? (
        <div className="m-0 text-meta text-ink-muted">{empty}</div>
      ) : (
        <ul ref={flip} aria-label={listLabel} className="m-0 flex list-none flex-col gap-2 p-0">
          {rows.map((row, at) => {
            const key = keys.keys[at] as string;
            const value = expressionOf(row, at);
            const problem = nameProblem(rows, at);
            const nameProps: NameInput = {
              name: `${namePrefix}-${at}`,
              label: nameLabel,
              value: row.name,
              error: problem,
              onChange: (typed) => put(at, { name: normalise ? normalise(typed) : typed }),
            };
            return (
              <li key={key} data-flip-key={key} className="min-w-0">
                <fieldset className="m-0 flex min-w-0 flex-col gap-2 rounded-control border border-line p-2">
                  <legend className="sr-only">{`${capital(itemWord)} ${at + 1}${row.name ? `, ${row.name}` : ""}`}</legend>
                  <div className="flex min-w-0 items-start gap-1">
                    <div data-row-name="" className="min-w-0 flex-1">
                      {nameInput ? (
                        nameInput(nameProps)
                      ) : (
                        <TextField
                          name={nameProps.name}
                          label={nameLabel}
                          labelHidden
                          value={row.name}
                          error={problem}
                          onChange={nameProps.onChange}
                        />
                      )}
                    </div>
                    <MoveButtons
                      label={word(row, at)}
                      at={at}
                      count={rows.length}
                      onMove={(by) => {
                        keys.move(at, at + by);
                        const next = [...rows];
                        const [taken] = next.splice(at, 1);
                        next.splice(at + by, 0, taken as NamedRow);
                        onChange(next);
                      }}
                    />
                    <IconButton
                      size="small"
                      label={`Remove ${word(row, at)}`}
                      disabled={rows.length <= fewest}
                      onClick={() => {
                        keys.remove(at);
                        onChange(rows.filter((_, index) => index !== at));
                        setFocusAt({ at, turn: Date.now() });
                      }}
                    >
                      <X aria-hidden="true" size={14} />
                    </IconButton>
                  </div>
                  <CelField
                    name={`value-${at}`}
                    field={value.field}
                    label={value.label ?? "Value"}
                    expect={value.expect}
                    required
                    preview={value.preview ?? true}
                    meta={meta?.(row, at)}
                    value={row.value}
                    placeholder={value.placeholder ?? "Select what it gives"}
                    onChange={(next) => put(at, { value: next })}
                  />
                  {row.value.trim() === "" ? (
                    <p className="m-0 text-meta text-attention">{unfinished}</p>
                  ) : null}
                  {below?.(row, at)}
                </fieldset>
              </li>
            );
          })}
        </ul>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          data-row-add=""
          size="small"
          disabled={full}
          onClick={() => {
            onChange([...rows, fresh(rows)]);
            setFocusAt({ at: rows.length, turn: Date.now() });
          }}
        >
          <Plus aria-hidden="true" size={14} /> {addLabel}
        </Button>
        {actions}
      </div>
      {full ? (
        <p className="m-0 text-meta text-ink-muted">
          A step takes {max} {itemWord}s at most.
        </p>
      ) : null}
      {notes}
    </div>
  );
}

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** A row, with the name to store it under while the one typed cannot be. */
interface KeptRow extends NamedRow {
  kept?: string | undefined;
}

/**
 * The name each row is stored under. A map cannot hold a row with no name, or a second row with the
 * same one: such a row keeps the name it had before it was typed over, or that name with a number
 * when another row has taken it, so its value is never lost.
 */
function storedNames(rows: readonly KeptRow[]): string[] {
  const own = rows.map(
    (row, at) =>
      row.name.trim() !== "" && !rows.some((one, other) => other < at && one.name === row.name),
  );
  const used = new Set(rows.filter((_, at) => own[at]).map((row) => row.name));
  return rows.map((row, at) => {
    if (own[at]) return row.name;
    const base = row.kept || "value";
    let name = base;
    for (let n = 2; used.has(name); n++) name = `${base}_${n}`;
    used.add(name);
    return name;
  });
}

/**
 * A name's row list from a stored map, and back: held as rows while edited, so that a name typed
 * on the way to another is not a value lost. Every row is stored, one with a refused name too: its
 * reason is drawn at the row, and a reload shows the row again (#934). The last of what it gives is
 * the name each row is stored under, which differs from the one typed only where a map cannot hold
 * that.
 */
export function useMapRows(
  values: Record<string, string>,
  onChange: (values: Record<string, string>) => void,
): [NamedRow[], (rows: NamedRow[]) => void, string[]] {
  const toRows = (map: Record<string, string>): KeptRow[] =>
    Object.entries(map).map(([name, value]) => ({ name, value, kept: name }));
  const toMap = (list: readonly KeptRow[]) => {
    const names = storedNames(list);
    return Object.fromEntries(list.map((row, at) => [names[at] as string, row.value] as const));
  };
  const [rows, setRows] = useState<KeptRow[]>(() => toRows(values));
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a change of the stored values is news
  useEffect(() => {
    // Values changed from outside, by undo, are the rows shown.
    if (JSON.stringify(Object.entries(values)) !== JSON.stringify(Object.entries(toMap(rows))))
      setRows(toRows(values));
  }, [values]);
  return [
    rows,
    (next: KeptRow[]) => {
      const names = storedNames(next);
      const typed = next.filter((row, at) => row.name !== rows[at]?.name);
      const renaming = next.length === rows.length && typed.length === 1 ? typed[0] : undefined;
      // The row being renamed keeps the name it had before the typing, not a part of a word.
      setRows(next.map((row, at) => (row === renaming ? row : { ...row, kept: names[at] })));
      onChange(toMap(next));
    },
    storedNames(rows),
  ];
}

/** What an expression gives, in a word, for the tag beside it: "number", "text", "list of 3". */
export function resultWords(type: ScopeType | undefined, sample?: unknown): string {
  if (Array.isArray(sample)) return `list of ${sample.length}`;
  if (!type || type.kind === "any") return "unknown";
  if (type.kind === "object") return "object";
  if (type.kind === "list") {
    const item = type.item.kind === "object" ? "objects" : describeType(type.item);
    return item === "any value" ? "list" : `list of ${item}`;
  }
  return describeType(type);
}

/** The type an expression gives at a field of the chosen step, when it is known. */
export function useResultType(value: string, field: string): ScopeType | undefined {
  const { scope } = useFlowScope(field);
  return useMemo(() => {
    if (!scope || value.trim() === "") return undefined;
    try {
      return checkExpression(value, scope).type;
    } catch {
      return undefined;
    }
  }, [scope, value]);
}

/** The tag beside a row's expression: what it gives, from its type, and a list's length from the sample. */
export function ResultTag({ value, field }: { value: string; field: string }) {
  const type = useResultType(value, field);
  const { shared } = useFlowScope(field);
  if (value.trim() === "") return null;
  const sample = valueAtPath(value, shared?.samples);
  return <TypeTag>{resultWords(type, sample)}</TypeTag>;
}

/** A type in a small box, as the script's inputs draw theirs. */
export function TypeTag({ children }: { children: ReactNode }) {
  return (
    <span className="rounded-inner border border-line px-1 font-mono text-meta text-ink-muted">
      {children}
    </span>
  );
}
