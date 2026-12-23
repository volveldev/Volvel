import type { VisualCondition } from "@volvel/manifest";
import { holdQuery, type ToCheckAgain, writtenAgain } from "@volvel/sql";
import type { ColumnFilter } from "@volvel/widgets";
import { dayAfter, isDay } from "./filters.js";
import { dayValue } from "./reader-days.js";
import type { DayColumns } from "./run.js";

/**
 * A table's filters by column, as its reader set them (#731), made into what a read asks. They
 * narrow what the page's filters leave, never more: a visual query takes them as more
 * conditions, and a saved query's rows are filtered as its result (`filteredSql`). Either way
 * they run under the reader's own row rules, so a count is of the rows they may see.
 */

/**
 * The filters as conditions of a visual query. A day's "at most" takes the whole day. A range is
 * its two ends, so one that ends before it begins, as a range half typed does, finds no rows: the
 * reader sees an empty table with the filter on it, and not a refusal.
 */
export function visualConditionsOf(filters: readonly ColumnFilter[]): VisualCondition[] {
  return filters.flatMap(({ column, op, value }): VisualCondition[] => {
    if (op === "between") {
      const [from, to] = value as [string | number, string | number];
      return visualConditionsOf([
        { column, op: "gte", value: from },
        { column, op: "lte", value: to },
      ]);
    }
    if (op === "lte" && typeof value === "string" && isDay(value)) {
      return [{ column, op: "lt", value: dayAfter(value) }];
    }
    return [{ column, op, value }];
  });
}

/** The columns a filter compares with a day: what they hold decides what the day means. */
export const columnsByDay = (filters: readonly ColumnFilter[]): string[] => [
  ...new Set(
    filters
      .filter((one) => [one.value].flat().some((value) => isDay(value)) && one.op !== "in")
      .map((one) => one.column),
  ),
];

const quoted = (name: string) => `"${name.replaceAll('"', '""')}"`;

/**
 * A saved query's SQL with its result filtered: `select * from (<query>) where …`, each value a
 * parameter after the query's own `needs`. Its own parameters are padded to `needs` with nulls,
 * as a read pads them. The query is written again from its tree first (`writtenAgain`), and held
 * whole in its place (`holdQuery`), so that its own end, such as a `-- note`, ends with it. A day
 * is the reader's on a column of moments (`moments`). On a column that is no date and no time
 * (`written`), a day is compared with the day the text begins with, and text that begins with none
 * is in no range, as in a table whose rows are all in the browser. Throws `QueryRefused`.
 */
export async function filteredSql(
  text: string | ToCheckAgain,
  needs: number,
  parameters: readonly unknown[],
  filters: readonly ColumnFilter[],
  reader: { zone?: string | undefined } & DayColumns,
): Promise<{ text: ToCheckAgain; parameters: unknown[] }> {
  const values: unknown[] = Array.from({ length: needs }, (_, at) => parameters[at] ?? null);
  const bind = (value: unknown) => {
    values.push(value);
    return `$${values.length}`;
  };
  const end = (column: string, value: string | number, top: boolean) => {
    const at = `vx_f.${quoted(column)}`;
    const op = top ? "<=" : ">=";
    if (typeof value === "number") return `${at} ${op} ${bind(value)}::numeric`;
    if (!isDay(value)) return `${at} ${op} ${bind(value)}`;
    if (reader.written.has(column)) {
      // As the rows are read: the text of a text, also of one in JSON.
      const text = `(to_jsonb(${at}) #>> '{}')`;
      return `(${text} ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}' and left(${text}, 10) collate "C" ${op} ${bind(value)}::text)`;
    }
    // A day is whole: at most a day is before the day after it begins.
    const day = top ? dayAfter(value) : value;
    const given = reader.moments.has(column)
      ? `${bind(dayValue("timestamp", day, reader.zone))}::timestamptz`
      : `${bind(day)}::date`;
    return `${at} ${top ? "<" : ">="} ${given}`;
  };
  const where = filters.map((one) => {
    const at = `vx_f.${quoted(one.column)}`;
    switch (one.op) {
      case "contains":
        return `${at}::text ilike ${bind(`%${String(one.value).replace(/[\\%_]/g, "\\$&")}%`)}`;
      case "in":
        return `${at}::text = any (${bind((one.value as unknown[]).map(String))}::text[])`;
      case "gte":
        return end(one.column, one.value as string | number, false);
      case "lte":
        return end(one.column, one.value as string | number, true);
      case "between": {
        const [from, to] = one.value as [string | number, string | number];
        return `(${end(one.column, from, false)} and ${end(one.column, to, true)})`;
      }
    }
    return "true";
  });
  const conditions = where.join(" and ");
  return {
    text: await holdQuery(
      await writtenAgain(text),
      (query) => `select * from (${query}) as vx_f where ${conditions}`,
    ),
    parameters: values,
  };
}
