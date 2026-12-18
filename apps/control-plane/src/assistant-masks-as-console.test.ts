import { randomBytes } from "node:crypto";
import { request as httpRequest } from "node:http";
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
import { type AssistantTool, assistantTools, type Caller } from "./kernel/assistant/tools.js";
import { PROVIDER_ADAPTERS } from "./kernel/assistant.js";
import { mutate } from "./kernel/audit.js";
import { check, checkMany } from "./kernel/authorize.js";
import { forbidden } from "./kernel/errors.js";
import { maskFor, REDACTED, redactKnown, redactText } from "./kernel/execution/redact.js";
import type { WorkspaceRef } from "./kernel/http.js";
import { type Client, startTestApp, type TestApp } from "./testing.js";

/**
 * The assistant masks a secret's value wherever the console does, with the same masking: every
 * value the workspace holds, in the forms a copy of it takes (as it is, in a URL, in base64 and
 * base64url at each alignment), whichever script was given it. A value one step was given
 * and the next step passes on is masked in what the provider is sent, in what is kept of the
 * conversation, and in what the conversation reads back.
 */

// biome-ignore lint/suspicious/noExplicitAny: answers are inspected freely
type Any = any;

const PASSWORD = "a-good-long-password";
/** Letters, digits and the characters a URL and base64 change, so each form differs. */
const TOKEN = `tok${randomBytes(12).toString("hex")}/+=${randomBytes(9).toString("base64url")}`;

/** The strings that are `value` in another form: as it is, in a URL, base64 at each alignment. */
function formsOf(value: string): string[] {
  const bytes = Buffer.from(value);
  const out = new Set([value, encodeURIComponent(value)]);
  for (let offset = 0; offset < 3; offset++) {
    const encoded = Buffer.concat([Buffer.alloc(offset), bytes]).toString("base64");
    const middle = encoded.slice(
      Math.ceil((offset * 4) / 3),
      Math.floor((offset + bytes.length) / 3) * 4,
    );
    out.add(middle);
    out.add(middle.replaceAll("+", "-").replaceAll("/", "_"));
  }
  return [...out];
}
const FORMS = formsOf(TOKEN);
/** The forms of the token found in a text: none, when it is masked. */
const inClear = (text: unknown) => {
  const json = typeof text === "string" ? text : JSON.stringify(text);
  return FORMS.filter((form) => json.includes(form));
};

let t: TestApp;
let url: string;
let tenant: string;
let dev: string;
let alice: Client;
let worker: Worker;
let working: Promise<unknown>;
let flowRunId: string;
let takeRunId: string;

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

// ---------------------------------------------------------------- what is deployed

const script = (path: string, entry: string, secrets: string[] = []): BundleManifest => ({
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
    uses: { connections: [], secrets, variables: [] },
  },
});

/**
 * `give` declares the secret and returns it; `take` declares nothing, is given it by the flow,
 * and passes it on as it is, in a sentence and in base64, and logs it.
 */
const code = `
export const give = { execute: async (input, ctx) => ({ token: await ctx.secret("TOKEN") }) };
export const take = { execute: async (input, ctx) => {
  ctx.log.info("Passing on " + input.token);
  return {
    got: input.token,
    said: "It was " + input.token + ".",
    encoded: Buffer.from("x" + input.token).toString("base64"),
  };
} };
`;

function bundle(): Bundle {
  const unsigned = {
    formatVersion: 5 as const,
    sdkVersion: "0.5.0",
    core: { min: "0.0.0", below: "99.0.0" },
    manifests: [
      script("pass/give", "give", ["TOKEN"]),
      script("pass/take", "take"),
      {
        kind: "flow",
        schemaVersion: 1,
        path: "pass/on",
        ownership: "code" as const,
        body: {
          nodes: {
            start: { type: "trigger", trigger: { type: "manual" } },
            give: { type: "script", script: "pass/give", input: "{}" },
            take: {
              type: "script",
              script: "pass/take",
              input: "{'token': steps.give.output.token}",
            },
          },
          edges: [
            { from: "start", to: "give" },
            { from: "give", to: "take" },
          ],
        },
      },
    ],
    code,
  };
  return { ...unsigned, digest: bundleDigest(unsigned) };
}

