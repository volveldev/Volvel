import { describe, expect, test } from "vitest";
import { defineFlow, rowOf, step, trigger, z } from "./index.js";

describe("a flow's options", () => {
  const flow = defineFlow({
    path: "orders/reorder",
    nodes: {
      start: trigger.manual({
        input: z.object({ sku: z.string(), quantity: z.number().int().positive() }),
      }),
      plain: trigger.manual(),
      each: step.foreach("trigger.items", { script: "orders/one", continueOnError: true }),
      ok: step.approval("Approve the order", {
        approvers: { groups: ["Practice managers"], roles: ["finance_lead"] },
      }),
    },
    edges: [
      ["start", "each"],
      ["plain", "each"],
      ["each", "ok"],
    ],
  });
  const nodes = (flow.toManifest("flow").body as { nodes: Record<string, Record<string, unknown>> })
    .nodes;

  test("a manual trigger carries the schema its input must match", () => {
    expect(nodes.start).toMatchObject({
      type: "trigger",
      trigger: {
        type: "manual",
        input: {
          type: "object",
          properties: { sku: { type: "string" }, quantity: { type: "integer" } },
          required: ["sku", "quantity"],
        },
      },
    });
    expect(nodes.plain).toEqual({ type: "trigger", trigger: { type: "manual" } });
  });

  test("a field that is a row of a table is written as x-row-of, alone or in a list", () => {
    const rows = defineFlow({
      path: "orders/rows",
      nodes: {
        start: trigger.manual({
          input: z.object({ line: rowOf("inventory"), lines: z.array(rowOf("inventory")) }),
        }),
      },
      edges: [],
    });
    const body = rows.toManifest("flow").body as {
      nodes: { start: { trigger: { input: { properties: Record<string, unknown> } } } };
    };
    expect(body.nodes.start.trigger.input.properties).toMatchObject({
      line: { type: "string", "x-row-of": "inventory" },
      lines: { type: "array", items: { type: "string", "x-row-of": "inventory" } },
    });
  });

  test("a script step and a For each carry their own retries and time limit", () => {
    const options = defineFlow({
      path: "orders/options",
      nodes: {
        start: trigger.manual(),
        call: step.script("core/http-request", {
          inputs: { url: "'/x'" },
          retries: { limit: 3 },
          timeoutSeconds: 120,
        }),
        each: step.foreach("trigger.items", {
          script: "orders/one",
          concurrency: 4,
          continueOnError: true,
          retries: { limit: 1, delaySeconds: 10, backoff: true },
          timeoutSeconds: 30,
        }),
        plain: step.script("orders/one"),
      },
      edges: [
        ["start", "call"],
        ["call", "each"],
        ["each", "plain"],
      ],
    });
    const body = options.toManifest("flow").body as {
      nodes: Record<string, Record<string, unknown>>;
    };
    expect(body.nodes.call).toEqual({
      type: "script",
      script: "core/http-request",
      inputs: { url: "'/x'" },
      retries: { limit: 3 },
      timeoutSeconds: 120,
    });
    expect(body.nodes.each).toMatchObject({
      retries: { limit: 1, delaySeconds: 10, backoff: true },
      timeoutSeconds: 30,
    });
    // Left out, nothing is written: the script's own hold.
    expect(body.nodes.plain).toEqual({ type: "script", script: "orders/one" });
  });

  test("a loop may carry on past a failed item, and an approval names who decides", () => {
    expect(nodes.each).toMatchObject({ type: "foreach", continueOnError: true });
    expect(nodes.ok).toMatchObject({
      type: "approval",
      approvers: { groups: ["Practice managers"], roles: ["finance_lead"] },
    });
  });
});

describe("a flow's direction and a wait", () => {
  test("a direction and a wait until a moment are written into the body", () => {
    const flow = defineFlow({
      path: "orders/wait",
      direction: "vertical",
      nodes: {
        start: trigger.manual(),
        short: step.delay(30),
        late: step.delay({ until: "trigger.when" }),
      },
      edges: [
        ["start", "short"],
        ["short", "late"],
      ],
    });
    const body = flow.toManifest("flow").body as Record<string, unknown>;
    expect(body.direction).toBe("vertical");
    expect(body.nodes).toMatchObject({
      short: { type: "delay", seconds: 30 },
      late: { type: "delay", until: "trigger.when" },
    });
    expect((body.nodes as Record<string, object>).late).not.toHaveProperty("seconds");
  });
});

describe("a flow's choice of flow, tags and layout", () => {
  const flow = defineFlow({
    path: "orders/route",
    nodes: {
      at: trigger.schedule("0 6 * * *", { tags: ["trigger.cron"] }),
      hook: trigger.webhook({ tags: ["trigger.body.kind"] }),
      ev: trigger.event("orders/placed", { tags: ["event.payload.id"] }),
      each: step.foreach("trigger.items", {
        flowFrom: "item.flow",
        allow: ["orders/a", defineFlow({ path: "orders/b", nodes: {}, edges: [] })],
      }),
      sub: step.subflow("orders/a"),
      choose: step.subflow({ flowFrom: "trigger.flow", allow: ["orders/a"], input: "trigger" }),
    },
    edges: [],
    layout: { at: { x: 0, y: 10 }, each: { x: 200, y: 10 } },
  });
  const body = flow.toManifest("flow").body as {
    nodes: Record<string, Record<string, unknown>>;
    layout?: unknown;
  };

  test("a flow is chosen by an expression from a list", () => {
    expect(body.nodes.each).toMatchObject({
      type: "foreach",
      flowFrom: "item.flow",
      allow: ["orders/a", "orders/b"],
    });
    expect(body.nodes.choose).toEqual({
      type: "subflow",
      flowFrom: "trigger.flow",
      allow: ["orders/a"],
      input: "trigger",
    });
    expect(body.nodes.sub).toEqual({ type: "subflow", flow: "orders/a" });
  });

  test("triggers carry tags", () => {
    expect((body.nodes.at?.trigger as { tags?: string[] } | undefined)?.tags).toEqual([
      "trigger.cron",
    ]);
    expect((body.nodes.hook?.trigger as { tags?: string[] } | undefined)?.tags).toEqual([
      "trigger.body.kind",
    ]);
    expect((body.nodes.ev?.trigger as { tags?: string[] } | undefined)?.tags).toEqual([
      "event.payload.id",
    ]);
  });

  test("positions are kept", () => {
    expect(body.layout).toEqual({ at: { x: 0, y: 10 }, each: { x: 200, y: 10 } });
  });
});

describe("an approval's outcomes", () => {
  test("an edge out of an approval names its outcome with `when`, and `error` stays for real failures", () => {
    const flow = defineFlow({
      path: "orders/decide",
      nodes: {
        start: trigger.manual(),
        ask: step.approval("Approve the order", { timeoutSeconds: 3600 }),
        yes: step.set({ a: "1" }),
        no: step.set({ a: "2" }),
        broken: step.fail("'The detail could not be worked out'"),
      },
      edges: [
        ["start", "ask"],
        ["ask", "yes", { when: "approved" }],
        ["ask", "no", { when: "refused" }],
        ["ask", "no", { when: "timed_out" }],
        ["ask", "broken", { error: true }],
      ],
    });
    expect((flow.toManifest("flow").body as { edges: object[] }).edges).toEqual([
      { from: "start", to: "ask" },
      { from: "ask", to: "yes", output: "approved" },
      { from: "ask", to: "no", output: "refused" },
      { from: "ask", to: "no", output: "timed_out" },
      { from: "ask", to: "broken", error: true },
    ]);
  });
});
