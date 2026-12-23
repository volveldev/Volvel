import { describe, expect, test } from "vitest";
import { patternProblems, re2RegExp, schemaCostProblems, schemaProblem } from "./pattern-guard.js";
import {
  compiledSchemaCount,
  jsonSchemaProblem,
  TENANT_SCHEMA_OPTIONS,
  tenantValidator,
  validateJson,
} from "./registry.js";

/**
 * What "at once" is held to. A pattern that backtracks takes seconds to years on these texts, so
 * a second tells the two apart on the slowest runner; a tenth of one did not (107 ms in CI).
 */
const SOON_MS = 1000;

describe("p35 a tenant's JSON Schema is checked without harm to the other tenants", () => {
  test("a pattern that backtracks without end does not hold the thread", () => {
    const schema = { type: "object", properties: { name: { type: "string", pattern: "^(a+)+$" } } };
    const started = performance.now();
    validateJson(schema, { name: `${"a".repeat(26)}!` });
    expect(performance.now() - started).toBeLessThan(SOON_MS);
  });

  test("a string too long for the most a pattern is run on is not run through one", () => {
    const schema = { type: "string", pattern: "^[a-z]+$" };
    expect(validateJson(schema, "a".repeat(100))).toEqual([]);
    expect(validateJson(schema, "a".repeat(100_000))).toEqual([]);
    expect(validateJson(schema, "a".repeat(100_001)).length).toBeGreaterThan(0);
  });

  test("a pattern RE2 does not run is named at upload, a plain one is not", () => {
    expect(patternProblems({ input: { properties: { a: { pattern: "^(a)\\1$" } } } })).toHaveLength(
      1,
    );
    expect(patternProblems({ patternProperties: { "^(?=x)": {} } })).toHaveLength(1);
    expect(
      patternProblems({
        properties: { a: { pattern: "^[a-z]{2,5}-\\d+$" }, pattern: { type: "string" } },
      }),
    ).toEqual([]);
  });

  test("two tenants' schemas with the same $id both work, every time", () => {
    const one = { $id: "https://tenant.example/input", type: "object", required: ["a"] };
    const other = { $id: "https://tenant.example/input", type: "object", required: ["b"] };
    for (let i = 0; i < 3; i++) {
      expect(validateJson(JSON.parse(JSON.stringify(one)), { a: 1 })).toEqual([]);
      expect(validateJson(JSON.parse(JSON.stringify(other)), { a: 1 })).not.toEqual([]);
      expect(validateJson(other, { b: 1 })).toEqual([]);
    }
  });

  test("starting many runs on the same schema, and on many schemas, keeps the compiled list bounded", () => {
    const text = JSON.stringify({ type: "object", required: ["x"] });
    for (let i = 0; i < 2000; i++) validateJson(JSON.parse(text), { x: i });
    const afterSame = compiledSchemaCount();
    for (let i = 0; i < 2000; i++) validateJson(JSON.parse(text), { x: i });
    expect(compiledSchemaCount()).toBe(afterSame);
    for (let i = 0; i < 300; i++)
      validateJson({ type: "object", required: [`k${i}`] }, { [`k${i}`]: 1 });
    expect(compiledSchemaCount()).toBeLessThanOrEqual(256);
  }, 30_000);
  test("round two: a uniqueItems on many objects, a schema of many properties and a huge value cost nothing", () => {
    const objects = Array.from({ length: 20_000 }, (_, i) => ({ i }));
    let started = performance.now();
    const refused = validateJson({ type: "array", uniqueItems: true }, objects);
    expect(performance.now() - started).toBeLessThan(SOON_MS);
    expect(refused.length).toBeGreaterThan(0);

    const properties = Object.fromEntries(
      Array.from({ length: 20_000 }, (_, i) => [`p${i}`, { type: "string" }]),
    );
    started = performance.now();
    const big = validateJson({ type: "object", properties }, {});
    expect(performance.now() - started).toBeLessThan(SOON_MS);
    expect(big.length).toBeGreaterThan(0);
    expect(jsonSchemaProblem({ type: "object", properties })).toMatch(/too large|too many/);

    started = performance.now();
    const many = validateJson(
      { type: "array", items: { anyOf: [{ type: "object" }, { type: "string" }] } },
      Array.from({ length: 300_000 }, () => ({})),
    );
    expect(performance.now() - started).toBeLessThan(SOON_MS);
    expect(many.length).toBeGreaterThan(0);
  });

  test("round two: a schema that would be refused at run time is named at upload", () => {
    const body = { input: { type: "array", uniqueItems: true, items: { type: "object" } } };
    expect(schemaCostProblems(body, "/body")).toHaveLength(1);
    expect(
      schemaCostProblems({
        input: { type: "array", uniqueItems: true, items: { type: "string" } },
      }),
    ).toEqual([]);
    const properties = Object.fromEntries(
      Array.from({ length: 6000 }, (_, i) => [`p${i}`, { type: "string" }]),
    );
    expect(schemaCostProblems({ input: { type: "object", properties } })).toHaveLength(1);
  });

  test("round two: ordinary schemas and the platform's own are not held to the caps", () => {
    const schema = {
      type: "object",
      properties: { tags: { type: "array", uniqueItems: true, items: { type: "string" } } },
    };
    expect(validateJson(schema, { tags: ["a", "b"] })).toEqual([]);
    expect(validateJson(schema, { tags: ["a", "a"] }).length).toBeGreaterThan(0);
    const own = { type: "array", uniqueItems: true, items: { type: "object" } };
    expect(validateJson(own, [{ a: 1 }, { a: 2 }], "", true)).toEqual([]);
  });
});

