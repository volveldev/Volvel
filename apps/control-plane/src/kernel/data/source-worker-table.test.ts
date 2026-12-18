import { expect, test } from "vitest";
import { tableOf } from "./source-worker-rows.js";

test("the table a statement reads is the quoted name after its first from", () => {
  for (const [statement, table] of [
    ['select * from "public"."orders" where id = $1', "orders"],
    ['select * from "orders"', "orders"],
    ["SELECT a FROM `shop`.`items` LIMIT 10", "items"],
    ["select top 5 * from [dbo].[visits]", "visits"],
    ['select fromage from "cheese"', "cheese"],
    ['select * from "a".b', "a"],
    ['select x from\n  "lines"', "lines"],
    ['xfrom "a"', ""],
    ["select 1", ""],
    ['select * from ""', ""],
  ] as const) {
    expect(tableOf(statement), statement).toBe(table);
  }
});

test("a long statement is read in under 500 ms", () => {
  const statement = "from [".repeat(30_000);
  const start = performance.now();
  const table = tableOf(statement);
  expect(performance.now() - start).toBeLessThan(500);
  expect(table).toBe("");
});
