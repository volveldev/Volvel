import { expect, test } from "vitest";
import {
  dayRows,
  monthRows,
  monthsWords,
  partitionOf,
  partitionsBetween,
  quickPick,
  runsOf,
  slicesOf,
  sliceWords,
  weekRows,
} from "./backfillPicks.ts";

const TODAY = "2026-12-10";

test("a partition holds a day: a month from its 1st, a week from its Monday, in UTC", () => {
  expect(partitionOf("2026-12-10", "month")).toBe("2026-12-01");
  // 10 December 2026 is a Thursday.
  expect(partitionOf("2026-12-10", "week")).toBe("2026-12-07");
  expect(partitionOf("2026-12-07", "week")).toBe("2026-12-07");
  expect(partitionOf("2026-12-10", "day")).toBe("2026-12-10");
  expect(partitionsBetween("2026-12-01", "2026-10-15", "month")).toEqual([
    "2026-10-01",
    "2026-11-01",
    "2026-12-01",
  ]);
});

test("picks are runs of partitions that follow one another, each its own backfill", () => {
  expect(runsOf(["2026-12-01", "2026-11-01", "2026-05-01"], "month")).toEqual([
    { starts: ["2026-05-01"], from: "2026-05-01", to: "2026-05-31" },
    { starts: ["2026-11-01", "2026-12-01"], from: "2026-11-01", to: "2026-12-31" },
  ]);
  // Across a year, and weeks by their Mondays.
  expect(runsOf(["2025-12-01", "2026-01-01"], "month")).toHaveLength(1);
  expect(runsOf(["2026-11-30", "2026-12-07", "2026-12-21"], "week").map((r) => r.to)).toEqual([
    "2026-12-13",
    "2026-12-27",
  ]);
  expect(runsOf([], "day")).toEqual([]);
});

test("days not stored by a grain are cut into slices, cut to the days picked: nothing widened", () => {
  // 3 to 9 December 2026, by week: Thursday to Sunday, then Monday to Wednesday.
  expect(slicesOf("2026-12-03", "2026-12-09", "week")).toEqual([
    { from: "2026-12-03", to: "2026-12-06" },
    { from: "2026-12-07", to: "2026-12-09" },
  ]);
  expect(slicesOf("2026-11-29", "2026-12-02", "month")).toEqual([
    { from: "2026-11-29", to: "2026-11-30" },
    { from: "2026-12-01", to: "2026-12-02" },
  ]);
  expect(slicesOf("2026-12-03", "2026-12-05", "day")).toHaveLength(3);
});

test("a slice and a run of months in words", () => {
  expect(sliceWords({ from: "2026-11-01", to: "2026-11-30" })).toBe("November 2026");
  expect(sliceWords({ from: "2026-12-03", to: "2026-12-06" })).toBe("3 to 6 December 2026");
  expect(sliceWords({ from: "2026-11-30", to: "2026-12-06" })).toBe(
    "30 November to 6 December 2026",
  );
  expect(sliceWords({ from: "2026-12-04", to: "2026-12-04" })).toBe("4 December 2026");
  expect(monthsWords("2023-05-01", "2023-05-31")).toBe("May 2023");
  expect(monthsWords("2025-11-01", "2026-01-31")).toBe("November 2025 to January 2026");
});

test("months: a row for each year, rows or none, greyed past what it keeps or not yet", () => {
  const facts = new Map([
    [
      "2026-11-01",
      {
        starts: "2026-11-01",
        last: "2026-11-30",
        state: "succeeded",
        rows: 360,
        pipelineRunId: "p",
      },
    ],
  ]);
  const limits = { today: TODAY, firstKept: "2025-01-01", keep: "24 months" };
  const rows = monthRows(2024, facts, limits);
  expect(rows.map((row) => row.label)).toEqual(["2024", "2025", "2026"]);
  const [y2024, , y2026] = rows;
  expect(y2024?.cells[0]).toMatchObject({ label: "J", off: "Older than it keeps (24 months)" });
  expect(y2026?.cells[10]).toMatchObject({ words: "November 2026", rows: 360, current: false });
  expect(y2026?.cells[11]).toMatchObject({ rows: null, current: true });
  // On a phone, a year is two rows of six.
  const phone = monthRows(2026, facts, limits, 6);
  expect(phone.map((row) => row.cells.length)).toEqual([6, 6]);
  // A model not stored by a grain: rows unknown.
  expect(monthRows(2026, undefined, { today: TODAY })[0]?.cells[0]?.rows).toBeUndefined();
});

test("weeks by the month of their Monday; days as a calendar, Monday first", () => {
  const weeks = weekRows(2026, undefined, { today: TODAY });
  expect(weeks).toHaveLength(12);
  // December 2026's Mondays: 7, 14, 21, 28; the week of 30 November is November's.
  expect(weeks[11]?.cells.map((one) => one?.label)).toEqual(["7", "14", "21", "28"]);
  expect(weeks[11]?.cells[1]?.off).toBe("Not yet");
  const days = dayRows("2026-12", undefined, { today: TODAY });
  // 1 December 2026 is a Tuesday: Monday's place is empty.
  expect(days[0]?.cells[0]).toBeNull();
  expect(days[0]?.cells[1]?.label).toBe("1");
  expect(days.flatMap((row) => row.cells).filter(Boolean)).toHaveLength(31);
});

test("quick picks: this one, the last few, and every one with rows", () => {
  expect(quickPick("this", "month", [], TODAY)).toEqual(["2026-12-01"]);
  expect(quickPick("recent", "month", [], TODAY)).toEqual([
    "2026-10-01",
    "2026-11-01",
    "2026-12-01",
  ]);
  expect(quickPick("recent", "week", [], TODAY)).toEqual([
    "2026-11-16",
    "2026-11-23",
    "2026-11-30",
    "2026-12-07",
  ]);
  expect(quickPick("recent", "day", [], TODAY)).toHaveLength(7);
  const cells = [
    { starts: "a", last: "a", label: "", words: "", rows: 3, current: false },
    { starts: "b", last: "b", label: "", words: "", rows: 0, current: false },
    { starts: "c", last: "c", label: "", words: "", rows: 5, off: "Not yet", current: false },
  ];
  expect(quickPick("rows", "month", cells, TODAY)).toEqual(["a"]);
});
