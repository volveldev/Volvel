import { readFileSync } from "node:fs";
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
import { readTools } from "./kernel/assistant/read-tools.js";
import { PROVIDER_ADAPTERS } from "./kernel/assistant.js";
import { check, checkMany } from "./kernel/authorize.js";
import type { WorkspaceRef } from "./kernel/http.js";
import { shortened } from "./kernel/tools/words.js";
import {
  type Caller,
  type WorkspaceToolOptions,
  workspaceTools,
} from "./kernel/tools/workspace-tools.js";
import { type Client, startTestApp, type TestApp } from "./testing.js";

/**
 * The assistant operates with MCP's own write tools (#265, decision 0010): one list for both,
 * each write said in the platform's words and done only when the person presses Do it, as the
 * person, marked `via: "assistant"`; and every run the assistant reads is masked, the person's
 * own included, because it is sent to a provider.
 */

const PASSWORD = "a-good-long-password";
const SUPPLIER_KEY = "sk-hartley-7f3a9c11e2";
const TITLE = "Order 40 × SKU-118 from Hartley's";

// biome-ignore lint/suspicious/noExplicitAny: bodies are inspected freely
type Any = any;

let t: TestApp;
let url: string;
let tenant: string;
let dev: string;
let alice: Client;
let worker: Worker;
let working: Promise<unknown>;
let line: string;
const people: Record<string, { id: string; client: Client }> = {};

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
const offered = () => (calls.at(-1)?.tools ?? []).map((tool) => (tool as { name: string }).name);

// ---------------------------------------------------------------- what is deployed

const script = (
  path: string,
  entry: string,
  extra: Record<string, unknown> = {},
): BundleManifest => ({
  kind: "script",
  schemaVersion: 1,
  path,
  ownership: "code",
  body: {
    entry,
    input: { type: "object" },
    output: { type: "object" },
    timeoutSeconds: 30,
    retries: { limit: 0, delaySeconds: 0, backoff: false },
    uses: { connections: [], secrets: [], variables: [] },
    ...extra,
  },
});
const ORDER_INPUT = {
  type: "object",
  properties: {
    sku: { type: "string", description: "The supplier's product code." },
    quantity: { type: "integer", exclusiveMinimum: 0, description: "How many to order." },
  },
  required: ["sku", "quantity"],
  additionalProperties: false,
};

const RESTOCK_INPUT = {
  type: "object",
  properties: {
    line: { type: "string", format: "uuid", "x-row-of": "stock_lines", title: "Stock line" },
    quantity: { type: "integer" },
  },
  required: ["line", "quantity"],
};

function bundle(): Bundle {
  const unsigned = {
    formatVersion: 5 as const,
    sdkVersion: "0.5.0",
    core: { min: "0.0.0", below: "99.0.0" },
    manifests: [
      {
        kind: "table",
        schemaVersion: 1,
        path: "stock_lines",
        ownership: "code" as const,
        body: { columns: { name: { type: "text", required: true } }, display: "name" },
      },
      {
        kind: "flow",
        schemaVersion: 1,
        path: "inventory/restock",
        ownership: "code" as const,
        body: {
          description: "Restocks one line of stock.",
          nodes: {
            by_hand: { type: "trigger", trigger: { type: "manual", input: RESTOCK_INPUT } },
            place: { type: "set", values: { placed: "trigger.quantity" } },
          },
          edges: [{ from: "by_hand", to: "place" }],
        },
      },
      script("inventory/quote", "quote", {
        description: "Asks the supplier what an order would cost.",
        input: ORDER_INPUT,
      }),
      script("inventory/supplier-check", "supplierCheck", {
        description: "Signs in to the supplier.",
        input: {
          type: "object",
          properties: { account: { type: "string" }, api_key: { type: "string" } },
          required: ["account"],
        },
        uses: { connections: [], secrets: ["SUPPLIER_KEY"], variables: [] },
      }),
      {
        kind: "flow",
        schemaVersion: 1,
        path: "inventory/reorder",
        ownership: "code" as const,
        body: {
          description: "Places an order for low stock. A large one waits for a practice manager.",
          nodes: {
            by_hand: { type: "trigger", trigger: { type: "manual", input: ORDER_INPUT } },
            route: { type: "branch", cases: [{ name: "large", when: "trigger.quantity > 100" }] },
            approve: {
              type: "approval",
              title: TITLE,
              detail: "trigger",
              approvers: { groups: ["practice-managers"] },
            },
            place: { type: "set", values: { placed: "trigger.quantity" } },
          },
          edges: [
            { from: "by_hand", to: "route" },
            { from: "route", to: "approve", output: "large" },
            { from: "route", to: "place", output: "otherwise" },
            { from: "approve", to: "place", output: "approved" },
          ],
        },
      },
    ],
    code:
      "export const quote = { execute: async (input) => ({ unit_price: 945, total: 945 * input.quantity }) };\n" +
      "export const supplierCheck = { execute: async (input, ctx) => {\n" +
      '  const key = await ctx.secret("SUPPLIER_KEY");\n' +
      '  return { said: "Signed in with " + key, token: "t-live-55501", account: input.account };\n' +
      "} };\n",
  };
  return { ...unsigned, digest: bundleDigest(unsigned) };
}

