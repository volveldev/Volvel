/**
 * A model's Columns tab (#682, board 11): everything about a column on its row. Its type, from the
 * SQL (and the table it points to, in the type's menu); what it holds, edited in the cell; Shown
 * as, one radio across the rows; Look up fast, a checkbox that makes a single-column index (the
 * key's columns always are); its column-shaped tests, the same list the Tests tab shows; and
 * whether a rule of Access uses it. A phone has a card for each column.
 *
 * `useColumnsTab` gives the tab's end ("4 of 5 described") and its content, as `useTestsTab` does.
 */
import { iconClassesOf, Menu, Panel, Popover, SelectField } from "@volvel/ui";
import { Check, ChevronDown, CircleDashed, CircleDot, KeyRound, Lock, Plus, X } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import {
  drawnWidths,
  headingMinimum,
  MAX_COLUMN,
  MIN_COLUMN,
  naturalWidth,
  ResetWidths,
  ResizeHandle,
  useKeptWidths,
  usePinnedResize,
} from "../kit/columnWidths.tsx";
import { counted } from "../kit/format.ts";
import { Code } from "../kit/status.tsx";
import type { Policy } from "../screens/RowRules.tsx";
import { WritesKeys } from "./ModelEditors.tsx";
import {
  type LastTests,
  newTest,
  onAColumn,
  type PreviewSample,
  TestEditor,
  type TryOn,
} from "./ModelTests.tsx";
import type { ModelBody, ModelChange, ModelIssue, ModelTest } from "./model.ts";
import { PLATFORM_COLUMNS, testText } from "./model.ts";
import {
  heldAlready,
  TEST_KINDS,
  type TestTarget,
  type TypedColumn,
  testKey,
  testKindLabel,
  testMisfit,
} from "./testWords.tsx";

/** What a description cell says while it is empty. */
export const DESCRIBE_PLACEHOLDER = "Say what one row of it holds";

/** The default of `display`, said once, in the Shown as heading's tooltip (F2). */
export const DISPLAY_DEFAULT =
  "Left as the default, a row is shown by its name, else its title, else its first text column.";

/** The keys the Columns tab writes, as the file has them (decision 5). */
export const COLUMNS_KEYS = ["columns", "display", "indexes", "tests"] as const;

/** Types a row may be shown as (F12): text, or a type not known yet, which the check settles. */
const TEXT_LIKE = new Set(["text", "enum", "unknown"]);
export const textLike = (type: string | undefined) => type === undefined || TEXT_LIKE.has(type);

/** Most distinct values a column may show in the preview for "One of" to be offered. */
const FEW_VALUES = 12;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A column of the derived table as it is deployed, as `…/queries/schema` gives it. */
export interface BuiltColumn {
  name: string;
  type: string;
}

/** The column a column-shaped test is on. */
export const testColumn = (test: ModelTest): string | undefined =>
  !onAColumn(test)
    ? undefined
    : test.type === "unique"
      ? test.columns[0]
      : (test as { column: string }).column;

/** The preview's values of a column, distinct. */
function sampleOf(sample: PreviewSample | undefined, column: string): unknown[] | undefined {
  const at = sample?.columns.findIndex((one) => one.name === column) ?? -1;
  if (!sample || at < 0) return undefined;
  return sample.rows.map((row) => row[at]).filter((one) => one !== null && one !== undefined);
}

/**
 * A column's type, said as the table will have it. The preview says a type from the values it saw
 * ("number", "text"); the derived table as deployed says what the database made of it ("integer",
 * "uuid"), and a preview's text whose values are all IDs is a uuid.
 */
export function refinedType(
  type: string | undefined,
  built: string | undefined,
  values: readonly unknown[] | undefined,
): string | undefined {
  const deployed = built === "reference" ? "uuid" : built;
  if (type === undefined || type === "unknown") return deployed ?? type;
  if (type === "number" && (deployed === "integer" || deployed === "number")) return deployed;
  if (type === "text" && (deployed === "uuid" || deployed === "enum")) return deployed;
  if (
    type === "text" &&
    values &&
    values.length > 0 &&
    values.every((one) => typeof one === "string" && UUID.test(one))
  )
    return "uuid";
  return type;
}

/** The columns a model's rules compare, by their first step: `clinic` for `clinic.manager`. */
export function ruleColumns(policy: Policy | undefined): Map<string, number> {
  const uses = new Map<string, number>();
  const add = (column: string) => {
    const first = column.split(".")[0] ?? column;
    uses.set(first, (uses.get(first) ?? 0) + 1);
  };
  if (policy?.type === "owner") add(policy.column);
  if (policy?.type === "rules") {
    for (const rule of policy.rules) {
      const when = rule.when as { column?: string };
      if (typeof when.column === "string") add(when.column);
    }
  }
  return uses;
}

