import { parseValue } from "@volvel/ui";

/** One test of a column's value, as the data API takes it, or several joined by and or or. */
export type Condition = { op: string; value: unknown } | { and: Condition[] } | { or: Condition[] };

const RANGED = new Set(["integer", "number", "date", "timestamp"]);
const ROW_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** One value an enum column offers: what a row holds, and what people read. */
export interface Choice {
  value: string;
  label?: string | undefined;
}

/**
 * The value an enum holds for what was typed: a value as it is spelled, or the label people read
 * in its cells ("Checked in" for `checked_in`), in any case. None for anything else.
 */
function offered(typed: string, choices: readonly Choice[] | undefined): string | undefined {
  const wanted = typed.toLowerCase();
  const found =
    choices?.find((one) => one.value === typed) ??
    choices?.find(
      (one) => one.value.toLowerCase() === wanted || one.label?.toLowerCase() === wanted,
    );
  return found?.value;
}

/** The same, with anything else kept as typed. */
const chosen = (typed: string, choices: readonly Choice[] | undefined): string =>
  offered(typed, choices) ?? typed;

/** A whole choice, for a column that has them: "Not started" is that choice, and not "not" and "started". */
function whole(
  type: string,
  typed: string,
  choices: readonly Choice[] | undefined,
): Condition | undefined {
  if (type !== "enum" && type !== "enum_list") return undefined;
  const value = offered(typed, choices);
  return value === undefined ? undefined : { op: type === "enum" ? "eq" : "has", value };
}

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * The day typed in a date and time column, as the moments it goes from and to on the reader's
 * clock: up to, and not with, the start of the next day, which is 23 or 25 hours on when the clocks
 * change. Nothing for text that has a time.
 */
function dayIn(type: string, text: string): { start: string; next: string } | undefined {
  const day = type === "timestamp" ? DAY.exec(text.trim()) : null;
  if (!day) return undefined;
  // A day that does not exist is refused in the words for one.
  parseValue("date", text);
  // Where the clocks change at midnight, the first moment of the day is 01:00.
  const starts = (more: number) =>
    new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3]) + more).toISOString();
  return { start: starts(0), next: starts(1) };
}

/** A comparison with what was typed. With a day of a date and time column, the whole day counts. */
function compare(type: string, op: "gte" | "lte" | "gt" | "lt", text: string): Condition {
  const day = dayIn(type, text);
  if (!day) return { op, value: parseValue(type, text) };
  if (op === "lte") return { op: "lt", value: day.next };
  if (op === "gt") return { op: "gte", value: day.next };
  return { op, value: day.start };
}

/** One test, with no `|`: text to look for, a comparison, a range, a negation, or empty. */
function single(type: string, trimmed: string, choices?: readonly Choice[]): Condition {
  const named = whole(type, trimmed, choices);
  if (named) return named;
  if (/^(!\s*empty|!\s*null|not\s+empty|not\s+null)$/i.test(trimmed))
    return { op: "is_null", value: false };
  if (/^(empty|null)$/i.test(trimmed)) return { op: "is_null", value: true };
  // `!~x`, or `not containing x`: text that does not hold x anywhere.
  const without = /^(?:!~|not\s+containing\s+)\s*(.+)$/i.exec(trimmed);
  if (without) {
    if (type !== "text" && type !== "reference")
      throw new Error("Only text, or a row of another table, can be searched with !~.");
    return { op: "not_contains", value: (without[1] as string).trim() };
  }
  const negated = /^(?:!=|!|not\s+)\s*(.+)$/i.exec(trimmed);
  // A row of another table is named by its key, its name or its ID: the server finds which.
  if (negated && type === "reference") return { op: "ne", value: (negated[1] as string).trim() };
  if (type === "reference")
    return ROW_ID.test(trimmed) ? { op: "eq", value: trimmed } : { op: "contains", value: trimmed };
  if (negated) {
    if (type === "enum_list")
      throw new Error("A list cannot be searched with not. Search for a value it has.");
    if (type === "json") throw new Error("JSON can only be tested for empty.");
    if (type === "enum") return { op: "ne", value: chosen((negated[1] as string).trim(), choices) };
    const day = dayIn(type, negated[1] as string);
    if (day)
      return {
        or: [
          { op: "lt", value: day.start },
          { op: "gte", value: day.next },
        ],
      };
    return { op: "ne", value: parseValue(type, negated[1] as string) };
  }
  if (type === "text") return { op: "contains", value: trimmed };
  // An enum is found by a value spelled out, a list by one value it has.
  if (type === "enum") return { op: "eq", value: chosen(trimmed, choices) };
  if (type === "enum_list") return { op: "has", value: chosen(trimmed, choices) };
  const compared = /^(>=|<=|>|<)\s*(.+)$/.exec(trimmed);
  if (compared) {
    const op = ({ ">=": "gte", "<=": "lte", ">": "gt", "<": "lt" } as const)[compared[1] as ">"];
    return compare(type, op, compared[2] as string);
  }
  // A range, both ends included: 10..20, or 2026-01-01..2026-03-31. One end may be left open.
  const range = RANGED.has(type) ? /^(.*?)\s*\.\.\s*(.*)$/.exec(trimmed) : null;
  if (range && (range[1] || range[2])) {
    const ends: Condition[] = [];
    if (range[1]) ends.push(compare(type, "gte", range[1]));
    if (range[2]) ends.push(compare(type, "lte", range[2]));
    return ends.length === 1 ? (ends[0] as Condition) : { and: ends };
  }
  const day = dayIn(type, trimmed);
  if (day)
    return {
      and: [
        { op: "gte", value: day.start },
        { op: "lt", value: day.next },
      ],
    };
  return { op: "eq", value: parseValue(type, trimmed) };
}

/**
 * What was typed in a filter box, as the condition the data API takes, or nothing for an empty
 * box. Throws a message for text that cannot be read as the column's type.
 *
 * - text to look for; `empty`; `!empty` for any value
 * - `> 100`, `>= 100`, `< 100`, `<= 100`; a range `10..20`, or `10..` and `..20`
 * - `!x` for rows that are not exactly x; `!~x` for text that does not hold x
 * - `a | b` for rows that are a or b
 *
 * A choice named like one of these forms ("Not started", "Empty") is that choice. A day in a date
 * and time column is the whole day, where the reader is.
 */
export function toFilter(
  type: string,
  text: string,
  choices?: readonly Choice[],
): Condition | null {
  const trimmed = text.trim();
  if (trimmed === "") return null;
  const named = whole(type, trimmed, choices);
  if (named) return named;
  const alternatives = trimmed
    .split("|")
    .map((one) => one.trim())
    .filter(Boolean);
  if (alternatives.length <= 1) return single(type, alternatives[0] ?? trimmed, choices);
  const each = alternatives.map((one) => single(type, one, choices));
  // Values to be any of, for a kind that is compared whole: one test, not several.
  if (each.every((one) => "op" in one && one.op === "eq"))
    return { op: "in", value: each.map((one) => (one as { value: unknown }).value) };
  return { or: each };
}

/** A condition on a column, with the column named in each test it is made of. */
export function filterNode(column: string, condition: Condition): object {
  if ("and" in condition) return { and: condition.and.map((one) => filterNode(column, one)) };
  if ("or" in condition) return { or: condition.or.map((one) => filterNode(column, one)) };
  return { column, ...condition };
}
