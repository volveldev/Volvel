/**
 * A time without a time zone, read in a zone (an extract's `zones:`), turned into a moment on the
 * worker, by Postgres's rule (decision 0023 §6): the engines do not agree on daylight-saving days,
 * and MySQL may have no zone tables, so a MySQL or SQL Server source's wall time is converted here,
 * with Node's IANA data, and gives the moment a Postgres source gives.
 *
 * Postgres's rule, for a wall time that happens twice (the clocks go back) or never (they go
 * forward): it takes the offset in force just after the change for the first, and just before it
 * for the second. 02:30 on 25 October 2026 in Paris is 01:30Z; 02:30 on 29 March, which never
 * happens there, is 01:30Z too.
 *
 * Texts are as the source and the platform write them: `YYYY-MM-DD HH:MM:SS[.ffffff]`, with a `T`
 * or a space, and for a moment its offset (`Z`, `+00`, `+02:00`). The fraction is carried as its
 * digits, never through a JavaScript `Date`, so no microsecond is lost.
 *
 * It imports nothing: a worker's task loads it through `@volvel/manifest/source-types`.
 */

const TEXT =
  /^(\d{4,})-(\d\d)-(\d\d)(?:[ T](\d\d):(\d\d)(?::(\d\d)(\.\d+)?)?)?\s*(Z|[+-]\d\d(?::?\d\d)?(?::?\d\d)?)?$/i;

interface Parsed {
  /** The wall time, as milliseconds of a clock that reads it as UTC, to the second. */
  wall: number;
  /** The fraction of a second, as written: `.123456`, or empty. */
  fraction: string;
  /** The offset written, in milliseconds east of UTC, or `undefined` for none. */
  offset: number | undefined;
}

function parse(text: string): Parsed | undefined {
  const found = TEXT.exec(text.trim());
  if (!found) return undefined;
  const [, y, mo, d, h = "0", mi = "0", s = "0", fraction = "", zone] = found;
  const at = new Date(0);
  // Not `Date.UTC`, which reads a year below 100 as 1900 and more.
  at.setUTCFullYear(Number(y), Number(mo) - 1, Number(d));
  at.setUTCHours(Number(h), Number(mi), Number(s), 0);
  let offset: number | undefined;
  if (zone !== undefined) {
    if (zone.toUpperCase() === "Z") offset = 0;
    else {
      const digits = zone.slice(1).replaceAll(":", "");
      const minutes =
        Number(digits.slice(0, 2)) * 60 +
        Number(digits.slice(2, 4) || 0) +
        Number(digits.slice(4, 6) || 0) / 60;
      offset = (zone.startsWith("-") ? -1 : 1) * minutes * 60_000;
    }
  }
  return { wall: at.getTime(), fraction, offset };
}

const pad = (n: number, width = 2) => String(n).padStart(width, "0");

/** Milliseconds of a clock reading UTC, as `YYYY-MM-DD HH:MM:SS`. */
function written(ms: number): string {
  const at = new Date(ms);
  return `${pad(at.getUTCFullYear(), 4)}-${pad(at.getUTCMonth() + 1)}-${pad(at.getUTCDate())} ${pad(at.getUTCHours())}:${pad(at.getUTCMinutes())}:${pad(at.getUTCSeconds())}`;
}

const formats = new Map<string, Intl.DateTimeFormat>();

/** The zone's offset east of UTC at a moment, in milliseconds. */
function offsetAt(zone: string, moment: number): number {
  let format = formats.get(zone);
  if (!format) {
    format = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hourCycle: "h23",
      era: "short",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    });
    formats.set(zone, format);
  }
  const parts: Record<string, string> = {};
  for (const part of format.formatToParts(moment)) parts[part.type] = part.value;
  const at = new Date(0);
  const year = Number(parts.year);
  at.setUTCFullYear(
    parts.era === "BC" || parts.era === "B" ? 1 - year : year,
    Number(parts.month) - 1,
    Number(parts.day),
  );
  at.setUTCHours(Number(parts.hour), Number(parts.minute), Number(parts.second), 0);
  return at.getTime() - Math.floor(moment / 1000) * 1000;
}

const DAY = 86_400_000;
/**
 * Each zone's answers: by wall day for a day whose offset does not change (most of them), and by
 * wall minute on a day it does. Asking the zone's offset is slow (a formatted date), and an
 * extract reads a million rows over a few thousand days.
 */
const days = new Map<string, Map<number, number | null>>();
const minutes = new Map<string, Map<number, number>>();
const ANSWERS_KEPT = 100_000;

/** A map of `kept`'s for `zone`, emptied when it holds too many. */
function keptFor<T>(kept: Map<string, Map<number, T>>, zone: string): Map<number, T> {
  let found = kept.get(zone);
  if (!found) {
    found = new Map();
    kept.set(zone, found);
  }
  if (found.size >= ANSWERS_KEPT) found.clear();
  return found;
}

/**
 * The offset of every wall time of a day, or `null` when the zone's offset may change near it.
 * The moments the day's wall times can be run from its start less 14 hours to its end plus 14
 * (the widest offsets there are): sampled a day before, in the middle and a day after, one offset
 * for all three is the offset of the whole day, as a zone changes at most once in two days.
 */
function offsetOfDay(zone: string, day: number): number | null {
  const kept = keptFor(days, zone);
  const known = kept.get(day);
  if (known !== undefined) return known;
  const start = day * DAY;
  const before = offsetAt(zone, start - DAY);
  const answer =
    offsetAt(zone, start + DAY / 2) === before && offsetAt(zone, start + 2 * DAY) === before
      ? before
      : null;
  kept.set(day, answer);
  return answer;
}

