import type { ValueFormat } from "./index.js";
import { formatOfColumn, type MoneyColumn } from "./money.js";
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

/** What a filter's formats are worked out from: a column of a table, by its path. */
export interface FormatColumn extends MoneyColumn {
  /** For a reference: the table it points to. */
  references?: string | null | undefined;
}

/**
 * How each number filter of a page is typed, by its name: as the columns it narrows are shown,
 * by a table's own format or by what the table's definition says. A filter is left out, and
 * typed as a plain number, when it narrows columns kept in different ways, or fills a parameter of
 * a query, of which the page knows no column.
 */
export function filterFormats(
  widgets: readonly PageWidget[],
  filters: readonly PageFilter[],
  columnOf: (table: string, column: string) => FormatColumn | undefined,
): Record<string, ValueFormat> {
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
  const found: Record<string, ValueFormat> = {};
  for (const filter of filters) {
    if (filter.type !== "number") continue;
    const formats = inputs.flatMap(({ input }) =>
      (input.filters ?? [])
        .filter((binding) => binding.filter === filter.name)
        .map((binding) => {
          if (!("visual" in input.source) || !binding.column) return undefined;
          const [table, column] = at(input.source.visual.table, binding.column);
          return typedFormat(
            formatOfColumn(own.get(`${table}\n${column}`), columnOf(table, column)),
          );
        }),
    );
    const [first] = formats;
    const alike = (other: ValueFormat | undefined) =>
      other !== undefined &&
      other.style === first?.style &&
      (other.minorUnits === true) === (first.minorUnits === true) &&
      (other.currency ?? "USD") === (first.currency ?? "USD");
    if (first && formats.every(alike)) found[filter.name] = first;
  }
  return found;
}
