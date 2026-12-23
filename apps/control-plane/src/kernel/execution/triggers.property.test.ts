import { fc, PROPERTY_TIMEOUT, runs } from "@volvel/manifest/testing";
import { afterEach, describe, expect, test, vi } from "vitest";
import { zoneOffset } from "./cron-times.js";
import { nextFireTimes, scheduleProblem } from "./triggers.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** One field of a line: its text, and the numbers it stands for, worked out apart from the parser. */
interface Field {
  text: string;
  values: ReadonlySet<number>;
  /** For a day that a number alone does not name, such as `L`, the last of the month: whether it is one. */
  is?: (wall: Date) => boolean;
}

const MONTHS = "JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC".split(" ");
const DAYS = "SUN MON TUE WED THU FRI SAT".split(" ");

/** A field of numbers from `least` to `most`: `*`, numbers, names, ranges, steps and lists of them. */
function field(
  least: number,
  most: number,
  names: readonly string[] = [],
  same = (value: number) => value,
): fc.Arbitrary<Field> {
  const every = (from: number, to: number, step: number) => {
    const values: number[] = [];
    for (let one = from; one <= to; one += step) values.push(one);
    return values;
  };
  const number = fc.integer({ min: least, max: most });
  const step = fc.integer({ min: 1, max: most });
  const written = (value: number, named: boolean) =>
    named && names[value - least] ? (names[value - least] as string) : String(value);
  const range = fc
    .tuple(number, number, fc.boolean())
    .map(([a, b, named]) => ({ from: Math.min(a, b), to: Math.max(a, b), named }));
  const part = fc.oneof(
    fc
      .tuple(number, fc.boolean())
      .map(([one, named]) => ({ text: written(one, named), values: [one] })),
    range.map(({ from, to, named }) => ({
      text: `${written(from, named)}-${written(to, named)}`,
      values: every(from, to, 1),
    })),
    fc.tuple(range, step).map(([{ from, to }, by]) => ({
      text: `${from}-${to}/${by}`,
      values: every(from, to, by),
    })),
    step.map((by) => ({ text: `*/${by}`, values: every(least, most, by) })),
    fc
      .tuple(number, step)
      .map(([from, by]) => ({ text: `${from}/${by}`, values: every(from, most, by) })),
    fc.constantFrom(
      { text: `${least}-${most}`, values: every(least, most, 1) },
      { text: "*/1", values: every(least, most, 1) },
      { text: `${least}-${most - 1}`, values: every(least, most - 1, 1) },
    ),
  );
  return fc.oneof(
    {
      weight: 3,
      arbitrary: fc.constant({ text: "*", values: new Set(every(least, most, 1).map(same)) }),
    },
    {
      weight: 5,
      arbitrary: fc
        .array(part, { minLength: 1, maxLength: 3 })
        // One number twice in a field is refused, in words.
        .filter((parts) => {
          const all = parts.flatMap((one) => [...new Set(one.values.map(same))]);
          return new Set(all).size === all.length;
        })
        .map((parts) => ({
          text: parts.map((one) => one.text).join(","),
          values: new Set(parts.flatMap((one) => one.values.map(same))),
        })),
    },
  );
}

const week = (wall: Date) => Math.ceil(wall.getUTCDate() / 7);
const lastOf = (wall: Date) =>
  new Date(Date.UTC(wall.getUTCFullYear(), wall.getUTCMonth() + 1, 0)).getUTCDate();
const LAST_DAY: Field = {
  text: "L",
  values: new Set(),
  is: (wall) => wall.getUTCDate() === lastOf(wall),
};
const nthWeekday = fc.tuple(fc.integer({ min: 0, max: 7 }), fc.integer({ min: 1, max: 5 })).map(
  ([day, nth]): Field => ({
    text: `${day}#${nth}`,
    values: new Set(),
    is: (wall) => wall.getUTCDay() === day % 7 && week(wall) === nth,
  }),
);
const lastWeekday = fc.integer({ min: 0, max: 7 }).map(
  (day): Field => ({
    text: `${day}L`,
    values: new Set(),
    is: (wall) => wall.getUTCDay() === day % 7 && wall.getUTCDate() > lastOf(wall) - 7,
  }),
);

const line = fc
  .record({
    minute: field(0, 59),
    hour: field(0, 23),
    day: fc.oneof(
      { weight: 9, arbitrary: field(1, 31) },
      { weight: 1, arbitrary: fc.constant(LAST_DAY) },
    ),
    month: field(1, 12, MONTHS),
    // Sunday is 0, and 7.
    weekday: fc.oneof(
      { weight: 8, arbitrary: field(0, 7, [...DAYS, ""], (value) => value % 7) },
      { weight: 1, arbitrary: nthWeekday },
      { weight: 1, arbitrary: lastWeekday },
    ),
  })
  .map((fields) => {
    const cron = [fields.minute, fields.hour, fields.day, fields.month, fields.weekday]
      .map((one) => one.text)
      .join(" ");
    return { ...fields, cron, [fc.toStringMethod]: () => JSON.stringify(cron) };
  });
type Line = typeof line extends fc.Arbitrary<infer T> ? T : never;