// ---------------------------------------------------------------- the stream

interface Sent {
  event: string;
  data: Any;
}

/** Posts to a reply route and reads its stream to the end. */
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
    context: { area: "operate", workspaceId: dev },
  });
const decide = (who: string, id: string, actionId: string) =>
  post(
    people[who]?.client as Client,
    `/tenants/${tenant}/assistant/conversations/${id}/actions/${actionId}`,
    { decision: "do" },
  );
const actionOf = (events: Sent[]) => events.find((one) => one.event === "action")?.data;
const toolEvents = (events: Sent[]) =>
  events.filter((one) => one.event === "tool").map((one) => one.data);

const ws = () => `/tenants/${tenant}/workspaces/${dev}`;
const workspace = (): WorkspaceRef => ({ id: dev, tenantId: tenant }) as WorkspaceRef;

/** A member's `Caller`, to call the shared list directly: checked as they are, writing nothing. */
const callerOf = (who: string): Caller => {
  const principal = { type: "member" as const, id: people[who]?.id as string };
  return {
    principal,
    allowed: async (permission, target) =>
      (await check(t.db, principal, permission, target)).allowed,
    allowedMany: async (permission, targets) =>
      (await checkMany(t.db, principal, permission, targets)).map((one) => one.allowed),
    authorize: async () => undefined,
    mutate: async () => {
      throw new Error("Nothing is written here.");
    },
  };
};
const ASSISTANT: WorkspaceToolOptions = { via: "assistant", mask: "always" };
const MCP: WorkspaceToolOptions = { via: "mcp", mask: "others" };
const toolsOf = async (who: string, options = ASSISTANT) =>
  workspaceTools(t.kernel, callerOf(who), workspace(), options);
/** The script's or flow's own tool, as the assistant's `run` or `start` resolves its path (#371). */
const resolvedOf = async (
  who: string,
  name: "run" | "start",
  path: string,
  input: Record<string, unknown> = {},
) => {
  const tool = (await toolsOf(who)).find((one) => one.name === name);
  return (await tool?.resolve?.({ path, input }))?.tool;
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

  const lines = await alice.post(`${ws()}/rows/stock_lines`, {
    rows: [{ name: "Gastrointestinal diet, canine, 27.5 lb bag" }],
  });
  expect(lines.status, JSON.stringify(lines.body)).toBe(201);
  line = lines.body.items?.[0]?.id ?? lines.body.rows?.[0]?.id;
  expect(line, JSON.stringify(lines.body)).toBeTruthy();

  const role = async (name: string, permissions: string[]) => {
    const made = await alice.post(`/tenants/${tenant}/roles`, { name, permissions });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    return made.body.id as string;
  };
  const operator = await role("operator", [
    "*:read",
    "run:write",
    "flow_run:write",
    "approval:write",
  ]);
  const runner = await role("script_runner", ["*:read", "run:write"]);
  const managers = (await alice.post(`/tenants/${tenant}/groups`, { name: "practice-managers" }))
    .body.id as string;
  const person = async (name: string, roleId: string, manager: boolean) => {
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
    if (manager) {
      await alice.put(`/tenants/${tenant}/groups/${managers}/members/${member.body.id}`);
    }
    people[name] = {
      id: member.body.id as string,
      client: await t.signIn(`${name}@fernhill.example`, PASSWORD),
    };
  };
  await person("uma", operator, true); // a practice manager, who may do all of it
  await person("ray", operator, false); // may decide approvals, but is not a practice manager
  await person("nina", runner, false); // may run scripts, and not start flows

  await alice.put(`/tenants/${tenant}/assistant/settings`, {
    provider: "anthropic",
    key: SCRIPTED_KEY,
    model: "scripted-quick",
    enabled: true,
  });
  const credential = await alice.post(`/tenants/${tenant}/worker-credentials`, { name: "test" });
  worker = new Worker({ url, token: credential.body.token, claimWaitSeconds: 1 });
  working = worker.run();

  say(
    "start inventory/reorder for SKU-118, 40",
    [
      {
        type: "tool_call",
        id: "call_start",
        name: "start",
        input: { path: "inventory/reorder", input: { sku: "SKU-118", quantity: 40 } },
      },
    ],
    [{ type: "text", text: "The order is placed." }],
  );
  say(
    "restock the stock line",
    [
      {
        type: "tool_call",
        id: "call_restock",
        name: "start",
        input: { path: "inventory/restock", input: { line, quantity: 5 } },
      },
    ],
    [{ type: "text", text: "Restocked." }],
  );
  say(
    "quote SKU-118",
    [
      {
        type: "tool_call",
        id: "call_quote",
        name: "run",
        input: { path: "inventory/quote", input: { sku: "SKU-118", quantity: 40 } },
      },
    ],
    [{ type: "text", text: "It comes to $378.00." }],
  );
  say(
    "nina reorders",
    [
      {
        type: "tool_call",
        id: "call_nina",
        name: "start",
        input: { path: "inventory/reorder", input: { sku: "SKU-118", quantity: 40 } },
      },
    ],
    [{ type: "text", text: "You may not start inventory/reorder, so I did not." }],
  );
}, 90_000);

