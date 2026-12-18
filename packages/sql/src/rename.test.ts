import { describe, expect, test } from "vitest";
import { renameTables } from "./rename.js";

const moved = new Map([
  ["inventory/stock", "stock/stock"],
  ["inventory/lines", "stock/lines"],
]);

describe("renameTables", () => {
  test("renames each table read by a moved path, at its line and column, and keeps the rest", async () => {
    const text = [
      "-- what is low",
      "select s.item, l.qty",
      '  from "inventory/stock" s',
      '  join "inventory/lines" l on l.item = s.item',
      "  where s.item <> 'inventory/stock'",
    ].join("\n");
    const { sql, renamed } = await renameTables(text, moved);
    expect(sql).toBe(
      [
        "-- what is low",
        "select s.item, l.qty",
        '  from "stock/stock" s',
        '  join "stock/lines" l on l.item = s.item',
        "  where s.item <> 'inventory/stock'",
      ].join("\n"),
    );
    expect(renamed).toEqual([
      { line: 3, column: 8, from: "inventory/stock", to: "stock/stock" },
      { line: 4, column: 8, from: "inventory/lines", to: "stock/lines" },
    ]);
  });

  test("leaves a name the query defines, and a table that did not move", async () => {
    // A name a WITH defines is a plain name, as a table's path may be.
    const text = "with orders as (select 1 as item) select * from orders, pets";
    const { sql, renamed } = await renameTables(
      text,
      new Map([...moved, ["orders", "shop/orders"]]),
    );
    expect(sql).toBe(text);
    expect(renamed).toEqual([]);
  });

  test("renames every read of a long query, each at its own line", async () => {
    const lines = ["select 1 as n from"];
    for (let i = 0; i < 300; i += 1) lines.push(`${i ? ", " : ""}"inventory/stock" a${i}`);
    const { sql, renamed } = await renameTables(lines.join("\n"), moved);
    expect(renamed).toHaveLength(300);
    expect(renamed[299]).toEqual({
      line: 301,
      column: 3,
      from: "inventory/stock",
      to: "stock/stock",
    });
    expect(sql.split("\n")[301 - 1]).toBe(', "stock/stock" a299');
    expect(sql).not.toContain("inventory/stock");
  });

  test("quotes a bare name it renames", async () => {
    const { sql } = await renameTables(
      "select * from orders",
      new Map([["orders", "shop/orders"]]),
    );
    expect(sql).toBe('select * from "shop/orders"');
  });
});
