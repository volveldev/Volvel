import { request as httpRequest, type IncomingMessage } from "node:http";
import {
  type AdapterOptions,
  type ProviderAdapter,
  SCRIPTED_KEY,
  type ScriptEvent,
  type ScriptTurn,
  scriptedAdapter,
} from "@volvel/assistant";
import { type BundleManifest, bundleDigest } from "@volvel/manifest";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { readTools } from "./kernel/assistant/read-tools.js";
import type { AssistantTool, Caller } from "./kernel/assistant/tools.js";
import { PROVIDER_ADAPTERS } from "./kernel/assistant.js";
import { check, checkMany } from "./kernel/authorize.js";
import { backfillWords } from "./kernel/backfill.js";
import { forbidden } from "./kernel/errors.js";
import { runModelJobs, settleModelJobs } from "./kernel/pipelines.js";
import { byModel } from "./kernel/tools/run-models.js";
import { type Client, startTestApp, type TestApp } from "./testing.js";

/**
 * The assistant and 0.11's pipelines (#531): `draft_resource` drafts an extract, a code model, an
 * incremental and a history model with the same one tool, and makes a model incremental with a
 * patch; `run` backfills a range as an operate action, on a card that says its slices and models
 * first, run by itself in Auto only when each model is listed; and `describe_table` names where
 * a code model's rows start, so the assistant follows a table back to it and stops there.
 */

const PASSWORD = "a-good-long-password";

// biome-ignore lint/suspicious/noExplicitAny: bodies are inspected freely
type Any = any;

let t: TestApp;
let url: string;
let tenant: string;
let dev: string;
let alice: Client;
let aliceId: string;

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
const call = (id: string, name: string, input: Record<string, unknown>): ScriptEvent[] => [
  { type: "tool_call", id, name, input: input as never },
];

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

const ws = () => `/tenants/${tenant}/workspaces/${dev}`;
const conversation = async (mode?: "auto") => {
  const made = await alice.post(`/tenants/${tenant}/assistant/conversations`, {
    workspaceId: dev,
    ...(mode ? { mode } : {}),
  });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  return made.body.id as string;
};
const ask = (id: string, text: string) =>
  post(alice, `/tenants/${tenant}/assistant/conversations/${id}/messages`, {
    text,
    context: { area: "build", workspaceId: dev },
  });
const decide = (id: string, actionId: string) =>
  post(alice, `/tenants/${tenant}/assistant/conversations/${id}/actions/${actionId}`, {
    decision: "do",
  });
const actionsOf = (events: Sent[]) =>
  events.filter((one) => one.event === "action").map((one) => one.data);
const actionOf = (events: Sent[]) => actionsOf(events)[0];
const resultOf = async (actionId: string) =>
  (await t.db
    .selectFrom("assistant_action")
    .select(["status", "result", "summary", "auto"])
    .where("id", "=", actionId)
    .executeTakeFirstOrThrow()) as Any;
/** What the provider was told last: the tool's answer to the call it made. */
const lastPrompt = () => JSON.stringify(calls.at(-1)?.prompt);

