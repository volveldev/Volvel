import { createServer, request as httpRequest, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { Message } from "@volvel/assistant";
import {
  type AdapterOptions,
  type ProviderAdapter,
  SCRIPTED_KEY,
  type Script,
  type ScriptEvent,
  type ScriptedModelOptions,
  type ScriptTurn,
  scriptedAdapter,
} from "@volvel/assistant";
import { sql } from "@volvel/db";
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import {
  fitHistory,
  loadHistory,
  TRIM_KEEP_STEPS,
  trimNote,
  trimResults,
} from "./kernel/assistant/loop.js";
import { type AssistantTool, TOOL_SOURCES } from "./kernel/assistant/tools.js";
import {
  CUT_OFF_WORDS,
  CUT_WORDS,
  capWords,
  REPLY_STOPS,
  stopWords,
} from "./kernel/assistant/words.js";
import { PROVIDER_ADAPTERS } from "./kernel/assistant.js";
import { addUsage, thisMonth } from "./kernel/conversations.js";
import { HttpError } from "./kernel/errors.js";
import { type Client, startTestApp, type TestApp } from "./testing.js";

/**
 * The assistant's loop and its stream (#262, decision 0010), with the scripted adapter standing
 * in for a provider, so no key is needed: what streams, what waits for the person, what runs
 * once they confirm it, and every way a reply ends.
 */

const PASSWORD = "a-good-long-password";

// biome-ignore lint/suspicious/noExplicitAny: bodies are inspected freely
type Any = any;

let t: TestApp;
let url: string;
let tenant: string;
let dev: string;
let roles: Record<string, string>;
let alice: Client; // tenant admin: `*:*`, and so no assistant
const people: Record<string, { id: string; client: Client }> = {};

// ---------------------------------------------------------------- the stand-in provider

const turns: ScriptTurn[] = [];
const say = (text: string, ...steps: ScriptEvent[][]) => {
  for (const events of steps) turns.push({ when: "contains", text, events });
};
/** What each step was asked, in order. */
const calls: Parameters<NonNullable<ScriptedModelOptions["onCall"]>>[0][] = [];
/** The `fetch` each adapter was made with. */
const fetches: AdapterOptions["fetch"][] = [];
/** Replaces the scripted model for one test: an adapter of its own. */
let override: ((options: AdapterOptions) => ProviderAdapter) | undefined;

const script: Script = { turns };
const standIn = (options: AdapterOptions): ProviderAdapter => {
  fetches.push(options.fetch);
  if (override) return override(options);
  return {
    ...scriptedAdapter({ script, fetch: options.fetch, onCall: (call) => calls.push(call) }),
    id: "anthropic",
  };
};

// ---------------------------------------------------------------- the tools

/** How often each tool was called. */
const called: Record<string, number> = {};
const count = (name: string) => {
  called[name] = (called[name] ?? 0) + 1;
};

const testTools: (typeof TOOL_SOURCES)[number] = async (_kernel, caller, workspace) => {
  if (!workspace) return [];
  const at = { tenantId: workspace.tenantId, workspaceId: workspace.id };
  const tools: AssistantTool[] = [
    {
      name: "read_note",
      description: "Reads a note.",
      effect: "read",
      inputSchema: {
        type: "object",
        properties: { topic: { type: "string" } },
        required: ["topic"],
        additionalProperties: false,
      },
      // A note kept by a worker takes a while, and the line says so while it waits (#601).
      waiting: async (input) =>
        input.topic === "the clinic" ? "Asking a worker of the clinic's pool…" : undefined,
      call: async (input) => {
        count("read_note");
        return { note: `About ${String(input.topic)}: all is well.` };
      },
    },
    {
      name: "read_page",
      description: "Reads a long page.",
      effect: "read",
      inputSchema: {
        type: "object",
        properties: { page: { type: "string" } },
        required: ["page"],
        additionalProperties: false,
      },
      call: async (input) => {
        count("read_page");
        return { page: String(input.page), text: `${String(input.page)}: ${"words ".repeat(400)}` };
      },
    },
    {
      name: "refused_read",
      description: "Reads something the person may not.",
      effect: "read",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      call: async () => {
        count("refused_read");
        throw new HttpError(403, "forbidden", "This needs the secret:read permission.");
      },
    },
    {
      name: "broken_read",
      description: "Fails on the instance.",
      effect: "read",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      call: async () => {
        count("broken_read");
        throw new Error("The disk is on fire");
      },
    },
  ];
  // Offered, as every write is, only to whom may do it.
  if (await caller.allowed("run:write", at)) {
    tools.push({
      name: "write_note",
      description: "Writes a note.",
      effect: "operate",
      permission: "run:write",
      inputSchema: {
        type: "object",
        properties: { text: { type: "string", maxLength: 200 } },
        required: ["text"],
        additionalProperties: false,
      },
      describe: (input) => ({ summary: `Write the note "${String(input.text)}".` }),
      call: async (input, options) => {
        count("write_note");
        await caller.authorize("run:write", at);
        return caller.mutate(async (_trx, audit) => {
          await audit({
            action: "run.started",
            targetType: "note",
            targetId: options?.idempotencyKey ?? null,
            tenantId: workspace.tenantId,
            workspaceId: workspace.id,
            details: { text: input.text, via: "mcp" },
          });
          return { written: input.text };
        });
      },
    });
  }
  return tools;
};

// ---------------------------------------------------------------- the stream

interface Sent {
  event: string;
  data: Any;
}

/** Posts to a reply route and reads its stream, or its error. */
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
      let buffer = "";
      res.on("data", (chunk: string) => {
        text += chunk;
        buffer += chunk;
        for (let end = buffer.indexOf("\n\n"); end >= 0; end = buffer.indexOf("\n\n")) {
          const block = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          const event = block.match(/^event: (.*)$/m)?.[1];
          const data = block.match(/^data: (.*)$/m)?.[1];
          if (event && data) events.push({ event, data: JSON.parse(data) });
        }
      });
      res.on("end", resolve);
      res.on("close", resolve);
      res.on("error", () => resolve());
    });
    req.on("error", (error) => (req.destroyed ? resolve() : reject(error)));
  });
  req.end(payload);
  return {
    events,
    close: () => req.destroy(),
    /** The whole answer: its status, its events, and the JSON of an error. */
    async done() {
      await finished;
      const json = response?.headers["content-type"]?.includes("json") ? JSON.parse(text) : null;
      return { status: response?.statusCode, events, json };
    },
    async next(match: (event: Sent) => boolean, ms = 5000) {
      const deadline = Date.now() + ms;
      for (;;) {
        const found = events.find(match);
        if (found || Date.now() > deadline) return found;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    },
  };
}

const conversation = async (who = "uma") => {
  const made = await people[who]?.client.post(`/tenants/${tenant}/assistant/conversations`, {
    workspaceId: dev,
  });
  expect(made?.status, JSON.stringify(made?.body)).toBe(201);
  return made?.body.id as string;
};

const ask = (id: string, text: string, who = "uma") =>
  post(people[who]?.client as Client, `/tenants/${tenant}/assistant/conversations/${id}/messages`, {
    text,
    context: { area: "build", workspaceId: dev },
  });

const decide = (id: string, actionId: string, decision: "do" | "decline", who = "uma") =>
  post(
    people[who]?.client as Client,
    `/tenants/${tenant}/assistant/conversations/${id}/actions/${actionId}`,
    { decision },
  );

