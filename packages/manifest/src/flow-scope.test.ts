import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { parse } from "yaml";
import { type FlowBody, type FlowNode, flowExpressions } from "./flow.js";
import {
  contractsFromManifests,
  type FlowScope,
  RESERVED_STEP_NAMES,
  type ScopeType,
  schemaToScopeType,
  scopeAt,
  scopeAtPath,
  startsReaching,
} from "./flow-scope.js";

const field = (type: ScopeType | undefined, ...names: string[]) => {
  let current = type;
  for (const name of names) {
    if (current?.kind !== "object") throw new Error(`not an object at ${name}`);
    const found = current.fields[name];
    if (!found) throw new Error(`no field ${name}`);
    if (name === names[names.length - 1]) return found;
    current = found.type;
  }
  throw new Error("no names");
};
const trigger = (scope: FlowScope) => scope.roots.trigger?.type;
const steps = (scope: FlowScope) => scope.roots.steps?.type;

describe("schemaToScopeType", () => {
  test("scalars: integer and number are both double", () => {
    expect(schemaToScopeType({ type: "integer" })).toEqual({ kind: "double" });
    expect(schemaToScopeType({ type: "number" })).toEqual({ kind: "double" });
    expect(schemaToScopeType({ type: "string" })).toEqual({ kind: "string" });
    expect(schemaToScopeType({ type: "boolean" })).toEqual({ kind: "bool" });
    expect(schemaToScopeType({ enum: ["a", "b"] })).toEqual({
      kind: "string",
      enum: ["a", "b"],
    });
  });

  test("a text with x-row-of is the row id of that table", () => {
    expect(schemaToScopeType({ type: "string", "x-row-of": "inventory" })).toEqual({
      kind: "string",
      rowOf: "inventory",
    });
    expect(
      schemaToScopeType({ type: "array", items: { type: "string", "x-row-of": "inventory" } }),
    ).toEqual({ kind: "list", item: { kind: "string", rowOf: "inventory" } });
    // Empty, or not text: not a table.
    expect(schemaToScopeType({ type: "string", "x-row-of": "" })).toEqual({ kind: "string" });
  });

  test("nullable, unions and what cannot be drawn are any, and nothing throws", () => {
    const any = { kind: "any" };
    expect(schemaToScopeType({ type: ["string", "null"] })).toEqual(any);
    expect(schemaToScopeType({ anyOf: [{ type: "string" }, { type: "number" }] })).toEqual(any);
    expect(schemaToScopeType({ oneOf: [] })).toEqual(any);
    expect(schemaToScopeType({})).toEqual(any);
    expect(schemaToScopeType(undefined)).toEqual(any);
    expect(schemaToScopeType({ $ref: "https://elsewhere/x.json" })).toEqual(any);
    expect(schemaToScopeType({ type: "weird" })).toEqual(any);
  });

  test("objects: required gives optionality, properties alone is closed", () => {
    const type = schemaToScopeType({
      type: "object",
      properties: {
        a: { type: "string", description: "An a", examples: ["x"] },
        b: { type: "integer" },
      },
      required: ["a"],
    });
    expect(type).toMatchObject({ kind: "object", open: false });
    expect(field(type, "a")).toMatchObject({ optional: false, description: "An a", sample: "x" });
    expect(field(type, "b")).toMatchObject({ optional: true, type: { kind: "double" } });
  });

  test("objects: additionalProperties decides open, and none with no properties is open", () => {
    expect(schemaToScopeType({ type: "object", additionalProperties: false })).toEqual({
      kind: "object",
      fields: {},
      open: false,
    });
    expect(schemaToScopeType({ type: "object" })).toMatchObject({ open: { kind: "any" } });
    expect(
      schemaToScopeType({ type: "object", properties: { a: {} }, additionalProperties: true }),
    ).toMatchObject({ open: { kind: "any" } });
    expect(
      schemaToScopeType({ type: "object", additionalProperties: { type: "string" } }),
    ).toMatchObject({ open: { kind: "string" } });
  });

  test("a list of objects, and a local $ref", () => {
    const type = schemaToScopeType({
      type: "array",
      items: { $ref: "#/$defs/Line" },
      $defs: {
        Line: { type: "object", properties: { sku: { type: "string" } }, required: ["sku"] },
      },
    });
    expect(type).toMatchObject({ kind: "list", item: { kind: "object" } });
    if (type.kind === "list") expect(field(type.item, "sku").type).toEqual({ kind: "string" });
  });

  test("a recursive $ref stops", () => {
    const type = schemaToScopeType({
      $ref: "#/$defs/Node",
      $defs: { Node: { type: "object", properties: { next: { $ref: "#/$defs/Node" } } } },
    });
    expect(type.kind).toBe("object");
  });
});

