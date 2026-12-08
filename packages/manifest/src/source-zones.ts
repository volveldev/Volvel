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
 * A moment (with its offset) as the wall time it is in `zone`, `YYYY-MM-DD HH:MM:SS[.ffffff]`: a
 * watermark's bound, compared with a column that holds wall times of that zone. A text with no
 * offset is taken as that wall time already.
 */
export function momentToWall(moment: string, zone: string): string {
  const found = parse(moment);
  if (!found) return moment;
  if (found.offset === undefined) return `${written(found.wall)}${found.fraction}`;
  const instant = found.wall - found.offset;
  const offset = isUtc(zone) ? 0 : offsetAt(zone, instant);
  return `${written(instant + offset)}${found.fraction}`;
}
