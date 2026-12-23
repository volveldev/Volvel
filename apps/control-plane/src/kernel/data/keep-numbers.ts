import {
  escapedKey,
  foundIn,
  isChanged,
  jsonWith,
  type RoundedNumber,
  readJson,
} from "@volvel/widgets/internal/json";

/**
 * A script or a flow reads a row, changes one key of its JSON and writes it back. It has each number
 * as a double, so it writes a long number as another one (#1184). The row still has the number: it
 * is put back where what is written can only have come from it.
 */

/** What became of the long numbers in one JSON value that is written. */
export interface WrittenNumbers {
  /** Stored before, and put back in place of what they round to. */
  kept: RoundedNumber[];
  /** Stored as they came, and maybe not what was read. */
  rounded: RoundedNumber[];
}

/** Told of a column's long numbers, when its JSON has some. */
export type OnNumbers = (column: string, numbers: WrittenNumbers) => void;

/** A whole number past which a double skips some: one that is written was likely rounded. */
const skips = (value: number) => Number.isInteger(value) && !Number.isSafeInteger(value);

/** The most numbers that are told of, and the longest path of one. */
const TOLD = { numbers: 100, path: 1000 };

/** A number in a value, and what leads to it. */
interface Spot {
  value: unknown;
  key: string;
  /** What it is in: nothing for the value itself. */
  above?: Spot;
  /** The outermost list around it. */
  list?: Spot;
  /** What the stored value has at this place. */
  before: unknown;
  /** Whether it, or something in it, is not as the stored value has it. */
  changed?: boolean;
  /** The way to it, kept when something in it asked. */
  way?: { path?: string; length: number };
}

/** The way to a spot, and its length as written: no words when it is too long to say. */
const wayTo = (spot: Spot): { path?: string; length: number } => {
  const keys: string[] = [];
  let length = 0;
  let at: Spot = spot;
  while (at.above && !at.way) {
    keys.push(`/${escapedKey(at.key)}`);
    length += at.key.length + 1;
    if (length > TOLD.path) return { length };
    at = at.above;
  }
  const start = at.way ?? { path: "", length: 0 };
  length += start.length;
  if (start.path === undefined || length > TOLD.path) return { length };
  return { path: start.path + keys.reverse().join(""), length };
};

/** A spot's path, or nothing when it is too long. What is in one list or object shares the way to it. */
const pathOf = (spot: Spot): string => {
  if (spot.above && !spot.above.way) spot.above.way = wayTo(spot.above);
  return wayTo(spot).path ?? "";
};

const own = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null && Object.hasOwn(value, key)
    ? Reflect.get(value, key)
    : undefined;

const keysOf = (path: string): string[] => path.split("/").slice(1);

/** Marks what a spot is in as changed. Each is marked once, so this stays linear. */
function markChanged(spot: Spot) {
  for (let at: Spot | undefined = spot; at && !at.changed; at = at.above) at.changed = true;
}

/** Whether two values are of one kind, and an object or a list has as many entries in both. */
function isAlike(now: unknown, before: unknown): boolean {
  if (typeof now !== "object" || now === null) return now === before;
  if (typeof before !== "object" || before === null) return false;
  return (
    Array.isArray(now) === Array.isArray(before) &&
    Object.keys(now).length === Object.keys(before).length
  );
}

/** Every number in a value that a stored one rounds to, or that is past what a double counts by one. */
function spotsIn(value: unknown, stored: unknown, held: ReadonlySet<number>): Spot[] {
  const found: Spot[] = [];
  const open: Spot[] = [{ value, key: "", before: stored }];
  while (open.length > 0) {
    const spot = open.pop() as Spot;
    const { value: here, before } = spot;
    if (!isAlike(here, before)) markChanged(spot);
    if (typeof here === "number") {
      if (held.has(here) || skips(here)) found.push(spot);
      continue;
    }
    if (typeof here !== "object" || here === null) continue;
    const list = spot.list ?? (Array.isArray(here) ? spot : undefined);
    for (const [key, one] of Object.entries(here)) {
      if (typeof one !== "number" && typeof one !== "object") {
        if (one !== own(before, key)) markChanged(spot);
        continue;
      }
      open.push({
        value: one,
        key,
        above: spot,
        before: own(before, key),
        ...(list ? { list } : {}),
      });
    }
  }
  return found.reverse();
}

