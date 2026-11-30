import { describe, expect, test } from "vitest";
import { fieldsOf, schemaOf } from "./screens/inputSchema.ts";

const ORDER = ["line", "clinic", "sku", "item", "on_hand", "quantity"];

describe("a start's fields keep their order (x-order)", () => {
  test("the rows of a deployed schema, whose keys jsonb reordered, are in its x-order", () => {
    const stored = {
      type: "object",
      properties: {
        sku: { type: "string" },
        item: { type: "string" },
        line: { type: "string" },
        clinic: { type: "string" },
        on_hand: { type: "integer" },
        quantity: { type: "integer" },
      },
      "x-order": ORDER,
      required: ["sku"],
    };
    const shown = fieldsOf(stored);
    expect("rows" in shown ? shown.rows.map((row) => row.name) : shown.why).toEqual(ORDER);
  });

  test("the schema the rows make says their order, and only for more than one field", () => {
    const shown = fieldsOf({
      type: "object",
      properties: Object.fromEntries(ORDER.map((name) => [name, { type: "string" }])),
    });
    if (!("rows" in shown)) throw new Error(shown.why);
    expect(schemaOf(shown.rows)?.["x-order"]).toEqual(ORDER);
    expect(schemaOf(shown.rows.slice(0, 1))).not.toHaveProperty("x-order");
    // Moved in the form: the order moves with it.
    const moved = [...shown.rows.slice(1), ...shown.rows.slice(0, 1)];
    expect(schemaOf(moved)?.["x-order"]).toEqual([...ORDER.slice(1), "line"]);
  });
});
