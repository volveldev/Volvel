import { expect, test } from "vitest";
import { guideWords, quickRange } from "./Backfill.tsx";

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

test("the guide is the last comparable run, and about the range's rows for a slice", () => {
  expect(guideWords(null, 31, "day")).toBe(
    "It has not run yet, so there is no guide to how many rows a slice writes.",
  );
  const last = {
    written: 1204,
    given: 1204,
    slice: { from: "2026-02-28", to: "2026-02-28" },
    grain: "day" as const,
    finishedAt: null,
  };
  expect(guideWords(last, 31, "day")).toBe(
    "Its last slice by day, 2026-02-28, wrote 1,204 rows. As a guide, 31 slices like it write about 37,000 rows.",
  );
  expect(guideWords({ ...last, slice: null, grain: null }, 31, "day")).toBe(
    "Its last run wrote 1,204 rows.",
  );
  // A slice of another grain, or one that wrote nothing, is no guide to the range.
  expect(guideWords(last, 5, "week")).toBe("Its last slice by day, 2026-02-28, wrote 1,204 rows.");
  expect(guideWords({ ...last, written: 0 }, 31, "day")).toBe(
    "Its last slice by day, 2026-02-28, wrote 0 rows.",
  );
});