/** Whether the line names a day: either of the two day fields when both say something, as cron has it. */
function namesDay(one: Line, wall: Date): boolean {
  if (!one.month.values.has(wall.getUTCMonth() + 1)) return false;
  const day = one.day.is?.(wall) ?? one.day.values.has(wall.getUTCDate());
  const weekday = one.weekday.is?.(wall) ?? one.weekday.values.has(wall.getUTCDay());
  if (one.day.text === "*" || one.weekday.text === "*") return day && weekday;
  return day || weekday;
}
const names = (one: Line, at: number) => {
  const wall = new Date(at);
  return (
    one.minute.values.has(wall.getUTCMinutes()) &&
    one.hour.values.has(wall.getUTCHours()) &&
    namesDay(one, wall)
  );
};

/** Every time after `from` and up to `until` at which the line fires, from each minute that passes in the zone. */
function everyTime(one: Line, zone: string, from: number, until: number): number[] {
  const everyHour = one.hour.values.size === 24;
  const times: number[] = [];
  const start = Math.floor(from / MINUTE) * MINUTE + MINUTE;
  for (let block = start; block <= until; block += DAY) {
    const offset = zoneOffset(zone, block - MINUTE);
    const still =
      [6, 12, 18, 24].every((h) => zoneOffset(zone, block + h * HOUR) === offset) &&
      zoneOffset(zone, block - DAY) === offset;
    if (
      still &&
      !namesDay(one, new Date(block + offset)) &&
      !namesDay(one, new Date(block + offset + DAY))
    )
      continue;
    let before = offset;
    for (let at = block; at < block + DAY && at <= until; at += MINUTE) {
      const now = still ? offset : zoneOffset(zone, at);
      let fires = false;
      // Skipped by the clocks going forward: once, as they land.
      if (now > before)
        for (let wall = at + before; wall < at + now; wall += MINUTE) fires ||= names(one, wall);
      before = now;
      if (names(one, at + now)) {
        // Shown twice by the clocks going back: the first time only, unless the hour is `*`.
        let again = false;
        if (!still && !everyHour)
          for (let was = at - MINUTE; was > at - 4 * HOUR; was -= MINUTE)
            again ||= was + zoneOffset(zone, was) === at + now;
        fires ||= !again;
      }
      if (fires) times.push(at);
    }
  }
  return times;
}

const zones = [...Intl.supportedValuesOf("timeZone"), "UTC"];
const FIRST = Date.UTC(2026, 0, 1);
/** Zones whose clocks change by half an hour, two hours, at midnight, or on days of their own. */
const zone = fc.oneof(
  fc.constantFrom(
    "UTC",
    "Europe/London",
    "America/New_York",
    "Australia/Lord_Howe",
    "Antarctica/Troll",
    "Africa/Casablanca",
    "Africa/Cairo",
    "America/Havana",
    "America/Santiago",
    "Pacific/Chatham",
    "Asia/Beirut",
    "America/Nuuk",
    "Pacific/Easter",
    "Asia/Gaza",
  ),
  fc.constantFrom(...zones),
);
/** The moment to start from: any, or in the two days before the zone's clocks change. */
const moment = fc
  .tuple(
    zone,
    fc.integer({ min: 0, max: 4 * 365 * 24 * 60 }),
    fc.boolean(),
    fc.integer({ min: 0, max: 2 * DAY }),
    fc.nat(59_999),
  )
  .map(([zone, minutes, near, ahead, ms]) => {
    const at = FIRST + minutes * MINUTE + ms;
    if (!near) return { zone, from: at };
    for (let day = at; day < at + 366 * DAY; day += DAY)
      if (zoneOffset(zone, day) !== zoneOffset(zone, day + DAY))
        return { zone, from: day + DAY - ahead };
    return { zone, from: at };
  });

afterEach(() => vi.useRealTimers());

const COUNT = 6;
const iso = (times: readonly (number | Date)[]) => times.map((one) => new Date(one).toISOString());

describe("the next times of a schedule", () => {
  test(
    "are each minute the line names in its zone, in order, and the same asked again from the first",
    () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      fc.assert(
        fc.property(line, moment, (one, { zone, from }) => {
          vi.setSystemTime(from);
          // February 30th: a line that names no day is refused, in words.
          const never = !Array.from({ length: 8 * 366 }, (_, day) => FIRST + day * DAY).some(
            (day) => namesDay(one, new Date(day)),
          );
          if (never) {
            expect(scheduleProblem({ cron: one.cron, timezone: zone })).toBeTruthy();
            return;
          }
          const times = nextFireTimes(one.cron, zone, COUNT);
          expect(times).toHaveLength(COUNT);
          // Every minute is looked at, so the times far ahead of a line that fires rarely are not.
          const until = Math.min((times.at(-1) as Date).getTime(), from + 400 * DAY);
          expect(iso(times.filter((time) => time.getTime() <= until))).toEqual(
            iso(everyTime(one, zone, from, until)),
          );
          vi.setSystemTime(times[0] as Date);
          expect(iso(nextFireTimes(one.cron, zone, COUNT - 1))).toEqual(iso(times.slice(1)));
        }),
        runs(100),
      );
    },
    PROPERTY_TIMEOUT,
  );
});
