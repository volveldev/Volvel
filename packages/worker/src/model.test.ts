import type { ScriptContext } from "@volvel/sdk";
import { raw, z } from "@volvel/sdk";
import { describe, expect, test } from "vitest";
import { allowedCall, type Job } from "./context.js";
import { checkedRows, codeModelOf, modelContext, previewModel } from "./model.js";

/** A code model's work in the runner (decision 0017 §3, §6, §8). */

const output = z.object({ order_no: z.int(), amount: z.number() });
const ctx = {
  table: () => ({
    find: async () => [{ id: "1" }],
    get: async () => null,
    aggregate: async () => ({ rows: [] }),
    insert: async () => ({}),
    insertMany: async () => [],
    update: async () => ({}),
    delete: async () => {},
    as: () => {
      throw new Error("not here");
    },
  }),
  source: () => ({ table: () => ({}) }),
  events: { publish: async () => {} },
  files: { put: async () => ({ id: "f" }), get: async () => ({}) },
} as unknown as ScriptContext;

const model = (rows: (ctx: ScriptContext) => AsyncIterable<unknown>) =>
  codeModelOf({ feed: { output, rows } }, "feed");

const all = async (rows: AsyncIterable<unknown>) => {
  const got: unknown[] = [];
  for await (const row of rows) got.push(row);
  return got;
};

describe("a code model's rows", () => {
  test("are checked against the output, as zod gives them back, and the first that does not match is named", async () => {
    const good = model(async function* () {
      yield { order_no: 1, amount: 2.5, extra: "dropped" };
    });
    expect(await all(checkedRows(good, ctx))).toEqual([{ order_no: 1, amount: 2.5 }]);
    const bad = model(async function* () {
      yield { order_no: 1, amount: 1 };
      yield { order_no: 2, amount: "12,50" };
    });
    await expect(all(checkedRows(bad, ctx))).rejects.toThrow(
      "Row 2 does not match the model's output: `amount` Invalid input: expected number, received string.",
    );
  });

  test("of a raw landing are each item as it came, with the key its code names, and an item with no key is named (#518)", async () => {
    const landed = codeModelOf(
      {
        feed: {
          output: raw({ key: "order_id", from: "id" }),
          rows: async function* () {
            yield { id: "VSD-1", lines: [{ sku: "A", quantity: 2 }], delivery: null };
            yield { id: 7, status: "placed" };
          },
        },
      },
      "feed",
    );
    expect(await all(checkedRows(landed, ctx))).toEqual([
      {
        order_id: "VSD-1",
        payload: { id: "VSD-1", lines: [{ sku: "A", quantity: 2 }], delivery: null },
        received_at: expect.any(String),
      },
      { order_id: "7", payload: { id: 7, status: "placed" }, received_at: expect.any(String) },
    ]);
    const keyless = codeModelOf(
      {
        feed: {
          output: raw({ key: "order_id", from: "id" }),
          rows: async function* () {
            yield { id: "VSD-1" };
            yield { status: "placed" };
          },
        },
      },
      "feed",
    );
    await expect(all(checkedRows(keyless, ctx))).rejects.toThrow(
      "Row 2 does not match the model's output: `id` is missing: the key `order_id` is read from it.",
    );
  });

  test("an export that is not a code model is refused in words", () => {
    expect(() => codeModelOf({}, "feed")).toThrow(
      'The bundle does not export a model named "feed".',
    );
    expect(() => codeModelOf({ feed: { rows: async function* () {} } }, "feed")).toThrow(
      "declares no `output`",
    );
  });

  test("a preview stops at the cap and ends the code's iterator, so its finally runs", async () => {
    let ended = false;
    const many = model(async function* () {
      try {
        for (let n = 1; n <= 1000; n++) yield { order_no: n, amount: n };
      } finally {
        ended = true;
      }
    });
    const capped = await previewModel(many, ctx, { rows: 100, bytes: 1024 * 1024 });
    expect(capped.rows).toHaveLength(100);
    expect(capped.stopped).toBe("rows");
    expect(ended).toBe(true);
    const small = await previewModel(many, ctx, { rows: 100, bytes: 200 });
    expect(small.stopped).toBe("bytes");
    expect(JSON.stringify(small.rows).length).toBeLessThanOrEqual(200);
    const few = await previewModel(
      model(async function* () {
        yield { order_no: 1, amount: 1 };
      }),
      ctx,
      { rows: 100, bytes: 1024 },
    );
    expect(few).toEqual({ rows: [{ order_no: 1, amount: 1 }], stopped: null });
  });

  test("its context reads and never writes: no insert, update, delete, as, events or files", async () => {
    const made = modelContext(ctx);
    const table = made.table("orders");
    expect(await table.find()).toEqual([{ id: "1" }]);
    expect(() => table.insert({})).toThrow("never writes them");
    expect(() => table.update("1", {})).toThrow("never writes them");
    expect(() => table.delete("1")).toThrow("never writes them");
    expect(() => table.as("someone")).toThrow("does not act as a person");
    expect(() => made.events.publish("x", {})).toThrow("publishes no events");
    expect(() => made.files.put("a", "b")).toThrow("stores no files");
  });

  test("the worker refuses its calls for files and events", () => {
    const job = { runId: "r1", model: true } as Job;
    expect(allowedCall(job, "POST", "/runs/r1/data")).toBe(true);
    expect(allowedCall(job, "GET", "/runs/r1/secrets/key")).toBe(true);
    expect(allowedCall(job, "POST", "/runs/r1/events")).toBe(false);
    expect(allowedCall(job, "POST", "/runs/r1/files")).toBe(false);
    expect(allowedCall(job, "GET", "/runs/r1/files/f1")).toBe(false);
    expect(allowedCall({ runId: "r1" } as Job, "POST", "/runs/r1/events")).toBe(true);
  });
});
