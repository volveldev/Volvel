import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { parse } from "yaml";
import { PLATFORM_EVENTS } from "./bundle-check.js";
import { columnValueSchema, columnValueType, tableRowSchema, tableTypes } from "./env-types.js";
import {
  checkFlow,
  type FlowBody,
  type FlowNode,
  type FlowTrigger,
  upgradeFlowBody,
} from "./flow.js";
import {
  APPROVAL_OUTPUT_SCHEMA,
  flowOutputSchema,
  type SchemaContext,
  startOutputSchema,
  stepOutputSchema,
  stepTable,
} from "./flow-schemas.js";
import { COLUMN_TYPES, flowKind } from "./kinds.js";
import { KindRegistry, validateJson } from "./registry.js";
import type { TableColumn } from "./table.js";

const valid = (schema: object, value: unknown) =>
  validateJson(schema, value, "", true).map((one) => `${one.path} ${one.message}`);

/**
 * One entry for each kind of step. A new kind makes this a compile error until it has one, as
 * `FLOW_STEPS` does for its words: a kind of step with no schema cannot be added unnoticed.
 */
const STEPS: Record<
  FlowNode["type"],
  { node: FlowNode; accepts: unknown[]; rejects: unknown[] } | { node: FlowNode; untyped: true }
> = {
  trigger: {
    node: { type: "trigger", trigger: { type: "schedule", cron: "* * * * *" } },
    accepts: [{ scheduled_for: "2026-11-30T02:00:00Z" }],
    rejects: [{ a: 1 }, {}],
  },
  script: { node: { type: "script", script: "a/b" }, untyped: true },
  set: {
    node: { type: "set", values: { total: "1 + 1", note: "'x'" } },
    accepts: [{ total: 2, note: "x" }],
    rejects: [{ total: 2 }, "no"],
  },
  branch: {
    node: { type: "branch", cases: [{ name: "large", when: "true" }] },
    accepts: [{ case: "large" }, { case: "otherwise" }],
    rejects: [{ case: "small" }, {}],
  },
  foreach: {
    node: { type: "foreach", items: "[1]", flow: "a/child" },
    accepts: [[], [{}, { x: 1 }]],
    rejects: [{}, "no"],
  },
  join: { node: { type: "join" }, accepts: [null], rejects: [{}] },
  delay: { node: { type: "delay", seconds: 5 }, accepts: [null], rejects: [0] },
  approval: {
    node: { type: "approval", title: "Approve" },
    accepts: [
      { outcome: "approved", approved: true, comment: null, decided_by: null },
      {
        outcome: "refused",
        approved: false,
        comment: "no",
        decided_by: { type: "member", id: "u1", name: "Ana" },
        via: "app",
      },
      { outcome: "timed_out", approved: false, comment: null, decided_by: null },
    ],
    rejects: [
      { outcome: "approved", approved: "yes", comment: null, decided_by: null },
      { outcome: "maybe", approved: true, comment: null, decided_by: null },
      { outcome: "approved", approved: true },
    ],
  },
  subflow: { node: { type: "subflow", flow: "a/child" }, untyped: true },
  respond: {
    node: { type: "respond" },
    accepts: [{ status: 200, answered: true }],
    rejects: [{ status: "200", answered: true }, { status: 200 }],
  },
  fail: { node: { type: "fail", message: "'x'" }, accepts: [null], rejects: [{}] },
};

