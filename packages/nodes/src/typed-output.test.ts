import { COLUMN_TYPES, type TableColumn, validateJson } from "@volvel/manifest";
import { describe, expect, test } from "vitest";
import { CORE_NODES, typedOutput } from "./index.js";

const node = (path: string) =>
  CORE_NODES.find((one) => one.path === path) as (typeof CORE_NODES)[0];
const valid = (schema: object, value: unknown) => validateJson(schema, value, "", true);

const columns: Record<string, TableColumn> = Object.fromEntries(
  COLUMN_TYPES.map((type): [string, TableColumn] => [
    `c_${type}`,
    {
      type,
      required: type === "text",
      ...(type === "enum" || type === "enum_list" ? { values: ["a", "b"] } : {}),
    },
  ]),
);
const row = {
  id: "1",
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
  c_text: "t",
  c_integer: 3,
  c_number: 1.5,
  c_boolean: true,
  c_timestamp: "2026-01-01T00:00:00Z",
  c_date: "2026-01-01",
  c_json: { a: 1 },
  c_uuid: "5f0c1c0e-5d1e-4a43-9a53-2f3b2f3a4b5c",
  c_reference: "5f0c1c0e-5d1e-4a43-9a53-2f3b2f3a4b5c",
  c_file: "f1",
  c_enum: "a",
  c_enum_list: ["a", "b"],
};

describe("core/table-read and core/table-write, once the table is chosen", () => {
  test("the sample row has one column of every type", () => {
    expect(COLUMN_TYPES.map((type) => `c_${type}`).sort()).toEqual(
      Object.keys(row)
        .filter((key) => key.startsWith("c_"))
        .sort(),
    );
  });

  test("read: rows are the row schema, row is one or null, count is an integer", () => {
    const schema = typedOutput(node("core/table-read"), columns);
    expect(valid(schema, { rows: [row], count: 1, row })).toEqual([]);
    expect(valid(schema, { rows: [], count: 0, row: null })).toEqual([]);
    expect(valid(schema, { rows: [{ ...row, c_integer: "3" }], count: 1, row })).not.toEqual([]);
    expect(valid(schema, { rows: [row], count: 1.5, row })).not.toEqual([]);
    expect(valid(schema, { rows: [{ ...row, c_enum: "z" }], count: 1, row })).not.toEqual([]);
    // Only a column that is required is never null.
    expect(valid(schema, { rows: [{ ...row, c_text: null }], count: 1, row })).not.toEqual([]);
    expect(valid(schema, { rows: [{ ...row, c_integer: null }], count: 1, row })).toEqual([]);
  });

  test("write: row is the row schema or null, deleted is a boolean", () => {
    const schema = typedOutput(node("core/table-write"), columns);
    expect(valid(schema, { row })).toEqual([]);
    expect(valid(schema, { row: null, deleted: true })).toEqual([]);
    expect(valid(schema, { row: { ...row, c_boolean: "yes" } })).not.toEqual([]);
    expect(valid(schema, { row, deleted: "yes" })).not.toEqual([]);
  });

  test("with no table known they stay as declared: untyped, never a guess", () => {
    for (const path of ["core/table-read", "core/table-write"]) {
      expect(typedOutput(node(path))).toBe(node(path).output);
    }
  });

  test("any other node gives what it declares", () => {
    const http = node("core/http-request");
    expect(typedOutput(http, columns)).toBe(http.output);
  });
});
