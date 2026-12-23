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
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { type AssistantTool, TOOL_SOURCES } from "./kernel/assistant/tools.js";
import { AssistantTurns } from "./kernel/assistant/turns.js";
import { PROVIDER_ADAPTERS } from "./kernel/assistant.js";
import { type Client, startTestApp, type TestApp } from "./testing.js";

/**
 * Auto (#288, decision 0010, 3): the assistant works through a task by itself, runs what can be
 * undone, and still asks before what it can't. Each acceptance criterion, with the scripted
 * adapter standing in for a provider.
 */

const PASSWORD = "a-good-long-password";

// biome-ignore lint/suspicious/noExplicitAny: bodies are inspected freely
type Any = any;

let t: TestApp;
let url: string;
let tenant: string;
let dev: string;
let alice: Client;
let reorderId: string;
let restockId: string;
const people: Record<string, { id: string; client: Client }> = {};

// ---------------------------------------------------------------- the stand-in provider

const turns: ScriptTurn[] = [];
const say = (text: string, ...steps: ScriptEvent[][]) => {
  for (const events of steps) turns.push({ when: "contains", text, events });
};
const callOf = (id: string, name: string, input: Record<string, unknown>): ScriptEvent[] => [
  { type: "tool_call", id, name, input: input as never },
];
const calls: Parameters<NonNullable<ScriptedModelOptions["onCall"]>>[0][] = [];
const standIn = (options: AdapterOptions): ProviderAdapter => ({
  ...scriptedAdapter({
    script: { turns },
    fetch: options.fetch,
    onCall: (call) => calls.push(call),
  }),
  id: "anthropic",
});
const lastPrompt = () => JSON.stringify(calls.at(-1)?.prompt);

// ---------------------------------------------------------------- the tools

const called: Record<string, number> = {};
/** What `decide_slowly` waits for. */
let slow: Promise<void> = Promise.resolve();
const count = (name: string) => {
  called[name] = (called[name] ?? 0) + 1;
};
const none = { type: "object", properties: {}, additionalProperties: false } as const;

const testTools: (typeof TOOL_SOURCES)[number] = async (_kernel, _caller, workspace) => {
  if (!workspace) return [];
  const tool = (
    name: string,
    effect: AssistantTool["effect"],
    extra: Partial<AssistantTool> = {},
  ): AssistantTool => ({
    name,
    description: `Test tool ${name}.`,
    effect,
    inputSchema: none as never,
    call: async () => {
      count(name);
      return { did: name };
    },
    ...extra,
  });
  return [
    tool("read_note", "read", {
      inputSchema: {
        type: "object",
        properties: { topic: { type: "string" } },
        required: ["topic"],
        additionalProperties: false,
      },
    }),
    tool("decide_thing", "decide"),
    tool("remove_thing", "remove"),
    tool("operate_listed", "operate", { resourceId: reorderId }),
    tool("operate_unlisted", "operate", { resourceId: restockId }),
    tool("operate_anywhere", "operate"),
    tool("break_listed", "operate", {
      resourceId: reorderId,
      call: async () => {
        throw new Error("The database went away.");
      },
    }),
    tool("decide_slowly", "decide", {
      call: async () => {
        count("decide_slowly");
        await slow;
        return { did: "decide_slowly" };
      },
    }),
  ];
};

// ---------------------------------------------------------------- the stream

interface Sent {
  event: string;
  data: Any;
}

function post(client: Client, path: string, body: unknown) {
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
  const finished = new Promise<void>((resolve, reject) => {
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
  });
  req.end(payload);
  return {
    async done() {
      await finished;
      const json = response?.headers["content-type"]?.includes("json") ? JSON.parse(text) : null;
      for (const block of text.split("\n\n")) {
        const event = block.match(/^event: (.*)$/m)?.[1];
        const data = block.match(/^data: (.*)$/m)?.[1];
        if (event && data) events.push({ event, data: JSON.parse(data) });
      }
      return { status: response?.statusCode, events, json };
    },
  };
}

