import { PLATFORM_EVENTS, validateJson } from "@volvel/manifest";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { type Client, CORE_VERSION, startTestApp, type TestApp } from "./testing.js";

const PASSWORD = "a-good-long-password";

let t: TestApp;
let tenant: string;
let dev: string;
let alice: Client; // tenant admin
let reader: Client; // script:read and flow:read in dev, nothing else
let outsider: Client; // a member bound to nothing in dev

const ws = () => `/tenants/${tenant}/workspaces/${dev}`;
const scriptBody = (code: string, extra: Record<string, unknown> = {}) => ({
  description: "Written in the console.",
  input: { type: "object" },
  output: { type: "object" },
  timeoutSeconds: 30,
  retries: { limit: 0, delaySeconds: 0, backoff: false },
  uses: { connections: [], secrets: [], variables: [] },
  source: { language: "typescript", code },
  ...extra,
});
const draft = (path: string, body: Record<string, unknown>, kind: string) =>
  alice.put(`${ws()}/drafts/${path}`, { kind, schemaVersion: 1, body });

const contracts = async (as: Client = alice) => (await as.get(`${ws()}/flow-contracts`)).body;

beforeAll(async () => {
  t = await startTestApp({ version: CORE_VERSION });
  const roles = Object.fromEntries(
    (
      await t.db.selectFrom("role").select(["id", "name"]).where("builtin", "=", true).execute()
    ).map((role) => [role.name, role.id]),
  );
  tenant = (await t.admin.post("/tenants", { slug: "fc", name: "Contracts" })).body.id;
  const grant = await t.admin.post(`/tenants/${tenant}/access-grants`, {
    reason: "Setup",
    roleId: roles.tenant_admin,
  });
  const member = async (email: string) =>
    (await t.admin.post(`/tenants/${tenant}/members`, { email, name: email, password: PASSWORD }))
      .body.id as string;
  await t.admin.post(`/tenants/${tenant}/bindings`, {
    principalType: "member",
    principalId: await member("alice@fc.example"),
    roleId: roles.tenant_admin,
  });
  const readerId = await member("reader@fc.example");
  await member("outsider@fc.example");
  await t.admin.delete(`/tenants/${tenant}/access-grants/${grant.body.id}`);
  alice = await t.signIn("alice@fc.example", PASSWORD);
  dev = (
    await alice.post(`/tenants/${tenant}/workspaces`, { slug: "dev", name: "Dev", type: "dev" })
  ).body.id;
  const narrow = await alice.post(`/tenants/${tenant}/roles`, {
    name: "flow_reader",
    permissions: ["script:read", "flow:read"],
  });
  expect(narrow.status, JSON.stringify(narrow.body)).toBe(201);
  await alice.post(`/tenants/${tenant}/bindings`, {
    workspaceId: dev,
    principalType: "member",
    principalId: readerId,
    roleId: narrow.body.id,
  });
  reader = await t.signIn("reader@fc.example", PASSWORD);
  outsider = await t.signIn("outsider@fc.example", PASSWORD);

  // One of each, deployed; then a draft over some, a draft-only script and a deleted one.
  await draft(
    "orders/quote",
    scriptBody("export default async () => ({ amount: 1 });\n", {
      output: { type: "object", properties: { amount: { type: "number" } }, required: ["amount"] },
      uses: { connections: [], secrets: [], variables: [], events: ["orders/placed"] },
    }),
    "script",
  );
  await draft("orders/old", scriptBody("export default async () => ({});\n"), "script");
  await draft(
    "orders/placed",
    {
      description: "An order came in.",
      payload: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
    },
    "event",
  );
  await draft(
    "orders/lines",
    {
      description: "Order lines.",
      columns: {
        sku: { type: "text", required: true, description: "What it is." },
        state: { type: "enum", values: ["open", "shut"] },
        qty: { type: "integer" },
      },
    },
    "table",
  );
  await draft(
    "orders/reorder",
    {
      description: "Reorders stock.",
      output: { type: "object", properties: { quote: { type: "object" } } },
      nodes: {
        start: {
          type: "trigger",
          trigger: {
            type: "manual",
            input: { type: "object", properties: { line: { type: "string" } }, required: ["line"] },
          },
        },
        quote: { type: "script", script: "orders/quote" },
      },
      edges: [{ from: "start", to: "quote" }],
    },
    "flow",
  );
  const deployed = await alice.post(`${ws()}/changes/deploy`, {});
  expect(deployed.status, JSON.stringify(deployed.body)).toBeLessThan(300);
  // After the deploy: a draft that changes a deployed script, a script that is only a draft,
  // and a deployed script a draft deletes.
  await draft(
    "orders/quote",
    scriptBody("export default async () => ({ amount: 2 });\n", {
      output: { type: "object", properties: { amount: { type: "integer" } }, required: ["amount"] },
      uses: { connections: [], secrets: [], variables: [], events: ["orders/placed"] },
    }),
    "script",
  );
  await draft("orders/bare", scriptBody("export default async () => ({});\n"), "script");
  await draft(
    "orders/fresh",
    scriptBody("export default async () => ({ ok: true });\n", {
      output: { type: "object", properties: { ok: { type: "boolean" } } },
      uses: {
        connections: ["erp"],
        secrets: [],
        variables: [],
        events: ["orders/placed"],
        connectionGroups: ["mail"],
        sources: ["warehouse"],
      },
    }),
    "script",
  );
  await alice.put(`${ws()}/drafts/orders/old`, {
    kind: "script",
    schemaVersion: 1,
    body: {},
    deleted: true,
  });
  await alice.post(`/tenants/${tenant}/groups`, { name: "Practice managers" });
}, 90_000);

