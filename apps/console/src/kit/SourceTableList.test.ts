import { expect, test } from "vitest";
import { sourceTableFacts } from "./SourceTableList.tsx";

test("a source's table says about how many rows, its key and its change column, as board 04 does (#672)", () => {
  expect(
    sourceTableFacts({
      name: "visit",
      columns: 10,
      rows: { estimate: 3207, exact: false },
      key: "visit_no",
      changes: { column: "updated_at", type: "timestamptz" },
    }).join(" · "),
  ).toBe("About 3,207 rows · 10 columns · key visit_no · has updated_at");
});

test("not counted yet is said; a count not said is not shown as a zero (POLISH-009)", () => {
  expect(sourceTableFacts({ name: "fresh", rows: null, columns: 2 })).toEqual([
    "Rows not counted yet",
    "2 columns",
  ]);
  expect(sourceTableFacts({ name: "old", columns: 1, key: null, changes: null })).toEqual([
    "1 column",
  ]);
});
