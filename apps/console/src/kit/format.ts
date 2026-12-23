/**
 * The one place the console turns times, durations, counts and sizes into
 * text (07 §7.3). Every screen formats through here, so the same value reads
 * the same everywhere and a column of them compares by eye. `enforce.test.ts`
 * keeps it so.
 */

import { duration } from "@volvel/ui";

export { duration };

/** A time, as the API sends it or as the browser holds it. */
export type When = string | number | Date;

const at = (value: When): Date => (value instanceof Date ? value : new Date(value));
const pad = (n: number) => String(n).padStart(2, "0");

/** "2026-11-16", in the reader's own zone. */
export function day(value: When): string {
  const date = at(value);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/**
 * A day of a run's window as a person says it, in UTC as the window is cut: "Dec 6", with its
 * year when it is not this one (#676). Undefined when the value does not start with a date.
 */
export function utcDayWords(value: string, now: When = Date.now()): string | undefined {
  const found = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (!found) return undefined;
  const date = new Date(Date.UTC(Number(found[1]), Number(found[2]) - 1, Number(found[3])));
  const sameYear = date.getUTCFullYear() === at(now).getUTCFullYear();
  return new Intl.DateTimeFormat("en", {
    month: "short",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" }),
    timeZone: "UTC",
  }).format(date);
}

/** "16:38", in the reader's own clock. */
export function hm(value: When): string {
  const date = at(value);
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** "2026-11-16 16:38:54": a time to the second, in one shape on every line. */
export function stamp(value: When): string {
  const date = at(value);
  return `${day(date)} ${hm(date)}:${pad(date.getSeconds())}`;
}

/**
 * A moment in a log, to the second in the reader's clock (#857): "Today 09:14:07",
 * "Yesterday 23:02:51", "Dec 14, 09:14:07", and "Dec 14, 2025, 09:14:07" in another year.
 * Rows written seconds apart are told apart by it. `fullTime` is its tooltip, with how long ago.
 */
export function logTime(value: When, now: When = Date.now()): string {
  const date = at(value);
  const midnight = (one: Date) => new Date(one.getFullYear(), one.getMonth(), one.getDate());
  const days = Math.round((midnight(at(now)).getTime() - midnight(date).getTime()) / 86_400_000);
  const time = `${hm(date)}:${pad(date.getSeconds())}`;
  if (days === 0) return `Today ${time}`;
  if (days === 1) return `Yesterday ${time}`;
  const sameYear = date.getFullYear() === at(now).getFullYear();
  const dayWords = new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" }),
  }).format(date);
  return `${dayWords}, ${time}`;
}

/** "16:38:54" for a time today, "2026-11-16 16:38:54" for any other day. */
export function clock(value: When, now: When = Date.now()): string {
  const date = at(value);
  return day(date) === day(now) ? `${hm(date)}:${pad(date.getSeconds())}` : stamp(date);
}

/**
 * How far a time is from now, in its largest unit: "just now", "5m ago",
 * "3h ago", "in 2m". Past a day it says how many days, and past a week the date.
 */
export function ago(value: When, now: When = Date.now()): string {
  const ms = at(value).getTime() - at(now).getTime();
  const seconds = Math.round(Math.abs(ms) / 1000);
  if (seconds < 5) return "just now";
  const days = Math.floor(seconds / 86_400);
  if (days >= 7) return day(value);
  const amount =
    seconds < 60
      ? `${seconds}s`
      : seconds < 3600
        ? `${Math.floor(seconds / 60)}m`
        : seconds < 86_400
          ? `${Math.floor(seconds / 3600)}h`
          : `${days}d`;
  return ms > 0 ? `in ${amount}` : `${amount} ago`;
}

/** The reader's zone as it is on that day: "EST", "GMT+1". */
export function zoneName(value: When): string {
  return (
    new Intl.DateTimeFormat(undefined, { timeZoneName: "short" })
      .formatToParts(at(value))
      .find((part) => part.type === "timeZoneName")?.value ?? ""
  );
}

/** A moment that is the same for every reader, in UTC and said to be: "Mar 4, 2026, 3:00 AM UTC". */
export function utcTime(value: When): string {
  const said = { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" } as const;
  return `${at(value).toLocaleString(undefined, said)} UTC`;
}

/** A zone as people say it: "Pacific" for America/Los_Angeles, "Central European" for Europe/Paris. */
export function zoneWords(timeZone: string): string {
  try {
    const name = new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "longGeneric" })
      .formatToParts(new Date())
      .find((part) => part.type === "timeZoneName")?.value;
    return name && !name.startsWith("GMT") ? name.replace(/ (Standard )?Time$/, "") : timeZone;
  } catch {
    return timeZone;
  }
}

/**
 * Everything about a time, for a tooltip: the reader's local time with its
 * zone, the same in UTC, and how long ago.
 */
export function fullTime(value: When, now: When = Date.now()): string {
  const date = at(value);
  const zone = zoneName(date);
  const utc = date.toISOString().replace("T", " ").slice(0, 19);
  return `${stamp(date)}${zone ? ` ${zone}` : ""} · ${utc} UTC · ${ago(date, now)}`;
}

/**
 * A time near now, as a list's cell says it, in the reader's clock: "21:00" today, "Tomorrow
 * 02:00", "Yesterday 20:00", "Fri 02:00" within a week either way, and "Dec 18, 02:00" past it.
 * `fullTime` is its tooltip.
 */
