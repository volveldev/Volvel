// @vitest-environment happy-dom
import { act, cleanup, screen } from "@testing-library/react";
import { useRef, useState } from "react";
import { afterEach, describe, expect, test } from "vitest";
import { show } from "../testing.tsx";
import { choiceOf, HowItUpdatesEditor, nextWindow } from "./HowItUpdates.tsx";
import type { SettingsProps } from "./ModelEditors.tsx";
import { changedBody, type ModelBody } from "./model.ts";

afterEach(cleanup);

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

describe("the key's chips (#713)", () => {
  let latest: ModelBody;

  /** The popover's body, its draft held and changed as the model editor holds and changes it. */
  function Editor({ initial }: { initial: ModelBody }) {
    const [body, setBody] = useState(initial);
    const now = useRef(body);
    now.current = body;
    latest = body;
    const change: SettingsProps["change"] = (next) => {
      const merged = changedBody(now.current, next);
      now.current = merged;
      latest = merged;
      setBody(merged);
    };
    const memory = useRef<Partial<ModelBody>>({});
    const settings: SettingsProps = {
      root: "/api/v1/t/t1/workspaces/w1",
      link: "/t/t1/workspaces/w1",
      path: "revenue/daily_by_clinic",
      body,
      deployed: initial,
      change,
      readOnly: false,
      columns: [
        { name: "day", type: "date" },
        { name: "clinic", type: "text" },
        { name: "invoices", type: "number" },
      ],
      tables: [],
      inputs: [],
      problems: [],
      onReveal: () => {},
      version: 0,
      isNew: false,
      drafted: false,
    };
    return <HowItUpdatesEditor settings={settings} window={{ kind: "all" }} memory={memory} />;
  }

  test("two chips clicked in one tick both join the key", () => {
    show(<Editor initial={body({ writeMode: "merge", mergeKey: ["day"] })} />);
    const chip = (name: string) => screen.getByRole("button", { name });
    const clinic = chip("clinic");
    const invoices = chip("invoices");
    act(() => {
      clinic.click();
      invoices.click();
    });
    expect(latest.mergeKey).toEqual(["day", "clinic", "invoices"]);
    expect(chip("clinic").getAttribute("aria-pressed")).toBe("true");
    expect(chip("invoices").getAttribute("aria-pressed")).toBe("true");
    // Taken out in one tick too, and one chip clicked twice is back where it was.
    const day = chip("day");
    act(() => {
      day.click();
      clinic.click();
      invoices.click();
      invoices.click();
    });
    expect(latest.mergeKey).toEqual(["invoices"]);
  });
});
