import { describe, expect, test } from "vitest";
import { mergedNextRuns, scheduleProblem } from "./triggers.js";

/**
 * A model's next runs, merged across its schedules (#671): what the status and the draft's
 * preview list, worked out as the scheduler works each schedule out.
 */

const LA = "America/Los_Angeles";
const HOURLY = { cron: "0 * * * *", timezone: LA };
const WEEKDAYS = { cron: "30 6 * * 1-5", timezone: LA };
const at = (when: string) => new Date(when);
const runs = (schedules: Parameters<typeof mergedNextRuns>[0], count: number, after: string) =>
  mergedNextRuns(schedules, count, at(after)).map((one) => one.toISOString());

describe("merged next runs", () => {
  test("every hour at :00 and weekdays at 06:30, Pacific, merged in order", () => {
    // Friday 05:10 PDT (UTC-7).
    expect(runs([HOURLY, WEEKDAYS], 5, "2026-10-30T12:10:00Z")).toEqual([
      "2026-10-30T13:00:00.000Z",
      "2026-10-30T13:30:00.000Z",
      "2026-10-30T14:00:00.000Z",
      "2026-10-30T15:00:00.000Z",
      "2026-10-30T16:00:00.000Z",
    ]);
  });

  test("weekdays skip the weekend, and keep 06:30 local across the change to winter time", () => {
    // Friday after 06:30 PDT: next is Monday, after the clocks went back on Sunday 1 November.
    expect(runs([WEEKDAYS], 3, "2026-10-30T14:00:00Z")).toEqual([
      "2026-11-02T14:30:00.000Z",
      "2026-11-03T14:30:00.000Z",
      "2026-11-04T14:30:00.000Z",
    ]);
    // Monday 03:10 PST (UTC-8): the merge holds the hourly and the 06:30, an hour later in UTC.
    expect(runs([HOURLY, WEEKDAYS], 5, "2026-11-02T11:10:00Z")).toEqual([
      "2026-11-02T12:00:00.000Z",
      "2026-11-02T13:00:00.000Z",
      "2026-11-02T14:00:00.000Z",
      "2026-11-02T14:30:00.000Z",
      "2026-11-02T15:00:00.000Z",
    ]);
  });

  test("the night the clocks go back: no time twice, none missing in UTC order", () => {
    // Sunday 00:10 PDT. 01:00 happens twice by the clock; the scheduler's times stay ascending.
    const times = runs([HOURLY, WEEKDAYS], 5, "2026-11-01T07:10:00Z");
    expect(times).toHaveLength(5);
    expect(new Set(times).size).toBe(5);
    expect([...times].sort()).toEqual(times);
    expect(times[0]).toBe("2026-11-01T08:00:00.000Z");
    // No 06:30 on a Sunday.
    expect(times.some((one) => one.endsWith("30:00.000Z"))).toBe(false);
  });

  test("two schedules at the same minute give one time", () => {
    expect(runs([{ cron: "0 * * * *" }, { cron: "0 6 * * *" }], 3, "2026-11-02T04:10:00Z")).toEqual(
      ["2026-11-02T05:00:00.000Z", "2026-11-02T06:00:00.000Z", "2026-11-02T07:00:00.000Z"],
    );
  });

  test("a schedule with no zone fires in UTC, as the scheduler fires it", () => {
    expect(runs([{ cron: "30 6 * * *" }], 1, "2026-11-02T00:00:00Z")).toEqual([
      "2026-11-02T06:30:00.000Z",
    ]);
  });

  test("a registered schedule starts from the time it holds", () => {
    const held = at("2026-11-02T03:00:00Z");
    expect(runs([{ cron: "0 6 * * *", from: held }], 2, "2026-11-02T05:00:00Z")).toEqual([
      "2026-11-02T03:00:00.000Z",
      "2026-11-02T06:00:00.000Z",
    ]);
  });

  test("no schedules, no times", () => {
    expect(mergedNextRuns([], 5)).toEqual([]);
  });
});

describe("a schedule's problem", () => {
  test("is said in a deploy's words", () => {
    expect(scheduleProblem({ cron: "61 * * * *" })).toBe(
      '"61 * * * *" is not a usable cron expression: Constraint error, got value 61 expected range 0-59',
    );
    expect(scheduleProblem({ cron: "0 * * *" })).toBe(
      '"0 * * *" is not a usable cron expression: it must have five fields',
    );
    expect(scheduleProblem(HOURLY)).toBeUndefined();
  });
});
