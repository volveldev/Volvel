/**
 * How many rows of each table a statement read, from its plan as it ran
 * (`explain (analyze, format json)`).
 */

/** A plan node as `explain (format json)` gives it: only what a run reads of it. */
export interface PlanNode {
  "Node Type": string;
  "Relation Name"?: string;
  /** For each loop: an average, which Postgres before 18 rounds to a whole number. */
  "Actual Rows"?: number;
  "Actual Loops"?: number;
  "Rows Removed by Filter"?: number;
  "Parallel Aware"?: boolean;
  "Parent Relationship"?: string;
  /** For a CTE's own plan, `CTE <name>`. */
  "Subplan Name"?: string;
  "Tuples Inserted"?: number;
  "Conflicting Tuples"?: number;
  "Rows Removed by Conflict Filter"?: number;
  Plans?: PlanNode[];
}

export const actual = (node: PlanNode | undefined) =>
  Math.round((node?.["Actual Rows"] ?? 0) * (node?.["Actual Loops"] ?? 1));

/** What the scans of one table gave. */
export interface Scanned {
  rows: number;
  /** Whether the statement went over the table more than once. */
  again: boolean;
  /** How many rows the table holds, when one scan surely went over it from end to end. */
  held?: number;
}

/** Steps that read all their input whoever reads them, once they begin. */
const DRAINS = ["Sort", "Hash"];
/** Steps that read all their input when they are read to their own end. */
const PASSES = ["ModifyTable", "Subquery Scan", "Aggregate", "Group", "Unique", "Append"];

/**
 * Whether a step surely reads this input to its end. `ends`: the step is itself read to its end.
 * A step that is not named here may stop early (a limit, a merge join, a window that is cut
 * short), so its input counts as not read to the end.
 */
function readsAll(node: PlanNode, input: PlanNode, ends: boolean, own: boolean): boolean {
  const relationship = input["Parent Relationship"];
  if (relationship === "InitPlan" || relationship === "SubPlan") {
    // A history's SELECT is the first CTE of its write, which reads it whole.
    return input["Subplan Name"] === "CTE vx_m";
  }
  const type = node["Node Type"];
  if (DRAINS.includes(type)) return true;
  if (!ends) return false;
  // The first limit is the run's own, over the whole SELECT (`MODEL_ROWS_MOST`): a run that
  // reaches it is refused before anything asks what it read.
  if (type === "Limit") return own;
  return PASSES.includes(type) || (type === "Nested Loop" && relationship === "Outer");
}

/** What each table was read for, by its name in the database, from every scan of the plan. */
export function scannedRows(root: PlanNode): Map<string, Scanned> {
  const tables = new Map<string, Scanned>();
  const visit = (node: PlanNode, ends: boolean, own: boolean) => {
    const loops = node["Actual Loops"] ?? 1;
    // A step that never ran read nothing, and neither did what is under it.
    if (loops === 0) return;
    const name = node["Relation Name"];
    if (name && node["Node Type"] !== "ModifyTable") {
      const before = tables.get(name);
      // One scan of the whole table meets each row once, and gives it or leaves it out. In one
      // loop both numbers are exact. A sample or a part of a parallel scan is another matter.
      const whole =
        ends && node["Node Type"] === "Seq Scan" && loops === 1 && !node["Parallel Aware"];
      const held = whole ? actual(node) + (node["Rows Removed by Filter"] ?? 0) : before?.held;
      tables.set(name, {
        rows: (before?.rows ?? 0) + actual(node),
        again: before !== undefined || loops > 1,
        ...(held === undefined ? {} : { held }),
      });
    }
    const limit = node["Node Type"] === "Limit";
    for (const input of node.Plans ?? [])
      visit(input, readsAll(node, input, ends, own), own && !limit);
  };
  visit(root, true, true);
  return tables;
}

/** Up to this many rows are counted whatever the plan says: it takes a few milliseconds. */
const COUNTED_AT_ONCE = 100_000;

/**
 * How many rows of a table the scans read, or undefined when the rows must be counted: more than
 * one pass over the table can give more rows than it holds, and the plan does not surely say how
 * many that is.
 */
export function rowsSaid(scan: Scanned | undefined): number | undefined {
  if (!scan?.again || scan.rows === 0) return scan?.rows ?? 0;
  if (scan.rows > COUNTED_AT_ONCE && scan.held !== undefined) return Math.min(scan.rows, scan.held);
  return undefined;
}