afterAll(async () => {
  await t.stop();
});

describe("scripts: output and what a script reaches", () => {
  const listed = async () =>
    (await alice.get(`${ws()}/scripts`)).body.items as {
      path: string;
      output: Record<string, unknown>;
      draft: boolean;
      deployed: boolean;
      uses: Record<string, string[]>;
    }[];

  test("a deployed script, a draft-only script and one with no declared output each give `output`", async () => {
    const items = await listed();
    const quote = items.find((one) => one.path === "orders/quote");
    // The list shows what is deployed; a script that is only a draft shows its draft.
    expect(quote).toMatchObject({
      deployed: true,
      draft: true,
      output: { properties: { amount: { type: "number" } } },
    });
    expect(items.find((one) => one.path === "orders/fresh")).toMatchObject({
      deployed: false,
      draft: true,
      output: { properties: { ok: { type: "boolean" } } },
    });
    // No declared output reads as an object, as `inputSchema` does.
    await t.db
      .updateTable("resource_draft")
      .set({ body: JSON.stringify({ ...scriptBody("x"), output: undefined }) as never })
      .where("workspace_id", "=", dev)
      .where("path", "=", "orders/bare")
      .execute();
    expect((await listed()).find((one) => one.path === "orders/bare")?.output).toEqual({
      type: "object",
    });
  });

  test("`uses` names the events, connection groups and sources a script declares", async () => {
    const quote = (await listed()).find((one) => one.path === "orders/fresh");
    expect(quote?.uses).toMatchObject({
      connections: ["erp"],
      events: ["orders/placed"],
      connectionGroups: ["mail"],
      sources: ["warehouse"],
    });
  });
});

