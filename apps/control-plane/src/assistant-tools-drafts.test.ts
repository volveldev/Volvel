import { readdirSync, readFileSync } from "node:fs";
import { request as httpRequest, type IncomingMessage } from "node:http";
import {
  type AdapterOptions,
  type ProviderAdapter,
  SCRIPTED_KEY,
  type ScriptEvent,
  type ScriptTurn,
  scriptedAdapter,
} from "@volvel/assistant";
import { type Bundle, type BundleManifest, bundleDigest } from "@volvel/manifest";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  changedLines,
  followOrder,
  refusalWords,
  sameJson,
} from "./kernel/assistant/draft-tools.js";
import { PROVIDER_ADAPTERS } from "./kernel/assistant.js";
import { type Client, startTestApp, type TestApp } from "./testing.js";

/**
 * The assistant drafts flows, scripts and tables (#266, decision 0010, 4): through the editors'
 * own save, with every check it makes, each change shown as a diff and saved only at Do it, over
 * the revision it read; and it never deploys.
 */

const PASSWORD = "a-good-long-password";
const CHANGED_WORDS =
  "Someone else saved this draft after you opened it. Reload it, then make your change again.";

// biome-ignore lint/suspicious/noExplicitAny: bodies are inspected freely
type Any = any;

let t: TestApp;
let url: string;
let tenant: string;
let dev: string;
let prod: string;
let alice: Client;
const people: Record<string, { id: string; client: Client }> = {};

// ---------------------------------------------------------------- the stand-in provider

const turns: ScriptTurn[] = [];
const say = (text: string, ...steps: ScriptEvent[][]) => {
  for (const events of steps) turns.push({ when: "contains", text, events });
};
const calls: { tools?: unknown[]; prompt?: { role: string; content: unknown }[] }[] = [];
const standIn = (options: AdapterOptions): ProviderAdapter => ({
  ...scriptedAdapter({
    script: { turns },
    fetch: options.fetch,
    onCall: (c) => calls.push(c as { tools?: unknown[] }),
  }),
  id: "anthropic",
});
const offered = () => (calls.at(-1)?.tools ?? []).map((tool) => (tool as { name: string }).name);
/** The instructions the last step was sent: they end with what the person may do (#390). */
const instructions = () =>
  (calls.at(-1)?.prompt ?? [])
    .filter((message) => message.role === "system")
    .map((message) => message.content)
    .join("\n");
const callOf = (id: string, name: string, input: Record<string, unknown>): ScriptEvent[] => [
  { type: "tool_call", id, name, input: input as never },
];

// ---------------------------------------------------------------- what is there

const LARGE_ORDERS = {
  nodes: {
    by_hand: {
      type: "trigger",
      trigger: {
        type: "manual",
        input: {
          type: "object",
          properties: { total: { type: "number" } },
          required: ["total"],
        },
      },
    },
    check: { type: "branch", cases: [{ name: "large", when: "trigger.total > 5000" }] },
    approve: {
      type: "approval",
      title: "Approve a large order",
      approvers: { groups: ["practice-managers"] },
    },
  },
  edges: [
    { from: "by_hand", to: "check" },
    { from: "check", to: "approve", output: "large" },
  ],
};
const REORDER = {
  nodes: {
    by_hand: { type: "trigger", trigger: { type: "manual" } },
    place: { type: "set", values: { placed: "true" } },
  },
  edges: [{ from: "by_hand", to: "place" }],
};

