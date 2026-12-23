import { describe, expect, test } from "vitest";
import type { BundleManifest } from "./bundle.js";
import { bundleExpressions, checkBundleManifests } from "./bundle-check.js";
import { checkExpression } from "./flow-check.js";
import { scopeAt } from "./flow-scope.js";
import { checkFlowTypes, flowTypeProblemText } from "./flow-types.js";

const quote = (properties: Record<string, unknown>) => ({
  kind: "script",
  path: "inventory/quote",
  body: { output: { type: "object", properties, required: Object.keys(properties) } },
});
const untyped = { kind: "script", path: "inventory/quote", body: {} };
const flow = (nodes: Record<string, unknown>, edges: unknown[], path = "flows/f") => ({
  kind: "flow",
  path,
  body: { nodes, edges },
});
const place = (input: string) =>
  flow(
    {
      start: { type: "trigger", trigger: { type: "manual" } },
      quote: { type: "script", script: "inventory/quote", input: "trigger" },
      place: { type: "script", script: "inventory/place", input },
    },
    [
      { from: "start", to: "quote" },
      { from: "quote", to: "place" },
    ],
  );
const branch = (when: string) =>
  flow(
    {
      start: { type: "trigger", trigger: { type: "manual" } },
      pick: { type: "branch", cases: [{ name: "a", when }] },
      x: { type: "set", values: { n: "1" } },
    },
    [
      { from: "start", to: "pick" },
      { from: "pick", to: "x", output: "a" },
    ],
  );