describe("a step's output schema", () => {
  for (const [type, one] of Object.entries(STEPS)) {
    test(`${type}`, () => {
      const schema = stepOutputSchema(one.node);
      if ("untyped" in one) {
        // Untyped when nothing is declared: never a guess.
        expect(schema).toBeUndefined();
        return;
      }
      expect(schema).toBeDefined();
      for (const value of one.accepts) expect(valid(schema as object, value)).toEqual([]);
      for (const value of one.rejects) expect(valid(schema as object, value)).not.toEqual([]);
    });
  }

  test("branch names its cases and otherwise", () => {
    expect(stepOutputSchema(STEPS.branch.node)).toMatchObject({
      properties: { case: { enum: ["large", "otherwise"] } },
    });
  });

  test("approval carries its outcome and who decided, null when nobody did", () => {
    expect(APPROVAL_OUTPUT_SCHEMA).toMatchObject({
      properties: {
        outcome: { enum: ["approved", "refused", "timed_out"] },
        decided_by: { type: ["object", "null"], required: ["type", "id", "name"] },
      },
      required: ["outcome", "approved", "comment", "decided_by"],
    });
  });

  test("set without types gives each key, all required, untyped", () => {
    expect(stepOutputSchema(STEPS.set.node)).toEqual({
      type: "object",
      properties: { total: {}, note: {} },
      required: ["total", "note"],
    });
  });

  test("set takes the type of an expression when it is told it", () => {
    const schema = stepOutputSchema(STEPS.set.node, {
      expressionType: (expression) => (expression === "1 + 1" ? { type: "integer" } : undefined),
    });
    expect(schema).toMatchObject({ properties: { total: { type: "integer" }, note: {} } });
  });

  test("a script gives what its declaration says, and nothing when there is none", () => {
    const context: SchemaContext = {
      scriptOutput: (path) =>
        path === "inventory/quote"
          ? { type: "object", properties: { amount: { type: "string" } }, required: ["amount"] }
          : undefined,
    };
    const quote = stepOutputSchema({ type: "script", script: "inventory/quote" }, context);
    expect(quote).toMatchObject({ properties: { amount: { type: "string" } } });
    expect((quote as { properties: object }).properties).not.toHaveProperty("total");
    expect(stepOutputSchema({ type: "script", script: "other" }, context)).toBeUndefined();
  });
});

describe("foreach", () => {
  const context: SchemaContext = {
    scriptOutput: () => ({
      type: "object",
      properties: { n: { type: "integer" } },
      required: ["n"],
    }),
    flow: () => ({
      nodes: { a: { type: "set", values: { x: "1" } } },
      edges: [],
    }),
  };

  test("is a list of the item's output", () => {
    const schema = stepOutputSchema({ type: "foreach", items: "[1]", script: "a/b" }, context);
    expect(schema).toMatchObject({
      type: "array",
      items: { properties: { n: { type: "integer" } } },
    });
    expect(valid(schema as object, [{ n: 1 }])).toEqual([]);
    expect(valid(schema as object, [{ n: "x" }])).not.toEqual([]);
    expect(valid(schema as object, [{ error: { message: "m" } }])).not.toEqual([]);
  });

  test("with continueOnError an item may be an error", () => {
    const schema = stepOutputSchema(
      { type: "foreach", items: "[1]", script: "a/b", continueOnError: true },
      context,
    );
    expect(valid(schema as object, [{ n: 1 }, { error: { message: "m" } }])).toEqual([]);
    expect(valid(schema as object, [{ error: {} }])).not.toEqual([]);
  });

  test("is only a list when the item is untyped", () => {
    expect(stepOutputSchema({ type: "foreach", items: "[1]", script: "a/b" })).toEqual({
      type: "array",
    });
  });

  test("a flow's items are the flow's output", () => {
    const schema = stepOutputSchema({ type: "foreach", items: "[1]", flow: "a/child" }, context);
    expect(schema).toMatchObject({ items: { properties: { a: { properties: { x: {} } } } } });
  });
});

describe("subflow", () => {
  const child = (output?: Record<string, unknown>): FlowBody => ({
    nodes: {
      start: { type: "trigger", trigger: { type: "manual" } },
      first: { type: "set", values: { x: "1" } },
      last: { type: "set", values: { y: "2" } },
      wait: { type: "delay", seconds: 1 },
      boom: { type: "fail", message: "'x'" },
    },
    edges: [
      { from: "start", to: "first" },
      { from: "first", to: "last" },
      { from: "last", to: "wait" },
      { from: "last", to: "boom", error: true },
    ],
    ...(output ? { output } : {}),
  });
  const node: FlowNode = { type: "subflow", flow: "a/child" };

  test("without a declared output it is an object keyed by the last steps", () => {
    const schema = stepOutputSchema(node, { flow: () => child() });
    expect(schema).toEqual({ type: "object", properties: { wait: { type: "null" } } });
  });

  test("with a declared output it is that", () => {
    const declared = { type: "object", properties: { total: { type: "number" } } };
    expect(stepOutputSchema(node, { flow: () => child(declared) })).toBe(declared);
  });

  test("a flow chosen when it runs, or not found, is untyped", () => {
    expect(
      stepOutputSchema(
        { type: "subflow", flowFrom: "x", allow: ["a/child"] },
        { flow: () => child() },
      ),
    ).toBeUndefined();
    expect(stepOutputSchema(node, { flow: () => undefined })).toBeUndefined();
    expect(stepOutputSchema(node)).toBeUndefined();
  });

  test("the last steps are the ones the engine puts in the output", () => {
    expect(Object.keys((flowOutputSchema(child()) as { properties: object }).properties)).toEqual([
      "wait",
    ]);
  });
});