const callerOf = (): Caller => {
  const principal = { type: "member" as const, id: aliceId };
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
const read = async (name: string, input: Record<string, unknown>) => {
  const tools: AssistantTool[] = await readTools(t.kernel, callerOf(), {
    id: dev,
    tenantId: tenant,
    slug: "dev",
  });
  const found = tools.find((one) => one.name === name);
  if (!found) throw new Error(`alice is not offered ${name}`);
  return (await found.call(input)) as Any;
};

const manifest = (kind: string, path: string, body: Record<string, unknown>): BundleManifest => ({
  kind,
  schemaVersion: 1,
  path,
  ownership: "code",
  body,
});

/** Visits by day, a model that adds them up by day and clinic, reading only new days, and one that totals it. */
const DAILY = "select day, clinic, sum(fee) as fees\nfrom visits\ngroup by day, clinic";
const BY_DAY = "select day, count(*) as visits\nfrom visits\ngroup by day";
const TOTALS = 'select clinic, sum(fees) as fees\nfrom "reports/daily"\ngroup by clinic';
const MANIFESTS = [
  manifest("table", "visits", {
    columns: { day: { type: "date" }, clinic: { type: "text" }, fee: { type: "number" } },
  }),
  manifest("connection", "supplier", { connector: "http" }),
  manifest("data_source", "old-records", { connector: "postgres" }),
  manifest("model", "reports/daily", {
    sql: DAILY,
    writeMode: "merge",
    mergeKey: ["day", "clinic"],
    incremental: { by: "day" },
  }),
  manifest("model", "reports/totals", { sql: TOTALS }),
  manifest("model", "reports/plain", {
    sql: "select clinic, count(*) as visits\nfrom visits\ngroup by clinic",
  }),
  // A code model: its rows come from the supplier's API, by its code.
  manifest("model", "supplies/orders", {
    language: "typescript",
    entry: "orders",
    output: {
      type: "object",
      properties: { order_id: { type: "string" }, total: { type: "integer" } },
      "x-order": ["order_id", "total"],
    },
    uses: { connections: ["supplier"] },
    writeMode: "merge",
    mergeKey: ["order_id"],
  }),
  manifest("model", "supplies/totals", {
    sql: 'select count(*) as orders, sum(total) as total\nfrom "supplies/orders"',
  }),
];

const VISIT_CODE = `import { raw, type ScriptContext } from "@volvel/sdk";

export const output = raw({ key: "order_id", from: "id" });

export default async function* (ctx: ScriptContext) {
  const api = await ctx.connection("supplier");
  yield* (await api.get("/orders")).json() as Record<string, unknown>[];
}
`;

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
  aliceId = made.body.id;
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

  const unsigned = {
    formatVersion: 1 as const,
    sdkVersion: "0.5.0",
    core: { min: "0.0.0", below: "99.0.0" },
    manifests: MANIFESTS,
    code: "export const orders = {};",
  };
  const stored = await alice.post(`${ws()}/bundles`, {
    ...unsigned,
    digest: bundleDigest(unsigned),
  });
  expect([200, 201], JSON.stringify(stored.body)).toContain(stored.status);
  const deployed = await alice.post(`${ws()}/deployments`, { bundleId: stored.body.id });
  expect(deployed.status, JSON.stringify(deployed.body)).toBe(201);
  // A model made in the console, which the assistant may change: the repository's are changed there.
  const byDay = await alice.put(`${ws()}/drafts/reports/by_day`, {
    kind: "model",
    schemaVersion: 1,
    body: { sql: BY_DAY, writeMode: "merge", mergeKey: ["day"] },
    create: true,
  });
  expect(byDay.status, JSON.stringify(byDay.body)).toBe(200);
  const applied = await alice.post(`${ws()}/changes/deploy`, { paths: ["reports/by_day"] });
  expect(applied.status, JSON.stringify(applied.body)).toBe(201);

  await alice.put(`/tenants/${tenant}/assistant/settings`, {
    provider: "anthropic",
    key: SCRIPTED_KEY,
    model: "scripted-quick",
    enabled: true,
  });

  say(
    "copy the visits from the old records nightly",
    call("call_extract", "draft_resource", {
      kind: "model",
      path: "old/visits",
      body: {
        description: "The old records' visits, copied each night.",
        extract: { source: "old-records", table: "visit", rename: { updated_at: "changed_at" } },
        writeMode: "merge",
        mergeKey: ["visit_no"],
        incremental: { by: "changed_at" },
        triggers: [{ type: "schedule", cron: "0 2 * * *", timezone: "America/Los_Angeles" }],
      },
      create: true,
    }),
    [{ type: "text", text: "The extract is drafted." }],
  );
  say(
    "land the supplier orders as json and flatten them",
    [
      ...call("call_code", "draft_resource", {
        kind: "model",
        path: "supplies/raw_orders",
        source: VISIT_CODE,
        body: { uses: { connections: ["supplier"] }, writeMode: "merge", mergeKey: ["order_id"] },
        create: true,
      }),
      ...call("call_flat", "draft_resource", {
        kind: "model",
        path: "supplies/order_lines",
        body: {
          sql: "select order_id, payload ->> 'status' as status\nfrom \"supplies/raw_orders\"",
        },
        create: true,
      }),
    ],
    [{ type: "text", text: "Both are drafted." }],
  );
  say(
    "keep the history of each clinic's visits count",
    call("call_history", "draft_resource", {
      kind: "model",
      path: "reports/plain_history",
      body: {
        sql: "select clinic, count(*) as visits\nfrom visits\ngroup by clinic",
        writeMode: "history",
        mergeKey: ["clinic"],
      },
      create: true,
    }),
    [{ type: "text", text: "The history model is drafted." }],
  );
  say(
    "make the by day model incremental",
    call("call_incremental", "draft_resource", {
      kind: "model",
      path: "reports/by_day",
      changes: [{ set: "incremental", to: { by: "day", lookback: "2 days" } }],
    }),
    [{ type: "text", text: "Proposed." }],
  );
  say(
    "partition the by day model by month",
    call("call_partition", "draft_resource", {
      kind: "model",
      path: "reports/by_day",
      changes: [
        { set: "incremental", to: { by: "day" } },
        { set: "partition", to: "month" },
        { set: "keep", to: "24 months" },
      ],
    }),
    [{ type: "text", text: "Proposed." }],
  );
  say(
    "rerun march for the daily model",
    call("call_backfill", "run", {
      path: "reports/daily",
      downstream: true,
      range: { from: "2026-03-01", to: "2026-03-31", slice: "week" },
    }),
    [{ type: "text", text: "The backfill waits for you." }],
  );
  say(
    "rerun march for the plain model",
    call("call_plain", "run", {
      path: "reports/plain",
      range: { from: "2026-03-01", to: "2026-03-31" },
    }),
    [{ type: "text", text: "It cannot be backfilled." }],
  );
  say(
    "run the empty pipeline",
    call("call_empty", "run", { path: "nothing/here", pipeline: true }),
    [{ type: "text", text: "Said." }],
  );
  say(
    "run the daily model to the plain one",
    call("call_to", "run", { path: "reports/daily", to: ["reports/plain"] }),
    [{ type: "text", text: "Said." }],
  );
  say(
    "run a model that is not there",
    call("call_none", "run", { path: "reports/gone", downstream: true }),
    [{ type: "text", text: "Said." }],
  );
  say(
    "run the orders of the supplier",
    call("call_unbound", "run", { path: "supplies/orders", downstream: true }),
    [{ type: "text", text: "Said." }],
  );
  say("run the daily model for me", call("call_bob", "run", { path: "reports/daily" }), [
    { type: "text", text: "Said." },
  ]);
  say(
    "backfill ten years by day",
    call("call_long", "run", {
      path: "reports/daily",
      range: { from: "2016-01-01", to: "2026-01-01" },
    }),
    [{ type: "text", text: "Too long." }],
  );
}, 90_000);

