import type { ChangeColumn, RowEstimate } from "@volvel/manifest";
import { TextField } from "@volvel/ui";
import { useEffect, useRef, useState } from "react";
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
    ...(table.rows === undefined
      ? []
      : table.rows === null
        ? ["Rows not counted yet"]
        : [`About ${count(table.rows.estimate)} ${table.rows.estimate === 1 ? "row" : "rows"}`]),
    ...(table.columns === undefined
      ? []
      : [table.columns === 1 ? "1 column" : `${count(table.columns)} columns`]),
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
