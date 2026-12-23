/**
 * A table's columns as its reader sets them (#731, #735): the filters typed under its headings,
 * and the order and widths a person keeps. Shared by the views that draw tables, the hosts that
 * keep what was set, the frame protocol and the server that filters.
 */

/** How a column filter compares. */
export const COLUMN_FILTER_OPS = ["contains", "in", "gte", "lte", "between"] as const;
/** One of `COLUMN_FILTER_OPS`. */
export type ColumnFilterOp = (typeof COLUMN_FILTER_OPS)[number];

/**
 * One filter a reader set on a column of a table:
 * - `contains`: text found in the value, whatever its capitals (a reference: in the name of the row it points to);
 * - `in`: one of a few values (a status, yes or no);
 * - `gte`, `lte`: a number or a day, at least or at most;
 * - `between`: `[from, to]`, both included; for days, both days whole.
 */
export interface ColumnFilter {
  column: string;
  op: ColumnFilterOp;
  value: string | number | boolean | readonly (string | number | boolean)[];
}

/** The most filters one table takes at once. */
export const MAX_COLUMN_FILTERS = 20;
/** The most values an `in` filter takes. */
export const MAX_FILTER_VALUES = 50;
/** The longest text a filter looks for. */
export const MAX_FILTER_TEXT = 200;
/** The most words a page's search is given: each must be found, so more only slows the reading. */
export const MAX_SEARCH_WORDS = 10;

const scalar = (value: unknown): value is string | number | boolean =>
  (typeof value === "string" && value.length <= MAX_FILTER_TEXT) ||
  (typeof value === "number" && Number.isFinite(value)) ||
  typeof value === "boolean";

/** Why `value` is not a list of column filters, or nothing when it is one. */
export function columnFiltersProblem(value: unknown): string | undefined {
  if (!Array.isArray(value)) return "the filters must be a list";
  if (value.length > MAX_COLUMN_FILTERS)
    return `a table takes at most ${MAX_COLUMN_FILTERS} filters`;
  for (const [at, one] of value.entries()) {
    if (typeof one !== "object" || one === null || Array.isArray(one))
      return `filter ${at + 1} is not an object`;
    const { column, op, value: given } = one as Record<string, unknown>;
    if (typeof column !== "string" || !/^[a-zA-Z_][a-zA-Z0-9_.]{0,130}$/.test(column))
      return `filter ${at + 1} names no column`;
    if (!COLUMN_FILTER_OPS.includes(op as ColumnFilterOp))
      return `filter ${at + 1} compares by "${String(op)}", which is not one of ${COLUMN_FILTER_OPS.join(", ")}`;
    if (op === "contains") {
      if (typeof given !== "string" || given.trim() === "" || given.length > MAX_FILTER_TEXT)
        return `filter ${at + 1} needs text to look for`;
    } else if (op === "in") {
      if (
        !Array.isArray(given) ||
        given.length === 0 ||
        given.length > MAX_FILTER_VALUES ||
        !given.every(scalar)
      )
        return `filter ${at + 1} needs a list of 1 to ${MAX_FILTER_VALUES} values`;
    } else if (op === "between") {
      if (
        !Array.isArray(given) ||
        given.length !== 2 ||
        !given.every((end) => typeof end === "number" || typeof end === "string") ||
        typeof given[0] !== typeof given[1]
      )
        return `filter ${at + 1} needs two ends of the same kind`;
    } else if (typeof given !== "number" && typeof given !== "string") {
      return `filter ${at + 1} needs a number or a day`;
    }
  }
  return undefined;
}

/** The column filters a text holds (as JSON), or none when it holds none that are valid. */
export function readColumnFilters(text: string | null | undefined): ColumnFilter[] {
  if (!text) return [];
  try {
    const value: unknown = JSON.parse(text);
    return columnFiltersProblem(value) === undefined ? (value as ColumnFilter[]) : [];
  } catch {
    return [];
  }
}

/** What a person keeps of a table's columns: their order, their widths in pixels, or both. */
export interface KeptColumns {
  order?: readonly string[];
  widths?: Readonly<Record<string, number>>;
}

/** The longest a preference key may be. */
const MAX_KEY = 120;
const PREFIX = "columns:";

/** A short hash of a text, in base 36: for a place too long for a key. */
function hashOf(text: string): string {
  // FNV-1a, 32 bits, twice with two seeds: 64 bits are enough to tell places apart.
  let a = 0x811c9dc5;
  let b = 0x01000193 ^ 0x5bd1e995;
  for (let at = 0; at < text.length; at++) {
    const code = text.charCodeAt(at);
    a = Math.imul(a ^ code, 0x01000193) >>> 0;
    b = Math.imul(b ^ code, 0x5bd1e995) >>> 0;
  }
  return `${a.toString(36)}${b.toString(36)}`;
}

/**
 * The preference key a table's columns are kept under, for one person: `columns:<where>`, where
 * `where` is the table's place, its parts joined by slashes (`app`, the interface, the page and
 * the widget; `dashboard`, its id and the widget; `console` and the list). The parts are written
 * in lowercase, with anything a key cannot hold made a dash. A place too long for a key keeps
 * its first part and a hash of the rest.
 */
export function columnsKey(...where: readonly string[]): string {
  const place = where
    .map((part) => {
      let clean = part
        .toLowerCase()
        .replace(/[^a-z0-9_./-]+/g, "-")
        .replace(/^[^a-z0-9]+/, "");
      // Trailing slashes, cut by hand: a pattern anchored at the end is slow on many slashes.
      let end = clean.length;
      while (end > 0 && clean[end - 1] === "/") end -= 1;
      clean = clean.slice(0, end);
      return clean;
    })
    .filter((part) => part !== "")
    .join("/");
  const key = `${PREFIX}${place}`;
  if (key.length <= MAX_KEY && place !== "") return key;
  const [first = "x"] = place.split("/");
  return `${PREFIX}${first.slice(0, 40)}/${hashOf(place)}`;
}

/**
 * The columns in the order a person kept, with the author's changes since: a column the author
 * added since goes in its author's place (where it is in the author's order, or last when the
 * person's order is shorter), and one the author removed is dropped. With nothing kept, the
 * author's order.
 */
export function orderedColumns(author: readonly string[], kept: readonly string[] | undefined) {
  if (!kept || kept.length === 0) return [...author];
  const known = new Set(author);
  const order = [...new Set(kept)].filter((name) => known.has(name));
  author.forEach((name, at) => {
    if (!order.includes(name)) order.splice(Math.min(at, order.length), 0, name);
  });
  return order;
}

/** The order with one column moved one place left (`-1`) or right (`1`); the same order when it can't move. */
export function movedColumn(order: readonly string[], column: string, by: -1 | 1): string[] {
  const at = order.indexOf(column);
  const to = at + by;
  if (at < 0 || to < 0 || to >= order.length) return [...order];
  const next = [...order];
  next.splice(at, 1);
  next.splice(to, 0, column);
  return next;
}

/** The order with a column put before another (`before` left out: at the end). */
export function droppedColumn(
  order: readonly string[],
  column: string,
  before: string | undefined,
): string[] {
  const next = order.filter((name) => name !== column);
  const at = before === undefined ? -1 : next.indexOf(before);
  if (at < 0) next.push(column);
  else next.splice(at, 0, column);
  return next;
}
