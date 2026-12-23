/**
 * JSON whose numbers a double cannot hold. `JSON.parse` makes each number a double, so an ID of 19
 * digits becomes another ID and nothing says so. These functions find such numbers in the text, and
 * write a value back with the numbers its text had.
 *
 * Exported as `@volvel/widgets/internal/json`, for Volvel's own packages: it is not documented, and
 * it can change in any version.
 */

/** A number that reading the JSON changed: where it is, and what the text has. */
export interface RoundedNumber {
  /** Where the number is in the value, as a JSON Pointer: `/owner/ids/0`. Empty when it is the value itself. */
  path: string;
  /** The number as the text has it: `1234567890123456789`. */
  number: string;
}

/** A number's digits and its power of ten, so that 1.0, 1 and 10e-1 are one text. */
function decimal(text: string): string {
  const [mantissa = "", exponent = "0"] = text.toLowerCase().split("e");
  const [whole = "", fraction = ""] = mantissa.replace("-", "").split(".");
  const digits = `${whole}${fraction}`.replace(/^0+/, "");
  const kept = digits.replace(/0+$/, "");
  if (kept === "") return "0";
  const power = Number(exponent) - fraction.length + digits.length - kept.length;
  return `${text.startsWith("-") ? "-" : ""}${kept}e${power}`;
}

/** Whether a number written as `text` is another number once it is read and written again. */
export function isRounded(text: string): boolean {
  if (text.length <= 15 && !/e/i.test(text)) return false;
  const written = String(Number(text));
  return written !== text && decimal(written) !== decimal(text);
}

/** A key as a JSON Pointer writes it. */
const escapedKey = (key: string) => key.replaceAll("~", "~0").replaceAll("/", "~1");

/** Where the string that begins at `from` ends: past the quote that no backslash makes a letter of it. */
function afterString(text: string, from: number): number {
  let end = text.indexOf('"', from + 1);
  while (end > 0) {
    let slashes = 0;
    while (text.charCodeAt(end - 1 - slashes) === 92) slashes++;
    if (slashes % 2 === 0) return end + 1;
    end = text.indexOf('"', end + 1);
  }
  return text.length;
}

/** The fewest characters of a number that a double may not hold: 16 digits. */
const LONG = 16;
const isDigit = (code: number) => (code >= 48 && code <= 57) || code === 46;

/**
 * Whether the text has a run of digits long enough to be such a number. It is asked of every JSON
 * value that is read, so it looks at one character in 16: a run of 16 has one of them.
 */
function hasLongRun(text: string): boolean {
  for (let at = LONG - 1; at < text.length; at += LONG) {
    if (!isDigit(text.charCodeAt(at))) continue;
    let start = at;
    let end = at + 1;
    while (start > 0 && isDigit(text.charCodeAt(start - 1))) start--;
    while (end < text.length && isDigit(text.charCodeAt(end))) end++;
    if (end - start >= LONG) return true;
  }
  return false;
}

/** The end of the number, as JSON writes one, that begins at `from`. */
function afterNumber(text: string, from: number): number {
  let at = from + 1;
  for (; at < text.length; at++) {
    const code = text.charCodeAt(at);
    // A digit, and `.`, `-`, `+`, `e` and `E`.
    if (!isDigit(code) && code !== 45 && code !== 43 && code !== 101 && code !== 69) break;
  }
  return at;
}

/**
 * The numbers in valid JSON `text` that `JSON.parse` changes, in their order, at most `most`. The
 * value is compared and not its length: 1.0, 1e2 and 0.1 are not changed. A JSON value of 100 KB
 * is walked for each row of a page, so this makes nothing for what it does not find.
 */
export function roundedNumbers(text: string, most = Number.POSITIVE_INFINITY): RoundedNumber[] {
  const found: RoundedNumber[] = [];
  /** Each object or list around the place: the index in a list, or where the key is in the text. */
  const around: { list: boolean; index: number; end: number }[] = [];
  let isKey = false;
  let at = 0;
  while (at < text.length) {
    const code = text.charCodeAt(at);
    const inside = around[around.length - 1];
    if (code === 34) {
      const end = afterString(text, at);
      if (isKey && inside) {
        inside.index = at;
        inside.end = end;
        isKey = false;
      }
      at = end;
    } else if (code === 45 || isDigit(code)) {
      const end = afterNumber(text, at);
      // A number of up to four characters is what it is: 1e99 is the largest.
      const number = end - at > 4 ? text.slice(at, end) : "";
      if (number && isRounded(number)) {
        const path = around
          .map(({ list, index, end }) =>
            list ? `/${index}` : `/${escapedKey(JSON.parse(text.slice(index, end)) as string)}`,
          )
          .join("");
        found.push({ path, number });
        if (found.length >= most) return found;
      }
      at = end;
    } else {
      if (code === 123 || code === 91) {
        isKey = code === 123;
        around.push({ list: !isKey, index: 0, end: 0 });
      } else if (code === 125 || code === 93) {
        around.pop();
        isKey = false;
      } else if (code === 44 && inside) {
        if (inside.list) inside.index++;
        else isKey = true;
      }
      at++;
    }
  }
  return found;
}

/** By an object or a list as read: the numbers in it that reading changed. The value is all that names it. */
const changed = new WeakMap<object, readonly RoundedNumber[]>();

const isObject = (value: unknown): value is object => typeof value === "object" && value !== null;

/** Reads JSON, and keeps which numbers of an object or a list that changed. Throws when it is no JSON. */
export function readJson(text: string): unknown {
  const value: unknown = JSON.parse(text);
  // A short number whose power of ten no double has (1e400) is not looked for here: it would be a
  // walk through every value, and neither `jsonb` nor MySQL gives one.
  if (isObject(value) && hasLongRun(text)) {
    const numbers = roundedNumbers(text);
    if (numbers.length > 0) changed.set(value, numbers);
  }
  return value;
}

