import { describe, expect, test } from "vitest";
import { choiceOf, nextWindow } from "./HowItUpdates.tsx";
import type { ModelBody } from "./model.ts";

const types: Record<string, string> = { day: "date", seen_at: "timestamp", seq: "integer" };
const typeOf = (name: string) => types[name];
const body = (rest: Partial<ModelBody>): ModelBody => ({ sql: "select 1", ...rest });

describe("which of the five options a file is (#680)", () => {
  test("each option, from today's keys", () => {
    expect(choiceOf(body({}), typeOf).choice).toBe("rebuild");
    expect(choiceOf(body({ writeMode: "append" }), typeOf).choice).toBe("append");
    expect(
      choiceOf(body({ incremental: { by: "day", lookback: "2 days" }, partition: "month" }), typeOf)
        .choice,
    ).toBe("recent");
    expect(choiceOf(body({ writeMode: "merge", mergeKey: ["day"] }), typeOf).choice).toBe("key");
    expect(
      choiceOf(
        body({ writeMode: "merge", mergeKey: ["id"], incremental: { by: "seq", lookback: 100 } }),
        typeOf,
      ).choice,
    ).toBe("key");
    expect(choiceOf(body({ writeMode: "history", mergeKey: ["code"] }), typeOf).choice).toBe(
      "versions",
    );
  });

  test("a combination none of them says is set in the file", () => {
    const said = (rest: Partial<ModelBody>) => choiceOf(body(rest), typeOf);
    // The issue's example: a merge that looks back hours on a date column.
    expect(
      said({
        writeMode: "merge",
        mergeKey: ["day"],
        incremental: { by: "day", lookback: "6 hours" },
      }),
    ).toEqual({ choice: undefined, inFile: "It looks back 6 hours on day, a date." });
    // Append never reads only new rows (decision 0019).
    expect(said({ writeMode: "append", incremental: { by: "day" } }).choice).toBeUndefined();
    expect(said({ partition: "month" }).choice).toBeUndefined();
    expect(said({ incremental: { by: "day" }, partition: "month", keep: "90 days" }).inFile).toBe(
      "It is stored by month, and keeps 90 days.",
    );
    // Rewrite recent days is by days: a whole number is set in the file.
    expect(said({ incremental: { by: "seq", lookback: 1000 } }).choice).toBeUndefined();
  });
});

describe("what the next run reads (#680)", () => {
  test("from the newest value its last run kept, less the lookback, from its partition's start", () => {
    const window = nextWindow(
      body({ incremental: { by: "day", lookback: "2 days" }, partition: "month" }),
      { by: "day", watermark: "2026-12-08" },
      true,
    );
    expect(window.kind).toBe("from");
    if (window.kind !== "from") return;
    expect(window.from.toISOString().slice(0, 10)).toBe("2026-12-06");
    expect(window.start.toISOString().slice(0, 10)).toBe("2026-12-01");
    const timed = nextWindow(
      body({ writeMode: "merge", mergeKey: ["id"], incremental: { by: "seen_at" } }),
      { by: "seen_at", watermark: "2026-12-08 10:00:00+00" },
      true,
    );
    expect(timed.kind === "from" && timed.from.toISOString()).toBe("2026-12-07T10:00:00.000Z");
  });

  test("never run, read by another column, not incremental, or not known yet", () => {
    const inc = body({ incremental: { by: "day" } });
    expect(nextWindow(inc, null, true)).toEqual({ kind: "first", by: "day" });
    expect(nextWindow(inc, null, false)).toEqual({ kind: "first", by: "day" });
    expect(nextWindow(inc, { by: "seen_at", watermark: "2026-12-08" }, true)).toEqual({
      kind: "other",
      by: "day",
      was: "seen_at",
    });
    expect(nextWindow(inc, undefined, true)).toEqual({ kind: "loading" });
    expect(nextWindow(body({}), null, true)).toEqual({ kind: "all" });
    expect(
      nextWindow(body({ writeMode: "append", incremental: { by: "day" } }), null, true),
    ).toEqual({ kind: "all" });
  });
});
