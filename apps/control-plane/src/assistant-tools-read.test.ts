import { request as httpRequest, type IncomingMessage } from "node:http";
import {
  type AdapterOptions,
  type ProviderAdapter,
  SCRIPTED_KEY,
  type ScriptEvent,
  type ScriptedModelOptions,
  type ScriptTurn,
  scriptedAdapter,
} from "@volvel/assistant";
import { type Bundle, type BundleManifest, bundleDigest } from "@volvel/manifest";
import { Worker } from "@volvel/worker";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { ROWS_DEFAULT, ROWS_MAX, RUNS_DEFAULT, readTools } from "./kernel/assistant/read-tools.js";
import {
  type AssistantTool,
  assistantTools,
  type Caller,
  inputProblem,
  toolSpec,
} from "./kernel/assistant/tools.js";
import { PROVIDER_ADAPTERS } from "./kernel/assistant.js";
import { check, checkMany } from "./kernel/authorize.js";
import { forbidden } from "./kernel/errors.js";
import type { WorkspaceRef } from "./kernel/http.js";
import { workspaceTools } from "./kernel/tools/workspace-tools.js";
import { type Client, startTestApp, type TestApp } from "./testing.js";

/**
 * The assistant reads the workspace as the person may (#264, decision 0010, 1 and 5): through the
 * code the API routes read with, under the same permissions and row rules, always masked, and
 * bounded. A refusal says in words what the person lacks, and the loop goes on.
 */

const PASSWORD = "a-good-long-password";
const SUPPLIER_KEY = "sk-hartley-7f3a9c11e2";
const ROW_KEY = "sk-row-4a7b11d0";
const TITLE = "Order 400 × SKU-118 from Hartley's";

// biome-ignore lint/suspicious/noExplicitAny: answers are inspected freely
type Any = any;

let t: TestApp;
let url: string;
let tenant: string;
let dev: string;
let alice: Client;
let worker: Worker;
let working: Promise<unknown>;
const people: Record<string, { id: string; client: Client }> = {};
const visits: Record<string, string> = {};

// ---------------------------------------------------------------- the stand-in provider

const turns: ScriptTurn[] = [];
const say = (text: string, ...steps: ScriptEvent[][]) => {
  for (const events of steps) turns.push({ when: "contains", text, events });
};
const calls: Parameters<NonNullable<ScriptedModelOptions["onCall"]>>[0][] = [];
const standIn = (options: AdapterOptions): ProviderAdapter => ({
  ...scriptedAdapter({ script: { turns }, fetch: options.fetch, onCall: (c) => calls.push(c) }),
  id: "anthropic",
});
const lastPrompt = () => JSON.stringify(calls.at(-1)?.prompt);

// ---------------------------------------------------------------- what is deployed

const table = (
  path: string,
  columns: Record<string, object>,
  extra: Record<string, unknown> = {},
): BundleManifest => ({
  kind: "table",
  schemaVersion: 1,
  path,
  ownership: "code",
  body: { columns, ...extra },
});

function bundle(): Bundle {
  const unsigned = {
    formatVersion: 5 as const,
    sdkVersion: "0.5.0",
    core: { min: "0.0.0", below: "99.0.0" },
    manifests: [
      table("orders", {
        number: { type: "text", required: true },
        status: { type: "text" },
        total: { type: "integer" },
        api_key: { type: "text" },
      }),
      table(
        "visits",
        { pet: { type: "text" }, owner_id: { type: "uuid" } },
        { policy: { type: "owner", column: "owner_id" }, display: "pet" },
      ),
      // A note points to a visit, which Nina may see only when it is hers (#372).
      table("notes", {
        text: { type: "text" },
        visit: { type: "reference", references: "visits", onDelete: "restrict" },
      }),
      {
        kind: "script",
        schemaVersion: 1,
        path: "inventory/supplier-check",
        ownership: "code" as const,
        body: {
          entry: "supplierCheck",
          input: { type: "object" },
          output: { type: "object" },
          timeoutSeconds: 30,
          retries: { limit: 0, delaySeconds: 0, backoff: false },
          uses: { connections: [], secrets: ["SUPPLIER_KEY"], variables: [] },
        },
      },
      {
        kind: "script",
        schemaVersion: 1,
        path: "ops/flaky",
        ownership: "code" as const,
        body: {
          entry: "flaky",
          input: { type: "object" },
          output: { type: "object" },
          timeoutSeconds: 30,
          retries: { limit: 0, delaySeconds: 0, backoff: false },
          uses: { connections: [], secrets: [], variables: [] },
        },
      },
      {
        kind: "flow",
        schemaVersion: 1,
        path: "ops/each",
        ownership: "code" as const,
        body: {
          description: "Works through twelve items; the fifth and the tenth fail.",
          nodes: {
            by_hand: { type: "trigger", trigger: { type: "manual" } },
            each: {
              type: "foreach",
              items: "[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]",
              script: "ops/flaky",
              input: "{'n': item}",
              concurrency: 4,
              continueOnError: true,
            },
            done: { type: "set", values: { looked_at: "size(steps.each.output)" } },
          },
          edges: [
            { from: "by_hand", to: "each" },
            { from: "each", to: "done" },
          ],
        },
      },
      {
        kind: "flow",
        schemaVersion: 1,
        path: "inventory/reorder",
        ownership: "code" as const,
        body: {
          description: "Places an order. A large one waits for a practice manager.",
          nodes: {
            by_hand: { type: "trigger", trigger: { type: "manual" } },
            approve: {
              type: "approval",
              title: TITLE,
              detail: "trigger",
              approvers: { groups: ["practice-managers"] },
            },
            place: { type: "set", values: { placed: "trigger.quantity" } },
          },
          edges: [
            { from: "by_hand", to: "approve" },
            { from: "approve", to: "place", output: "approved" },
          ],
        },
      },
    ],
    code:
      "export const supplierCheck = { execute: async (input, ctx) => {\n" +
      '  const key = await ctx.secret("SUPPLIER_KEY");\n' +
      '  ctx.log.info("Signed in with " + key);\n' +
      '  return { said: "Signed in with " + key, account: input.account };\n' +
      "} };\n" +
      "export const flaky = { execute: async (input) => {\n" +
      '  if (input.n % 5 === 0) throw new Error("Item " + input.n + " would not go.");\n' +
      "  return { n: input.n, done: true };\n" +
      "} };\n",
  };
  return { ...unsigned, digest: bundleDigest(unsigned) };
}

