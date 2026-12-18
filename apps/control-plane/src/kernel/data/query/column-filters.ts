import type { VisualCondition } from "@volvel/manifest";
import { holdQuery, type ToCheckAgain, writtenAgain } from "@volvel/sql";
import type { ColumnFilter } from "@volvel/widgets";
import { dayAfter, isDay } from "./filters.js";

/**
 * A table's filters by column, as its reader set them (#731), made into what a read asks. They
 * narrow what the page's filters leave, never more: a visual query takes them as more
 * conditions, and a saved query's rows are filtered as its result (`filteredSql`). Either way
 * they run under the reader's own row rules, so a count is of the rows they may see.
 */

/** The filters as conditions of a visual query. A day's "at most" takes the whole day. */
export function visualConditionsOf(filters: readonly ColumnFilter[]): VisualCondition[] {
  return filters.map((one): VisualCondition => {
    if (one.op === "lte" && typeof one.value === "string" && isDay(one.value)) {
      return { column: one.column, op: "lt", value: dayAfter(one.value) };
    }
    return { column: one.column, op: one.op, value: one.value };
  });
}

const quoted = (name: string) => `"${name.replaceAll('"', '""')}"`;

/**
 * A saved query's SQL with its result filtered: `select * from (<query>) where …`, each value a
 * parameter after the query's own `needs`. Its own parameters are padded to `needs` with nulls,
 * as a read pads them. The query is written again from its tree first (`writtenAgain`), and held
 * whole in its place (`holdQuery`), so that its own end, such as a `-- note`, ends with it. Throws
 * `QueryRefused`.
 */
export async function filteredSql(
  text: string | ToCheckAgain,
  needs: number,
  parameters: readonly unknown[],
  filters: readonly ColumnFilter[],
): Promise<{ text: ToCheckAgain; parameters: unknown[] }> {
  const values: unknown[] = Array.from({ length: needs }, (_, at) => parameters[at] ?? null);
  const bind = (value: unknown) => {
    values.push(value);
    return `$${values.length}`;
  };
  const end = (value: string | number, top: boolean) =>
    typeof value === "number"
      ? `${bind(value)}::numeric`
      : isDay(value)
        ? // A day is whole: at most a day is before the day after it begins.
          top
          ? `(${bind(value)}::date + 1)`
          : `${bind(value)}::date`
        : bind(value);
  const where = filters.map((one) => {
    const at = `vx_f.${quoted(one.column)}`;
    switch (one.op) {
      case "contains":
        return `${at}::text ilike ${bind(`%${String(one.value).replace(/[\\%_]/g, "\\$&")}%`)}`;
      case "in":
        return `${at}::text = any (${bind((one.value as unknown[]).map(String))}::text[])`;
      case "gte":
        return `${at} >= ${end(one.value as string | number, false)}`;
      case "lte":
        return typeof one.value === "string" && isDay(one.value)
          ? `${at} < ${end(one.value, true)}`
          : `${at} <= ${end(one.value as string | number, true)}`;
      case "between": {
        const [from, to] = one.value as [string | number, string | number];
        const below = typeof to === "string" && isDay(to) ? "<" : "<=";
        return `(${at} >= ${end(from, false)} and ${at} ${below} ${end(to, true)})`;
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
