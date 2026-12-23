import type { ValueFormat } from "./index.js";
import {
  formatOfColumn,
  type MoneyColumn,
  moneyText,
  numberText,
  parseMoney,
  parseNumber,
} from "./money.js";
import type { PageFilter, PageWidget } from "./page.js";

/**
 * A number as it is kept and as it is shown: cents and dollars, 0.25 and 25%. A filter keeps, sends
 * and puts in the address the number of the column; its field is typed in the number shown.
 */
const scaleOf = (format: ValueFormat | undefined) =>
  (format?.style === "percent" ? 100 : 1) / (format?.minorUnits ? 100 : 1);

/** Without the dust of a division: 0.07 times 100 is 7. */
const tidy = (value: number) => Number(value.toPrecision(15));

/** The number a person sees for one that is kept: 0.25 of a percentage is 25. */
export const shownNumber = (kept: number, format: ValueFormat | undefined): number =>
  tidy(kept * scaleOf(format));

/** The number kept for one that a person typed: 25 of a percentage is 0.25. */
export const keptNumber = (shown: number, format: ValueFormat | undefined): number =>
  tidy(shown / scaleOf(format));

/** A format that is typed in its own way: money, a percentage, or a number kept in hundredths. */
export const typedFormat = (format: ValueFormat | undefined): ValueFormat | undefined =>
  format && (format.style !== "number" || format.minorUnits) ? format : undefined;

/** A number that is kept, as a box shows it: "100.00" for 10000 cents, "25" for 0.25 of a percentage. */
export const amountText = (kept: number, format: ValueFormat): string =>
  format.style === "currency"
    ? moneyText(kept, {
        currency: format.currency ?? "USD",
        minorUnits: format.minorUnits === true,
      })
    : numberText(shownNumber(kept, format));

/** What is typed in such a box, as the number the column keeps: `null` when empty, or why it is no number. */
export function readAmount(
  text: string,
  format: ValueFormat,
): { value: number | null } | { wrong: string } {
  if (format.style === "currency") {
    const read = parseMoney(text, {
      currency: format.currency ?? "USD",
      minorUnits: format.minorUnits === true,
    });
    return read.ok ? { value: read.value ?? null } : { wrong: read.message };
  }
  const read = parseNumber(text);
  if (read === null) return { wrong: "Enter a number." };
  return { value: read === undefined ? null : keptNumber(read, format) };
}

/** What a filter's formats are worked out from: a column of a table, by its path. */
export interface FormatColumn extends MoneyColumn {
  /** For a reference: the table it points to. */
  references?: string | null | undefined;
}

/**
 * What is known of a column: what its table says, `null` for one that the caller may not read,
 * `undefined` for one that nothing is known of.
 */
export type ColumnOf = (table: string, column: string) => FormatColumn | null | undefined;

/** The columns each number filter narrows, with their formats: "unread" where nothing is known. */
function narrowedFormats(
  widgets: readonly PageWidget[],
  filters: readonly PageFilter[],
  columnOf: ColumnOf,
): { name: string; formats: (ValueFormat | "plain" | "unread")[] }[] {
  const at = (table: string, column: string): [string, string] => {
    const [first, second] = column.split(".") as [string, string | undefined];
    const to = second === undefined ? undefined : columnOf(table, first)?.references;
    return to && second !== undefined ? [to, second] : [table, column];
  };
  const inputs = widgets.flatMap((widget) =>
    Object.values(widget.data ?? {}).map((input) => ({ widget, input })),
  );
  // The formats that the page's own tables, lists and records give a column they show.
  const own = new Map<string, ValueFormat>();
  for (const { widget, input } of inputs) {
    if (!("visual" in input.source) || (input.source.visual.measures?.length ?? 0) > 0) continue;
    for (const list of [widget.config?.columns, widget.config?.fields]) {
      if (!Array.isArray(list)) continue;
      for (const one of list as ({ column?: unknown; format?: ValueFormat } | null)[]) {
        if (typeof one?.column !== "string" || !one.format) continue;
        const key = at(input.source.visual.table, one.column).join("\n");
        if (!own.has(key)) own.set(key, one.format);
      }
    }
  }
  return filters
    .filter((filter) => filter.type === "number")
    .map(({ name }) => ({
      name,
      formats: inputs.flatMap(({ input }) =>
        (input.filters ?? [])
          .filter((binding) => binding.filter === name)
          .flatMap((binding) => {
            // It fills a parameter of a query, of which the page knows no column.
            if (!("visual" in input.source) || !binding.column) return "plain" as const;
            const [table, column] = at(input.source.visual.table, binding.column);
            const mine = own.get(`${table}\n${column}`);
            const known = columnOf(table, column);
            // The caller may not read it, so it says nothing of how the others are typed.
            if (!mine && known === null) return [];
            if (!mine && known === undefined) return "unread" as const;
            return typedFormat(formatOfColumn(mine, known ?? undefined)) ?? ("plain" as const);
          }),
      ),
    }));
}

/** The one format that all the columns are shown in, if there is one. */
function sharedFormat(formats: readonly (ValueFormat | "plain" | "unread")[]) {
  const [first] = formats;
  if (typeof first !== "object") return undefined;
  const alike = (other: ValueFormat | "plain" | "unread") =>
    typeof other === "object" &&
    other.style === first.style &&
    (other.minorUnits === true) === (first.minorUnits === true) &&
    (other.style !== "currency" || (other.currency ?? "USD") === (first.currency ?? "USD"));
  return formats.every(alike) ? first : undefined;
}

/**
 * How each number filter of a page is typed, by its name: as the columns it narrows are shown,
 * by a table's own format or by what the table's definition says. A filter is left out, and
 * typed as a plain number, when it narrows columns kept in different ways, or fills a parameter of
 * a query. A column that the caller may not read is not looked at.
 */
export function filterFormats(
  widgets: readonly PageWidget[],
  filters: readonly PageFilter[],
  columnOf: ColumnOf,
): Record<string, ValueFormat> {
  const found: Record<string, ValueFormat> = {};
  for (const { name, formats } of narrowedFormats(widgets, filters, columnOf)) {
    const format = sharedFormat(formats);
    if (format) found[name] = format;
  }
  return found;
}

/**
 * The same for a page that knows only some of its columns: `unread` names the filters of which it
 * cannot say yet how they are typed.
 */
export function knownFormats(
  widgets: readonly PageWidget[],
  filters: readonly PageFilter[],
  columnOf: ColumnOf,
): { formats: Record<string, ValueFormat>; unread: string[] } {
  const unread = narrowedFormats(widgets, filters, columnOf).flatMap(({ name, formats }) =>
    // One that fills a parameter is a plain number, whatever its other columns are.
    formats.includes("unread") && !formats.includes("plain") ? name : [],
  );
  return { formats: filterFormats(widgets, filters, columnOf), unread };
}