/** The offset a wall time is read with in `zone`, by Postgres's rule. */
function offsetOfWall(zone: string, wall: number): number {
  const whole = offsetOfDay(zone, Math.floor(wall / DAY));
  if (whole !== null) return whole;
  const minute = Math.floor(wall / 60_000);
  const kept = keptFor(minutes, zone);
  const known = kept.get(minute);
  if (known !== undefined) return known;
  // The offsets a day either side: a zone changes at most once in two days.
  const before = offsetAt(zone, wall - DAY);
  const after = offsetAt(zone, wall + DAY);
  const holds = (offset: number) => offsetAt(zone, wall - offset) === offset;
  let offset: number;
  if (before === after) offset = holds(before) ? before : offsetAt(zone, wall - before);
  else if (holds(after))
    // Twice (or once, after the change): the offset in force after it.
    offset = after;
  else if (holds(before)) offset = before;
  // Never: the offset in force before the change.
  else offset = before;
  kept.set(minute, offset);
  return offset;
}

/** Whether `zone` is UTC under one of its names: no conversion is needed. */
const isUtc = (zone: string) => /^(utc|etc\/utc|gmt|etc\/gmt|z|zulu|universal)$/i.test(zone);

/**
 * A wall time read in `zone` as the moment it is, written `YYYY-MM-DD HH:MM:SS[.ffffff]+00`, for
 * Postgres to cast. Text that is not a wall time is given back as it is, for the platform to
 * refuse with its row's key.
 */
export function wallToMoment(wall: string, zone: string): string {
  const found = parse(wall);
  if (!found || found.offset !== undefined) return wall;
  const offset = isUtc(zone) ? 0 : offsetOfWall(zone, found.wall);
  return `${written(found.wall - offset)}${found.fraction}+00`;
}

/**
 * Where a bound that is a moment falls among a zone's wall times: the wall times whose moment
 * (`wallToMoment`) is at or after it are those from `at` on, but for those of `skipped`.
 */
export interface WallBound {
  /** The first wall time whose moment is at or after the bound. */
  at: string;
  /** Whether that moment is the bound itself, not one after it: a bound not included leaves it out. */
  exact: boolean;
  /**
   * Wall times after `at` whose moment is before the bound, the last not included: when the clocks
   * go forward, an hour's moments are written by two wall times, one of which never happens.
   */
  skipped?: { from: string; to: string };
}

/**
 * A bound that is a moment, as the wall times on either side of it in `zone`. Turning the moment
 * itself into a wall time is not enough: on a day the clocks change, a later moment can have an
 * earlier wall time (#1019). A reader that keeps the rows this says reads exactly those whose
 * moment is on the bound's side, which are the ones a replace deletes.
 *
 * Postgres's rule reads every wall time before the change with the offset in force before it, and
 * every one from it on with the offset after, where the change is the wall time that the clocks
 * show just after it. So there are two runs of wall times, and the bound cuts each at one place.
 *
 * Text that is not a moment with its offset is given back as the bound: it is a wall time already.
 */
export function wallBound(moment: string, zone: string): WallBound {
  const found = parse(moment);
  if (!found) return { at: moment, exact: true };
  const text = (wall: number) => `${written(wall)}${found.fraction}`;
  if (found.offset === undefined) return { at: text(found.wall), exact: true };
  const instant = found.wall - found.offset;
  if (isUtc(zone)) return { at: text(instant), exact: true };
  const before = offsetAt(zone, instant - DAY);
  const after = offsetAt(zone, instant + DAY);
  if (before === after) return { at: text(instant + before), exact: true };
  // The second the offset changes: a zone changes at most once in two days.
  let from = Math.floor(instant / 1000) - DAY / 1000;
  let to = from + (2 * DAY) / 1000;
  while (to - from > 1) {
    const middle = Math.floor((from + to) / 2);
    if (offsetAt(zone, middle * 1000) === before) from = middle;
    else to = middle;
  }
  // The first wall time read with the offset after the change.
  const change = to * 1000 + after;
  const early = instant + before;
  const late = instant + after;
  if (early >= change)
    return late >= change
      ? { at: text(late), exact: true }
      : // The clocks go back over it: no wall time is read as this moment, and the next one is.
        { at: written(change), exact: false };
  return {
    at: text(early),
    exact: true,
    ...(late >= change ? { skipped: { from: written(change), to: text(late) } } : {}),
  };
}

/** A read's window, each bound as the platform writes it. */
interface Window {
  after?: string | null | undefined;
  /** The row at `after` is read. */
  included?: boolean | undefined;
  /** Never included. */
  before?: string | null | undefined;
}

/**
 * The SQL that keeps a window's rows, the same in every engine: those whose moment is at or after
 * `after`, and before `before`. `ref` is the column, `bound` says where a bound falls among its
 * values, and `value` binds one and gives its SQL. Only the bare column is compared, so an index
 * on it serves the read.
 */
export function boundsSql(
  window: Window,
  ref: string,
  bound: (value: string) => WallBound,
  value: (value: string) => string,
): string[] {
  const where: string[] = [];
  if (window.after != null) {
    const { at, exact, skipped } = bound(window.after);
    // When no wall time is read as the bound, the first one after it is in, included or not.
    where.push(`${ref} ${window.included || !exact ? ">=" : ">"} ${value(at)}`);
    if (skipped) {
      const until = `${ref} < ${value(skipped.from)}`;
      where.push(`(${until} or ${ref} ${window.included ? ">=" : ">"} ${value(skipped.to)})`);
    }
  }
  if (window.before != null) {
    const { at, skipped } = bound(window.before);
    const until = `${ref} < ${value(at)}`;
    if (skipped) {
      const from = `${ref} >= ${value(skipped.from)}`;
      where.push(`(${until} or (${from} and ${ref} < ${value(skipped.to)}))`);
    } else where.push(until);
  }
  return where;
}
