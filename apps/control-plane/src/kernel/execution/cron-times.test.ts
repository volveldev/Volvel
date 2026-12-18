import { CronExpressionParser } from "cron-parser";
import { describe, expect, test } from "vitest";
import { nextCronTime, zoneOffset } from "./cron-times.js";

/**
 * A schedule's times around every change of the clocks in 2027, in zones that change by an hour,
 * by half an hour, by two hours, more than twice a year, or not at all. Each line's times, worked
 * out one after the other as the scheduler does, are compared with every real minute of the
 * days around each change, read on the zone's clock.
 */

const MINUTE = 60_000;
const HOUR = 3_600_000;
const ZONES = [
  "Australia/Lord_Howe",
  "Pacific/Chatham",
  "Antarctica/Troll",
  "America/St_Johns",
  "Europe/London",
  "America/New_York",
  "Africa/Casablanca",
  "Asia/Kathmandu",
  "UTC",
  "Asia/Gaza",
  "Asia/Tehran",
  "Pacific/Apia",
  "America/Scoresbysund",
];
const LINES = [
  "0 * * * *",
  "*/5 * * * *",
  "*/15 * * * *",
  "45 * * * *",
  "15 * * * *",
  "0 2 * * *",
  "30 2 * * *",
  "0 1 * * *",
  "0 3 * * *",
  "0 9 * * 7",
  "0 0 1 * *",
  "0 */2 * * *",
  "H H * * *",
];
const SEED = "a schedule";
/** How long before and after each change is compared. */
const AROUND = 20 * HOUR;

/** The changes of a zone's clocks in 2027, to the minute. */
function changesIn2027(zone: string): number[] {
  const changes: number[] = [];
  const from = Date.UTC(2027, 0, 1);
  const until = Date.UTC(2028, 0, 1);
  for (let at = from; at < until; at += 6 * HOUR) {
    let lo = at;
    let hi = at + 6 * HOUR;
    if (zoneOffset(zone, lo) === zoneOffset(zone, hi)) continue;
    while (hi - lo > MINUTE) {
      const mid = lo + Math.floor((hi - lo) / 2 / MINUTE) * MINUTE;
      if (zoneOffset(zone, mid) === zoneOffset(zone, lo)) lo = mid;
      else hi = mid;
    }
    changes.push(hi);
  }
  return changes;
}

/**
 * The times a line fires between two instants, from every real minute: a wall time that shows
 * fires at its first instant (or at each, for an hour of `*`), and a wall time the clocks skip
 * fires at the instant they land.
 */
function expected(cron: string, zone: string, from: number, until: number): number[] {
  const parsed = CronExpressionParser.parse(cron, {
    tz: "UTC",
    hashSeed: SEED,
    currentDate: new Date(from - 16 * HOUR),
  });
  const everyHour = parsed.fields.hour.values.length === 24;
  const matching = new Set<number>();
  for (let wall = parsed.next().getTime(); wall < until + 16 * HOUR; ) {
    matching.add(wall);
    wall = parsed.next().getTime();
  }
  const times = new Set<number>();
  const seen = new Set<number>();
  const first = Math.ceil(from / MINUTE) * MINUTE;
  let before = zoneOffset(zone, first - MINUTE);
  for (let at = first; at < until; at += MINUTE) {
    const offset = zoneOffset(zone, at);
    if (offset > before) {
      // The clocks went forward: the wall times between were skipped.
      for (let wall = at + before; wall < at + offset; wall += MINUTE) {
        if (matching.has(wall)) times.add(at);
      }
    }
    before = offset;
    const wall = at + offset;
    const again = seen.has(wall);
    seen.add(wall);
    if (matching.has(wall) && (!again || everyHour)) times.add(at);
  }
  return [...times].filter((one) => one > from).sort((a, b) => a - b);
}

