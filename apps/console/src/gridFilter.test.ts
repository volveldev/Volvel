import { afterEach, describe, expect, test } from "vitest";
import { type Condition, toFilter } from "./screens/gridFilter.ts";

/** What is typed over a column of a table's rows: choices named like a form, and whole days. */

const zone = process.env.TZ;
afterEach(() => {
  if (zone === undefined) delete process.env.TZ;
  else process.env.TZ = zone;
});

describe("a choice named like one of the forms", () => {
  const choices = [
    { value: "not_started", label: "Not started" },
    { value: "done", label: "Done" },
    { value: "none", label: "Empty" },
    { value: "a|b", label: "A | B" },
  ];
  test("is found by its name, in any case", () => {
    const is = (value: string) => ({ op: "eq", value });
    expect(toFilter("enum", "Not started", choices)).toEqual(is("not_started"));
    expect(toFilter("enum", "not started", choices)).toEqual(is("not_started"));
    expect(toFilter("enum", "Empty", choices)).toEqual(is("none"));
    expect(toFilter("enum", "A | B", choices)).toEqual(is("a|b"));
    expect(toFilter("enum", "not paid", [{ value: "not paid" }, { value: "paid" }])).toEqual(
      is("not paid"),
    );
    expect(toFilter("enum_list", "Not started", choices)).toEqual({
      op: "has",
      value: "not_started",
    });
    expect(toFilter("enum", "Not started | Done", choices)).toEqual({
      op: "in",
      value: ["not_started", "done"],
    });
  });

  test("and every other text still means what it did", () => {
    expect(toFilter("enum", "not done", choices)).toEqual({ op: "ne", value: "done" });
    expect(toFilter("enum", "!Not started", choices)).toEqual({ op: "ne", value: "not_started" });
    expect(toFilter("enum", "null", choices)).toEqual({ op: "is_null", value: true });
    expect(toFilter("text", "not started")).toEqual({ op: "ne", value: "started" });
  });
});

describe("a day in a date and time column is the whole day, where the reader is", () => {
  const holds = (condition: Condition, at: string): boolean => {
    if ("and" in condition) return condition.and.every((one) => holds(one, at));
    if ("or" in condition) return condition.or.some((one) => holds(one, at));
    const value = condition.value as string;
    const test = { eq: at === value, gte: at >= value, lte: at <= value, gt: at > value };
    return { ...test, lt: at < value, ne: at !== value }[condition.op as "eq"];
  };
  /** Which of these moments, on the reader's clock, a text finds. */
  const found = (text: string, ...moments: string[]) =>
    moments.filter((one) =>
      holds(toFilter("timestamp", text) as Condition, new Date(one).toISOString()),
    );
  const before = "2026-05-31T23:59:59.999";
  const first = "2026-06-01T00:00";
  const last = "2026-06-03T23:59:59.999";
  const after = "2026-06-04T00:00";

  test.each(["UTC", "America/New_York", "Asia/Kolkata", "Pacific/Auckland"])("in %s", (tz) => {
    process.env.TZ = tz;
    const all = [before, first, last, after];
    expect(found("2026-06-01..2026-06-03", ...all)).toEqual([first, last]);
    expect(found("..2026-06-03", ...all)).toEqual([before, first, last]);
    expect(found("2026-06-01..", ...all)).toEqual([first, last, after]);
    expect(found("<= 2026-06-03", ...all)).toEqual([before, first, last]);
    expect(found("> 2026-06-03", ...all)).toEqual([after]);
    expect(found(">= 2026-06-01", ...all)).toEqual([first, last, after]);
    expect(found("< 2026-06-01", ...all)).toEqual([before]);
    expect(found("2026-06-03", ...all)).toEqual([last]);
    expect(found("!2026-06-03", ...all)).toEqual([before, first, after]);
    expect(found("2026-06-01 | 2026-06-03", ...all)).toEqual([first, last]);
  });

  test("on a day of 23 or 25 hours, and one that begins at 01:00", () => {
    process.env.TZ = "America/New_York";
    expect(toFilter("timestamp", "2026-03-08")).toEqual({
      and: [
        { op: "gte", value: "2026-03-08T05:00:00.000Z" },
        { op: "lt", value: "2026-03-09T04:00:00.000Z" },
      ],
    });
    process.env.TZ = "Africa/Cairo";
    expect(toFilter("timestamp", "2026-04-24")).toEqual({
      and: [
        { op: "gte", value: "2026-04-23T22:00:00.000Z" },
        { op: "lt", value: "2026-04-24T21:00:00.000Z" },
      ],
    });
  });

  test("a time is that moment, and a date column compares days", () => {
    process.env.TZ = "UTC";
    expect(toFilter("timestamp", "..2026-06-03 09:00")).toEqual({
      op: "lte",
      value: "2026-06-03T09:00:00.000Z",
    });
    expect(toFilter("date", "..2026-06-03")).toEqual({ op: "lte", value: "2026-06-03" });
    expect(() => toFilter("timestamp", "2026-06-31")).toThrow("Enter a day that exists");
  });
});