/** Reads a conversation's reply again (#725), from after the event `after`. */
function attach(id: string, after = 0, who = "uma") {
  const client = people[who]?.client as Client;
  const events: (Sent & { id: number })[] = [];
  let name: string | undefined;
  const req = httpRequest(
    `${url}/api/v1/tenants/${tenant}/assistant/conversations/${id}/reply?after=${after}`,
    { method: "GET", headers: { ...client.headers, origin: t.config.publicUrl } },
  );
  let status: number | undefined;
  let text = "";
  const finished = new Promise<void>((resolve) => {
    req.on("response", (res) => {
      status = res.statusCode;
      res.setEncoding("utf8");
      let buffer = "";
      res.on("data", (chunk: string) => {
        text += chunk;
        buffer += chunk;
        for (let end = buffer.indexOf("\n\n"); end >= 0; end = buffer.indexOf("\n\n")) {
          const block = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          const event = block.match(/^event: (.*)$/m)?.[1];
          const data = block.match(/^data: (.*)$/m)?.[1];
          const seq = block.match(/^id: (.*)$/m)?.[1];
          // Its name comes first, and has no number.
          if (event === "reply" && data) name = JSON.parse(data).id;
          else if (event && data) events.push({ event, data: JSON.parse(data), id: Number(seq) });
        }
      });
      res.on("end", resolve);
      res.on("close", resolve);
    });
    req.on("error", () => resolve());
  });
  req.end();
  return {
    events,
    name: () => name,
    close: () => req.destroy(),
    async done() {
      await finished;
      return { status, events, json: status !== 200 && text ? JSON.parse(text) : null };
    },
  };
}

/** Presses Stop in a conversation, as the dock does. */
const stopIn = (id: string, who = "uma") => {
  const client = people[who]?.client as Client;
  return client.post(`/tenants/${tenant}/assistant/conversations/${id}/stop`, {});
};

const types = (events: Sent[]) => events.map((one) => one.event);
const stopOf = (events: Sent[]) => events.find((one) => one.event === "stop")?.data;

const stored = (id: string) =>
  t.db
    .selectFrom("assistant_message")
    .selectAll()
    .where("conversation_id", "=", id)
    .orderBy("seq")
    .execute();

const auditOf = (actionId: string) =>
  t.db.selectFrom("audit_entry").selectAll().where("target_id", "=", actionId).execute();

/** The prompt of the last step the provider was asked, as text. */
const lastPrompt = () => JSON.stringify(calls.at(-1)?.prompt);

// ---------------------------------------------------------------- setup

async function person(name: string, held: { roleId: string; workspace?: boolean }[]) {
  const made = await alice.post(`/tenants/${tenant}/members`, {
    email: `${name}@loop.example`,
    name,
    password: PASSWORD,
  });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  const bindings: string[] = [];
  for (const one of held) {
    const bound = await alice.post(`/tenants/${tenant}/bindings`, {
      principalType: "member",
      principalId: made.body.id,
      roleId: one.roleId,
      ...(one.workspace ? { workspaceId: dev } : {}),
    });
    expect(bound.status, JSON.stringify(bound.body)).toBe(201);
    bindings.push(bound.body.id);
  }
  people[name] = {
    id: made.body.id as string,
    client: await t.signIn(`${name}@loop.example`, PASSWORD),
  };
  return bindings;
}

const settings = (body: Record<string, unknown>) =>
  alice.put(`/tenants/${tenant}/assistant/settings`, body);

let runner: string;