/** The kinds of test `+ Test` offers on a column: only what fits it (F12). */
export function kindsFor(
  column: TypedColumn,
  tests: readonly ModelTest[],
  values: readonly unknown[] | undefined,
): ModelTest["type"][] {
  // A kind the column holds already is left out: it holds one of each (#719).
  const has = (type: ModelTest["type"]) => heldAlready(type, column.name, tests);
  const kinds: ModelTest["type"][] = [];
  if (!has("not_null")) kinds.push("not_null");
  if (!has("unique") && !testMisfit("unique", column)) kinds.push("unique");
  const distinct = values ? new Set(values.map(String)).size : 0;
  if (
    !has("accepted_values") &&
    textLike(column.type) &&
    (values === undefined || distinct <= FEW_VALUES)
  )
    kinds.push("accepted_values");
  // The columns the Tests tab offers a "Points to" on: a text or a number points to a table's
  // unique column or key of its type, as a uuid points to an `id` (#715).
  if (!has("references") && !testMisfit("references", column)) kinds.push("references");
  return kinds;
}

/** "One of 3", "Points to clinics": a test's chip. */
function chipWords(test: ModelTest): string {
  if (test.type === "accepted_values") return `One of ${test.values.length}`;
  if (test.type === "references" && test.table) return `Points to ${test.table}`;
  return testKindLabel(test.type);
}

/** How a column's test last went, on its chip (F14). */
function ChipIcon({ state }: { state: "passed" | "failed" | "none" }) {
  return state === "passed" ? (
    <Check aria-hidden="true" size={14} className="text-success" />
  ) : state === "failed" ? (
    <X aria-hidden="true" size={14} className="text-danger" />
  ) : (
    <CircleDashed aria-hidden="true" size={14} className="text-ink-subtle" />
  );
}

/** A chip's icon and words: "✓ One of 3". */
function ChipWords({ state, words }: { state: "passed" | "failed" | "none"; words: string }) {
  return (
    <>
      <ChipIcon state={state} />
      {words}
    </>
  );
}

/** The narrowest the tab may be for its table: narrower, each column is a card. */
const TABLE_FROM = 600;
/** The widths of Column, Type, What it holds, Shown as, Look up fast, Tests and Access. */
const WIDE_COLUMNS = ["w-[15%]", "w-[8%]", "", "w-[7%]", "w-[8%]", "w-[17%]", "w-[7%]"];
const NARROW_COLUMNS = ["w-[18%]", "w-[11%]", "", "w-[8%]", "w-[9%]", "w-[17%]", "w-[10%]"];
/** The table's headings, in order, with the keys their widths are kept under. */
const HEADINGS = [
  { key: "column", name: "Column" },
  { key: "type", name: "Type" },
  { key: "holds", name: "What it holds" },
  { key: "shown", name: "Shown as" },
  { key: "lookup", name: "Look up fast" },
  { key: "tests", name: "Tests" },
  { key: "access", name: "Access" },
] as const;

/** An element's width, kept as it changes; nothing until it is measured. */
function useWidthOf(element: HTMLElement | null): number | undefined {
  const [width, setWidth] = useState<number>();
  useEffect(() => {
    if (!element || typeof ResizeObserver !== "function") return;
    // Nothing laid out (hidden, or a test document) is not measured: the table is drawn.
    const read = () => {
      const now = element.getBoundingClientRect().width;
      setWidth(now > 0 ? now : undefined);
    };
    read();
    const watch = new ResizeObserver(read);
    watch.observe(element);
    return () => watch.disconnect();
  }, [element]);
  return width;
}

/** A cell the draft changed: a small dot, said to a screen reader. */
function Changed({ on }: { on: boolean }) {
  return on ? (
    <span
      data-changed=""
      title="Changed in the draft"
      className="ms-1 inline-block size-1.5 shrink-0 rounded-full bg-action align-middle"
    >
      <span className="sr-only">Changed in the draft</span>
    </span>
  ) : null;
}

/**
 * What a column holds, edited in its cell: Enter or leaving it keeps the words in the draft, Esc
 * puts them back. Shown, it is cut at two lines, with the whole in its tooltip.
 */