describe("a schema that refers to itself is refused in words, and a check never throws", () => {
  /** Each checks the same value against itself before it goes into a part of it, without end. */
  const loops: object[] = [
    { $ref: "" },
    { $ref: "#" },
    { anyOf: [{ $ref: "#" }] },
    { allOf: [{ not: { $ref: "#" } }] },
    JSON.parse('{"if": {"type": "string"}, "then": {"$ref": "#"}}'),
    { $defs: { a: { $ref: "#/$defs/a" } }, $ref: "#/$defs/a" },
    {
      $defs: { a: { $ref: "#/$defs/b" }, b: { oneOf: [{ $ref: "#/$defs/a" }] } },
      $ref: "#/$defs/a",
    },
    { dependentSchemas: { a: { $ref: "#" } } },
    // A $ref may name any part of the schema, also one under a word it does not read.
    { const: { $ref: "#" }, $ref: "#/const" },
  ];

  test.each(loops.map((schema) => [JSON.stringify(schema), schema]))(
    "%s is refused at save and at the check, with the same words",
    (_, schema) => {
      const problem = jsonSchemaProblem(schema);
      expect(problem).toMatch(/refers back to itself/);
      expect(schemaCostProblems({ input: { type: "object", ...schema } }, "/body")).not.toEqual([]);
      expect(validateJson(schema, 1)).toEqual([{ path: "/", message: problem }]);
      expect(validateJson(schema, { a: [1] }, "/input")).toEqual([
        { path: "/input", message: problem },
      ]);
    },
  );

  test.each([
    [{ $dynamicRef: "#" }, /\$dynamicRef/],
    [{ $recursiveRef: "#" }, /\$recursiveRef/],
    [{ properties: { a: { $dynamicRef: "#a" } } }, /\$dynamicRef/],
    [{ $ref: "https://example.com/s.json" }, /does not name a part of the same schema/],
    [{ $defs: { a: { $id: "https://x.example/a", $ref: "#" } } }, /\$id below the top/],
  ])("%j is a reference a tenant's schema has no use for", (schema, words) => {
    expect(jsonSchemaProblem(schema)).toMatch(words);
    expect(validateJson(schema, 1)[0]?.message).toMatch(words);
  });

  test("a $ref to an $anchor, or to the schema's own $id, works at save and at the check", () => {
    const anchored = {
      type: "object",
      properties: { home: { $ref: "#address" }, work: { $ref: "#address" } },
      $defs: {
        address: {
          $anchor: "address",
          type: "object",
          properties: { city: { type: "string" } },
          required: ["city"],
        },
      },
    };
    const byId = {
      $id: "https://tenant.example/schemas/order",
      type: "object",
      properties: {
        a: { $ref: "https://tenant.example/schemas/order#/$defs/amount" },
        b: { $ref: "order#/$defs/amount" },
        c: { $ref: "https://tenant.example/schemas/order#amount" },
        next: { $ref: "https://tenant.example/schemas/order" },
      },
      $defs: { amount: { $anchor: "amount", type: "integer" } },
    };
    for (const schema of [anchored, byId]) {
      expect(jsonSchemaProblem(schema)).toBeUndefined();
      expect(schemaCostProblems({ input: schema })).toEqual([]);
    }
    expect(validateJson(anchored, { home: { city: "Fernhill" } })).toEqual([]);
    expect(validateJson(anchored, { home: {} })).not.toEqual([]);
    expect(validateJson(byId, { a: 1, b: 2, c: 3, next: { a: 4 } })).toEqual([]);
    expect(validateJson(byId, { next: { b: "x" } })).not.toEqual([]);
  });

  test("a loop through an $anchor, or through the schema's own $id, is refused", () => {
    const loops = [
      { $ref: "#me", $anchor: "me" },
      { $defs: { a: { $anchor: "a", anyOf: [{ $ref: "#a" }] } }, $ref: "#a" },
      { $id: "https://tenant.example/s", allOf: [{ $ref: "https://tenant.example/s" }] },
      { $id: "https://tenant.example/s", $ref: "s#" },
    ];
    for (const schema of loops) {
      expect(jsonSchemaProblem(schema), JSON.stringify(schema)).toMatch(/refers back to itself/);
      expect(validateJson(schema, 1)[0]?.message).toMatch(/refers back to itself/);
    }
  });

  test("a $ref that names no part of the schema is refused in words", () => {
    for (const schema of [
      { $ref: "#nowhere" },
      { $ref: "#/$defs/nowhere" },
      { $ref: "other.json" },
      { $id: "https://tenant.example/s", $ref: "https://tenant.example/other#/a" },
    ]) {
      expect(jsonSchemaProblem(schema)).toMatch(/does not name a part of the same schema/);
      expect(validateJson(schema, 1)[0]?.message).toMatch(
        /does not name a part of the same schema/,
      );
    }
  });

  test("a schema that refers to itself through a property or an item is kept", () => {
    const tree = {
      type: "object",
      properties: { name: { type: "string" }, children: { type: "array", items: { $ref: "#" } } },
      required: ["name"],
    };
    const linked = {
      $defs: { node: { type: "object", properties: { next: { $ref: "#/$defs/node" } } } },
      $ref: "#/$defs/node",
    };
    expect(jsonSchemaProblem(tree)).toBeUndefined();
    expect(jsonSchemaProblem(linked)).toBeUndefined();
    expect(validateJson(tree, { name: "a", children: [{ name: "b", children: [] }] })).toEqual([]);
    expect(validateJson(tree, { name: "a", children: [{}] })).not.toEqual([]);
    expect(validateJson(linked, { next: { next: {} } })).toEqual([]);
    // Words a schema does not read, and a property named like a keyword, are not references.
    expect(
      jsonSchemaProblem({
        type: "object",
        properties: { $ref: { type: "string" }, $id: { type: "string" } },
        examples: [{ $ref: "#", $dynamicRef: "#" }],
      }),
    ).toBeUndefined();
    expect(
      jsonSchemaProblem({
        $id: "https://tenant.example/input",
        $ref: "#/$defs/a",
        $defs: { a: {} },
      }),
    ).toBeUndefined();
  });

  test("a value nested deeper than the check can follow is a problem, not an error", () => {
    const tree = { type: "object", properties: { a: { $ref: "#" } } };
    let deep: Record<string, unknown> = {};
    const top = deep;
    for (let i = 0; i < 50_000; i++) {
      const next = {};
      deep.a = next;
      deep = next;
    }
    expect(validateJson(tree, top, "/input")).toEqual([
      { path: "/input", message: "is nested too deeply to be checked against the schema" },
    ]);
  });

  test("a schema that is not one is a problem at the check, not an error", () => {
    expect(validateJson({ type: "nothing" }, 1)[0]?.message).toMatch(/could not be checked/);
    expect(validateJson({ type: "object", required: "a" }, {})[0]?.message).toMatch(
      /could not be checked/,
    );
  });

  /** The seeds of the schema fuzz harness: none of the checks throws on them. */
  const seeds: [unknown, unknown][] = [
    [
      {
        type: "object",
        properties: { name: { type: "string", pattern: "^[a-z]+$" } },
        required: ["name"],
      },
      { name: "fern" },
    ],
    [{ type: "string", pattern: "^(a+)+$" }, `${"a".repeat(40)}!`],
    [{ type: "string", pattern: "(a)\\1" }, "aa"],
    [{ type: "string", pattern: "(?=a)a" }, "a"],
    [{ type: "array", items: { type: "object" }, uniqueItems: true }, [{}, {}]],
    [{ type: "array", items: { type: "integer" }, uniqueItems: true, maxItems: 3 }, [1, 2, 2]],
    [{ $defs: { a: { $ref: "#/$defs/a" } }, $ref: "#/$defs/a" }, 1],
    [{ $ref: "https://example.com/s.json" }, 1],
    [
      {
        anyOf: [{ type: "string" }, { type: "number" }],
        oneOf: [{ const: 1 }, { enum: ["a", null] }],
      },
      1,
    ],
    [
      {
        type: "object",
        patternProperties: { "^x-": { type: "string" } },
        additionalProperties: false,
      },
      { "x-a": "b" },
    ],
    [
      JSON.parse(
        '{"type":"object","properties":{"__proto__":{"type":"string"},"constructor":{"type":"number"}}}',
      ),
      { constructor: 1 },
    ],
    [{ type: "string", format: "email", minLength: 1, maxLength: 100 }, "a@b.c"],
    [{ type: "number", multipleOf: 0.1, minimum: 0, exclusiveMaximum: 1e308 }, 0.3],
    [
      { type: "object", properties: { "a'b\"c\\d": { type: "string", default: "`$" + "{x}`" } } },
      {},
    ],
    [
      JSON.parse(
        '{"if": {"type": "string"}, "then": {"minLength": 2}, "else": {"type": "number"}}',
      ),
      "a",
    ],
    [
      {
        type: "object",
        dependentRequired: { a: ["b"] },
        propertyNames: { pattern: "^[a-z]{1,9}$" },
      },
      { a: 1 },
    ],
    ...loops.map((schema): [unknown, unknown] => [schema, 1]),
    [{ $dynamicRef: "#" }, 1],
    [null, 1],
    ["a", 1],
    [[{ $ref: "#" }], 1],
  ];

  test.each(seeds.map(([schema, value]) => [JSON.stringify(schema), schema, value]))(
    "%s: no check throws",
    (_, schema, value) => {
      expect(() => schemaProblem(schema)).not.toThrow();
      expect(() => schemaCostProblems(schema)).not.toThrow();
      expect(() => patternProblems(schema)).not.toThrow();
      if (typeof schema !== "object" || schema === null || Array.isArray(schema)) return;
      expect(() => jsonSchemaProblem(schema)).not.toThrow();
      expect(Array.isArray(validateJson(schema, value))).toBe(true);
    },
  );
});