/** Waits until none of the person's replies is still being written on the instance. */
async function settled(who = "uma") {
  for (let i = 0; i < 200; i += 1) {
    const busy = await t.db
      .selectFrom("assistant_conversation")
      .select("id")
      .where("member_id", "=", people[who]?.id as string)
      .where("replying_since", "is not", null)
      .execute();
    if (busy.length === 0) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("A reply did not end.");
}

beforeAll(async () => {
  PROVIDER_ADAPTERS.anthropic = standIn;
  TOOL_SOURCES.push(testTools);
  t = await startTestApp();
  url = await t.app.listen({ host: "127.0.0.1", port: 0 });
  roles = Object.fromEntries(
    (
      await t.db.selectFrom("role").select(["id", "name"]).where("builtin", "=", true).execute()
    ).map((row) => [row.name, row.id]),
  );
  tenant = (await t.admin.post("/tenants", { slug: "loop", name: "Loop" })).body.id;
  const grant = await t.admin.post(`/tenants/${tenant}/access-grants`, {
    reason: "Setup",
    roleId: roles.tenant_admin,
  });
  const made = await t.admin.post(`/tenants/${tenant}/members`, {
    email: "alice@loop.example",
    name: "alice",
    password: PASSWORD,
  });
  await t.admin.post(`/tenants/${tenant}/bindings`, {
    principalType: "member",
    principalId: made.body.id,
    roleId: roles.tenant_admin,
  });
  await t.admin.delete(`/tenants/${tenant}/access-grants/${grant.body.id}`);
  people.alice = { id: made.body.id, client: await t.signIn("alice@loop.example", PASSWORD) };
  alice = people.alice.client;
  dev = (
    await alice.post(`/tenants/${tenant}/workspaces`, { slug: "dev", name: "Dev", type: "dev" })
  ).body.id;
  runner = (
    await alice.post(`/tenants/${tenant}/roles`, {
      name: "runner",
      permissions: ["*:read", "run:write"],
    })
  ).body.id;
  await person("uma", [
    { roleId: roles.assistant_user as string },
    { roleId: runner, workspace: true },
  ]);
  await person("ray", [
    { roleId: roles.assistant_user as string },
    { roleId: runner, workspace: true },
  ]);
  await person("nell", [{ roleId: roles.viewer as string }]);

  say("hello", [{ type: "text", text: "Hello there, how can I help?" }]);
  say(
    "read please",
    [{ type: "tool_call", id: "call_read", name: "read_note", input: { topic: "runs" } }],
    [{ type: "text", text: "All is well with the runs." }],
  );
  say(
    "read the clinic's",
    [{ type: "tool_call", id: "call_clinic", name: "read_note", input: { topic: "the clinic" } }],
    [{ type: "text", text: "All is well at the clinic." }],
  );
  say(
    "write please",
    [{ type: "tool_call", id: "call_write", name: "write_note", input: { text: "hi" } }],
    [{ type: "text", text: "Handled." }],
  );
  say(
    "two writes",
    [
      { type: "tool_call", id: "call_w1", name: "write_note", input: { text: "one" } },
      { type: "tool_call", id: "call_w2", name: "write_note", input: { text: "two" } },
    ],
    [{ type: "text", text: "Both handled." }],
  );
  say(
    "refused read",
    [{ type: "tool_call", id: "call_refused", name: "refused_read", input: {} }],
    [{ type: "text", text: "You may not read that." }],
  );
  say("broken read", [{ type: "tool_call", id: "call_broken", name: "broken_read", input: {} }]);
  say(
    "bad input",
    [{ type: "tool_call", id: "call_bad", name: "read_note", input: { topic: 5 } }],
    [{ type: "text", text: "I will ask again properly." }],
  );
  say(
    "keep reading",
    ...Array.from({ length: 25 }, (_, i): ScriptEvent[] => [
      { type: "tool_call", id: `call_k${i}`, name: "read_note", input: { topic: `page ${i}` } },
    ]),
  );
  say(
    "costly",
    [
      { type: "tool_call", id: "call_cost", name: "read_note", input: { topic: "money" } },
      { type: "usage", input: 5000, output: 10 },
    ],
    [{ type: "text", text: "Never asked." }],
  );
  say(
    "read many pages",
    ...Array.from({ length: 8 }, (_, i): ScriptEvent[] => [
      { type: "tool_call", id: `call_p${i}`, name: "read_page", input: { page: `p${i}` } },
    ]),
    [{ type: "tool_call", id: "call_again", name: "read_page", input: { page: "p0" } }],
    [{ type: "text", text: "Read them all." }],
  );
  say("decline politely", [{ type: "stop", reason: "refusal" }]);
  say("too busy", [{ type: "error", kind: "rate_limited", retryAfter: 20 }]);
  // Long enough to close the page part way, short enough to wait for its end (#725).
  turns.push({
    when: "contains",
    text: "tell a short story",
    delayMs: 25,
    events: [{ type: "text", text: "Once upon a time ".repeat(30) }],
  });
  turns.push({
    when: "contains",
    text: "tell a long story",
    delayMs: 40,
    events: [{ type: "text", text: "Once upon a time ".repeat(200) }],
  });

  await settings({
    provider: "anthropic",
    key: SCRIPTED_KEY,
    model: "scripted-quick",
    enabled: true,
  });
}, 90_000);

afterAll(async () => {
  TOOL_SOURCES.splice(TOOL_SOURCES.indexOf(testTools), 1);
  Reflect.deleteProperty(PROVIDER_ADAPTERS, "anthropic");
  await t?.stop();
});

beforeEach(() => {
  override = undefined;
});

// ---------------------------------------------------------------- tests

describe("a reply streams", () => {
  test('"hello" streams text, then usage, saved and stop:end; the message keeps the whole text and its tokens', async () => {
    const id = await conversation();
    const { status, events } = await ask(id, "hello").done();
    expect(status).toBe(200);
    const kinds = types(events);
    expect(kinds.filter((one) => one === "text").length).toBeGreaterThan(1);
    expect(kinds.slice(kinds.lastIndexOf("text") + 1)).toEqual(["usage", "saved", "stop"]);
    expect(stopOf(events)).toEqual({ reason: "end", message: "" });
    const said = events
      .filter((one) => one.event === "text")
      .map((one) => one.data.delta)
      .join("");
    expect(said).toBe("Hello there, how can I help?");
    const rows = await stored(id);
    expect(rows.map((row) => row.role)).toEqual(["user", "assistant"]);
    const reply = rows[1] as Any;
    expect(reply.parts).toEqual([{ type: "text", text: said }]);
    expect(reply.output_tokens).toBeGreaterThan(0);
    expect(reply.stop).toBe("end");
    expect(events.find((one) => one.event === "saved")?.data.messageId).toBe(reply.id);
    // The person's message keeps where they were.
    expect((rows[0] as Any).context).toEqual({ area: "build", workspaceId: dev });
    // The conversation's tokens and the month's counter both have it.
    const usage = await alice.get(`/tenants/${tenant}/assistant/usage`);
    expect(usage.body.people.find((one: Any) => one.memberId === people.uma?.id).output).toBe(
      reply.output_tokens,
    );
  });

  test("a read that waits on a worker says so while it runs, and only then (#601, POLISH-001)", async () => {
    const waited = (await ask(await conversation(), "read the clinic's").done()).events
      .filter((one) => one.event === "tool")
      .map((one) => one.data);
    expect(waited).toEqual([
      {
        id: "call_clinic",
        name: "read_note",
        phase: "running",
        summary: "Using read_note…",
        words: "Asking a worker of the clinic's pool…",
      },
      { id: "call_clinic", name: "read_note", phase: "done", summary: "Used read_note." },
    ]);
  });

  test("a read tool runs at once: tool running and done, and the second call gets its result", async () => {
    const id = await conversation();
    const before = called.read_note ?? 0;
    const { events } = await ask(id, "read please").done();
    expect(called.read_note).toBe(before + 1);
    const tool = events.filter((one) => one.event === "tool").map((one) => one.data);
    expect(tool).toEqual([
      { id: "call_read", name: "read_note", phase: "running", summary: "Using read_note…" },
      { id: "call_read", name: "read_note", phase: "done", summary: "Used read_note." },
    ]);
    // Never the arguments, in plain words.
    expect(JSON.stringify(tool)).not.toContain("runs");
    expect(lastPrompt()).toContain("About runs: all is well.");
    expect(stopOf(events).reason).toBe("end");
    expect((await stored(id)).map((row) => row.role)).toEqual([
      "user",
      "assistant",
      "tool",
      "assistant",
    ]);
  });

  test("a tool's refusal reaches the model as its result, in words, and the reply goes on", async () => {
    const id = await conversation();
    const { events } = await ask(id, "refused read").done();
    expect(events.find((one) => one.event === "tool" && one.data.phase === "failed")?.data).toEqual(
      {
        id: "call_refused",
        name: "refused_read",
        phase: "failed",
        summary: "refused_read did not work: This needs the secret:read permission.",
      },
    );
    expect(lastPrompt()).toContain("This needs the secret:read permission.");
    expect(stopOf(events).reason).toBe("end");
  });

  test("an input that does not fit its schema is never run; the model is told why", async () => {
    const id = await conversation();
    const before = called.read_note ?? 0;
    const { events } = await ask(id, "bad input").done();
    expect(called.read_note ?? 0).toBe(before);
    expect(lastPrompt()).toContain("does not fit its schema, so nothing was run");
    expect(stopOf(events).reason).toBe("end");
  });

  test("a tool failing on the instance ends the reply with error", async () => {
    const id = await conversation();
    const { events } = await ask(id, "broken read").done();
    expect(stopOf(events)).toEqual({ reason: "error", message: stopWords("error") });
    expect(JSON.stringify(events)).not.toContain("on fire");
  });

  test("a refusal says so in words naming the provider's model", async () => {
    const id = await conversation();
    const { events } = await ask(id, "decline politely").done();
    expect(stopOf(events)).toEqual({
      reason: "refusal",
      message: "Claude declined to answer this. Ask in other words, or start a new chat.",
    });
    const rows = await stored(id);
    expect(rows.at(-1)?.stop).toBe("refusal");
    expect(rows.at(-1)?.stop_message).toContain("Claude declined");
  });

  test("a provider's rate limit ends the reply with rate_limited and its wait", async () => {
    const id = await conversation();
    const { events } = await ask(id, "too busy").done();
    expect(stopOf(events)).toEqual({
      reason: "rate_limited",
      message: "The provider is busy. Try again in 20 seconds.",
    });
  });
});

describe("a write waits for the person", () => {
  test("nothing is written: an action event, stop:waiting, and a pending row", async () => {
    const id = await conversation();
    const audits = await t.db.selectFrom("audit_entry").select("id").execute();
    const before = called.write_note ?? 0;
    const { events } = await ask(id, "write please").done();
    expect(called.write_note ?? 0).toBe(before);
    expect((await t.db.selectFrom("audit_entry").select("id").execute()).length).toBe(
      audits.length,
    );
    const action = events.find((one) => one.event === "action")?.data;
    expect(action).toMatchObject({ tool: "write_note", summary: 'Write the note "hi".' });
    expect(stopOf(events)).toEqual({ reason: "waiting", message: stopWords("waiting") });
    const row = await t.db
      .selectFrom("assistant_action")
      .selectAll()
      .where("id", "=", action.id)
      .executeTakeFirstOrThrow();
    expect(row).toMatchObject({ status: "pending", tool: "write_note", input: { text: "hi" } });
    // The conversation as it is read back has the card.
    const read = await people.uma?.client.get(`/tenants/${tenant}/assistant/conversations/${id}`);
    expect(read?.body.actions).toMatchObject([
      {
        id: action.id,
        status: "pending",
        callId: expect.any(String),
        inputs: [{ name: "text", value: "hi" }],
        workspace: { id: dev, type: "dev" },
        wroteAgain: false,
      },
    ]);
  });

  test("do runs it once, as the member, audited via the assistant; pressing again is 409", async () => {
    const id = await conversation();
    const action = (await ask(id, "write please").done()).events.find(
      (one) => one.event === "action",
    )?.data;
    const before = called.write_note ?? 0;
    const { status, events } = await decide(id, action.id, "do").done();
    expect(status).toBe(200);
    expect(called.write_note).toBe(before + 1);
    expect(events.filter((one) => one.event === "tool").map((one) => one.data.phase)).toEqual([
      "running",
      "done",
    ]);
    expect(stopOf(events).reason).toBe("end");
    expect(lastPrompt()).toContain('{"written":"hi"}');
    const [entry] = await auditOf(action.id);
    expect(entry).toMatchObject({ actor_type: "member", actor_id: people.uma?.id });
    expect(entry?.details).toMatchObject({
      via: "assistant",
      conversationId: id,
      actionId: action.id,
    });

    const again = await decide(id, action.id, "do").done();
    expect(again.status).toBe(409);
    expect(again.json).toMatchObject({ code: "action_closed", detail: "This was already done." });
    expect(called.write_note).toBe(before + 1);
    expect(await auditOf(action.id)).toHaveLength(1);
  });

  test("a double press from two tabs runs it once", async () => {
    const id = await conversation();
    const action = (await ask(id, "write please").done()).events.find(
      (one) => one.event === "action",
    )?.data;
    const before = called.write_note ?? 0;
    const [one, two] = await Promise.all([
      decide(id, action.id, "do").done(),
      decide(id, action.id, "do").done(),
    ]);
    expect([one.status, two.status].sort()).toEqual([200, 409]);
    expect(called.write_note).toBe(before + 1);
    expect(await auditOf(action.id)).toHaveLength(1);
  });

  test("decline writes nothing, and the model is told the person declined", async () => {
    const id = await conversation();
    const action = (await ask(id, "write please").done()).events.find(
      (one) => one.event === "action",
    )?.data;
    const before = called.write_note ?? 0;
    const { events } = await decide(id, action.id, "decline").done();
    expect(called.write_note ?? 0).toBe(before);
    expect(await auditOf(action.id)).toEqual([]);
    expect(lastPrompt()).toContain("The person declined this, so it was not done.");
    expect(stopOf(events).reason).toBe("end");
    const row = await t.db
      .selectFrom("assistant_action")
      .select("status")
      .where("id", "=", action.id)
      .executeTakeFirstOrThrow();
    expect(row.status).toBe("declined");
  });

  test("two writes are decided in order; the reply goes on once both are", async () => {
    const id = await conversation();
    const actions = (await ask(id, "two writes").done()).events
      .filter((one) => one.event === "action")
      .map((one) => one.data);
    expect(actions.map((one) => one.summary)).toEqual([
      'Write the note "one".',
      'Write the note "two".',
    ]);
    const early = await decide(id, actions[1].id, "do").done();
    expect(early.status).toBe(409);
    expect(early.json.code).toBe("not_in_order");
    const first = await decide(id, actions[0].id, "decline").done();
    expect(stopOf(first.events)).toEqual({
      reason: "waiting",
      message: "One more change waits for you. Press Do it to make it, or Don't.",
    });
    const second = await decide(id, actions[1].id, "do").done();
    expect(stopOf(second.events).reason).toBe("end");
    expect(lastPrompt()).toContain("The person declined this");
    expect(lastPrompt()).toContain('"written":"two"');
  });

  test("losing the permission between the proposal and do refuses it with 403, and the tool is not called", async () => {
    const id = await conversation("ray");
    const action = (await ask(id, "write please", "ray").done()).events.find(
      (one) => one.event === "action",
    )?.data;
    const binding = await t.db
      .selectFrom("binding")
      .select("id")
      .where("principal_id", "=", people.ray?.id as string)
      .where("role_id", "=", runner)
      .executeTakeFirstOrThrow();
    expect((await alice.delete(`/tenants/${tenant}/bindings/${binding.id}`)).status).toBe(204);
    const before = called.write_note ?? 0;
    const refused = await decide(id, action.id, "do", "ray").done();
    expect(refused.status).toBe(403);
    expect(refused.json.detail).toBe(
      "This needs the run:write permission, which you no longer hold here, so it was not done.",
    );
    expect(called.write_note ?? 0).toBe(before);
    expect(refused.events).toEqual([]);
    // Still waiting, it can be declined: that needs no permission (#460).
    const declined = await decide(id, action.id, "decline", "ray").done();
    expect(declined.status).toBe(200);
    expect(called.write_note ?? 0).toBe(before);
  });

  test("a new message declines what waited, kept as written again; pressing it then answers 409 in words", async () => {
    const id = await conversation();
    const action = (await ask(id, "write please").done()).events.find(
      (one) => one.event === "action",
    )?.data;
    await ask(id, "hello").done();
    // The call that waited is answered as not done, so the provider is never sent a call alone.
    expect(lastPrompt()).toContain("The person wrote a new message instead of confirming this");
    const late = await decide(id, action.id, "do").done();
    expect(late.status).toBe(409);
    expect(late.json.detail).toBe(
      "This was declined, so it was not done. Ask again if you still want it.",
    );
    const read = await people.uma?.client.get(`/tenants/${tenant}/assistant/conversations/${id}`);
    const kept = read?.body.actions.find((one: { id: string }) => one.id === action.id);
    expect(kept).toMatchObject({ status: "declined", wroteAgain: true });
    expect(Date.parse(kept.expiresAt) - Date.parse(kept.createdAt)).toBe(30 * 60_000);
  });

  test("one that waited 30 minutes expires", async () => {
    const id = await conversation();
    const action = (await ask(id, "write please").done()).events.find(
      (one) => one.event === "action",
    )?.data;
    await t.db
      .updateTable("assistant_action")
      .set({ created_at: new Date(Date.now() - 31 * 60_000) } as never)
      .where("id", "=", action.id)
      .execute();
    const late = await decide(id, action.id, "do").done();
    expect(late.status).toBe(409);
    expect(late.json.detail).toBe("This was not done. Ask again if you still want it.");
    const row = await t.db
      .selectFrom("assistant_action")
      .select("status")
      .where("id", "=", action.id)
      .executeTakeFirstOrThrow();
    expect(row.status).toBe("expired");
  });
});

describe("before any stream opens", () => {
  test("a member without assistant:write, and a tenant admin with *:*, get 403 naming it", async () => {
    const id = await conversation();
    for (const client of [people.nell?.client, alice] as Client[]) {
      const refused = await post(
        client,
        `/tenants/${tenant}/assistant/conversations/${id}/messages`,
        { text: "hello" },
      ).done();
      expect(refused.status).toBe(403);
      expect(refused.json.detail).toBe("This needs the assistant:write permission.");
      expect(refused.events).toEqual([]);
    }
  });

  test("the instance switch, the tenant's switch and no key each answer their own code", async () => {
    const id = await conversation();
    const expectRefused = async (code: string, words: RegExp) => {
      const refused = await ask(id, "hello").done();
      expect(refused.status).toBe(409);
      expect(refused.json.code).toBe(code);
      expect(refused.json.detail).toMatch(words);
      expect(refused.events).toEqual([]);
    };
    t.kernel.config.limits.assistantOff = true;
    try {
      await expectRefused("assistant_off", /ASSISTANT_OFF/);
    } finally {
      t.kernel.config.limits.assistantOff = false;
    }
    await settings({ enabled: false });
    await expectRefused("assistant_off", /Governance › AI assistant/);
    await settings({ key: null });
    await expectRefused("assistant_not_set_up", /Governance › AI assistant/);
    await settings({ key: SCRIPTED_KEY, model: "scripted-quick", enabled: true });
    expect((await ask(id, "hello").done()).status).toBe(200);
  });

  test("a second message while a reply runs answers 409 conversation_busy", async () => {
    const id = await conversation();
    const first = ask(id, "tell a long story");
    await first.next((one) => one.event === "text");
    const second = await ask(id, "hello").done();
    expect(second.status).toBe(409);
    expect(second.json.code).toBe("conversation_busy");
    // Closing the page does not free it: the reply goes on (#725).
    first.close();
    await first.done();
    const third = await ask(id, "hello").done();
    expect(third.json.code).toBe("conversation_busy");
    await stopIn(id);
    await settled();
  });

  test("a third reply at once for one person answers 429 with retry-after", async () => {
    const [a, b, c] = [await conversation(), await conversation(), await conversation()];
    const one = ask(a, "tell a long story");
    const two = ask(b, "tell a long story");
    await one.next((event) => event.event === "text");
    await two.next((event) => event.event === "text");
    const three = ask(c, "hello");
    const answered = await three.done();
    expect(answered.status).toBe(429);
    expect(answered.json.code).toBe("too_many_streams");
    expect(answered.json.detail).toMatch(/still writing two replies for you in other chats/);
    // Replies with no page reading them still count (#725).
    one.close();
    two.close();
    await Promise.all([one.done(), two.done()]);
    expect((await ask(c, "hello").done()).json.code).toBe("too_many_streams");
    await Promise.all([stopIn(a), stopIn(b)]);
    await settled();
  });

  test("past the cap, a message is refused with cap_reached", async () => {
    const id = await conversation();
    await settings({ monthlyCapTokens: 1 });
    try {
      await addUsage(t.db, tenant, people.uma?.id as string, { input: 1, output: 0 });
      const refused = await ask(id, "hello").done();
      expect(refused.status).toBe(429);
      expect(refused.json).toMatchObject({ code: "cap_reached", detail: capWords() });
      // Said before anything is written, too: a console that opens then draws the cap's line.
      const state = await people.uma?.client.get(`/tenants/${tenant}/assistant`);
      expect(state?.body).toMatchObject({ state: "ready", capped: capWords() });
    } finally {
      await settings({ monthlyCapTokens: null });
    }
    const under = await people.uma?.client.get(`/tenants/${tenant}/assistant`);
    expect(under?.body.capped).toBeUndefined();
  });
});

describe("limits", () => {
  test("a call past the cap ends the reply with stop:cap_reached, and no further call is made", async () => {
    const id = await conversation();
    const used = await alice.get(`/tenants/${tenant}/assistant/usage`);
    await settings({ monthlyCapTokens: used.body.total.input + used.body.total.output + 100 });
    try {
      const before = calls.length;
      const { events } = await ask(id, "costly").done();
      expect(calls.length).toBe(before + 1);
      expect(stopOf(events)).toEqual({ reason: "cap_reached", message: capWords() });
    } finally {
      await settings({ monthlyCapTokens: null });
    }
  });

  test("a 21st step ends with stop:limit", async () => {
    const id = await conversation();
    const before = calls.length;
    const { events } = await ask(id, "keep reading").done();
    expect(calls.length - before).toBe(20);
    expect(stopOf(events)).toEqual({
      reason: "limit",
      message: stopWords("limit", { limit: { kind: "steps", steps: 20 } }),
    });
  });

  test("a reply past the time limit ends with stop:limit", async () => {
    const id = await conversation();
    t.kernel.config.limits.assistantTurnSeconds = 1;
    try {
      const { events } = await ask(id, "tell a long story").done();
      expect(stopOf(events)).toEqual({
        reason: "limit",
        message: stopWords("limit", { limit: { kind: "time", seconds: 1 } }),
      });
      expect((await stored(id)).at(-1)?.stop).toBe("limit");
    } finally {
      t.kernel.config.limits.assistantTurnSeconds = 300;
    }
  });

  /** Waits for the last message kept in the conversation to end with `reason`. */
  const endedAs = async (id: string, reason: string, ms = 2000) => {
    let rows = await stored(id);
    for (let i = 0; i < ms / 20 && rows.at(-1)?.stop !== reason; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 20));
      rows = await stored(id);
    }
    return rows;
  };

  test("a reply whose connection closes goes on to its end, and is kept whole (#725)", async () => {
    await settled();
    const id = await conversation();
    const reply = ask(id, "tell a short story");
    await reply.next((one) => one.event === "text" && reply.events.length > 5);
    const signal = calls.at(-1)?.abortSignal;
    reply.close();
    await reply.done();
    const rows = await endedAs(id, "end", 20_000);
    expect(signal?.aborted).toBe(false);
    const last = rows.at(-1) as Any;
    expect(last.parts[0].text).toBe("Once upon a time ".repeat(30));
    // Nobody saw it end: the dot waits for them. The conversation is marked over just after its
    // last message is kept, so the list may say `writing` for a moment first.
    await expect
      .poll(
        async () =>
          (await people.uma?.client.get(`/tenants/${tenant}/assistant/replies`))?.body.items,
        { timeout: 5_000, interval: 50 },
      )
      .toContainEqual(expect.objectContaining({ id, state: "ready" }));
    await settled();
  }, 30_000);

  test("attaching after a close sends what was missed, then the rest as it is written (#725)", async () => {
    await settled();
    const id = await conversation();
    const reply = ask(id, "tell a short story");
    await reply.next((one) => one.event === "text" && reply.events.length > 5);
    reply.close();
    await reply.done();
    // While it is written, the conversation says so, and where its reply began.
    const read = await people.uma?.client.get(`/tenants/${tenant}/assistant/conversations/${id}`);
    expect(read?.body).toMatchObject({ replying: true, turnFromSeq: 0 });
    const replies = await people.uma?.client.get(`/tenants/${tenant}/assistant/replies`);
    expect(replies?.body.items).toContainEqual(expect.objectContaining({ id, state: "writing" }));
    // From the start: every event, numbered in order, the text whole, then the end.
    const whole = attach(id);
    const { events } = await whole.done();
    expect(events.map((one) => one.id)).toEqual(events.map((_, i) => i + 1));
    const text = events
      .filter((one) => one.event === "text")
      .map((one) => one.data.delta)
      .join("");
    expect(text).toBe("Once upon a time ".repeat(30));
    expect(stopOf(events)).toEqual({ reason: "end", message: "" });
    // From part way: only what came after.
    const rest = await attach(id, 10).done();
    expect(rest.events[0]?.id).toBe(11);
    expect(rest.events.at(-1)?.event).toBe("stop");
    // Another person's conversation is not theirs to read.
    expect((await attach(id, 0, "ray").done()).status).toBe(404);
    await settled();
  }, 30_000);

  test("a reply read again on another replica follows it from what is kept (#725)", async () => {
    await settled();
    const id = await conversation();
    const reply = ask(id, "tell a short story");
    await reply.next((one) => one.event === "text" && reply.events.length > 5);
    reply.close();
    await reply.done();
    // As if another replica wrote it: this one reads the table, and looks again for more.
    const running = t.kernel.assistantTurns.here(id);
    expect(running).toBeDefined();
    const here = t.kernel.assistantTurns.here.bind(t.kernel.assistantTurns);
    t.kernel.assistantTurns.here = () => undefined;
    try {
      const { events } = await attach(id, 3).done();
      expect(events[0]?.id).toBe(4);
      expect(events.map((one) => one.id)).toEqual(events.map((_, i) => i + 4));
      expect(stopOf(events)).toEqual({ reason: "end", message: "" });
    } finally {
      t.kernel.assistantTurns.here = here;
    }
    await settled();
  }, 30_000);

  test("Stop after attaching again ends the reply as stopped, on every stream (#725)", async () => {
    await settled();
    const id = await conversation();
    const reply = ask(id, "tell a long story");
    await reply.next((one) => one.event === "text" && reply.events.length > 5);
    reply.close();
    await reply.done();
    const again = attach(id);
    for (let i = 0; i < 100 && again.events.length < 10; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect((await stopIn(id)).body).toEqual({ asked: true });
    const { events } = await again.done();
    expect(stopOf(events)).toEqual({ reason: "stopped", message: stopWords("stopped") });
    const last = (await endedAs(id, "stopped")).at(-1) as Any;
    expect(last.stop_message).toBe(stopWords("stopped"));
    expect(last.parts[0].text.length).toBeLessThan("Once upon a time ".repeat(200).length);
    await settled();
    // The person stopped it: there is nothing for them to see.
    const replies = await people.uma?.client.get(`/tenants/${tenant}/assistant/replies`);
    expect(replies?.body.items.map((one: Any) => one.id)).not.toContain(id);
  }, 30_000);

  test("Stop, asked on another replica, reaches the reply within a second or so (#725)", async () => {
    await settled();
    const id = await conversation();
    const reply = ask(id, "tell a long story");
    await reply.next((one) => one.event === "text" && reply.events.length > 5);
    // Noted, not ended here: the replica that writes it reads the note.
    await t.db
      .updateTable("assistant_conversation")
      .set({ stop_asked_at: new Date() })
      .where("id", "=", id)
      .execute();
    const { events } = await reply.done();
    expect(stopOf(events)?.reason).toBe("stopped");
    await settled();
  }, 30_000);

  test("a reply the instance ends as it stops is kept, cut_off, and says why (#725)", async () => {
    await settled();
    const id = await conversation();
    const reply = ask(id, "tell a long story");
    await reply.next((one) => one.event === "text" && reply.events.length > 5);
    // What `close` does to each turn this replica runs, as the instance stops.
    t.kernel.assistantTurns.here(id)?.controller.abort();
    const { events } = await reply.done();
    expect(stopOf(events)).toEqual({ reason: "cut_off", message: CUT_OFF_WORDS });
    const last = (await endedAs(id, "cut_off")).at(-1) as Any;
    expect(last.parts[0].text.startsWith("Once upon a time")).toBe(true);
    await settled();
  });

  test("a reply lost with its replica ends cut_off, keeping the text it streamed (#725)", async () => {
    await settled();
    const id = await conversation();
    // What a replica that went away left: a turn being written, its last beat long ago.
    const turnId = crypto.randomUUID();
    await t.db
      .updateTable("assistant_conversation")
      .set({
        turn_id: turnId,
        turn_from_seq: 0,
        replying_since: new Date(Date.now() - 120_000),
        replying_beat: new Date(Date.now() - 60_000),
      })
      .where("id", "=", id)
      .execute();
    await t.db
      .insertInto("assistant_turn_event")
      .values(
        [
          ["text", { delta: "Half " }],
          ["usage", { input: 1, output: 1 }],
          ["text", { delta: "a story" }],
        ].map(([type, data], i) => ({
          tenant_id: tenant,
          conversation_id: id,
          turn_id: turnId,
          seq: i + 1,
          type: type as string,
          data: JSON.stringify(data),
        })),
      )
      .execute();
    const { events } = await attach(id).done();
    expect(events.map((one) => one.event)).toEqual(["text", "usage", "text", "saved", "stop"]);
    expect(stopOf(events)).toEqual({ reason: "cut_off", message: CUT_OFF_WORDS });
    const last = (await stored(id)).at(-1) as Any;
    expect(last).toMatchObject({ stop: "cut_off", stop_message: CUT_OFF_WORDS });
    expect(last.parts).toEqual([{ type: "text", text: "a story" }]);
    // It holds nothing up, and the person has a reply to see.
    const replies = await people.uma?.client.get(`/tenants/${tenant}/assistant/replies`);
    expect(replies?.body.items).toContainEqual(expect.objectContaining({ id, state: "ready" }));
    expect((await ask(id, "hello").done()).status).toBe(200);
  });

  test("a lost reply whose tidy-up write fails is kept to retry, not dropped", async () => {
    await settled();
    const id = await conversation();
    // What a replica that went away left: a turn being written, its last beat long ago.
    const turnId = crypto.randomUUID();
    await t.db
      .updateTable("assistant_conversation")
      .set({
        turn_id: turnId,
        turn_from_seq: 0,
        replying_since: new Date(Date.now() - 120_000),
        replying_beat: new Date(Date.now() - 60_000),
      })
      .where("id", "=", id)
      .execute();
    await t.db
      .insertInto("assistant_turn_event")
      .values(
        [
          ["text", { delta: "Half " }],
          ["usage", { input: 1, output: 1 }],
          ["text", { delta: "a story" }],
        ].map(([type, data], i) => ({
          tenant_id: tenant,
          conversation_id: id,
          turn_id: turnId,
          seq: i + 1,
          type: type as string,
          data: JSON.stringify(data),
        })),
      )
      .execute();
    // A database write fails while tidying up: a trigger makes keeping the cut-off message reject.
    await sql`drop trigger if exists lost_boom on assistant_message`.execute(t.db);
    await sql`create or replace function lost_boom() returns trigger language plpgsql as
      $$ begin raise exception 'write failed'; end $$`.execute(t.db);
    await sql`create trigger lost_boom before insert on assistant_message
      for each row execute function lost_boom()`.execute(t.db);
    // closeLost logs a failed tidy-up and goes on, so it resolves either way.
    await t.kernel.assistantTurns.closeLost({ conversationId: id });
    // The reply is not dropped: the turn is left for the next closeLost, and nothing half-written
    // was committed.
    const during = await t.db
      .selectFrom("assistant_conversation")
      .select("replying_since")
      .where("id", "=", id)
      .executeTakeFirstOrThrow();
    expect(during.replying_since).not.toBeNull();
    expect(await stored(id)).toEqual([]);
    // The write works again: the next closeLost keeps the text and clears the claim.
    await sql`drop trigger lost_boom on assistant_message`.execute(t.db);
    await sql`drop function lost_boom()`.execute(t.db);
    await t.kernel.assistantTurns.closeLost({ conversationId: id });
    const after = await t.db
      .selectFrom("assistant_conversation")
      .select(["replying_since", "unseen"])
      .where("id", "=", id)
      .executeTakeFirstOrThrow();
    expect(after.replying_since).toBeNull();
    expect(after.unseen).toBe("ready");
    const kept = (await stored(id)).at(-1) as Any;
    expect(kept).toMatchObject({ stop: "cut_off", stop_message: CUT_OFF_WORDS });
    expect(kept.parts).toEqual([{ type: "text", text: "a story" }]);
  });

  test("seen takes a reply off the list; a reply waiting on the person says so (#725)", async () => {
    await settled();
    const id = await conversation();
    await ask(id, "write please").done();
    const uma = people.uma?.client as Client;
    let replies = await uma.get(`/tenants/${tenant}/assistant/replies`);
    expect(replies.body.items).toContainEqual(expect.objectContaining({ id, state: "waiting" }));
    const listed = await uma.get(`/tenants/${tenant}/assistant/conversations`);
    expect(listed.body.items).toContainEqual(
      expect.objectContaining({ id, waiting: true, replying: false, unseen: "waiting" }),
    );
    expect(
      (await uma.post(`/tenants/${tenant}/assistant/conversations/${id}/seen`, {})).status,
    ).toBe(204);
    replies = await uma.get(`/tenants/${tenant}/assistant/replies`);
    expect(replies.body.items.map((one: Any) => one.id)).not.toContain(id);
    // Still waiting on them, seen or not.
    const again = await uma.get(`/tenants/${tenant}/assistant/conversations/${id}`);
    expect(again.body).toMatchObject({ waiting: true, unseen: null });
    // Only the person's own.
    expect(
      (await people.ray?.client.post(`/tenants/${tenant}/assistant/conversations/${id}/seen`, {}))
        ?.status,
    ).toBe(404);
    // Nothing written since this version: nothing to read again.
    const fresh = await conversation();
    expect((await attach(fresh).done()).json).toMatchObject({ code: "no_reply" });
  });

  test("Stop, asked before the connection closes, keeps the reply as stopped; the next reply is not (#359)", async () => {
    await settled();
    const id = await conversation();
    const path = `/tenants/${tenant}/assistant/conversations/${id}/stop`;
    const uma = people.uma?.client as Client;
    // Nothing is being written: nothing is noted.
    expect((await uma.post(path, {})).body).toEqual({ asked: false });
    const reply = ask(id, "tell a long story");
    await reply.next((one) => one.event === "text" && reply.events.length > 5);
    // Only the person whose conversation it is stops it.
    expect((await people.ray?.client.post(path, {}))?.status).toBe(404);
    expect((await uma.post(path, {})).body).toEqual({ asked: true });
    const { events } = await reply.done();
    expect(stopOf(events)?.reason).toBe("stopped");
    const last = (await endedAs(id, "stopped")).at(-1) as Any;
    expect(last.stop).toBe("stopped");
    expect(last.stop_message).toBe(stopWords("stopped"));
    await settled();
    const row = await t.db
      .selectFrom("assistant_conversation")
      .select("stop_asked_at")
      .where("id", "=", id)
      .executeTakeFirstOrThrow();
    expect(row.stop_asked_at).toBeNull();
    // A later reply is not stopped by the earlier Stop.
    const again = ask(id, "hello");
    expect(stopOf((await again.done()).events)?.reason).toBe("end");
    await settled();
  });

  test("a Stop names its reply: one that comes late does not end the next reply", async () => {
    await settled();
    const id = await conversation();
    const path = `/tenants/${tenant}/assistant/conversations/${id}/stop`;
    const uma = people.uma?.client as Client;
    const named = (events: Sent[]) => events.find((one) => one.event === "reply")?.data.id;
    const first = await ask(id, "hello").done();
    const ended = named(first.events);
    expect(first.events[0]?.event).toBe("reply");
    const next = ask(id, "tell a long story");
    await next.next((one) => one.event === "text" && next.events.length > 5);
    const now = named(next.events);
    expect(now).not.toBe(ended);
    // Read again, on this or another connection, it has the same name.
    const again = attach(id);
    await vi.waitFor(() => expect(again.name()).toBe(now));
    const read = next.events.length;
    expect((await uma.post(path, { reply: ended })).body).toEqual({ asked: false });
    await next.next(() => next.events.length > read + 5);
    expect(stopOf(next.events)).toBeUndefined();
    expect((await uma.post(path, { reply: now })).body).toEqual({ asked: true });
    expect(stopOf((await next.done()).events)?.reason).toBe("stopped");
    await again.done();
    await settled();
  });
});