function DescriptionCell({
  name,
  value,
  readOnly,
  onSave,
}: {
  name: string;
  value: string;
  readOnly: boolean;
  onSave: (text: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(value);
  const cancelled = useRef(false);
  const shown = useRef<HTMLButtonElement>(null);
  const backTo = useRef(false);
  useEffect(() => {
    if (!editing && backTo.current) {
      backTo.current = false;
      shown.current?.focus();
    }
  }, [editing]);
  if (readOnly) {
    return value ? (
      <span title={value} className="line-clamp-2 [overflow-wrap:anywhere]">
        {value}
      </span>
    ) : (
      <span className="text-ink-subtle">Not described</span>
    );
  }
  if (editing) {
    const done = (keep: boolean, refocus: boolean) => {
      backTo.current = refocus;
      cancelled.current = !keep;
      if (keep && text.trim() !== value) onSave(text.trim());
      setEditing(false);
    };
    return (
      <input
        // biome-ignore lint/a11y/noAutofocus: opened by the person, to type in at once
        autoFocus
        aria-label={`What ${name} holds`}
        data-describe={name}
        placeholder={DESCRIBE_PLACEHOLDER}
        maxLength={500}
        value={text}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            done(true, true);
          } else if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            done(false, true);
          }
        }}
        onBlur={() => {
          if (!cancelled.current) done(true, false);
          cancelled.current = false;
        }}
        className="h-8 w-full min-w-0 rounded-control border border-action bg-surface px-2 text-body-sm text-ink outline-none ring-1 ring-action/40"
      />
    );
  }
  return (
    <button
      ref={shown}
      type="button"
      data-describe={name}
      aria-label={
        value ? `${value} (what ${name} holds; change it)` : `${DESCRIBE_PLACEHOLDER}: ${name}`
      }
      title={value || undefined}
      onClick={() => {
        setText(value);
        cancelled.current = false;
        setEditing(true);
      }}
      className="-mx-2 block min-h-8 w-[calc(100%+1rem)] cursor-text rounded-control border border-transparent bg-transparent px-2 py-1 text-start text-body-sm text-ink hover:border-line-control"
    >
      <span className="line-clamp-2 [overflow-wrap:anywhere]">
        {value || <span className="text-ink-subtle">{DESCRIBE_PLACEHOLDER}</span>}
      </span>
    </button>
  );
}

/** The type cell: read-only, from the SQL; a uuid's menu sets the table it points to. */
function TypeCell({
  name,
  type,
  references,
  tables,
  readOnly,
  onReferences,
}: {
  name: string;
  type: string | undefined;
  references: string | undefined;
  tables: readonly string[];
  readOnly: boolean;
  onReferences: (table: string | undefined) => void;
}) {
  const said = type && type !== "unknown" ? type : "—";
  if (readOnly || (type !== "uuid" && !references)) {
    return (
      <span
        className="text-meta text-ink-muted"
        title={said === "—" ? "Preview the SQL to see its type" : undefined}
      >
        {said}
      </span>
    );
  }
  return (
    <Popover
      title={`What ${name} points to`}
      trigger={
        <button /* button-look: its words are underlined, as a link's, in the span inside it */
          type="button"
          aria-label={`${name} is a ${said}${references ? ` of a row of ${references}` : ""}: change what it points to`}
          className="inline-flex flex-col items-start rounded-control border-0 bg-transparent p-0 text-start text-meta text-ink-muted hover:text-ink"
        >
          <span className="inline-flex items-center gap-0.5">
            <span className="underline decoration-dotted underline-offset-2">{said}</span>
            <ChevronDown aria-hidden="true" size={14} />
          </span>
        </button>
      }
    >
      <div className="flex w-64 flex-col gap-2">
        <SelectField
          name={`references-${name}`}
          label="Holds the ID of a row of"
          value={references ?? ""}
          options={[
            { value: "", label: "No table" },
            ...tables.map((one) => ({ value: one, label: one })),
            ...(references && !tables.includes(references)
              ? [{ value: references, label: references }]
              : []),
          ]}
          onChange={(next) => onReferences(next || undefined)}
        />
        <p className="m-0 text-meta">
          Pickers and labels then show the row. When it is deleted, the column is emptied. A derived
          table cannot be pointed to.
        </p>
      </div>
    </Popover>
  );
}

/** What the Columns tab is given: the model, its columns, and what its tests need. */
export interface ColumnsTabProps {
  body: ModelBody;
  /** The model as deployed, to mark the cells a draft changed; nothing for one never deployed. */
  deployed: ModelBody | undefined;
  change: (next: ModelChange, label: string, key?: string) => void;
  readOnly: boolean;
  /** Where its columns come from: the SQL, a code model's output, an extract's source table. */
  kind: "sql" | "code" | "extract";
  /** Its columns, as the check or the preview give them; nothing while they are not known. */
  columns: readonly TypedColumn[] | undefined;
  /** Its derived table's columns as deployed, if it has one. */
  built: readonly BuiltColumn[] | undefined;
  /** A preview of the SQL as it is now has answered. */
  previewed: boolean;
  /** Why the last preview of this SQL failed. */
  previewFailed: string | undefined;
  /** The tables a uuid column may point to: not a derived table. */
  pointable: readonly string[];
  /** The tables and derived tables a "Points to" test may name. */
  testTables: readonly TestTarget[];
  sample: PreviewSample | undefined;
  tryOn: TryOn | undefined;
  mayTry: boolean;
  last: LastTests | undefined;
  reading: boolean;
  problems: readonly ModelIssue[];
  /** Opens the Access tab, from a column's `rule`. */
  onAccess: () => void;
}

/** One column as the tab draws it. */
interface Row extends TypedColumn {
  /** A column the file names that the SQL no longer gives. */
  gone?: boolean;
}

