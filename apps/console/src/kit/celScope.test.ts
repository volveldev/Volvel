import { type FlowBody, type FlowScope, scopeAt } from "@volvel/manifest";
import { describe, expect, test } from "vitest";
import { type CelSource, celHover, celItems, celMarkers } from "../editor/celCompletion.ts";
import { chipsOf } from "./celChips.ts";
import {
  contextFromContracts,
  describeType,
  expectOf,
  pathParts,
  type SampleData,
  typedProblems,
  valueAtPath,
} from "./celScope.ts";
import type { FlowContracts } from "./flowContracts.ts";

/** A flow like Fernhill's reorder: a start, a script that quotes, a step after it, a foreach, a later step. */
const contracts = {
  scripts: [
    {
      path: "inventory/quote",
      description: "",
      input: {},
      output: {
        type: "object",
        properties: {
          amount: { type: "number", description: "What it costs" },
          supplier: { type: "string" },
          needs_approval: { type: "boolean" },
          lines: {
            type: "array",
            items: { type: "object", properties: { sku: { type: "string" } }, required: ["sku"] },
          },
        },
        required: ["amount", "supplier", "needs_approval", "lines"],
      },
      node: null,
      draft: false,
      deployed: true,
      uses: {},
    },
  ],
  coreNodes: [],
  events: [],
  flows: [],
  tables: [],
  groups: [],
  roles: [],
  connections: [],
  withheld: [],
} as unknown as FlowContracts;

const body: FlowBody = {
  nodes: {
    start: {
      type: "trigger",
      trigger: {
        type: "manual",
        input: {
          type: "object",
          properties: { sku: { type: "string" } },
          required: ["sku"],
        },
      },
    },
    quote: { type: "script", script: "inventory/quote" },
    each: { type: "foreach", items: "quote.lines", script: "inventory/quote" },
    later: { type: "script", script: "inventory/quote" },
    route: { type: "branch", cases: [{ name: "big", when: "quote.amount" }] },
  },
  edges: [
    { from: "start", to: "quote" },
    { from: "quote", to: "each" },
    { from: "quote", to: "route" },
    { from: "each", to: "later" },
  ],
} as unknown as FlowBody;
const context = contextFromContracts(contracts);
const scopeFor = (node: string, field: string): FlowScope => scopeAt(body, node, field, context);

const samples: SampleData = {
  trigger: { sku: "A-100" },
  steps: {
    quote: {
      amount: 1240.5,
      supplier: "Fernhill",
      needs_approval: false,
      lines: [{ sku: "A-100" }],
    },
  },
  from: "the last test run",
};

