import { Button, CheckboxField, DateField, MoneyField, NumberField, TextField } from "@volvel/ui";
import { X } from "@volvel/ui/icons";
import type { ColumnFilter, ColumnInfo, RowsData } from "@volvel/widgets";
import {
  choiceWords,
  countText,
  formatDay,
  formatNumber,
  formatOfColumn,
  type ValueFormat,
} from "@volvel/widgets";
import { useEffect, useRef, useState } from "react";
import type { ColumnSpec } from "./cells.tsx";

/**
 * A table's filters by column, as its reader sets them (#731): which columns take one and how,
 * the words for one that is set, the rows that pass them when every row is here, and the field
 * that sets one.
 */

/** How a column is filtered: text found in it, a range of numbers or days, or a few values to pick. */
export type FilterKind = "text" | "number" | "day" | "choice";

/** How a column is filtered, or nothing for one that can't be (JSON, a file, a list of values). */
export function filterKind(info: ColumnInfo | undefined): FilterKind | undefined {
  const type = info?.type ?? "text";
  if (type === "json" || type === "file" || type === "enum_list") return undefined;
  if (type === "integer" || type === "number" || type === "money") return "number";
  if (type === "date" || type === "timestamp") return "day";
  if (type === "boolean" || (type === "enum" && (info?.values?.length ?? 0) > 0)) return "choice";
  return "text";
}

/** The values a choice column offers: its enum's, or yes and no. */
export function choicesOf(info: ColumnInfo | undefined): { value: string; label: string }[] {
  if (info?.type === "boolean")
    return [
      { value: "true", label: "Yes" },
      { value: "false", label: "No" },
    ];
  return (info?.values ?? []).map((one) => ({
    value: one.value,
    label: choiceWords(info, one.value),
  }));
}

/** The day a value is on, in the reader's zone, as `YYYY-MM-DD`. */
const dayOf = (value: unknown, info: ColumnInfo | undefined): string | undefined => {
  if (typeof value !== "string" || value === "") return undefined;
  if (info?.type === "date" || /^\d{4}-\d{2}-\d{2}$/.test(value)) return value.slice(0, 10);
  const at = new Date(value);
  if (Number.isNaN(at.getTime())) return undefined;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
};

/** What a value reads as, for "contains": a reference's name, a choice's label, the value. */
const textOf = (value: unknown, column: string, info: ColumnInfo | undefined, data: RowsData) => {
  if (value === null || value === undefined) return "";
  if (info?.type === "reference") return data.names?.[column]?.[String(value)] ?? String(value);
  if (info?.type === "enum") {
    const found = info.values?.find((one) => one.value === value);
    return `${String(value)} ${found?.label ?? ""}`;
  }
  return typeof value === "object" ? JSON.stringify(value) : String(value);
};

/** Whether a row passes one filter. */
function passes(
  row: Readonly<Record<string, unknown>>,
  filter: ColumnFilter,
  info: ColumnInfo | undefined,
  data: RowsData,
): boolean {
  const value = row[filter.column];
  if (filter.op === "contains")
    return textOf(value, filter.column, info, data)
      .toLocaleLowerCase()
      .includes(String(filter.value).trim().toLocaleLowerCase());
  if (filter.op === "in")
    return (filter.value as readonly unknown[]).map(String).includes(String(value));
  const [from, to] =
    filter.op === "between"
      ? (filter.value as readonly (string | number)[])
      : filter.op === "gte"
        ? [filter.value as string | number, undefined]
        : [undefined, filter.value as string | number];
  if (typeof from === "number" || typeof to === "number") {
    const number = typeof value === "number" ? value : Number(value);
    if (value === null || value === undefined || value === "" || Number.isNaN(number)) return false;
    return (
      (from === undefined || number >= Number(from)) && (to === undefined || number <= Number(to))
    );
  }
  const day = dayOf(value, info);
  if (day === undefined) return false;
  return (from === undefined || day >= String(from)) && (to === undefined || day <= String(to));
}

/** The rows that pass every filter: for rows that are all here, so the view filters them. */
export function filteredRows(
  data: RowsData,
  rows: RowsData["rows"],
  filters: readonly ColumnFilter[],
): RowsData["rows"] {
  if (filters.length === 0) return rows;
  const infos = new Map(data.columns.map((one) => [one.name, one]));
  return rows.filter((row) =>
    filters.every((one) => passes(row, one, infos.get(one.column), data)),
  );
}

const wholeOf = ({ notation: _short, decimals: _decimals, ...format }: ValueFormat): ValueFormat =>
  format;

/**
 * How a column's money is written, when it is money or is kept in cents: its filter is typed and
 * said as its cells are ("$120.00"), and asked in what the column keeps (12000).
 */
export function moneyFormat(
  spec: ColumnSpec | undefined,
  info: ColumnInfo | undefined,
): ValueFormat | undefined {
  const format = formatOfColumn(spec?.format, info);
  return format?.style === "currency" || format?.minorUnits ? format : undefined;
}

