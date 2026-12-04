import { request as httpRequest, type IncomingMessage } from "node:http";
import {
  type AdapterOptions,
  type ProviderAdapter,
  SCRIPTED_KEY,
  type ScriptEvent,
  type ScriptTurn,
  scriptedAdapter,
} from "@volvel/assistant";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { readTools } from "./kernel/assistant/read-tools.js";
import type { AssistantTool, Caller } from "./kernel/assistant/tools.js";
import { PROVIDER_ADAPTERS } from "./kernel/assistant.js";
import { check, checkMany } from "./kernel/authorize.js";
import { forbidden } from "./kernel/errors.js";
import { runModelJobs, settleModelJobs } from "./kernel/pipelines.js";
import { workspaceTools } from "./kernel/tools/workspace-tools.js";
import { type Client, startTestApp, type TestApp } from "./testing.js";

/**
 * The assistant drafts models and explains where a number comes from (#409): `draft_resource`
 * drafts a model as its editor saves it, with the check every deploy runs, and its card says how
 * it writes and what reads its table; `describe_table` gives a table's lineage, the model that
 * builds it with its SQL, what that reads, and what reads the table.
 */

const PASSWORD = "a-good-long-password";

// biome-ignore lint/suspicious/noExplicitAny: bodies are inspected freely
type Any = any;

let t: TestApp;
let url: string;
let tenant: string;
let dev: string;
let alice: Client;
const people: Record<string, { id: string; client: Client }> = {};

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
const draftCall = (id: string, input: Record<string, unknown>): ScriptEvent[] => [
  { type: "tool_call", id, name: "draft_resource", input: input as never },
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
const actionOf = (events: Sent[]) => events.find((one) => one.event === "action")?.data;
const resultOf = async (actionId: string) =>
  (await t.db
    .selectFrom("assistant_action")
    .select(["status", "result"])
    .where("id", "=", actionId)
    .executeTakeFirstOrThrow()) as Any;
const ws = () => `/tenants/${tenant}/workspaces/${dev}`;

/** A member's `Caller`, checked as they are, as a request is. */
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
const read = async (who: string, name: string, input: Record<string, unknown>) => {
  const tools: AssistantTool[] = await readTools(t.kernel, callerOf(who), {
    id: dev,
    tenantId: tenant,
    slug: "dev",
  });
  const found = tools.find((one) => one.name === name);
  if (!found) throw new Error(`${who} is not offered ${name}`);
  return (await found.call(input)) as Any;
};

const BY_CLINIC = "select clinic, sum(fee) as total\nfrom visits\ngroup by clinic";
const TOP = 'select clinic, total\nfrom "reports/by_clinic"\nwhere total > 100';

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
  people.alice = { id: made.body.id as string, client: alice };
  dev = (
    await alice.post(`/tenants/${tenant}/workspaces`, { slug: "dev", name: "Dev", type: "dev" })
  ).body.id;

  // Visits, a model that sums them by clinic, and one that reads that model's table: deployed.
  const saved = [
    await alice.put(`${ws()}/drafts/visits`, {
      kind: "table",
      schemaVersion: 1,
      body: { columns: { clinic: { type: "text" }, fee: { type: "number" } } },
      create: true,
    }),
    await alice.put(`${ws()}/drafts/reports/by_clinic`, {
      kind: "model",
      schemaVersion: 1,
      body: { sql: BY_CLINIC },
      create: true,
    }),
    await alice.put(`${ws()}/drafts/reports/top`, {
      kind: "model",
      schemaVersion: 1,
      body: { sql: TOP, writeMode: "merge", mergeKey: ["clinic"] },
      create: true,
    }),
  ];
  for (const one of saved) expect(one.status, JSON.stringify(one.body)).toBe(200);
  const deployed = await alice.post(`${ws()}/changes/deploy`, {});
  expect(deployed.status, JSON.stringify(deployed.body)).toBe(201);

  // Who reads tables, and nothing else: told which model builds one, not its SQL.
  const tableReader = await alice.post(`/tenants/${tenant}/roles`, {
    name: "table_reader",
    permissions: ["table:read"],
  });
  expect(tableReader.status, JSON.stringify(tableReader.body)).toBe(201);
  const member = await alice.post(`/tenants/${tenant}/members`, {
    email: "tom@fernhill.example",
    name: "tom",
    password: PASSWORD,
  });
  await alice.post(`/tenants/${tenant}/bindings`, {
    principalType: "member",
    principalId: member.body.id,
    roleId: tableReader.body.id,
    workspaceId: dev,
  });
  people.tom = {
    id: member.body.id as string,
    client: await t.signIn("tom@fernhill.example", PASSWORD),
  };

  await alice.put(`/tenants/${tenant}/assistant/settings`, {
    provider: "anthropic",
    key: SCRIPTED_KEY,
    model: "scripted-quick",
    enabled: true,
  });

  say(
    "run by clinic with what reads it",
    [
      {
        type: "tool_call",
        id: "call_run",
        name: "run",
        input: { path: "reports/by_clinic", downstream: true },
      },
    ],
    [{ type: "text", text: "Both models are running." }],
  );
  say(
    "run top to by clinic",
    [
      {
        type: "tool_call",
        id: "call_back",
        name: "run",
        input: { path: "reports/top", to: ["reports/by_clinic"] },
      },
    ],
    [{ type: "text", text: "That run reaches nothing." }],
  );
  say(
    "draft a model of fees by clinic",
    draftCall("call_new", {
      kind: "model",
      path: "reports/fees",
      body: { sql: BY_CLINIC, writeMode: "merge", mergeKey: ["clinic"] },
      create: true,
    }),
    [{ type: "text", text: "The model is drafted." }],
  );
  say(
    "make by clinic append",
    draftCall("call_append", {
      kind: "model",
      path: "reports/by_clinic",
      changes: [{ set: "writeMode", to: "append" }],
    }),
    [{ type: "text", text: "Proposed." }],
  );
  say(
    "draft a model of a missing table",
    draftCall("call_missing", {
      kind: "model",
      path: "reports/broken",
      body: { sql: "select clinic\nfrom appointments" },
      create: true,
    }),
    [{ type: "text", text: "Drafted, with a problem." }],
  );
}, 90_000);

