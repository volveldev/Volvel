import { describe, expect, test } from "vitest";
import { namesPath, resolveKeyReferences, rewriteReferences } from "./references.js";

describe("rewriteReferences", () => {
  const moved = new Map([
    ["inventory/quote", "stock/quote"],
    ["inventory/check", "stock/check"],
  ]);

  test("rewrites a field that names a moved path, and says where", () => {
    const { body, rewritten } = rewriteReferences(
      {
        nodes: [
          { id: "a", type: "script", script: "inventory/quote" },
          { id: "b", target: { kind: "script", path: "inventory/check" } },
        ],
        description: "Calls inventory/quote first.",
      },
      moved,
    );
    expect(body).toEqual({
      nodes: [
        { id: "a", type: "script", script: "stock/quote" },
        { id: "b", target: { kind: "script", path: "stock/check" } },
      ],
      description: "Calls inventory/quote first.",
    });
    expect(rewritten).toEqual([
      { where: "/nodes/0/script", from: "inventory/quote", to: "stock/quote" },
      { where: "/nodes/1/target/path", from: "inventory/check", to: "stock/check" },
    ]);
  });

  test("leaves a body that names nothing moved as it is", () => {
    const body = { script: "billing/charge", label: "inventory/quote" };
    expect(rewriteReferences(body, moved)).toEqual({ body, rewritten: [] });
  });
});

/**
 * Each field that a kind's schema types as a path of another resource (#828), as
 * `schemas/kinds/*.json` say them: a folder move rewrites it, a delete says it names the resource,
 * and a build reads it by its key.
 */
