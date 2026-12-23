import { describe, expect, test } from "vitest";
import { renderTypes, schemaToType, typeName } from "./json-schema-ts.js";

const squash = (text: string) => text.replace(/\s+/g, " ").trim();

describe("a JSON Schema as a TypeScript type", () => {
  test("scalars, enums and const", () => {
    expect(schemaToType({ type: "string", maxLength: 3 })).toBe("string");
    expect(schemaToType({ type: "integer" })).toBe("number");
    expect(schemaToType({ enum: ["a", "b"] })).toBe('"a" | "b"');
    expect(schemaToType({ const: 1 })).toBe("1");
    expect(schemaToType({ type: ["string", "null"] })).toBe("string | null");
  });

  test("objects: required fields, optional fields, descriptions", () => {
    const type = schemaToType({
      type: "object",
      properties: { a: { type: "string", description: "The a." }, "b-c": { type: "boolean" } },
      required: ["a"],
      additionalProperties: false,
    });
    expect(squash(type)).toBe('{ /** The a. */ a: string; "b-c"?: boolean; }');
  });

  test("a map, an open object and arrays", () => {
    expect(schemaToType({ type: "object", additionalProperties: { type: "number" } })).toContain(
      "[name: string]: number;",
    );
    expect(schemaToType({ type: "object" })).toBe("Record<string, unknown>");
    expect(schemaToType({ type: "array", items: { enum: ["a", "b"] } })).toBe('("a" | "b")[]');
    expect(schemaToType({ type: "array" })).toBe("unknown[]");
    // A list of a union that starts with an object is a list of the union, not a union with a list.
    expect(
      squash(
        schemaToType({
          type: "array",
          items: {
            oneOf: [
              { type: "object", properties: { a: { type: "string" } } },
              { type: "object", properties: { b: { type: "string" } } },
            ],
          },
        }),
      ),
    ).toBe("({ a?: string; } | { b?: string; })[]");
  });

  test("oneOf is a union; branches that only say what is required add nothing", () => {
    expect(schemaToType({ oneOf: [{ type: "string" }, { type: "number" }] })).toBe(
      "string | number",
    );
    const type = schemaToType({
      type: "object",
      properties: { a: { type: "string" }, b: { type: "string" } },
      oneOf: [{ required: ["a"] }, { required: ["b"] }],
    });
    expect(squash(type)).toBe("{ a?: string; b?: string; }");
  });

  test("a schema that is true takes anything, and one that is false takes nothing", () => {
    expect(schemaToType({ oneOf: [true, { type: "string" }] })).toBe("unknown | string");
    expect(schemaToType({ anyOf: [false] })).toBe("never");
    expect(schemaToType({ allOf: [true, { type: "string" }] })).toBe("string");
    expect(schemaToType({ type: "array", items: true })).toBe("unknown[]");
    expect(schemaToType({ $defs: { any: true }, $ref: "#/$defs/any" })).toBe("unknown");
    expect(
      squash(schemaToType({ type: "object", properties: { a: true, b: false }, required: ["a"] })),
    ).toBe("{ a: unknown; b?: never; }");
  });

  test("a schema that refers to itself is refused in words", () => {
    const tree = {
      $defs: { node: { type: "object", properties: { next: { $ref: "#/$defs/node" } } } },
      $ref: "#/$defs/node",
    };
    expect(() => schemaToType(tree)).toThrow(
      'A schema that refers to itself cannot be drawn: "#/$defs/node".',
    );
    // The same one twice, side by side, is not a loop.
    const pair = {
      $defs: { a: { type: "string" } },
      oneOf: [{ $ref: "#/$defs/a" }, { $ref: "#/$defs/a" }],
    };
    expect(schemaToType(pair)).toBe("string | string");
  });

  test("a $ref within the file is followed; one outside it is refused", () => {
    const root = { $defs: { Id: { type: "string" } }, type: "object" } as const;
    expect(schemaToType({ $ref: "#/$defs/Id" }, root)).toBe("string");
    expect(() => schemaToType({ $ref: "other.json#/x" })).toThrow(/\$ref/);
  });

  test("a type it cannot draw is said, not guessed", () => {
    expect(() => schemaToType({ type: "date" })).toThrow(/date/);
  });

  test("a kind's name as a type's name, and the file", () => {
    expect(typeName("trigger_source")).toBe("TriggerSource");
    const file = renderTypes([{ kind: "event", version: 1, body: { type: "string" } }], "x");
    expect(file).toContain("export type EventBody = string;");
    expect(file).toContain("a event".replace("a ", "an "));
  });
});
