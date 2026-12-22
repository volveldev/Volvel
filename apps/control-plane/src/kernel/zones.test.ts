import { describe, expect, test } from "vitest";
import { resolveFilters } from "./data/query/filters.js";
import { clockOf, dayIn, daysBetween, startOfDayIn, todayIn } from "./zones.js";

// 19:30 on 21 November in Los Angeles; the 22nd in UTC.
const evening = new Date("2026-11-22T03:30:00Z");

describe("the reader's day (D21)", () => {
  test("is their own day in the evening, and UTC's without a zone", () => {
    expect(dayIn("America/Los_Angeles", evening)).toBe("2026-11-21");
    expect(dayIn(undefined, evening)).toBe("2026-11-22");
    expect(dayIn("Not/AZone", evening)).toBe("2026-11-22");
    expect(todayIn("America/Los_Angeles", evening).toISOString()).toBe("2026-11-21T00:00:00.000Z");
  });

  test("a page's ranges by name are counted from the reader's day", () => {
    const filters = [{ name: "when", type: "date_range" as const }];
    const read = (zone?: string) =>
      resolveFilters(filters, { when: "last_7_days" }, todayIn(zone, evening)).when;
    expect(read("America/Los_Angeles")).toEqual({ from: "2026-11-15", to: "2026-11-21" });
    expect(read()).toEqual({ from: "2026-11-16", to: "2026-11-22" });
  });

  test("a day begins at its own midnight in a zone, as the clocks stood then", () => {
    expect(startOfDayIn("2026-11-21", "America/Los_Angeles")).toBe("2026-11-21T08:00:00.000Z");
    expect(startOfDayIn("2026-07-21", "America/Los_Angeles")).toBe("2026-07-21T07:00:00.000Z");
    // The day the clocks went back: midnight was still daylight time.
    expect(startOfDayIn("2026-11-01", "America/Los_Angeles")).toBe("2026-11-01T07:00:00.000Z");
    expect(startOfDayIn("2026-11-21", undefined)).toBe("2026-11-21T00:00:00.000Z");
  });

  test("a day whose midnight the clocks skip or repeat begins at its first moment", () => {
    // Forward at midnight: there is no 00:00, and the day begins at 01:00.
    expect(startOfDayIn("2026-03-08", "America/Havana")).toBe("2026-03-08T05:00:00.000Z");
    expect(startOfDayIn("2018-11-04", "America/Sao_Paulo")).toBe("2018-11-04T03:00:00.000Z");
    // Back over midnight: 00:00 comes twice, and the day begins at the first.
    expect(startOfDayIn("2026-11-01", "America/Havana")).toBe("2026-11-01T04:00:00.000Z");
    // A day Samoa skipped begins where the next does, so nothing is on it.
    expect(startOfDayIn("2011-12-30", "Pacific/Apia")).toBe("2011-12-30T10:00:00.000Z");
    expect(startOfDayIn("2011-12-31", "Pacific/Apia")).toBe("2011-12-30T10:00:00.000Z");
  });

  test("a year half typed is still a day", () => {
    expect(startOfDayIn("0020-05-01", "Asia/Tokyo").slice(0, 10)).toBe("0020-04-30");
  });

  test("a zone's clock gives the day of a time as the zone does, and knows the names browsers send", () => {
    for (const zone of ["America/Boise", "America/Havana", "Asia/Calcutta", "Africa/Casablanca"]) {
      const { changes, offsets } = clockOf(zone);
      expect(offsets).toHaveLength(changes.length + 1);
      for (let at = Date.UTC(2026, 0, 1); at < Date.UTC(2027, 0, 1); at += 5_400_000) {
        const after = changes.filter((change) => Date.parse(change) <= at).length;
        const local = new Date(at + (offsets[after] as number) * 1000).toISOString();
        if (local.slice(0, 10) !== dayIn(zone, new Date(at)))
          throw new Error(`${new Date(at).toISOString()} in ${zone} is not ${local}`);
      }
    }
  });

  test("the days of a span each begin at their own midnight, 23 and 25 hours long too", () => {
    const span = (from: string, to: string) =>
      daysBetween(new Date(from), new Date(to), "America/Boise");
    expect(span("2026-10-31T20:00:00Z", "2026-11-03T07:00:00Z")).toEqual([
      "2026-10-31T06:00:00.000Z",
      "2026-11-01T06:00:00.000Z",
      "2026-11-02T07:00:00.000Z",
    ]);
  });
});