describe("every field that names a path", () => {
  const moved = new Map([
    ["registrations/received", "front-office/registrations/received"],
    ["registrations/new-client", "front-office/registrations/new-client"],
    ["registrations/clients", "front-office/registrations/clients"],
    ["registrations/sms", "front-office/registrations/sms"],
    ["registrations/check", "front-office/registrations/check"],
  ]);
  const cases: [string, Record<string, unknown>, string][] = [
    // flow
    [
      "a flow step's tell, with events",
      {
        nodes: {
          tell: {
            type: "script",
            script: "core/tell",
            with: { events: ["registrations/received"] },
          },
        },
      },
      "/nodes/tell/with/events/0",
    ],
    [
      "a flow step's with tables",
      {
        nodes: {
          keep: {
            type: "script",
            script: "core/table-write",
            with: { tables: ["registrations/clients"] },
          },
        },
      },
      "/nodes/keep/with/tables/0",
    ],
    [
      "a flow step's with connections",
      {
        nodes: {
          send: {
            type: "script",
            script: "core/http",
            with: { connections: ["registrations/sms"] },
          },
        },
      },
      "/nodes/send/with/connections/0",
    ],
    [
      "the flows a step may start",
      { nodes: { each: { type: "foreach", items: "[]", allow: ["registrations/new-client"] } } },
      "/nodes/each/allow/0",
    ],
    [
      "a by-hand start's row of a table",
      {
        nodes: {
          start: {
            type: "trigger",
            trigger: {
              type: "manual",
              input: {
                type: "object",
                properties: { client: { type: "string", "x-row-of": "registrations/clients" } },
              },
            },
          },
        },
      },
      "/nodes/start/trigger/input/properties/client/x-row-of",
    ],
    [
      "a flow's event start",
      {
        nodes: {
          on: { type: "trigger", trigger: { type: "event", event: "registrations/received" } },
        },
      },
      "/nodes/on/trigger/event",
    ],
    [
      "a flow step's script",
      { nodes: { a: { type: "script", script: "registrations/check" } } },
      "/nodes/a/script",
    ],
    [
      "a sub-flow step",
      { nodes: { a: { type: "subflow", flow: "registrations/new-client" } } },
      "/nodes/a/flow",
    ],
    // pages
    [
      "a widget's step that starts a flow",
      {
        widgets: [{ on: { click: { steps: [{ do: "flow", path: "registrations/new-client" }] } } }],
      },
      "/widgets/0/on/click/steps/0/path",
    ],
    [
      "a widget's step that starts a script",
      {
        pages: [
          {
            widgets: [
              { on: { click: { steps: [{ do: "script", path: "registrations/check" }] } } },
            ],
          },
        ],
      },
      "/pages/0/widgets/0/on/click/steps/0/path",
    ],
    [
      "a widget's approvals",
      {
        widgets: [
          { data: { rows: { source: { approvals: { flows: ["registrations/new-client"] } } } } },
        ],
      },
      "/widgets/0/data/rows/source/approvals/flows/0",
    ],
    [
      "a widget's own table",
      { widgets: [{ data: { rows: { source: { own: { table: "registrations/clients" } } } } }] },
      "/widgets/0/data/rows/source/own/table",
    ],
    [
      "a page's record table",
      { pages: [{ record: { table: "registrations/clients" } }] },
      "/pages/0/record/table",
    ],
    [
      "an action's target",
      {
        pages: [
          { widgets: [{ action: { target: { kind: "flow", path: "registrations/new-client" } } }] },
        ],
      },
      "/pages/0/widgets/0/action/target/path",
    ],
    // script, model, source, schedule, trigger, table, app
    ["a script's uses events", { uses: { events: ["registrations/received"] } }, "/uses/events/0"],
    ["a script's onFailure", { onFailure: { script: "registrations/check" } }, "/onFailure/script"],
    ["a schedule's flow", { flow: "registrations/new-client" }, "/flow"],
    [
      "a trigger's event",
      { type: "event", event: "registrations/received", script: "x/y" },
      "/event",
    ],
    [
      "a column's references",
      { columns: { client: { type: "text", references: "registrations/clients" } } },
      "/columns/client/references",
    ],
    ["a model's reads", { reads: ["registrations/clients"] }, "/reads/0"],
    ["a model test's table", { tests: [{ table: "registrations/clients" }] }, "/tests/0/table"],
    [
      "an app's feedback table",
      { feedback: { table: "registrations/clients" } },
      "/feedback/table",
    ],
  ];

  test.each(cases)("%s is rewritten, and named", (_, body, where) => {
    const { rewritten } = rewriteReferences(body, moved);
    expect(rewritten.map((one) => one.where)).toEqual([where]);
    const from = rewritten[0]?.from as string;
    expect(namesPath(body, from)).toBe(true);
  });

  test("a flow's tell, written by the key of an event that moved, is built with its path", () => {
    const { manifests, rewritten } = resolveKeyReferences([
      {
        kind: "event",
        path: "front-office/registrations/received",
        key: "registrations/received",
        schemaVersion: 1,
        body: {},
      },
      {
        kind: "flow",
        path: "front-office/registrations/new-client",
        schemaVersion: 1,
        body: {
          nodes: {
            tell: {
              type: "script",
              script: "core/tell",
              with: { events: ["registrations/received"] },
            },
          },
        },
      },
    ] as never);
    expect(rewritten).toHaveLength(1);
    expect(JSON.stringify(manifests[1]?.body)).toContain('"front-office/registrations/received"');
  });

  test("an own old path, a table rule's allow, and a description are left as they are", () => {
    const body = {
      renamedFrom: "registrations/clients",
      policy: { type: "rules", rules: [{ allow: "read", when: { everyone: true } }] },
      description: "registrations/received",
    };
    expect(rewriteReferences(body, moved)).toEqual({ body, rewritten: [] });
  });

  test("an app's docs follows the folder of pages it serves", () => {
    const folder = { from: "handbook", to: "staff/handbook" };
    expect(rewriteReferences({ docs: "handbook" }, new Map(), folder).body).toEqual({
      docs: "staff/handbook",
    });
    expect(rewriteReferences({ docs: "handbook/desk" }, new Map(), folder).body).toEqual({
      docs: "staff/handbook/desk",
    });
    expect(rewriteReferences({ docs: "handbooks" }, new Map(), folder).rewritten).toEqual([]);
    // A field called docs anywhere else is not an app's folder.
    expect(rewriteReferences({ page: { docs: "handbook" } }, new Map(), folder).rewritten).toEqual(
      [],
    );
  });
});
