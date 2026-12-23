import { describe, expect, test } from "vitest";
import { wallBound, wallToMoment } from "./source-zones.js";

/**
 * A time without a time zone, read in a zone, by Postgres's rule (decision 0023 §6). The answers
 * are Postgres 18's (`('…'::timestamp at time zone '…')::text`). Measured when it was written: every
 * quarter hour from 2011 to 2026 in eleven zones (Paris, Sydney, New York, São Paulo, Lord Howe,
 * Kolkata, Apia, Denver, London, Tehran, Santiago), 5,791,115 wall times, equal to Postgres's.
 */
describe("a wall time read in a zone", () => {
  test.each([
    // The clocks go back: the time happens twice, and the offset after the change is taken.
    ["2026-10-25 02:30:00", "Europe/Paris", "2026-10-25 01:30:00+00"],
    ["2026-04-05 02:30:00", "Australia/Sydney", "2026-04-04 16:30:00+00"],
    ["2026-11-01 01:30:00", "America/New_York", "2026-11-01 06:30:00+00"],
    // The clocks go forward: the time never happens, and the offset before the change is taken.
    ["2026-03-29 02:30:00", "Europe/Paris", "2026-03-29 01:30:00+00"],
    ["2026-10-04 02:30:00", "Australia/Sydney", "2026-10-03 16:30:00+00"],
    ["2026-03-08 02:30:00", "America/New_York", "2026-03-08 07:30:00+00"],
    // An ordinary day.
    ["2026-07-01 12:00:00", "Europe/Paris", "2026-07-01 10:00:00+00"],
  ])("%s in %s is %s, as Postgres says", (wall, zone, moment) => {
    expect(wallToMoment(wall, zone)).toBe(moment);
  });

  test("the fraction of a second is kept to the digit", () => {
    expect(wallToMoment("2026-01-31 23:59:59.999999", "America/Denver")).toBe(
      "2026-02-01 06:59:59.999999+00",
    );
    expect(wallToMoment("9999-12-31 23:59:59.999999", "UTC")).toBe("9999-12-31 23:59:59.999999+00");
  });

  test("a T between the day and the time is read as a space is", () => {
    expect(wallToMoment("2026-07-01T12:00:00", "UTC")).toBe("2026-07-01 12:00:00+00");
  });

  test("text that is not a wall time is given back, for the platform to refuse with its row", () => {
    expect(wallToMoment("not a time", "Europe/Paris")).toBe("not a time");
    expect(wallToMoment("2026-07-01 12:00:00+02", "Europe/Paris")).toBe("2026-07-01 12:00:00+02");
  });
});

describe("a bound that is a moment, among a zone's wall times", () => {
  test.each([
    ["2026-07-01 10:00:00+00", "Europe/Paris", { at: "2026-07-01 12:00:00", exact: true }],
    ["2026-07-01T10:00:00.123456+02:00", "UTC", { at: "2026-07-01 08:00:00.123456", exact: true }],
    ["2026-02-01 06:59:59.5-07", "UTC", { at: "2026-02-01 13:59:59.5", exact: true }],
    // The first 02:30 of the night the clocks go back. Every 02:xx is read as the second pass, so
    // all of them are after it.
    ["2026-10-25 00:30:00+00", "Europe/Paris", { at: "2026-10-25 02:00:00", exact: false }],
    ["2026-10-25 01:30:00Z", "Europe/Paris", { at: "2026-10-25 02:30:00", exact: true }],
    // 03:30 as the clocks go forward: 02:30, which never happens, is read as the same moment.
    [
      "2026-03-29 01:30:00.5+00",
      "Europe/Paris",
      {
        at: "2026-03-29 02:30:00.5",
        exact: true,
        skipped: { from: "2026-03-29 03:00:00", to: "2026-03-29 03:30:00.5" },
      },
    ],
  ])("%s in %s", (moment, zone, bound) => {
    expect(wallBound(moment, zone)).toEqual(bound);
  });

  test("a text with no offset is that wall time already, and one that is no time is itself", () => {
    expect(wallBound("2026-07-01 10:00:00.25", "Europe/Paris").at).toBe("2026-07-01 10:00:00.25");
    expect(wallBound("infinity", "Europe/Paris").at).toBe("infinity");
  });

  /**
   * What a replace deletes is what its read gives (#1019): of every quarter hour a clock can show,
   * the ones on each side of the bound are those whose moment is on that side. For a bound at
   * every quarter hour of a year, in zones on both sides of UTC, 30 and 45 minutes off the others,
   * whose clocks change by an hour, by half an hour, not at all, and by a whole day.
   */
  test.each([
    ["Europe/Madrid", 2026],
    ["America/New_York", 2026],
    ["America/St_Johns", 2026],
    ["Asia/Kolkata", 2026],
    ["Asia/Kathmandu", 2026],
    ["Pacific/Chatham", 2026],
    ["Australia/Lord_Howe", 2026],
    ["Africa/Casablanca", 2026],
    ["Pacific/Apia", 2011],
  ])(
    "every bound parts the rows of %s in %i by their moments, at its lower and its upper end",
    (zone, year) => {
      const quarter = 900_000;
      const start = Date.UTC(year, 0, 1);
      const text = (ms: number) => new Date(ms).toISOString().slice(0, 19);
      const ms = (wall: string) => Date.parse(`${wall.slice(0, 19).replace(" ", "T")}Z`);
      // The quarter hours the clocks show, with a day more at each end, and the moment of each.
      const shown = Array.from({ length: 367 * 96 }, (_, at) => start + (at - 96) * quarter);
      const moments = shown.map((wall) => ms(wallToMoment(text(wall), zone)));
      const wrong: string[] = [];
      for (let at = 0; at < 365 * 96; at += 1) {
        const moment = start + at * quarter;
        const bound = wallBound(`${text(moment)}+00`, zone);
        const first = ms(bound.at);
        const from = bound.skipped ? ms(bound.skipped.from) : 0;
        const to = bound.skipped ? ms(bound.skipped.to) : 0;
        // A wall time is at most a day from its moment.
        for (let row = Math.max(at - 8, 0); row <= at + 200 && row < shown.length; row += 1) {
          const wall = shown[row] as number;
          const held = moments[row] as number;
          const included = wall >= first && (wall < from || wall >= to);
          const past = (bound.exact ? wall > first : wall >= first) && (wall < from || wall > to);
          // The rows before an upper bound are the others of `included`.
          if (included !== held >= moment || past !== held > moment)
            wrong.push(`${text(wall)} against ${text(moment)}Z`);
        }
      }
      expect(wrong).toEqual([]);
    },
    30_000,
  );
});