describe("completion", () => {
  const source: CelSource = { scope: scopeFor("later", "input"), samples };

  test("after quote. it lists what quote returns, with a type and a sample", () => {
    const items = celItems("quote.", 6, source).filter((one) => one.kind !== "function");
    expect(items.map((one) => one.label).sort()).toEqual(
      ["amount", "lines", "needs_approval", "supplier"].sort(),
    );
    const amount = items.find((one) => one.label === "amount");
    expect(amount?.detail).toBe("number");
    expect(amount?.documentation).toContain("What it costs");
    expect(amount?.documentation).toContain("sample: 1240.5");
    // The short path: the dot is replaced along with the word, never a long `steps…` path.
    expect(amount?.insertText).toBe(".amount");
    expect(amount?.range).toEqual({ start: 5, end: 6 });
  });

  test("a step with no sample says types only", () => {
    const items = celItems("quote.", 6, { scope: source.scope });
    expect(items.find((one) => one.label === "supplier")?.documentation).toContain(
      "types only, no sample yet",
    );
  });

  test("after == on a field that lists its values, the values come first, from that field", () => {
    const scope: CelSource = {
      scope: {
        roots: {
          trigger: {
            type: {
              kind: "object",
              fields: {
                clinic: {
                  type: { kind: "string", enum: ["northside", "riverside", "hilltop"] },
                  optional: false,
                },
              },
              open: false,
            },
            presence: "certain",
          },
        },
        absent: [],
      },
    };
    const text = "trigger.clinic == ";
    const items = celItems(text, text.length, scope);
    const values = items.filter((one) => one.kind === "value");
    expect(values.map((one) => one.label)).toEqual(["northside", "riverside", "hilltop"]);
    expect(values[0]).toMatchObject({
      detail: "a value of trigger.clinic",
      insertText: "'northside'",
      range: { start: 18, end: 18 },
    });
    expect(values[0]?.documentation).not.toContain("types only");
    const sorted = [...items].sort((a, b) => a.sortText.localeCompare(b.sortText));
    expect(sorted[0]?.kind).toBe("value");
    expect(celMarkers("trigger.clinic == 'eastside'", scope)).toEqual([
      {
        range: { start: 18, end: 28 },
        severity: "warning",
        message: 'clinic is one of northside, riverside or hilltop, so it is never "eastside"',
      },
    ]);
  });

  test("at the start, the names in reach: the start, the steps before, now; a later step is not offered", () => {
    const names = celItems("", 0, scopeFor("quote", "input") && source).map((one) => one.label);
    expect(names).toContain("trigger");
    expect(names).toContain("quote");
    expect(names).not.toContain("later");
    const before = celItems("", 0, { scope: scopeFor("quote", "input") }).map((one) => one.label);
    expect(before).not.toContain("quote");
    expect(before).not.toContain("later");
  });

  test("an event start's filter sees event, and neither trigger nor steps", () => {
    const events: FlowBody = {
      nodes: {
        on: { type: "trigger", trigger: { type: "event", event: "platform.thing" } },
      },
      edges: [],
    } as unknown as FlowBody;
    const scope = scopeAt(events, "on", "trigger/filter", {});
    const names = celItems("", 0, { scope }).map((one) => one.label);
    expect(names).toContain("event");
    expect(names).not.toContain("trigger");
    expect(names).not.toContain("steps");
    expect(
      celItems("event.", 6, { scope })
        .filter((one) => one.kind !== "function")
        .map((one) => one.label),
    ).toEqual(["name", "payload"]);
  });

  test("a foreach's input has item and index, with item typed from the list", () => {
    const scope = scopeFor("each", "input");
    const names = celItems("", 0, { scope }).map((one) => one.label);
    expect(names).toContain("item");
    expect(names).toContain("index");
    expect(
      celItems("item.", 5, { scope })
        .filter((one) => one.kind !== "function")
        .map((one) => one.label),
    ).toEqual(["sku"]);
  });
});

describe("markers", () => {
  const source: CelSource = { scope: scopeFor("later", "input"), samples };

  test("an unknown key is underlined where it is, and says what the step returns", () => {
    const [mark] = celMarkers("quote.price", source);
    expect(mark?.range).toEqual({ start: 6, end: 11 });
    expect(mark?.severity).toBe("error");
    expect(mark?.message).toMatch(/quote returns .*no "price"/);
    expect(mark?.message).toMatch(/amount/);
  });

  test("a step that runs later is marked not run yet", () => {
    const early = celMarkers("later.x", { scope: scopeFor("quote", "input") });
    expect(early[0]?.message).toMatch(/not run yet|has not run/i);
  });

  test("a case that cannot be a boolean is marked; a list field marks a number; untyped is never marked", () => {
    expect(celMarkers("quote.amount", source, { expect: "bool" })).toHaveLength(1);
    expect(celMarkers("quote.amount", source, { expect: "list" })).toHaveLength(1);
    expect(celMarkers("quote.lines", source, { expect: "list" })).toEqual([]);
    expect(celMarkers("trigger.anything.at_all", { scope: scopeFor("quote", "input") })).toEqual(
      celMarkers("trigger.anything.at_all", { scope: scopeFor("quote", "input") }),
    );
    expect(celMarkers("", source)).toEqual([]);
  });
});

describe("hover", () => {
  const source: CelSource = { scope: scopeFor("later", "input"), samples };
  test("over a field: its type and sample; over a function: signature and example", () => {
    const text = "quote.amount";
    const field = celHover(text, 8, source);
    expect(field?.markdown).toContain("number");
    expect(field?.markdown).toContain("1240.5");
    const call = celHover("size(quote.lines)", 2, source);
    expect(call?.markdown).toContain("size");
    expect(celHover("quote.price", 8, source)).toBeUndefined();
  });
});

