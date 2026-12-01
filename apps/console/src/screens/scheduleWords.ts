/**
 * A schedule's time in plain terms, and back: Hourly, Daily on some days, Weekly on one, at a
 * time. A cron line that is one of those reads as it; any other is Custom, and kept as typed.
 * Pure, so the presets and the cron line cannot drift apart: what one says the other says.
 */

export type Every = "hourly" | "daily" | "weekly";

export interface PlainTime {
  every: Every;
  /** The days it runs on, as cron numbers them: 0 is Sunday, 6 Saturday. Every day is all seven. */
  days: number[];
  hour: number;
  minute: number;
}

/** The days in the order a week is shown: Monday first. */
export const WEEK: { day: number; short: string; name: string }[] = [
  { day: 1, short: "Mo", name: "Monday" },
  { day: 2, short: "Tu", name: "Tuesday" },
  { day: 3, short: "We", name: "Wednesday" },
  { day: 4, short: "Th", name: "Thursday" },
  { day: 5, short: "Fr", name: "Friday" },
  { day: 6, short: "Sa", name: "Saturday" },
  { day: 0, short: "Su", name: "Sunday" },
];

const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];
const NAMES = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

const whole = (text: string, low: number, high: number): number | undefined => {
  if (!/^\d{1,2}$/.test(text)) return undefined;
  const value = Number(text);
  return value >= low && value <= high ? value : undefined;
};

const dayNumber = (text: string): number | undefined => {
  const named = NAMES.indexOf(text.toLowerCase());
  if (named >= 0) return named;
  const value = whole(text, 0, 7);
  return value === 7 ? 0 : value;
};

/** The days a cron line's day of week says, or nothing when it says something else (a step). */
function daysOf(field: string): number[] | undefined {
  if (field === "*" || field === "?") return [...ALL_DAYS];
  const days = new Set<number>();
  for (const part of field.split(",")) {
    const [from, to, more] = part.split("-");
    if (more !== undefined || from === undefined) return undefined;
    const start = dayNumber(from);
    if (start === undefined) return undefined;
    if (to === undefined) {
      days.add(start);
      continue;
    }
    // A range ends on 7 as well as 0 for Sunday: 5-7 is Friday to Sunday.
    const end = to === "7" ? 7 : dayNumber(to);
    if (end === undefined || end < start) return undefined;
    for (let day = start; day <= end; day++) days.add(day % 7);
  }
  return [...days].sort((a, b) => a - b);
}

/** A cron line's day of week for the days: `*`, `1-5`, `0,6`. */
export function daysField(days: readonly number[]): string {
  const sorted = [...new Set(days)].sort((a, b) => a - b);
  if (sorted.length === 7 || sorted.length === 0) return "*";
  const parts: string[] = [];
  let at = 0;
  while (at < sorted.length) {
    let end = at;
    while (end + 1 < sorted.length && sorted[end + 1] === (sorted[end] as number) + 1) end++;
    const run = end - at + 1;
    if (run >= 3) parts.push(`${sorted[at]}-${sorted[end]}`);
    else parts.push(...sorted.slice(at, end + 1).map(String));
    at = end + 1;
  }
  return parts.join(",");
}

/** The cron line is one of the plain times, or nothing: it is Custom. */
export function plainOf(cron: string): PlainTime | undefined {
  const fields = cron.trim().split(/\s+/);
  if (fields.length !== 5) return undefined;
  const [minuteText, hourText, dom, month, dow] = fields as [
    string,
    string,
    string,
    string,
    string,
  ];
  if (dom !== "*" || month !== "*") return undefined;
  const minute = whole(minuteText, 0, 59);
  const days = daysOf(dow);
  if (minute === undefined || days === undefined) return undefined;
  if (hourText === "*") return { every: "hourly", days, hour: 0, minute };
  const hour = whole(hourText, 0, 23);
  if (hour === undefined) return undefined;
  return { every: days.length === 1 ? "weekly" : "daily", days, hour, minute };
}

/** The cron line of a plain time. */
export function cronOf(time: PlainTime): string {
  const days = daysField(time.every === "weekly" ? time.days.slice(0, 1) : time.days);
  return time.every === "hourly"
    ? `${time.minute} * * * ${days}`
    : `${time.minute} ${time.hour} * * ${days}`;
}

/** A plain time as another kind: what is kept is kept (the time, the days that still fit). */
export function asEvery(time: PlainTime, every: Every): PlainTime {
  if (every === "weekly")
    return { ...time, every, days: [time.days.includes(1) ? 1 : (time.days[0] ?? 1)] };
  if (every === "daily" && time.every === "weekly") return { ...time, every, days: [...ALL_DAYS] };
  return { ...time, every };
}

const two = (value: number) => String(value).padStart(2, "0");

/** "08:00". */
export const clockOf = (time: Pick<PlainTime, "hour" | "minute">) =>
  `${two(time.hour)}:${two(time.minute)}`;

/** The days in words: "every day", "weekdays", "Mondays", "Mo, We, Fr". */
export function daysWords(days: readonly number[]): string {
  const field = daysField(days);
  if (field === "*") return "every day";
  if (field === "1-5") return "every weekday";
  if (field === "0,6") return "weekends";
  if (days.length === 1) return `${WEEK.find((one) => one.day === days[0])?.name}s`;
  return WEEK.filter((one) => days.includes(one.day))
    .map((one) => one.short)
    .join(", ");
}

/** The time in a sentence: "every weekday at 08:00", "every hour at :15". */
export function timeWords(cron: string): string | undefined {
  const time = plainOf(cron);
  if (!time) return undefined;
  if (time.every === "hourly") {
    const on = daysField(time.days) === "*" ? "" : `, ${daysWords(time.days)}`;
    return `every hour at :${two(time.minute)}${on}`;
  }
  const days = daysWords(time.days);
  return `${time.every === "weekly" ? `on ${days}` : days} at ${clockOf(time)}`;
}