const set = (): FlowNode => ({ type: "set", values: { x: "1" } });
const manual = (...fields: string[]): FlowNode => ({
  type: "trigger",
  trigger: {
    type: "manual",
    input: {
      type: "object",
      properties: Object.fromEntries(fields.map((name) => [name, { type: "string" }])),
      required: fields,
    },
  },
});
const script = (path: string): FlowNode => ({ type: "script", script: path });
const contracts = {
  scriptOutput: (path: string) =>
    path === "a/typed"
      ? { type: "object", properties: { n: { type: "integer" } }, required: ["n"] }
      : undefined,
};

describe("starts", () => {
  const body: FlowBody = {
    nodes: {
      one: manual("sku", "both"),
      two: manual("both"),
      last: set(),
    },
    edges: [
      { from: "one", to: "last" },
      { from: "two", to: "last" },
    ],
  };

  test("a field only some starts send is optional, and from names them", () => {
    const scope = scopeAt(body, "last", "values/x");
    expect(field(trigger(scope), "sku")).toMatchObject({ optional: true, from: ["one"] });
    expect(field(trigger(scope), "both")).toMatchObject({ optional: false, from: ["one", "two"] });
    expect(startsReaching(body, "last")).toEqual(["one", "two"]);
  });

  test("starts that disagree on a type make the field optional and untyped", () => {
    const disagree: FlowBody = {
      ...body,
      nodes: {
        ...body.nodes,
        two: {
          type: "trigger",
          trigger: {
            type: "manual",
            input: { type: "object", properties: { both: { type: "number" } }, required: ["both"] },
          },
        },
      },
    };
    expect(field(trigger(scopeAt(disagree, "last", "values/x")), "both")).toMatchObject({
      optional: true,
      type: { kind: "any" },
    });
  });

  test("a start that declares nothing makes the others' fields optional", () => {
    const loose: FlowBody = {
      ...body,
      nodes: { ...body.nodes, two: { type: "trigger", trigger: { type: "manual" } } },
    };
    const scope = scopeAt(loose, "last", "values/x");
    expect(field(trigger(scope), "sku").optional).toBe(true);
    expect(trigger(scope)).toMatchObject({ open: { kind: "any" } });
  });

  test("a text's values are those of every start, and only when each start lists them", () => {
    const withValues = (values?: string[]): FlowNode => ({
      type: "trigger",
      trigger: {
        type: "manual",
        input: {
          type: "object",
          properties: { clinic: { type: "string", ...(values ? { enum: values } : {}) } },
          required: ["clinic"],
        },
      },
    });
    const two = (a?: string[], b?: string[]): FlowBody => ({
      nodes: { one: withValues(a), two: withValues(b), last: set() },
      edges: [
        { from: "one", to: "last" },
        { from: "two", to: "last" },
      ],
    });
    const clinic = (body: FlowBody) => field(trigger(scopeAt(body, "last", "values/x")), "clinic");
    expect(clinic(two(["northside", "riverside"], ["riverside", "hilltop"]))).toMatchObject({
      optional: false,
      type: { kind: "string", enum: ["northside", "riverside", "hilltop"] },
    });
    // A start that takes free text may send anything, so the values are not known.
    expect(clinic(two(["northside"], undefined))).toMatchObject({
      optional: false,
      type: { kind: "string" },
    });
    expect(clinic(two(undefined, ["northside"])).type).toEqual({ kind: "string" });
  });

  test("a field that is a row of a table is typed as that table's row id, and two starts agree on it", () => {
    const rowOf = (table?: string): FlowNode => ({
      type: "trigger",
      trigger: {
        type: "manual",
        input: {
          type: "object",
          properties: { line: { type: "string", ...(table ? { "x-row-of": table } : {}) } },
          required: ["line"],
        },
      },
    });
    const two = (a?: string, b?: string): FlowBody => ({
      nodes: { one: rowOf(a), two: rowOf(b), last: set() },
      edges: [
        { from: "one", to: "last" },
        { from: "two", to: "last" },
      ],
    });
    const line = (body: FlowBody) => field(trigger(scopeAt(body, "last", "values/x")), "line");
    expect(line(two("inventory", "inventory"))).toMatchObject({
      optional: false,
      type: { kind: "string", rowOf: "inventory" },
    });
    // Text from one start and a row id from the other is text, sent by both.
    expect(line(two("inventory", undefined))).toMatchObject({
      optional: false,
      type: { kind: "string" },
    });
    expect(line(two("inventory", undefined)).type).not.toHaveProperty("rowOf");
  });

  test("a single start gives its own type", () => {
    const only: FlowBody = {
      nodes: { s: manual("a"), n: set() },
      edges: [{ from: "s", to: "n" }],
    };
    const t = trigger(scopeAt(only, "n", "values/x"));
    expect(field(t, "a")).toMatchObject({ optional: false });
    expect(field(t, "a").from).toBeUndefined();
  });
});

