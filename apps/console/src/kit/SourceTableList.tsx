import type { ChangeColumn, RowEstimate } from "@volvel/manifest";
import { TextField } from "@volvel/ui";
import { type KeyboardEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { count } from "./format.ts";

/** A table of a data source, as a list of them shows it. */
export interface ListedSourceTable {
  name: string;
  /** How many columns it has, when known. */
  columns?: number | undefined;
  /**
   * About how many rows it holds, from the catalog (#672): null when not counted yet; absent
   * when the reader did not say, and then nothing is shown, never a zero (POLISH-009).
   */
  rows?: RowEstimate | null | undefined;
  /** The column that identifies a row, when the list says it. */
  key?: string | null | undefined;
  /** The column that says when a row changed, when the list says it. */
  changes?: ChangeColumn | null | undefined;
  /** Something wrong with it, said under its name: a change in it breaks an extract (#599). */
  mark?: string | undefined;
}

/**
 * What a listed table says under its name (#672, board 04): "About 3,207 rows · 10 columns ·
 * key visit_no · has updated_at". A count is always the catalog's estimate, said as one.
 */
export function sourceTableFacts(table: ListedSourceTable): string[] {
  return [
    ...sourceTableCount(table),
    ...(table.columns === undefined
      ? []
      : [table.columns === 1 ? "1 column" : `${count(table.columns)} columns`]),
    ...sourceTableMarks(table),
  ];
}

/** How many rows a listed table holds, in words: none said when the reader did not say. */
export function sourceTableCount(table: ListedSourceTable): string[] {
  return table.rows === undefined
    ? []
    : table.rows === null
      ? ["Rows not counted yet"]
      : [`About ${count(table.rows.estimate)} ${table.rows.estimate === 1 ? "row" : "rows"}`];
}

/** What a listed table has for a copy of only its changed rows: "key visit_no", "has updated_at". */
export function sourceTableMarks(table: ListedSourceTable): string[] {
  return [
    ...(table.key ? [`key ${table.key}`] : []),
    ...(table.changes ? [`has ${table.changes.column}`] : []),
  ];
}

/** From this many tables, the list has a field to find one by name. */
const SEARCH_FROM = 8;

/**
 * The tables of a data source, one to choose (POLISH-002): its page's list beside the rows, and
 * the extract editor's table, read by a worker (#527). Each says its schema and how many columns
 * it has; a long name wraps rather than running out of its column (POLISH-004); and a long list
 * can be narrowed by name. The choice is the caller's to keep, in the address where it has one.
 */
export function SourceTableList({
  label,
  tables,
  chosen,
  onChoose,
  schema,
  className = "",
  disabled = false,
}: {
  /** Names the list for screen readers: "Tables of old-records". */
  label: string;
  tables: readonly ListedSourceTable[];
  chosen: string | undefined;
  onChoose: (name: string) => void;
  /** The schema the tables are in, said before each name. */
  schema?: string | undefined;
  className?: string;
  disabled?: boolean;
}) {
  const [query, setQuery] = useState("");
  const list = useRef<HTMLElement>(null);
  // The chosen table is in view when the list opens on it, from the address or a reload: a list
  // held to a phone's strip would otherwise hide it below the first few (POLISH-006).
  // biome-ignore lint/correctness/useExhaustiveDependencies: run again once the tables come, so the chosen one is drawn
  useEffect(() => {
    if (!chosen) return;
    const node = list.current?.querySelector<HTMLElement>('[aria-current="true"]');
    const box = list.current;
    if (!node || !box) return;
    if (
      node.offsetTop < box.scrollTop ||
      node.offsetTop + node.offsetHeight > box.scrollTop + box.clientHeight
    ) {
      box.scrollTop = node.offsetTop;
    }
  }, [chosen, tables]);
  const term = query.trim().toLowerCase();
  const shown = term ? tables.filter((one) => one.name.toLowerCase().includes(term)) : tables;
  return (
    <div className={`flex min-h-0 min-w-0 flex-col gap-2 ${className}`}>
      {tables.length >= SEARCH_FROM ? (
        <TextField
          name="findTable"
          label={`Find a table among ${count(tables.length)}`}
          labelHidden
          required={false}
          placeholder={`Find among ${count(tables.length)} tables`}
          value={query}
          onChange={setQuery}
        />
      ) : null}
      <nav
        ref={list}
        aria-label={label}
        className="relative flex min-h-0 flex-col gap-0.5 overflow-y-auto"
      >
        {shown.length === 0 ? (
          <p className="m-0 px-3 py-1.5 text-body-sm text-ink-muted">
            No table's name has "{query}".
          </p>
        ) : null}
        {shown.map((table) => {
          const current = table.name === chosen;
          const facts = sourceTableFacts(table);
          return (
            <button
              type="button"
              key={table.name}
              data-table={table.name}
              disabled={disabled}
              aria-current={current ? "true" : undefined}
              // A list held to a height scrolls: its entries keep theirs (on a phone it is a strip).
              className={`flex min-w-0 shrink-0 flex-col items-start rounded-control px-3 py-1.5 text-left disabled:cursor-not-allowed ${
                current
                  ? "bg-action-soft font-medium text-action"
                  : "text-ink-muted hover:text-ink disabled:hover:text-ink-muted"
              }`}
              onClick={() => onChoose(table.name)}
            >
              <span className="max-w-full font-mono text-code [overflow-wrap:anywhere]">
                {schema ? <span className="text-ink-muted">{schema}.</span> : null}
                {table.name}
              </span>
              {facts.length > 0 ? (
                <span
                  className="max-w-full text-meta text-ink-muted [overflow-wrap:anywhere]"
                  data-table-facts=""
                >
                  {/* Said apart from the name: "public.visit, About 3,207 rows", not "visit3,207". */}
                  <span className="sr-only">, </span>
                  {facts.join(" · ")}
                </span>
              ) : null}
              {table.mark ? (
                <span className="text-meta text-danger" data-table-mark="">
                  <span className="sr-only">, </span>
                  {table.mark}
                </span>
              ) : null}
            </button>
          );
        })}
      </nav>
    </div>
  );
}

/** From this many tables, the radio list has a field to find one by name: more than ten (#678). */
const RADIO_SEARCH_FROM = 11;

/**
 * The tables of a data source as one choice (#678, board 04's Copy a table): a radio per table,
 * on one line each, with about how many rows it holds and, at its end, its key and its change
 * column. In the order given; past ten tables, a field finds one by name. The list scrolls inside
 * its own region (POLISH-004), and the arrow keys move the choice, as a radio group's do.
 */
export function SourceTableRadios({
  label,
  tables,
  chosen,
  onChoose,
  head,
  className = "",
  disabled = false,
}: {
  /** Names the group for screen readers: "Tables of old-records". */
  label: string;
  tables: readonly ListedSourceTable[];
  chosen: string | undefined;
  onChoose: (name: string) => void;
  /** Drawn at the top of the box, above the tables: the source, and the way to change it. */
  head?: ReactNode;
  className?: string;
  disabled?: boolean;
}) {
  const [query, setQuery] = useState("");
  const box = useRef<HTMLDivElement>(null);
  const term = query.trim().toLowerCase();
  const shown = term ? tables.filter((one) => one.name.toLowerCase().includes(term)) : tables;
  // The one Tab lands on: the chosen table, else the first shown.
  const focusable = shown.some((one) => one.name === chosen) ? chosen : shown[0]?.name;
  // biome-ignore lint/correctness/useExhaustiveDependencies: run again once the tables come, so the chosen one is drawn
  useEffect(() => {
    const list = box.current;
    const node = list?.querySelector<HTMLElement>('[aria-checked="true"]');
    if (!node || !list) return;
    if (
      node.offsetTop < list.scrollTop ||
      node.offsetTop + node.offsetHeight > list.scrollTop + list.clientHeight
    ) {
      list.scrollTop = node.offsetTop;
    }
  }, [chosen, tables]);
  const move = (event: KeyboardEvent<HTMLButtonElement>, name: string) => {
    const step =
      event.key === "ArrowDown" || event.key === "ArrowRight"
        ? 1
        : event.key === "ArrowUp" || event.key === "ArrowLeft"
          ? -1
          : 0;
    if (step === 0 || shown.length === 0) return;
    event.preventDefault();
    const at = shown.findIndex((one) => one.name === name);
    const next = shown[(at + step + shown.length) % shown.length];
    if (!next) return;
    onChoose(next.name);
    box.current?.querySelector<HTMLElement>(`[data-table="${CSS.escape(next.name)}"]`)?.focus();
  };
  return (
    <div className={`flex min-h-0 min-w-0 flex-col gap-2 ${className}`}>
      {tables.length >= RADIO_SEARCH_FROM ? (
        <TextField
          name="findTable"
          label={`Find a table among ${count(tables.length)}`}
          labelHidden
          required={false}
          placeholder={`Find among ${count(tables.length)} tables`}
          value={query}
          onChange={setQuery}
        />
      ) : null}
      <div className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-control border border-line">
        {head ? (
          <div className="flex min-w-0 shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-line border-b px-3 py-2 text-body-sm">
            {head}
          </div>
        ) : null}
        <div
          ref={box}
          role="radiogroup"
          aria-label={label}
          className="relative flex min-h-0 flex-col overflow-y-auto"
        >
          {shown.length === 0 ? (
            <p className="m-0 px-3 py-2 text-body-sm text-ink-muted">
              {term ? `No table's name has "${query}".` : "No tables."}
            </p>
          ) : null}
          {shown.map((table) => {
            const on = table.name === chosen;
            const rows = sourceTableCount(table);
            const marks = sourceTableMarks(table);
            return (
              // biome-ignore lint/a11y/useSemanticElements: a row with a name, its rows and its marks, which a native radio cannot hold
              <button
                type="button"
                role="radio"
                key={table.name}
                data-table={table.name}
                aria-checked={on}
                disabled={disabled}
                tabIndex={table.name === focusable ? 0 : -1}
                onClick={() => onChoose(table.name)}
                onKeyDown={(event) => move(event, table.name)}
                className={`flex min-w-0 shrink-0 flex-wrap items-center gap-x-3 gap-y-0.5 border-line border-b px-3 py-2 text-left last:border-b-0 disabled:cursor-not-allowed ${
                  on ? "bg-action-soft shadow-[inset_2px_0_0_var(--vx-action)]" : "hover:bg-hover"
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`flex size-3.5 shrink-0 items-center justify-center rounded-full border ${
                    on ? "border-action" : "border-line-strong"
                  }`}
                >
                  {on ? <span className="size-2 rounded-full bg-action" /> : null}
                </span>
                <span className="min-w-0 font-mono text-code text-ink [overflow-wrap:anywhere]">
                  {table.name}
                </span>
                {rows.length > 0 ? (
                  <span className="text-meta text-ink-muted" data-table-rows="">
                    <span className="sr-only">, </span>
                    {rows.join(" · ")}
                  </span>
                ) : null}
                {marks.length > 0 ? (
                  <span
                    className="ml-auto text-meta text-ink-muted [overflow-wrap:anywhere]"
                    data-table-facts=""
                  >
                    <span className="sr-only">, </span>
                    {marks.join(" · ")}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
