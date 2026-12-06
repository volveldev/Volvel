import { describe, expect, test } from "vitest";
import type { ScriptContext } from "./context.js";
import { defineModel, defineScript, defineTable, jsonSchemaOf, raw, z } from "./index.js";

// biome-ignore lint/suspicious/noExplicitAny: schemas are inspected freely
type Any = any;

const ctx = {} as ScriptContext;

describe("a code model (decision 0017)", () => {
  const customers = defineTable({ path: "shop/customers", columns: {} });
  const feed = defineModel({
    path: "shop/orders-feed",
    output: z.object({
      order_no: z.int(),
      amount: z.number(),
      ordered_at: z.iso.datetime(),
      placed: z.date().nullable(),
      big: z.bigint(),
    }),
    reads: [customers, "shop/returns"],
    connections: ["shop/api"],
    secrets: ["SHOP_TOKEN"],
    writeMode: "merge",
    mergeKey: ["order_no"],
    tests: [{ type: "unique", columns: ["order_no"] }],
    retries: { limit: 2 },
    async *run() {
      yield { order_no: 1, amount: 2.5, ordered_at: "2026-12-01T00:00:00Z", placed: null, big: 1n };
    },
  });

  test("builds as a model in TypeScript: its entry, its output's schema in order, and what it reads", () => {
    const body = feed.toManifest("ordersFeed").body;
    expect(body).toEqual({
      language: "typescript",
      entry: "ordersFeed",
      output: expect.objectContaining({
        type: "object",
        "x-order": ["order_no", "amount", "ordered_at", "placed", "big"],
      }),
      reads: ["shop/customers", "shop/returns"],
      uses: { connections: ["shop/api"], secrets: ["SHOP_TOKEN"] },
      writeMode: "merge",
      mergeKey: ["order_no"],
      tests: [{ type: "unique", columns: ["order_no"] }],
      retries: { limit: 2 },
    });
    // A date is a date-time string and a bigint an integer, as a column holds them.
    const properties = (body.output as { properties: Record<string, unknown> }).properties;
    expect(properties.ordered_at).toMatchObject({ type: "string", format: "date-time" });
    expect(properties.placed).toEqual({
      anyOf: [{ type: "string", format: "date-time" }, { type: "null" }],
    });
    expect(properties.big).toEqual({ type: "integer" });
  });

  test("gives its rows one at a time however `run` gives them", async () => {
    const read = async (rows: AsyncIterable<unknown>) => {
      const all: unknown[] = [];
      for await (const row of rows) all.push(row);
      return all;
    };
    expect(await read(feed.rows(ctx))).toHaveLength(1);
    const listed = defineModel({
      path: "a",
      output: z.object({ x: z.int() }),
      run: () => [{ x: 1 }, { x: 2 }],
    });
    expect(await read(listed.rows(ctx))).toEqual([{ x: 1 }, { x: 2 }]);
    const promised = defineModel({
      path: "b",
      output: z.object({ x: z.int() }),
      run: async () => [{ x: 3 }],
    });
    expect(await read(promised.rows(ctx))).toEqual([{ x: 3 }]);
    expect(feed.output.safeParse({}).success).toBe(false);
  });

  test("a SQL model is built as before", () => {
    const daily = defineModel({ path: "sales/daily", sql: "select 1 as x\n" });
    expect(daily.toManifest("daily").body).toEqual({ sql: "select 1 as x\n" });
  });
});

describe("a raw landing (#518): each item as it comes, in a json column", () => {
  const order = {
    id: "VSD-800001",
    status: "delivered",
    lines: [{ sku: "VAC-DHPP", quantity: 6 }],
    delivery: null,
  };

  test("is one row per item: its key read from the field the code names, the item, and when it came", () => {
    const keyed = raw({ key: "order_id", from: "id" });
    const parsed = keyed.safeParse(order);
    expect(parsed.success).toBe(true);
    expect(parsed.data).toEqual({
      order_id: "VSD-800001",
      payload: order,
      received_at: expect.stringMatching(/^\d{4}-\d\d-\d\dT.*Z$/),
    });
    // A number is kept as its digits; the key's own name is the field when `from` is left out.
    expect(raw({ key: "n" }).safeParse({ n: 42, a: [1] }).data).toMatchObject({
      n: "42",
      payload: { n: 42, a: [1] },
    });
    // With no key, the item and the time only.
    expect(Object.keys(raw().safeParse({ a: 1 }).data ?? {})).toEqual(["payload", "received_at"]);
  });

  test("declares its columns as the one type map reads them: text, json and a time", () => {
    const feed = defineModel({
      path: "supplies/orders",
      output: raw({ key: "order_id", from: "id" }),
      writeMode: "merge",
      mergeKey: ["order_id"],
      run: () => [order],
    });
    const output = feed.toManifest("orders").body.output as Record<string, Any>;
    expect(output["x-order"]).toEqual(["order_id", "payload", "received_at"]);
    expect(output.properties.order_id).toEqual({ type: "string" });
    expect(output.properties.payload).toMatchObject({ type: "object" });
    expect(output.properties.received_at).toMatchObject({ type: "string", format: "date-time" });
    expect(Object.keys(raw().toJSONSchema().properties as object)).toEqual([
      "payload",
      "received_at",
    ]);
  });

  test("says which item has no key, and which is not an object", () => {
    const keyed = raw({ key: "order_id", from: "id" });
    const missing = keyed.safeParse({ status: "placed" });
    expect(missing.error?.issues[0]).toMatchObject({
      path: ["id"],
      message: "is missing: the key `order_id` is read from it",
    });
    expect(keyed.safeParse({ id: null }).success).toBe(false);
    expect(keyed.safeParse([order]).error?.issues[0]?.message).toBe(
      "is a list: a raw model's code gives each item as an object",
    );
    expect(raw().safeParse("text").error?.issues[0]?.message).toBe(
      "is a string: a raw model's code gives each item as an object",
    );
  });
});

test("the one JSON Schema writer leaves what it cannot represent as {} instead of failing", () => {
  expect(jsonSchemaOf(z.object({ a: z.unknown(), b: z.date() }), { io: "output" })).toMatchObject({
    properties: { a: {}, b: { type: "string", format: "date-time" } },
  });
  // A script's output with a date was refused at build; it is a date-time string now.
  const script = defineScript({
    path: "s",
    input: z.object({}),
    output: z.object({ at: z.date() }),
    run: () => ({ at: new Date() }),
  });
  expect(script.toManifest("s").body.output).toMatchObject({
    properties: { at: { type: "string", format: "date-time" } },
  });
});