// ---------------------------------------------------------------- helpers

const ws = () => `/tenants/${tenant}/workspaces/${dev}`;
const workspace = (): WorkspaceRef => ({ id: dev, tenantId: tenant, slug: "dev" });
let aliceId: string;

const caller = (): Caller => {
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
    mutate: (change) => mutate(t.db, { principal }, change),
  };
};
const readTool = async (name: string): Promise<AssistantTool> => {
  const found = (await readTools(t.kernel, caller(), workspace())).find((one) => one.name === name);
  if (!found) throw new Error(`The assistant is not offered ${name}`);
  return found;
};
const offered = async (name: string): Promise<AssistantTool> => {
  const found = (await assistantTools(t.kernel, caller(), workspace())).find(
    (one) => one.name === name,
  );
  if (!found) throw new Error(`The assistant is not offered ${name}`);
  return found;
};

async function until<T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
  for (let i = 0; i < 300; i += 1) {
    const value = await read();
    if (done(value)) return value;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("It did not end.");
}

/** Posts to the assistant and reads its stream to the end. */
async function ask(conversation: string, text: string) {
  const payload = JSON.stringify({ text, context: { area: "operate", workspaceId: dev } });
  const path = `/api/v1/tenants/${tenant}/assistant/conversations/${conversation}/messages`;
  return new Promise<{ status: number; text: string }>((resolve, reject) => {
    const req = httpRequest(`${url}${path}`, {
      method: "POST",
      headers: {
        ...alice.headers,
        origin: t.config.publicUrl,
        "content-type": "application/json",
        "content-length": Buffer.byteLength(payload),
      },
    });
    req.on("response", (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => {
        body += chunk;
      });
      res.on("end", () => resolve({ status: res.statusCode ?? 0, text: body }));
    });
    req.on("error", reject);
    req.end(payload);
  });
}

const conversation = async () => {
  const made = await alice.post(`/tenants/${tenant}/assistant/conversations`, {
    workspaceId: dev,
  });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  return made.body.id as string;
};
const keptParts = async (conversationId: string) =>
  (
    await t.db
      .selectFrom("assistant_message")
      .select("parts")
      .where("conversation_id", "=", conversationId)
      .execute()
  ).map((row) => row.parts);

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
  tenant = (await t.admin.post("/tenants", { slug: "acme", name: "Acme" })).body.id;
  const grant = await t.admin.post(`/tenants/${tenant}/access-grants`, {
    reason: "Setup",
    roleId: roles.tenant_admin,
  });
  const made = await t.admin.post(`/tenants/${tenant}/members`, {
    email: "alice@acme.example",
    name: "alice",
    password: PASSWORD,
  });
  aliceId = made.body.id;
  for (const roleId of [roles.tenant_admin, roles.assistant_user]) {
    await t.admin.post(`/tenants/${tenant}/bindings`, {
      principalType: "member",
      principalId: aliceId,
      roleId,
    });
  }
  await t.admin.delete(`/tenants/${tenant}/access-grants/${grant.body.id}`);
  alice = await t.signIn("alice@acme.example", PASSWORD);
  dev = (
    await alice.post(`/tenants/${tenant}/workspaces`, { slug: "dev", name: "Dev", type: "dev" })
  ).body.id;
  expect((await alice.put(`${ws()}/secrets/TOKEN`, { value: TOKEN })).status).toBe(204);
  const uploaded = await alice.post(`${ws()}/bundles`, bundle());
  expect(uploaded.status, JSON.stringify(uploaded.body)).toBeLessThan(300);
  const deployed = await alice.post(`${ws()}/deployments`, { bundleId: uploaded.body.id });
  expect(deployed.status, JSON.stringify(deployed.body)).toBe(201);
  await alice.put(`/tenants/${tenant}/assistant/settings`, {
    provider: "anthropic",
    key: SCRIPTED_KEY,
    model: "scripted-quick",
    enabled: true,
  });
  const credential = await alice.post(`/tenants/${tenant}/worker-credentials`, { name: "test" });
  worker = new Worker({ url, token: credential.body.token, claimWaitSeconds: 1 });
  working = worker.run();

  const started = await alice.post(`${ws()}/flow-runs`, { flow: "pass/on", input: {} });
  expect(started.status, JSON.stringify(started.body)).toBeLessThan(300);
  flowRunId = started.body.id;
  const ended = await until(
    async () => (await alice.get(`${ws()}/flow-runs/${flowRunId}`)).body,
    (run: Any) => !["queued", "running"].includes(run.status),
  );
  expect(ended.status, JSON.stringify(ended)).toBe("succeeded");
  const take = await t.db
    .selectFrom("step_run")
    .select("run_id")
    .where("flow_run_id", "=", flowRunId)
    .where("node_id", "=", "take")
    .executeTakeFirstOrThrow();
  takeRunId = take.run_id as string;
  // The value really was passed on: what is stored is the real one.
  const stored = await t.db
    .selectFrom("run")
    .select("output")
    .where("id", "=", takeRunId)
    .executeTakeFirstOrThrow();
  expect((stored.output as Any).got).toBe(TOKEN);
}, 120_000);

