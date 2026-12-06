import { describe, expect, test } from "vitest";
import {
  dayOf,
  firstKeptDay,
  parseDay,
  partitionEnd,
  partitionLast,
  partitionOf,
  partitionsBetween,
  partitionWords,
  rangeOf,
  sliceOf,
  slicesOf,
  sliceWords,
  wholePartitions,
  wholeSlice,
} from "./backfill.js";

/** A backfill's slices (decision 0019 §6): cut at midnight UTC, the first and last cut to the range. */
describe("slices of a range", () => {
  test("by day, both days included", () => {
    const march = slicesOf({ from: "2026-03-01", to: "2026-03-31", slice: "day" });
    expect(march).toHaveLength(31);
    expect(march[0]).toEqual({ from: "2026-03-01", to: "2026-03-02" });
    expect(march[30]).toEqual({ from: "2026-03-31", to: "2026-04-01" });
    expect(slicesOf({ from: "2026-03-05", to: "2026-03-05", slice: "day" })).toEqual([
      { from: "2026-03-05", to: "2026-03-06" },
    ]);
  });

  test("by week, Monday to Sunday, the first and last cut to the range", () => {
    // 2026-03-01 is a Sunday; 2026-03-31 a Tuesday.
    expect(slicesOf({ from: "2026-03-01", to: "2026-03-31", slice: "week" })).toEqual([
      { from: "2026-03-01", to: "2026-03-02" },
      { from: "2026-03-02", to: "2026-03-09" },
      { from: "2026-03-09", to: "2026-03-16" },
      { from: "2026-03-16", to: "2026-03-23" },
      { from: "2026-03-23", to: "2026-03-30" },
      { from: "2026-03-30", to: "2026-04-01" },
    ]);
  });

  test("by month, across a year and a leap day", () => {
    expect(slicesOf({ from: "2027-12-15", to: "2028-03-01", slice: "month" })).toEqual([
      { from: "2027-12-15", to: "2028-01-01" },
      { from: "2028-01-01", to: "2028-02-01" },
      { from: "2028-02-01", to: "2028-03-01" },
      { from: "2028-03-01", to: "2028-03-02" },
    ]);
  });

  test("a year by day is 365 or 366; counting stops past the most", () => {
    expect(slicesOf({ from: "2026-01-01", to: "2026-12-31", slice: "day" })).toHaveLength(365);
    expect(slicesOf({ from: "2028-01-01", to: "2028-12-31", slice: "day" })).toHaveLength(366);
    expect(slicesOf({ from: "1900-01-01", to: "2099-12-31", slice: "day" }, 366)).toHaveLength(367);
  });

  test("a range that is not one has no slices", () => {
    expect(slicesOf({ from: "2026-03-31", to: "2026-03-01", slice: "day" })).toEqual([]);
    expect(slicesOf({ from: "2026-02-30", to: "2026-03-01", slice: "day" })).toEqual([]);
  });
});

describe("days", () => {
  test("only a day of the calendar, written YYYY-MM-DD", () => {
    expect(parseDay("2026-03-01")?.toISOString()).toBe("2026-03-01T00:00:00.000Z");
    expect(parseDay("2026-02-29")).toBeUndefined();
    expect(parseDay("2026-3-1")).toBeUndefined();
    expect(parseDay("2026-03-01T00:00")).toBeUndefined();
  });

  test("a date column read at local midnight is its own day", () => {
    expect(dayOf(new Date(2026, 2, 1))).toBe("2026-03-01");
    expect(dayOf("2026-03-01")).toBe("2026-03-01");
    expect(
      rangeOf({ range_from: new Date(2026, 2, 1), range_to: "2026-03-31", slice: "week" }),
    ).toEqual({ from: "2026-03-01", to: "2026-03-31", slice: "week" });
    expect(rangeOf({ range_from: null, range_to: null, slice: null })).toBeUndefined();
  });

  test("a slice is said by its days, its last included", () => {
    const slices = slicesOf({ from: "2026-03-01", to: "2026-03-31", slice: "week" });
    expect(sliceWords(slices[0])).toBe("2026-03-01");
    expect(sliceWords(slices[1])).toBe("2026-03-02 to 2026-03-08");
    expect(sliceOf(slices, 1)).toEqual({ at: 1, from: "2026-03-02", to: "2026-03-08" });
    expect(sliceOf(slices, null)).toBeNull();
  });
});

/** A partitioned model's partitions (decision 0021): its grain's slices, whole. */
describe("partitions", () => {
  test("a day's partition, its last day, and the one after", () => {
    // 2026-03-04 is a Wednesday: its week starts on Monday the 2nd.
    expect(partitionOf("2026-03-04", "week")).toBe("2026-03-02");
    expect(partitionLast("2026-03-04", "week")).toBe("2026-03-08");
    expect(partitionOf("2026-03-17", "month")).toBe("2026-03-01");
    expect(partitionLast("2028-02-10", "month")).toBe("2028-02-29");
    expect(partitionEnd("2026-12-01", "month")).toBe("2027-01-01");
    expect(partitionOf("2026-03-17", "day")).toBe("2026-03-17");
  });

  test("a range or a slice widened to whole partitions", () => {
    expect(
      wholePartitions({ from: "2026-02-20", to: "2026-03-05", slice: "day" }, "month"),
    ).toEqual({ from: "2026-02-01", to: "2026-03-31", slice: "month" });
    expect(wholeSlice({ from: "2026-03-04", to: "2026-03-06" }, "week")).toEqual({
      from: "2026-03-02",
      to: "2026-03-09",
    });
    expect(partitionsBetween("2026-02-20", "2026-04-02", "month")).toEqual([
      "2026-02-01",
      "2026-03-01",
      "2026-04-01",
    ]);
    expect(partitionsBetween("2026-03-01", "2026-03-15", "week")).toEqual([
      "2026-02-23",
      "2026-03-02",
      "2026-03-09",
    ]);
  });

  test("the first day kept, at the start of a partition", () => {
    const today = new Date("2026-12-06T15:00:00Z");
    // Decision 0021 §7's example: 24 months by month, on 6 December 2026.
    expect(firstKeptDay({ amount: 24, unit: "month" }, "month", today)).toBe("2024-12-01");
    expect(firstKeptDay({ amount: 24, unit: "month" }, "day", today)).toBe("2024-12-06");
    expect(firstKeptDay({ amount: 10, unit: "day" }, "day", today)).toBe("2026-11-26");
    // Four weeks before is Sunday 8 November: its week starts on Monday the 2nd.
    expect(firstKeptDay({ amount: 4, unit: "week" }, "week", today)).toBe("2026-11-02");
    // The 31st less a month is the last day of a shorter month.
    expect(
      firstKeptDay({ amount: 1, unit: "month" }, "day", new Date("2026-03-31T00:00:00Z")),
    ).toBe("2026-02-28");
  });

  test("said in words", () => {
    expect(partitionWords("2026-03-01", "month")).toBe("March 2026");
    expect(partitionWords("2026-03-02", "week")).toBe("the week of 2026-03-02");
    expect(partitionWords("2026-03-02", "day")).toBe("2026-03-02");
  });
});