describe("checkFlowTypes", () => {
  test("a key the step does not return is an error that names the flow, the field and what exists", () => {
    const found = checkFlowTypes([
      quote({ amount: { type: "string" } }),
      place("steps.quote.output.total"),
    ]);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({
      flow: "flows/f",
      path: "/body/nodes/place/input",
      field: "input",
    });
    expect(found[0]?.message).toMatch(/total/);
    expect(found[0]?.message).toMatch(/amount/);
    expect(found[0]?.message).toMatch(/\(at \d+-\d+\)$/);
    expect(flowTypeProblemText(found[0] as never)).toMatch(
      /^flows\/f \(flow\): \/body\/nodes\/place\/input /,
    );
  });

  test("the same flow with the key restored has none", () => {
    expect(
      checkFlowTypes([quote({ total: { type: "number" } }), place("steps.quote.output.total")]),
    ).toEqual([]);
  });

  test("a schedule start gives scheduled_for, and a misspelt field of it is an error", () => {
    const nightly = (value: string) =>
      flow(
        {
          nightly: { type: "trigger", trigger: { type: "schedule", cron: "0 2 * * *" } },
          report: { type: "set", values: { day: value } },
        },
        [{ from: "nightly", to: "report" }],
      );
    expect(checkFlowTypes([nightly("trigger.scheduled_for")])).toEqual([]);
    expect(checkFlowTypes([nightly("timestamp(trigger.scheduled_for) - duration('24h')")])).toEqual(
      [],
    );
    const typo = checkFlowTypes([nightly("trigger.scheduledfor")]);
    expect(typo).toHaveLength(1);
    expect(typo[0]?.message).toMatch(/scheduled_for/);
  });

  test("an untyped script is never refused", () => {
    expect(checkFlowTypes([untyped, place("steps.quote.output.anything.deep")])).toEqual([]);
  });

  test("a branch's when must be true or false", () => {
    expect(checkFlowTypes([untyped, branch('"yes"')])).toHaveLength(1);
    expect(checkFlowTypes([untyped, branch("true")])).toEqual([]);
  });

  test("what ran on the parallel ways into a join is certain after it; a script that lists no properties is untyped", () => {
    const parallel = flow(
      {
        start: { type: "trigger", trigger: { type: "manual" } },
        left: { type: "script", script: "inventory/quote", input: "{}" },
        right: { type: "script", script: "inventory/quote", input: "{}" },
        both: { type: "join" },
        total: { type: "set", values: { sum: "steps.left.output.n + steps.right.output.n" } },
      },
      [
        { from: "start", to: "left" },
        { from: "start", to: "right" },
        { from: "left", to: "both" },
        { from: "right", to: "both" },
        { from: "both", to: "total" },
      ],
    );
    expect(checkFlowTypes([quote({}), parallel])).toEqual([]);
  });

  test("a step that only maybe ran is a warning, never a refusal", () => {
    const body = {
      nodes: {
        start: { type: "trigger", trigger: { type: "manual" } },
        size: { type: "branch", cases: [{ name: "large", when: "true" }] },
        large_path: { type: "set", values: { kind: "'large'" } },
        small_path: { type: "set", values: { kind: "'small'" } },
        together: { type: "join" },
        done: {
          type: "set",
          values: {
            kind: "has(steps.large_path) ? steps.large_path.output.kind : steps.small_path.output.kind",
          },
        },
      },
      edges: [
        { from: "start", to: "size" },
        { from: "size", to: "large_path", output: "large" },
        { from: "size", to: "small_path", output: "otherwise" },
        { from: "large_path", to: "together" },
        { from: "small_path", to: "together" },
        { from: "together", to: "done" },
      ],
    };
    expect(checkFlowTypes([flow(body.nodes, body.edges)])).toEqual([]);
    const scope = scopeAt(body as never, "done", "values/kind");
    const found = checkExpression(body.nodes.done.values.kind, scope).diagnostics;
    expect(found.map((one) => one.severity)).toEqual(["warning"]);
  });

  test("an unguarded read of an optional field of a step is a warning, a key never there is an error", () => {
    const optional = quote({ amount: { type: "string" } });
    optional.body.output.required = [];
    expect(checkFlowTypes([optional, place("steps.quote.output.amount")])).toEqual([]);
    expect(checkFlowTypes([optional, place("steps.quote.output.nope")])).toHaveLength(1);
  });

  const takes = (input: unknown) => ({
    kind: "script",
    path: "inventory/place",
    body: { input, output: { type: "object" } },
  });
  const placing = (inputs: Record<string, string>) =>
    flow(
      {
        start: { type: "trigger", trigger: { type: "manual" } },
        quote: { type: "script", script: "inventory/quote", input: "trigger" },
        place: { type: "script", script: "inventory/place", inputs },
      },
      [
        { from: "start", to: "quote" },
        { from: "quote", to: "place" },
      ],
    );
  const taking = takes({
    type: "object",
    properties: { total: { type: "number" }, sku: { type: "string" } },
    required: ["total", "sku"],
  });

  test("a script input whose type cannot fit is refused, and one that fits is not", () => {
    const quoted = quote({ total: { type: "number" } });
    const bad = checkFlowTypes([quoted, taking, placing({ total: "'abc'", sku: "'a'" })]);
    expect(bad).toHaveLength(1);
    expect(bad[0]?.path).toBe("/body/nodes/place/inputs/total");
    expect(bad[0]?.message).toContain("must give a number");
    expect(checkFlowTypes([quoted, taking, placing({ total: "quote.total", sku: "'a'" })])).toEqual(
      [],
    );
    expect(checkFlowTypes([quoted, taking, placing({ total: "5", sku: "'a'" })])).toEqual([]);
  });

  test("an untyped or any input never refuses", () => {
    const loose = takes({
      type: "object",
      properties: { total: {}, sku: { type: ["string", "null"] } },
    });
    expect(checkFlowTypes([quote({}), loose, placing({ total: "'abc'", sku: "5" })])).toEqual([]);
    expect(checkFlowTypes([quote({}), takes({}), placing({ total: "'abc'" })])).toEqual([]);
  });

  test("a whole input written as a map: a required key missing is refused, an extra key is a warning", () => {
    const whole = (input: string) =>
      flow(
        {
          start: { type: "trigger", trigger: { type: "manual" } },
          place: { type: "script", script: "inventory/place", input },
        },
        [{ from: "start", to: "place" }],
      );
    const missing = checkFlowTypes([taking, whole("{'sku': 'a'}")]);
    expect(missing).toHaveLength(1);
    expect(missing[0]?.message).toContain('"total" is required');
    expect(checkFlowTypes([taking, whole("{'sku': 'a', 'total': 1, 'other': 2}")])).toEqual([]);
    expect(checkFlowTypes([taking, whole("trigger")])).toEqual([]);
    const wrong = checkFlowTypes([taking, whole("{'sku': 'a', 'total': 'abc'}")]);
    expect(wrong).toHaveLength(1);
    expect(wrong[0]?.message).toContain('"total" must be a number');
    expect(checkFlowTypes([taking, whole("{'sku': 'a', 'total': trigger.n}")])).toEqual([]);
  });

  test("a read of a field a typed start never sends is refused, naming the step and the starts", () => {
    const byStart = flow(
      {
        low: {
          type: "trigger",
          trigger: {
            type: "manual",
            input: { type: "object", properties: { line: { type: "string" } }, required: ["line"] },
          },
        },
        by_hand: {
          type: "trigger",
          trigger: {
            type: "manual",
            input: { type: "object", properties: { sku: { type: "string" } }, required: ["sku"] },
          },
        },
        place: { type: "set", values: { l: "trigger.line" } },
      },
      [
        { from: "low", to: "place" },
        { from: "by_hand", to: "place" },
      ],
    );
    const found = checkFlowTypes([byStart]);
    expect(found).toHaveLength(1);
    expect(found[0]?.path).toBe("/body/nodes/place/values/l");
    expect(found[0]?.message).toContain('by_hand does not send "line": only low does');
  });

  test("a sub-flow's input map is read against the child's manual input, as a script's is", () => {
    const child = flow(
      {
        start: {
          type: "trigger",
          trigger: {
            type: "manual",
            input: {
              type: "object",
              properties: { sku: { type: "string" }, quantity: { type: "integer" } },
              required: ["sku", "quantity"],
            },
          },
        },
      },
      [],
      "flows/child",
    );
    const parent = (kind: string, input: string) =>
      flow(
        {
          start: { type: "trigger", trigger: { type: "manual" } },
          call:
            kind === "subflow"
              ? { type: "subflow", flow: "flows/child", input }
              : { type: "foreach", items: "[1]", flow: "flows/child", input },
        },
        [{ from: "start", to: "call" }],
      );
    for (const kind of ["subflow", "foreach"]) {
      const bad = checkFlowTypes([child, parent(kind, "{'sku': 'a'}")]);
      expect(bad).toHaveLength(1);
      expect(bad[0]?.path).toBe("/body/nodes/call/input");
      expect(bad[0]?.message).toContain('"quantity" is required');
      expect(checkFlowTypes([child, parent(kind, "{'sku': 'a', 'quantity': 2}")])).toEqual([]);
      expect(checkFlowTypes([child, parent(kind, "dyn({'sku': 'a'})")])).toEqual([]);
    }
  });

  test("only limits the flows checked", () => {
    const manifests = [
      quote({ amount: { type: "string" } }),
      place("steps.quote.output.total"),
      { ...place("steps.quote.output.nope"), path: "flows/g" },
    ];
    expect(checkFlowTypes(manifests)).toHaveLength(2);
    expect(checkFlowTypes(manifests, { only: new Set(["flows/g"]) })).toHaveLength(1);
  });

  test("a flow of 200 steps with long expressions checks in well under a second", () => {
    const nodes: Record<string, unknown> = {
      start: { type: "trigger", trigger: { type: "manual" } },
    };
    const edges: unknown[] = [];
    const long = Array.from({ length: 40 }, (_, i) => `'a${i}'`).join(" + ");
    let previous = "start";
    for (let i = 0; i < 199; i++) {
      nodes[`s${i}`] = { type: "set", values: { v: long } };
      edges.push({ from: previous, to: `s${i}` });
      previous = `s${i}`;
    }
    const began = performance.now();
    checkFlowTypes([flow(nodes, edges)]);
    expect(performance.now() - began).toBeLessThan(1000);
  });
});