afterAll(async () => {
  await settleModelJobs(t?.kernel);
  Reflect.deleteProperty(PROVIDER_ADAPTERS, "anthropic");
  await t?.stop();
});

describe("draft_resource drafts a model (#409)", () => {
  test("a new model: its file in the diff, how it writes, what it reads, nothing reads it yet; Do it saves a draft, never a deploy", async () => {
    const id = await conversation();
    const action = actionOf((await ask(id, "draft a model of fees by clinic")).events);
    expect(action).toMatchObject({
      tool: "draft_resource",
      summary:
        "Save a draft of the model `reports/fees` (new). Nothing changes in the running workspace until someone deploys it.",
    });
    expect(action.diff).toMatchObject({
      kind: "model",
      path: "reports/fees",
      file: expect.stringMatching(/reports\/fees\.model\.yaml$/),
      before: "",
      link: `/t/${tenant}/workspaces/${dev}/pipelines/edit/reports/fees`,
      model: {
        writeMode: "merge",
        mergeKey: ["clinic"],
        inputs: ["visits"],
        readers: [],
        problems: [],
      },
    });
    // The SQL is a block, as the repository keeps it.
    expect(action.diff.after).toContain("sql: |");
    expect(action.diff.after).toContain("group by clinic");
    expect((await alice.get(`${ws()}/drafts/reports/fees`)).status).toBe(404);

    expect((await decide(id, action.id)).status).toBe(200);
    const { status, result } = await resultOf(action.id);
    expect(status).toBe("done");
    expect(result).toMatchObject({
      saved: { kind: "model", path: "reports/fees", new: true },
      deployed: false,
      problems: [],
      link: `/t/${tenant}/workspaces/${dev}/pipelines/edit/reports/fees`,
    });
    expect(result.said).toContain("its derived table is made, or changed, when someone deploys");
    const draft = await alice.get(`${ws()}/drafts/reports/fees`);
    expect(draft.status).toBe(200);
    expect(draft.body.body).toMatchObject({ sql: BY_CLINIC, writeMode: "merge" });
    // Nothing deployed: the model's table is not there.
    expect((await alice.get(`${ws()}/resources/reports/fees`)).status).toBe(404);
  }, 60_000);

  test("a change to a model read by another: the card names the model that reads its table", async () => {
    const id = await conversation();
    const action = actionOf((await ask(id, "make by clinic append")).events);
    expect(action.summary).toMatch(/^Save a draft of `reports\/by_clinic`: 1 line changed\./);
    expect(action.diff.model).toMatchObject({
      writeMode: "append",
      inputs: ["visits"],
      readers: [{ kind: "model", path: "reports/top", how: "reads it in its SELECT" }],
      problems: [],
    });
    expect(action.diff.parts).toEqual(["writeMode"]);
  }, 60_000);

  test("a model whose SQL names no table is drafted, unfinished, and its card and result say what a deploy would refuse, where", async () => {
    const id = await conversation();
    const action = actionOf((await ask(id, "draft a model of a missing table")).events);
    expect(action.summary).toContain(
      "A deploy would refuse it as it is: 1 problem, the first on line 2, column 6 of its SQL:",
    );
    expect(action.diff.model.problems).toHaveLength(1);
    expect((await decide(id, action.id)).status).toBe(200);
    const { result } = await resultOf(action.id);
    expect(result.saved).toMatchObject({ kind: "model", path: "reports/broken" });
    expect(result.problems).toEqual([
      { message: expect.stringContaining("on line 2, column 6 of its SQL") },
    ]);
  }, 60_000);

  test("a model is among the kinds offered, said in the instructions, and can be proposed for deletion", async () => {
    const tools = (calls.at(-1)?.tools ?? []) as { name: string; inputSchema?: Any }[];
    const draft = tools.find((one) => one.name === "draft_resource");
    expect(draft?.inputSchema.properties.kind.enum).toContain("model");
    const remove = tools.find((one) => one.name === "delete_resource");
    expect(remove?.inputSchema.properties.kind.enum).toContain("model");
    const system = (calls.at(-1)?.prompt ?? [])
      .filter((message) => message.role === "system")
      .map((message) => message.content)
      .join("\n");
    expect(system).toContain("draft flows, tables, models, schedules and triggers");
    expect(system).toContain("describe_table gives the model that builds it");
  });
});