afterAll(async () => {
  Reflect.deleteProperty(PROVIDER_ADAPTERS, "anthropic");
  worker?.stop();
  await working;
  await t?.stop();
});

// ---------------------------------------------------------------- the tests

describe("a value one step was given and the next passes on", () => {
  test("is masked by read_run in what the provider is sent, what is kept, and the conversation", async () => {
    say(
      "what did take give",
      [{ type: "tool_call", id: "call_take", name: "read_run", input: { runId: takeRunId } }],
      [{ type: "text", text: "It passed a value on." }],
    );
    const id = await conversation();
    const before = calls.length;
    const answer = await ask(id, "what did take give");
    expect(answer.status).toBe(200);
    expect(inClear(answer.text)).toEqual([]);

    const sent = calls.slice(before).map((call) => JSON.stringify(call.prompt));
    // The second request carries read_run's result.
    expect(sent.length).toBeGreaterThanOrEqual(2);
    expect(sent.at(-1)).toContain(REDACTED);
    expect(sent.flatMap(inClear)).toEqual([]);

    const kept = await keptParts(id);
    expect(JSON.stringify(kept)).toContain("read_run");
    expect(inClear(kept)).toEqual([]);

    const read = await alice.get(`/tenants/${tenant}/assistant/conversations/${id}`);
    expect(read.status).toBe(200);
    expect(JSON.stringify(read.body)).toContain(REDACTED);
    expect(inClear(read.body)).toEqual([]);
  }, 60_000);

  test("is masked by read_run in its output and log", async () => {
    const read = (await (await readTool("read_run")).call({ runId: takeRunId })) as Any;
    expect(read.status).toBe("succeeded");
    expect(read.output.got).toBe(REDACTED);
    expect(read.output.said).toBe(`It was ${REDACTED}.`);
    expect(read.log.some((line: Any) => line.message === `Passing on ${REDACTED}`)).toBe(true);
    expect(inClear(read)).toEqual([]);
  }, 30_000);

  test("is masked by read_flow_run, in its summary and in the step in full", async () => {
    const tool = await readTool("read_flow_run");
    const summary = (await tool.call({ flowRunId })) as Any;
    expect(JSON.stringify(summary)).toContain(REDACTED);
    expect(inClear(summary)).toEqual([]);
    const step = (await tool.call({ flowRunId, step: "take" })) as Any;
    expect(step.step.output.got).toBe(REDACTED);
    expect(inClear(step)).toEqual([]);
  }, 30_000);

  test("is masked by run, when the assistant runs the script that passes it on", async () => {
    const run = await offered("run");
    const resolved = await run.resolve?.({ path: "pass/take", input: { token: TOKEN } });
    if (!resolved) throw new Error("run did not resolve");
    const answer = (await resolved.tool.call(resolved.input, {
      idempotencyKey: `take-${randomBytes(4).toString("hex")}`,
    })) as Any;
    expect(answer.status).toBe("succeeded");
    expect(answer.output.got).toBe(REDACTED);
    expect(inClear(answer)).toEqual([]);
  }, 60_000);

  test("is masked by start, when the assistant starts the flow", async () => {
    const start = await offered("start");
    const resolved = await start.resolve?.({ path: "pass/on", input: {} });
    if (!resolved) throw new Error("start did not resolve");
    const answer = (await resolved.tool.call(resolved.input, {
      idempotencyKey: `on-${randomBytes(4).toString("hex")}`,
    })) as Any;
    expect(answer.status).toBe("succeeded");
    expect(JSON.stringify(answer)).toContain(REDACTED);
    expect(inClear(answer)).toEqual([]);
  }, 60_000);

  test("is masked by the console's run, log, flow run and run list answers", async () => {
    const run = (await alice.get(`${ws()}/runs/${takeRunId}`)).body;
    expect(run.output.got).toBe(REDACTED);
    expect(inClear(run)).toEqual([]);
    const log = (await alice.get(`${ws()}/runs/${takeRunId}/logs`)).body;
    expect(JSON.stringify(log)).toContain("Passing on");
    expect(inClear(log)).toEqual([]);
    const flowRun = (await alice.get(`${ws()}/flow-runs/${flowRunId}`)).body;
    expect(inClear(flowRun)).toEqual([]);
    const listed = (await alice.get(`${ws()}/runs?limit=50`)).body;
    expect(inClear(listed)).toEqual([]);
  }, 30_000);

  test("the console and the assistant mask the same run the same way", async () => {
    const console = (await alice.get(`${ws()}/runs/${takeRunId}`)).body;
    const assistant = (await (await readTool("read_run")).call({ runId: takeRunId })) as Any;
    expect(console.output.got).toBe(REDACTED);
    expect(assistant.output).toEqual(console.output);
    expect(assistant.input).toEqual(console.input);
    const logs = (await alice.get(`${ws()}/runs/${takeRunId}/logs`)).body.items as Any[];
    expect(assistant.log.map((line: Any) => line.message)).toEqual(
      logs.map((line) => line.message),
    );
  }, 30_000);
});