/** A value with every object's keys, and a flow's edges, in the opposite order: the same flow. */
const backwards = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(backwards);
  if (value === null || typeof value !== "object") return value;
  const record = value as Record<string, unknown>;
  return Object.fromEntries(
    Object.keys(record)
      .reverse()
      .map((key) => [
        key,
        key === "edges" ? (backwards(record[key]) as unknown[]).reverse() : backwards(record[key]),
      ]),
  );
};
const BIG_ORDERS_BACKWARDS = backwards(LARGE_ORDERS) as typeof LARGE_ORDERS;
const BIG_ORDERS_RETITLED = {
  ...BIG_ORDERS_BACKWARDS,
  nodes: {
    ...BIG_ORDERS_BACKWARDS.nodes,
    approve: { ...BIG_ORDERS_BACKWARDS.nodes.approve, title: "Approve a big order" },
  },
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

const clientOf = (who: string) => (who === "alice" ? alice : (people[who]?.client as Client));
const conversation = async (who: string, workspaceId = dev) => {
  const made = await clientOf(who).post(`/tenants/${tenant}/assistant/conversations`, {
    workspaceId,
  });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  return made.body.id as string;
};
const ask = (who: string, id: string, text: string, workspaceId = dev) =>
  post(clientOf(who), `/tenants/${tenant}/assistant/conversations/${id}/messages`, {
    text,
    context: { area: "build", workspaceId },
  });
const decide = (who: string, id: string, actionId: string) =>
  post(clientOf(who), `/tenants/${tenant}/assistant/conversations/${id}/actions/${actionId}`, {
    decision: "do",
  });
const actionOf = (events: Sent[]) => events.find((one) => one.event === "action")?.data;
const toolEvents = (events: Sent[]) =>
  events.filter((one) => one.event === "tool").map((one) => one.data);
/** What the confirmed tool answered, as it was kept for the model. */
const resultOf = async (actionId: string) =>
  (await t.db
    .selectFrom("assistant_action")
    .select(["status", "result"])
    .where("id", "=", actionId)
    .executeTakeFirstOrThrow()) as Any;

const ws = (id = dev) => `/tenants/${tenant}/workspaces/${id}`;
const activeBundle = async () =>
  (
    await t.db
      .selectFrom("workspace")
      .select("active_bundle_id")
      .where("id", "=", dev)
      .executeTakeFirstOrThrow()
  ).active_bundle_id;
const columnsOf = async (name: string) =>
  ((await alice.get(`${ws()}/tables/${name}`)).body.columns as { name: string; status: string }[])
    .filter((column) => column.status === "active")
    .map((column) => column.name)
    .sort();

// ---------------------------------------------------------------- setup

beforeAll(async () => {
  PROVIDER_ADAPTERS.anthropic = standIn;
  t = await startTestApp();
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
  for (const roleId of [roles.tenant_admin, roles.assistant_user]) {
    await t.admin.post(`/tenants/${tenant}/bindings`, {
      principalType: "member",
      principalId: made.body.id,
      roleId,
    });
  }
  await t.admin.delete(`/tenants/${tenant}/access-grants/${grant.body.id}`);
  alice = await t.signIn("alice@fernhill.example", PASSWORD);
  dev = (
    await alice.post(`/tenants/${tenant}/workspaces`, { slug: "dev", name: "Dev", type: "dev" })
  ).body.id;
  prod = (
    await alice.post(`/tenants/${tenant}/workspaces`, {
      slug: "prod",
      name: "Production",
      type: "production",
    })
  ).body.id;

  // Fernhill's suppliers, and a flow made in the console, deployed.
  const saved = [
    await alice.put(`${ws()}/drafts/suppliers`, {
      kind: "table",
      schemaVersion: 1,
      body: { columns: { name: { type: "text" } } },
      create: true,
    }),
    await alice.put(`${ws()}/drafts/inventory/reorder`, {
      kind: "flow",
      schemaVersion: 1,
      body: REORDER,
      create: true,
    }),
  ];
  for (const one of saved) expect(one.status, JSON.stringify(one.body)).toBe(200);
  const deployed = await alice.post(`${ws()}/changes/deploy`, {});
  expect(deployed.status, JSON.stringify(deployed.body)).toBe(201);
  // A flow drafted in the editor, in its author's order, which the assistant rewrites (#356).
  const big = await alice.put(`${ws()}/drafts/inventory/big-orders`, {
    kind: "flow",
    schemaVersion: 1,
    body: LARGE_ORDERS,
    create: true,
  });
  expect(big.status, JSON.stringify(big.body)).toBe(200);
  // A flow the assistant changes in part (#373).
  const patched = await alice.put(`${ws()}/drafts/inventory/patched`, {
    kind: "flow",
    schemaVersion: 1,
    body: LARGE_ORDERS,
    create: true,
  });
  expect(patched.status, JSON.stringify(patched.body)).toBe(200);

  const role = async (name: string, permissions: string[]) => {
    const made = await alice.post(`/tenants/${tenant}/roles`, { name, permissions });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    return made.body.id as string;
  };
  const builder = await role("builder", [
    "*:read",
    "resource:write",
    "code:write",
    "deployment:read",
  ]);
  const flowsOnly = await role("flow_builder", ["*:read", "resource:write"]);
  const reader = await role("reader", ["*:read"]);
  const person = async (name: string, roleId: string) => {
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
    people[name] = {
      id: member.body.id as string,
      client: await t.signIn(`${name}@fernhill.example`, PASSWORD),
    };
  };
  await person("bea", builder); // builds: flows, scripts and tables, and reads deployments
  await person("dan", flowsOnly); // writes resources, but not code
  await person("vic", reader); // reads only
  await person("ida", await role("interface_maker", ["*:read", "interface:write"])); // apps only

  await alice.put(`/tenants/${tenant}/assistant/settings`, {
    provider: "anthropic",
    key: SCRIPTED_KEY,
    model: "scripted-quick",
    enabled: true,
  });

  say(
    "make a flow that asks a manager to approve orders over 5000",
    callOf("call_flow", "draft_resource", {
      kind: "flow",
      path: "inventory/large-orders",
      title: "Large orders",
      body: LARGE_ORDERS,
      create: true,
    }),
    [{ type: "text", text: "The draft is saved. Open it to review and deploy it." }],
  );
  say(
    "make reorder place two",
    callOf("call_reorder", "draft_resource", {
      kind: "flow",
      path: "inventory/reorder",
      body: {
        ...REORDER,
        nodes: { ...REORDER.nodes, place: { type: "set", values: { placed: "2" } } },
      },
    }),
    [{ type: "text", text: "Someone saved it since. Shall I propose it again from theirs?" }],
  );
  say(
    "write big orders backwards",
    callOf("call_backwards", "draft_resource", {
      kind: "flow",
      path: "inventory/big-orders",
      body: BIG_ORDERS_BACKWARDS,
    }),
    [{ type: "text", text: "Nothing changed." }],
  );
  say(
    "retitle the big orders approval",
    callOf("call_retitle", "draft_resource", {
      kind: "flow",
      path: "inventory/big-orders",
      body: BIG_ORDERS_RETITLED,
    }),
    [{ type: "text", text: "Retitled." }],
  );
  say(
    "write a script that adds one",
    callOf("call_script", "draft_resource", {
      kind: "script",
      path: "maths/add-one",
      source: "export default { execute: async (input: { n: number }) => ({ n: input.n + 1 }) };\n",
    }),
    [{ type: "text", text: "Done." }],
  );
  say(
    "add a notes column to suppliers",
    callOf("call_table", "draft_resource", {
      kind: "table",
      path: "suppliers",
      body: { columns: { name: { type: "text" }, notes: { type: "text" } } },
    }),
    [{ type: "text", text: "The draft is saved; deploy it to add the column." }],
  );
  say(
    "draft everything in production",
    [
      ...callOf("call_p1", "draft_resource", {
        kind: "flow",
        path: "inventory/p",
        body: REORDER,
        create: true,
      }),
      ...callOf("call_p2", "draft_resource", {
        kind: "script",
        path: "maths/p",
        source: "export default {};\n",
      }),
      ...callOf("call_p3", "draft_resource", {
        kind: "table",
        path: "p",
        body: { columns: { a: { type: "text" } } },
      }),
    ],
    [{ type: "text", text: "Drafts are made in a dev workspace." }],
  );
  say(
    "retitle the patched approval",
    callOf("call_patch", "draft_resource", {
      kind: "flow",
      path: "inventory/patched",
      changes: [{ set: "nodes.approve.title", to: "Approve a big order" }],
    }),
    [{ type: "text", text: "Retitled by a patch." }],
  );
  say(
    "retitle the patched aprove step",
    callOf("call_patch_bad", "draft_resource", {
      kind: "flow",
      path: "inventory/patched",
      changes: [{ set: "nodes.aprove.title", to: "Approve a big order" }],
    }),
    [{ type: "text", text: "There is no such step." }],
  );
  say(
    "patch the patched flow while alice saves",
    callOf("call_patch_stale", "draft_resource", {
      kind: "flow",
      path: "inventory/patched",
      changes: [{ set: "nodes.approve.approvers.groups", to: ["owners"] }],
    }),
    [{ type: "text", text: "Someone saved it since." }],
  );
  say(
    "patch a notes column onto suppliers",
    callOf("call_patch_table", "draft_resource", {
      kind: "table",
      path: "suppliers",
      changes: [{ add: "columns.notes", value: { type: "text" } }],
    }),
    [{ type: "text", text: "The draft adds the column." }],
  );
  say(
    "a flow that is not a flow",
    callOf("call_bad", "draft_resource", {
      kind: "flow",
      path: "inventory/bad",
      body: {
        nodes: { start: { type: "trigger", trigger: { type: "manual" } } },
        edges: [{ to: 7 }],
      },
    }),
    [{ type: "text", text: "That was not a flow." }],
  );
  // Any kind with a draft, by its path (#376).
  say(
    "reorder every morning",
    callOf("call_schedule", "draft_resource", {
      kind: "schedule",
      path: "inventory/every-morning",
      body: { flow: "inventory/reorder", cron: "0 7 * * 1-5", timezone: "Europe/London" },
      create: true,
    }),
    [{ type: "text", text: "Scheduled, once deployed." }],
  );
  say(
    "a webhook that adds one",
    callOf("call_webhook", "draft_resource", {
      kind: "trigger",
      path: "maths/on-call",
      body: { type: "webhook", script: "maths/add-one" },
      create: true,
    }),
    [{ type: "text", text: "The trigger is drafted." }],
  );
  say(
    "a page about returns",
    callOf("call_doc", "draft_resource", {
      kind: "doc",
      path: "handbook/returns",
      source: "---\ntitle: Returns\n---\n\nParcels come back on Tuesdays.\n",
      create: true,
    }),
    [{ type: "text", text: "The page is drafted." }],
  );
  say(
    "title the inventory folder",
    callOf("call_folder", "draft_resource", {
      kind: "folder",
      // A folder's own path is taken to mean its file, `inventory/folder`.
      path: "inventory",
      title: "Inventory",
      body: { description: "Stock at each clinic.", icon: "package", order: ["reorder"] },
    }),
    [{ type: "text", text: "The folder's file is drafted." }],
  );
  say(
    "a stock dashboard",
    callOf("call_dashboard", "draft_resource", {
      kind: "dashboard",
      path: "ops/stock",
      body: { title: "Stock", widgets: [] },
      create: true,
    }),
    [{ type: "text", text: "The dashboard is drafted." }],
  );
  say(
    "an app maker schedules something",
    callOf("call_ida", "draft_resource", {
      kind: "schedule",
      path: "inventory/ida-schedule",
      body: { flow: "inventory/reorder", cron: "0 7 * * *" },
      create: true,
    }),
    [{ type: "text", text: "That is not yours to draft." }],
  );
}, 90_000);

afterAll(async () => {
  Reflect.deleteProperty(PROVIDER_ADAPTERS, "anthropic");
  await t?.stop();
});

// ---------------------------------------------------------------- drafting a flow

describe("draft_resource", () => {
  test("a new flow: a card with the new file, nothing saved until Do it, then a draft and a link, never a deploy", async () => {
    const before = await activeBundle();
    const id = await conversation("bea");
    const asked = await ask(
      "bea",
      id,
      "make a flow that asks a manager to approve orders over 5000",
    );
    expect(offered()).toContain("draft_resource");
    expect(offered()).not.toContain("draft_flow");
    const action = actionOf(asked.events);
    expect(action).toMatchObject({
      tool: "draft_resource",
      summary:
        "Save a draft of the flow `inventory/large-orders` (new). Nothing changes in the running workspace until someone deploys it.",
    });
    expect(action.diff).toMatchObject({
      kind: "flow",
      path: "inventory/large-orders",
      before: "",
      beforeLabel: "Nothing yet",
      base: { revision: null, create: true },
    });
    expect(action.diff.file).toMatch(/inventory\/large-orders.*\.yaml$/);
    expect(action.diff.after).toContain("approve:");
    // Before Do it, no draft exists.
    expect((await alice.get(`${ws()}/drafts/inventory/large-orders`)).status).toBe(404);

    const done = await decide("bea", id, action.id);
    expect(done.status).toBe(200);
    expect(toolEvents(done.events).map((one) => one.phase)).toEqual(["running", "done"]);
    const draft = await alice.get(`${ws()}/drafts/inventory/large-orders`);
    expect(draft.status).toBe(200);
    expect(draft.body).toMatchObject({
      change: "create",
      title: "Large orders",
      updatedByType: "member",
      updatedById: people.bea?.id,
    });
    const { status, result } = await resultOf(action.id);
    expect(status).toBe("done");
    expect(result.deployed).toBe(false);
    expect(result.saved).toMatchObject({ kind: "flow", path: "inventory/large-orders", new: true });
    // The group is not the tenant's: the editor's own words, at its step, which the link opens.
    expect(result.problems).toContainEqual({
      message:
        "approve asks the group practice-managers, which this tenant does not have. Choose another group, or ask a tenant admin to make it.",
      step: "approve",
    });
    expect(result.link).toBe(
      `/t/${tenant}/workspaces/${dev}/flows/edit/inventory/large-orders?step=approve`,
    );
    expect(typeof result.deploy?.possible).toBe("boolean");
    // Nothing was deployed: the same bundle runs, and the draft waits on the Deploy screen.
    expect(await activeBundle()).toBe(before);
    expect(
      (await alice.get(`${ws()}/drafts`)).body.items.map((one: { path: string }) => one.path),
    ).toContain("inventory/large-orders");
    // Audited as the person, through the assistant.
    const entry = await t.db
      .selectFrom("audit_entry")
      .selectAll()
      .where("action", "=", "resource.draft_saved")
      .where("target_id", "=", "inventory/large-orders")
      .executeTakeFirstOrThrow();
    expect(entry).toMatchObject({ actor_type: "member", actor_id: people.bea?.id });
    expect(entry.details).toMatchObject({
      via: "assistant",
      conversationId: id,
      actionId: action.id,
    });
    // The preview's dry run left no deployment behind.
    expect(
      await t.db
        .selectFrom("audit_entry")
        .select("id")
        .where("workspace_id", "=", dev)
        .where("action", "like", "deployment.%")
        .where("actor_id", "=", people.bea?.id as string)
        .execute(),
    ).toEqual([]);
  }, 60_000);

  test("a draft that moved between the proposal and Do it answers the editor's words, and saves nothing", async () => {
    const first = await alice.put(`${ws()}/drafts/inventory/reorder`, {
      kind: "flow",
      schemaVersion: 1,
      body: REORDER,
    });
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    const id = await conversation("bea");
    const asked = await ask("bea", id, "make reorder place two");
    const action = actionOf(asked.events);
    expect(action.summary).toMatch(
      /^Save a draft of `inventory\/reorder`: \d+ lines? changed\. Nothing changes in the running workspace until someone deploys it\.$/,
    );
    expect(action.diff.base).toEqual({ revision: first.body.revision, create: false });
    expect(action.diff.parts).toEqual(["nodes/place"]);

    // Alice saves in the editor meanwhile.
    const mine = {
      ...REORDER,
      nodes: { ...REORDER.nodes, place: { type: "set", values: { placed: "3" } } },
    };
    const second = await alice.put(`${ws()}/drafts/inventory/reorder`, {
      kind: "flow",
      schemaVersion: 1,
      body: mine,
      revision: first.body.revision,
    });
    expect(second.status, JSON.stringify(second.body)).toBe(200);

    const done = await decide("bea", id, action.id);
    expect(done.status).toBe(200);
    expect(toolEvents(done.events).at(-1)).toMatchObject({
      phase: "failed",
      summary: `draft_resource did not work: ${CHANGED_WORDS}`,
    });
    const now = (await alice.get(`${ws()}/drafts/inventory/reorder`)).body;
    expect(now.revision).toBe(second.body.revision);
    expect(now.body.nodes.place.values.placed).toBe("3");
    expect((await resultOf(action.id)).status).toBe("failed");
  }, 60_000);

  test("a change applied in the open editor is settled as applied, and nothing is saved on the server", async () => {
    const before = (await alice.get(`${ws()}/drafts/inventory/reorder`)).body;
    const id = await conversation("bea");
    const action = actionOf((await ask("bea", id, "make reorder place two")).events);
    // The diff carries what the editor needs to apply it: the parts, and the bodies.
    expect(action.diff.body.after.nodes.place).toEqual({ type: "set", values: { placed: "2" } });
    const applied = await post(
      clientOf("bea"),
      `/tenants/${tenant}/assistant/conversations/${id}/actions/${action.id}`,
      { decision: "applied" },
    );
    expect(applied.status).toBe(200);
    expect(toolEvents(applied.events)).toContainEqual(
      expect.objectContaining({ name: "draft_resource", phase: "done" }),
    );
    const { status, result } = await resultOf(action.id);
    expect(status).toBe("done");
    expect(result).toMatchObject({ applied: "in the editor", deployed: false });
    // The editor's autosave keeps it: the server saved nothing for the assistant.
    expect((await alice.get(`${ws()}/drafts/inventory/reorder`)).body.revision).toBe(
      before.revision,
    );
    // Decided once.
    const again = await post(
      clientOf("bea"),
      `/tenants/${tenant}/assistant/conversations/${id}/actions/${action.id}`,
      { decision: "do" },
    );
    expect(again.status).toBe(409);
  }, 60_000);

  test("a body that is not a flow is refused before anything is proposed", async () => {
    const id = await conversation("bea");
    const asked = await ask("bea", id, "a flow that is not a flow");
    expect(actionOf(asked.events)).toBeUndefined();
    expect(toolEvents(asked.events)).toContainEqual(
      expect.objectContaining({
        name: "draft_resource",
        phase: "failed",
        summary: "draft_resource did not work: The manifest is not valid.",
      }),
    );
    expect((await alice.get(`${ws()}/drafts/inventory/bad`)).status).toBe(404);
  }, 60_000);
});

// ---------------------------------------------------------------- changing part of a body

describe("a change to part of a flow or a table (#373)", () => {
  test("a one-field edit by patch: the same card as a whole body, and Do it saves only that field", async () => {
    const before = (await alice.get(`${ws()}/drafts/inventory/patched`)).body;
    const id = await conversation("bea");
    const action = actionOf((await ask("bea", id, "retitle the patched approval")).events);
    expect(action.summary).toBe(
      "Save a draft of `inventory/patched`: 2 lines changed. Nothing changes in the running workspace until someone deploys it.",
    );
    expect(action.diff.base).toEqual({ revision: before.revision, create: false });
    expect(action.diff.parts).toEqual(["nodes/approve"]);
    const lines = { b: action.diff.before.split("\n"), a: action.diff.after.split("\n") };
    expect(lines.a.filter((line: string, index: number) => line !== lines.b[index])).toEqual([
      expect.stringContaining("title: Approve a big order"),
    ]);

    const done = await decide("bea", id, action.id);
    expect(done.status).toBe(200);
    expect((await resultOf(action.id)).status).toBe("done");
    const now = (await alice.get(`${ws()}/drafts/inventory/patched`)).body;
    expect(now.revision).toBeGreaterThan(before.revision);
    expect(now.body).toEqual({
      ...before.body,
      nodes: {
        ...before.body.nodes,
        approve: { ...before.body.nodes.approve, title: "Approve a big order" },
      },
    });
  }, 60_000);

  test("a path that is not there is refused in words that name what is, and nothing is proposed", async () => {
    const id = await conversation("bea");
    const asked = await ask("bea", id, "retitle the patched aprove step");
    expect(actionOf(asked.events)).toBeUndefined();
    expect(toolEvents(asked.events)).toContainEqual(
      expect.objectContaining({
        name: "draft_resource",
        phase: "failed",
        summary:
          "draft_resource did not work: Change 1 (set `nodes.aprove.title`): `nodes` has no `aprove`. It has `by_hand`, `check` and `approve`. Nothing was changed.",
      }),
    );
  }, 60_000);

  test("a patch over a revision someone saved since is refused at Do it in the editor's words, and saves nothing", async () => {
    const id = await conversation("bea");
    const action = actionOf(
      (await ask("bea", id, "patch the patched flow while alice saves")).events,
    );
    expect(action.diff.parts).toEqual(["nodes/approve"]);
    const current = (await alice.get(`${ws()}/drafts/inventory/patched`)).body;
    const hers = await alice.put(`${ws()}/drafts/inventory/patched`, {
      kind: "flow",
      schemaVersion: 1,
      body: { ...current.body, edges: current.body.edges.slice(0, 1) },
      revision: current.revision,
    });
    expect(hers.status, JSON.stringify(hers.body)).toBe(200);

    const done = await decide("bea", id, action.id);
    expect(toolEvents(done.events).at(-1)).toMatchObject({
      phase: "failed",
      summary: `draft_resource did not work: ${CHANGED_WORDS}`,
    });
    const now = (await alice.get(`${ws()}/drafts/inventory/patched`)).body;
    expect(now.revision).toBe(hers.body.revision);
    expect(now.body.nodes.approve.approvers).toEqual({ groups: ["practice-managers"] });
  }, 60_000);

  test("a table's column added by patch is proposed as the column added", async () => {
    const id = await conversation("bea");
    const action = actionOf((await ask("bea", id, "patch a notes column onto suppliers")).events);
    expect(action.summary).toBe(
      "Save a draft that adds the column `notes` to `suppliers`. Nothing changes in the database until it is deployed.",
    );
    expect(action.diff.parts).toEqual(["columns/notes"]);
  }, 60_000);
});

// ---------------------------------------------------------------- scripts, and who may

describe("draft_resource: a script, and who is offered the tool", () => {
  test("a script: the diff is of its source; Do it saves it and says its schemas are read from the code", async () => {
    const id = await conversation("bea");
    const asked = await ask("bea", id, "write a script that adds one");
    const action = actionOf(asked.events);
    expect(action).toMatchObject({
      tool: "draft_resource",
      summary:
        "Save a draft of the script `maths/add-one` (new). When you press Do it, a worker runs this code to read its input and output. The code can reach what the worker can reach. Nothing else in the running workspace changes until someone deploys it.",
    });
    expect(action.diff).toMatchObject({ file: "maths/add-one.ts", before: "" });
    expect(action.diff.after).toContain("input.n + 1");
    const done = await decide("bea", id, action.id);
    expect(done.status).toBe(200);
    const { result } = await resultOf(action.id);
    expect(result.link).toBe(`/t/${tenant}/workspaces/${dev}/scripts/edit/maths/add-one`);
    expect((await alice.get(`${ws()}/drafts/maths/add-one`)).status).toBe(200);
    // Do it is the person's word: the worker reads the script's input and output from its code.
    expect(result.schemaTaskId).toEqual(expect.any(String));
  }, 60_000);

  test("a member without code:write is refused a script in the editor's words; one without resource:write is not offered the tools", async () => {
    const id = await conversation("dan");
    const asked = await ask("dan", id, "write a script that adds one");
    expect(actionOf(asked.events)).toBeUndefined();
    expect(toolEvents(asked.events)).toContainEqual(
      expect.objectContaining({
        name: "draft_resource",
        phase: "failed",
        summary: expect.stringContaining("code:write"),
      }),
    );

    const other = await conversation("vic");
    await ask("vic", other, "write a script that adds one");
    expect(offered()).not.toContain("draft_resource");
  }, 60_000);
});

describe("a draft keeps the file's order (#356)", () => {
  test("the same flow written in another order changes nothing: no lines, no parts", async () => {
    const id = await conversation("bea");
    const action = actionOf((await ask("bea", id, "write big orders backwards")).events);
    expect(action.summary).toBe(
      "Save a draft of `inventory/big-orders` as it is: nothing in it changes. Nothing changes in the running workspace until someone deploys it.",
    );
    expect(action.diff.parts).toEqual([]);
    expect(action.diff.after).toBe(action.diff.before);
    // What would be saved is in the file's order too.
    expect(Object.keys(action.diff.body.after.nodes)).toEqual(["by_hand", "check", "approve"]);
    expect(action.diff.body.after.edges).toEqual(LARGE_ORDERS.edges);
  }, 60_000);

  test("a one-field edit in another order shows as the one line it changes", async () => {
    const id = await conversation("bea");
    const action = actionOf((await ask("bea", id, "retitle the big orders approval")).events);
    expect(action.summary).toBe(
      "Save a draft of `inventory/big-orders`: 2 lines changed. Nothing changes in the running workspace until someone deploys it.",
    );
    expect(action.diff.parts).toEqual(["nodes/approve"]);
    const before = (action.diff.before as string).split("\n");
    const after = (action.diff.after as string).split("\n");
    expect(after).toHaveLength(before.length);
    const differ = after.filter((line, index) => line !== before[index]);
    expect(differ).toEqual([expect.stringContaining("title: Approve a big order")]);
  }, 60_000);

  test("keys follow the base, new keys last; lists with ids follow the base's ids; other lists keep their order", () => {
    const base = {
      a: 1,
      b: { x: 1, y: 2 },
      items: [{ id: "one" }, { id: "two" }],
      cases: [{ name: "first" }, { name: "second" }],
    };
    const proposed = {
      cases: [{ name: "second" }, { name: "first" }],
      items: [{ id: "three" }, { id: "two" }, { id: "one" }],
      new: true,
      b: { y: 2, x: 1 },
      a: 1,
    };
    const out = followOrder(base, proposed) as Record<string, unknown>;
    expect(JSON.stringify(out)).toBe(
      JSON.stringify({
        a: 1,
        b: { x: 1, y: 2 },
        items: [{ id: "one" }, { id: "two" }, { id: "three" }],
        cases: [{ name: "second" }, { name: "first" }],
        new: true,
      }),
    );
    // A flow's edges say nothing by their order: the base's order of the same edges.
    const edges = [
      { from: "a", to: "b" },
      { from: "b", to: "c", output: "yes" },
    ];
    expect(
      followOrder(
        { edges },
        { edges: [{ to: "d", from: "c" }, { output: "yes", to: "c", from: "b" }, edges[0]] },
        true,
      ),
    ).toEqual({ edges: [edges[0], edges[1], { to: "d", from: "c" }] });
    expect(sameJson({ a: 1, b: { c: 2, d: 3 } }, { b: { d: 3, c: 2 }, a: 1 })).toBe(true);
    expect(sameJson({ a: [1, 2] }, { a: [2, 1] })).toBe(false);
    expect(sameJson({ a: 1 }, { a: 1, b: undefined })).toBe(true);
  });
});

// ---------------------------------------------------------------- tables

describe("draft_resource", () => {
  test("a column added is a draft: not in the database until someone deploys it from the Deploy screen", async () => {
    const before = await activeBundle();
    const id = await conversation("bea");
    const asked = await ask("bea", id, "add a notes column to suppliers");
    const action = actionOf(asked.events);
    expect(action.summary).toBe(
      "Save a draft that adds the column `notes` to `suppliers`. Nothing changes in the database until it is deployed.",
    );
    expect(action.diff).toMatchObject({
      kind: "table",
      beforeLabel: "Deployed",
      parts: ["columns/notes"],
    });
    expect(action.diff.after).toContain("notes");
    const done = await decide("bea", id, action.id);
    expect(done.status).toBe(200);
    expect((await resultOf(action.id)).result.link).toBe(
      `/t/${tenant}/workspaces/${dev}/tables/suppliers?view=definition`,
    );
    expect(await columnsOf("suppliers")).toEqual(["name"]);
    expect(await activeBundle()).toBe(before);
    const drafts = (await alice.get(`${ws()}/drafts`)).body.items;
    expect(drafts).toContainEqual(expect.objectContaining({ path: "suppliers", kind: "table" }));

    // Deployed by a person from the Deploy screen: the column is made.
    const deployed = await alice.post(`${ws()}/changes/deploy`, { paths: ["suppliers"] });
    expect(deployed.status, JSON.stringify(deployed.body)).toBe(201);
    expect(await columnsOf("suppliers")).toEqual(["name", "notes"]);
  }, 60_000);
});

// ---------------------------------------------------------------- production

describe("a production workspace", () => {
  test("the draft tool is not offered, the instructions say why, and nothing is proposed", async () => {
    const id = await conversation("alice", prod);
    const asked = await ask("alice", id, "draft everything in production", prod);
    expect(actionOf(asked.events)).toBeUndefined();
    // Known before trying (#390): a production workspace takes no drafts.
    expect(offered()).not.toContain("draft_resource");
    expect(instructions()).toMatch(
      /No, as this is a production workspace[^:]*: draft flows, tables, models, schedules and triggers; draft scripts;/,
    );
    expect(
      await t.db
        .selectFrom("assistant_action")
        .select("id")
        .where("conversation_id", "=", id)
        .execute(),
    ).toEqual([]);
  }, 60_000);
});

// ---------------------------------------------------------------- never a deploy

describe("never a deploy", () => {
  test("no assistant tool reaches the deploy code except through the preview's dry run", () => {
    const sources = [
      ...readdirSync(new URL("./kernel/assistant/", import.meta.url)).map(
        (name) => new URL(`./kernel/assistant/${name}`, import.meta.url),
      ),
      ...readdirSync(new URL("./kernel/tools/", import.meta.url)).map(
        (name) => new URL(`./kernel/tools/${name}`, import.meta.url),
      ),
    ].filter((file) => file.pathname.endsWith(".ts") && !file.pathname.endsWith(".test.ts"));
    expect(sources.length).toBeGreaterThan(4);
    for (const file of sources) {
      const text = readFileSync(file, "utf8");
      for (const word of [
        "deployDrafts",
        "deployBundle",
        "deployConsoleManaged",
        "changes/deploy",
        "promote(",
        "/promotions",
      ]) {
        expect(text.includes(word), `${file.pathname} names ${word}`).toBe(false);
      }
    }
    // The one way in is the preview, which always throws its dry run away.
    const drafts = readFileSync(new URL("./kernel/drafts.ts", import.meta.url), "utf8");
    const preview = drafts.slice(drafts.indexOf("export async function previewDrafts"));
    expect(preview.indexOf("deployDrafts(")).toBeGreaterThan(0);
    expect(preview.indexOf("throw new DryRun()")).toBeGreaterThan(preview.indexOf("deployDrafts("));
    expect(drafts.match(/deployDrafts\(/g)).toHaveLength(1);
  });

  test("lines changed, as the diff counts them", () => {
    expect(changedLines("", "a\nb")).toBe(2);
    expect(changedLines("a\nb\nc", "a\nB\nc")).toBe(2);
    expect(changedLines("a\nb", "a\nb")).toBe(0);
    expect(changedLines("a\nb\nc", "a\nc")).toBe(1);
  });

  test("a deploy's refusal, said as the editor says it", () => {
    expect(
      refusalWords({
        path: "inventory/large-orders (flow) /body/nodes/approve/title",
        message: "must NOT have fewer than 1 characters",
      }),
    ).toBe("inventory/large-orders: approve, title: must NOT have fewer than 1 characters");
    expect(refusalWords({ path: "/body/edges/0", message: "names nothing" })).toBe(
      "Connection 1: names nothing",
    );
  });
});

// ---------------------------------------------------------------- any kind, by its path (#376)

describe("draft_resource: any kind with a draft", () => {
  test("a schedule: its card says it starts runs on its own once deployed; Do it saves the draft", async () => {
    const id = await conversation("bea");
    const action = actionOf((await ask("bea", id, "reorder every morning")).events);
    expect(action).toMatchObject({
      tool: "draft_resource",
      summary:
        "Save a draft of the schedule `inventory/every-morning` (new). Nothing changes in the running workspace until someone deploys it.",
    });
    expect(action.diff).toMatchObject({
      kind: "schedule",
      file: expect.stringContaining("inventory/every-morning"),
      reaches: [
        "It starts the flow `inventory/reorder` on its own, at `0 7 * * 1-5` (Europe/London).",
      ],
      link: `/t/${tenant}/workspaces/${dev}/resources/edit/schedule/inventory/every-morning`,
    });
    expect((await alice.get(`${ws()}/drafts/inventory/every-morning`)).status).toBe(404);
    expect((await decide("bea", id, action.id)).status).toBe(200);
    const { result } = await resultOf(action.id);
    expect(result).toMatchObject({
      saved: { kind: "schedule", path: "inventory/every-morning", new: true },
      deployed: false,
      onceDeployed: [expect.stringContaining("on its own")],
    });
    expect((await alice.get(`${ws()}/drafts/inventory/every-morning`)).status).toBe(200);
  }, 60_000);

  test("a webhook trigger: the card says it opens a public address, and nothing says the address", async () => {
    const id = await conversation("bea");
    const action = actionOf((await ask("bea", id, "a webhook that adds one")).events);
    expect(action.diff.reaches).toEqual([
      "It opens a public address. Anyone who has the address can call it to start the script `maths/add-one`. Requests are not checked for a signature.",
    ]);
    expect((await decide("bea", id, action.id)).status).toBe(200);
    const { result } = await resultOf(action.id);
    expect(result.saved).toMatchObject({ kind: "trigger", path: "maths/on-call" });
    const said = JSON.stringify({ action, result });
    expect(said).not.toContain("/hooks/");
    expect(said).not.toContain(t.config.publicUrl);
  }, 60_000);

  test("a page of documentation is given as its file; a dashboard as its body", async () => {
    const id = await conversation("bea");
    const doc = actionOf((await ask("bea", id, "a page about returns")).events);
    expect(doc.diff).toMatchObject({
      kind: "doc",
      after: expect.stringContaining("Parcels come back on Tuesdays."),
      link: `/t/${tenant}/workspaces/${dev}/docs/edit/handbook/returns`,
    });
    expect(doc.summary).toContain("page of documentation `handbook/returns` (new)");
    expect((await decide("bea", id, doc.id)).status).toBe(200);
    expect((await alice.get(`${ws()}/drafts/handbook/returns`)).body.body).toEqual({
      source: "---\ntitle: Returns\n---\n\nParcels come back on Tuesdays.\n",
    });

    const other = await conversation("bea");
    const board = actionOf((await ask("bea", other, "a stock dashboard")).events);
    expect(board.diff).toMatchObject({
      kind: "dashboard",
      link: `/t/${tenant}/workspaces/${dev}/dashboards/at/ops/stock`,
    });
    expect(board.diff.reaches).toBeUndefined();
    expect((await decide("bea", other, board.id)).status).toBe(200);
    expect((await alice.get(`${ws()}/drafts/ops/stock`)).body.kind).toBe("dashboard");
  }, 60_000);

  test("a folder's file: its title, description, icon and order, linked to its folder's page (decision 0031)", async () => {
    const id = await conversation("bea");
    const action = actionOf((await ask("bea", id, "title the inventory folder")).events);
    expect(action.diff).toMatchObject({
      kind: "folder",
      file: "inventory/folder.yaml",
      link: `/t/${tenant}/workspaces/${dev}/resources/f/inventory`,
    });
    expect(action.summary).toContain("folder file `inventory/folder`");
    expect((await decide("bea", id, action.id)).status).toBe(200);
    const saved = (await alice.get(`${ws()}/drafts/inventory/folder`)).body;
    expect(saved).toMatchObject({
      kind: "folder",
      title: "Inventory",
      body: { description: "Stock at each clinic.", icon: "package", order: ["reorder"] },
    });
  }, 60_000);

  test("someone who may write only interfaces is offered those kinds alone, and another is never proposed", async () => {
    const id = await conversation("ida");
    const asked = await ask("ida", id, "an app maker schedules something");
    const tool = (calls.at(-2)?.tools ?? calls.at(-1)?.tools ?? []).find(
      (one) => (one as { name: string }).name === "draft_resource",
    ) as { inputSchema: { properties: { kind: { enum: string[] } } } } | undefined;
    expect(tool?.inputSchema.properties.kind.enum).toEqual(["app", "interface"]);
    // A kind the schema does not offer is never proposed, nor saved.
    expect(actionOf(asked.events)).toBeUndefined();
    expect((await alice.get(`${ws()}/drafts/inventory/ida-schedule`)).status).toBe(404);
  }, 60_000);
});

// ---------------------------------------------------------------- kept in the repository

describe("a resource kept in the repository (#462)", () => {
  /** A bundle as `volvel deploy` builds it from TypeScript: a script and a flow defined in code. */
  const fromRepository = (): Bundle => {
    const manifests: BundleManifest[] = [
      {
        kind: "script",
        schemaVersion: 1,
        path: "reminders/send",
        ownership: "code",
        source: { file: "src/scripts.ts", generated: false },
        body: {
          entry: "send",
          input: { type: "object" },
          output: { type: "object" },
          timeoutSeconds: 30,
          retries: { limit: 2, delaySeconds: 10, backoff: false },
          uses: { connections: [], secrets: [], variables: [] },
        },
      },
      { kind: "flow", schemaVersion: 1, path: "reminders/daily", ownership: "code", body: REORDER },
    ];
    const unsigned = {
      // Format 4 carries the file that defines it (`source`).
      formatVersion: 4 as const,
      sdkVersion: "0.9.0",
      core: { min: "0.0.0", below: "99.0.0" },
      manifests,
      code: "export const send = { execute: async () => ({ sent: 0 }) };\n",
      assets: [],
    };
    return { ...unsigned, digest: bundleDigest(unsigned) };
  };
  const KEPT = "is kept in the repository, in `src/scripts.ts`, and is changed there and deployed";
  /** What the tools answered in the last reply, as the model was sent it. */
  const answered = () => JSON.stringify(calls.at(-1)?.prompt ?? []);

  beforeAll(async () => {
    const uploaded = await alice.post(`${ws()}/bundles`, fromRepository());
    expect(uploaded.status, JSON.stringify(uploaded.body)).toBeLessThan(300);
    const deployed = await alice.post(`${ws()}/deployments`, { bundleId: uploaded.body.id });
    expect(deployed.status, JSON.stringify(deployed.body)).toBe(201);
    say(
      "may i change how often reminders send retries",
      [
        ...callOf("call_can_kept", "can_i", { action: "draft", path: "reminders/send" }),
        ...callOf("call_describe_kept", "describe", { path: "reminders/send" }),
      ],
      [{ type: "text", text: "It is kept in the repository." }],
    );
    say(
      "make reminders send retry three times",
      callOf("call_kept", "draft_resource", {
        kind: "script",
        path: "reminders/send",
        changes: [{ set: "retries.limit", to: 3 }],
      }),
      [{ type: "text", text: "Change it in the repository." }],
    );
    say(
      "place three daily reminders",
      callOf("call_kept_flow", "draft_resource", {
        kind: "flow",
        path: "reminders/daily",
        changes: [{ set: "nodes.place.values.placed", to: "3" }],
      }),
      [{ type: "text", text: "Done." }],
    );
  }, 60_000);

  test("can_i and describe say it is changed in the repository, before any draft is tried; the instructions say it once", async () => {
    const id = await conversation("bea");
    const asked = await ask("bea", id, "may i change how often reminders send retries");
    expect(actionOf(asked.events)).toBeUndefined();
    expect(toolEvents(asked.events).filter((one) => one.phase === "failed")).toEqual([]);
    const said = answered();
    // can_i's `why` and describe's `mayNot.draft`, in the same words, naming the file.
    expect(said.split(`it ${KEPT}`).length - 1).toBe(2);
    expect(said).toContain(
      "it is kept in the repository, in `src/scripts.ts`, and is removed there",
    );
    expect(said).toMatch(/managedIn\\*":\\*"repository/);
    expect(instructions()).toContain(
      "A resource kept in the repository (managedIn: repository) is changed there and deployed, never drafted here.",
    );
  }, 60_000);

  test("draft_resource refuses a change to it in those words, naming the file, not with the manifest's error", async () => {
    const id = await conversation("bea");
    const asked = await ask("bea", id, "make reminders send retry three times");
    expect(actionOf(asked.events)).toBeUndefined();
    const failed = toolEvents(asked.events).find((one) => one.name === "draft_resource");
    expect(failed).toMatchObject({ phase: "failed" });
    // A script the repository built without its source cannot be taken over: no such hint.
    expect(failed.summary).toBe(
      `draft_resource did not work: \`reminders/send\` ${KEPT}: the assistant does not draft it.`,
    );
    expect((await alice.get(`${ws()}/drafts/reminders/send`)).status).toBe(404);
  }, 60_000);

  test("a flow kept in the repository is refused too, with the take-over its editor offers; once a person takes it over, it is drafted", async () => {
    const id = await conversation("bea");
    const asked = await ask("bea", id, "place three daily reminders");
    expect(actionOf(asked.events)).toBeUndefined();
    expect(toolEvents(asked.events)).toContainEqual(
      expect.objectContaining({
        name: "draft_resource",
        phase: "failed",
        summary:
          "draft_resource did not work: `reminders/daily` is kept in the repository, and is changed there and deployed: the assistant does not draft it. To change it in the console instead, a person takes it over in its editor.",
      }),
    );

    // Alice takes it over in the flow editor, by saving a draft of it.
    const taken = await alice.put(`${ws()}/drafts/reminders/daily`, {
      kind: "flow",
      schemaVersion: 1,
      body: REORDER,
    });
    expect(taken.status, JSON.stringify(taken.body)).toBe(200);
    const again = await conversation("bea");
    const action = actionOf((await ask("bea", again, "place three daily reminders")).events);
    expect(action).toMatchObject({ tool: "draft_resource" });
    expect(action.summary).toContain("Save a draft of `reminders/daily`");
  }, 60_000);
});
