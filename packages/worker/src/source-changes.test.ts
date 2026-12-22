/**
 * What a source's page says of a changed MySQL column is what the extract's next run does (#1024):
 * `compareTables` weighs it, and the reader's own check, `columnChanged`, refuses it or not.
 */
import { compareTables, sourceColumnType } from "@volvel/manifest";
import { expect, test } from "vitest";
import { columnChanged } from "./source.js";

const TYPES = [
  "tinyint(1)",
  "tinyint",
  "int",
  "bigint",
  "bigint unsigned",
  "year",
  "bit",
  "bit(1)",
  "bit(8)",
  "float",
  "double",
  "decimal(9,2)",
  "varchar(40)",
  "text",
  "enum('a')",
  "set('a')",
  "json",
  "date",
  "datetime",
  "timestamp",
  "time",
  "point",
  "blob",
  "vector(3)",
];
const column = (columnType: string) => ({
  name: "c",
  type: columnType.replace(/[ (].*$/, ""),
  columnType,
  nullable: true,
  connector: "mysql" as const,
});
const table = (columnType: string) => ({
  name: "t",
  key: null,
  connector: "mysql" as const,
  columns: [column(columnType)],
});

test("a retyped MySQL column is said to break an extract exactly when its next run refuses it", () => {
  const wrong: string[] = [];
  for (const was of TYPES)
    for (const now of TYPES) {
      const before = sourceColumnType(column(was));
      // A column left out is copied by no extract.
      if (was === now || before.type === null) continue;
      const refused = columnChanged(
        {
          name: "c",
          type: column(was).type,
          column: before.type,
          conversion: before.conversion ?? null,
        },
        column(now),
      );
      const said = compareTables(table(was), table(now)).some((one) => one.weight === "breaks");
      if (said !== refused)
        wrong.push(
          `${was} to ${now}: said ${said ? "breaks" : "a note"}, the run ${refused ? "refuses" : "reads"} it`,
        );
    }
  expect(wrong).toEqual([]);
});