describe("describe_table says where a table's rows come from (#409)", () => {
  test("a derived table: the model that builds it, how it writes, its SQL, and what it reads, a model's table among them", async () => {
    const top = await read("alice", "describe_table", { table: "reports/top" });
    expect(top.builtBy).toEqual({
      model: "reports/top",
      writeMode: "merge",
      mergeKey: ["clinic"],
      sql: TOP,
      rows: "Written only by its model, never by people or apps.",
      link: `/t/${tenant}/workspaces/${dev}/pipelines/edit/reports/top`,
      status: "never run",
    });
    expect(top.inputs).toEqual([{ name: "reports/by_clinic", kind: "model" }]);
    expect(top.readBy).toBeUndefined();

    // Followed back one step: the model it reads, which reads a table people fill.
    const byClinic = await read("alice", "describe_table", { table: "reports/by_clinic" });
    expect(byClinic.builtBy).toMatchObject({ model: "reports/by_clinic", sql: BY_CLINIC });
    expect(byClinic.inputs).toEqual([{ name: "visits", kind: "table" }]);
    expect(byClinic.readBy).toEqual([
      { kind: "model", path: "reports/top", how: "reads it in its SELECT" },
    ]);
  });

  test("a table people fill: nothing builds it, and the models that read it are named", async () => {
    const visits = await read("alice", "describe_table", { table: "visits" });
    expect(visits.builtBy).toBeUndefined();
    expect(visits.inputs).toBeUndefined();
    expect(visits.readBy).toEqual([
      { kind: "model", path: "reports/by_clinic", how: "reads it in its SELECT" },
    ]);
  });

  test("someone who may read tables and not resources is told which model builds it, and not its SQL", async () => {
    const top = await read("tom", "describe_table", { table: "reports/top" });
    expect(top.builtBy).toEqual({
      model: "reports/top",
      rows: "Written only by its model, never by people or apps.",
      link: `/t/${tenant}/workspaces/${dev}/pipelines/edit/reports/top`,
    });
    expect(top.inputs).toBeUndefined();
    expect(top.readBy).toBeUndefined();
  });
});

