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
  const digits = `${whole}${fraction}`;
  let from = 0;
  let to = digits.length;
  while (from < to && digits.charCodeAt(from) === 48) from++;
  while (to > from && digits.charCodeAt(to - 1) === 48) to--;
  if (from === to) return "0";
  const power = Number(exponent) - fraction.length + digits.length - to;
  return `${text.startsWith("-") ? "-" : ""}${digits.slice(from, to)}e${power}`;
}

/**
 * Whether a number written as `text` is another number once it is read. Some programs write a
 * double with 17 digits, and 0.1 is then 0.10000000000000001: that is the same double, not another.
 */
export function isRounded(text: string): boolean {
  if (text.length <= 15 && !/e/i.test(text)) return false;
  const value = Number(text);
  if (!Number.isFinite(value)) return true;
  const written = String(value);
  if (written === text) return false;
  const number = decimal(text);
  return number !== decimal(written) && number !== decimal(value.toPrecision(17));
}

/** A key as a JSON Pointer writes it. */
export const escapedKey = (key: string) => key.replaceAll("~", "~0").replaceAll("/", "~1");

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
export function hasLongRun(text: string): boolean {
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

/** What is named of the numbers found in one JSON text: how many, and how long a path and a number. */
const MOST = { numbers: 1000, path: 1000, digits: 1000 };

/**
 * What the search for long numbers may still do for one answer, or for one request: it is spent by
 * each number that is found, its digits, the characters of its path, and the objects and lists
 * around it. Many values that are each within the limits are not many times the work.
 */
export interface Work {
  left: number;
}

/** The work of one answer, or of one request. */
export const newWork = (): Work => ({ left: 1_000_000 });

/** The numbers found in a JSON text. */
export interface Found {
  numbers: RoundedNumber[];
  /** There is one more, or more than one, that `numbers` does not name: the search ended there. */
  more?: boolean;
  /** Where the first one is that is not named, as far as the path may be long. */
  at?: string;
}

/** An object or a list in which numbers were found, or one such number. */
interface Branch {
  /** How long the path to it is. */
  length: number;
  inside: Map<string, Branch>;
  number?: string;
}

/** An object or a list around a place in a text. */
interface Around {
  list: boolean;
  /** The index in a list; in an object, where the key begins. */
  index: number;
  /** Where the key ends. */
  end: number;
  /** The key, once it was asked for. */
  key?: string;
  /** What was found in it, once something was. */
  branch?: Branch;
}

/** Where a place is: its keys, by how deep they are, and how many. */
export interface Place {
  depth: number;
  key(at: number): string;
}

const grow = (from: Branch, key: string): Branch => {
  const branch: Branch = { length: from.length + 1 + escapedKey(key).length, inside: new Map() };
  from.inside.set(key, branch);
  return branch;
};

/** The numbers under a branch. The path of what is around several is made once. */
function numbersUnder(root: Branch): RoundedNumber[] {
  const numbers: RoundedNumber[] = [];
  const open: [Branch, string][] = [[root, ""]];
  while (open.length > 0) {
    const [branch, path] = open.pop() as [Branch, string];
    if (branch.number !== undefined) numbers.push({ path, number: branch.number });
    const inside: [Branch, string][] = [];
    for (const [key, one] of branch.inside) inside.push([one, `${path}/${escapedKey(key)}`]);
    while (inside.length > 0) open.push(inside.pop() as [Branch, string]);
  }
  return numbers;
}

/**
 * The numbers in valid JSON `text` that `JSON.parse` changes, in their order. The value is compared
 * and not its length: 1.0, 1e2 and 0.1 are not changed. With `wanted`, only those in the places it
 * says yes to. The search ends at the first number past the limits (`MOST`, and what is left of
 * `work`). With no work left it says only whether there is one.
 */
export function findRounded(
  text: string,
  {
    most = MOST.numbers,
    wanted,
    work = newWork(),
  }: { most?: number; wanted?: (place: Place) => boolean; work?: Work } = {},
): Found {
  const root: Branch = { length: 0, inside: new Map() };
  const around: Around[] = [];
  /** How many were found, also those that a later key of the same name took out again. */
  let count = 0;
  const keyOf = (one: Around): string => {
    if (one.list) return String(one.index);
    one.key ??= JSON.parse(text.slice(one.index, one.end)) as string;
    return one.key;
  };
  /** Keeps a number that is found at the place, or says that it is past a limit. */
  const keepHere = (number: string): boolean => {
    count++;
    work.left -= 1 + number.length;
    if (count > most || number.length > MOST.digits || around.length > MOST.path) return false;
    // What is around a number is made once: go on from the innermost that is there already.
    let from = around.length;
    while (from > 0 && !around[from - 1]?.branch) from--;
    let branch = root;
    for (const one of around.slice(Math.max(from - 1, 0))) {
      one.branch ??= branch;
      // A key can be written with six characters for one (`\u0061`).
      if (!one.list && one.end - one.index > 6 * MOST.path + 2) return false;
      work.left--;
      branch = grow(one.branch, keyOf(one));
      if (branch.length > MOST.path) return false;
    }
    work.left -= branch.length;
    if (work.left < 0) return false;
    branch.number = number;
    return true;
  };
  /** As much of the path to the place as is not too long. */
  const near = (): string => {
    let path = "";
    for (const one of around) {
      if (!one.list && one.end - one.index > MOST.path) break;
      const next = `${path}/${escapedKey(keyOf(one))}`;
      if (next.length > MOST.path) break;
      path = next;
    }
    return path;
  };
  const place: Place = {
    get depth() {
      return around.length;
    },
    key: (at) => {
      const one = around[at];
      return one ? keyOf(one) : "";
    },
  };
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
        delete inside.key;
        isKey = false;
        // A key that comes twice has its last value: what was found under the first is not there.
        if (inside.branch && inside.branch.inside.size > 0) {
          inside.branch.inside.delete(keyOf(inside));
        }
      }
      at = end;
    } else if (code === 45 || isDigit(code)) {
      const end = afterNumber(text, at);
      // A number of up to four characters is what it is: 1e99 is the largest.
      const number = end - at > 4 ? text.slice(at, end) : "";
      if (number && isRounded(number) && (!wanted || wanted(place))) {
        // One past a limit is not named, and neither is any after it.
        if (work.left <= 0 || !keepHere(number)) {
          return { numbers: numbersUnder(root), more: true, at: near() };
        }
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
  return { numbers: numbersUnder(root) };
}

/** JSON text without the space between its parts, and with each number and each text as it is. */
function compact(text: string): string {
  let out = "";
  let from = 0;
  let at = 0;
  while (at < text.length) {
    const code = text.charCodeAt(at);
    if (code === 34) at = afterString(text, at);
    else if (code === 32 || code === 10 || code === 13 || code === 9) {
      out += text.slice(from, at);
      at++;
      from = at;
    } else at++;
  }
  return out + text.slice(from);
}

/**
 * By an object or a list as read: the text it was read from, or what the server said of it. The
 * value is all that names it, so a copy of the value has nothing here.
 */
interface Kept {
  text?: string;
  found?: Found;
  changed?: boolean;
}
const kept = new WeakMap<object, Kept>();
/** Whether anything was ever kept: most pages never have such a number. */
let anyKept = false;
const keep = (value: object, what: Kept) => {
  kept.set(value, what);
  anyKept = true;
};

const isObject = (value: unknown): value is object => typeof value === "object" && value !== null;

/**
 * Reads JSON. The text of an object or a list that may have a long number is kept, and is looked
 * through only when it is asked for (`foundIn`). Throws when it is no JSON.
 */
export function readJson(text: string): unknown {
  const value: unknown = JSON.parse(text);
  // A short number whose power of ten no double has (1e400) is not looked for here: it would be a
  // walk through every value, and neither `jsonb` nor MySQL gives one.
  if (isObject(value) && hasLongRun(text)) keep(value, { text });
  return value;
}

/**
 * Reads JSON as `readJson` does, for a database's driver. JSON that is a changed number itself
 * comes as a `Number` object, since a plain number has nothing to be known by: whoever makes the
 * row takes the number out of it. It is written as JSON as the plain number is.
 */
export function readJsonValue(text: string): unknown {
  const value = readJson(text);
  if (typeof value !== "number" || !isRounded(text.trim())) return value;
  const number = Object(value) as object;
  keep(number, { text });
  return number;
}

/**
 * The numbers in a value that were changed when it was read, here or on the server (`keepRounded`).
 * `work` is what is left for the answer that the value is part of.
 */
export function foundIn(value: unknown, work?: Work): Found {
  const one = isObject(value) ? kept.get(value) : undefined;
  if (!one) return { numbers: [] };
  one.found ??= findRounded(one.text ?? "", work ? { work } : {});
  return one.found;
}

/** The ones of them that are named. */
export const roundedOf = (value: unknown): readonly RoundedNumber[] => foundIn(value).numbers;

/** Whether reading changed a number in a value. It names none, and ends at the first. */
export function isChanged(value: unknown): boolean {
  const one = isObject(value) ? kept.get(value) : undefined;
  if (!one) return false;
  if (one.found) return one.found.numbers.length > 0 || one.found.more === true;
  one.changed ??= findRounded(one.text ?? "", { most: 0 }).more === true;
  return one.changed;
}

/**
 * Whether a value, or anything in it, has a number that reading changed. Two such values can look
 * the same and stand for different numbers, so neither may take the place of the other.
 */
export function holdsChanged(value: unknown): boolean {
  if (!anyKept) return false;
  const open: unknown[] = [value];
  while (open.length > 0) {
    const one = open.pop();
    if (!isObject(one)) continue;
    if (isChanged(one)) return true;
    for (const inside of Object.values(one)) if (isObject(inside)) open.push(inside);
  }
  return false;
}

/**
 * The same value with each changed number as text, for a reader that has no other way to be told.
 * Nothing when it has more of them than are named: the others would be wrong without a word.
 */
export function withNumbersAsText(value: unknown, work: Work): { value: unknown } | undefined {
  const { numbers, more } = foundIn(value, work);
  if (more) return undefined;
  return { value: numbers.length > 0 ? put(value, numbers, (one) => one.number) : value };
}

/** A copy of a value with something else in the place of each number. */
function put(
  value: unknown,
  numbers: readonly RoundedNumber[],
  what: (one: RoundedNumber, index: number) => string,
): unknown {
  const root = { value: structuredClone(value) };
  numbers.forEach((one, index) => {
    const keys = keysOf(one.path);
    keys[0] = "value";
    const last = keys.pop() as string;
    const inside = within(root, keys);
    if (isObject(inside) && Object.hasOwn(inside, last))
      Reflect.set(inside, last, what(one, index));
  });
  return root.value;
}

/** The keys of a JSON Pointer. The first is empty: a path begins with a slash. */
const keysOf = (path: string) =>
  path.split("/").map((key) => key.replaceAll("~1", "/").replaceAll("~0", "~"));

const within = (value: unknown, keys: readonly string[]): unknown => {
  let inside = value;
  for (const key of keys) {
    inside = isObject(inside) && Object.hasOwn(inside, key) ? Reflect.get(inside, key) : undefined;
  }
  return inside;
};

/** What a value has at a path (a JSON Pointer), or nothing. */
export const valueAt = (value: unknown, path: string): unknown =>
  within(value, keysOf(path).slice(1));

/** What a text starts with when some numbers in it can be rounded: it is then no JSON. */
const NOT_EXACT = "Numbers here can be rounded: ";

/**
 * A value as JSON text, with the numbers its own text had where reading changed them. When the
 * server did not name them all, the text says so before the value: a rounded number that looks
 * exact is one that somebody copies.
 */
export function exactJson(value: unknown, indent?: number): string {
  const plain = JSON.stringify(value, null, indent) ?? "";
  if (!isChanged(value)) return plain;
  const text = kept.get(value as object)?.text;
  if (text !== undefined && indent === undefined) return compact(text);
  const { numbers, more } = foundIn(value);
  const written = jsonWith(value, numbers, indent);
  return more ? NOT_EXACT + written : written;
}

/** A value as JSON text, with these numbers in their places. */
export function jsonWith(
  value: unknown,
  numbers: readonly RoundedNumber[],
  indent?: number,
): string {
  const plain = JSON.stringify(value, null, indent) ?? "";
  if (numbers.length === 0) return plain;
  // What holds a number's place is text that the value does not have.
  let mark = "";
  do mark += Math.random().toString(36).slice(2);
  while (plain.includes(mark));
  const held = put(value, numbers, (_one, index) => `${mark}:${index}`);
  return (JSON.stringify(held, null, indent) ?? "").replace(
    new RegExp(`"${mark}:(\\d+)"`, "g"),
    (all, index) => numbers[Number(index)]?.number ?? all,
  );
}

/**
 * One JSON value of an answer, with the numbers in it that the answer could not give exactly. A
 * `RoundedNumber` is one such number.
 */
export interface RoundedValue {
  /** The row's place in the rows of the answer, from 0. It is 0 for a record. */
  row: number;
  /** The column's name. */
  column: string;
  /** Each number: where it is in the value, and the exact number as text. */
  numbers: RoundedNumber[];
  /** The value has other such numbers, which are not named. `numbers` can then be empty. */
  more?: boolean;
}

/**
 * Keeps what the server said of the rows it sent, so that `exactJson` writes their values with the
 * numbers the database has. A value that is a rounded number itself becomes a `Number` object: a
 * plain number has nothing to be known by.
 */
export function keepRounded(
  rows: readonly (Record<string, unknown> | unknown[])[],
  rounded: readonly RoundedValue[] | undefined,
  columns?: readonly { name: string }[],
): void {
  for (const { row: at, column, numbers, more } of rounded ?? []) {
    const row = rows[at];
    if (!row) continue;
    // A query's rows are lists, in the order of its columns. The server names no numbers of columns
    // that have one name between them, so what it says of the name is true of each.
    const places = columns
      ? columns.flatMap(({ name }, index) => (name === column ? [String(index)] : []))
      : [column];
    for (const place of places) {
      const value: unknown = Reflect.get(row, place);
      if (value === null || value === undefined) continue;
      if (!isObject(value)) Reflect.set(row, place, Object(value));
      const held = Reflect.get(row, place) as object;
      keep(held, { found: { numbers, ...(more ? { more } : {}) } });
    }
  }
}

/** Why a number of a JSON text cannot be saved. */
const whyNot = (number: string): string => {
  const value = Number(number);
  if (!Number.isFinite(value)) return "is larger than a number in JSON can be here";
  if (value === 0) return "is closer to 0 than a number in JSON can be here";
  return "has too many digits to save as a number";
};

/** The text of a number for a message: not all of a very long one. */
export const shortNumber = (number: string) =>
  number.length > 60 ? `${number.slice(0, 60)}...` : number;

/** What to say of a number that would be saved as another one. */
export const numberProblem = (number: string, place = "") =>
  `The number ${shortNumber(number)}${place} ${whyNot(number)}. To save it as text, put it in quotes.`;

/** Why a number that a person typed cannot be saved, when it would be saved as another one. */
export function typedNumberProblem(typed: string): string | undefined {
  const text = typed.trim().replace(/^\+/, "");
  if (!isRounded(text)) return undefined;
  const value = Number(text);
  if (!Number.isFinite(value)) return "This number is too large to save.";
  if (value === 0) return "This number is too close to 0 to save.";
  return "This number has too many digits to save as you typed it.";
}

/** Why a value cannot be changed as text, when that text would not have each of its numbers. */
export const heldProblem = (held: unknown): string | undefined =>
  foundIn(held).more
    ? "This value has more long numbers than can be shown here exactly, so it cannot be changed here."
    : undefined;

/**
 * What is wrong with a JSON text that would be saved as another number, or nothing. `held` is the
 * value the text was made from.
 */
export function longNumberProblem(text: string, held?: unknown): string | undefined {
  const problem = heldProblem(held);
  if (problem) return problem;
  const { numbers, more } = findRounded(text, { most: 1 });
  const [first] = numbers;
  if (first) {
    const at = first.path === "" ? "" : ` at ${first.path.slice(1).replaceAll("/", ".")}`;
    return numberProblem(first.number, at);
  }
  return more ? "A number in this value has too many digits to save as a number." : undefined;
}

/** The most characters of the header `volvel-rounded`: proxies refuse long headers. */
const HEADER = { numbers: 3000, all: 4000 };

/**
 * Says the rounded numbers of an answer that is one row in a header, because the keys of the answer
 * are the row's columns: `/extra/id=1234567890123456789`, with the column first. A column with more
 * than the header has room for ends with `/extra=...`. The header is `...` alone when it cannot
 * name each column.
 */
export function roundedHeader(values: readonly RoundedValue[]): string {
  const parts: string[] = [];
  let length = 0;
  for (const { column, numbers, more } of values) {
    const start = `/${encodeURIComponent(escapedKey(column).toWellFormed())}`;
    let whole = !more;
    for (const { path, number } of numbers) {
      // A key with half a character cannot be written here.
      if (!path.isWellFormed()) {
        whole = false;
        continue;
      }
      const one = `${start}${path.split("/").map(encodeURIComponent).join("/")}=${number}`;
      if (length + one.length > HEADER.numbers) {
        whole = false;
        break;
      }
      parts.push(one);
      length += one.length + 2;
    }
    if (whole) continue;
    parts.push(`${start}=...`);
    length += start.length + 6;
    if (length > HEADER.all) return "...";
  }
  return parts.join(", ");
}

/** What a `volvel-rounded` header says, for `keepRounded` of the one row it came with. */
export function fromRoundedHeader(header: string | null, row: object): RoundedValue[] {
  if (header === "...") {
    return Object.entries(row).flatMap(([column, value]) =>
      isObject(value) ? [{ row: 0, column, numbers: [], more: true }] : [],
    );
  }
  const byColumn = new Map<string, RoundedValue>();
  for (const one of (header ?? "").split(", ")) {
    const [place = "", number] = one.split("=");
    const [, column, ...rest] = place.split("/").map(decodeURIComponent);
    if (column === undefined || number === undefined) continue;
    const name = column.replaceAll("~1", "/").replaceAll("~0", "~");
    const value = byColumn.get(name) ?? { row: 0, column: name, numbers: [] };
    if (number === "...") value.more = true;
    else value.numbers.push({ path: rest.map((key) => `/${key}`).join(""), number });
    byColumn.set(name, value);
  }
  return [...byColumn.values()];
}

/** `keepRounded` for an answer of the API: a page of rows, a query's result, or what a widget's inputs were given. It gives the answer back. */
export function keepAnswer<T>(answer: T): T {
  if (!isObject(answer)) return answer;
  type Rows = (Record<string, unknown> | unknown[])[];
  const { items, rows, columns, roundedNumbers, inputs } = answer as {
    items?: Rows;
    rows?: Rows;
    columns?: { name: string }[];
    roundedNumbers?: RoundedValue[];
    inputs?: Record<
      string,
      { rows?: Rows; record?: Record<string, unknown>; roundedNumbers?: RoundedValue[] }
    >;
  };
  if (Array.isArray(roundedNumbers)) {
    if (Array.isArray(items)) keepRounded(items, roundedNumbers);
    else if (Array.isArray(rows)) keepRounded(rows, roundedNumbers, columns);
  }
  if (!isObject(inputs)) return answer;
  for (const { rows, record, roundedNumbers } of Object.values(inputs)) {
    if (roundedNumbers) keepRounded(rows ?? (record ? [record] : []), roundedNumbers);
  }
  return answer;
}