/**
 * Reads JSON as `readJson` does, for a database's driver. JSON that is a changed number itself
 * comes as a `Number` object, since a plain number has nothing to be known by: whoever makes the
 * row takes the number out of it. It is written as JSON as the plain number is.
 */
export function readJsonValue(text: string): unknown {
  const value = readJson(text);
  if (typeof value !== "number") return value;
  const numbers = roundedNumbers(text);
  if (numbers.length === 0) return value;
  const kept = Object(value) as object;
  changed.set(kept, numbers);
  return kept;
}

/** The numbers in a value that were changed when it was read, by `readJson` or on the server (`keepRounded`). */
export const roundedOf = (value: unknown): readonly RoundedNumber[] =>
  (isObject(value) && changed.get(value)) || [];

/** What stands for the number at an index while the value is written: no text that a person types. */
const HELD = /"\\u0001(\d+)\\u0001"/g;

/** A value as JSON text, with the numbers its own text had where reading changed them. */
export function exactJson(value: unknown, indent?: number, rounded = roundedOf(value)): string {
  if (rounded.length === 0) return JSON.stringify(value, null, indent) ?? "";
  const root = { value: structuredClone(value) };
  rounded.forEach(({ path }, index) => {
    const keys = path.split("/").map((key) => key.replaceAll("~1", "/").replaceAll("~0", "~"));
    keys[0] = "value";
    const last = keys.pop() as string;
    let inside: unknown = root;
    for (const key of keys) inside = isObject(inside) ? Reflect.get(inside, key) : undefined;
    if (isObject(inside) && Object.hasOwn(inside, last)) {
      Reflect.set(inside, last, `\u0001${index}\u0001`);
    }
  });
  const text = JSON.stringify(root.value, null, indent) ?? "";
  return text.replace(HELD, (held, index) => rounded[Number(index)]?.number ?? held);
}

/**
 * The numbers that were rounded in one JSON value of the rows of an answer: `row` is the row's
 * place among the rows sent, from 0. `more` says that the value has others, which are not named.
 */
export interface RoundedValue {
  row: number;
  column: string;
  numbers: RoundedNumber[];
  more?: boolean;
}

/**
 * Keeps what the server said of the rows it sent, so that `exactJson` writes their values with the
 * numbers the database has. A value that is a rounded number itself is replaced by an object that
 * stands for it: a number cannot be told from another.
 */
export function keepRounded(
  rows: readonly Record<string, unknown>[],
  rounded: readonly RoundedValue[] | undefined,
): void {
  for (const { row: at, column, numbers } of rounded ?? []) {
    const row = rows[at];
    if (!row) continue;
    if (!isObject(row[column])) row[column] = {};
    changed.set(row[column] as object, numbers);
  }
}

/** What is wrong with a JSON text that would be saved as another number, or nothing. */
export function longNumberProblem(text: string): string | undefined {
  const [first] = roundedNumbers(text, 1);
  if (!first) return undefined;
  const place = first.path === "" ? "" : ` at ${first.path.slice(1).replaceAll("/", ".")}`;
  return `The number ${first.number}${place} has too many digits to save as a number. To save it as text, put it in quotes.`;
}

/** The most characters of the header `volvel-rounded`: proxies refuse long headers. */
const HEADER = 4000;

/**
 * Says the rounded numbers of an answer that is one row in a header, because the keys of the answer
 * are the row's columns: `/extra/id=1234567890123456789`, with the column first. It ends with `...`
 * when there are more than a header can hold.
 */
export function roundedHeader(values: readonly RoundedValue[]): string {
  let header = "";
  for (const { column, numbers } of values) {
    for (const { path, number } of numbers) {
      const place = `/${escapedKey(column)}${path}`.split("/").map(encodeURIComponent).join("/");
      const next = `${header ? `${header}, ` : ""}${place}=${number}`;
      if (next.length > HEADER) return `${header}${header ? ", " : ""}...`;
      header = next;
    }
  }
  return header;
}

/** What a `volvel-rounded` header says, for `keepRounded` of the one row it came with. */
export function fromRoundedHeader(header: string | null): RoundedValue[] {
  const byColumn = new Map<string, RoundedNumber[]>();
  for (const one of (header ?? "").split(", ")) {
    const [place = "", number] = one.split("=");
    const [, column, ...rest] = place.split("/").map(decodeURIComponent);
    if (column === undefined || number === undefined) continue;
    const name = column.replaceAll("~1", "/").replaceAll("~0", "~");
    const numbers = byColumn.get(name) ?? [];
    numbers.push({ path: rest.map((key) => `/${key}`).join(""), number });
    byColumn.set(name, numbers);
  }
  return [...byColumn].map(([column, numbers]) => ({ row: 0, column, numbers }));
}

/** `keepRounded` for an answer of the API: a page of rows, or what a widget's inputs were given. It gives the answer back. */
export function keepAnswer<T>(answer: T): T {
  if (!isObject(answer)) return answer;
  const { items, rounded, inputs } = answer as {
    items?: Record<string, unknown>[];
    rounded?: RoundedValue[];
    inputs?: Record<
      string,
      {
        rows?: Record<string, unknown>[];
        record?: Record<string, unknown>;
        rounded?: RoundedValue[];
      }
    >;
  };
  if (Array.isArray(items) && Array.isArray(rounded)) keepRounded(items, rounded);
  if (!isObject(inputs)) return answer;
  for (const { rows, record, rounded } of Object.values(inputs)) {
    if (rounded) keepRounded(rows ?? (record ? [record] : []), rounded);
  }
  return answer;
}
