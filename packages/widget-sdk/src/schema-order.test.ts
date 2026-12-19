import { describe, expect, test } from "vitest";
import {
  fieldOrderProblems,
  orderedNames,
  orderedProperties,
  withFieldOrder,
  withoutFieldOrder,
} from "./schema-order.js";

/** What jsonb gives back: an object's keys by length, then alphabetically. */
const asJsonb = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(asJsonb);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .sort(([a], [b]) => a.length - b.length || (a < b ? -1 : 1))
      .map(([key, inner]) => [key, asJsonb(inner)]),
  );
};

const byHand = {
  type: "object",
  properties: {
    line: { type: "string" },
    clinic: { type: "string" },
    sku: { type: "string" },
    item: { type: "string" },
    on_hand: { type: "integer" },
    quantity: { type: "integer" },
  },
  required: ["sku"],
};
const ORDER = ["line", "clinic", "sku", "item", "on_hand", "quantity"];

describe("x-order: the order of a schema's fields", () => {
  test("is written from the order of the keys, and survives the reordering jsonb does", () => {
    const ordered = withFieldOrder(byHand);
    expect(ordered["x-order"]).toEqual(ORDER);
    const stored = asJsonb(ordered);
    expect(Object.keys((stored as typeof byHand).properties)).not.toEqual(ORDER);
    expect(orderedNames(stored)).toEqual(ORDER);
    expect(orderedProperties(stored).map(([name]) => name)).toEqual(ORDER);
  });

  test("a schema without it keeps the order of its keys, and names it leaves out come after", () => {
    expect(orderedNames(byHand)).toEqual(ORDER);
    expect(orderedNames({ ...byHand, "x-order": ["quantity", "nope", "line"] })).toEqual([
      "quantity",
      "line",
      "clinic",
      "sku",
      "item",
      "on_hand",
    ]);
  });

  test("is written at every depth, keeps an order already given, and not for one field", () => {
    const nested = withFieldOrder({
      type: "object",
      "x-order": ["b", "a"],
      properties: {
        a: { type: "object", properties: { z: { type: "string" }, y: { type: "string" } } },
        b: { type: "array", items: { type: "object", properties: { only: { type: "string" } } } },
      },
    });
    expect(nested["x-order"]).toEqual(["b", "a"]);
    expect(nested.properties.a).toMatchObject({ "x-order": ["z", "y"] });
    expect(nested.properties.b.items).not.toHaveProperty("x-order");
  });

  test("a field named properties or type is a field, not a schema", () => {
    const schema = withFieldOrder({
      type: "object",
      properties: { type: { type: "string" }, properties: { type: "string" } },
    });
    expect(schema["x-order"]).toEqual(["type", "properties"]);
    expect(schema.properties).not.toHaveProperty("x-order");
  });

  test("in a file the fields are written in their order, without x-order", () => {
    const file = withoutFieldOrder(asJsonb(withFieldOrder(byHand))) as typeof byHand;
    expect(Object.keys(file.properties)).toEqual(ORDER);
    expect(file).not.toHaveProperty("x-order");
    expect(withFieldOrder(file)["x-order"]).toEqual(ORDER);
  });

  test("names only the schema's own properties, each once, with its path", () => {
    expect(fieldOrderProblems(withFieldOrder({ input: byHand }), "/body")).toEqual([]);
    expect(
      fieldOrderProblems({ input: { ...byHand, "x-order": ["line", "colour", "line"] } }, "/body"),
    ).toEqual([
      { path: "/body/input/x-order", message: 'names "line" twice' },
      {
        path: "/body/input/x-order",
        message: 'names "colour", which is not one of its properties',
      },
    ]);
    expect(fieldOrderProblems({ "x-order": "line" })).toEqual([
      { path: "/x-order", message: "is not a list of property names" },
    ]);
  });
});

describe("a property with a name every object has", () => {
  test("a property named __proto__ keeps its place in x-order, and is copied as a property", () => {
    const schema = JSON.parse(`{
      "type": "object",
      "properties": {
        "b": { "type": "string" },
        "__proto__": { "type": "integer" },
        "constructor": { "type": "boolean" }
      },
      "x-order": ["constructor", "__proto__", "b"]
    }`);
    const ordered = withFieldOrder(schema);
    expect(ordered["x-order"]).toEqual(["constructor", "__proto__", "b"]);
    expect(Object.keys(ordered.properties)).toEqual(["b", "__proto__", "constructor"]);
    expect(Object.getPrototypeOf(ordered.properties)).toBe(Object.prototype);
    expect(Object.getOwnPropertyDescriptor(ordered.properties, "__proto__")?.value).toEqual({
      type: "integer",
    });
    expect(orderedNames(ordered)).toEqual(["constructor", "__proto__", "b"]);
    expect(Object.keys(withoutFieldOrder(ordered).properties)).toEqual([
      "constructor",
      "__proto__",
      "b",
    ]);
  });
});