describe("steps", () => {
  const diamond: FlowBody = {
    nodes: {
      s: manual("a"),
      first: script("a/typed"),
      route: { type: "branch", cases: [{ name: "big", when: "true" }] },
      left: script("a/untyped"),
      right: script("a/untyped"),
      join: { type: "join" },
      after: set(),
    },
    edges: [
      { from: "s", to: "first" },
      { from: "first", to: "route" },
      { from: "route", to: "left", output: "big" },
      { from: "route", to: "right", output: "otherwise" },
      { from: "left", to: "join" },
      { from: "right", to: "join" },
      { from: "join", to: "after" },
    ],
  };

  test("a step that dominates is certain, typed from its contract", () => {
    const scope = scopeAt(diamond, "after", "values/x", contracts);
    expect(field(steps(scope), "first")).toMatchObject({ optional: false });
    expect(field(steps(scope), "first", "output").type).toMatchObject({ kind: "object" });
    expect(scope.roots.first).toMatchObject({ presence: "certain" });
    expect(field(scope.roots.first?.type, "n").type).toEqual({ kind: "double" });
  });

  test("the join is certain, the step on one case is maybe after it", () => {
    const scope = scopeAt(diamond, "after", "values/x", contracts);
    expect(field(steps(scope), "join").optional).toBe(false);
    expect(field(steps(scope), "left").optional).toBe(true);
    expect(field(steps(scope), "right").optional).toBe(true);
    expect(scope.roots.left?.presence).toBe("maybe");
  });

  test("a step not upstream is absent, and so is the node itself", () => {
    const scope = scopeAt(diamond, "left", "input", contracts);
    expect(scope.absent).toEqual(expect.arrayContaining(["right", "join", "after"]));
    expect(scope.absent).not.toContain("left");
    expect(scope.roots.right).toBeUndefined();
  });

  test("a step reached only by an error edge has error.message and no output", () => {
    const failing: FlowBody = {
      nodes: { s: manual(), risky: script("a/typed"), handler: set() },
      edges: [
        { from: "s", to: "risky" },
        { from: "risky", to: "handler", error: true },
      ],
    };
    const scope = scopeAt(failing, "handler", "values/x", contracts);
    const risky = field(steps(scope), "risky").type;
    expect(risky).toMatchObject({ kind: "object" });
    if (risky.kind !== "object") return;
    expect(risky.fields.error).toMatchObject({ optional: false });
    expect(field(risky, "error", "message").type).toEqual({ kind: "string" });
    expect(risky.fields.output).toBeUndefined();
    expect(scope.roots.risky).toBeUndefined();
  });

  test("by its result and its error edge both, each is optional", () => {
    const both: FlowBody = {
      nodes: { s: manual(), risky: script("a/typed"), a: set(), b: set(), end: set() },
      edges: [
        { from: "s", to: "risky" },
        { from: "risky", to: "a" },
        { from: "risky", to: "b", error: true },
        { from: "a", to: "end" },
        { from: "b", to: "end" },
      ],
    };
    const risky = field(steps(scopeAt(both, "end", "values/x", contracts)), "risky").type;
    if (risky.kind !== "object") throw new Error("object");
    expect(risky.fields.output?.optional).toBe(true);
    expect(risky.fields.error?.optional).toBe(true);
  });

  test("an edge named for an outcome is an ordinary edge", () => {
    const approval: FlowBody = {
      nodes: {
        s: manual(),
        ask: { type: "approval", title: "t" },
        no: set(),
      },
      edges: [
        { from: "s", to: "ask" },
        { from: "ask", to: "no", output: "refused" },
      ],
    };
    const ask = field(steps(scopeAt(approval, "no", "values/x")), "ask").type;
    if (ask.kind !== "object") throw new Error("object");
    expect(ask.fields.output?.optional).toBe(false);
    expect(ask.fields.error).toBeUndefined();
  });

  test("a step with no contract is any, in the long and the short form", () => {
    const scope = scopeAt(diamond, "after", "values/x", {});
    expect(field(steps(scope), "first", "output").type).toEqual({ kind: "any" });
    expect(scope.roots.first?.type).toEqual({ kind: "any" });
  });

  test("a step named like a root, or not an identifier, has no short path", () => {
    const odd: FlowBody = {
      nodes: { s: manual(), now: set(), "a-b": set(), end: set() },
      edges: [
        { from: "s", to: "now" },
        { from: "now", to: "a-b" },
        { from: "a-b", to: "end" },
      ],
    };
    const scope = scopeAt(odd, "end", "values/x");
    expect(scope.roots.now?.type).toEqual({ kind: "timestamp" });
    expect(scope.roots["a-b"]).toBeUndefined();
    expect(field(steps(scope), "a-b")).toBeDefined();
  });

  test("a cycle returns, and does not hang", () => {
    const cycle: FlowBody = {
      nodes: { s: manual(), a: set(), b: set() },
      edges: [
        { from: "s", to: "a" },
        { from: "a", to: "b" },
        { from: "b", to: "a" },
      ],
    };
    expect(() => scopeAt(cycle, "a", "values/x")).not.toThrow();
    expect(() => scopeAt(cycle, "b", "values/x")).not.toThrow();
    expect(startsReaching(cycle, "b")).toEqual(["s"]);
  });

  test("an orphan node and an unknown node return", () => {
    const orphan: FlowBody = { nodes: { o: set() }, edges: [] };
    expect(trigger(scopeAt(orphan, "o", "values/x"))).toEqual({ kind: "any" });
    expect(scopeAt(orphan, "missing", "x").roots).toEqual({});
  });
});

