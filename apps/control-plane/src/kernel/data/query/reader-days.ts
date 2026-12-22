import { isCalendarDate } from "@volvel/manifest";
import { startOfDayIn } from "../../zones.js";

/**
 * Days as the reader counts them. A time falls on a day only in some zone, so a day that is
 * compared with a time becomes the moment it begins where the reader is (`dayValue`), and a time
 * that is cut to a day is read on the reader's clock first (`cutToPeriod`). A date column holds a
 * day already, has no zone, and is never moved.
 */

/** A value to compare with a column: a plain day on a column of times as the moment the day begins. */
export function dayValue(type: string, value: unknown, zone: string | undefined): unknown {
  return type === "timestamp" && typeof value === "string" && isCalendarDate(value)
    ? startOfDayIn(value, zone)
    : value;
}

/** SQL for the first day of the period a date or a time falls in. */
export function cutToPeriod(
  column: { type: string; sql: string },
  period: string,
  zone: string,
  bind: (value: unknown) => string,
): string {
  const local =
    column.type === "timestamp" && zone !== "UTC"
      ? `timezone(${bind(zone)}::text, ${column.sql})`
      : column.sql;
  return `date_trunc('${period}', ${local})::date`;
}
