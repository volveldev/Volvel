import { describe, expect, test } from "vitest";
import {
  type AnyDescribedTable,
  breaksExtract,
  changesForExtract,
  changeWords,
  compareTables,
  findingWords,
  platformTyped,
  renameOffer,
  sameTable,
} from "./source-versions.js";

const pg = (columns: AnyDescribedTable["columns"], key: string | null = "visit_no") => ({
  name: "visit",
  key,
  columns,
});
const col = (name: string, type: string, more: Record<string, unknown> = {}) => ({
  name,
  type,
  typtype: "b",
  category: "N",
  nullable: true,
  ...more,
});

describe("comparing two descriptions in the platform's terms (decision 0026 §4)", () => {
  test("Postgres: a widening is a note, a retype to another column type breaks, a drop breaks, an add is offered", () => {
    const before = pg([
      col("visit_no", "int4", { shown: "integer", nullable: false }),
      col("fee_amt", "numeric", { shown: "numeric(9,2)" }),
      col("notes", "varchar", { shown: "character varying(40)" }),
      col("status", "text", { shown: "text" }),
    ]);
    const after = pg([
      col("visit_no", "int8", { shown: "bigint", nullable: false }),
      col("fee_amt", "varchar", { shown: "character varying(12)" }),
      col("notes", "varchar", { shown: "character varying(80)" }),
      col("vet_note", "text", { shown: "text" }),
    ]);
    expect(compareTables(before, after)).toEqual([
      { column: "status", change: "dropped", from: "text", fromType: "text", weight: "breaks" },
      {
        column: "visit_no",
        change: "retyped",
        from: "integer",
        to: "bigint",
        fromType: "integer",
        toType: "integer",
        weight: "note",
      },
      {
        column: "fee_amt",
        change: "retyped",
        from: "numeric(9,2)",
        to: "character varying(12)",
        fromType: "number",
        toType: "text",
        weight: "breaks",
      },
      {
        column: "notes",
        change: "retyped",
        from: "character varying(40)",
        to: "character varying(80)",
        fromType: "text",
        toType: "text",
        weight: "note",
      },
      { column: "vet_note", change: "added", to: "text", toType: "text", weight: "offered" },
    ]);
  });

  test("Postgres: a column read before 0.12 has no `shown`, and gaining it is not a change", () => {
    const old = pg([col("notes", "varchar")]);
    const now = pg([col("notes", "varchar", { shown: "character varying(40)" })]);
    expect(compareTables(old, now)).toEqual([]);
    expect(sameTable(old, now)).toBe(true);
  });

  test("nullability, the key, a table gone and back", () => {
    const before = pg([
      col("visit_no", "int4", { nullable: false }),
      col("notes", "text", { nullable: false }),
    ]);
    const after = pg([col("visit_no", "int4", { nullable: false }), col("notes", "text")], null);
    expect(compareTables(before, after)).toEqual([
      { column: "notes", change: "nullable", weight: "note" },
      { change: "key", from: "visit_no", weight: "note" },
    ]);
    expect(compareTables(before, null)).toEqual([{ change: "gone", weight: "breaks" }]);
    expect(compareTables(before, before, true)).toEqual([{ change: "back", weight: "note" }]);
    expect(compareTables(null, before)).toEqual([{ change: "first read", weight: "none" }]);
  });

  test("MySQL: by `column_type` where it changes the map", () => {
    const mysql = (columns: AnyDescribedTable["columns"]): AnyDescribedTable => ({
      connector: "mysql",
      name: "orders",
      key: "id",
      columns,
    });
    const before = mysql([
      col("paid", "tinyint", { columnType: "tinyint(1)" }),
      col("code", "varchar", { columnType: "varchar(40)" }),
      col("qty", "int", { columnType: "int" }),
    ]);
    const after = mysql([
      col("paid", "tinyint", { columnType: "tinyint(4)" }),
      col("code", "varchar", { columnType: "varchar(80)" }),
      col("qty", "bigint", { columnType: "bigint unsigned" }),
    ]);
    expect(compareTables(before, after).map((one) => [one.column, one.weight])).toEqual([
      ["paid", "breaks"],
      ["code", "note"],
      ["qty", "note"],
    ]);
    expect(platformTyped("mysql", col("at", "datetime", { columnType: "datetime(6)" }))).toEqual({
      shown: "datetime(6)",
      type: "timestamp",
      conversion: "zone",
    });
  });

  test("SQL Server: with its length, precision and scale", () => {
    const mssql = (columns: AnyDescribedTable["columns"]): AnyDescribedTable => ({
      connector: "sqlserver",
      name: "result",
      key: "id",
      columns,
    });
    const before = mssql([
      col("value", "decimal", { precision: 9, scale: 2 }),
      col("name", "nvarchar", { maxLength: 40 }),
      col("taken", "datetime2", { scale: 7 }),
    ]);
    const after = mssql([
      col("value", "decimal", { precision: 12, scale: 2 }),
      col("name", "nvarchar", { maxLength: -1 }),
      col("taken", "datetimeoffset", { scale: 7 }),
    ]);
    expect(compareTables(before, after)).toEqual([
      expect.objectContaining({
        column: "value",
        from: "decimal(9,2)",
        to: "decimal(12,2)",
        weight: "note",
      }),
      expect.objectContaining({
        column: "name",
        from: "nvarchar(40)",
        to: "nvarchar(max)",
        weight: "note",
      }),
      // A wall time read in a zone, and a moment: the same column type, another conversion.
      expect.objectContaining({ column: "taken", weight: "breaks" }),
    ]);
  });
});