describe("a tenant's schema is compiled to a check, never to code kept or run elsewhere", () => {
  // Ajv can print the code it makes (`code.source`), hand it to a hook (`code.process`) or write it
  // out as a module (standalone). A tenant's schema is only ever compiled in memory, with RE2.
  test("the options of a tenant's schema hold RE2 and nothing else in `code`, and cannot change", () => {
    expect(Object.keys(TENANT_SCHEMA_OPTIONS.code)).toEqual(["regExp"]);
    expect(TENANT_SCHEMA_OPTIONS.code.regExp).toBe(re2RegExp);
    expect(Object.isFrozen(TENANT_SCHEMA_OPTIONS)).toBe(true);
    expect(Object.isFrozen(TENANT_SCHEMA_OPTIONS.code)).toBe(true);
  });

  test("a tenant's compiled check keeps no source", () => {
    const validate = tenantValidator({ type: "string", pattern: "^[a-z]+$" });
    expect(validate("abc")).toBe(true);
    expect(validate.source).toBeUndefined();
  });

  // Every place that makes an Ajv, by file and by its line. A new one fails here until it is added
  // on purpose, with the options it is built with looked at.
  const KNOWN_AJV = [
    "packages/manifest/src/page.ts: const configAjv = new Ajv2020({ allErrors: true, strict: false });",
    "packages/manifest/src/registry.ts: readonly #ajv = new Ajv2020({ allErrors: true, strict: false, verbose: true });",
    "packages/manifest/src/registry.ts: const validate = new Ajv2020(own ? OWN_OPTIONS : OPTIONS).compile(schema);",
    "packages/manifest/src/registry.ts: new Ajv2020(OPTIONS).compile(schema as object);",
  ];

  test("an Ajv is made only in the places known to make one", async () => {
    const { readdir, readFile } = await import("node:fs/promises");
    const { join } = await import("node:path");
    const root = join(import.meta.dirname, "..", "..", "..");
    const found: string[] = [];
    for (const top of ["apps", "packages", "scripts"]) {
      for (const entry of await readdir(join(root, top), { recursive: true })) {
        const path = String(entry).split("\\").join("/");
        if (!/\.(ts|tsx|js|mjs|cjs)$/.test(path) || /\.d\.ts$/.test(path)) continue;
        if (/(^|\/)(node_modules|dist|build|coverage|\.next)\//.test(path)) continue;
        if (/\.(test|spec)\.[cm]?[jt]sx?$/.test(path)) continue;
        const text = await readFile(join(root, top, path), "utf8");
        for (const line of text.split("\n")) {
          if (/new\s+Ajv\w*\s*\(|Ajv2020\s*\(/.test(line))
            found.push(`${top}/${path}: ${line.trim()}`);
        }
      }
    }
    expect(found.sort()).toEqual([...KNOWN_AJV].sort());
  });
});

test("a schema nested thousands deep is refused in words", () => {
  for (const key of ["not", "additionalProperties", "anyOf", "zz"]) {
    let schema: unknown = {};
    for (let i = 0; i < 20_000; i++) schema = { [key]: key === "anyOf" ? [schema] : schema };
    expect(patternProblems(schema, "/body")).toEqual([
      expect.stringMatching(/^\/body.* is nested too deeply to be checked$/),
    ]);
    if (key === "anyOf") continue;
    expect(schemaCostProblems({ input: schema }, "/body")).toEqual([
      expect.stringMatching(/^\/body.* is nested too deeply to be checked$/),
    ]);
  }
});