describe("GET flow-contracts", () => {
  test("lists scripts with output, events, flows with their manual input, tables with columns, core nodes, groups and roles", async () => {
    const all = await contracts();
    expect(all.withheld).toEqual([]);
    expect(all.scripts.map((one: { path: string }) => one.path)).toEqual(
      expect.arrayContaining(["orders/quote", "orders/fresh"]),
    );
    // The draft is laid over the deployed script: its output is what the editor must offer.
    const quote = all.scripts.find((one: { path: string }) => one.path === "orders/quote");
    expect(quote).toMatchObject({
      draft: true,
      deployed: true,
      output: { properties: { amount: { type: "integer" } } },
    });
    expect(all.events).toContainEqual(
      expect.objectContaining({
        name: "orders/placed",
        source: "workspace",
        payload: expect.objectContaining({ required: ["id"] }),
      }),
    );
    expect(all.flows).toContainEqual(
      expect.objectContaining({
        path: "orders/reorder",
        starts: ["manual"],
        input: expect.objectContaining({ required: ["line"] }),
        output: expect.objectContaining({ type: "object" }),
        deployed: true,
      }),
    );
    const lines = all.tables.find((one: { path: string }) => one.path === "orders/lines");
    expect(lines.columns).toEqual([
      { name: "sku", type: "text", required: true, description: "What it is." },
      { name: "state", type: "enum", required: false, description: "", values: ["open", "shut"] },
      { name: "qty", type: "integer", required: false, description: "" },
    ]);
    expect(lines.row.properties.sku).toMatchObject({ type: "string" });
    expect(all.coreNodes.map((one: { path: string }) => one.path)).toContain("core/table-read");
    expect(all.groups.map((one: { name: string }) => one.name)).toContain("Practice managers");
    expect(all.roles.map((one: { name: string }) => one.name)).toEqual(
      expect.arrayContaining(["tenant_admin", "flow_reader"]),
    );
    // The platform's events are with the workspace's, each with a payload schema.
    const platform = all.events.filter((one: { source: string }) => one.source === "platform");
    expect(platform.map((one: { name: string }) => one.name)).toEqual(
      PLATFORM_EVENTS.map((one) => one.name),
    );
  });

  test("a script that is only a draft is `draft: true, deployed: false`, and one a draft deletes is gone", async () => {
    // `orders/old` is deployed and a draft removes it.
    const all = await contracts();
    const fresh = all.scripts.find((one: { path: string }) => one.path === "orders/fresh");
    expect(fresh).toMatchObject({ draft: true, deployed: false });
    expect(all.scripts.some((one: { path: string }) => one.path === "orders/old")).toBe(false);
  });

  test("a script's `uses` and the core nodes in use are not listed twice", async () => {
    const all = await contracts();
    const quote = all.scripts.find((one: { path: string }) => one.path === "orders/quote");
    expect(quote.uses.events).toEqual(["orders/placed"]);
    const inScripts = new Set(all.scripts.map((one: { path: string }) => one.path));
    expect(all.coreNodes.filter((one: { path: string }) => inScripts.has(one.path))).toEqual([]);
  });

  test("connections are named and nothing else of them is served", async () => {
    await draft("erp", { connector: "http", description: "The ERP." }, "connection");
    const all = await contracts();
    expect(all.connections).toContainEqual(
      expect.objectContaining({ path: "erp", connector: "http", description: "The ERP." }),
    );
    for (const one of all.connections) {
      expect(Object.keys(one).sort()).toEqual(
        ["connector", "deployed", "description", "draft", "path"].sort(),
      );
    }
    expect(JSON.stringify(all)).not.toMatch(/secret_|password|apiKey|bearer/i);
  });

  test("a reader of scripts and flows is given no tables, events, connections, groups or roles, and is told", async () => {
    const seen = await contracts(reader);
    expect(seen.scripts.length).toBeGreaterThan(0);
    expect(seen.flows.length).toBeGreaterThan(0);
    expect(seen.tables).toEqual([]);
    expect(seen.events).toEqual([]);
    expect(seen.connections).toEqual([]);
    expect(seen.groups).toEqual([]);
    expect(seen.roles).toEqual([]);
    expect(seen.withheld).toEqual(["events", "tables", "connections", "groups", "roles"]);
  });

  test("a caller without script:read is refused", async () => {
    expect((await outsider.get(`${ws()}/flow-contracts`)).status).toBeGreaterThanOrEqual(403);
    expect((await t.anonymous.get(`${ws()}/flow-contracts`)).status).toBeGreaterThanOrEqual(401);
  });
});

