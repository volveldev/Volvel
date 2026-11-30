import { expect, test } from "vitest";
import { defineEvent, defineScript, trigger, z } from "./index.js";

test("a script limits its runs per customer with a key into its own input", () => {
  const charge = defineScript({
    path: "billing/charge",
    input: z.object({ customerId: z.string(), amount: z.number() }),
    output: z.object({ ok: z.boolean() }),
    concurrency: { key: "input.customerId", limit: 1 },
    run: async () => ({ ok: true }),
  });
  expect(charge.toManifest("charge").body).toMatchObject({
    concurrency: { key: "input.customerId", limit: 1 },
    input: { properties: { customerId: { type: "string" } } },
  });
  defineScript({
    path: "billing/refund",
    input: z.object({ customerId: z.string() }),
    output: z.object({}),
    // @ts-expect-error a key must name a field of the input
    concurrency: { key: "input.customer", limit: 1 },
    run: async () => ({}),
  });
});

test("a script's input, an event's payload and a start's input keep the order of the zod object's keys (x-order)", () => {
  const ORDER = ["line", "clinic", "sku", "item", "on_hand", "quantity"];
  const shape = z.object({
    line: z.string(),
    clinic: z.string(),
    sku: z.string(),
    item: z.string(),
    on_hand: z.number(),
    quantity: z.number(),
  });
  const script = defineScript({
    path: "stock/reorder",
    input: shape,
    output: z.object({ one: z.boolean() }),
    run: async () => ({ one: true }),
  }).toManifest("reorder").body as Record<string, Record<string, unknown>>;
  expect(script.input?.["x-order"]).toEqual(ORDER);
  // One field has no order to keep.
  expect(script.output).not.toHaveProperty("x-order");
  const event = defineEvent({ path: "stock/low", payload: shape }).toManifest("low").body as {
    payload: Record<string, unknown>;
  };
  expect(event.payload["x-order"]).toEqual(ORDER);
  const start = trigger.manual({
    input: z.object({ b: z.object({ y: z.string(), x: z.string() }), a: z.string() }),
  });
  expect(start.trigger).toMatchObject({
    input: { "x-order": ["b", "a"], properties: { b: { "x-order": ["y", "x"] } } },
  });
});