describe("egress", () => {
  let server: Server;
  let hangs: string;
  const opened: IncomingMessage[] = [];
  beforeAll(async () => {
    server = createServer((req) => {
      opened.push(req);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    hangs = `http://127.0.0.1:${(server.address() as AddressInfo).port}/hangs`;
  });
  afterAll(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  test("the adapter's fetch is the egress guard's, ended by the loop's signal", async () => {
    let refused: unknown;
    let ended: unknown;
    override = (options) => ({
      ...scriptedAdapter({ script: { turns: [] } }),
      id: "anthropic",
      async *stream() {
        refused = await options.fetch("http://169.254.169.254/latest").catch((error) => error);
        yield { type: "text", delta: "Asking…" };
        ended = await options.fetch(hangs).catch((error) => error);
        yield { type: "stop", reason: "error", error: { kind: "canceled", words: "Stopped." } };
      },
    });
    const id = await conversation();
    const reply = ask(id, "anything");
    await reply.next((one) => one.event === "text");
    for (let i = 0; i < 100 && opened.length === 0; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(opened).toHaveLength(1);
    await stopIn(id);
    await reply.done();
    for (let i = 0; i < 100 && ended === undefined; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect((refused as Error).name).toBe("EgressRefused");
    expect((ended as Error).name).toBe("AbortError");
    await settled();
  });
});

describe("the words", () => {
  test("every stop reason says what happened and what to do", () => {
    const words = Object.fromEntries(
      REPLY_STOPS.map((reason) => [
        reason,
        stopWords(reason, {
          provider: "openai",
          error: { kind: "provider_down", words: "The provider is having trouble. Try again." },
          limit: { kind: "steps", steps: 20 },
        }),
      ]),
    );
    expect(words).toEqual({
      end: "",
      waiting:
        "The assistant proposed a change, and nothing is done yet. Press Do it to make it (Apply, when its draft is open here), or Don't.",
      length:
        "The reply reached the most the model may write at once, and was cut. Ask it to go on, or ask for less at a time.",
      refusal: "ChatGPT declined to answer this. Ask in other words, or start a new chat.",
      error: "The provider is having trouble. Try again.",
      rate_limited: "The provider is having trouble. Try again.",
      cap_reached: capWords(),
      limit:
        "The assistant took 20 steps without finishing, the most one reply may take, and was stopped. Ask it to go on, or ask for less at a time. An operator sets the limit with ASSISTANT_MAX_STEPS.",
      stopped:
        "Stopped. What was written so far is kept, and nothing more was asked of the provider.",
      cut_off:
        "Cut off: the instance stopped while it wrote this reply. What was written so far is kept. Ask it to go on.",
    });
    expect(stopWords("end", { cut: true })).toBe(CUT_WORDS);
    expect(stopWords("limit", { limit: { kind: "time", seconds: 300 } })).toContain(
      "5 minutes, the most one reply may take",
    );
    expect(stopWords("limit", { limit: { kind: "time", seconds: 300 } })).toContain(
      "ASSISTANT_TURN_SECONDS",
    );
    expect(stopWords("waiting", { waiting: 2 })).toContain("proposed 2 changes");
    expect(stopWords("refusal", { provider: "gemini" })).toMatch(/^Gemini declined/);
    expect(stopWords("refusal", { provider: "anthropic" })).toMatch(/^Claude declined/);
  });
});

describe("the conversation as it is sent", () => {
  test("a long conversation is cut from the oldest end, never between a call and its result", () => {
    const big = "x".repeat(1000);
    const messages = [
      { role: "user" as const, parts: [{ type: "text" as const, text: big }] },
      {
        role: "assistant" as const,
        parts: [{ type: "tool_call" as const, id: "a", name: "read_note", input: {} }],
      },
      {
        role: "tool" as const,
        parts: [
          {
            type: "tool_result" as const,
            callId: "a",
            name: "read_note",
            content: big,
            isError: false,
          },
        ],
      },
      { role: "user" as const, parts: [{ type: "text" as const, text: "now" }] },
    ];
    expect(fitHistory(messages, 100_000)).toEqual({ messages, cut: false });
    const fitted = fitHistory(messages, 500);
    expect(fitted.cut).toBe(true);
    expect(fitted.messages).toEqual(messages.slice(3));
  });

  /** A conversation of `steps` steps, each reading one page of about 2,000 characters. */
  const reading = (steps: number, asked: number[] = [0]): Message[] => {
    const out: Message[] = [];
    for (let i = 0; i < steps; i += 1) {
      if (asked.includes(i))
        out.push({ role: "user", parts: [{ type: "text", text: `ask ${i}` }] });
      out.push({
        role: "assistant",
        parts: [
          { type: "reasoning", text: `thinking ${i}` },
          { type: "tool_call", id: `c${i}`, name: "read_page", input: { page: `p${i}` } },
        ],
      });
      out.push({
        role: "tool",
        parts: [
          {
            type: "tool_result",
            callId: `c${i}`,
            name: "read_page",
            content: { page: `p${i}`, text: "w".repeat(2000) },
            isError: false,
          },
        ],
      });
    }
    return out;
  };
  /** How many of `before`'s messages are sent again, the same, at the start of `after`. */
  const samePrefix = (before: unknown[], after: unknown[]) => {
    let same = 0;
    while (same < before.length && JSON.stringify(before[same]) === JSON.stringify(after[same])) {
      same += 1;
    }
    return same;
  };
  const isNote = (part: Message["parts"][number]) =>
    part.type === "tool_result" && typeof part.content === "string";

  test("tool results under the threshold are sent as they are", () => {
    const messages = reading(4);
    expect(trimResults(messages, { at: 10_000 })).toEqual({ messages, trimmed: 0 });
  });

  test("past the threshold, the oldest results are trimmed to a note, never the last few steps, and a call keeps its result", () => {
    const messages = reading(12);
    const { messages: sent, trimmed } = trimResults(messages, { at: 3_000 });
    expect(trimmed).toBeGreaterThan(0);
    // Every call is followed by its own result, trimmed or whole.
    for (const [at, message] of sent.entries()) {
      for (const call of message.parts) {
        if (call.type !== "tool_call") continue;
        const next = sent[at + 1]?.parts ?? [];
        expect(next.some((p) => p.type === "tool_result" && p.callId === call.id)).toBe(true);
      }
    }
    const results = sent.flatMap((one) => one.parts.filter((part) => part.type === "tool_result"));
    const notes = results.filter(isNote);
    expect(notes.length).toBe(trimmed);
    // The oldest go first, each named with its tool and step, in the same words each time.
    notes.forEach((one, i) => {
      expect(one).toMatchObject({ callId: `c${i}`, content: trimNote("read_page", i + 1) });
    });
    expect(trimNote("read_page", 3)).toMatch(/read_page.*step 3.*again/);
    // The last few steps are sent whole; what was given is not changed.
    expect(results.slice(-TRIM_KEEP_STEPS).some(isNote)).toBe(false);
    expect(messages).toEqual(reading(12));
  });

  test("the messages sent change only when the results cross the threshold again, and a trimmed result stays trimmed", () => {
    const at = 3_000;
    const all = reading(40);
    const crossingsOf = (messages: Message[]) => {
      const total = messages
        .flatMap((one) => one.parts)
        .reduce(
          (sum, part) =>
            sum + (part.type === "tool_result" ? JSON.stringify(part.content).length : 0),
          0,
        );
      return total <= at * 4 ? 0 : Math.ceil((total - at * 4) / ((at * 4) / 2));
    };
    let before = trimResults(all.slice(0, 3), { at });
    let changes = 0;
    let wasTrimmed = 0;
    // Step by step, as the loop sends them: each step adds its call and its result.
    for (let end = 5; end <= all.length; end += 2) {
      const history = all.slice(0, end);
      const now = trimResults(history, { at });
      if (samePrefix(before.messages, now.messages) < before.messages.length) {
        changes += 1;
        // The prefix changed: only because the results crossed the threshold again.
        expect(crossingsOf(history)).toBeGreaterThan(crossingsOf(all.slice(0, end - 2)));
      }
      expect(now.trimmed).toBeGreaterThanOrEqual(wasTrimmed);
      wasTrimmed = now.trimmed;
      before = now;
    }
    // About 80,000 characters of results, against 12,000: trimmed, but in a few large steps.
    expect(wasTrimmed).toBeGreaterThan(20);
    expect(changes).toBeGreaterThan(1);
    expect(changes).toBeLessThan(15);
  });

  test("with reasoning bound to its history (Anthropic), no result of the reply in progress is trimmed", () => {
    // The person asked at the start and again at step 30; the reply in progress reads on.
    const messages = reading(40, [0, 30]);
    const lastAsked = messages.findLastIndex((one) => one.role === "user");
    const bound = trimResults(messages, { at: 3_000, onlyCurrentReasoning: true });
    expect(bound.trimmed).toBeGreaterThan(0);
    expect(bound.messages.slice(lastAsked)).toEqual(messages.slice(lastAsked));
    // Without the binding, the reply in progress is trimmed up to its last few steps.
    const free = trimResults(messages, { at: 3_000 }).messages.slice(lastAsked);
    expect(free.some((one) => one.parts.some(isNote))).toBe(true);
  });

  test("a long reply sends the oldest pages as notes, its cache held between crossings, and a page read again is whole", async () => {
    const id = await conversation();
    const before = calls.length;
    t.kernel.config.limits.assistantTrimAt = 3_000;
    try {
      const { events } = await ask(id, "read many pages").done();
      expect(stopOf(events)?.reason).toBe("end");
    } finally {
      t.kernel.config.limits.assistantTrimAt = 40_000;
    }
    const prompts = calls.slice(before).map((one) => one.prompt as unknown[]);
    expect(prompts.length).toBe(10);
    // The prompt cache holds from one step to the next but at two crossings.
    let changes = 0;
    for (let i = 1; i < prompts.length; i += 1) {
      const was = prompts[i - 1] as unknown[];
      if (samePrefix(was, prompts[i] as unknown[]) < was.length) changes += 1;
    }
    expect(changes).toBe(2);
    expect(JSON.stringify(prompts.at(-1))).toContain(trimNote("read_page", 1));
    // Read again after its note, the page is sent whole.
    const reread = (prompts.at(-1) as Any[])
      .flatMap((one) => (one.role === "tool" ? one.content : []))
      .find((part: Any) => part.toolCallId === "call_again");
    expect(reread.output.value.page).toBe("p0");
    expect(reread.output.value.text).toContain("words words");
    // What is kept, and shown, is every page whole.
    const kept = (await stored(id)).flatMap((row) => row.parts as Any[]);
    const pages = kept.filter((part) => part.type === "tool_result");
    expect(pages.length).toBe(9);
    expect(pages.every((part) => typeof part.content === "object" && part.content.text)).toBe(true);
  });

  test("a call kept with no result is answered as not done", async () => {
    const id = await conversation();
    await ask(id, "write please").done();
    const history = await loadHistory(t.db, id, tenant);
    expect(history.at(-1)).toEqual({
      role: "tool",
      parts: [
        {
          type: "tool_result",
          callId: "call_write",
          name: "write_note",
          content: "This was not done.",
          isError: true,
          // It read no workspace.
          workspaceId: null,
        },
      ],
    });
  });
});

describe("usage", () => {
  test("deleting a conversation does not lower the month's usage", async () => {
    const id = await conversation();
    await ask(id, "hello").done();
    const before = await alice.get(`/tenants/${tenant}/assistant/usage?month=${thisMonth()}`);
    await people.uma?.client.delete(`/tenants/${tenant}/assistant/conversations/${id}`);
    const after = await alice.get(`/tenants/${tenant}/assistant/usage?month=${thisMonth()}`);
    expect(after.body.total).toEqual(before.body.total);
    expect(after.body.total.output).toBeGreaterThan(0);
  });

  test("each step is sent the tenant's thinking setting, and its tokens are counted under it (#375)", async () => {
    const usage = async () =>
      (await alice.get(`/tenants/${tenant}/assistant/usage?month=${thisMonth()}`)).body;
    const before = await usage();
    const id = await conversation();
    await ask(id, "hello").done();
    // Standard unless changed: the scripted provider takes it as the spec's `medium`.
    expect(calls.at(-1)?.reasoning).toBe("medium");
    const standard = (await stored(id))[1] as Any;
    expect(standard.thinking).toBe("standard");

    expect(
      (await alice.put(`/tenants/${tenant}/assistant/settings`, { thinking: "light" })).status,
    ).toBe(200);
    try {
      await ask(id, "hello").done();
      expect(calls.at(-1)?.reasoning).toBe("low");
      const light = (await stored(id))[3] as Any;
      expect(light.thinking).toBe("light");
      // The person's own messages were written with no setting.
      expect(((await stored(id))[0] as Any).thinking).toBeNull();

      const after = await usage();
      const grew = (level: "light" | "standard") => ({
        input: (after.thinking[level]?.input ?? 0) - (before.thinking[level]?.input ?? 0),
        output: (after.thinking[level]?.output ?? 0) - (before.thinking[level]?.output ?? 0),
      });
      expect(grew("standard")).toEqual({
        input: standard.input_tokens,
        output: standard.output_tokens,
      });
      expect(grew("light")).toEqual({ input: light.input_tokens, output: light.output_tokens });
      expect(after.thinking.thorough).toBeUndefined();
    } finally {
      await alice.put(`/tenants/${tenant}/assistant/settings`, { thinking: "standard" });
    }
  });
});
