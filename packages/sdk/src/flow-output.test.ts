import { describe, expect, test } from "vitest";
import { defineFlow, step, trigger, z } from "./index.js";

describe("what a flow declares it ends with and a webhook takes", () => {
  const flow = defineFlow({
    path: "orders/hook",
    output: z.object({ done: z.object({ ok: z.boolean() }) }),
    nodes: {
      hook: trigger.webhook({ body: z.object({ sku: z.string() }) }),
      raw: trigger.webhook({ input: "request", body: { type: "object" } }),
      done: step.set({ ok: "true" }),
    },
    edges: [
      ["hook", "done"],
      ["raw", "done"],
    ],
  });
  const body = flow.toManifest("flow").body as {
    output?: unknown;
    nodes: Record<string, { trigger?: { body?: unknown } }>;
  };

  test("the output and the webhook's body are written as JSON Schema", () => {
    expect(body.output).toMatchObject({
      type: "object",
      properties: { done: { type: "object", properties: { ok: { type: "boolean" } } } },
    });
    expect(body.nodes.hook?.trigger?.body).toMatchObject({
      type: "object",
      properties: { sku: { type: "string" } },
      required: ["sku"],
    });
    expect(body.nodes.raw?.trigger?.body).toEqual({ type: "object" });
  });

  test("a flow without them says nothing of them", () => {
    const plain = defineFlow({
      path: "orders/plain",
      nodes: { hook: trigger.webhook() },
      edges: [],
    }).toManifest("flow").body as Record<string, unknown>;
    expect("output" in plain).toBe(false);
  });
});
