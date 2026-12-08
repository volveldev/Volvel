import { describe, expect, test } from "vitest";
import { momentToWall, wallToMoment } from "./source-zones.js";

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

describe("a moment as a wall time in a zone, for a watermark's bound", () => {
  test.each([
    ["2026-07-01 10:00:00+00", "Europe/Paris", "2026-07-01 12:00:00"],
    ["2026-10-25 00:30:00+00", "Europe/Paris", "2026-10-25 02:30:00"],
    ["2026-10-25 01:30:00Z", "Europe/Paris", "2026-10-25 02:30:00"],
    ["2026-07-01T10:00:00.123456+02:00", "UTC", "2026-07-01 08:00:00.123456"],
    ["2026-02-01 06:59:59.5-07", "UTC", "2026-02-01 13:59:59.5"],
  ])("%s in %s is %s", (moment, zone, wall) => {
    expect(momentToWall(moment, zone)).toBe(wall);
  });

  test("a text with no offset is that wall time already", () => {
    expect(momentToWall("2026-07-01 10:00:00.25", "Europe/Paris")).toBe("2026-07-01 10:00:00.25");
  });
});