describe("which names each field sees", () => {
  const body: FlowBody = {
    nodes: {
      ev: { type: "trigger", trigger: { type: "event", event: "inventory/low", filter: "true" } },
      rows: { type: "script", script: "a/list" },
      each: { type: "foreach", items: "rows", flow: "a/child", input: "item" },
    },
    edges: [
      { from: "ev", to: "rows" },
      { from: "rows", to: "each" },
    ],
  };
  const listContracts = {
    scriptOutput: () => ({
      type: "array",
      items: { type: "object", properties: { sku: { type: "string" } }, required: ["sku"] },
    }),
    eventPayload: () => ({
      type: "object",
      properties: { line: { type: "string" } },
      required: ["line"],
    }),
  };

  test("an event filter has exactly event, tags exactly trigger", () => {
    const filter = scopeAt(body, "ev", "trigger/filter", listContracts);
    expect(Object.keys(filter.roots)).toEqual(["event"]);
    expect(field(filter.roots.event?.type, "payload", "line").type).toEqual({ kind: "string" });
    expect(field(filter.roots.event?.type, "name").type).toEqual({ kind: "string" });
    const tags = scopeAt(body, "ev", "trigger/tags/0", listContracts);
    expect(Object.keys(tags.roots)).toEqual(["trigger"]);
  });

  test("a foreach has item and index in input and flowFrom, not in items", () => {
    const items = scopeAt(body, "each", "items", listContracts);
    expect(items.roots.item).toBeUndefined();
    expect(items.roots.index).toBeUndefined();
    const input = scopeAt(body, "each", "input", listContracts);
    expect(field(input.roots.item?.type, "sku").type).toEqual({ kind: "string" });
    expect(input.roots.index?.type).toEqual({ kind: "double" });
    expect(scopeAt(body, "each", "flowFrom", listContracts).roots.item).toBeDefined();
  });

  test("item is any when the list cannot be read, and the caller may type it", () => {
    const input = scopeAt(body, "each", "input", {});
    expect(input.roots.item?.type).toEqual({ kind: "any" });
    const given = scopeAt(body, "each", "input", {}, { itemOf: () => ({ kind: "string" }) });
    expect(given.roots.item?.type).toEqual({ kind: "string" });
  });

  test("every other step field has trigger, steps and now", () => {
    const scope = scopeAt(body, "rows", "input", listContracts);
    expect(Object.keys(scope.roots).sort()).toEqual(["ev", "now", "steps", "trigger"]);
  });
});