/** The Columns tab: its end on the strip ("4 of 5 described"), and its content. */
export function useColumnsTab(props: ColumnsTabProps): {
  end: ReactNode;
  described: { described: number; of: number } | undefined;
  content: ReactNode;
} {
  const {
    body,
    deployed,
    change,
    readOnly,
    kind,
    columns,
    built,
    previewed,
    previewFailed,
    pointable,
    sample,
    last,
    reading,
    problems,
    onAccess,
  } = props;
  // A table where the tab is wide enough for one, else a card for each column: by the tab's own
  // width, as the table browser and the rail take room beside it.
  const [area, setArea] = useState<HTMLElement | null>(null);
  const width = useWidthOf(area);
  const cards = width !== undefined && width < TABLE_FROM;
  const narrow = width !== undefined && width < 900;
  const [editing, setEditing] = useState<
    { column: string; at: number | "new"; test: ModelTest; key: number } | undefined
  >();
  const counter = useRef(0);
  const tests = body.tests ?? [];
  // The widths a person gives the columns, kept for them for every model's table (#735).
  const widths = useKeptWidths("model-columns");
  const tableRef = useRef<HTMLTableElement | null>(null);
  // Every column at the width it is drawn: pinned when one is resized (#861).
  const {
    live: dragged,
    resize,
    cancel,
  } = usePinnedResize(widths, () => {
    const out: Record<string, number> = {};
    const drawn = drawnWidths([...(tableRef.current?.querySelectorAll("thead th") ?? [])]);
    drawn.forEach((width, at) => {
      const key = HEADINGS[at]?.key;
      if (key && width > 0) out[key] = width;
    });
    return out;
  });
  const fitColumn = (at: number) => {
    const table = tableRef.current;
    const key = HEADINGS[at]?.key;
    if (!table || !key) return;
    const heading = table.querySelectorAll("thead th")[at];
    const cells = [...table.querySelectorAll(`tbody tr[data-column-row] > :nth-child(${at + 1})`)];
    resize(
      key,
      Math.max(heading ? headingMinimum(heading) : MIN_COLUMN, naturalWidth(cells, MAX_COLUMN)),
      true,
    );
  };
  // With a width set, the others keep what they had: their share of the tab, and the room
  // What it holds needs, so a widened column never squeezes another to nothing.
  // In pixels, every column, so the shares of a wider table do not grow and leave nothing.
  const anySet = dragged !== undefined || widths.any;
  const widthAt = (at: number): number | undefined => {
    const key = HEADINGS[at]?.key ?? "";
    const set = dragged?.[key] ?? widths.widths[key];
    if (set !== undefined || !anySet) return set;
    const share = Number(
      (narrow ? NARROW_COLUMNS : WIDE_COLUMNS)[at]?.match(/w-\[(\d+)%\]/)?.[1] ?? 0,
    );
    return Math.round(share > 0 ? Math.max(MIN_COLUMN, ((width ?? 900) * share) / 100) : 200);
  };
  const setTotal = anySet ? HEADINGS.reduce((sum, _, at) => sum + (widthAt(at) ?? 0), 0) : 0;
  // Every column has a width a person set: the table is as wide as they are, so a column narrowed
  // leaves room at the right end and moves no other edge (#861).
  const pinned = HEADINGS.every(({ key }) => (dragged?.[key] ?? widths.widths[key]) !== undefined);

  const fromBuilt = columns === undefined && built !== undefined && built.length > 0;
  const rows: Row[] = useMemo(() => {
    const own = (built ?? []).filter(
      (one) => !(PLATFORM_COLUMNS as readonly string[]).includes(one.name),
    );
    const base: readonly TypedColumn[] = columns ?? (fromBuilt ? own : []);
    const typed = base.map((one) => ({
      name: one.name,
      type: refinedType(
        one.type,
        own.find((b) => b.name === one.name)?.type,
        sampleOf(sample, one.name),
      ),
    }));
    if (columns === undefined && !fromBuilt) return typed;
    const names = new Set(typed.map((one) => one.name));
    const named = [
      ...Object.keys(body.columns ?? {}),
      ...(body.display ? [body.display] : []),
      ...(body.indexes ?? []).filter((one) => one.length === 1).map((one) => one[0] as string),
    ];
    const gone = named.filter((one, at) => !names.has(one) && named.indexOf(one) === at);
    return [...typed, ...gone.map((name) => ({ name, gone: true }))];
  }, [columns, built, fromBuilt, sample, body.columns, body.display, body.indexes]);

  const live = rows.filter((one) => !one.gone);
  const describedCount = live.filter(
    (one) => (body.columns?.[one.name]?.description ?? "").trim() !== "",
  ).length;
  const keyed = body.writeMode === "merge" || body.writeMode === "history";
  const key = new Set(keyed ? (body.mergeKey ?? []) : []);
  const indexes = body.indexes ?? [];
  const single = new Set(indexes.filter((one) => one.length === 1).map((one) => one[0]));
  const together = indexes.filter((one) => one.length > 1);
  const ruled = ruleColumns(body.rules as Policy | undefined);
  const results = new Map((last?.results ?? []).map((one) => [testKey(one.test), one]));
  const deployedTests = new Set((deployed?.tests ?? []).map(testKey));

  // What the draft changed, cell by cell.
  const was = deployed;
  const changedDescription = (name: string) =>
    was !== undefined &&
    (was.columns?.[name]?.description ?? "").trim() !==
      (body.columns?.[name]?.description ?? "").trim();
  const changedReferences = (name: string) =>
    was !== undefined &&
    (was.columns?.[name]?.references ?? "") !== (body.columns?.[name]?.references ?? "");
  const changedDisplay = (name: string) =>
    was !== undefined &&
    was.display !== body.display &&
    (was.display === name || body.display === name);
  const changedIndex = (name: string) =>
    was !== undefined &&
    (was.indexes ?? []).some((one) => one.length === 1 && one[0] === name) !== single.has(name);
  const testsOf = (name: string) =>
    tests.flatMap((test, at) => (testColumn(test) === name ? [{ test, at }] : []));
  const changedTests = (name: string) => {
    if (was === undefined) return false;
    const now = testsOf(name).map((one) => testKey(one.test));
    const then = (was.tests ?? []).filter((one) => testColumn(one) === name).map(testKey);
    return now.length !== then.length || now.some((one) => !then.includes(one));
  };

  const setNote = (name: string, note: { description?: string; references?: string }) => {
    const { [name]: _gone, ...rest } = body.columns ?? {};
    const kept = Object.fromEntries(Object.entries(note).filter(([, value]) => value));
    const next = Object.keys(kept).length > 0 ? { ...rest, [name]: kept } : rest;
    change({ columns: Object.keys(next).length > 0 ? next : undefined }, `the note on ${name}`);
  };
  const describe = (name: string, text: string) => {
    const { description: _was, ...note } = body.columns?.[name] ?? {};
    setNote(name, text ? { ...note, description: text } : note);
  };
  const point = (name: string, table: string | undefined) => {
    const { references: _was, ...note } = body.columns?.[name] ?? {};
    setNote(name, table ? { ...note, references: table } : note);
  };
  const show = (name: string | undefined) =>
    change({ display: name }, name ? `showing a row as ${name}` : "showing a row the default way");
  const lookUp = (name: string, on: boolean) => {
    const rest = indexes.filter((one) => !(one.length === 1 && one[0] === name));
    const next = on ? [...rest, [name]] : rest;
    change(
      { indexes: next.length > 0 ? next : undefined },
      on ? `looking rows up by ${name} fast` : `no longer looking rows up by ${name} fast`,
    );
  };
  const removeGone = (name: string) => {
    const { [name]: _gone, ...rest } = body.columns ?? {};
    const next = indexes.filter((one) => !(one.length === 1 && one[0] === name));
    change(
      {
        columns: Object.keys(rest).length > 0 ? rest : undefined,
        display: body.display === name ? undefined : body.display,
        indexes: next.length > 0 ? next : undefined,
      },
      `removing ${name}, which the SQL no longer gives`,
    );
  };
  const setTests = (next: ModelTest[], label: string) =>
    change({ tests: next.length > 0 ? next : undefined }, label);
  const open = (column: string, at: number | "new", test: ModelTest) => {
    counter.current += 1;
    setEditing({ column, at, test, key: counter.current });
  };

  const rowProblems = (name: string) =>
    problems.filter((one) => (one.field ?? "").startsWith(`/body/columns/${name}`));
  const otherProblems = problems.filter(
    (one) =>
      ["columns", "display", "indexes"].includes(
        (one.field ?? "").replace(/^\/body/, "").split("/")[1] ?? "",
      ) && !rows.some((row) => (one.field ?? "").startsWith(`/body/columns/${row.name}`)),
  );

  // ----- The cells, shared by the table and the cards. -----
  const typeCell = (row: Row) =>
    row.gone ? null : (
      <span className="inline-flex items-center">
        <TypeCell
          name={row.name}
          type={row.type}
          references={body.columns?.[row.name]?.references}
          tables={pointable}
          readOnly={readOnly}
          onReferences={(table) => point(row.name, table)}
        />
        <Changed on={changedReferences(row.name)} />
      </span>
    );
  // The column's name, and the table its IDs are rows of, which its type's menu sets.
  const nameCell = (row: Row) => {
    const references = row.gone ? undefined : body.columns?.[row.name]?.references;
    return (
      <span className="flex min-w-0 flex-col">
        <span
          className={`font-mono text-code [overflow-wrap:anywhere] ${row.gone ? "text-ink-muted line-through" : ""}`}
        >
          {row.name}
        </span>
        {references ? (
          <span className="text-meta text-ink-muted [overflow-wrap:anywhere]">
            → rows of <Code>{references}</Code>
          </span>
        ) : null}
      </span>
    );
  };
  const describeCell = (row: Row) =>
    row.gone ? (
      <span className="text-body-sm">
        <span className="text-ink-muted">
          {kind === "code"
            ? "Not in its output"
            : kind === "extract"
              ? "Not in its source table"
              : "Not in the SQL"}
        </span>
        {readOnly ? null : (
          <>
            {" · "}
            <button
              type="button"
              aria-label={`Remove ${row.name} from the file`}
              onClick={() => removeGone(row.name)}
              className="cursor-pointer border-0 bg-transparent p-0 text-action underline"
            >
              Remove
            </button>
          </>
        )}
      </span>
    ) : (
      <span className="flex min-w-0 items-start">
        <span className="min-w-0 flex-1">
          <DescriptionCell
            name={row.name}
            value={body.columns?.[row.name]?.description ?? ""}
            readOnly={readOnly}
            onSave={(text) => describe(row.name, text)}
          />
        </span>
        <Changed on={changedDescription(row.name)} />
      </span>
    );
  const shownAsCell = (row: Row) => {
    if (row.gone) return null;
    const on = body.display === row.name;
    const fits = textLike(row.type);
    if (readOnly) {
      return on ? (
        <CircleDot aria-label={`A row is shown as ${row.name}`} size={16} className="text-action" />
      ) : null;
    }
    return (
      <span className="inline-flex items-center" title={fits ? undefined : "not text"}>
        <input
          type="radio"
          name="model-display"
          value={row.name}
          checked={on}
          disabled={!fits}
          aria-label={fits ? `Show a row as ${row.name}` : `Show a row as ${row.name}: not text`}
          onChange={() => show(row.name)}
          className="size-4 accent-[var(--color-action)] disabled:opacity-40"
        />
        <Changed on={changedDisplay(row.name)} />
      </span>
    );
  };
  const lookUpCell = (row: Row) => {
    if (row.gone) return null;
    if (key.has(row.name)) {
      return (
        <span
          role="img"
          aria-label={`${row.name} is looked up fast: the key is always indexed`}
          title="The key is always indexed"
          className="inline-flex text-ink-muted"
        >
          <KeyRound aria-hidden="true" size={14} />
        </span>
      );
    }
    const on = single.has(row.name);
    if (readOnly) {
      return on ? (
        <Check aria-label={`${row.name} is looked up fast`} size={16} className="text-ink" />
      ) : null;
    }
    return (
      <span className="inline-flex items-center">
        <input
          type="checkbox"
          checked={on}
          aria-label={`Look rows up by ${row.name} fast`}
          onChange={(event) => lookUp(row.name, event.target.checked)}
          className="size-4 accent-[var(--color-action)]"
        />
        <Changed on={changedIndex(row.name)} />
      </span>
    );
  };
  const testsCell = (row: Row) => {
    const mine = testsOf(row.name);
    const kinds = row.gone || readOnly ? [] : kindsFor(row, tests, sampleOf(sample, row.name));
    return (
      <span className="flex min-w-0 flex-wrap items-center gap-1">
        {mine.map(({ test, at }) => {
          const result = results.get(testKey(test));
          const draft = deployed === undefined || !deployedTests.has(testKey(test));
          const state = reading || draft || !result ? "none" : result.passed ? "passed" : "failed";
          const said = `${testText(test)}. ${state === "passed" ? "Passed its last run" : state === "failed" ? "Failed its last run" : "Not run yet"}`;
          const chip = <ChipWords key="chip" state={state} words={chipWords(test)} />;
          const look =
            "inline-flex h-6 items-center gap-1 whitespace-nowrap rounded-inner border border-line-control px-1.5 text-meta text-ink";
          return readOnly ? (
            <span key={`${testKey(test)}-${at}`} title={said} className={look}>
              {chip}
            </span>
          ) : (
            <button
              key={`${testKey(test)}-${at}`}
              type="button"
              title={said}
              aria-label={`${chipWords(test)}: ${said}. Change it`}
              onClick={() => open(row.name, at, test)}
              className={`${look} cursor-pointer bg-transparent hover:bg-hover`}
            >
              {chip}
            </button>
          );
        })}
        {kinds.length > 0 ? (
          <Menu
            label={
              <>
                <Plus aria-hidden="true" size={14} /> Test
              </>
            }
            ariaLabel={`Add a test on ${row.name}`}
            triggerClassName="inline-flex h-6 items-center gap-1 rounded-inner border border-line-control border-dashed bg-transparent px-1.5 text-meta text-ink-muted hover:bg-hover hover:text-ink"
            items={kinds.map((type) => ({
              label: TEST_KINDS.find((one) => one.type === type)?.label ?? type,
              onSelect: () => open(row.name, "new", newTest(type, tests, row.name)),
            }))}
          />
        ) : null}
        <Changed on={changedTests(row.name)} />
      </span>
    );
  };
  const accessCell = (row: Row) => {
    const uses = ruled.get(row.name) ?? 0;
    if (row.gone || uses === 0) return null;
    return (
      <button
        type="button"
        aria-label={`${counted(uses, "rule")} of Access ${uses === 1 ? "uses" : "use"} ${row.name}: open Access`}
        onClick={onAccess}
        className="inline-flex cursor-pointer items-center gap-1 border-0 bg-transparent p-0 text-meta text-action hover:underline"
      >
        <Lock aria-hidden="true" size={14} />
        {uses === 1 ? "rule" : `${uses} rules`}
      </button>
    );
  };
  const editorFor = (row: Row) =>
    editing && editing.column === row.name ? (
      <TestEditor
        key={editing.key}
        initial={editing.test}
        isNew={editing.at === "new"}
        others={tests.filter((_, index) => index !== editing.at)}
        columns={live}
        tables={props.testTables}
        sample={sample}
        tryOn={props.tryOn}
        mayTry={props.mayTry}
        column={row.name}
        onCancel={() => setEditing(undefined)}
        onDone={(next) => {
          const at = editing.at;
          setTests(
            at === "new"
              ? [...tests, next]
              : tests.map((one, index) => (index === at ? next : one)),
            at === "new" ? `adding a test on ${row.name}` : `the change to a test on ${row.name}`,
          );
          setEditing(undefined);
        }}
      />
    ) : null;
  const problemsOf = (row: Row) =>
    // A column the SQL no longer gives says so on its row, with Remove: its problem is that.
    (row.gone ? [] : rowProblems(row.name)).map((one) => (
      <p
        key={`${one.field}:${one.message}`}
        role="alert"
        className="m-0 text-body-sm text-danger [overflow-wrap:anywhere]"
      >
        {one.sentence ?? one.message}
      </p>
    ));

  // ----- What is said above and below the table. -----
  const before =
    kind === "sql" && previewFailed && !previewed ? (
      <p className="m-0 px-3 pt-2 text-body-sm text-danger" role="status">
        The preview did not run: {previewFailed}{" "}
        {built && built.length > 0
          ? "The types are its table's, as deployed."
          : "Fix the SQL, then preview it again to see the types."}
      </p>
    ) : fromBuilt ? (
      <p className="m-0 px-3 pt-2 text-body-sm text-ink-muted" role="status">
        Preview to see its columns. These are its table's, as deployed.
      </p>
    ) : kind === "sql" && !previewed && live.some((one) => !one.type || one.type === "unknown") ? (
      <p className="m-0 px-3 pt-2 text-meta text-ink-muted">Preview to see each column's type.</p>
    ) : null;
  const none =
    kind === "code"
      ? "Its columns are the fields of its code's output. They are listed once a worker has read the output from the saved code."
      : kind === "extract"
        ? "Its columns are its source table's, as a worker last read them. They are listed once a table is chosen."
        : "Preview to see its columns.";
  const typesFrom =
    kind === "code"
      ? "Types come from its code's output."
      : kind === "extract"
        ? "Types come from its source table."
        : "Types come from the SQL; cast a column there to change it.";

  const shownAsHead = (
    <span className="inline-flex flex-wrap items-center gap-x-1">
      <span title={DISPLAY_DEFAULT}>Shown as</span>
      {!readOnly && body.display ? (
        <button
          type="button"
          aria-label="Show a row the default way"
          title={DISPLAY_DEFAULT}
          onClick={() => show(undefined)}
          className={iconClassesOf("quiet", "own", "size-5")}
        >
          <X aria-hidden="true" size={14} />
        </button>
      ) : null}
    </span>
  );

  const th =
    "sticky top-0 z-[1] bg-canvas px-2 py-2 text-start align-bottom font-normal text-meta text-ink-muted first:ps-3 last:pe-3";
  const td = "px-2 py-2 align-middle first:ps-3 last:pe-3";
  const table = (
    <table
      ref={tableRef}
      aria-label="Its columns"
      className="w-full table-fixed border-collapse text-body-sm"
      // Widths a person set wider than the tab make the table scroll sideways in it (#735).
      style={pinned ? { width: setTotal } : setTotal > 0 ? { minWidth: setTotal } : undefined}
    >
      {/* What it holds takes the room the others leave; a narrower tab gives them more of it. */}
      <colgroup>
        {(narrow ? NARROW_COLUMNS : WIDE_COLUMNS).map((size, at) => {
          const set = widthAt(at);
          return (
            // biome-ignore lint/suspicious/noArrayIndexKey: the table's columns, in order
            <col key={at} className={size} style={set !== undefined ? { width: set } : undefined} />
          );
        })}
      </colgroup>
      <thead>
        <tr className="border-line border-b">
          {HEADINGS.map((heading, at) => (
            <th
              key={heading.key}
              scope="col"
              // Sticky, so the handle is placed in it as in a relative heading.
              className={`${th} ${at === HEADINGS.length - 1 ? "text-end" : ""}`}
            >
              {heading.key === "shown" ? shownAsHead : heading.name}
              <ResizeHandle
                heading={heading.name}
                width={dragged?.[heading.key] ?? widths.widths[heading.key]}
                onResize={(width, done) => resize(heading.key, width, done)}
                onFit={() => fitColumn(at)}
                onCancel={cancel}
              />
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.flatMap((row) => {
          const out = [
            <tr
              key={row.name}
              data-column-row={row.name}
              className={`border-line border-b ${row.gone ? "text-ink-muted" : ""}`}
            >
              <th scope="row" className={`${td} text-start font-normal`}>
                {nameCell(row)}
              </th>
              <td className={td}>{typeCell(row)}</td>
              <td className={td}>
                {describeCell(row)}
                {problemsOf(row)}
              </td>
              <td className={td}>{shownAsCell(row)}</td>
              <td className={td}>{lookUpCell(row)}</td>
              <td className={td}>{testsCell(row)}</td>
              <td className={`${td} text-end`}>{accessCell(row)}</td>
            </tr>,
          ];
          const editor = editorFor(row);
          if (editor) {
            out.push(
              <tr key={`${row.name}:editor`} className="border-line border-b">
                <td colSpan={7} className="p-0">
                  {editor}
                </td>
              </tr>,
            );
          }
          return out;
        })}
      </tbody>
    </table>
  );

  const card = (row: Row) => (
    <li key={row.name} data-column-row={row.name}>
      <Panel as="div" className="flex min-w-0 flex-col gap-2 p-3">
        <span className="flex min-w-0 items-start justify-between gap-2">
          {nameCell(row)}
          <span className="shrink-0">{typeCell(row)}</span>
        </span>
        {describeCell(row)}
        {problemsOf(row)}
        {row.gone ? null : (
          <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-2 text-body-sm">
            <dt className="text-meta text-ink-muted">Shown as</dt>
            <dd className="m-0">
              {shownAsCell(row) ?? <span className="text-ink-subtle">—</span>}
            </dd>
            <dt className="text-meta text-ink-muted">Look up fast</dt>
            <dd className="m-0">{lookUpCell(row) ?? <span className="text-ink-subtle">—</span>}</dd>
            <dt className="text-meta text-ink-muted">Tests</dt>
            <dd className="m-0">
              {readOnly && testsOf(row.name).length === 0 ? (
                <span className="text-ink-subtle">—</span>
              ) : (
                testsCell(row)
              )}
            </dd>
            {ruled.has(row.name) ? (
              <>
                <dt className="text-meta text-ink-muted">Access</dt>
                <dd className="m-0">{accessCell(row)}</dd>
              </>
            ) : null}
          </dl>
        )}
        {editorFor(row) ? <div className="-m-3 mt-0">{editorFor(row)}</div> : null}
      </Panel>
    </li>
  );

  const content = (
    <section
      ref={setArea}
      aria-label="Columns"
      data-model-columns=""
      className="flex min-w-0 flex-col"
    >
      {before}
      {rows.length === 0 ? (
        <p className="m-0 px-3 py-3 text-body-sm text-ink-muted">{none}</p>
      ) : cards ? (
        <div className="flex min-w-0 flex-col gap-2 px-3 py-3">
          {!readOnly && body.display ? (
            <p className="m-0 flex items-center gap-2 text-meta text-ink-muted">
              A row is shown as <Code>{body.display}</Code>
              {shownAsHead}
            </p>
          ) : null}
          <ul aria-label="Its columns" className="m-0 flex list-none flex-col gap-2 p-0">
            {rows.map(card)}
          </ul>
        </div>
      ) : (
        <>
          {/* The table's first cells are inset by ps-3: the button lines up with them (#787). */}
          <ResetWidths
            changed={widths.any}
            onReset={widths.reset}
            table={tableRef}
            inset="px-3"
            own
          />
          {/* Sideways, within the tab, when the widths set are wider than it: only then, as a
              box that scrolls would hold the sticky headings to itself. The box is always there,
              so the table, and the handle with the focus, is not drawn again. */}
          <div
            className={`min-w-0 ${width !== undefined && setTotal > width ? "overflow-x-auto" : ""}`}
          >
            {table}
          </div>
        </>
      )}
      {together.length > 0 ? (
        <p className="m-0 px-3 pt-2 text-body-sm" data-indexes-together="">
          {together.map((one, at) => (
            <span key={one.join("+")} className="block">
              {at === 0 ? "Looked up fast together: " : "And together: "}
              {one.map((name, i) => (
                <span key={name}>
                  {i > 0 ? " + " : ""}
                  <Code>{name}</Code>
                </span>
              ))}
              <span className="text-ink-muted"> · set in the file</span>
            </span>
          ))}
        </p>
      ) : null}
      {otherProblems.map((one) => (
        <p
          key={`${one.field}:${one.message}`}
          role="alert"
          className="m-0 px-3 pt-2 text-body-sm text-danger"
        >
          {one.sentence ?? one.message}
        </p>
      ))}
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-3 py-3">
        <p className="m-0 text-meta text-ink-muted">
          Volvel adds{" "}
          {PLATFORM_COLUMNS.map((one, at) => (
            <span key={one}>
              {at === 0 ? "" : at === PLATFORM_COLUMNS.length - 1 ? " and " : ", "}
              <Code>{one}</Code>
            </span>
          ))}
          . {typesFrom}
        </p>
        <WritesKeys keys={COLUMNS_KEYS} />
      </div>
    </section>
  );

  const described = live.length > 0 ? { described: describedCount, of: live.length } : undefined;
  const end = described ? (
    <span className="text-meta text-ink-muted" data-columns-described="">
      {described.described} of {described.of} described
    </span>
  ) : (
    <span />
  );
  return { end, described, content };
}