describe("a flow with a value of the wrong kind", () => {
  const event = { type: "event", event: "sale" };
  /** Each field that holds an expression, or a list or a map of them: the step, and where it is. */
  const fields: [string, (value: unknown) => Record<string, unknown>][] = [
    ["trigger/filter", (filter) => ({ type: "trigger", trigger: { ...event, filter } })],
    ["trigger/tags", (tags) => ({ type: "trigger", trigger: { ...event, tags } })],
    ["trigger/tags/0", (tag) => ({ type: "trigger", trigger: { ...event, tags: [tag] } })],
    ["input", (input) => ({ type: "script", script: "work", input })],
    ["inputs", (inputs) => ({ type: "script", script: "work", inputs })],
    ["inputs/a", (a) => ({ type: "script", script: "work", inputs: { a } })],
    ["flowFrom", (flowFrom) => ({ type: "subflow", flowFrom, allow: ["child"] })],
    ["input", (input) => ({ type: "subflow", flow: "child", input })],
    ["values", (values) => ({ type: "set", values })],
    ["values/a", (a) => ({ type: "set", values: { a } })],
    ["cases", (cases) => ({ type: "branch", cases })],
    ["cases/0", (one) => ({ type: "branch", cases: [one] })],
    ["cases/0/when", (when) => ({ type: "branch", cases: [{ name: "a", when }] })],
    ["items", (items) => ({ type: "foreach", items, script: "work" })],
    ["input", (input) => ({ type: "foreach", items: "[1]", script: "work", input })],
    ["flowFrom", (flowFrom) => ({ type: "foreach", items: "[1]", flowFrom, allow: ["child"] })],
    ["until", (until) => ({ type: "delay", until })],
    ["detail", (detail) => ({ type: "approval", title: "Ask", detail })],
    ["body", (body) => ({ type: "respond", body })],
    ["headers", (headers) => ({ type: "respond", headers })],
    ["headers/a", (a) => ({ type: "respond", headers: { a } })],
    ["message", (message) => ({ type: "fail", message })],
    ["trigger", (trigger) => ({ type: "trigger", trigger })],
  ];
  const whole = (kind: string, path: string, body: Record<string, unknown>) =>
    ({ kind, schemaVersion: 1, path, ownership: "code", body }) as BundleManifest;
  const start = { type: "trigger", trigger: { type: "manual" } };
  const edges = [{ from: "start", to: "step" }];
  /** The bundle with the step, and a flow that runs that flow and reads what it gives. */
  const bundle = (nodes: unknown, drawn: unknown = edges) => [
    whole("flow", "child", { nodes, edges: drawn } as Record<string, unknown>),
    whole("flow", "parent", {
      nodes: {
        start,
        run: { type: "subflow", flow: "child", input: "trigger" },
        step: { type: "set", values: { a: "steps.run.output" } },
      },
      edges: [
        { from: "start", to: "run" },
        { from: "run", to: "step" },
      ],
    }),
  ];
  const said = (manifests: BundleManifest[]) => {
    // What `volvel build` and an upload run, one after the other.
    const problems = checkBundleManifests(manifests);
    bundleExpressions(manifests);
    checkFlowTypes(manifests);
    return problems;
  };

  test.each(fields)(
    "is named by its flow, step and field, and breaks no check: %s",
    (field, step) => {
      for (const value of [5, true, null, [], [5], {}, { a: 5 }, "text"]) {
        const node = step(value);
        const problems = said(bundle({ start, step: node }));
        const last = field.split("/").pop() as string;
        const isMap = ["inputs", "values", "headers"].includes(last);
        const isList = ["tags", "cases"].includes(last);
        const taken = isMap
          ? JSON.stringify(value) === "{}"
          : isList
            ? JSON.stringify(value) === "[]"
            : typeof value === "string" && !["cases/0", "trigger"].includes(field);
        if (taken) continue;
        expect(problems.join("\n"), JSON.stringify(node)).toContain(
          `child (flow): /body/nodes/step/${field}`,
        );
      }
    },
  );

  test("breaks no check when it is the steps or the edges themselves", () => {
    for (const value of [5, null, [5], { a: 5 }, "text"]) {
      expect(said(bundle(value)).join("\n")).toContain("child (flow): /body/nodes");
      expect(said(bundle({ start }, value)).join("\n")).toContain("child (flow): /body/edges");
      expect(said(bundle({ start, step: value })).join("\n")).toContain(
        "child (flow): /body/nodes/step",
      );
    }
  });
});
