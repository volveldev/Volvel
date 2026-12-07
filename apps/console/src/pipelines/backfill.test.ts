import { expect, test } from "vitest";
import { guideRows, guideWords, quickRange } from "./Backfill.tsx";

test("the quick picks are the 7 days before today and the last calendar month, in UTC", () => {
  const now = new Date("2026-12-06T23:30:00Z");
  expect(quickRange("week", now)).toEqual({ from: "2026-11-29", to: "2026-12-05" });
  expect(quickRange("month", now)).toEqual({ from: "2026-11-01", to: "2026-11-30" });
  // January's last month is the December before it.
  expect(quickRange("month", new Date("2027-01-15T00:00:00Z"))).toEqual({
    from: "2026-12-01",
    to: "2026-12-31",
  });
});

const daySlice = {
  written: 1204,
  given: 1204,
  slice: { from: "2026-02-28", to: "2026-02-28" },
  grain: "day" as const,
  finishedAt: null,
};
const monthSlice = {
  written: 96,
  given: 96,
  slice: { from: "2023-05-01", to: "2023-05-31" },
  grain: "month" as const,
  finishedAt: null,
};
const weekSlice = {
  written: 40,
  given: 40,
  slice: { from: "2023-05-01", to: "2023-05-07" },
  grain: "week" as const,
  finishedAt: null,
};
// A whole run, as the plan gives when no slice of the grain has run: it wrote the whole table.
const wholeRun = { written: 2312, given: 2312, slice: null, grain: null, finishedAt: null };

test("a month's guide is the last month slice's rows, once for each month (#572)", () => {
  expect(guideRows(monthSlice, 1, "month")).toBe(96);
  expect(guideWords(monthSlice, 1, "month")).toBe(
    "Its last slice by month, 2023-05-01 to 2023-05-31, wrote 96 rows.",
  );
  expect(guideRows(monthSlice, 12, "month")).toBe(1152);
  expect(guideWords(monthSlice, 12, "month")).toBe(
    "Its last slice by month, 2023-05-01 to 2023-05-31, wrote 96 rows. As a guide, 12 slices like it write about 1,200 rows.",
  );
});

test("a week's guide is the last week slice's rows, never a slice of another grain (#572)", () => {
  expect(guideRows(weekSlice, 5, "week")).toBe(200);
  expect(guideWords(weekSlice, 5, "week")).toBe(
    "Its last slice by week, 2023-05-01 to 2023-05-07, wrote 40 rows. As a guide, 5 slices like it write 200 rows.",
  );
  expect(guideRows(monthSlice, 5, "week")).toBeNull();
  expect(guideWords(monthSlice, 5, "week")).toBeNull();
  expect(guideRows(daySlice, 5, "week")).toBeNull();
  expect(guideWords(daySlice, 31, "day")).toBe(
    "Its last slice by day, 2026-02-28, wrote 1,204 rows. As a guide, 31 slices like it write about 37,000 rows.",
  );
});

test("with no earlier slice of the grain the guide says nothing, never the table's size (#572)", () => {
  for (const grain of ["day", "week", "month"] as const) {
    expect(guideRows(null, 1, grain)).toBeNull();
    expect(guideWords(null, 1, grain)).toBeNull();
    expect(guideRows(wholeRun, 1, grain)).toBeNull();
    expect(guideWords(wholeRun, 1, grain)).toBeNull();
  }
  // A slice that wrote nothing says so, and no sum.
  expect(guideWords({ ...daySlice, written: 0 }, 31, "day")).toBe(
    "Its last slice by day, 2026-02-28, wrote 0 rows.",
  );
});
