import { describe, expect, test } from "vitest";
import {
  asEvery,
  cronOf,
  daysField,
  type PlainTime,
  plainOf,
  scheduleLine,
  scheduleSaid,
  timeWords,
} from "./scheduleWords.ts";

describe("a schedule in plain terms and as a cron line", () => {
  test("each plain choice makes a cron line that reads back as the same choice", () => {
    const times = [
      { every: "hourly", days: [0, 1, 2, 3, 4, 5, 6], hour: 0, minute: 15 },
      { every: "hourly", days: [1, 2, 3, 4, 5], hour: 0, minute: 0 },
      { every: "daily", days: [0, 1, 2, 3, 4, 5, 6], hour: 9, minute: 0 },
      { every: "daily", days: [1, 2, 3, 4, 5], hour: 8, minute: 0 },
      { every: "daily", days: [0, 6], hour: 10, minute: 30 },
      { every: "daily", days: [1, 3, 5], hour: 23, minute: 59 },
      { every: "weekly", days: [1], hour: 9, minute: 0 },
      { every: "weekly", days: [0], hour: 0, minute: 0 },
    ] as const;
    for (const time of times) {
      const cron = cronOf({ ...time, days: [...time.days] });
      expect(plainOf(cron)).toEqual({ ...time, days: [...time.days] });
    }
    expect(cronOf({ every: "daily", days: [1, 2, 3, 4, 5], hour: 8, minute: 0 })).toBe(
      "0 8 * * 1-5",
    );
  });

  test("a cron line a person wrote reads as a plain choice when it is one, and is Custom when not", () => {
    expect(plainOf("0 8 * * MON-FRI")).toMatchObject({ every: "daily", days: [1, 2, 3, 4, 5] });
    expect(plainOf("0 9 * * 7")).toMatchObject({ every: "weekly", days: [0] });
    expect(plainOf("0 9 * * 5-7")).toMatchObject({ every: "daily", days: [0, 5, 6] });
    expect(plainOf("*/5 * * * *")).toBeUndefined();
    expect(plainOf("0 0 1 * *")).toMatchObject({ every: "monthly", dayOfMonth: 1, hour: 0 });
    // A day of the month that some months lack, or a day of the month and of the week, is Cron.
    expect(plainOf("0 0 31 * *")).toBeUndefined();
    expect(plainOf("0 0 1 * 1")).toBeUndefined();
    expect(plainOf("0 8-17 * * *")).toBeUndefined();
    expect(plainOf("0 8 * *")).toBeUndefined();
  });

  test("the days are written as cron writes them", () => {
    expect(daysField([0, 1, 2, 3, 4, 5, 6])).toBe("*");
    expect(daysField([1, 2, 3, 4, 5])).toBe("1-5");
    expect(daysField([0, 6])).toBe("0,6");
    expect(daysField([1, 2, 4])).toBe("1,2,4");
  });

  test("changing how often keeps the time, and what days still fit", () => {
    const weekdays = { every: "daily", days: [1, 2, 3, 4, 5], hour: 8, minute: 0 } as const;
    expect(cronOf(asEvery({ ...weekdays, days: [...weekdays.days] }, "weekly"))).toBe("0 8 * * 1");
    expect(cronOf(asEvery({ ...weekdays, days: [...weekdays.days] }, "hourly"))).toBe(
      "0 * * * 1-5",
    );
  });

  test("in words", () => {
    expect(timeWords("0 8 * * 1-5")).toBe("every weekday at 08:00");
    expect(timeWords("0 9 * * *")).toBe("every day at 09:00");
    expect(timeWords("0 9 * * 1")).toBe("on Mondays at 09:00");
    expect(timeWords("15 * * * *")).toBe("every hour at :15");
    expect(timeWords("0 0 1 * *")).toBe("every month on the 1st at 00:00");
    expect(timeWords("0 0 31 * *")).toBeUndefined();
  });

  test("a schedule's row and its place in a sentence (#681)", () => {
    expect(scheduleLine("0 * * * *")).toEqual({
      sentence: "Every hour at :00",
      days: "Every day of the week",
    });
    expect(scheduleLine("30 6 * * 1-5")).toEqual({ sentence: "Weekdays at 06:30" });
    expect(scheduleLine("0 9 * * *")).toEqual({ sentence: "Every day at 09:00" });
    expect(scheduleLine("0 9 * * 1")).toEqual({ sentence: "Mondays at 09:00" });
    expect(scheduleLine("0 6 2 * *")).toEqual({ sentence: "The 2nd of each month at 06:00" });
    expect(scheduleLine("*/5 * * * *")).toEqual({ sentence: "*/5 * * * *", cron: true });
    expect(scheduleSaid("0 * * * *")).toBe("every hour at :00");
    expect(scheduleSaid("30 6 * * 1-5")).toBe("weekdays at 06:30");
    expect(scheduleSaid("0 9 * * 1")).toBe("Mondays at 09:00");
    expect(scheduleSaid("15 * * * 0,6")).toBe("every hour at :15 on weekends");
    expect(scheduleSaid("*/5 * * * *")).toBe("on cron */5 * * * *");
    expect(cronOf(asEvery(plainOf("30 6 * * 1-5") as PlainTime, "monthly"))).toBe("30 6 1 * *");
    expect(cronOf(asEvery(plainOf("30 6 1 * *") as PlainTime, "daily"))).toBe("30 6 * * *");
  });
});
