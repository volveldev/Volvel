import type { VisualCondition } from "@volvel/manifest";

/** The most a whole-number column holds. */
const MOST = 2n ** 63n - 1n;

/**
 * A comparison of a whole-number column with a number it cannot hold (1.5, or one past its size),
 * as conditions that say the same with one it can. "From 1.5" is from 2: rounding the bound, and
 * not the column, lets an index on the column serve it. Any other condition is as it was.
 */
export function wholeNumbers(one: VisualCondition, type: string | undefined): VisualCondition[] {
  const { column, op, value } = one;
  if (type !== "integer" || typeof value !== "number" || !Number.isFinite(value)) return [one];
  const none: VisualCondition[] = [
    { column, op: "is_null" },
    { column, op: "not_null" },
  ];
  const all: VisualCondition[] = [{ column, op: "not_null" }];
  const past = !Number.isInteger(value)
    ? false
    : BigInt(value) > MOST || BigInt(value) < -MOST - 1n;
  if (Number.isInteger(value) && !past) return [one];
  switch (op) {
    case "eq":
      return none;
    case "ne":
      return all;
    case "gt":
    case "gte":
      return past ? (value > 0 ? none : all) : [{ column, op: "gte", value: Math.ceil(value) }];
    case "lt":
    case "lte":
      return past ? (value > 0 ? all : none) : [{ column, op: "lte", value: Math.floor(value) }];
    default:
      return [one];
  }
}