describe("what weighs for an extract, and the finding's words (decision 0026 §4, §6)", () => {
  const built = pg([
    col("visit_no", "int4", { shown: "integer" }),
    col("fee_amt", "numeric", { shown: "numeric(9,2)" }),
    col("status", "text", { shown: "text" }),
    col("private", "text", { shown: "text" }),
  ]);
  const copied = {
    names: new Map([
      ["visit_no", "visit_no"],
      ["fee_amt", "fee_amt"],
      ["status", "status"],
    ]),
    listed: true,
  };

  test("a column the extract does not copy weighs nothing", () => {
    const after = pg([
      col("visit_no", "int4", { shown: "integer" }),
      col("fee_amt", "numeric", { shown: "numeric(9,2)" }),
      col("status", "text", { shown: "text" }),
    ]);
    const weighed = changesForExtract(compareTables(built, after), copied);
    expect(weighed).toEqual([]);
    expect(breaksExtract(weighed)).toBe(false);
  });

  test("a rename is offered, never guessed", () => {
    const after = pg([
      col("visit_no", "int4", { shown: "integer" }),
      col("fee", "numeric", { shown: "numeric(9,2)" }),
      col("status", "text", { shown: "text" }),
      col("private", "text", { shown: "text" }),
    ]);
    const weighed = changesForExtract(compareTables(built, after), copied);
    expect(breaksExtract(weighed)).toBe(true);
    expect(renameOffer(weighed, copied)).toEqual({ from: "fee_amt", to: "fee" });
  });

  test("the words, made in one place", () => {
    const after = pg([
      col("visit_no", "int4", { shown: "integer" }),
      col("fee_amt", "varchar", { shown: "character varying(12)" }),
      col("private", "text", { shown: "text" }),
    ]);
    const changes = changesForExtract(compareTables(built, after), copied);
    const words = findingWords({
      source: "old-records",
      table: "visit",
      extract: "vetbase/visits",
      foundAt: "2026-12-07T14:20:00Z",
      changes,
      breaks: [
        { model: "vetbase/daily_visits", error: "function sum(text) does not exist" },
        { model: "vetbase/fee_bands", error: "operator does not exist: text > integer" },
      ],
      unchecked: [
        {
          model: "vetbase/branch_month",
          why: "reads a model that breaks",
          via: "vetbase/daily_visits",
        },
      ],
    });
    expect(words.headline).toBe(
      "old-records changed on 7 December at 14:20 UTC, and it breaks vetbase/visits.",
    );
    expect(words.changes).toEqual([
      "`status` is gone.",
      "`fee_amt` is now `character varying(12)` (text); it was `numeric(9,2)` (number).",
    ]);
    expect(words.consequence).toBe(
      "The extract's next run will fail. Deploying it again would break vetbase/daily_visits (`function sum(text) does not exist`) and vetbase/fee_bands (`operator does not exist: text > integer`). vetbase/branch_month reads vetbase/daily_visits.",
    );
    expect(words.action).toBe("Change the models, then deploy again.");
    expect(
      changeWords(
        { column: "vet_note", change: "added", toType: "text", weight: "offered" },
        { source: "old-records", table: "visit", listed: false },
      ),
    ).toBe("New column `vet_note` (text). Deploy the extract again to copy it.");
  });
});