const FLOW_BODY = {
  description: "Counts the day's visits.",
  nodes: {
    by_hand: { type: "trigger", trigger: { type: "manual" } },
    done: { type: "set", values: { counted: "1" } },
  },
  edges: [{ from: "by_hand", to: "done" }],
};

// ---------------------------------------------------------------- the stream

interface Sent {
  event: string;
  data: Any;
}

async function post(client: Client, path: string, body: unknown) {
  const events: Sent[] = [];
  const payload = JSON.stringify(body);
  const req = httpRequest(`${url}/api/v1${path}`, {
    method: "POST",
    headers: {
      ...client.headers,
      origin: t.config.publicUrl,
      "content-type": "application/json",
      "content-length": Buffer.byteLength(payload),
    },
  });
  let response: IncomingMessage | undefined;
  let text = "";
  await new Promise<void>((resolve, reject) => {
    req.on("response", (res) => {
      response = res;
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => {
        text += chunk;
      });
      res.on("end", resolve);
      res.on("error", () => resolve());
    });
    req.on("error", reject);
    req.end(payload);
  });
  for (const block of text.split("\n\n")) {
    const event = block.match(/^event: (.*)$/m)?.[1];
    const data = block.match(/^data: (.*)$/m)?.[1];
    if (event && data) events.push({ event, data: JSON.parse(data) });
  }
  return { status: response?.statusCode, events };
}

const conversation = async (who: string) => {
  const made = await people[who]?.client.post(`/tenants/${tenant}/assistant/conversations`, {
    workspaceId: dev,
  });
  expect(made?.status, JSON.stringify(made?.body)).toBe(201);
  return made?.body.id as string;
};
const ask = (who: string, id: string, text: string) =>
  post(people[who]?.client as Client, `/tenants/${tenant}/assistant/conversations/${id}/messages`, {
    text,
    context: { area: "data", workspaceId: dev },
  });
const toolEvents = (events: Sent[]) =>
  events.filter((one) => one.event === "tool").map((one) => one.data);

const ws = () => `/tenants/${tenant}/workspaces/${dev}`;
const workspace = (): WorkspaceRef => ({ id: dev, tenantId: tenant, slug: "dev" });

/** A member's `Caller`, checked as they are, as a request is: a refusal is the route's own. */
const callerOf = (who: string): Caller => {
  const principal = { type: "member" as const, id: people[who]?.id as string };
  return {
    principal,
    allowed: async (permission, target) =>
      (await check(t.db, principal, permission, target)).allowed,
    allowedMany: async (permission, targets) =>
      (await checkMany(t.db, principal, permission, targets)).map((one) => one.allowed),
    authorize: async (permission, target) => {
      if (!(await check(t.db, principal, permission, target)).allowed) throw forbidden(permission);
    },
    mutate: async () => {
      throw new Error("Nothing is written here.");
    },
  };
};
const toolsOf = async (who: string): Promise<AssistantTool[]> =>
  readTools(t.kernel, callerOf(who), workspace());
const tool = async (who: string, name: string) => {
  const found = (await toolsOf(who)).find((one) => one.name === name);
  if (!found) throw new Error(`${who} is not offered ${name}`);
  return found;
};
const call = async (who: string, name: string, input: Record<string, unknown>) =>
  (await tool(who, name)).call(input) as Promise<Any>;
const refusal = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    return error as { statusCode: number; message: string };
  }
  throw new Error("It was not refused.");
};