describe("a start's schema", () => {
  const give = (trigger: FlowTrigger) => startOutputSchema(trigger);

  test("manual is its input, or any object", () => {
    const input = { type: "object", properties: { a: { type: "string" } } };
    expect(give({ type: "manual", input })).toBe(input);
    expect(give({ type: "manual" })).toEqual({ type: "object" });
  });

  test("a schedule gives the time its run was due; one with a source, what the source finds", () => {
    const schema = give({ type: "schedule", cron: "* * * * *" }) as object;
    expect(valid(schema, { scheduled_for: "2026-11-30T02:00:00.000Z" })).toEqual([]);
    expect(valid(schema, {})).not.toEqual([]);
    expect(valid(schema, { scheduled_for: "2026-11-30T02:00:00Z", a: 1 })).not.toEqual([]);
    expect(give({ type: "schedule", cron: "* * * * *", source: "a/poll" })).toBeUndefined();
  });

  test("a webhook gives its declared body, or nothing", () => {
    const body = { type: "object", properties: { sku: { type: "string" } } };
    expect(give({ type: "webhook", body })).toBe(body);
    expect(give({ type: "webhook" })).toBeUndefined();
    expect(give({ type: "webhook", input: "body" })).toBeUndefined();
  });

  test("a webhook with input request gives the request, with the body declared in body", () => {
    const body = { type: "object", properties: { sku: { type: "string" } } };
    const schema = give({ type: "webhook", input: "request", body }) as {
      properties: Record<string, unknown>;
    };
    expect(schema.properties.body).toBe(body);
    expect(Object.keys(schema.properties)).toEqual([
      "method",
      "headers",
      "query",
      "body",
      "rawBody",
    ]);
    expect(
      valid(schema, {
        method: "POST",
        headers: { a: "b", c: ["d"] },
        query: {},
        body: { sku: "x" },
        rawBody: "{}",
      }),
    ).toEqual([]);
    const open = give({ type: "webhook", input: "request" }) as { properties: { body: unknown } };
    expect(open.properties.body).toEqual({});
  });

  test("a form gives one value for each field, by its type", () => {
    const schema = give({
      type: "form",
      title: "Visit",
      fields: [
        { name: "who", label: "Who", type: "text", required: true },
        { name: "mail", label: "Mail", type: "email" },
        { name: "note", label: "Note", type: "textarea" },
        { name: "age", label: "Age", type: "number" },
        { name: "day", label: "Day", type: "date" },
        { name: "kind", label: "Kind", type: "select", options: ["a", "b"] },
        { name: "agree", label: "Agree", type: "checkbox" },
      ],
    }) as { properties: Record<string, object>; required: string[] };
    expect(schema.required).toEqual(["who", "agree"]);
    expect(schema.properties.kind).toMatchObject({ enum: ["a", "b"] });
    expect(valid(schema, { who: "x", agree: false, age: 3, day: "2026-01-02", kind: "a" })).toEqual(
      [],
    );
    expect(valid(schema, { who: "x", agree: false, day: "tomorrow" })).not.toEqual([]);
    expect(valid(schema, { who: "x", agree: false, kind: "c" })).not.toEqual([]);
    expect(valid(schema, { who: "x" })).not.toEqual([]);
    // A field type the form does not know, as a manifest not yet checked may hold, is read as text.
    const odd = give({
      type: "form",
      title: "Visit",
      fields: [{ name: "who", label: "Who", type: "toString" as "text" }],
    }) as { properties: Record<string, object> };
    expect(odd.properties.who).toEqual({ type: "string", title: "Who" });
  });

  test("an event gives its payload: the platform's own, or the workspace's by the context", () => {
    const own = { type: "object", properties: { id: { type: "string" } } };
    expect(
      startOutputSchema({ type: "event", event: "inventory/low" }, { eventPayload: () => own }),
    ).toBe(own);
    expect(startOutputSchema({ type: "event", event: "inventory/low" })).toBeUndefined();
    expect(startOutputSchema({ type: "event", event: "platform/run-failed" })).toMatchObject({
      properties: { runId: { type: "string" }, error: { type: "string" } },
      required: ["runId", "script"],
    });
  });
});

