import { describe, expect, test } from "vitest";
import { columnTypeOf, outputColumns } from "./model-output.js";

describe("the JSON Schema half of the one type map (decision 0017, section 2)", () => {
  test("each JSON Schema type is the column type the decision gives it", () => {
    const cases: [unknown, string | undefined][] = [
      [{ type: "integer", minimum: -9007199254740991 }, "integer"],
      [{ type: "number" }, "number"],
      [{ type: "boolean" }, "boolean"],
      [{ type: "string" }, "text"],
      [{ type: "string", enum: ["a", "b"] }, "text"],
      [{ enum: ["a", "b"] }, "text"],
      [{ type: "string", format: "date-time" }, "timestamp"],
      [{ type: "string", format: "date" }, "date"],
      [{ type: "string", format: "uuid" }, "uuid"],
      [{ type: "string", format: "email" }, "text"],
      [{ type: "object", properties: {} }, "json"],
      [{ type: "array", items: { type: "string" } }, "json"],
      // Nullable, in both of the shapes zod writes it.
      [{ type: ["string", "null"] }, "text"],
      [{ anyOf: [{ type: "string", format: "date-time" }, { type: "null" }] }, "timestamp"],
      // More than one type is json; an integer beside a number is a number.
      [{ type: ["string", "number"] }, "json"],
      [{ anyOf: [{ type: "string" }, { type: "integer" }] }, "json"],
      [{ type: ["integer", "number"] }, "number"],
      [{ const: 3 }, "integer"],
      // `{}` is what zod writes for z.unknown() and anything it cannot represent: no column holds it.
      [{}, undefined],
      [true, undefined],
      [{ type: "null" }, undefined],
      [{ anyOf: [{}, { type: "null" }] }, undefined],
    ];
    for (const [schema, type] of cases) {
      expect([schema, columnTypeOf(schema)]).toEqual([schema, type]);
    }
  });

  test("the columns are the output's properties in their declared order, `x-order` first", () => {
    const columns = outputColumns({
      type: "object",
      properties: {
        amount: { type: "number" },
        order_no: { type: "integer" },
        payload: {},
      },
      "x-order": ["order_no", "amount", "payload"],
    });
    expect(columns).toEqual([
      { name: "order_no", type: "integer" },
      { name: "amount", type: "number" },
      {
        name: "payload",
        problem:
          "`payload` declares no type a column can hold. Declare it as a number, a string, a boolean, z.iso.datetime(), z.iso.date(), z.uuid(), an object or an array.",
      },
    ]);
  });

  test("an output that is not an object schema declares no columns", () => {
    expect(outputColumns(undefined)).toEqual([]);
    expect(outputColumns({ type: "string" })).toEqual([]);
  });
});