const bea = () => people.bea?.client as Client;
const base = () => `/tenants/${tenant}/assistant/conversations`;
const conversation = async (mode?: "auto") => {
  const made = await bea().post(base(), { workspaceId: dev, ...(mode ? { mode } : {}) });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  return made.body.id as string;
};
const ask = (id: string, text: string) =>
  post(bea(), `${base()}/${id}/messages`, {
    text,
    context: { area: "build", workspaceId: dev },
  }).done();
const decideWith = (id: string, actionId: string, body: Record<string, unknown>) =>
  post(bea(), `${base()}/${id}/actions/${actionId}`, body).done();
const actionOf = (events: Sent[]) => events.find((one) => one.event === "action")?.data;
const stopOf = (events: Sent[]) => events.find((one) => one.event === "stop")?.data;
const loaded = async (id: string) => (await bea().get(`${base()}/${id}`)).body;
const ws = () => `/tenants/${tenant}/workspaces/${dev}`;
const settings = (body: Record<string, unknown>) =>
  alice.put(`/tenants/${tenant}/assistant/settings`, body);
const autoRows = (id: string) =>
  t.db
    .selectFrom("assistant_action")
    .selectAll()
    .where("conversation_id", "=", id)
    .where("auto", "=", true)
    .orderBy("position")
    .execute();
const draftRow = (path: string) =>
  t.db
    .selectFrom("resource_draft")
    .selectAll()
    .where("workspace_id", "=", dev)
    .where("path", "=", path)
    .executeTakeFirst();
const auditOfAction = async (actionId: string) =>
  (await t.db.selectFrom("audit_entry").selectAll().execute()).filter(
    (row) => (row.details as Any)?.actionId === actionId,
  );

const FLOW = (value: string) => ({
  nodes: {
    by_hand: { type: "trigger", trigger: { type: "manual" } },
    place: { type: "set", values: { placed: value } },
  },
  edges: [{ from: "by_hand", to: "place" }],
});

// ---------------------------------------------------------------- setup

