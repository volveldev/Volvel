import { isDeepStrictEqual } from "node:util";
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
  /** The outermost list around it, and what the stored value has in the place of that list. */
  list?: { now: unknown[]; before: unknown };
  /** What the stored value has here, as far as no list is around it. */
  before: unknown;
}

const pathOf = (spot: Spot): string => {
  const keys: string[] = [];
  let length = 0;
  for (let at: Spot | undefined = spot; at?.above; at = at.above) {
    keys.push(`/${escapedKey(at.key)}`);
    length += at.key.length + 1;
    if (length > TOLD.path) return "";
  }
  return keys.reverse().join("");
};

const own = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null && Object.hasOwn(value, key)
    ? Reflect.get(value, key)
    : undefined;

/** Every number in a value that a stored one rounds to, or that is past what a double counts by one. */
function spotsIn(value: unknown, stored: unknown, held: ReadonlySet<number>): Spot[] {
  const found: Spot[] = [];
  const open: Spot[] = [{ value, key: "", before: stored }];
  while (open.length > 0) {
    const spot = open.pop() as Spot;
    const { value: here, before } = spot;
    if (typeof here === "number") {
      if (held.has(here) || skips(here)) found.push(spot);
      continue;
    }
    if (typeof here !== "object" || here === null) continue;
    const list = spot.list ?? (Array.isArray(here) ? { now: here, before } : undefined);
    for (const [key, one] of Object.entries(here)) {
      if (typeof one !== "number" && typeof one !== "object") continue;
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

/**
 * A value as JSON text, with the numbers of the stored value in place of what they round to; and
 * the numbers that may have been rounded and could not be put back.
 *
 * Which stored number is meant is not known when two of them round to one, or when the value has
 * the number more often than the row did: one may come from another row. Then a number is put back
 * at its own place only, and in a list only when that list is as it was. An item that moved would
 * otherwise get the exact number of another, which is worse than a rounded one.
 */
export function keepNumbers(text: string, stored: unknown): WrittenNumbers & { text: string } {
  const next = readJson(text);
  // Text that has long numbers itself was copied from a row (`exactText`), and is right.
  if (isChanged(next)) return { text, kept: [], rounded: [] };
  const { numbers, more } = foundIn(stored);
  /** By what they round to: the stored numbers, each by its path, and how often there is one. */
  const held = new Map<number, Map<string, string>>();
  for (const { path, number } of numbers) {
    const value = Number(number);
    held.set(value, (held.get(value) ?? new Map()).set(path, number));
  }
  const spots = spotsIn(next, stored, new Set(held.keys()));
  if (spots.length === 0) return { text, kept: [], rounded: [] };
  const times = new Map<unknown, number>();
  for (const { value } of spots) times.set(value, (times.get(value) ?? 0) + 1);
  const sure = new Map<unknown, string | undefined>();
  for (const [value, from] of held) {
    const [first, ...others] = new Set(from.values());
    const one = !more && others.length === 0 && (times.get(value) ?? 0) <= from.size;
    sure.set(value, one ? first : undefined);
  }
  const asItWas = new Map<unknown, boolean>();
  const kept: RoundedNumber[] = [];
  const rounded: RoundedNumber[] = [];
  for (const spot of spots) {
    const path = pathOf(spot);
    const { list } = spot;
    let number = sure.get(spot.value);
    if (number === undefined && held.has(spot.value as number)) {
      if (list && !asItWas.has(list.now)) {
        asItWas.set(list.now, isDeepStrictEqual(list.now, list.before));
      }
      if (!list || asItWas.get(list.now)) number = held.get(spot.value as number)?.get(path);
    }
    if (number !== undefined && (path !== "" || !spot.above)) kept.push({ path, number });
    else if (rounded.length < TOLD.numbers) rounded.push({ path, number: String(spot.value) });
  }
  return { text: kept.length > 0 ? jsonWith(next, kept) : text, kept, rounded };
}
