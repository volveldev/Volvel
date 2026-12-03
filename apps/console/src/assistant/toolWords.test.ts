import { describe, expect, test } from "vitest";
import { toolWords } from "./toolWords.ts";

describe("a table tool's line (#382)", () => {
  test("a read of the workspace's own tables names the table alone", () => {
    expect(toolWords("list_tables", {})).toBe("Listed the tables");
    expect(toolWords("describe_table", { table: "orders" })).toBe("Read the columns of `orders`");
    expect(toolWords("read_rows", { table: "orders" }, { rows: [{}, {}] })).toBe(
      "Read 2 rows of `orders`",
    );
    expect(toolWords("count_rows", { table: "orders" })).toBe("Counted the rows of `orders`");
  });

  test("a read of a data source's tables names the data source, so it is not taken for the workspace's", () => {
    const erp = { source: "erp", table: "invoices" };
    expect(toolWords("list_tables", { source: "erp" })).toBe(
      "Listed the tables of the data source `erp`",
    );
    expect(toolWords("describe_table", erp)).toBe(
      "Read the columns of `invoices` in the data source `erp`",
    );
    expect(toolWords("read_rows", erp, { rows: [{}] })).toBe(
      "Read 1 row of `invoices` in the data source `erp`",
    );
    expect(toolWords("read_rows", erp)).toBe("Read rows of `invoices` in the data source `erp`");
    expect(toolWords("count_rows", erp)).toBe(
      "Counted the rows of `invoices` in the data source `erp`",
    );
  });
});