export function soonWords(value: When, now: When = Date.now()): string {
  const date = at(value);
  const midnight = (one: Date) => new Date(one.getFullYear(), one.getMonth(), one.getDate());
  const days = Math.round((midnight(date).getTime() - midnight(at(now)).getTime()) / 86_400_000);
  const time = hm(date);
  if (days === 0) return time;
  if (days === 1) return `Tomorrow ${time}`;
  if (days === -1) return `Yesterday ${time}`;
  if (Math.abs(days) < 7) {
    return `${new Intl.DateTimeFormat("en-US", { weekday: "short" }).format(date)} ${time}`;
  }
  return `${new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" }).format(date)}, ${time}`;
}

/** "12,480": a count, grouped as the reader groups digits. */
export function count(n: number): string {
  return new Intl.NumberFormat().format(n);
}

/** "1 row", "12,480 rows": a count with its noun in the form the count needs. */
export function counted(n: number, one: string, many = `${one}s`): string {
  return `${count(n)} ${n === 1 ? one : many}`;
}

/**
 * "about 1,200 rows", "about 1.2 million rows": a count said roughly, for a size known only
 * roughly (a table's rows from its statistics, what a run will touch). Under 1,000 it is exact.
 */
export function roughlyCounted(n: number, one: string, many = `${one}s`): string {
  if (n < 1000) return counted(n, one, many);
  const rounded = n < 10_000 ? Math.round(n / 100) * 100 : Math.round(n / 1000) * 1000;
  if (rounded < 1_000_000) return `about ${count(rounded)} ${many}`;
  const millions = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 }).format(
    n / 1_000_000,
  );
  return `about ${millions} million ${many}`;
}

/**
 * Tokens a provider reported: sent and written, and of those sent, the ones it read from its
 * cache. `cached` is null when the provider reported none, which is not 0 (#463).
 */
export interface TokensUsed {
  input: number;
  output: number;
  cached: number | null;
}

/**
 * "24,000 sent · 21,500 cached · 300 written": the tokens of a person or a conversation, in the
 * same words wherever they are shown. Cached only when the provider reported it.
 */
export function tokensUsed(used: TokensUsed): string {
  return [
    `${count(used.input)} sent`,
    ...(used.cached !== null ? [`${count(used.cached)} cached`] : []),
    `${count(used.output)} written`,
  ].join(" · ");
}

/** "runs, events, and audit": things named in one sentence, joined as the copy joins them. */
export function listOf(items: readonly string[]): string {
  return new Intl.ListFormat("en-US", { style: "long", type: "conjunction" }).format(items);
}

/** "12.4 KB", "3.1 MB": a size in bytes, to one decimal. */
export function bytes(n: number): string {
  const one = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
  if (n < 1024) return `${one.format(n)} B`;
  if (n < 1024 * 1024) return `${one.format(n / 1024)} KB`;
  if (n < 1024 * 1024 * 1024) return `${one.format(n / (1024 * 1024))} MB`;
  return `${one.format(n / (1024 * 1024 * 1024))} GB`;
}

/** How long between two times, or "" while either is missing. */
export function between(from: When | null | undefined, to: When | null | undefined): string {
  if (from === null || from === undefined || to === null || to === undefined) return "";
  return duration(at(to).getTime() - at(from).getTime());
}

/** "01a1e7…00999": a long value cut in its middle, so both its start and its end show. */
export function middle(value: string, max = 12): string {
  if (value.length <= max) return value;
  const head = Math.ceil((max - 1) / 2);
  return `${value.slice(0, head)}…${value.slice(value.length - (max - 1 - head))}`;
}

/** "Tue 17 Nov, 14:00": a time as it falls in another zone, for a schedule's next times. */
export function inZone(value: When, timeZone: string): string {
  return new Intl.DateTimeFormat(undefined, {
    timeZone,
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  }).format(at(value));
}

/** One of the next times, as its row shows it: "Tue, Dec 1" and "08:00 MST", in the zone. */
export function nextRunWords(instant: string, timeZone: string): { day: string; time: string } {
  const at = new Date(instant);
  try {
    const day = new Intl.DateTimeFormat("en-US", {
      timeZone,
      weekday: "short",
      month: "short",
      day: "numeric",
    }).format(at);
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
      timeZoneName: "short",
    }).formatToParts(at);
    const part = (type: string) => parts.find((one) => one.type === type)?.value ?? "";
    return { day, time: `${part("hour")}:${part("minute")} ${part("timeZoneName")}`.trim() };
  } catch {
    return { day: at.toISOString().slice(0, 10), time: at.toISOString().slice(11, 16) };
  }
}

const dayKey = (at: Date, zone: string) =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(at);

/**
 * A next run as its chip says it, in the schedule's zone: "22:00" today, "Thu 06:30" within a
 * week, "Dec 18 06:30" past it (#681: "Thu" only when it is not today). When it runs
 * says its next runs with it.
 */
export function zonedRunWords(iso: string, zone: string, now = new Date()): string {
  const at = new Date(iso);
  try {
    const time = new Intl.DateTimeFormat("en-GB", {
      timeZone: zone,
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).format(at);
    if (dayKey(at, zone) === dayKey(now, zone)) return time;
    const soon = at.getTime() - now.getTime() < 6 * 86_400_000;
    const day = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      ...(soon
        ? { weekday: "short" as const }
        : { month: "short" as const, day: "numeric" as const }),
    }).format(at);
    return `${day} ${time}`;
  } catch {
    return at.toISOString().slice(11, 16);
  }
}

/** A refusal's words ended with a full stop, for a sentence that goes on after them. */
export function endSentence(text: string): string {
  const trimmed = text.trimEnd();
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}