/** A filter in words, after its column's heading: "contains “eva”", "is Paid or Due", "from May 1 to May 3". */
export function filterWords(
  filter: ColumnFilter,
  info: ColumnInfo | undefined,
  money?: ValueFormat,
): string {
  const end = (value: unknown) => {
    if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value))
      return formatDay(value) ?? value;
    if (typeof value !== "number") return String(value);
    // Whole, never "$1.2K": it is the number typed.
    return money ? formatNumber(value, wholeOf(money)) : value.toLocaleString();
  };
  switch (filter.op) {
    case "contains":
      return `contains “${String(filter.value)}”`;
    case "in": {
      const labels = choicesOf(info);
      const said = (filter.value as readonly unknown[]).map(
        (one) => labels.find((choice) => choice.value === String(one))?.label ?? String(one),
      );
      return `is ${said.length > 1 ? `${said.slice(0, -1).join(", ")} or ${said.at(-1)}` : said[0]}`;
    }
    case "gte":
      return `from ${end(filter.value)}`;
    case "lte":
      return `up to ${end(filter.value)}`;
    case "between": {
      const [from, to] = filter.value as readonly unknown[];
      return `from ${end(from)} to ${end(to)}`;
    }
  }
}

/** The filter two ends make, or none when both are empty. */
function rangeFilter(
  column: string,
  from: string | number | undefined,
  to: string | number | undefined,
): ColumnFilter | undefined {
  const given = (value: unknown) => value !== undefined && value !== "";
  if (given(from) && given(to))
    return { column, op: "between", value: [from as string | number, to as string | number] };
  if (given(from)) return { column, op: "gte", value: from as string | number };
  if (given(to)) return { column, op: "lte", value: to as string | number };
  return undefined;
}

/** The ends a range filter holds. */
function endsOf(filter: ColumnFilter | undefined): [unknown, unknown] {
  if (!filter) return [undefined, undefined];
  if (filter.op === "between")
    return [(filter.value as unknown[])[0], (filter.value as unknown[])[1]];
  if (filter.op === "gte") return [filter.value, undefined];
  if (filter.op === "lte") return [undefined, filter.value];
  return [undefined, undefined];
}

/** Whether two ends are the wrong way round: no row is between them. */
const reversed = (from: unknown, to: unknown) =>
  (typeof from === "number" && typeof to === "number" && from > to) ||
  (typeof from === "string" && typeof to === "string" && to !== "" && from > to);

/**
 * The two ends of a range, as typed. While they are the wrong way round ("1" on the way to "100",
 * after a From of 50) the table keeps the filter it has, and the field says so.
 */
function useEnds(
  column: string,
  filter: ColumnFilter | undefined,
  onChange: (filter: ColumnFilter | undefined) => void,
) {
  const [draft, setDraft] = useState<{ of: string; ends: [unknown, unknown] }>();
  // A filter set or cleared from outside replaces what was being typed.
  const of = JSON.stringify(filter ?? null);
  const [from, to] = draft?.of === of ? draft.ends : endsOf(filter);
  const set = (a: unknown, b: unknown) => {
    if (reversed(a, b)) {
      setDraft({ of, ends: [a, b] });
      return;
    }
    setDraft(undefined);
    onChange(rangeFilter(column, a as string | number, b as string | number));
  };
  return {
    from,
    to,
    set,
    problem: reversed(from, to) ? "The start is after the end." : undefined,
  };
}

/** How long typing waits before the table is asked again. */
export const TYPING_MS = 300;

/**
 * The field that sets one column's filter. Text waits until typing pauses; the rest are set as
 * they change. `onChange(undefined)` takes the filter off.
 */
