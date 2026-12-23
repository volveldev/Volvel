import { expect, test } from "vitest";
import { type PlanNode, rowsSaid, scannedRows } from "./plan-rows.js";

/**
 * When a run may take a table's size from its plan, and when the rows must be counted
 * (`undefined`): only a scan that surely went from end to end says how many rows there are (#1201).
 */

const N = 1_000_000;
type More = Partial<PlanNode>;
const node = (type: string, plans: PlanNode[] = [], more: More = {}): PlanNode => ({
  "Node Type": type,
  "Actual Loops": 1,
  "Parent Relationship": "Outer",
  ...more,
  Plans: plans,
});
const scan = (more: More = {}, type = "Seq Scan") =>
  node(type, [], { "Relation Name": "big", "Actual Rows": N, ...more });
const inner = (one: PlanNode): PlanNode => ({ ...one, "Parent Relationship": "Inner" });
const hash = (one: PlanNode) => inner(node("Hash", [one]));
/** A run's write of a SELECT: the insert, over the run's own limit. */
const write = (select: PlanNode) =>
  node("ModifyTable", [node("Subquery Scan", [node("Limit", [select])])]);
const said = (select: PlanNode) => rowsSaid(scannedRows(write(select)).get("big"));
const join = (a: PlanNode, b: PlanNode) => node("Hash Join", [a, hash(b)]);
/** A second read of the table by index, which says nothing of its size. */
const lookups = scan({ "Actual Rows": 1, "Actual Loops": N }, "Index Scan");

test("a table read once says what that scan gave", () => {
  expect(said(scan({ "Actual Rows": 7, "Rows Removed by Filter": N - 7 }))).toBe(7);
});

test("two scans of one table are one table, with the rows a filter left out", () => {
  const some = scan({ "Actual Rows": N - 5, "Rows Removed by Filter": 5 });
  expect(said(join(some, some))).toBe(N);
  expect(said(node("Aggregate", [node("Sort", [join(scan(), some)])]))).toBe(N);
});

test("few rows are counted, whatever the plan says", () => {
  expect(said(join(scan({ "Actual Rows": 3 }), scan({ "Actual Rows": 3 })))).toBeUndefined();
});

test("a scan of more than one loop, a parallel one or a sample does not say the table's size", () => {
  // The inner side of a nested loop: averages for each loop, which older versions round.
  expect(
    said(node("Nested Loop", [node("Result"), inner(scan({ "Actual Loops": 3 }))])),
  ).toBeUndefined();
  expect(said(join(lookups, scan({ "Actual Loops": 3 })))).toBeUndefined();
  expect(said(join(lookups, scan({ "Parallel Aware": true })))).toBeUndefined();
  expect(said(join(lookups, scan({}, "Sample Scan")))).toBeUndefined();
  expect(said(join(lookups, scan({}, "Foreign Scan")))).toBeUndefined();
  expect(said(join(lookups, lookups))).toBeUndefined();
});

test("a scan that never ran reads nothing and says nothing", () => {
  const never = scan({ "Actual Rows": 0, "Actual Loops": 0 });
  expect(said(never)).toBe(0);
  // The other scan is then the only one.
  expect(said(join(scan({ "Actual Rows": 9 }), never))).toBe(9);
});

test.each<[string, (one: PlanNode) => PlanNode]>([
  ["a limit of the SELECT", (one) => node("Limit", [one])],
  ["a merge join", (one) => node("Merge Join", [one, inner(node("Result"))])],
  ["a window that can be cut short", (one) => node("WindowAgg", [one])],
  [
    "a side of a nested loop that is kept",
    (one) => node("Nested Loop", [node("Result"), inner(node("Materialize", [one]))]),
  ],
  ["a semi join's inner side", (one) => node("Nested Loop", [node("Result"), inner(one)])],
  [
    "a hash join's outer side, not read when the other is empty",
    (one) => node("Hash Join", [one, hash(node("Result"))]),
  ],
  ["a subquery", (one) => node("Result", [{ ...one, "Parent Relationship": "SubPlan" }])],
  [
    "a CTE of the SELECT",
    (one) =>
      node("Result", [{ ...one, "Parent Relationship": "InitPlan", "Subplan Name": "CTE mine" }]),
  ],
  ["a step it does not know", (one) => node("Some New Step", [one])],
])("a scan under %s may have stopped early, so the rows are counted", (_, under) => {
  expect(said(node("Append", [lookups, under(scan())]))).toBeUndefined();
});

test("a sort or a hash reads all of its input, also under a step that stops early", () => {
  expect(said(node("Limit", [node("Append", [lookups, node("Sort", [scan()])])]))).toBe(N);
  expect(said(node("Merge Join", [node("Sort", [scan()]), inner(lookups)]))).toBe(N);
});

test("a history's SELECT, its write's first CTE, is read whole", () => {
  const select = node("Limit", [join(lookups, scan())], {
    "Parent Relationship": "InitPlan",
    "Subplan Name": "CTE vx_m",
  });
  expect(rowsSaid(scannedRows(node("ModifyTable", [select])).get("big"))).toBe(N);
});