/** Where one number is, in the stored value and in the new one. */
interface Places {
  /** The stored numbers that round to it, by their paths. */
  from: Map<string, string>;
  /** The keys that lead to everything that has all of these places in it. */
  shared: string[];
  /** The stored places that the new value has it at, and how often the new value has it. */
  met: number;
  times: number;
}

/** Shortens `shared` to what a path begins with too. */
function share(shared: string[], keys: string[]) {
  let same = 0;
  while (same < shared.length && same < keys.length && shared[same] === keys[same]) same += 1;
  shared.length = same;
}

/** Whether what holds this number, among the things that hold one like it, is as it was. */
function isInPlace(spot: Spot, places: Places): boolean {
  // One that is gone could have been put in the place of another.
  if (places.met < places.from.size || spot.list?.changed) return false;
  const around: Spot[] = [];
  for (let at: Spot | undefined = spot; at?.above; at = at.above) around.push(at);
  // The first below what they share: a customer, when two customers have such an ID.
  const holder = around[around.length - 1 - places.shared.length] ?? spot;
  return !holder.changed;
}

/**
 * A value as JSON text, with the numbers of the stored value in place of what they round to; and
 * the numbers that may have been rounded and could not be put back.
 *
 * Which stored number is meant is not known when two of them round to one, or when the value has
 * the number more often than the row did: one may come from another row. Then a number is put back
 * at its own place only, and only when each of them is still there and what holds it is as it was.
 * Something that moved would otherwise get the exact number of another, which is worse than a
 * rounded one.
 */
export function keepNumbers(text: string, stored: unknown): WrittenNumbers & { text: string } {
  const next = readJson(text);
  // Text that has long numbers itself was copied from a row (`exactText`), and is right.
  if (isChanged(next)) return { text, kept: [], rounded: [] };
  const { numbers, more } = foundIn(stored);
  const held = new Map<number, Places>();
  for (const { path, number } of numbers) {
    const value = Number(number);
    const keys = keysOf(path);
    const places = held.get(value) ?? { from: new Map(), shared: keys, met: 0, times: 0 };
    share(places.shared, keys);
    places.from.set(path, number);
    held.set(value, places);
  }
  const spots = spotsIn(next, stored, new Set(held.keys()));
  if (spots.length === 0) return { text, kept: [], rounded: [] };
  const paths = spots.map(pathOf);
  for (const [index, spot] of spots.entries()) {
    const path = paths[index] as string;
    const places = held.get(spot.value as number);
    if (!places) continue;
    places.times += 1;
    if (places.from.has(path)) places.met += 1;
    share(places.shared, keysOf(path));
  }
  /** The numbers that only one stored number can be meant by. */
  const sure = new Map<unknown, string | undefined>();
  for (const [value, { from, times }] of held) {
    const [first, ...others] = new Set(from.values());
    if (!more && others.length === 0 && times <= from.size) sure.set(value, first);
  }
  const kept: RoundedNumber[] = [];
  const rounded: RoundedNumber[] = [];
  for (const [index, spot] of spots.entries()) {
    const path = paths[index] as string;
    const places = held.get(spot.value as number);
    const number =
      sure.get(spot.value) ??
      (path !== "" && places && isInPlace(spot, places) ? places.from.get(path) : undefined);
    if (number !== undefined && (path !== "" || !spot.above)) kept.push({ path, number });
    else if (rounded.length < TOLD.numbers) rounded.push({ path, number: String(spot.value) });
  }
  return { text: kept.length > 0 ? jsonWith(next, kept) : text, kept, rounded };
}