afterAll(async () => {
  await settleModelJobs(t?.kernel);
  Reflect.deleteProperty(PROVIDER_ADAPTERS, "anthropic");
  await t?.stop();
});

describe("draft_resource drafts each kind of model with one tool (#531)", () => {
  test("an extract: the source's table, its key, its watermark and a schedule, checked as the editor checks it; Do it saves a draft, never a deploy", async () => {
    const id = await conversation();
    const action = actionOf((await ask(id, "copy the visits from the old records nightly")).events);
    expect(action).toMatchObject({ tool: "draft_resource" });
    expect(action.summary).toMatch(/^Save a draft of the model `old\/visits` \(new\)\./);
    expect(action.diff.model).toMatchObject({
      writeMode: "merge",
      mergeKey: ["visit_no"],
      incremental: { by: "changed_at" },
      extract: { source: "old-records", table: "visit" },
    });
    expect(action.diff.model.code).toBeUndefined();
    // The schedule it starts once deployed is said on the card.
    expect(action.diff.reaches).toEqual([
      "It starts a run of the model `old/visits` on its own, at `0 2 * * *` (America/Los_Angeles).",
    ]);
    expect(action.diff.after).toContain("extract:");
    expect(action.diff.after).toContain("cron: 0 2 * * *");
    expect((await decide(id, action.id)).status).toBe(200);
    const { status, result } = await resultOf(action.id);
    expect(status).toBe("done");
    expect(result).toMatchObject({
      saved: { kind: "model", path: "old/visits", new: true },
      deployed: false,
      link: `/t/${tenant}/workspaces/${dev}/pipelines/edit/old/visits`,
    });
    // The check every deploy runs: the source is not bound here, which a dev workspace deploys
    // with a warning (#574), so it is not among what a deploy would refuse.
    expect(result.problems.map((one: Any) => one.message).join(" ")).not.toMatch(/old-records/);
    expect((await alice.get(`${ws()}/resources/old/visits`)).status).toBe(404);
  }, 60_000);

  test("JSON landed by a code model and flattened by SQL: two cards, the code model's with its code and what it uses", async () => {
    const id = await conversation();
    const [code, flat] = actionsOf(
      (await ask(id, "land the supplier orders as json and flatten them")).events,
    );
    expect(code.summary).toMatch(/^Save a draft of the model `supplies\/raw_orders` \(new\)\./);
    expect(code.diff.model).toMatchObject({
      writeMode: "merge",
      mergeKey: ["order_id"],
      code: { connections: ["supplier"], sources: [] },
    });
    // Its diff is the two files the repository keeps: the YAML, then the code.
    expect(code.diff.after).toContain("language: typescript");
    expect(code.diff.after).toContain("supplies/raw_orders.model.ts");
    expect(code.diff.after).toContain('raw({ key: "order_id"');
    expect(code.diff.body.after).toMatchObject({
      language: "typescript",
      source: { language: "typescript", code: VISIT_CODE },
    });
    expect(code.diff.body.after.sql).toBeUndefined();
    expect(flat.diff.model).toMatchObject({
      writeMode: "replace",
      inputs: ["supplies/raw_orders"],
    });

    expect((await decide(id, code.id)).status).toBe(200);
    expect((await resultOf(code.id)).status).toBe("done");
    const draft = await alice.get(`${ws()}/drafts/supplies/raw_orders`);
    expect(draft.status, JSON.stringify(draft.body)).toBe(200);
    expect(draft.body.body).toMatchObject({ language: "typescript", writeMode: "merge" });
    expect((await decide(id, flat.id)).status).toBe(200);
    expect((await resultOf(flat.id)).status).toBe("done");
  }, 60_000);

  test("a history model, and an existing merge model made incremental by a patch, not a rewrite", async () => {
    const id = await conversation();
    const history = actionOf(
      (await ask(id, "keep the history of each clinic's visits count")).events,
    );
    expect(history.diff.model).toMatchObject({ writeMode: "history", mergeKey: ["clinic"] });
    expect(history.diff.model.problems).toEqual([]);

    const patch = actionOf((await ask(id, "make the by day model incremental")).events);
    expect(patch.summary).toMatch(/^Save a draft of `reports\/by_day`: \d+ lines? changed\./);
    expect(patch.diff.parts).toEqual(["incremental"]);
    expect(patch.diff.model).toMatchObject({
      writeMode: "merge",
      incremental: { by: "day", lookback: "2 days" },
      problems: [],
    });
    // The SQL and the key are as they were.
    expect(patch.diff.body.after).toMatchObject({ sql: BY_DAY, mergeKey: ["day"] });
  }, 60_000);

  test("a model partitioned by month, keeping 24 months, by a patch, checked as a deploy checks it", async () => {
    const id = await conversation();
    const patch = actionOf((await ask(id, "partition the by day model by month")).events);
    expect(patch.diff.parts.sort()).toEqual(["incremental", "keep", "partition"]);
    expect(patch.diff.model).toMatchObject({
      writeMode: "merge",
      incremental: { by: "day" },
      partition: { grain: "month", keep: "24 months" },
      problems: [],
    });
    expect(patch.diff.after).toContain("partition: month");
  }, 60_000);

  test("the tool's words say each kind in a line, with no tool of its own", async () => {
    const tools = (calls.at(-1)?.tools ?? []) as { name: string; description?: string }[];
    const draft = tools.find((one) => one.name === "draft_resource");
    expect(draft?.description).toContain("`extract`");
    expect(draft?.description).toContain("history");
    expect(draft?.description).toContain("`incremental`");
    expect(draft?.description).toContain("`partition` (day, week, month) and `keep`");
    expect(draft?.description).toContain("A script or a code model is given as `source`");
    expect(
      tools.map((one) => one.name).filter((one) => /extract|backfill|history/.test(one)),
    ).toEqual([]);
  });
});