afterAll(async () => {
  Reflect.deleteProperty(PROVIDER_ADAPTERS, "anthropic");
  worker?.stop();
  await working;
  await t?.stop();
});

// ---------------------------------------------------------------- one list, its writes marked

describe("the shared list", () => {
  test("runs, starts and decisions are the writes, and every other tool only reads", async () => {
    const tools = await toolsOf("uma");
    const writes = tools.filter((tool) => tool.effect !== "read").map((tool) => tool.name);
    // One run and one start for every script and flow (#371); MCP keeps a tool for each.
    expect(writes.sort()).toEqual(["decide_approval", "run", "start"]);
    const mcp = (await toolsOf("uma", MCP)).filter((tool) => tool.effect !== "read");
    expect(mcp.map((tool) => tool.name).sort()).toEqual([
      "decide_approval",
      "run_inventory__quote",
      "run_inventory__supplier_check",
      "start_inventory__reorder",
      "start_inventory__restock",
    ]);
    expect(tools.find((tool) => tool.name === "decide_approval")?.effect).toBe("decide");
    for (const tool of tools) {
      if (tool.effect === "read") expect(tool.describe, tool.name).toBeUndefined();
      else if (tool.resolve) expect(tool.describe, tool.name).toBeUndefined();
      else expect(tool.describe, tool.name).toBeTypeOf("function");
    }
    // What run and start resolve to says what it will do.
    const quote = await resolvedOf("uma", "run", "inventory/quote", {
      sku: "SKU-118",
      quantity: 1,
    });
    expect(quote?.describe).toBeTypeOf("function");
  });

  test("a tool that writes (calls mutate) is marked as a write and says what it will do", () => {
    // Read from the source, so a new tool cannot be added that writes and is not marked.
    const source = readFileSync(
      new URL("./kernel/tools/workspace-tools.ts", import.meta.url),
      "utf8",
    );
    const pushed = source.split(/tools\.push\(\{|byResource\.set\(resource\.id, \{/).slice(1);
    expect(pushed.length).toBeGreaterThanOrEqual(8);
    for (const one of pushed) {
      // The renamed alias copies its tool, and so its effect and summary.
      if (one.trimStart().startsWith("...current")) continue;
      const effect = one.match(/effect: "(\w+)"/)?.[1];
      expect(effect, one.slice(0, 120)).toBeDefined();
      if (one.includes(".mutate(")) {
        expect(effect, one.slice(0, 120)).not.toBe("read");
        expect(one, one.slice(0, 120)).toContain("describe:");
      }
    }
  });

  test("the assistant is not offered the retry key: a confirmed action's id is its key; MCP keeps it", async () => {
    const run = (await toolsOf("uma")).find((tool) => tool.name === "run");
    const mine = await resolvedOf("uma", "run", "inventory/quote", { sku: "SKU-118", quantity: 4 });
    const mcp = (await toolsOf("uma", MCP)).find((tool) => tool.name === "run_inventory__quote");
    expect(Object.keys((run?.inputSchema.properties ?? {}) as object)).toEqual(["path", "input"]);
    expect(Object.keys((mine?.inputSchema.properties ?? {}) as object)).toEqual([
      "sku",
      "quantity",
    ]);
    expect(run?.description).not.toContain("idempotencyKey");
    expect(Object.keys((mcp?.inputSchema.properties ?? {}) as object)).toContain("idempotencyKey");
    expect(mcp?.description).toContain("Pass idempotencyKey to make a retry safe.");
  });
});

describe("what each write says it will do", () => {
  test("a run and a start, in the platform's words", async () => {
    const given = { sku: "SKU-118", quantity: 40 };
    const quote = await resolvedOf("uma", "run", "inventory/quote", given);
    expect(await quote?.describe?.(given)).toEqual({
      summary: "Run `inventory/quote` with sku SKU-118, quantity 40.",
    });
    const reorder = await resolvedOf("uma", "start", "inventory/reorder", given);
    expect(await reorder?.describe?.(given)).toEqual({
      summary: "Start `inventory/reorder` with sku SKU-118, quantity 40.",
    });
    // MCP's tool says the same, though MCP never asks for it.
    const mcp = (await toolsOf("uma", MCP)).find((tool) => tool.name === "run_inventory__quote");
    expect(
      await mcp?.describe?.({ sku: "SKU-118", quantity: 40, idempotencyKey: "retry-1" }),
    ).toEqual({ summary: "Run `inventory/quote` with sku SKU-118, quantity 40." });
  });

  test("a row named by its ID is said by its display value and its ID; a row that is not found keeps its ID", async () => {
    const restock = await resolvedOf("uma", "start", "inventory/restock", { line, quantity: 5 });
    // The sentence cuts a long value; the card's list below it shows it whole.
    expect((await restock?.describe?.({ line, quantity: 5 }))?.summary).toBe(
      `Start \`inventory/restock\` with line ${shortened(`Gastrointestinal diet, canine, 27.5 lb bag (${line})`)}, quantity 5.`,
    );
    const gone = "01a235a7-82da-720f-8e35-ac24bda0179e";
    expect(await restock?.describe?.({ line: gone, quantity: 5 })).toEqual({
      summary: `Start \`inventory/restock\` with line ${gone}, quantity 5.`,
    });
    // Someone who may not read the table keeps the ID.
    const blind = await workspaceTools(
      t.kernel,
      { ...callerOf("uma"), allowed: async (permission) => permission === "flow_run:write" },
      workspace(),
      ASSISTANT,
    );
    const start = blind.find((tool) => tool.name === "start");
    const resolved = await start?.resolve?.({
      path: "inventory/restock",
      input: { line, quantity: 5 },
    });
    expect(await resolved?.tool.describe?.({ line, quantity: 5 })).toEqual({
      summary: `Start \`inventory/restock\` with line ${line}, quantity 5.`,
    });
  });

  test("the card and its details name the row as label (id), and still do when it is read again", async () => {
    const id = await conversation("uma");
    const asked = await ask("uma", id, "restock the stock line");
    const action = actionOf(asked.events);
    expect(action.summary).toBe(
      `Start \`inventory/restock\` with line ${shortened(`Gastrointestinal diet, canine, 27.5 lb bag (${line})`)}, quantity 5.`,
    );
    const read = await people.uma?.client.get(`/tenants/${tenant}/assistant/conversations/${id}`);
    const shown = read?.body.actions.find((one: Any) => one.id === action.id);
    expect(shown.inputs).toEqual([
      { name: "line", value: `Gastrointestinal diet, canine, 27.5 lb bag (${line})` },
      { name: "quantity", value: "5" },
    ]);
    // What is kept to run is the ID, untouched.
    const kept = await t.db
      .selectFrom("assistant_action")
      .select("input")
      .where("id", "=", action.id)
      .executeTakeFirstOrThrow();
    expect(kept.input).toEqual({ path: "inventory/restock", input: { line, quantity: 5 } });
    // A row that is not there keeps its ID in the details.
    await t.db
      .updateTable("assistant_action")
      .set({
        input: JSON.stringify({
          path: "inventory/restock",
          input: { line: "01a235a7-82da-720f-8e35-ac24bda0179e", quantity: 5 },
        }),
      })
      .where("id", "=", action.id)
      .execute();
    const again = await people.uma?.client.get(`/tenants/${tenant}/assistant/conversations/${id}`);
    expect(again?.body.actions[0].inputs[0]).toEqual({
      name: "line",
      value: "01a235a7-82da-720f-8e35-ac24bda0179e",
    });
  });

  test("a secret-named input is redacted, a long one shortened, and nothing is raw JSON", async () => {
    const signIn = await resolvedOf("uma", "run", "inventory/supplier-check", { account: "a" });
    const describe = signIn?.describe;
    if (!describe) throw new Error("The script's tool says nothing of what it will do.");
    const { summary } = await describe({
      account: "x".repeat(120),
      api_key: "sk-live-abcdef",
      options: { region: "eu", password: "hunter2" },
    });
    expect(summary).toBe(
      // A mark inside a value is escaped: the card draws "password [redacted]".
      `Run \`inventory/supplier-check\` with account ${"x".repeat(79)}…, api_key [redacted], options (region eu, password \\[redacted]).`,
    );
    expect(summary).not.toMatch(/[{}"]/);
  });

  test("an approval, approved or rejected with a comment, by its title, flow and step", async () => {
    const started = await alice.post(`${ws()}/flow-runs`, {
      flow: "inventory/reorder",
      input: { sku: "SKU-118", quantity: 400 },
    });
    expect(started.status, JSON.stringify(started.body)).toBeLessThan(300);
    const flowRunId = started.body.id as string;
    await waitForApproval(flowRunId);
    const decideTool = (await toolsOf("uma")).find((tool) => tool.name === "decide_approval");
    expect(
      await decideTool?.describe?.({ flowRunId, node: "approve", decision: "approve" }),
    ).toEqual({
      summary: `Approve "${TITLE}" in \`inventory/reorder\`, step \`approve\`.`,
    });
    expect(
      await decideTool?.describe?.({
        flowRunId,
        node: "approve",
        decision: "reject",
        comment: "Price too high",
      }),
    ).toEqual({
      summary: `Reject "${TITLE}" in \`inventory/reorder\`, step \`approve\` with the comment "Price too high".`,
    });
    // Someone the step does not let decide is not shown its title.
    const forRay = (await toolsOf("ray")).find((tool) => tool.name === "decide_approval");
    expect(await forRay?.describe?.({ flowRunId, node: "approve", decision: "approve" })).toEqual({
      summary: `Approve step \`approve\` of the flow run \`${flowRunId}\`.`,
    });
  });
});

async function waitForApproval(flowRunId: string) {
  for (let i = 0; i < 100; i += 1) {
    const step = await t.db
      .selectFrom("step_run")
      .select("status")
      .where("flow_run_id", "=", flowRunId)
      .where("node_id", "=", "approve")
      .executeTakeFirst();
    if (step?.status === "waiting") return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("The approval did not start waiting.");
}

// ---------------------------------------------------------------- through the loop

describe("through the assistant", () => {
  test("a start waits on its card; Do it starts exactly one, as the member, via the assistant", async () => {
    const id = await conversation("uma");
    const before = await t.db
      .selectFrom("flow_run")
      .select("id")
      .where("workspace_id", "=", dev)
      .where("flow_path", "=", "inventory/reorder")
      .execute();
    const asked = await ask("uma", id, "start inventory/reorder for SKU-118, 40");
    const action = actionOf(asked.events);
    expect(action).toMatchObject({
      tool: "start",
      summary: "Start `inventory/reorder` with sku SKU-118, quantity 40.",
    });
    const runs = () =>
      t.db
        .selectFrom("flow_run")
        .select(["id", "trigger_detail", "started_by_id"])
        .where("workspace_id", "=", dev)
        .where("flow_path", "=", "inventory/reorder")
        .where(
          "id",
          "not in",
          before.length > 0
            ? before.map((one) => one.id)
            : ["00000000-0000-0000-0000-000000000000"],
        )
        .execute();
    expect(await runs()).toEqual([]);

    const done = await decide("uma", id, action.id);
    expect(done.status).toBe(200);
    expect(toolEvents(done.events).map((one) => one.phase)).toEqual(["running", "done"]);
    const started = await runs();
    expect(started).toHaveLength(1);
    expect(started[0]?.started_by_id).toBe(people.uma?.id);
    expect(started[0]?.trigger_detail).toEqual({
      via: "assistant",
      conversationId: id,
      actionId: action.id,
    });
    const [entry] = await t.db
      .selectFrom("audit_entry")
      .selectAll()
      .where("action", "=", "flow_run.started")
      .where("target_id", "=", started[0]?.id as string)
      .execute();
    expect(entry).toMatchObject({ actor_type: "member", actor_id: people.uma?.id });
    expect(entry?.details).toMatchObject({
      flow: "inventory/reorder",
      via: "assistant",
      conversationId: id,
      actionId: action.id,
    });
    // The audit log says it on the entry's own line, in the words a decision says it with (#358).
    const audited = (await alice.get(`/tenants/${tenant}/audit/${entry?.id}`)).body;
    expect(audited).toMatchObject({ actorType: "member", viaLabel: "via AI assistant" });
    const listed = (
      await alice.get(`/tenants/${tenant}/audit?action=flow_run.started&target=${started[0]?.id}`)
    ).body;
    expect(listed.items.map((one: { viaLabel: string | null }) => one.viaLabel)).toEqual([
      "via AI assistant",
    ]);
    // The run says where it came from to whoever reads it.
    const read = (await alice.get(`${ws()}/flow-runs/${started[0]?.id}`)).body;
    expect(JSON.stringify(read)).toContain('"via":"assistant"');
    expect(lastPrompt()).toContain("succeeded");
  }, 60_000);

  test("a run of a script: its card, then one run, its trigger saying the assistant", async () => {
    const id = await conversation("uma");
    const asked = await ask("uma", id, "quote SKU-118 for me");
    const action = actionOf(asked.events);
    expect(action.summary).toBe("Run `inventory/quote` with sku SKU-118, quantity 40.");
    expect(
      await t.db
        .selectFrom("run")
        .select("id")
        .where("idempotency_key", "=", `assistant:${people.uma?.id}:${action.id}`)
        .execute(),
    ).toEqual([]);
    const done = await decide("uma", id, action.id);
    expect(done.status).toBe(200);
    const [run] = await t.db
      .selectFrom("run")
      .select(["id", "trigger_type", "trigger_detail", "started_by_id"])
      .where("idempotency_key", "=", `assistant:${people.uma?.id}:${action.id}`)
      .execute();
    expect(run).toMatchObject({
      trigger_type: "manual",
      trigger_detail: { via: "assistant", conversationId: id, actionId: action.id },
      started_by_id: people.uma?.id,
    });
    const shown = (await people.uma?.client.get(`${ws()}/runs/${run?.id}`))?.body;
    expect(shown.trigger).toMatchObject({ type: "manual", via: "assistant", conversationId: id });
  }, 60_000);

  test("a member who may not start the flow is not offered it, and is told so when they ask", async () => {
    // Nina may start no flow at all, so she is not offered start; run is hers.
    expect((await toolsOf("nina")).map((tool) => tool.name)).not.toContain("start");
    const id = await conversation("nina");
    const asked = await ask("nina", id, "nina reorders SKU-118");
    expect(offered()).not.toContain("start");
    expect(offered()).toContain("run");
    expect(actionOf(asked.events)).toBeUndefined();
    expect(lastPrompt()).toContain("There is no tool start, or the person may not use it.");
    const text = asked.events
      .filter((one) => one.event === "text")
      .map((one) => one.data.delta)
      .join("");
    expect(text).toBe("You may not start inventory/reorder, so I did not.");
  }, 60_000);

  test("an approval: someone the step does not name is refused at Do it; a practice manager rejects it", async () => {
    const started = await alice.post(`${ws()}/flow-runs`, {
      flow: "inventory/reorder",
      input: { sku: "SKU-118", quantity: 400 },
    });
    const flowRunId = started.body.id as string;
    await waitForApproval(flowRunId);
    say(`ray approves ${flowRunId}`, [
      {
        type: "tool_call",
        id: "call_ray",
        name: "decide_approval",
        input: { flowRunId, node: "approve", decision: "approve" },
      },
    ]);
    say(`uma rejects ${flowRunId}`, [
      {
        type: "tool_call",
        id: "call_uma",
        name: "decide_approval",
        input: { flowRunId, node: "approve", decision: "reject", comment: "Price too high" },
      },
    ]);

    const rays = await conversation("ray");
    const proposed = actionOf((await ask("ray", rays, `ray approves ${flowRunId}`)).events);
    expect(proposed.tool).toBe("decide_approval");
    const refused = await decide("ray", rays, proposed.id);
    const failed = toolEvents(refused.events).find((one) => one.phase === "failed");
    expect(failed?.summary).toBe(
      "decide_approval did not work: Only the practice-managers group may decide this approval.",
    );
    const still = await t.db
      .selectFrom("step_run")
      .select("status")
      .where("flow_run_id", "=", flowRunId)
      .where("node_id", "=", "approve")
      .executeTakeFirstOrThrow();
    expect(still.status).toBe("waiting");

    const umas = await conversation("uma");
    const rejecting = actionOf((await ask("uma", umas, `uma rejects ${flowRunId}`)).events);
    expect(rejecting.summary).toBe(
      `Reject "${TITLE}" in \`inventory/reorder\`, step \`approve\` with the comment "Price too high".`,
    );
    const done = await decide("uma", umas, rejecting.id);
    expect(toolEvents(done.events).map((one) => one.phase)).toEqual(["running", "done"]);
    const step = await t.db
      .selectFrom("step_run")
      .select(["decided_via", "decided_by", "output_name"])
      .where("flow_run_id", "=", flowRunId)
      .where("node_id", "=", "approve")
      .executeTakeFirstOrThrow();
    expect(step).toEqual({
      decided_via: "assistant",
      decided_by: people.uma?.id,
      output_name: "refused",
    });
    // Read as the approver: a step that names its approvers is shown to them.
    const list = await people.uma?.client.get(`${ws()}/approvals/decided`);
    expect(list?.status, JSON.stringify(list?.body)).toBe(200);
    const decided = list?.body.items.find((one: Any) => one.flowRunId === flowRunId);
    expect(decided).toMatchObject({ via: "assistant", approved: false, comment: "Price too high" });
    // #351: one line says who and how, and the run's own step says the same.
    expect(decided.decidedBy.text).toMatch(/ decided via AI assistant$/);
    const run = await people.uma?.client.get(`${ws()}/flow-runs/${flowRunId}`);
    expect(run?.body.steps.find((one: Any) => one.node === "approve")?.decided).toBe(
      decided.decidedBy.text,
    );
    const [entry] = await t.db
      .selectFrom("audit_entry")
      .selectAll()
      .where("action", "=", "approval.rejected")
      .where("target_id", "=", flowRunId)
      .execute();
    expect(entry).toMatchObject({ actor_type: "member", actor_id: people.uma?.id });
    expect(entry?.details).toMatchObject({
      via: "assistant",
      conversationId: umas,
      actionId: rejecting.id,
    });
  }, 60_000);
});

describe("what the assistant reads of a run", () => {
  test("the person's own run is masked before it reaches the provider; over MCP it is not (D13)", async () => {
    const started = await people.uma?.client.post(`${ws()}/runs`, {
      script: "inventory/supplier-check",
      input: { account: "hartley" },
    });
    expect(started?.status, JSON.stringify(started?.body)).toBeLessThan(300);
    const run = await settledRun(started?.body.id as string);
    expect(run.status).toBe("succeeded");

    say(
      `check run ${run.id}`,
      [{ type: "tool_call", id: "call_check", name: "read_run", input: { runId: run.id } }],
      [{ type: "text", text: "It signed in." }],
    );
    const id = await conversation("uma");
    await ask("uma", id, `check run ${run.id}`);
    const sent = lastPrompt();
    expect(sent).toContain("hartley");
    expect(sent).toContain("[redacted]");
    expect(sent).not.toContain(SUPPLIER_KEY);
    expect(sent).not.toContain("t-live-55501");
    const kept = JSON.stringify(
      await t.db
        .selectFrom("assistant_message")
        .select("parts")
        .where("conversation_id", "=", id)
        .execute(),
    );
    expect(kept).not.toContain(SUPPLIER_KEY);

    // Over MCP, the caller's own run is given as it is, as before.
    const getRun = (await toolsOf("uma", MCP)).find((tool) => tool.name === "get_run");
    const own = (await getRun?.call({ runId: run.id })) as Any;
    expect(own.output).toMatchObject({
      said: `Signed in with ${SUPPLIER_KEY}`,
      token: "t-live-55501",
    });
  }, 60_000);
});

// ---------------------------------------------------------------- one run tool, by path

describe("run, start and describe take the path (#371)", () => {
  test("an input that does not fit is the tool's error, every problem in words, and no card is drawn", async () => {
    say("quote it wrongly", [
      {
        type: "tool_call",
        id: "call_wrong",
        name: "run",
        input: { path: "inventory/quote", input: { sku: 118 } },
      },
    ]);
    const id = await conversation("uma");
    const asked = await ask("uma", id, "quote it wrongly");
    expect(actionOf(asked.events)).toBeUndefined();
    const prompt = lastPrompt();
    expect(prompt).toContain(
      "The input for `inventory/quote` does not fit what it takes, so nothing was run:",
    );
    expect(prompt).toContain("quantity");
    expect(prompt).toContain("describe says what it takes.");
  }, 60_000);

  test("a path that is missing, of the other kind, or not the person's to start is refused by path", async () => {
    const start = (await toolsOf("uma")).find((tool) => tool.name === "start");
    await expect(start?.resolve?.({ path: "inventory/nothing" })).rejects.toThrow(
      "There is no script or flow `inventory/nothing` in this workspace.",
    );
    await expect(start?.resolve?.({ path: "inventory/quote" })).rejects.toThrow(
      "`inventory/quote` is a script: run it with run.",
    );
    // Someone who may start inventory/restock only is offered start, and refused the rest.
    const restock = (
      await t.db
        .selectFrom("resource")
        .select("id")
        .where("workspace_id", "=", dev)
        .where("path", "=", "inventory/restock")
        .executeTakeFirstOrThrow()
    ).id;
    const some = await workspaceTools(
      t.kernel,
      {
        ...callerOf("uma"),
        allowedMany: async (permission, targets) =>
          targets.map((one) => permission === "flow_run:write" && one.resourceId === restock),
      },
      workspace(),
      ASSISTANT,
    );
    const narrow = some.find((tool) => tool.name === "start");
    expect(some.map((tool) => tool.name)).not.toContain("run");
    expect(
      (await narrow?.resolve?.({ path: "inventory/restock", input: { line, quantity: 1 } }))?.tool
        .resourceId,
    ).toBe(restock);
    await expect(narrow?.resolve?.({ path: "inventory/reorder" })).rejects.toThrow(
      "The person may not start `inventory/reorder`: that needs `flow_run:write`.",
    );
  });

  test("describe says what a path does, what it takes, and whether the person may run, draft or delete it", async () => {
    const of = async (who: string, path: string) =>
      (await toolsOf(who)).find((tool) => tool.name === "describe")?.call({ path });
    expect(await of("uma", "inventory/quote")).toEqual({
      path: "inventory/quote",
      kind: "script",
      description: "Asks the supplier what an order would cost.",
      managedIn: "repository",
      input: ORDER_INPUT,
      may: ["run"],
      // It is defined in the repository's code: changed there, whoever asks (#462), before what
      // Uma, who operates and does not build, lacks (#390).
      mayNot: {
        draft: "it is kept in the repository, and is changed there and deployed",
        delete: "it is kept in the repository, and is removed there",
      },
    });
    expect(await of("nina", "inventory/reorder")).toMatchObject({
      path: "inventory/reorder",
      kind: "flow",
      may: [],
      mayNot: { start: "it needs `flow_run:write`" },
    });
    await expect(of("uma", "inventory/nothing")).rejects.toThrow(
      "There is no script or flow `inventory/nothing` in this workspace.",
    );
  });

  test("a renamed path is followed to what it names now, while its alias lasts", async () => {
    const quote = await t.db
      .selectFrom("resource")
      .select(["id", "tenant_id"])
      .where("workspace_id", "=", dev)
      .where("path", "=", "inventory/quote")
      .executeTakeFirstOrThrow();
    await t.db
      .insertInto("resource_alias")
      .values({
        workspace_id: dev,
        path: "inventory/price",
        tenant_id: quote.tenant_id,
        resource_id: quote.id,
        kind: "script",
        expires_at: new Date(Date.now() + 86_400_000),
      })
      .execute();
    try {
      const given = { sku: "SKU-118", quantity: 2 };
      const renamed = await resolvedOf("uma", "run", "inventory/price", given);
      expect(renamed?.resourceId).toBe(quote.id);
      expect(await renamed?.describe?.(given)).toEqual({
        summary: "Run `inventory/quote` with sku SKU-118, quantity 2.",
      });
      const described = await (await toolsOf("uma"))
        .find((tool) => tool.name === "describe")
        ?.call({ path: "inventory/price" });
      expect(described).toMatchObject({ path: "inventory/quote", renamedFrom: "inventory/price" });
    } finally {
      await t.db
        .deleteFrom("resource_alias")
        .where("workspace_id", "=", dev)
        .where("path", "=", "inventory/price")
        .execute();
    }
  });
});

test("list_resources marks what the person may run or start here (#371)", async () => {
  const listed = async (who: string) => {
    const tools = await readTools(t.kernel, callerOf(who), workspace(), {
      conversationId: "00000000-0000-0000-0000-000000000000",
      tenantId: tenant,
    });
    const answer = (await tools.find((tool) => tool.name === "list_resources")?.call({})) as {
      resources: { path: string; may?: string }[];
    };
    return Object.fromEntries(answer.resources.map((one) => [one.path, one.may]));
  };
  expect(await listed("uma")).toMatchObject({
    "inventory/quote": "run",
    "inventory/reorder": "start",
  });
  // Nina runs scripts and starts no flow.
  const nina = await listed("nina");
  expect(nina["inventory/quote"]).toBe("run");
  expect(nina["inventory/reorder"]).toBeUndefined();
});