describe("Fernhill's inventory/reorder", () => {
  const body = parse(
    readFileSync(
      new URL("../../../examples/fernhill/platform/inventory/reorder.flow.yaml", import.meta.url),
      "utf8",
    ),
  ).body as FlowBody;
  const manifests = [
    {
      kind: "script",
      path: "inventory/quote",
      body: {
        output: {
          type: "object",
          properties: {
            unit_price: { type: "number" },
            total: { type: "number" },
            amount: { type: "string" },
            needs_approval: { type: "boolean" },
            lead_days: { type: "integer" },
          },
          required: ["unit_price", "total", "amount", "needs_approval", "lead_days"],
        },
      },
    },
    {
      kind: "event",
      path: "inventory/low",
      body: {
        payload: {
          type: "object",
          properties: Object.fromEntries(
            ["line", "clinic", "sku", "item", "on_hand", "quantity"].map((name) => [
              name,
              { type: name === "on_hand" || name === "quantity" ? "number" : "string" },
            ]),
          ),
          required: ["line", "clinic", "sku", "item", "on_hand", "quantity"],
        },
      },
    },
  ];

  test("place's input: both starts send the trigger's fields, quote is certain, approve is maybe", () => {
    const scope = scopeAt(body, "place", "input", contractsFromManifests(manifests));
    for (const name of ["line", "clinic", "sku", "item", "on_hand", "quantity"]) {
      expect(field(trigger(scope), name)).toMatchObject({
        optional: false,
        from: ["low", "by_hand"],
      });
    }
    expect(field(steps(scope), "quote").optional).toBe(false);
    const output = field(steps(scope), "quote", "output").type;
    for (const name of ["unit_price", "total", "amount", "needs_approval", "lead_days"]) {
      expect(field(output, name)).toBeDefined();
    }
    expect(field(output, "amount").type).toEqual({ kind: "string" });
    expect(field(output, "lead_days").type).toEqual({ kind: "double" });
    expect(field(steps(scope), "approve").optional).toBe(true);
    expect(scope.roots.quote?.presence).toBe("certain");
    expect(scope.roots.approve?.presence).toBe("maybe");
  });

  test("trigger.clinic takes the three clinics, from both starts", () => {
    const low = parse(
      readFileSync(
        new URL("../../../examples/fernhill/platform/inventory/low.event.yaml", import.meta.url),
        "utf8",
      ),
    ).body;
    const scope = scopeAt(
      body,
      "place",
      "input",
      contractsFromManifests([{ kind: "event", path: "inventory/low", body: low }]),
    );
    expect(field(trigger(scope), "clinic").type).toEqual({
      kind: "string",
      enum: ["northside", "riverside", "hilltop"],
    });
  });

  test("without contracts nothing is typed", () => {
    const scope = scopeAt(body, "place", "input");
    expect(field(steps(scope), "quote", "output").type).toEqual({ kind: "any" });
  });
});

describe("contractsFromManifests", () => {
  test("a table node is typed by the table it names", () => {
    const context = contractsFromManifests([
      { kind: "table", path: "inventory/items", body: { columns: { name: { type: "text" } } } },
    ]);
    const typed = context.scriptOutput?.("core/table-read", {
      type: "script",
      script: "core/table-read",
      inputs: { table: '"inventory/items"' },
    });
    expect(typed).toMatchObject({ properties: { rows: { type: "array" } } });
    expect(
      context.scriptOutput?.("core/table-read", {
        type: "script",
        script: "core/table-read",
        inputs: { table: "trigger.table" },
      }),
    ).toBeUndefined();
  });
});

describe("RESERVED_STEP_NAMES", () => {
  test("holds the owner's six, CEL's words and its types", () => {
    for (const name of [
      "trigger",
      "now",
      "item",
      "index",
      "event",
      "steps",
      "in",
      "null",
      "list",
      "dyn",
    ]) {
      expect(RESERVED_STEP_NAMES).toContain(name);
    }
    expect(new Set(RESERVED_STEP_NAMES).size).toBe(RESERVED_STEP_NAMES.length);
  });
});

describe("every flow in examples/", () => {
  const found: string[] = [];
  const walk = (dir: URL) => {
    for (const name of readdirSync(dir)) {
      if (name === "node_modules") continue;
      const path = new URL(`${name}`, dir);
      if (statSync(path).isDirectory()) walk(new URL(`${name}/`, dir));
      else if (name.endsWith(".flow.yaml")) found.push(join(path.pathname));
    }
  };
  walk(new URL("../../../examples/", import.meta.url));

  test("there are some, and each gives a scope for every expression", () => {
    expect(found.length).toBeGreaterThan(0);
    for (const file of found) {
      const body = parse(readFileSync(file, "utf8")).body as FlowBody;
      for (const { path } of flowExpressions(body)) {
        expect(scopeAtPath(body, path), `${file} ${path}`).toBeDefined();
      }
    }
  });
});