describe("GET platform-events", () => {
  test("returns every platform event with a schema that accepts a sample payload", async () => {
    const response = await alice.get("/platform-events");
    expect(response.status).toBe(200);
    expect(response.body.items.map((one: { name: string }) => one.name)).toEqual(
      PLATFORM_EVENTS.map((one) => one.name),
    );
    for (const one of response.body.items as {
      name: string;
      payload: { properties: Record<string, { type: string }>; required?: string[] };
    }[]) {
      const sample: Record<string, unknown> = {};
      for (const [field, shape] of Object.entries(one.payload.properties ?? {})) {
        if (!(one.payload.required ?? []).includes(field)) continue;
        sample[field] = shape.type === "number" ? 1 : shape.type === "boolean" ? true : "x";
      }
      expect(validateJson(one.payload, sample), one.name).toEqual([]);
    }
  });
});

describe("a flow's draft with values of the wrong kind", () => {
  const start = { type: "trigger", trigger: { type: "manual" } };
  const good = {
    nodes: { start, go: { type: "set", values: { a: "1" } } },
    edges: [{ from: "start", to: "go" }],
  };

  // One person's unfinished draft is in the lists that everyone in the workspace reads.
  test.each<[string, unknown]>([
    ["a start with no settings", { type: "trigger", trigger: null }],
    ["a start whose event is not text", { type: "trigger", trigger: { type: "event", event: 5 } }],
    ["a step that is nothing", null],
    ["a step whose grants are no list", { type: "script", script: 5, with: { tables: 5 } }],
    ["flows to choose from that are no list", { type: "subflow", flowFrom: 5, allow: 5 }],
    ["cases that are none", { type: "branch", cases: [null] }],
  ])("%s: the lists answer, with the draft in them", async (_name, step) => {
    await alice.delete(`${ws()}/drafts/odd/new`);
    await alice.delete(`${ws()}/drafts/odd/live`);
    await alice.delete(`${ws()}/drafts/odd/good`);
    const deployed = (await alice.get(`${ws()}/resources/odd/live`)).status === 200;
    if (!deployed) {
      expect((await draft("odd/live", good, "flow")).status).toBe(200);
      const done = await alice.post(`${ws()}/changes/deploy`, { paths: ["odd/live"] });
      expect(done.status, JSON.stringify(done.body)).toBeLessThan(300);
    }
    // A good draft beside them, that starts one of them: each list has something to say of it.
    const other = { ...good, nodes: { start, go: { type: "subflow", flow: "odd/live" } } };
    expect((await draft("odd/good", other, "flow")).status).toBeLessThan(300);
    const body = { ...good, nodes: { start, go: step } };
    for (const path of ["odd/new", "odd/live"])
      expect((await draft(path, body, "flow")).status).toBe(200);
    for (const list of ["flows", "drafts", "flow-contracts", "references?drafts=true"]) {
      const answer = await alice.get(`${ws()}/${list}`);
      expect(answer.status, `${list}: ${JSON.stringify(answer.body).slice(0, 200)}`).toBe(200);
      // The good flow is still there, and so are the two to repair.
      const text = JSON.stringify(answer.body);
      expect(text, list).toContain('"odd/good"');
      if (!list.startsWith("references"))
        for (const path of ["odd/new", "odd/live"]) expect(text, list).toContain(`"${path}"`);
    }
    // The check before a deploy, the deploy and a test run each say which step is wrong.
    const preview = await alice.get(`${ws()}/changes/preview?paths=odd/new`);
    expect(preview.status, JSON.stringify(preview.body)).toBe(200);
    expect(JSON.stringify(preview.body)).toContain("/nodes/go");
    for (const [route, sent] of [
      ["changes/deploy", { paths: ["odd/new"] }],
      ["test-runs", { flow: "odd/new", input: {} }],
    ] as const) {
      const answer = await alice.post(`${ws()}/${route}`, sent);
      expect(answer.status, `${route}: ${JSON.stringify(answer.body)}`).toBe(400);
      expect(JSON.stringify(answer.body), route).toContain("/nodes/go");
    }
    // The draft itself is as it was sent.
    expect((await alice.get(`${ws()}/drafts/odd/new`)).body.body.nodes.go).toEqual(step);
  });
});