beforeAll(async () => {
  PROVIDER_ADAPTERS.anthropic = standIn;
  TOOL_SOURCES.push(testTools);
  t = await startTestApp();
  url = await t.app.listen({ host: "127.0.0.1", port: 0 });
  const roles = Object.fromEntries(
    (
      await t.db.selectFrom("role").select(["id", "name"]).where("builtin", "=", true).execute()
    ).map((row) => [row.name, row.id]),
  );
  tenant = (await t.admin.post("/tenants", { slug: "auto", name: "Auto" })).body.id;
  const grant = await t.admin.post(`/tenants/${tenant}/access-grants`, {
    reason: "Setup",
    roleId: roles.tenant_admin,
  });
  const made = await t.admin.post(`/tenants/${tenant}/members`, {
    email: "alice@auto.example",
    name: "alice",
    password: PASSWORD,
  });
  await t.admin.post(`/tenants/${tenant}/bindings`, {
    principalType: "member",
    principalId: made.body.id,
    roleId: roles.tenant_admin,
  });
  await t.admin.delete(`/tenants/${tenant}/access-grants/${grant.body.id}`);
  alice = await t.signIn("alice@auto.example", PASSWORD);
  dev = (
    await alice.post(`/tenants/${tenant}/workspaces`, { slug: "dev", name: "Dev", type: "dev" })
  ).body.id;
  for (const path of ["inventory/reorder", "inventory/restock"]) {
    const saved = await alice.put(`${ws()}/drafts/${path}`, {
      kind: "flow",
      schemaVersion: 1,
      body: FLOW("1"),
      create: true,
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
  }
  const deployed = await alice.post(`${ws()}/changes/deploy`, {});
  expect(deployed.status, JSON.stringify(deployed.body)).toBe(201);
  const resources = await t.db
    .selectFrom("resource")
    .select(["id", "path"])
    .where("workspace_id", "=", dev)
    .execute();
  reorderId = resources.find((row) => row.path === "inventory/reorder")?.id as string;
  restockId = resources.find((row) => row.path === "inventory/restock")?.id as string;
  expect(reorderId && restockId).toBeTruthy();

  const builder = (
    await alice.post(`/tenants/${tenant}/roles`, {
      name: "builder",
      permissions: ["*:read", "resource:write", "code:write", "flow_run:write", "deployment:read"],
    })
  ).body.id;
  const member = await alice.post(`/tenants/${tenant}/members`, {
    email: "bea@auto.example",
    name: "bea",
    password: PASSWORD,
  });
  expect(member.status, JSON.stringify(member.body)).toBe(201);
  for (const binding of [{ roleId: roles.assistant_user }, { roleId: builder, workspaceId: dev }]) {
    const bound = await alice.post(`/tenants/${tenant}/bindings`, {
      principalType: "member",
      principalId: member.body.id,
      ...binding,
    });
    expect(bound.status, JSON.stringify(bound.body)).toBe(201);
  }
  people.bea = {
    id: member.body.id as string,
    client: await t.signIn("bea@auto.example", PASSWORD),
  };
  await settings({
    provider: "anthropic",
    key: SCRIPTED_KEY,
    model: "scripted-quick",
    enabled: true,
  });

  say(
    "zz auto drafts two things",
    [
      ...callOf("c_flow", "draft_resource", {
        kind: "flow",
        path: "inventory/auto-made",
        title: "Auto made",
        body: FLOW("2"),
        create: true,
      }),
      // A draft of code asks, in Auto too (assistant-cards.test.ts): a second flow here.
      ...callOf("c_flow_two", "draft_resource", {
        kind: "flow",
        path: "inventory/auto-two",
        title: "Auto two",
        body: FLOW("3"),
        create: true,
      }),
    ],
    [{ type: "text", text: "Both drafts are saved." }],
  );
  say(
    "zz ask-first draft",
    callOf("c_ask_flow", "draft_resource", {
      kind: "flow",
      path: "inventory/asked-for",
      body: FLOW("3"),
      create: true,
    }),
    [{ type: "text", text: "Saved." }],
  );
  say("zz start the unlisted flow", callOf("c_start", "start", { path: "inventory/restock" }), [
    { type: "text", text: "Started." },
  ]);
  say(
    "zz start the listed flow",
    callOf("c_listed_start", "start", { path: "inventory/reorder" }),
    [{ type: "text", text: "Started it." }],
  );
  say("zz decide something", callOf("c_decide", "decide_thing", {}), [
    { type: "text", text: "Decided." },
  ]);
  say("zz remove something", callOf("c_remove", "remove_thing", {}), [
    { type: "text", text: "Removed." },
  ]);
  say("zz run the listed one", callOf("c_listed", "operate_listed", {}), [
    { type: "text", text: "Ran the listed one." },
  ]);
  say("zz run the unlisted one", callOf("c_unlisted", "operate_unlisted", {}), [
    { type: "text", text: "Ran the unlisted one." },
  ]);
  say("zz run one with no resource", callOf("c_anywhere", "operate_anywhere", {}), [
    { type: "text", text: "Ran it." },
  ]);
  say(
    "zz which flow do you mean",
    callOf("c_q", "ask_person", {
      question: "Which flow do you mean?",
      choices: ["reorder", "restock"],
    }),
    [{ type: "text", text: "Going on with your answer." }],
  );
  say(
    "zz keep reading",
    ...Array.from({ length: 10 }, (_, i): ScriptEvent[] =>
      callOf(`c_read${i}`, "read_note", { topic: `page ${i}` }),
    ),
  );
  say(
    "zz draft on the open path",
    callOf("c_open", "draft_resource", {
      kind: "flow",
      path: "inventory/open-one",
      body: FLOW("4"),
      create: true,
    }),
    [{ type: "text", text: "Waiting for Apply." }],
  );
  say(
    "zz audit a flow",
    callOf("c_audit", "draft_resource", {
      kind: "flow",
      path: "inventory/audited",
      body: FLOW("11"),
      create: true,
    }),
    [{ type: "text", text: "Saved." }],
  );
  say(
    "zz undo a new flow",
    callOf("c_undo_new", "draft_resource", {
      kind: "flow",
      path: "inventory/undo-new",
      body: FLOW("5"),
      create: true,
    }),
    [{ type: "text", text: "Saved the new one." }],
  );
  say(
    "zz change the restock draft",
    callOf("c_undo_old", "draft_resource", {
      kind: "flow",
      path: "inventory/restock",
      body: FLOW("9"),
    }),
    [{ type: "text", text: "Changed it." }],
  );
  say(
    "zz change the reorder draft",
    callOf("c_undo_changed", "draft_resource", {
      kind: "flow",
      path: "inventory/reorder",
      body: FLOW("8"),
    }),
    [{ type: "text", text: "Changed it." }],
  );
  say(
    "zz draft after auto off",
    callOf("c_off", "draft_resource", {
      kind: "flow",
      path: "inventory/after-off",
      body: FLOW("6"),
      create: true,
    }),
    [{ type: "text", text: "Saved." }],
  );
}, 90_000);

afterAll(async () => {
  TOOL_SOURCES.splice(TOOL_SOURCES.indexOf(testTools), 1);
  Reflect.deleteProperty(PROVIDER_ADAPTERS, "anthropic");
  await t?.stop();
});

// ---------------------------------------------------------------- tests

describe("Auto drafts by itself", () => {
  test("in Auto the assistant drafts two flows with no card, and the end says what it did", async () => {
    const id = await conversation("auto");
    const { status, events } = await ask(id, "zz auto drafts two things");
    expect(status).toBe(200);
    expect(events.filter((one) => one.event === "action")).toEqual([]);
    const stop = stopOf(events);
    expect(stop.reason).toBe("end");
    expect(stop.message).toContain("Auto did these 2 things by itself");
    const rows = await autoRows(id);
    expect(rows.map((row) => [row.tool, row.status])).toEqual([
      ["draft_resource", "done"],
      ["draft_resource", "done"],
    ]);
    expect(await draftRow("inventory/auto-made")).toBeTruthy();
    expect(await draftRow("inventory/auto-two")).toBeTruthy();
    const shown = (await loaded(id)).actions;
    expect(shown.map((one: Any) => [one.tool, one.status, one.auto, one.undoneAt])).toEqual([
      ["draft_resource", "done", true, null],
      ["draft_resource", "done", true, null],
    ]);
  }, 60_000);

  test("the audit says what Auto did: mode auto and the action; a card confirmed in Ask first has no mode", async () => {
    const id = await conversation("auto");
    await ask(id, "zz audit a flow");
    const [row] = await autoRows(id);
    const entries = await auditOfAction(row?.id as string);
    expect(entries.length).toBeGreaterThan(0);
    for (const entry of entries) {
      expect(entry.details).toMatchObject({
        via: "assistant",
        mode: "auto",
        actionId: row?.id,
        conversationId: id,
      });
    }

    const plain = await conversation();
    const asked = await ask(plain, "zz ask-first draft");
    const action = actionOf(asked.events);
    expect(action.tool).toBe("draft_resource");
    const done = await decideWith(plain, action.id, { decision: "do" });
    expect(done.status).toBe(200);
    const confirmed = await auditOfAction(action.id);
    expect(confirmed.length).toBeGreaterThan(0);
    for (const entry of confirmed) {
      expect(entry.details).toMatchObject({ via: "assistant", actionId: action.id });
      expect(entry.details).not.toHaveProperty("mode");
    }
  }, 60_000);
});

describe("what Auto still asks before", () => {
  test("starting a flow that is not on the admin's list waits on a card", async () => {
    const id = await conversation("auto");
    const { events } = await ask(id, "zz start the unlisted flow");
    const action = actionOf(events);
    expect(action).toMatchObject({
      tool: "start",
      summary: "Start `inventory/restock`.",
    });
    expect(stopOf(events).reason).toBe("waiting");
    expect(await autoRows(id)).toEqual([]);
  }, 60_000);

  test("deciding an approval waits on a card in Auto", async () => {
    const id = await conversation("auto");
    const { events } = await ask(id, "zz decide something");
    expect(actionOf(events)).toMatchObject({ tool: "decide_thing" });
    expect(stopOf(events).reason).toBe("waiting");
    expect(called.decide_thing).toBeUndefined();
  }, 60_000);

  test("removing something waits on a card in Auto", async () => {
    const id = await conversation("auto");
    const { events } = await ask(id, "zz remove something");
    expect(actionOf(events)).toMatchObject({ tool: "remove_thing" });
    expect(stopOf(events).reason).toBe("waiting");
    expect(called.remove_thing).toBeUndefined();
  }, 60_000);

  test("a run with no resource to list waits on a card in Auto", async () => {
    const id = await conversation("auto");
    const { events } = await ask(id, "zz run one with no resource");
    expect(actionOf(events)).toMatchObject({ tool: "operate_anywhere" });
    expect(called.operate_anywhere).toBeUndefined();
  }, 60_000);
});

describe("the admin's list of what runs without asking", () => {
  test("a flow on the list runs in Auto with no card, and the same flow off the list asks; in Ask first, a listed flow asks", async () => {
    const listedBefore = await settings({ runWithoutAsking: [reorderId] });
    expect(listedBefore.status, JSON.stringify(listedBefore.body)).toBe(200);
    expect(JSON.stringify(listedBefore.body.runWithoutAsking)).toContain(reorderId);

    const id = await conversation("auto");
    const listed = await ask(id, "zz run the listed one");
    expect(listed.events.filter((one) => one.event === "action")).toEqual([]);
    expect(stopOf(listed.events).reason).toBe("end");
    expect(called.operate_listed).toBe(1);
    const [row] = await autoRows(id);
    expect(row).toMatchObject({ tool: "operate_listed", status: "done", auto: true });

    const off = await ask(id, "zz run the unlisted one");
    expect(actionOf(off.events)).toMatchObject({ tool: "operate_unlisted" });
    expect(stopOf(off.events).reason).toBe("waiting");
    expect(called.operate_unlisted).toBeUndefined();

    const plain = await conversation();
    const asked = await ask(plain, "zz run the listed one");
    expect(actionOf(asked.events)).toMatchObject({ tool: "operate_listed" });
    expect(stopOf(asked.events).reason).toBe("waiting");
    expect(called.operate_listed).toBe(1);

    // The one start tool is gated by the path it is given (#371): the listed flow starts by
    // itself, the unlisted one still asks.
    const started = await conversation("auto");
    const byItself = await ask(started, "zz start the listed flow");
    expect(byItself.events.filter((one) => one.event === "action")).toEqual([]);
    const [auto] = await autoRows(started);
    expect(auto).toMatchObject({ tool: "start", auto: true, status: "done" });
    expect(auto?.input).toEqual({ path: "inventory/reorder" });
    const flowRun = await t.db
      .selectFrom("flow_run")
      .select(["trigger_detail"])
      .where("workspace_id", "=", dev)
      .where("flow_path", "=", "inventory/reorder")
      .execute();
    expect(flowRun.map((one) => one.trigger_detail)).toContainEqual({
      via: "assistant",
      conversationId: started,
      actionId: auto?.id,
      mode: "auto",
    });
    const unlisted = await ask(started, "zz start the unlisted flow");
    expect(actionOf(unlisted.events)).toMatchObject({ tool: "start" });
    expect(stopOf(unlisted.events).reason).toBe("waiting");

    await settings({ runWithoutAsking: [] });
  }, 60_000);
});

describe("ask_person", () => {
  test("pauses on a question, survives a reload, and the answer is the next step's result", async () => {
    const id = await conversation("auto");
    const asked = await ask(id, "zz which flow do you mean");
    const action = actionOf(asked.events);
    expect(action).toMatchObject({ tool: "ask_person" });
    const stop = stopOf(asked.events);
    expect(stop.reason).toBe("waiting");
    expect(stop.message).toContain("question");

    const reloaded = (await loaded(id)).actions;
    expect(reloaded).toHaveLength(1);
    expect(reloaded[0]).toMatchObject({
      id: action.id,
      tool: "ask_person",
      status: "pending",
      diff: {
        kind: "question",
        question: "Which flow do you mean?",
        choices: ["reorder", "restock"],
      },
    });

    const wrong = await decideWith(id, action.id, { decision: "do" });
    expect(wrong.status).toBe(400);
    const empty = await decideWith(id, action.id, { decision: "answer", answer: "  " });
    expect(empty.status).toBe(400);

    const answered = await decideWith(id, action.id, { decision: "answer", answer: "restock" });
    expect(answered.status).toBe(200);
    expect(stopOf(answered.events).reason).toBe("end");
    expect(lastPrompt()).toContain("The person answered your question");
    expect(lastPrompt()).toContain("restock");
    expect((await loaded(id)).actions[0].status).toBe("done");
  }, 60_000);

  test("answer on a change is refused, and declining a question tells the model it was not answered", async () => {
    const id = await conversation();
    const asked = await ask(id, "zz decide something");
    const card = actionOf(asked.events);
    const refused = await decideWith(id, card.id, { decision: "answer", answer: "yes" });
    expect(refused.status).toBe(400);
    await decideWith(id, card.id, { decision: "decline" });

    const second = await conversation();
    const question = await ask(second, "zz which flow do you mean");
    const action = actionOf(question.events);
    const declined = await decideWith(second, action.id, { decision: "decline" });
    expect(declined.status).toBe(200);
    expect(lastPrompt()).toContain("did not answer this question");
    expect((await loaded(second)).actions[0].status).toBe("declined");
  }, 60_000);
});

describe("the Auto step limit", () => {
  test("a task of many reads stops at the limit and names the setting", async () => {
    const limits = t.kernel.config.limits;
    const before = limits.assistantAutoSteps;
    limits.assistantAutoSteps = 3;
    try {
      const id = await conversation("auto");
      const { events } = await ask(id, "zz keep reading");
      const stop = stopOf(events);
      expect(stop.reason).toBe("limit");
      expect(stop.message).toContain("Auto took 3 steps");
      expect(stop.message).toContain("ASSISTANT_AUTO_STEPS");
    } finally {
      limits.assistantAutoSteps = before;
    }
  }, 60_000);
});

describe("an open editor wins", () => {
  test("a draft on a path open in an editor waits on a card in Auto, and is not saved", async () => {
    const opened = await alice.put(`${ws()}/presence/inventory/open-one`, {
      session: "alice-tab-1",
      editing: true,
    });
    expect(opened.status, JSON.stringify(opened.body)).toBe(200);
    try {
      const id = await conversation("auto");
      const { events } = await ask(id, "zz draft on the open path");
      expect(actionOf(events)).toMatchObject({ tool: "draft_resource" });
      expect(stopOf(events).reason).toBe("waiting");
      expect(await autoRows(id)).toEqual([]);
      expect(await draftRow("inventory/open-one")).toBeUndefined();
    } finally {
      await alice.delete(`${ws()}/presence/inventory/open-one?session=alice-tab-1`);
    }
  }, 60_000);
});

describe("Undo", () => {
  test("a new draft Auto saved is set aside by Undo, once", async () => {
    const id = await conversation("auto");
    await ask(id, "zz undo a new flow");
    const [row] = await autoRows(id);
    expect(await draftRow("inventory/undo-new")).toBeTruthy();
    const undone = await bea().post(`${base()}/${id}/actions/${row?.id}/undo`, {});
    expect(undone.status, JSON.stringify(undone.body)).toBe(200);
    expect(undone.body.undone).toBe(true);
    expect(await draftRow("inventory/undo-new")).toBeUndefined();
    const shown = (await loaded(id)).actions[0];
    expect(shown.undoneAt).toEqual(expect.any(String));
    const again = await bea().post(`${base()}/${id}/actions/${row?.id}/undo`, {});
    expect(again.status).toBe(409);
  }, 60_000);

  test("a draft Auto changed goes back to the earlier body, and if it was saved again since, Undo is refused", async () => {
    // There is a draft of the restock flow to change.
    const earlier = FLOW("7");
    const first = await alice.put(`${ws()}/drafts/inventory/restock`, {
      kind: "flow",
      schemaVersion: 1,
      body: earlier,
    });
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    const id = await conversation("auto");
    await ask(id, "zz change the restock draft");
    const [row] = await autoRows(id);
    expect(row).toMatchObject({ status: "done" });
    expect((await draftRow("inventory/restock"))?.body).toEqual(FLOW("9"));
    const undone = await bea().post(`${base()}/${id}/actions/${row?.id}/undo`, {});
    expect(undone.status, JSON.stringify(undone.body)).toBe(200);
    expect((await draftRow("inventory/restock"))?.body).toEqual(earlier);

    // And one someone saved again since is never lost.
    const second = await alice.put(`${ws()}/drafts/inventory/reorder`, {
      kind: "flow",
      schemaVersion: 1,
      body: FLOW("7"),
    });
    expect(second.status, JSON.stringify(second.body)).toBe(200);
    const other = await conversation("auto");
    await ask(other, "zz change the reorder draft");
    const [changed] = await autoRows(other);
    const current = await draftRow("inventory/reorder");
    const saved = await alice.put(`${ws()}/drafts/inventory/reorder`, {
      kind: "flow",
      schemaVersion: 1,
      body: FLOW("10"),
      revision: current?.revision,
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    const refused = await bea().post(`${base()}/${other}/actions/${changed?.id}/undo`, {});
    expect(refused.status).toBe(409);
    expect(JSON.stringify(refused.body)).toContain("draft_changed");
    expect((await draftRow("inventory/reorder"))?.body).toEqual(FLOW("10"));
  }, 60_000);
});

describe("when an admin turns Auto off", () => {
  test("Auto is refused, every Auto chat is back to Ask first, and a draft waits on a card", async () => {
    const existing = await conversation("auto");
    expect((await bea().get(`/tenants/${tenant}/assistant`)).body).toMatchObject({
      state: "ready",
      auto: true,
    });
    const off = await settings({ autoAllowed: false });
    expect(off.status, JSON.stringify(off.body)).toBe(200);
    try {
      expect((await bea().get(`/tenants/${tenant}/assistant`)).body).toMatchObject({
        state: "ready",
        auto: false,
      });
      const patched = await bea().patch(`${base()}/${existing}`, { mode: "auto" });
      expect(patched.status).toBe(409);
      expect(JSON.stringify(patched.body)).toContain("auto_off");
      const made = await bea().post(base(), { workspaceId: dev, mode: "auto" });
      expect(made.status).toBe(409);
      expect(JSON.stringify(made.body)).toContain("auto_off");
      expect((await loaded(existing)).mode).toBe("ask_first");

      const { events } = await ask(existing, "zz draft after auto off");
      expect(actionOf(events)).toMatchObject({ tool: "draft_resource" });
      expect(stopOf(events).reason).toBe("waiting");
      expect(await draftRow("inventory/after-off")).toBeUndefined();
    } finally {
      await settings({ autoAllowed: true });
    }
    const back = await bea().patch(`${base()}/${existing}`, { mode: "auto" });
    expect(back.status).toBe(200);
  }, 60_000);
});

describe("a change whose answer the conversation does not hold", () => {
  /** What the model was told of a call, in the last prompt sent. */
  const told = (callId: string) =>
    ((calls.at(-1)?.prompt ?? []) as Any[])
      .filter((one) => one.role === "tool")
      .flatMap((one) => one.content)
      .find((one: Any) => one.toolCallId === callId);
  const rowOf = (id: string) =>
    t.db.selectFrom("assistant_action").selectAll().where("id", "=", id).executeTakeFirstOrThrow();
  /** The reply under way is one whose instance has said nothing for two minutes. */
  const silent = (id: string) =>
    t.db
      .updateTable("assistant_conversation")
      .set({
        replying_since: new Date(Date.now() - 120_000),
        replying_beat: new Date(Date.now() - 120_000),
      })
      .where("id", "=", id)
      .execute();

  test("a step that breaks does not take back what Auto did before it: the model and the screen are told", async () => {
    await settings({ runWithoutAsking: [reorderId] });
    say(
      "zz one works and one breaks",
      [
        ...callOf("c_works", "operate_listed", {}),
        ...callOf("c_breaks", "break_listed", {}),
        ...callOf("c_never", "operate_listed", {}),
      ],
      [{ type: "text", text: "ok" }],
    );
    say("zz go on after it", [{ type: "text", text: "Going on." }]);
    const id = await conversation("auto");
    const { events } = await ask(id, "zz one works and one breaks");
    expect(stopOf(events).reason).toBe("error");
    expect((await autoRows(id)).map((one) => one.status)).toEqual(["done", "failed"]);
    await ask(id, "zz go on after it");
    expect(JSON.stringify(told("c_works"))).toContain('"did":"operate_listed"');
    expect(JSON.stringify(told("c_works"))).not.toContain("not done");
    expect(JSON.stringify(told("c_breaks"))).toContain("It failed on the instance");
    // Never begun: it has no row.
    expect(JSON.stringify(told("c_never"))).toContain("This was not done.");
    const shown = (await loaded(id)).actions;
    expect(shown[0].result).toEqual({ content: { did: "operate_listed" }, isError: false });
    expect(shown[1].result.isError).toBe(true);

    // Undone since: told so, as for one whose answer is kept.
    await t.db
      .updateTable("assistant_action")
      .set({ undone_at: new Date() })
      .where("id", "=", shown[0].id)
      .execute();
    say("zz go on after the undo", [{ type: "text", text: "Going on." }]);
    await ask(id, "zz go on after the undo");
    expect(JSON.stringify(told("c_works"))).toContain("pressed Undo on this afterwards");
  }, 60_000);

  test("a change being done when its instance stopped ends as not known, and is not done again", async () => {
    say("zz lost while doing", callOf("c_lost", "decide_thing", {}), [
      { type: "text", text: "ok" },
    ]);
    say("zz go on after the stop", [{ type: "text", text: "Going on." }]);
    const id = await conversation();
    const action = actionOf((await ask(id, "zz lost while doing")).events);
    // As Do it leaves the rows, when the instance stops before the change ends.
    await t.db
      .updateTable("assistant_action")
      .set({ status: "running" })
      .where("id", "=", action.id)
      .execute();
    await t.db
      .updateTable("assistant_conversation")
      .set({
        replying_since: new Date(),
        replying_beat: new Date(),
        turn_id: "01890000-0000-7000-8000-000000000001",
      })
      .where("id", "=", id)
      .execute();
    // Its reply is not lost yet: another instance may be doing it.
    expect((await loaded(id)).actions[0]).toMatchObject({ status: "running" });
    expect((await loaded(id)).actions[0].result).toBeUndefined();

    await silent(id);
    const after = await loaded(id);
    expect(after.messages.at(-1).stop).toBe("cut_off");
    expect(after.actions[0]).toMatchObject({
      status: "failed",
      result: { isError: true, content: { unknown: true } },
    });
    expect(after.actions[0].result.content.error).toContain("it is not known whether it was done");

    const before = called.decide_thing ?? 0;
    const pressed = await decideWith(id, action.id, { decision: "do" });
    expect(pressed.json.code).toBe("action_closed");
    expect(pressed.json.detail).toContain("not known whether it was done");
    expect(called.decide_thing ?? 0).toBe(before);
    await ask(id, "zz go on after the stop");
    expect(JSON.stringify(told("c_lost"))).toContain("not known whether it was done");
  }, 60_000);

  test("a change an older version left as being done ends when its chat is opened", async () => {
    say("zz left before", callOf("c_left", "decide_thing", {}), [{ type: "text", text: "ok" }]);
    const id = await conversation();
    const action = actionOf((await ask(id, "zz left before")).events);
    // The reply was ended as cut off, and the change stayed as it was.
    await t.db
      .updateTable("assistant_action")
      .set({ status: "running" })
      .where("id", "=", action.id)
      .execute();
    expect((await loaded(id)).actions[0]).toMatchObject({
      status: "failed",
      result: { content: { unknown: true } },
    });
  }, 60_000);

  test("an instance that was only slow writes the true end over it", async () => {
    let go = () => {};
    slow = new Promise((resolve) => {
      go = resolve;
    });
    say("zz slowly", callOf("c_slow", "decide_slowly", {}), [{ type: "text", text: "ok" }]);
    const id = await conversation();
    const action = actionOf((await ask(id, "zz slowly")).events);
    const pressed = decideWith(id, action.id, { decision: "do" });
    await expect.poll(() => called.decide_slowly).toBe(1);
    await silent(id);
    await new AssistantTurns(t.db).closeLost({ conversationId: id });
    expect((await rowOf(action.id)).result).toMatchObject({ unknown: true });
    go();
    await pressed;
    expect(await rowOf(action.id)).toMatchObject({
      status: "done",
      result: { did: "decide_slowly" },
    });
    expect(called.decide_slowly).toBe(1);
  }, 60_000);
});