describe("a platform event's schema", () => {
  test("is made from its fields, and refuses a payload that breaks it", () => {
    const failed = PLATFORM_EVENTS.find((one) => one.name === "platform/run-failed");
    const schema = failed?.schema as object;
    expect(valid(schema, { runId: "r", script: "a/b" })).toEqual([]);
    expect(valid(schema, { runId: "r", script: "a/b", error: "x" })).toEqual([]);
    expect(valid(schema, { runId: "r" })).not.toEqual([]);
    expect(valid(schema, { runId: 1, script: "a/b" })).not.toEqual([]);
    expect(valid(schema, { runId: "r", script: "a/b", extra: 1 })).not.toEqual([]);
  });

  test("every platform event has one, and its required fields are its fields that are not optional", () => {
    for (const event of PLATFORM_EVENTS) {
      const schema = event.schema as { required: string[]; properties: object };
      expect(Object.keys(schema.properties)).toEqual(event.payload.map((one) => one.name));
      expect(schema.required).toEqual(
        event.payload.filter((one) => !one.optional).map((one) => one.name),
      );
    }
  });
});

describe("a table's row schema", () => {
  const columns = Object.fromEntries(
    COLUMN_TYPES.map((type): [string, TableColumn] => [
      `c_${type}`,
      { type, ...(type === "enum" || type === "enum_list" ? { values: ["a", "b"] } : {}) },
    ]),
  );
  const sample: Record<string, unknown> = {
    text: "t",
    integer: 3,
    number: 1.5,
    boolean: true,
    timestamp: "2026-01-01T00:00:00Z",
    date: "2026-01-01",
    json: { a: [1] },
    uuid: "5f0c1c0e-5d1e-4a43-9a53-2f3b2f3a4b5c",
    reference: "5f0c1c0e-5d1e-4a43-9a53-2f3b2f3a4b5c",
    file: "f1",
    enum: "a",
    enum_list: ["a", "b"],
  };

  test("the samples cover every column type", () => {
    expect(Object.keys(sample).sort()).toEqual([...COLUMN_TYPES].sort());
  });

  for (const type of COLUMN_TYPES) {
    test(`${type}: the schema and the TypeScript type say the same`, () => {
      const column: TableColumn = {
        type,
        ...(type === "enum" || type === "enum_list" ? { values: ["a", "b"] } : {}),
      };
      const schema = columnValueSchema(column);
      expect(valid(schema, sample[type])).toEqual([]);
      // What the type is in TypeScript decides what is a wrong value.
      const ts = columnValueType(column);
      const wrong =
        ts === "unknown"
          ? undefined
          : ts.includes("number")
            ? "text"
            : ts === "boolean"
              ? "text"
              : 7;
      if (wrong !== undefined) expect(valid(schema, wrong)).not.toEqual([]);

      for (const required of [true, false]) {
        const one: Record<string, TableColumn> = { c: { ...column, required } };
        const row = tableRowSchema(one) as { properties: Record<string, object> };
        const mayBeNull = valid(row.properties.c as object, null).length === 0;
        // `tableTypes`' rule: a column that is not required may be null.
        const typeMayBeNull =
          tableTypes(one).row.includes("c: ") && /c\??: [^;]*\| null;/.test(tableTypes(one).row);
        expect(mayBeNull, `${type} required=${required}`).toBe(
          type === "json" ? true : typeMayBeNull,
        );
      }
    });
  }

  test("a row has the system columns and every column, with a value for each", () => {
    const schema = tableRowSchema(columns) as { required: string[] };
    expect(schema.required).toEqual(["id", "created_at", "updated_at", ...Object.keys(columns)]);
    const row = {
      id: "1",
      created_at: "x",
      updated_at: "x",
      ...Object.fromEntries(COLUMN_TYPES.map((type) => [`c_${type}`, sample[type]])),
    };
    expect(valid(schema, row)).toEqual([]);
    expect(valid(schema, { ...row, c_integer: "3" })).not.toEqual([]);
    expect(valid(schema, { ...row, c_integer: null })).toEqual([]);
  });
});

