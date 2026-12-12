import { describe, expect, test } from "vitest";
import {
  columnFiltersProblem,
  columnsKey,
  droppedColumn,
  movedColumn,
  orderedColumns,
  readColumnFilters,
} from "./columns.js";

describe("the order a person keeps of a table's columns (#731)", () => {
  test("is the author's when nothing is kept", () => {
    expect(orderedColumns(["a", "b", "c"], undefined)).toEqual(["a", "b", "c"]);
    expect(orderedColumns(["a", "b", "c"], [])).toEqual(["a", "b", "c"]);
  });

  test("is the person's when the author changed nothing", () => {
    expect(orderedColumns(["a", "b", "c"], ["c", "a", "b"])).toEqual(["c", "a", "b"]);
  });

  test("puts a column the author added since in the author's place", () => {
    // The author added `d` third: it is third.
    expect(orderedColumns(["a", "b", "d", "c"], ["c", "b", "a"])).toEqual(["c", "b", "d", "a"]);
    // Added last: last.
    expect(orderedColumns(["a", "b", "c"], ["b", "a"])).toEqual(["b", "a", "c"]);
    // Added first: first.
    expect(orderedColumns(["z", "a", "b"], ["b", "a"])).toEqual(["z", "b", "a"]);
  });

  test("drops a column the author removed since", () => {
    expect(orderedColumns(["a", "c"], ["c", "b", "a"])).toEqual(["c", "a"]);
    // A name kept twice is kept once.
    expect(orderedColumns(["a", "b"], ["b", "b", "a"])).toEqual(["b", "a"]);
  });

  test("moves a column one place, and not past either end", () => {
    expect(movedColumn(["a", "b", "c"], "b", -1)).toEqual(["b", "a", "c"]);
    expect(movedColumn(["a", "b", "c"], "b", 1)).toEqual(["a", "c", "b"]);
    expect(movedColumn(["a", "b", "c"], "a", -1)).toEqual(["a", "b", "c"]);
    expect(movedColumn(["a", "b", "c"], "c", 1)).toEqual(["a", "b", "c"]);
  });

  test("puts a dragged column before another, or last", () => {
    expect(droppedColumn(["a", "b", "c"], "c", "a")).toEqual(["c", "a", "b"]);
    expect(droppedColumn(["a", "b", "c"], "a", undefined)).toEqual(["b", "c", "a"]);
  });
});

describe("the key a table's columns are kept under", () => {
  test("names the table's place, in what a key may hold", () => {
    expect(columnsKey("app", "screens/front-desk", "visits", "list")).toBe(
      "columns:app/screens/front-desk/visits/list",
    );
    expect(columnsKey("console", "Resources")).toBe("columns:console/resources");
    expect(columnsKey("app", "screens/x/", "p")).toBe("columns:app/screens/x/p");
    // Many slashes are cut quickly.
    const started = Date.now();
    columnsKey("a", `${"/".repeat(50_000)}x`);
    expect(Date.now() - started).toBeLessThan(500);
  });

  test("is no longer than a key may be", () => {
    const key = columnsKey("app", "a".repeat(200), "page", "widget");
    expect(key.length).toBeLessThanOrEqual(120);
    expect(key).toMatch(/^columns:app\/[a-z0-9]+$/);
    // Two places are told apart.
    expect(columnsKey("app", "a".repeat(200), "page", "other")).not.toBe(key);
  });
});

describe("a table's filters by column", () => {
  test("are a list of a column, a comparison and a value", () => {
    expect(columnFiltersProblem([{ column: "client", op: "contains", value: "eva" }])).toBe(
      undefined,
    );
    expect(columnFiltersProblem([{ column: "status", op: "in", value: ["paid", "due"] }])).toBe(
      undefined,
    );
    expect(columnFiltersProblem([{ column: "fee", op: "between", value: [10, 20] }])).toBe(
      undefined,
    );
    expect(
      columnFiltersProblem([{ column: "on", op: "lte", value: "2026-12-01" }]),
    ).toBeUndefined();
  });

  test("refuse what is not one", () => {
    expect(columnFiltersProblem({})).toContain("list");
    expect(columnFiltersProblem([{ column: "a", op: "like", value: "x" }])).toContain("like");
    expect(columnFiltersProblem([{ column: "a", op: "contains", value: "  " }])).toContain("text");
    expect(columnFiltersProblem([{ column: "a", op: "in", value: [] }])).toContain("list");
    expect(columnFiltersProblem([{ column: "a", op: "between", value: [1, "2"] }])).toContain(
      "two ends",
    );
    expect(columnFiltersProblem([{ column: "a b", op: "gte", value: 1 }])).toContain("column");
  });

  test("are read from an address, and what is not valid narrows nothing", () => {
    expect(readColumnFilters('[{"column":"a","op":"contains","value":"x"}]')).toEqual([
      { column: "a", op: "contains", value: "x" },
    ]);
    expect(readColumnFilters("{nope")).toEqual([]);
    expect(readColumnFilters('[{"column":"a"}]')).toEqual([]);
    expect(readColumnFilters(null)).toEqual([]);
  });
});