describe("problems of a flow", () => {
  test("a typed mistake has the step and field, so the header counts it and the field can be focused", () => {
    const wrong = {
      ...body,
      nodes: {
        ...body.nodes,
        later: { type: "script", script: "inventory/quote", inputs: { x: "quote.price" } },
      },
    } as unknown as FlowBody;
    const found = typedProblems(wrong, context);
    expect(found).toContainEqual(expect.objectContaining({ node: "later", field: "input-x" }));
    // The branch's case gives a number where true or false is needed.
    expect(found).toContainEqual(expect.objectContaining({ node: "route", field: "when-0" }));
  });
  test("a For each's item is one entry of its list, and is offered only in what each item is handed (#156)", () => {
    const each = { scope: scopeFor("each", "input"), samples };
    expect(celItems("item.", 5, each).map((one) => one.label)).toContain("sku");
    const outside = celItems("it", 2, { scope: scopeFor("later", "input"), samples });
    expect(outside.map((one) => one.label)).not.toContain("item");
    expect(scopeFor("each", "items").roots.item).toBeUndefined();
  });
  test("what a flow that runs another flow hands it is checked against that flow's manual start (#156)", () => {
    const withChild = {
      ...contracts,
      flows: [
        {
          path: "orders/child",
          description: "",
          starts: ["manual"],
          input: {
            type: "object",
            properties: { sku: { type: "string" } },
            required: ["sku"],
          },
          output: null,
          draft: false,
          deployed: true,
        },
      ],
    } as unknown as FlowContracts;
    const runs = {
      nodes: {
        start: { type: "trigger", trigger: { type: "manual" } },
        run: { type: "subflow", flow: "orders/child", input: "{'other': 1}" },
      },
      edges: [{ from: "start", to: "run" }],
    } as unknown as FlowBody;
    expect(typedProblems(runs, contextFromContracts(withChild))).toContainEqual(
      expect.objectContaining({ node: "run", field: "input" }),
    );
    (runs.nodes.run as { input?: string }).input = "{'sku': 'A-1'}";
    expect(typedProblems(runs, contextFromContracts(withChild))).toEqual([]);
  });
  test("a script's input boxes underline what Problems lists: a map key it does not take, a kind it does not take (#197)", () => {
    const withInput = {
      ...contracts,
      scripts: [
        {
          ...(contracts.scripts[0] as object),
          path: "inventory/pick",
          input: {
            type: "object",
            properties: { sku: { type: "string" }, count: { type: "number" } },
            required: ["sku"],
          },
        },
      ],
    } as unknown as FlowContracts;
    const ctx = contextFromContracts(withInput);
    const flow = {
      nodes: {
        start: { type: "trigger", trigger: { type: "manual" } },
        pick: { type: "script", script: "inventory/pick", input: "{'count': 1}", inputs: {} },
      },
      edges: [{ from: "start", to: "pick" }],
    } as unknown as FlowBody;
    const scope = scopeAt(flow, "pick", "input", ctx);
    // A required key not written: an error in the box, and in the list.
    const shape = expectOf(flow.nodes.pick, "input", ctx);
    expect(shape.shape).toBeDefined();
    expect(celMarkers("{'count': 1}", { scope }, shape).map((one) => one.severity)).toContain(
      "error",
    );
    expect(typedProblems(flow, ctx)).toContainEqual(
      expect.objectContaining({ node: "pick", field: "input" }),
    );
    // A key it does not take: a warning in the box.
    expect(
      celMarkers("{'sku': 'A', 'colour': 'red'}", { scope }, shape).map((one) => one.severity),
    ).toEqual(["warning"]);
    // An input of a kind it does not take.
    const kind = expectOf(flow.nodes.pick, "inputs/count", ctx);
    expect(kind.expect).toBeDefined();
    const inputScope = scopeAt(flow, "pick", "inputs/count", ctx);
    expect(celMarkers("'many'", { scope: inputScope }, kind)).toHaveLength(1);
    expect(celMarkers("'many'", { scope: inputScope })).toEqual([]);
  });
  test("with no contracts nothing is typed, so nothing is wrong", () => {
    expect(typedProblems(body, contextFromContracts(undefined))).toEqual([]);
  });
  test("what a field must give", () => {
    expect(expectOf(undefined, "trigger/filter").expect).toBe("bool");
    expect(expectOf(undefined, "cases/2/when").expect).toBe("bool");
    expect(expectOf(undefined, "items").expect).toBe("list");
    expect(expectOf(undefined, "input")).toEqual({});
  });
  test("a script input is given the kind the script's schema declares, and an untyped one none", () => {
    const takes = {
      ...contracts,
      scripts: [
        {
          ...contracts.scripts[0],
          path: "inventory/place",
          input: {
            type: "object",
            properties: { total: { type: "number" }, note: {}, sku: { type: "string" } },
            required: ["total", "sku"],
          },
        },
      ],
    } as unknown as FlowContracts;
    const context = contextFromContracts(takes);
    const node = { type: "script", script: "inventory/place" } as FlowBody["nodes"][string];
    expect(expectOf(node, "inputs/total", context).expect).toBe("double");
    expect(expectOf(node, "inputs/sku", context).expect).toBe("string");
    expect(expectOf(node, "inputs/note", context).expect).toBeUndefined();
    expect(expectOf(node, "inputs/unknown", context).expect).toBeUndefined();
    const flow = {
      edges: [{ from: "start", to: "place" }],
      nodes: {
        start: { type: "trigger", trigger: { type: "manual" } },
        place: {
          type: "script",
          script: "inventory/place",
          inputs: { total: "'abc'", sku: "'a'" },
        },
      },
    } as unknown as FlowBody;
    expect(typedProblems(flow, context)).toContainEqual(
      expect.objectContaining({ node: "place", field: "input-total" }),
    );
    flow.nodes.place = {
      type: "script",
      script: "inventory/place",
      inputs: { total: "5", sku: "'a'" },
    } as never;
    expect(typedProblems(flow, context)).toEqual([]);
  });
});