describe("a script step that names its table", () => {
  test("by a string literal in inputs", () => {
    expect(
      stepTable({
        type: "script",
        script: "core/table-read",
        inputs: { table: '"inventory/items"' },
      }),
    ).toBe("inventory/items");
    expect(
      stepTable({ type: "script", script: "core/table-read", inputs: { table: "trigger.table" } }),
    ).toBeUndefined();
    expect(stepTable({ type: "script", script: "core/table-read", input: "{}" })).toBeUndefined();
  });
});

describe("a flow's own schemas", () => {
  const body = (more: Record<string, unknown>): FlowBody => ({
    nodes: { start: { type: "trigger", trigger: { type: "manual" } } },
    edges: [],
    ...more,
  });
  const hook = (schema: unknown): FlowBody =>
    body({
      nodes: { start: { type: "trigger", trigger: { type: "webhook", body: schema } } },
    });

  test("one that is valid passes the registry and the check", () => {
    const flow = {
      ...hook({ type: "object", properties: { sku: { type: "string" } } }),
      output: { type: "object", properties: { start: {} } },
    };
    expect(checkFlow(flow)).toEqual([]);
    const registry = new KindRegistry().register(flowKind);
    const checked = registry.validateManifest({
      kind: "flow",
      schemaVersion: 1,
      path: "a/b",
      ownership: "code",
      body: flow,
    });
    expect(checked.ok).toBe(true);
  });

  test("an output that is not a JSON Schema is refused, with where it is", () => {
    const issues = checkFlow(body({ output: { type: "nonsense" } }));
    expect(issues).toHaveLength(1);
    expect(issues[0]?.path).toBe("/body/output");
    expect(issues[0]?.message).toContain("is not a JSON Schema");
  });

  test("a webhook body that is not a JSON Schema is refused, with where it is", () => {
    const issues = checkFlow(hook({ type: "nonsense" }));
    expect(issues.map((one) => one.path)).toEqual(["/body/nodes/start/trigger/body"]);
  });
});

describe("Fernhill's inventory/reorder", () => {
  const file = new URL(
    "../../../examples/fernhill/platform/inventory/reorder.flow.yaml",
    import.meta.url,
  );
  const body = parse(readFileSync(file, "utf8")).body as FlowBody;

  test("its quote step gives what the script it runs declares", () => {
    const schema = stepOutputSchema(body.nodes.quote as FlowNode, {
      scriptOutput: (path) =>
        path === "inventory/quote"
          ? {
              type: "object",
              properties: { amount: { type: "string" }, needs_approval: { type: "boolean" } },
              required: ["amount", "needs_approval"],
            }
          : undefined,
    }) as { properties: Record<string, unknown> };
    expect(schema.properties.amount).toEqual({ type: "string" });
    expect(schema.properties).not.toHaveProperty("total");
  });

  test("its steps all have a schema or are untyped, and its start is the event's", () => {
    expect(stepOutputSchema(body.nodes.route as FlowNode)).toMatchObject({
      properties: { case: { enum: ["large", "otherwise"] } },
    });
    expect(stepOutputSchema(body.nodes.approve as FlowNode)).toBe(APPROVAL_OUTPUT_SCHEMA);
    expect(stepOutputSchema(body.nodes.quote as FlowNode)).toBeUndefined();
    expect(checkFlow(body)).toEqual([]);
  });

  test("its approval leaves by approved, refused and timed_out, and is already upgraded", () => {
    const leaving = body.edges.filter((edge) => edge.from === "approve");
    expect(leaving).toEqual([
      { from: "approve", to: "place", output: "approved" },
      { from: "approve", to: "refused", output: "refused" },
      { from: "approve", to: "refused", output: "timed_out" },
    ]);
    expect(upgradeFlowBody(body)).toBe(body);
  });
});
