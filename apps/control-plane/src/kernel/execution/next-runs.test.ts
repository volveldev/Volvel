import { describe, expect, test } from "vitest";
import { mergedNextRuns, NEXT_RUNS_MOST, scheduleProblem, scheduleSource } from "./triggers.js";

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

describe("a schedule the scheduler takes can always be worked out", () => {
  const MARCH = at("2026-03-08T01:30:00Z");
  /** Its next time from every third hour of the coming year, as the scheduler works it out. */
  const everyHourOfTheYear = (schedule: { cron: string; timezone?: string; seed?: string }) => {
    for (let hour = 0; hour < 366 * 24; hour += 3) {
      scheduleSource.nextFire?.(
        schedule,
        new Date(MARCH.getTime() + hour * 3_600_000 + 7 * 60_000),
      );
    }
  };

  test("an ordinary line in a zone whose clocks change by half an hour is taken, and goes forward", () => {
    // Lord Howe Island moves its clocks by half an hour.
    for (const cron of ["0 9 * * 7", "0 * * * *", "0 2 * * *"]) {
      const schedule = { cron, timezone: "Australia/Lord_Howe" };
      expect(scheduleProblem(schedule, MARCH), cron).toBeUndefined();
      let after = MARCH;
      for (const next of mergedNextRuns([schedule], NEXT_RUNS_MOST, MARCH)) {
        expect(next.getTime()).toBeGreaterThan(after.getTime());
        after = next;
      }
    }
  });

  test("an H that stands for a value the line already has is refused in plain words", () => {
    let seed = "";
    for (let i = 0; i < 500 && !seed; i += 1) {
      if (scheduleProblem({ cron: "0 3,H * * *", seed: `schedule-${i}` }, MARCH))
        seed = `schedule-${i}`;
    }
    expect(scheduleProblem({ cron: "0 3,H * * *", seed }, MARCH)).toBe(
      '"0 3,H * * *" is not a usable cron expression: H stands for 3 for this schedule, and the ' +
        "line already has 3. Use another value, or H on its own.",
    );
    expect(scheduleProblem({ cron: "0 3,3 * * *" }, MARCH)).toBe(
      '"0 3,3 * * *" is not a usable cron expression: it has 3 twice in one field.',
    );
    expect(scheduleProblem({ cron: "0 3 * * *", timezone: "Mars/Olympus" }, MARCH)).toBe(
      '"Mars/Olympus" is not a time zone. Use a name such as Europe/Berlin or UTC.',
    );
  });

  test("a time it takes in a zone with changes of the clocks has a next time from any time of the year", () => {
    for (const schedule of [
      { cron: "30 2 * * *", timezone: "Australia/Lord_Howe" },
      { cron: "*/30 * * * *", timezone: "Australia/Lord_Howe" },
      { cron: "0 * * * *", timezone: "Australia/Lord_Howe" },
      { cron: "*/5 * * * *", timezone: "Pacific/Chatham" },
      { cron: "30 2 * * *", timezone: "Europe/London" },
      { cron: "0 9 * * 0", timezone: "Pacific/Chatham" },
    ]) {
      expect(scheduleProblem(schedule, MARCH), schedule.cron).toBeUndefined();
      expect(() => everyHourOfTheYear(schedule)).not.toThrow();
    }
  }, 30_000);

  test("an H gives the same answer every time for the same schedule, and the check is what runs", () => {
    const answers = new Set<string>();
    for (let i = 0; i < 150; i += 1)
      answers.add(scheduleProblem({ cron: "0 3,H * * *" }, MARCH) ?? "");
    expect(answers.size).toBe(1);

    let taken = 0;
    for (let i = 0; i < 48; i += 1) {
      const schedule = { cron: "0 3,H * * *", seed: `schedule-${i}` };
      const problem = scheduleProblem(schedule, MARCH);
      for (let again = 0; again < 3; again += 1) {
        expect(scheduleProblem(schedule, MARCH)).toBe(problem);
      }
      if (problem) {
        expect(problem).toContain('"0 3,H * * *" is not a usable cron expression');
        continue;
      }
      taken += 1;
      const first = runs([schedule], 5, "2026-03-08T01:30:00Z");
      for (let again = 0; again < 20; again += 1) {
        expect(runs([schedule], 5, "2026-03-08T01:30:00Z")).toEqual(first);
      }
    }
    // Most choices of H are another hour than 3.
    expect(taken).toBeGreaterThan(36);
  }, 30_000);

  test("an H spreads schedules with the same line over the hour", () => {
    const minutes = new Set<number>();
    for (let i = 0; i < 20; i += 1) {
      const [first] = mergedNextRuns([{ cron: "H * * * *", seed: `schedule-${i}` }], 1, MARCH);
      minutes.add(first?.getUTCMinutes() ?? -1);
    }
    expect(minutes.size).toBeGreaterThan(5);
  });
});