describe("paths and samples", () => {
  test("a path's names, and its value in the samples, short and long", () => {
    expect(pathParts("a.b['c'][0]")).toEqual(["a", "b", "c", 0]);
    expect(pathParts("a + b")).toBeUndefined();
    expect(valueAtPath("quote.amount", samples)).toBe(1240.5);
    expect(valueAtPath("steps.quote.output.supplier", samples)).toBe("Fernhill");
    expect(valueAtPath("trigger.sku", samples)).toBe("A-100");
    expect(valueAtPath("quote.nothing", samples)).toBeUndefined();
    expect(valueAtPath("quote.amount", undefined)).toBeUndefined();
  });
  test("types in words", () => {
    expect(describeType({ kind: "double" })).toBe("number");
    expect(describeType({ kind: "list", item: { kind: "string" } })).toBe("list of text");
  });
});

describe("chips", () => {
  test("a path is a chip, the long path reads like the short one, a literal is text, the rest is code", () => {
    expect(chipsOf("trigger.quantity")).toEqual([
      { kind: "path", root: "trigger", parts: ["quantity"], source: "trigger.quantity" },
    ]);
    expect(chipsOf("steps.quote.output.amount")).toEqual([
      { kind: "path", root: "quote", parts: ["amount"], source: "steps.quote.output.amount" },
    ]);
    expect(chipsOf("steps['quote'].output.amount")[0]).toMatchObject({
      kind: "path",
      root: "quote",
      parts: ["amount"],
    });
    expect(chipsOf("'hello'")).toEqual([{ kind: "text", text: "hello", source: "'hello'" }]);
    expect(chipsOf("quote.amount > 100")).toEqual([{ kind: "code", source: "quote.amount > 100" }]);
    expect(chipsOf("quote.")).toEqual([{ kind: "code", source: "quote." }]);
    expect(chipsOf("   ")).toEqual([]);
    // An object written out reads as each of its names with the chips of its value.
    expect(chipsOf("{'line': trigger.line, 'note': 'hi'}")).toEqual([
      { kind: "key", name: "line", source: "line:" },
      { kind: "path", root: "trigger", parts: ["line"], source: "trigger.line" },
      { kind: "key", name: "note", source: "note:" },
      { kind: "text", text: "hi", source: "'hi'" },
    ]);
  });

  test("a map or list laid out over lines shows its first entry and how many more", () => {
    expect(chipsOf("{\n  'line': trigger.line,\n  'note': 'hi',\n  'n': 1\n}")).toEqual([
      { kind: "key", name: "line", source: "line:" },
      { kind: "path", root: "trigger", parts: ["line"], source: "trigger.line" },
      { kind: "more", count: 2, source: "+ 2 more" },
    ]);
    expect(chipsOf("[\n  trigger.line,\n  'hi'\n]")).toEqual([
      { kind: "path", root: "trigger", parts: ["line"], source: "trigger.line" },
      { kind: "more", count: 1, source: "+ 1 more" },
    ]);
    // On one line, all of it.
    expect(chipsOf("[trigger.line, 'hi']")).toEqual([
      { kind: "code", source: "[trigger.line, 'hi']" },
    ]);
  });
});