/** Runs the `models` step until nothing is queued or running, as the background loop would. */
async function drain(most = 200) {
  for (let i = 0; i < most; i += 1) {
    await runModelJobs(t.kernel);
    await settleModelJobs(t.kernel);
    const going = await t.db
      .selectFrom("model_run")
      .select("id")
      .where("workspace_id", "=", dev)
      .where("status", "in", ["waiting", "queued", "running"])
      .executeTakeFirst();
    if (!going) return;
  }
  throw new Error("the model runs did not end");
}

describe("run backfills a range as an operate action (#531)", () => {
  const SAID =
    "Backfill the model `reports/daily` from 2026-03-01 to 2026-03-31: 6 slices of a week, each a run of its own, oldest first, that writes the rows of its days again. Then `reports/totals` runs once, after the last slice. 7 model runs in all.";

  test("its card says the slices and the models first; nothing runs before Do it; Do it starts one pipeline run with the range, from the assistant", async () => {
    const id = await conversation();
    const action = actionOf((await ask(id, "rerun march for the daily model")).events);
    expect(action).toMatchObject({ tool: "run", summary: SAID });
    expect(
      await t.db.selectFrom("pipeline_run").select("id").where("workspace_id", "=", dev).execute(),
    ).toHaveLength(0);

    expect((await decide(id, action.id)).status).toBe(200);
    const { status, result } = await resultOf(action.id);
    expect(status).toBe("done");
    expect(result).toMatchObject({
      status: "running",
      range: { from: "2026-03-01", to: "2026-03-31", slice: "week" },
      models: [
        { model: "reports/daily", slices: 6 },
        { model: "reports/totals", slices: 1 },
      ],
      link: `/t/${tenant}/workspaces/${dev}/pipeline-runs/${result.pipelineRunId}`,
    });
    const run = await alice.get(`${ws()}/pipeline-runs/${result.pipelineRunId}`);
    expect(run.body.pipelineRun).toMatchObject({
      from: "assistant",
      downstream: true,
      range: { from: "2026-03-01", to: "2026-03-31", slice: "week" },
    });
    expect(run.body.modelRuns).toHaveLength(7);
    const audit = await t.db
      .selectFrom("audit_entry")
      .select("details")
      .where("action", "=", "pipeline_run.started")
      .where("target_id", "=", result.pipelineRunId)
      .executeTakeFirstOrThrow();
    expect(audit.details).toMatchObject({
      via: "assistant",
      range: { from: "2026-03-01", to: "2026-03-31", slice: "week" },
    });
    await drain();
  }, 90_000);

  test("a model that is not incremental, and a range past the most slices, are refused before a card, in the route's words", async () => {
    const id = await conversation();
    expect(actionOf((await ask(id, "rerun march for the plain model")).events)).toBeUndefined();
    expect(lastPrompt()).toContain('\\"reports/plain\\" is not incremental');
    const again = await conversation();
    expect(actionOf((await ask(again, "backfill ten years by day")).events)).toBeUndefined();
    expect(lastPrompt()).toContain("more than the 366 one backfill may have");
  }, 60_000);

  test("a plain run that a start would refuse is refused before a card, in words (#1340)", async () => {
    for (const [text, said] of [
      ["run the empty pipeline", 'The pipeline \\"nothing/here\\" has no deployed models'],
      ["run the daily model to the plain one", "so no run from it reaches it"],
      ["run a model that is not there", "no script, flow or model `reports/gone`"],
    ] as const) {
      const { status, events } = await ask(await conversation(), text);
      expect(status).toBe(200);
      expect(events.map((one) => one.event)).not.toContain("error");
      expect(actionOf(events)).toBeUndefined();
      expect(lastPrompt()).toContain(said);
    }
  }, 60_000);

  test("a model whose connection is not set up still gets its card", async () => {
    const { events } = await ask(await conversation(), "run the orders of the supplier");
    expect(actionOf(events).summary).toBe(
      "Run the model `supplies/orders`, then the model that reads it: `supplies/totals`. Each writes its table again.",
    );
  }, 60_000);

  test("someone who may not run models gets no card, and the assistant is told why", async () => {
    const roles = await t.db
      .selectFrom("role")
      .select(["id", "name"])
      .where("name", "in", ["viewer", "assistant_user"])
      .where("builtin", "=", true)
      .execute();
    expect(roles).toHaveLength(2);
    const email = "bob@fernhill.example";
    const made = await alice.post(`/tenants/${tenant}/members`, {
      email,
      name: "bob",
      password: PASSWORD,
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    for (const role of roles) {
      const bound = await alice.post(`/tenants/${tenant}/bindings`, {
        principalType: "member",
        principalId: made.body.id,
        roleId: role.id,
      });
      expect(bound.status, JSON.stringify(bound.body)).toBe(201);
    }
    const bob = await t.signIn(email, PASSWORD);
    const own = await bob.post(`/tenants/${tenant}/assistant/conversations`, { workspaceId: dev });
    expect(own.status, JSON.stringify(own.body)).toBe(201);
    const { status, events } = await post(
      bob,
      `/tenants/${tenant}/assistant/conversations/${own.body.id}/messages`,
      { text: "run the daily model for me", context: { area: "build", workspaceId: dev } },
    );
    expect(status).toBe(200);
    expect(events.map((one) => one.event)).not.toContain("error");
    expect(actionOf(events)).toBeUndefined();
    expect(lastPrompt()).toContain("There is no tool run, or the person may not use it.");
  }, 60_000);

  test("in Auto it asks unless each model it runs is listed, as a run does, and runs by itself once they are", async () => {
    const id = await conversation("auto");
    const waiting = actionOf((await ask(id, "rerun march for the daily model")).events);
    expect(waiting.summary).toBe(
      `${SAID} Auto asks first: none of these models is listed to run without asking.`,
    );
    expect((await resultOf(waiting.id)).status).toBe("pending");

    const listed = await alice.put(`/tenants/${tenant}/assistant/settings`, {
      runWithoutAsking: [{ workspaceId: dev, folder: "reports" }],
    });
    expect(listed.status, JSON.stringify(listed.body)).toBe(200);
    try {
      const auto = await conversation("auto");
      const { events } = await ask(auto, "rerun march for the daily model");
      expect(actionsOf(events)).toEqual([]);
      const row = (await t.db
        .selectFrom("assistant_action")
        .select(["tool", "status", "auto", "result"])
        .where("conversation_id", "=", auto)
        .executeTakeFirstOrThrow()) as Any;
      expect(row).toMatchObject({ tool: "run", status: "done", auto: true });
      expect(row.result.range).toEqual({ from: "2026-03-01", to: "2026-03-31", slice: "week" });
      await drain();
    } finally {
      await alice.put(`/tenants/${tenant}/assistant/settings`, { runWithoutAsking: [] });
    }
  }, 90_000);

  test("the run tool takes a range, said in one sentence", async () => {
    const tools = (calls.at(-1)?.tools ?? []) as {
      name: string;
      description?: string;
      inputSchema?: Any;
    }[];
    const run = tools.find((one) => one.name === "run");
    expect(run?.description).toContain("range backfills those days in slices.");
    expect(run?.inputSchema.properties.range).toMatchObject({
      properties: { slice: { enum: ["day", "week", "month"] } },
      required: ["from", "to"],
    });
  });
});

describe("the words of a backfill (#531)", () => {
  test("one slice, one model; and slices of models downstream", () => {
    expect(
      backfillWords(
        "a",
        { from: "2026-03-04", to: "2026-03-04", slice: "day" },
        { slices: [{ from: "2026-03-04", to: "2026-03-05" }], order: ["a"], sliced: ["a"] },
      ),
    ).toBe(
      "Backfill the model `a` on 2026-03-04: 1 slice of a day, each a run of its own, oldest first, that writes the rows of its days again. 1 model run in all.",
    );
    expect(
      backfillWords(
        "a",
        { from: "2026-03-01", to: "2026-03-02", slice: "day" },
        {
          slices: [
            { from: "2026-03-01", to: "2026-03-02" },
            { from: "2026-03-02", to: "2026-03-03" },
          ],
          order: ["a", "b", "c", "d"],
          sliced: ["a", "b", "c"],
        },
      ),
    ).toBe(
      "Backfill the model `a` from 2026-03-01 to 2026-03-02: 2 slices of a day, each a run of its own, oldest first, that writes the rows of its days again. Then `b` and `c` run the same slices, and `d` runs once, after the last slice. 7 model runs in all.",
    );
  });

  test("a backfill's answer gives one line for each model, with its slices", () => {
    expect(
      byModel([
        { model_path: "a", status: "succeeded" },
        { model_path: "a", status: "running" },
        { model_path: "a", status: "waiting" },
        { model_path: "b", status: "waiting" },
      ]),
    ).toEqual([
      { model: "a", status: "running", slices: 3 },
      { model: "b", status: "waiting", slices: 1 },
    ]);
  });
});

describe("describe_table follows a table back to where its rows start (#531)", () => {
  test("a code model's table names the model, that its rows come from code, and the connection it uses; a table it feeds names it as an input", async () => {
    const orders = await read("describe_table", { table: "supplies/orders" });
    expect(orders.builtBy).toMatchObject({
      model: "supplies/orders",
      language: "typescript",
      uses: { connections: ["supplier"] },
      writeMode: "merge",
    });
    expect(orders.builtBy.sql).toBeUndefined();
    expect(orders.inputs).toEqual([]);
    const totals = await read("describe_table", { table: "supplies/totals" });
    expect(totals.inputs).toEqual([{ name: "supplies/orders", kind: "model" }]);
  });

  test("an incremental model's table says the column it reads new rows by", async () => {
    const daily = await read("describe_table", { table: "reports/daily" });
    expect(daily.builtBy).toMatchObject({ incremental: { by: "day" }, sql: DAILY });
  });

  test("the instructions say to follow a table back to its source, and stop there", () => {
    const system = (calls.at(-1)?.prompt ?? [])
      .filter((message) => message.role === "system")
      .map((message) => message.content)
      .join("\n");
    expect(system).toContain(
      "Follow them back to an extract's data source or a code model's connections, and stop there.",
    );
  });
});
