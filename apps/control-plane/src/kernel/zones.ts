/// <reference lib="esnext.temporal" />

/** Whether text is the name of a time zone, such as Europe/Berlin or UTC (not an offset, which Postgres reads the other way round). */
export function isTimeZone(name: string): boolean {
  if (/^[+-]/.test(name)) return false;
  try {
    new Intl.DateTimeFormat("en", { timeZone: name });
    return true;
  } catch {
    return false;
  }
}

/** The day it is now in a time zone, as `YYYY-MM-DD`: the reader's day, not UTC's. */
export function dayIn(zone: string | undefined, at: Date = new Date()): string {
  if (zone === undefined || !isTimeZone(zone)) return at.toISOString().slice(0, 10);
  // "en-CA" writes a day as year-month-day.
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(at);
}

/**
 * "Today" as the page's relative ranges count it: a date at midnight UTC whose day is the reader's
 * day, so that the days counted back from it are the reader's days.
 */
export function todayIn(zone: string | undefined, at: Date = new Date()): Date {
  return new Date(`${dayIn(zone, at)}T00:00:00Z`);
}

/**
 * The first moment of a day (`YYYY-MM-DD`) in a time zone, as ISO 8601 in UTC: the one way a day a
 * reader names becomes a moment, for a filter, a source's rows, a figure and an action alike.
 * Where the clocks go forward at midnight the day begins at 1:00, and where they go back over
 * midnight it begins at the first of the two, so that it agrees with the day a time is cut to.
 */
export function startOfDayIn(day: string, zone: string | undefined): string {
  const known = zone !== undefined && isTimeZone(zone) ? zone : "UTC";
  const begins = Temporal.PlainDate.from(day).toZonedDateTime(known);
  return new Date(begins.epochMilliseconds).toISOString();
}

/** A zone's clock: how many seconds it is ahead of UTC, before the first change and after each. */
export interface ZoneClock {
  changes: string[];
  offsets: number[];
}
const clocks = new Map<string, ZoneClock>();

/**
 * When a zone's clocks change, from 1900 to 2100, for a database to read a time on them. A
 * database has a list of zones of its own, which may not know the name a browser sends (Debian's
 * Postgres refuses "Asia/Calcutta", which Chrome sends from India) and may hold other rules than
 * the instance's. Given the clock, it cuts a time to the same day every other part of a read does.
 */
export function clockOf(zone: string): ZoneClock {
  const known = clocks.get(zone);
  if (known) return known;
  let at = Temporal.Instant.from("1900-01-01T00:00Z").toZonedDateTimeISO(zone);
  const last = Date.UTC(2100, 0, 1);
  const clock: ZoneClock = { changes: [], offsets: [at.offsetNanoseconds / 1e9] };
  while (true) {
    const next = at.getTimeZoneTransition("next");
    if (!next || next.epochMilliseconds >= last) break;
    clock.changes.push(new Date(next.epochMilliseconds).toISOString());
    clock.offsets.push(next.offsetNanoseconds / 1e9);
    at = next;
  }
  clocks.set(zone, clock);
  return clock;
}

/** The moment each day of a span begins in a time zone, from the day the span starts on. */
export function daysBetween(from: Date, to: Date, zone: string | undefined): string[] {
  const starts: string[] = [];
  const day = new Date(`${dayIn(zone, from)}T00:00:00Z`);
  while (true) {
    const begins = startOfDayIn(day.toISOString().slice(0, 10), zone);
    if (Date.parse(begins) >= to.getTime()) return starts;
    // A day a zone skipped (Samoa, 30 December 2011) begins where the next one does.
    if (starts.at(-1) !== begins) starts.push(begins);
    day.setUTCDate(day.getUTCDate() + 1);
  }
}
