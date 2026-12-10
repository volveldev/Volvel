import { describe, expect, test } from "vitest";
import {
  type ChangeCandidate,
  changeColumnOf,
  rowEstimate,
  suggestCopy,
} from "./copy-suggestion.js";

const time = (name: string, more: Partial<ChangeCandidate> = {}): ChangeCandidate => ({
  name,
  sourceType: "timestamptz",
  type: "timestamp",
  zone: false,
  nullable: false,
  ...more,
});

describe("suggestCopy", () => {
  test("a key and a change column: only changed rows, matched on the key, as board 04 says", () => {
    expect(
      suggestCopy({ key: "visit_no", changes: { column: "updated_at", type: "timestamptz" } }),
    ).toEqual({
      copy: "changed",
      by: "updated_at",
      key: ["visit_no"],
      reason:
        "Rows whose updated_at is newer than the last copy, matched on visit_no. The first run copies everything.",
    });
  });

  test("a key alone: the whole table, as no column says when a row changed", () => {
    expect(suggestCopy({ key: "id", changes: null })).toEqual({
      copy: "whole",
      reason: "No column says when a row changed, so each run copies the whole table.",
    });
  });

  test("a change column alone: the whole table, as changed rows cannot be matched", () => {
    expect(
      suggestCopy({ key: null, changes: { column: "updated_at", type: "datetime2", zone: true } }),
    ).toEqual({
      copy: "whole",
      reason: "No key, so changed rows cannot be matched: each run copies the whole table.",
    });
  });

  test("neither: the whole table, naming both", () => {
    expect(suggestCopy({ key: null, changes: null })).toEqual({
      copy: "whole",
      reason:
        "No column says when a row changed, and no key matches rows, so each run copies the whole table.",
    });
  });

  test("a change column without a time zone: the zone is for a person to name, not guessed", () => {
    const table = {
      key: "visit_no",
      changes: { column: "updated_at", type: "datetime", zone: true as const },
    };
    const unnamed = suggestCopy(table);
    expect(unnamed).toMatchObject({ copy: "changed", by: "updated_at", nameZone: true });
    expect(unnamed.reason).toContain(
      "updated_at has no time zone: name the one its times are in, or they are read as UTC.",
    );
    // Named under the extract's zones: nothing more to say.
    const named = suggestCopy(table, { updated_at: "America/Los_Angeles" });
    expect(named).not.toHaveProperty("nameZone");
    expect(named.reason).not.toContain("time zone");
  });
});

describe("changeColumnOf", () => {
  test("a time never empty, by one of the names, whatever its case", () => {
    expect(changeColumnOf([time("id", { type: "integer" }), time("UpdatedAt")])).toEqual({
      column: "UpdatedAt",
      type: "timestamptz",
    });
  });

  test("the first name of the list wins, and the zone flag is kept", () => {
    expect(
      changeColumnOf([
        time("changed_at"),
        time("updated_at", { sourceType: "datetime", zone: true }),
      ]),
    ).toEqual({ column: "updated_at", type: "datetime", zone: true });
  });

  test("one the engine sets on every change, whatever its name", () => {
    expect(changeColumnOf([time("stamp", { onUpdate: true })])).toEqual({
      column: "stamp",
      type: "timestamptz",
    });
  });

  test("not one that may be empty, nor one that is not a time", () => {
    expect(changeColumnOf([time("updated_at", { nullable: true })])).toBeNull();
    expect(changeColumnOf([time("updated_at", { type: "date" })])).toBeNull();
    expect(changeColumnOf([time("seen_at")])).toBeNull();
  });
});

describe("rowEstimate", () => {
  test("the catalog's figure, rounded, and never exact", () => {
    expect(rowEstimate(3207.4)).toEqual({ estimate: 3207, exact: false });
    expect(rowEstimate("1120")).toEqual({ estimate: 1120, exact: false });
    expect(rowEstimate(0)).toEqual({ estimate: 0, exact: false });
  });

  test("no figure is no count, not a zero", () => {
    expect(rowEstimate(-1)).toBeNull();
    expect(rowEstimate(null)).toBeNull();
    expect(rowEstimate(undefined)).toBeNull();
    expect(rowEstimate("")).toBeNull();
  });
});