/** The times a line fires between two instants, as the scheduler works them out. */
function worked(cron: string, zone: string, from: number, until: number): number[] {
  const times: number[] = [];
  let at = from;
  for (;;) {
    const next = nextCronTime(cron, zone, new Date(at), SEED).getTime();
    if (next <= at)
      throw new Error(`${cron} in ${zone} went back from ${new Date(at).toISOString()}`);
    if (next >= until) return times;
    times.push(next);
    at = next;
  }
}

describe("a schedule's times around a change of the clocks", () => {
  test("go forward, and none is missed or doubled but as the rules say, in every zone", () => {
    let compared = 0;
    let changes = 0;
    for (const zone of ZONES) {
      // A zone with no change is compared over a day too.
      const around = changesIn2027(zone);
      changes += around.length;
      for (const change of around.length ? around : [Date.UTC(2027, 5, 1)]) {
        // Starting a little after a whole minute, as a tick does.
        const from = change - AROUND + 1_234;
        const until = change + AROUND;
        for (const cron of LINES) {
          const want = expected(cron, zone, from, until);
          expect(
            worked(cron, zone, from, until).map((one) => new Date(one).toISOString()),
            `${cron} in ${zone} around ${new Date(change).toISOString()}`,
          ).toEqual(want.map((one) => new Date(one).toISOString()));
          compared += want.length;
        }
      }
    }
    // The comparison covered the changes of the year, and the times around them.
    console.info(`compared ${compared} times around ${changes} changes of the clocks`);
    expect(changes).toBeGreaterThan(12);
    expect(compared).toBeGreaterThan(10_000);
  }, 60_000);

  test("a wall time the clocks skip fires once, when they land", () => {
    // New York, 14 March 2027: 02:00 becomes 03:00 (07:00 UTC).
    expect(
      nextCronTime("30 2 * * *", "America/New_York", new Date("2027-03-14T06:00:00Z"), SEED),
    ).toEqual(new Date("2027-03-14T07:00:00Z"));
    expect(
      nextCronTime("30 2 * * *", "America/New_York", new Date("2027-03-14T07:00:00Z"), SEED),
    ).toEqual(new Date("2027-03-15T06:30:00Z"));
  });

  test("a wall time the clocks show twice fires once, but an hour of * fires every real hour", () => {
    // New York, 7 November 2027: 01:00 to 02:00 happens twice, at 05:00 and at 06:00 UTC.
    const zone = "America/New_York";
    expect(nextCronTime("30 1 * * *", zone, new Date("2027-11-07T05:00:00Z"), SEED)).toEqual(
      new Date("2027-11-07T05:30:00Z"),
    );
    expect(nextCronTime("30 1 * * *", zone, new Date("2027-11-07T05:30:00Z"), SEED)).toEqual(
      new Date("2027-11-08T06:30:00Z"),
    );
    expect(nextCronTime("30 * * * *", zone, new Date("2027-11-07T05:30:00Z"), SEED)).toEqual(
      new Date("2027-11-07T06:30:00Z"),
    );
    // Troll goes back by two hours on 31 October: 02:00 shows at 00:00 and at 02:00 UTC.
    expect(
      nextCronTime("0 2 * * *", "Antarctica/Troll", new Date("2027-10-30T00:00:00Z"), SEED),
    ).toEqual(new Date("2027-10-31T00:00:00Z"));
  });

  test("Lord Howe and Chatham, every hour and every five minutes, go forward through their changes", () => {
    // Lord Howe, 4 April 2027: 02:00 becomes 01:30 (15:00 UTC). 02:00 shows once, at 15:30 UTC.
    expect(
      nextCronTime("0 * * * *", "Australia/Lord_Howe", new Date("2027-04-03T14:00:05Z"), SEED),
    ).toEqual(new Date("2027-04-03T15:30:00Z"));
    expect(
      nextCronTime("*/5 * * * *", "Pacific/Chatham", new Date("2027-04-03T13:10:02Z"), SEED),
    ).toEqual(new Date("2027-04-03T13:15:00Z"));
  });
});
