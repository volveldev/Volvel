import { Ajv } from "ajv";
import { describe, expect, test } from "vitest";
import { actionSchema, conditionsHold, conditionWords, widgetRulesSchema } from "./action.js";

const row = { status: "Unpaid", total: 5 };
const holds = (test: "is" | "is_not", value: unknown, record: Record<string, unknown> = row) =>
  conditionsHold([{ field: "status", test, value }], { this: record }, undefined);

describe("conditions that take several values", () => {
  test("`is` with an array is any of", () => {
    expect(holds("is", ["Unpaid", "Overdue"])).toBe(true);
    expect(holds("is", ["Paid", "Overdue"])).toBe(false);
    expect(holds("is", [])).toBe(false);
    expect(holds("is", ["Unpaid"], { status: null })).toBe(false);
  });

  test("`is_not` with an array is none of", () => {
    expect(holds("is_not", ["Paid", "Void"])).toBe(true);
    expect(holds("is_not", ["Paid", "Unpaid"])).toBe(false);
    expect(holds("is_not", ["Paid"], { status: "" })).toBe(true);
    expect(holds("is_not", [])).toBe(true);
  });

  test("a list among the several values is one value, as a json column holds it", () => {
    const tags = { status: ["a", "b"] };
    expect(holds("is", [["a", "b"]], tags)).toBe(true);
    expect(holds("is_not", [["a", "b"]], tags)).toBe(false);
    expect(holds("is", [["a", "b"]], { status: "a" })).toBe(false);
    expect(holds("is_not", [["a", "b"]], { status: "a" })).toBe(true);
  });

  test("a single value still works, and numbers compare as text", () => {
    expect(holds("is", "Unpaid")).toBe(true);
    expect(
      conditionsHold([{ field: "total", test: "is", value: [4, 5] }], { this: row }, undefined),
    ).toBe(true);
  });

  test("they read as a sentence, and the schema accepts them", () => {
    expect(conditionWords({ field: "status", test: "is", value: ["A", "B", "C"] })).toBe(
      "status is A, B or C",
    );
    const ajv = new Ajv({ strict: false });
    const rules = ajv.compile(widgetRulesSchema);
    expect(rules({ showWhen: [{ field: "status", test: "is", value: ["Unpaid", "Paid"] }] })).toBe(
      true,
    );
    const action = ajv.compile(actionSchema);
    expect(
      action({
        steps: [{ do: "close" }],
        when: [{ field: "status", test: "is_not", value: ["Paid"] }],
      }),
    ).toBe(true);
  });
});

describe("conditions on a time", () => {
  // One moment, as a widget reads it, as one row gives it, and in another zone.
  const MOMENT = [
    "2026-03-01T09:30:00+00:00",
    "2026-03-01T09:30:00.000Z",
    "2026-03-01T11:30:00+02:00",
  ];
  const LATER = "2026-03-01T10:00:00Z";
  const at = (test: "is" | "is_not" | "gt" | "gte" | "lt" | "lte", paid: string, value: unknown) =>
    conditionsHold([{ field: "paid_on", test, value }], { this: { paid_on: paid } }, undefined);

  test("the same moment is the same, however it is written", () => {
    for (const read of MOMENT) {
      for (const written of MOMENT) {
        const said = `${read} against ${written}`;
        expect(at("is", read, written), said).toBe(true);
        expect(at("is", read, [LATER, written]), said).toBe(true);
        expect(at("is_not", read, written), said).toBe(false);
        expect(at("gte", read, written) && at("lte", read, written), said).toBe(true);
        expect(at("gt", read, written) || at("lt", read, written), said).toBe(false);
      }
    }
  });

  test("an earlier time is less, also when its text is not", () => {
    for (const read of MOMENT) {
      expect(at("lt", read, LATER), read).toBe(true);
      expect(at("gt", read, LATER), read).toBe(false);
      expect(at("is", read, LATER), read).toBe(false);
    }
  });

  test("`is` and `is not` with several times are any of and none of them", () => {
    for (const read of MOMENT) {
      expect(at("is", read, [LATER]), read).toBe(false);
      expect(at("is_not", read, [LATER, ...MOMENT.slice(1)]), read).toBe(false);
      expect(at("is_not", read, [LATER]), read).toBe(true);
    }
  });

  test("a widget's microseconds and the server's milliseconds of one row are judged the same", () => {
    // One column of one row, as the browser has it and as the server's check has it.
    const widget = "2026-03-01T09:30:00.123457+00:00";
    const row = "2026-03-01T09:30:00.123Z";
    for (const written of [widget, row, "2026-03-01T09:30:00.123456Z", LATER, MOMENT[0]]) {
      for (const test of ["is", "is_not", "gt", "gte", "lt", "lte"] as const)
        expect(at(test, widget, written), `${test} ${written}`).toBe(at(test, row, written));
    }
    expect(at("gt", widget, "2026-03-01T09:30:00.122Z")).toBe(true);
  });

  test("a day alone and a time with no zone are compared as text, as before", () => {
    expect(at("gt", "2026-03-01T09:30:00.000Z", "2026-03-01")).toBe(true);
    expect(at("is", "2026-03-01T09:30:00.000Z", "2026-03-01")).toBe(false);
    expect(at("lt", "2026-02-28", "2026-03-01")).toBe(true);
    expect(at("is", "2026-03-01T09:30:00.000Z", "2026-03-01T09:30:00")).toBe(false);
    expect(at("is", "2026-03-01T09:30:00", "2026-03-01T09:30:00")).toBe(true);
    expect(at("gt", "2026-03-01T09:30:00.000Z", "2026-03-01T10:00:00")).toBe(false);
    expect(at("is", "infinity", "infinity")).toBe(true);
  });
});