async function settledRun(id: string) {
  for (let i = 0; i < 200; i += 1) {
    const run = (await alice.get(`${ws()}/runs/${id}`)).body;
    if (!["queued", "running"].includes(run.status)) return run;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("The run did not end.");
}

// ---------------------------------------------------------------- setup

beforeAll(async () => {
  PROVIDER_ADAPTERS.anthropic = standIn;
  t = await startTestApp({ version: "0.5.0" });
  url = await t.app.listen({ host: "127.0.0.1", port: 0 });
  const roles = Object.fromEntries(
    (
      await t.db.selectFrom("role").select(["id", "name"]).where("builtin", "=", true).execute()
    ).map((row) => [row.name, row.id]),
  );
  tenant = (await t.admin.post("/tenants", { slug: "fernhill", name: "Fernhill" })).body.id;
  const grant = await t.admin.post(`/tenants/${tenant}/access-grants`, {
    reason: "Setup",
    roleId: roles.tenant_admin,
  });
  const made = await t.admin.post(`/tenants/${tenant}/members`, {
    email: "alice@fernhill.example",
    name: "alice",
    password: PASSWORD,
  });
  await t.admin.post(`/tenants/${tenant}/bindings`, {
    principalType: "member",
    principalId: made.body.id,
    roleId: roles.tenant_admin,
  });
  await t.admin.delete(`/tenants/${tenant}/access-grants/${grant.body.id}`);
  alice = await t.signIn("alice@fernhill.example", PASSWORD);
  dev = (
    await alice.post(`/tenants/${tenant}/workspaces`, { slug: "dev", name: "Dev", type: "dev" })
  ).body.id;
  expect((await alice.put(`${ws()}/secrets/SUPPLIER_KEY`, { value: SUPPLIER_KEY })).status).toBe(
    204,
  );
  const uploaded = await alice.post(`${ws()}/bundles`, bundle());
  expect(uploaded.status, JSON.stringify(uploaded.body)).toBeLessThan(300);
  const deployed = await alice.post(`${ws()}/deployments`, { bundleId: uploaded.body.id });
  expect(deployed.status, JSON.stringify(deployed.body)).toBe(201);

  const role = async (name: string, permissions: string[]) => {
    const made = await alice.post(`/tenants/${tenant}/roles`, { name, permissions });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    return made.body.id as string;
  };
  const everything = await role("reads_everything", ["*:read", "run:write", "data:write"]);
  const ownRows = await role("own_rows", ["data:read", "data:write", "table:read"]);
  const noRows = await role("no_rows", ["table:read", "resource:read"]);
  const managers = (await alice.post(`/tenants/${tenant}/groups`, { name: "practice-managers" }))
    .body.id as string;
  const person = async (name: string, roleId: string, manager = false) => {
    const member = await alice.post(`/tenants/${tenant}/members`, {
      email: `${name}@fernhill.example`,
      name,
      password: PASSWORD,
    });
    expect(member.status, JSON.stringify(member.body)).toBe(201);
    for (const binding of [{ roleId: roles.assistant_user }, { roleId, workspaceId: dev }]) {
      const bound = await alice.post(`/tenants/${tenant}/bindings`, {
        principalType: "member",
        principalId: member.body.id,
        ...binding,
      });
      expect(bound.status, JSON.stringify(bound.body)).toBe(201);
    }
    if (manager) await alice.put(`/tenants/${tenant}/groups/${managers}/members/${member.body.id}`);
    people[name] = {
      id: member.body.id as string,
      client: await t.signIn(`${name}@fernhill.example`, PASSWORD),
    };
  };
  await person("uma", everything); // reads everything, every row, and is no practice manager
  await person("pat", everything, true); // the same, and a practice manager
  await person("nina", ownRows); // reads the rows she owns, and nothing else
  await person("omar", noRows); // sees the tables, and may read no row

  // Orders: 60 open, 5 shipped, one of them with a key in a column named like a secret.
  const orders = [
    ...Array.from({ length: 60 }, (_, index) => ({
      number: `O-${String(index + 1).padStart(3, "0")}`,
      status: "open",
      total: 100 + index,
    })),
    ...Array.from({ length: 5 }, (_, index) => ({
      number: `S-${index + 1}`,
      status: "shipped",
      total: 10,
      api_key: index === 0 ? ROW_KEY : null,
    })),
  ];
  const inserted = await alice.post(`${ws()}/rows/orders`, { rows: orders });
  expect(inserted.status, JSON.stringify(inserted.body)).toBe(201);
  // Visits: two of Nina's, one of Uma's; each a row its writer owns.
  for (const [who, pet] of [
    ["nina", "Biscuit"],
    ["nina", "Pepper"],
    ["uma", "Juniper"],
  ] as const) {
    const visit = await people[who]?.client.post(`${ws()}/rows/visits`, { pet });
    expect(visit?.status, JSON.stringify(visit?.body)).toBe(201);
    visits[pet] = visit?.body.items[0].id as string;
  }
  // Notes, which everyone who reads rows sees: one on Nina's visit, one on Uma's.
  const noted = await alice.post(`${ws()}/rows/notes`, {
    rows: [
      { text: "Booster due", visit: visits.Biscuit },
      { text: "Limping", visit: visits.Juniper },
    ],
  });
  expect(noted.status, JSON.stringify(noted.body)).toBe(201);

  await alice.put(`/tenants/${tenant}/assistant/settings`, {
    provider: "anthropic",
    key: SCRIPTED_KEY,
    model: "scripted-quick",
    enabled: true,
  });
  const credential = await alice.post(`/tenants/${tenant}/worker-credentials`, { name: "test" });
  worker = new Worker({ url, token: credential.body.token, claimWaitSeconds: 1 });
  working = worker.run();
}, 90_000);

afterAll(async () => {
  Reflect.deleteProperty(PROVIDER_ADAPTERS, "anthropic");
  worker?.stop();
  await working;
  await t?.stop();
});

// ---------------------------------------------------------------- rows

describe("rows, as the person reads them", () => {
  test("the operators a filter is said to take are the ones the rows API takes, and each works", async () => {
    const api = (filter: object) =>
      alice.get(`${ws()}/rows/orders?filter=${encodeURIComponent(JSON.stringify(filter))}`);
    const refused = await api({ column: "status", op: "like", value: "x" });
    const taken = /Use (.+)$/.exec(refused.body.errors[0].message)?.[1]?.split(/, | or /);
    expect(taken).toHaveLength(11);
    const said: string[] = [];
    for (const name of ["read_rows", "count_rows"]) {
      const { inputSchema } = await tool("uma", name);
      const listed = /`op` is one of ([a-z_, ]+)\./.exec(JSON.stringify(inputSchema))?.[1];
      said.push(...(listed?.split(", ") ?? []));
      expect.soft(listed?.split(", "), name).toEqual(taken);
    }
    for (const op of new Set(said)) {
      const filter = {
        column: "status",
        op,
        value: op.endsWith("in") ? ["open"] : op === "is_null" ? true : "open",
      };
      const read = await call("uma", "read_rows", { table: "orders", filter }).catch(
        (error: Any) => ({ refused: error.issues?.[0]?.message ?? error.message }),
      );
      // A list of values is what `has` is for, and this column is text.
      if (op === "has") expect(JSON.stringify(read)).toContain("works on a list of values");
      else expect.soft(read.rows, `${op} ${JSON.stringify(read)}`).toBeDefined();
    }
  });

  test("read_rows answers what the rows API answers the same member, with the same filter", async () => {
    const filter = { column: "status", op: "eq", value: "open" };
    const api = await people.uma?.client.get(
      `${ws()}/rows/orders?filter=${encodeURIComponent(JSON.stringify(filter))}&sort=number&limit=10`,
    );
    expect(api?.status).toBe(200);
    const read = await call("uma", "read_rows", { table: "orders", filter, sort: ["number"] });
    expect(read.rows.map((row: Any) => row.id)).toEqual(api?.body.items.map((row: Any) => row.id));
    expect(read.rows).toHaveLength(ROWS_DEFAULT);
    expect(read.more).toBe(true);
  });

  test("a row's created_at and updated_at are given only when named (#372)", async () => {
    const [row] = (await call("uma", "read_rows", { table: "orders", limit: 1 })).rows;
    expect(Object.keys(row).sort()).toEqual(["api_key", "id", "number", "status", "total"]);
    const [named] = (
      await call("uma", "read_rows", {
        table: "orders",
        limit: 1,
        columns: ["number", "created_at"],
      })
    ).rows;
    expect(Object.keys(named).sort()).toEqual(["created_at", "id", "number"]);
    const read = await tool("uma", "read_rows");
    expect((read.inputSchema as Any).properties.columns.description).toContain("created_at");
    expect(read.description).toContain("Name the `columns`");
  });

  test("a reference is its display and its ID, when the person may see the row it points to (#372)", async () => {
    const all = await call("uma", "read_rows", { table: "notes", sort: ["text"] });
    expect(all.rows.map((row: Any) => row.visit)).toEqual([
      { display: "Biscuit", id: visits.Biscuit },
      { display: "Juniper", id: visits.Juniper },
    ]);
    // Nina sees both notes, and only her own visit: Uma's stays an ID.
    const hers = await call("nina", "read_rows", { table: "notes", sort: ["text"] });
    expect(hers.rows.map((row: Any) => row.visit)).toEqual([
      { display: "Biscuit", id: visits.Biscuit },
      visits.Juniper,
    ]);
    expect(JSON.stringify(hers)).not.toContain("Juniper");
    // A filter still finds a reference by its display.
    const found = await call("uma", "read_rows", {
      table: "notes",
      filter: { column: "visit", op: "eq", value: "Juniper" },
    });
    expect(found.rows.map((row: Any) => row.text)).toEqual(["Limping"]);
  });

  test("never more than 50 rows, and `more` says some were left out", async () => {
    const read = await call("uma", "read_rows", { table: "orders", limit: 50 });
    expect(read.rows).toHaveLength(ROWS_MAX);
    expect(read.more).toBe(true);
    expect(read.note).toContain("more rows");
    // More than 50 is not a call the tool takes.
    const schema = (await tool("uma", "read_rows")).inputSchema as Any;
    expect(schema.properties.limit.maximum).toBe(50);
    const shipped = await call("uma", "read_rows", {
      table: "orders",
      filter: { column: "status", op: "eq", value: "shipped" },
    });
    expect(shipped.rows).toHaveLength(5);
    expect(shipped.more).toBe(false);
  });

  test("a cell under a secret-named key is masked", async () => {
    const read = await call("uma", "read_rows", {
      table: "orders",
      filter: { column: "number", op: "eq", value: "S-1" },
    });
    expect(read.rows[0].api_key).toBe("[redacted]");
    expect(JSON.stringify(read)).not.toContain(ROW_KEY);
    // The console's own route shows the value to someone who may read it.
    const api = await people.uma?.client.get(
      `${ws()}/rows/orders?filter=${encodeURIComponent(JSON.stringify({ column: "number", op: "eq", value: "S-1" }))}`,
    );
    expect(api?.body.items[0].api_key).toBe(ROW_KEY);
  });

  test("under an owner-only policy a member reads and counts only her own rows; data_all:read sees all", async () => {
    const own = await call("nina", "read_rows", { table: "visits", sort: ["pet"] });
    expect(own.rows.map((row: Any) => row.pet)).toEqual(["Biscuit", "Pepper"]);
    const ownCount = await call("nina", "count_rows", { table: "visits" });
    expect(ownCount.items).toEqual([{ by: {}, values: { count: 2 } }]);

    const all = await call("uma", "read_rows", { table: "visits", sort: ["pet"] });
    expect(all.rows.map((row: Any) => row.pet)).toEqual(["Biscuit", "Juniper", "Pepper"]);
    const allCount = await call("uma", "count_rows", { table: "visits" });
    expect(allCount.items).toEqual([{ by: {}, values: { count: 3 } }]);
  });

  test("count_rows groups and totals as the totals route does", async () => {
    const counted = await call("uma", "count_rows", {
      table: "orders",
      groupBy: ["status"],
      measures: ["count", "sum:total"],
    });
    const api = await people.uma?.client.get(
      `${ws()}/aggregate/orders?group=status&measure=count,sum:total`,
    );
    expect(api?.status).toBe(200);
    expect(counted.items).toEqual(api?.body.items);
    const open = counted.items.find((item: Any) => item.by.status === "open");
    expect(open.values.count).toBe(60);
  });

  test("a member without data:read is refused in words that name the table and the permission", async () => {
    const refused = await refusal(call("omar", "read_rows", { table: "orders" }));
    expect(refused.statusCode).toBe(403);
    expect(refused.message).toBe("You may not read rows of `orders`: that needs `data:read`.");
    const counted = await refusal(call("omar", "count_rows", { table: "orders" }));
    expect(counted.message).toBe("You may not read rows of `orders`: that needs `data:read`.");
    // Omar still sees the tables and what they hold.
    const tables = await call("omar", "list_tables", {});
    expect(tables.tables.map((one: Any) => one.name)).toEqual(["notes", "orders", "visits"]);
    const visits = await call("omar", "describe_table", { table: "visits" });
    expect(visits.policy).toContain("owner");
    expect(visits.columns.map((column: Any) => column.name)).toContain("owner_id");
  });

  test("the refusal is the tool's answer, and the loop goes on to answer the person", async () => {
    say(
      "omar reads the orders",
      [{ type: "tool_call", id: "call_omar", name: "read_rows", input: { table: "orders" } }],
      [{ type: "text", text: "You may not read the orders." }],
    );
    const id = await conversation("omar");
    const { status, events } = await ask("omar", id, "omar reads the orders");
    expect(status).toBe(200);
    expect(toolEvents(events).at(-1)).toMatchObject({ name: "read_rows", phase: "failed" });
    expect(lastPrompt()).toContain("You may not read rows of `orders`: that needs `data:read`.");
    expect(
      events
        .filter((one) => one.event === "text")
        .map((one) => one.data.delta)
        .join(""),
    ).toBe("You may not read the orders.");
    expect(events.at(-1)?.event === "saved" || events.some((one) => one.event === "stop")).toBe(
      true,
    );
  }, 30_000);

  test('"how many open orders?" is counted, not read', async () => {
    say(
      "how many open orders?",
      [
        {
          type: "tool_call",
          id: "call_count",
          name: "count_rows",
          input: { table: "orders", filter: { column: "status", op: "eq", value: "open" } },
        },
      ],
      [{ type: "text", text: "There are 60 open orders." }],
    );
    const id = await conversation("uma");
    const { events } = await ask("uma", id, "how many open orders?");
    const used = toolEvents(events).map((one) => one.name);
    expect(used).toContain("count_rows");
    expect(used).not.toContain("read_rows");
    expect(lastPrompt()).toContain('"count":60');
    // The model is offered the reading tools, and told which one counts.
    const offered = (calls.at(-1)?.tools ?? []) as { name: string; description: string }[];
    expect(offered.find((one) => one.name === "read_rows")?.description).toContain("count_rows");
  }, 30_000);
});

// ---------------------------------------------------------------- runs

describe("runs, always masked", () => {
  test("the person's own run that logged a secret shows it redacted, unlike MCP's get_run", async () => {
    const started = await people.uma?.client.post(`${ws()}/runs`, {
      script: "inventory/supplier-check",
      input: { account: "hartley" },
    });
    expect(started?.status, JSON.stringify(started?.body)).toBeLessThan(300);
    const run = await settledRun(started?.body.id as string);
    expect(run.status).toBe("succeeded");

    const read = await call("uma", "read_run", { runId: run.id });
    expect(read.status).toBe("succeeded");
    expect(read.startedBy).toBe("uma");
    expect(read.output.account).toBe("hartley");
    expect(read.output.said).toContain("[redacted]");
    expect(read.log.some((line: Any) => line.message.includes("[redacted]"))).toBe(true);
    expect(JSON.stringify(read)).not.toContain(SUPPLIER_KEY);

    // MCP shows the caller's own run as it is (D13).
    const mcp = (
      await workspaceTools(t.kernel, callerOf("uma"), workspace(), { via: "mcp", mask: "others" })
    ).find((one) => one.name === "get_run");
    if (!mcp) throw new Error("MCP offers no get_run");
    expect(((await mcp.call({ runId: run.id })) as Any).output.said).toContain(SUPPLIER_KEY);

    const listed = await call("uma", "list_runs", { script: "inventory/supplier-check" });
    expect(listed.runs[0]).toMatchObject({ runId: run.id, status: "succeeded", startedBy: "uma" });
    expect(listed.only).toBeUndefined();
  }, 60_000);

  test("someone who may not read runs is shown only their own, and refused another's in words", async () => {
    const theirs = await call("nina", "list_runs", {});
    expect(theirs.runs).toEqual([]);
    expect(theirs.only).toContain("run:read");
    const [first] = (await call("uma", "list_runs", {})).runs;
    const refused = await refusal(call("nina", "read_run", { runId: first.runId }));
    expect(refused.message).toBe(
      `You may not read the run \`${first.runId}\`: that needs \`run:read\`.`,
    );
    const missing = await refusal(call("uma", "read_run", { runId: "not-a-run" }));
    expect(missing.statusCode).toBe(404);
  });
});

// ---------------------------------------------------------------- flow runs and approvals

describe("flow runs and approvals", () => {
  test("a flow run shows the approval a step is held at; list_approvals keeps to its approvers", async () => {
    const started = await alice.post(`${ws()}/flow-runs`, {
      flow: "inventory/reorder",
      input: { sku: "SKU-118", quantity: 400 },
    });
    expect(started.status, JSON.stringify(started.body)).toBeLessThan(300);
    const flowRunId = started.body.id as string;
    let read: Any;
    for (let i = 0; i < 100; i += 1) {
      read = await call("uma", "read_flow_run", { flowRunId });
      if (read.held?.length > 0) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    // One of state and status: the state, which says it waits for a person (#372).
    expect(read.state).toBe("waiting_approval");
    expect(read.status).toBeUndefined();
    expect(read.steps.find((step: Any) => step.node === "approve")).toMatchObject({
      state: "waiting_approval",
      waitsFor: `the approval "${TITLE}"`,
    });
    expect(read.held).toEqual([
      expect.objectContaining({ node: "approve", waitsFor: `the approval "${TITLE}"` }),
    ]);
    const listed = await call("uma", "list_flow_runs", { flow: "inventory/reorder" });
    expect(listed.flow).toBe("inventory/reorder");
    expect(listed.flowRuns[0]).toMatchObject({ flowRunId, state: "waiting_approval" });
    expect(listed.flowRuns[0].flow).toBeUndefined();
    expect(listed.flowRuns[0].status).toBeUndefined();

    // The shared list's list_approvals, as the assistant is given it.
    const approvalsOf = async (who: string) => {
      const tools = await assistantTools(t.kernel, callerOf(who), workspace());
      const list = tools.find((one) => one.name === "list_approvals");
      if (!list) throw new Error(`${who} is not offered list_approvals`);
      return ((await list.call({})) as Any).approvals.map((one: Any) => one.flowRunId);
    };
    expect(await approvalsOf("pat")).toContain(flowRunId);
    expect(await approvalsOf("uma")).not.toContain(flowRunId);
  }, 30_000);

  test("a for-each is summed up: its items counted, the failed ones in full, one step read with `step` (#372)", async () => {
    const started = await alice.post(`${ws()}/flow-runs`, { flow: "ops/each", input: {} });
    expect(started.status, JSON.stringify(started.body)).toBeLessThan(300);
    const flowRunId = started.body.id as string;
    let read: Any;
    for (let i = 0; i < 300; i += 1) {
      read = await call("uma", "read_flow_run", { flowRunId });
      if (!["running", "queued"].includes(read.state)) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    expect(read.state).toBe("succeeded");
    expect(read.steps).toEqual([
      expect.objectContaining({ node: "by_hand", state: "succeeded" }),
      expect.objectContaining({
        node: "each",
        state: "succeeded",
        items: { succeeded: 10, failed: 2 },
      }),
      expect.objectContaining({ node: "done", state: "succeeded", output: { looked_at: 12 } }),
    ]);
    // The two items that failed, in full, and no line per item.
    expect(read.held.map((step: Any) => [step.node, step.item, step.state])).toEqual(
      expect.arrayContaining([
        ["each", "4", "failed"],
        ["each", "9", "failed"],
      ]),
    );
    expect(read.held).toHaveLength(2);
    expect(read.held[0].error).toMatch(/Item (5|10) would not go\./);
    expect(read.held[0].input).toEqual({ n: expect.any(Number) });
    // Twelve items' runs would be most of it: the summary stays small.
    expect(Buffer.byteLength(JSON.stringify(read))).toBeLessThan(3 * 1024);

    const each = await call("uma", "read_flow_run", { flowRunId, step: "each" });
    expect(each.step).toMatchObject({
      node: "each",
      state: "succeeded",
      items: { succeeded: 10, failed: 2 },
    });
    expect([...each.step.heldItems].sort()).toEqual(["4", "9"]);
    const item = await call("uma", "read_flow_run", { flowRunId, step: "each", item: "2" });
    expect(item.step).toMatchObject({
      node: "each",
      item: "2",
      state: "succeeded",
      input: { n: 3 },
      output: { n: 3, done: true },
    });
    const missing = await refusal(call("uma", "read_flow_run", { flowRunId, step: "nowhere" }));
    expect(missing.message).toContain("No step `nowhere` ran in this flow run");
    expect(missing.message).toContain("`each`");
    const noItem = await refusal(
      call("uma", "read_flow_run", { flowRunId, step: "each", item: "99" }),
    );
    expect(noItem.message).toContain("has no item `99`");

    // The runs of its items: twenty unless told, each compact.
    const runs = await call("uma", "list_runs", {});
    expect(runs.runs.length).toBeLessThanOrEqual(RUNS_DEFAULT);
    const [first] = runs.runs;
    expect(Object.keys(first)).not.toContain("createdAt");
    expect(first.startedAt).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
    const one = await call("uma", "list_runs", { script: "ops/flaky", limit: 1 });
    expect(one.script).toBe("ops/flaky");
    expect(one.runs).toHaveLength(1);
    expect(one.runs[0].script).toBeUndefined();
    expect(one.more).toBe(true);
    // A run a flow started says so once.
    expect(one.runs[0]).toMatchObject({ startedBy: "flow" });
    expect(one.runs[0].trigger).toBeUndefined();
  }, 60_000);
});

// ---------------------------------------------------------------- resources

describe("resources", () => {
  test("a renamed path is followed and said; a flow with a draft shows both", async () => {
    const put = (path: string, extra: Record<string, unknown> = {}) =>
      alice.put(`${ws()}/resources/${path}`, {
        kind: "flow",
        schemaVersion: 1,
        ownership: "ui",
        body: FLOW_BODY,
        ...extra,
      });
    expect((await put("ops/tally")).status).toBe(201);
    const moved = await put("ops/count", { renameFrom: "ops/tally" });
    expect(moved.status, JSON.stringify(moved.body)).toBeLessThan(300);
    const drafted = await alice.put(`${ws()}/drafts/ops/count`, {
      kind: "flow",
      schemaVersion: 1,
      body: { ...FLOW_BODY, description: "Counts the day's visits, by pet." },
    });
    expect(drafted.status, JSON.stringify(drafted.body)).toBeLessThan(300);

    // The draft alone, and a line that says it differs from what is deployed (#372).
    const read = await call("uma", "read_resource", { path: "ops/tally" });
    expect(read.path).toBe("ops/count");
    expect(read.moved).toContain("`ops/tally` is now `ops/count`");
    expect(read.version).toBe("draft");
    expect(read.draft).toContain("differs from what is deployed");
    expect(read.draft).toContain('version: "deployed"');
    expect(read.files).toHaveLength(1);
    expect(read.files[0].file).toBe("ops/count.flow.yaml");
    expect(read.files[0].content).toContain("Counts the day's visits, by pet.");
    expect(read.deployed).toBeUndefined();

    const deployed = await call("uma", "read_resource", { path: "ops/count", version: "deployed" });
    expect(deployed.version).toBe("deployed");
    expect(deployed.draft).toContain("differs from this");
    expect(deployed.files[0].content).toContain("Counts the day's visits.");
    expect(deployed.files[0].content).not.toContain("by pet");

    const listed = await call("uma", "list_resources", { query: "ops/count" });
    expect(listed.resources).toEqual([
      { path: "ops/count", kind: "flow", folder: "ops", managedIn: "console", draft: "changes it" },
    ]);
    expect(listed.folders).toBeUndefined();
    const scripts = await call("uma", "list_resources", { kind: "script" });
    expect(scripts.resources.map((one: Any) => one.path)).toEqual([
      "inventory/supplier-check",
      "ops/flaky",
    ]);
  });

  test("folders are listed by their titles, and found by them (decision 0031, section 11)", async () => {
    const titled = await alice.put(`${ws()}/drafts/ops/folder`, {
      kind: "folder",
      schemaVersion: 1,
      title: "Operations",
      body: { description: "What keeps the clinic running." },
    });
    expect(titled.status, JSON.stringify(titled.body)).toBeLessThan(300);
    // "operations" is in no path: the folder's title finds it, and what is in it.
    const listed = await call("uma", "list_resources", { query: "operations" });
    expect(listed.folders).toEqual([{ path: "ops", title: "Operations", file: "ops/folder" }]);
    expect(listed.resources.map((one: Any) => one.path)).toEqual(
      expect.arrayContaining(["ops/count", "ops/flaky"]),
    );
    expect(listed.resources[0]).toMatchObject({ folder: "ops", folderTitle: "Operations" });
    // A folder's file is the folder, not a resource in it.
    expect(listed.resources.some((one: Any) => one.kind === "folder")).toBe(false);
    // Every folder is listed when nothing is asked for; a resource at the top is in none.
    const all = await call("uma", "list_resources", {});
    expect(all.folders.map((one: Any) => one.path)).toEqual(
      expect.arrayContaining(["inventory", "ops"]),
    );
    await alice.delete(`${ws()}/drafts/ops/folder`);
  });

  test("without a draft it is what is deployed, and a draft the same says so (#372)", async () => {
    const plain = await call("uma", "read_resource", { path: "inventory/reorder" });
    expect(plain.version).toBe("deployed");
    expect(plain.draft).toBe("None: this is what is deployed.");
    expect(plain.managedIn).toBe("repository");
    const asDeployed = await call("uma", "read_resource", {
      path: "inventory/reorder",
      version: "deployed",
    });
    expect(asDeployed).toEqual(plain);
  });

  test("a resource's schemas are leaned as tool schemas are, and titles stay (#372)", async () => {
    const body = {
      description: "Books a visit.",
      nodes: {
        by_hand: {
          type: "trigger",
          trigger: {
            type: "manual",
            input: {
              $schema: "https://json-schema.org/draft/2020-12/schema",
              type: "object",
              properties: {
                visit: {
                  type: "string",
                  format: "uuid",
                  pattern:
                    "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$",
                },
                minutes: {
                  type: "integer",
                  minimum: -9007199254740991,
                  maximum: 9007199254740991,
                  title: "Minutes",
                },
                code: { type: "string", pattern: "^[A-Z]{3}$" },
              },
            },
          },
        },
        approve: {
          type: "approval",
          title: "Book it",
          detail: "trigger",
          approvers: { groups: ["practice-managers"] },
        },
      },
      edges: [{ from: "by_hand", to: "approve" }],
    };
    const put = await alice.put(`${ws()}/resources/ops/book`, {
      kind: "flow",
      schemaVersion: 1,
      ownership: "ui",
      body,
    });
    expect(put.status, JSON.stringify(put.body)).toBe(201);
    const [file] = (await call("uma", "read_resource", { path: "ops/book" })).files;
    for (const gone of ["$schema", "9007199254740991", "[0-9a-fA-F]{8}"]) {
      expect(file.content, gone).not.toContain(gone);
    }
    for (const kept of ["format: uuid", "^[A-Z]{3}$", "title: Minutes", "title: Book it"]) {
      expect(file.content, kept).toContain(kept);
    }
  });

  test("`part` reads one step of a flow with its edges, or one column of a table (#372)", async () => {
    const step = await call("uma", "read_resource", { path: "inventory/reorder", part: "approve" });
    expect(step.part).toBe("approve");
    const [file] = step.files;
    expect(file.content).toContain("approve:");
    expect(file.content).toContain(TITLE);
    expect(file.content).not.toContain("by_hand:");
    // The edges in and out of it, and no other.
    expect(file.content).toContain("from: by_hand");
    expect(file.content).toContain("to: place");
    const whole = await call("uma", "read_resource", { path: "inventory/reorder" });
    expect(file.content.length).toBeLessThan(whole.files[0].content.length);

    const column = await call("uma", "read_resource", { path: "notes", part: "visit" });
    expect(column.files[0].content).toContain("references: visits");
    expect(column.files[0].content).not.toContain("text:");

    const missing = await refusal(
      call("uma", "read_resource", { path: "inventory/reorder", part: "nowhere" }),
    );
    expect(missing.message).toContain("There is no step `nowhere` in `inventory/reorder`");
    expect(missing.message).toContain("`approve`");
    const script = await refusal(
      call("uma", "read_resource", { path: "inventory/supplier-check", part: "entry" }),
    );
    expect(script.message).toContain("a step of a flow or a column of a table");
  });

  test("a resource tool is not offered without resource:read, and refused in words if called", async () => {
    expect((await toolsOf("nina")).map((one) => one.name)).not.toContain("read_resource");
    const forNina = await readTools(t.kernel, callerOf("nina"), undefined, {
      conversationId: "00000000-0000-0000-0000-000000000000",
      tenantId: tenant,
    });
    const list = forNina.find((one) => one.name === "list_resources");
    const refused = await refusal(list?.call({ workspace: "dev" }) as Promise<unknown>);
    expect(refused.message).toBe("You may not see what is in `dev`: that needs `resource:read`.");
    const nowhere = await refusal(list?.call({ workspace: "nowhere" }) as Promise<unknown>);
    expect(nowhere.statusCode).toBe(404);
  });

  test("every tool here only reads", async () => {
    for (const one of await toolsOf("uma")) expect(one.effect, one.name).toBe("read");
  });

  test("a provider is not told of each tool's workspace, and a call that names one is still taken (#370)", async () => {
    for (const one of await toolsOf("uma")) {
      const sent = toolSpec(one).inputSchema.properties as Record<string, unknown>;
      expect(Object.keys(sent), one.name).not.toContain("workspace");
      expect(Object.keys(one.inputSchema.properties as object), one.name).toContain("workspace");
    }
    const list = await tool("uma", "list_resources");
    expect(inputProblem(list, { workspace: "dev", kind: "script" })).toBeUndefined();
    expect(inputProblem(list, { workspce: "dev" })).toContain("does not fit its schema");
  });
});