/** Runs the `models` step until nothing is queued or running, as the background loop would. */
async function drain(most = 50) {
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

describe("run runs a model and what reads it, as the person (#409)", () => {
  test("its card names each model in the order they run; Do it starts one pipeline run from the assistant, linked; the table then says its status and last run", async () => {
    const id = await conversation();
    const action = actionOf((await ask(id, "run by clinic with what reads it")).events);
    expect(action).toMatchObject({
      tool: "run",
      summary:
        "Run the model `reports/by_clinic`, then the model that reads it: `reports/top`. Each writes its table again.",
    });
    // Nothing runs before Do it.
    expect(await t.db.selectFrom("pipeline_run").select("id").execute()).toHaveLength(0);

    expect((await decide(id, action.id)).status).toBe(200);
    const { status, result } = await resultOf(action.id);
    expect(status).toBe("done");
    expect(result).toMatchObject({
      status: "running",
      models: [
        { model: "reports/by_clinic", status: expect.any(String) },
        { model: "reports/top", status: "waiting" },
      ],
    });
    expect(result.link).toBe(
      `/t/${tenant}/workspaces/${dev}/pipeline-runs/${result.pipelineRunId}`,
    );
    const run = await t.db
      .selectFrom("pipeline_run")
      .selectAll()
      .where("id", "=", result.pipelineRunId)
      .executeTakeFirstOrThrow();
    expect(run).toMatchObject({
      started_from: "assistant",
      started_by_type: "member",
      started_by_id: people.alice?.id,
      trigger_type: "manual",
      downstream: true,
      models: ["reports/by_clinic"],
    });
    const audit = await t.db
      .selectFrom("audit_entry")
      .select("details")
      .where("action", "=", "pipeline_run.started")
      .where("target_id", "=", result.pipelineRunId)
      .executeTakeFirstOrThrow();
    expect(audit.details).toMatchObject({
      via: "assistant",
      conversationId: id,
      actionId: action.id,
    });

    await drain();
    const top = await read("alice", "describe_table", { table: "reports/top" });
    expect(top.builtBy).toMatchObject({
      status: "succeeded",
      lastRun: {
        status: "succeeded",
        finishedAt: expect.any(String),
        rows: expect.any(Object),
        link: `/t/${tenant}/workspaces/${dev}/pipeline-runs/${result.pipelineRunId}`,
      },
    });
    // Who may not read the model's runs is not told them.
    const told = await read("tom", "describe_table", { table: "reports/top" });
    expect(told.builtBy.status).toBeUndefined();
    expect(told.builtBy.lastRun).toBeUndefined();
  }, 60_000);

  test("a run to a model it does not reach is refused before any card, in the route's words", async () => {
    const id = await conversation();
    const { events } = await ask(id, "run top to by clinic");
    expect(actionOf(events)).toBeUndefined();
    // The model is told why, as the tool's answer, and can try again.
    expect(JSON.stringify(calls.at(-1)?.prompt)).toContain(
      '\\"reports/by_clinic\\" does not read \\"reports/top\\"',
    );
  }, 60_000);

  test("in Auto a model's run still waits on its card: a tenant admin lists only flows and scripts", async () => {
    const id = await conversation("auto");
    const action = actionOf((await ask(id, "run by clinic with what reads it")).events);
    expect(action).toMatchObject({ tool: "run" });
    expect((await resultOf(action.id)).status).toBe("pending");
  }, 60_000);

  test("run takes a model's path, with downstream and to, only for someone who may run models", async () => {
    const at = { id: dev, tenantId: tenant, slug: "dev" };
    const own = await workspaceTools(t.kernel, callerOf("alice"), at, {
      via: "assistant",
      mask: "always",
    });
    const run = own.find((one) => one.name === "run") as Any;
    expect(run.description).toContain("Runs a model of this workspace by its path.");
    expect(Object.keys(run.inputSchema.properties)).toEqual(["path", "input", "downstream", "to"]);
    expect(run.needs).toEqual({ any: ["run:write", "model_run:write"], paths: true });
    const toms = await workspaceTools(t.kernel, callerOf("tom"), at, {
      via: "assistant",
      mask: "always",
    });
    expect(toms.find((one) => one.name === "run")).toBeUndefined();
  });
});