export function ColumnFilterField({
  spec,
  heading,
  info,
  kind,
  filter,
  onChange,
}: {
  spec: ColumnSpec;
  heading: string;
  info: ColumnInfo | undefined;
  kind: FilterKind;
  filter: ColumnFilter | undefined;
  onChange: (filter: ColumnFilter | undefined) => void;
}) {
  const column = spec.column;
  const [text, setText] = useState(filter?.op === "contains" ? String(filter.value) : "");
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const { from, to, set, problem } = useEnds(column, filter, onChange);
  if (kind === "text") {
    return (
      <TextField
        name={`${column}-contains`}
        label={`${heading} contains`}
        value={text}
        onChange={(next) => {
          setText(next);
          clearTimeout(timer.current);
          timer.current = setTimeout(
            () =>
              onChange(
                next.trim() === "" ? undefined : { column, op: "contains", value: next.trim() },
              ),
            TYPING_MS,
          );
        }}
      />
    );
  }
  if (kind === "choice") {
    const chosen = new Set(
      filter?.op === "in" ? (filter.value as readonly unknown[]).map(String) : [],
    );
    const choices = choicesOf(info);
    return (
      <fieldset className="m-0 flex min-w-0 flex-col gap-1.5 border-0 p-0">
        <legend className="mb-1.5 p-0 text-body-sm font-medium text-ink">{heading} is</legend>
        {choices.map((choice) => (
          <CheckboxField
            key={choice.value}
            name={`${column}-${choice.value}`}
            label={choice.label}
            checked={chosen.has(choice.value)}
            onChange={(on) => {
              const next = new Set(chosen);
              if (on) next.add(choice.value);
              else next.delete(choice.value);
              // A yes-or-no column compares with true and false, not their words.
              const values = choices
                .filter((one) => next.has(one.value))
                .map((one) => (info?.type === "boolean" ? one.value === "true" : one.value));
              onChange(values.length > 0 ? { column, op: "in", value: values } : undefined);
            }}
          />
        ))}
      </fieldset>
    );
  }
  if (kind === "number") {
    const money = moneyFormat(spec, info);
    const end = (
      side: "from" | "to",
      value: unknown,
      change: (next: number | undefined) => void,
    ) => {
      const shared = {
        name: `${column}-${side}`,
        label: `${heading} ${side}`,
        value: typeof value === "number" ? value : undefined,
        error: side === "to" ? problem : undefined,
      };
      if (money && money.style !== "currency") {
        // Kept in hundredths and shown whole, with no currency.
        return (
          <NumberField
            {...shared}
            value={typeof value === "number" ? value / 100 : undefined}
            onChange={(next) =>
              change(next === undefined ? undefined : Number((next * 100).toFixed(6)))
            }
          />
        );
      }
      return money ? (
        <MoneyField
          {...shared}
          {...(money.currency ? { currency: money.currency } : {})}
          minorUnits={money.minorUnits === true}
          // Text that is not an amount yet is said at the field, and the table is left as it is.
          onChange={(next, wrong) => wrong === undefined && change(next)}
        />
      ) : (
        <NumberField {...shared} onChange={change} />
      );
    };
    return (
      <div className="flex flex-col gap-2">
        {end("from", from, (next) => set(next, to))}
        {end("to", to, (next) => set(from, next))}
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-2">
      <DateField
        name={`${column}-from`}
        label={`${heading} from`}
        value={typeof from === "string" ? from : ""}
        {...(typeof to === "string" && to ? { max: to } : {})}
        onChange={(next) => set(next, to)}
      />
      <DateField
        name={`${column}-to`}
        label={`${heading} to`}
        value={typeof to === "string" ? to : ""}
        {...(typeof from === "string" && from ? { min: from } : {})}
        error={problem}
        onChange={(next) => set(from, next)}
      />
    </div>
  );
}

/**
 * The filters that are set, above the table, each with a way to take it off, and Clear all: they
 * are seen without opening anything. While a read narrowed by them is on its way, it says so.
 */
export function FilterChips({
  filters,
  headingOf,
  infoOf,
  formatOf,
  onRemove,
  onClear,
  filtering,
  count,
}: {
  filters: readonly ColumnFilter[];
  headingOf: (column: string) => string;
  infoOf: (column: string) => ColumnInfo | undefined;
  /** How a column of money is written. */
  formatOf: (column: string) => ValueFormat | undefined;
  onRemove: (column: string) => void;
  onClear: () => void;
  filtering: boolean;
  /** How many rows match, of how many, when that is known. */
  count?: { shown: number; of?: number | undefined } | undefined;
}) {
  if (filters.length === 0) return null;
  return (
    <section
      aria-label="Filters by column"
      data-column-filters=""
      className="mb-2 flex flex-wrap items-center gap-1.5 text-body-sm"
    >
      {filters.map((one) => {
        const words = `${headingOf(one.column)} ${filterWords(one, infoOf(one.column), formatOf(one.column))}`;
        return (
          <span
            key={one.column}
            className="inline-flex max-w-full items-center gap-1 rounded-full border border-action/40 bg-action-soft py-0.5 pr-0.5 pl-2.5 text-ink"
          >
            <span className="min-w-0 truncate" title={words}>
              {words}
            </span>
            <button
              type="button"
              aria-label={`Clear: ${words}`}
              className="inline-flex size-6 shrink-0 items-center justify-center rounded-full text-ink-muted hover:bg-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-action"
              onClick={() => onRemove(one.column)}
            >
              <X aria-hidden="true" size={14} />
            </button>
          </span>
        );
      })}
      {filters.length > 1 ? (
        <Button size="small" variant="quiet" onClick={onClear}>
          Clear all
        </Button>
      ) : null}
      <span role="status" className="text-ink-muted tabular-nums">
        {filtering
          ? "Filtering…"
          : count
            ? count.of !== undefined
              ? `${countText(count.shown)} of ${countText(count.of)} rows`
              : `${countText(count.shown)} ${count.shown === 1 ? "row" : "rows"}`
            : ""}
      </span>
    </section>
  );
}