describe("masking a known value", () => {
  test("finds it as it is, in a URL, and in base64 and base64url at each alignment", () => {
    const known = maskFor([TOKEN], { encoded: true });
    for (const form of FORMS) {
      expect(redactText(`before ${form} after`, known)).toBe(`before ${REDACTED} after`);
    }
    for (const offset of [0, 1, 2]) {
      const encoded = Buffer.from(`${"x".repeat(offset)}${TOKEN}`).toString("base64");
      expect(inClear(redactText(encoded, known))).toEqual([]);
    }
  });

  test("keeps keys and shape, and masks only the value", () => {
    const known = maskFor([TOKEN], { encoded: true });
    const schema = { properties: { password: { type: "string" } }, note: `is ${TOKEN}` };
    expect(redactKnown(schema, known)).toEqual({
      properties: { password: { type: "string" } },
      note: `is ${REDACTED}`,
    });
  });
});

describe("a conversation kept before a value was masked", () => {
  test("is masked when it is read back and when it is sent again", async () => {
    const id = await conversation();
    say(
      "first words",
      [{ type: "tool_call", id: "call_old", name: "list_runs", input: {} }],
      [{ type: "text", text: "Listed." }],
    );
    expect((await ask(id, "first words")).status).toBe(200);
    // A result kept as it was before: the value in plain text.
    const tool = await t.db
      .selectFrom("assistant_message")
      .select(["id", "parts"])
      .where("conversation_id", "=", id)
      .where("role", "=", "tool")
      .executeTakeFirstOrThrow();
    const parts = (tool.parts as Any[]).map((part) => ({ ...part, content: { got: TOKEN } }));
    await t.db
      .updateTable("assistant_message")
      .set({ parts: JSON.stringify(parts) })
      .where("id", "=", tool.id)
      .execute();

    const read = await alice.get(`/tenants/${tenant}/assistant/conversations/${id}`);
    expect(JSON.stringify(read.body)).toContain(REDACTED);
    expect(inClear(read.body)).toEqual([]);

    say("second words", [{ type: "text", text: "Again." }]);
    const before = calls.length;
    expect((await ask(id, "second words")).status).toBe(200);
    const sent = calls.slice(before).map((call) => JSON.stringify(call.prompt));
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.flatMap(inClear)).toEqual([]);
  }, 60_000);
});
