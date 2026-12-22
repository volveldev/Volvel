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

/** How far a zone's clock is ahead of UTC at a moment, in milliseconds. */
function offsetAt(clock: Intl.DateTimeFormat, moment: number): number {
  // Before zones were kept, each had one offset for all time: no year here has fewer than 4 digits.
  const instant = Math.max(moment, Date.UTC(1800, 0, 1));
  const parts = clock.formatToParts(new Date(instant));
  const get = (type: string) => Number(parts.find((one) => one.type === type)?.value);
  return (
    Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second")) -
    instant
  );
}

/**
 * The first moment of a day (`YYYY-MM-DD`) in a time zone, as ISO 8601 in UTC: the one way a day a
 * reader names becomes a moment, for a filter, a source's rows, a figure and an action alike.
 * Where the clocks go forward at midnight the day begins at 1:00, and where they go back over
 * midnight it begins at the first of the two, so that it agrees with the day a time is cut to.
 */
export function startOfDayIn(day: string, zone: string | undefined): string {
  const utc = Date.parse(`${day}T00:00:00Z`);
  if (zone === undefined || zone === "UTC" || !isTimeZone(zone)) return new Date(utc).toISOString();
  const clock = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  // The clocks change at most once around a day, so its midnight is on the offset before or after.
  const [first, second] = [utc - 86_400_000, utc + 86_400_000]
    .map((near) => utc - offsetAt(clock, near))
    .sort((a, b) => a - b) as [number, number];
  // The earlier is wrong when the zone's clock still shows the day before.
  return new Date(first + offsetAt(clock, first) >= utc ? first : second).toISOString();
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
