import { describe, expect, test } from "vitest";
import { rowFunctionsAt } from "./sqlNext.ts";

const FUNCTIONS = ["count", "jsonb_to_recordset", "lower", "generate_series", "unnest"];

describe("the functions that give rows, offered where a table comes next", () => {
  test("after FROM, JOIN and LATERAL, whatever the case", () => {
    for (const before of [
      "select * from ",
      'select * from "supplies/vetsupply_orders" o cross join lateral ',
      "select * from a join ",
      "SELECT * FROM ",
      "select *\n  from\n  ",
    ]) {
      expect(rowFunctionsAt(before, FUNCTIONS), before).toEqual([
        "jsonb_to_recordset",
        "generate_series",
        "unnest",
      ]);
    }
  });

  test("only those the workspace's function list has", () => {
    expect(rowFunctionsAt("select * from ", ["count", "unnest"])).toEqual(["unnest"]);
  });

  test("nowhere else", () => {
    for (const before of ["select ", "select * from orders where ", "select lateral_x", "from"]) {
      expect(rowFunctionsAt(before, FUNCTIONS), before).toEqual([]);
    }
  });
});
