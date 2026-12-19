import { randomBytes } from "node:crypto";
import { request as httpRequest } from "node:http";
import { gunzipSync } from "node:zlib";
import {
  type AdapterOptions,
  type ProviderAdapter,
  SCRIPTED_KEY,
  type ScriptEvent,
  type ScriptedModelOptions,
  type ScriptTurn,
  scriptedAdapter,
} from "@volvel/assistant";
import { newId } from "@volvel/db";
import { type Bundle, type BundleManifest, bundleDigest } from "@volvel/manifest";
import { Worker } from "@volvel/worker";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { readTools } from "./kernel/assistant/read-tools.js";
import {
  type AssistantTool,
  assistantTools,
  type Caller,
  summaryOf,
} from "./kernel/assistant/tools.js";
import { PROVIDER_ADAPTERS } from "./kernel/assistant.js";
import { mutate } from "./kernel/audit.js";
import { check, checkMany } from "./kernel/authorize.js";
import { forbidden } from "./kernel/errors.js";
import { bindConnection } from "./kernel/execution/bindings.js";
import {
  maskFor,
  REDACTED,
  redactKnown,
  redactText,
  streamMasker,
} from "./kernel/execution/redact.js";
import { forgetHeld, heldKnown } from "./kernel/execution/served.js";
import type { WorkspaceRef } from "./kernel/http.js";
import { tarIndex, tarRead } from "./kernel/tenancy/tar.js";
import { type Client, startTestApp, type TestApp } from "./testing.js";

/**
 * The assistant masks by the values of each workspace, as the console does: a tool's answer by the
 * values of the workspace it read, whatever permission let the person read it, and what the model
 * writes and a conversation holds by the values of every workspace a tool read in it, whatever
 * the person may read now. What the person types is sent and shown as typed. A value shorter
 * than eight characters, or one of another workspace, masks nothing here.
 */

// biome-ignore lint/suspicious/noExplicitAny: answers are inspected freely
type Any = any;

const PASSWORD = "a-good-long-password";
const TOKEN = `tok${randomBytes(12).toString("hex")}/+=${randomBytes(9).toString("base64url")}`;
const QUOTED = `pa"ss\\wd-${randomBytes(8).toString("hex")}`;
const TYPED_VALUE = "Fernhill-2019!";
const YEAR = String(new Date().getUTCFullYear());

let t: TestApp;
let url: string;
let tenant: string;
let dev: string;
let priv: string;
let alice: Client;
let bob: Client;
let carol: Client;
let dave: Client;
let daveDev: string;
let aliceId: string;
let worker: Worker;
let working: Promise<unknown>;
let encRunId: string;
let plainRunId: string;

const turns: ScriptTurn[] = [];
const say = (text: string, ...steps: ScriptEvent[][]) => {
  for (const events of steps) turns.push({ when: "contains", text, events });
};
const calls: Parameters<NonNullable<ScriptedModelOptions["onCall"]>>[0][] = [];
const standIn = (options: AdapterOptions): ProviderAdapter => ({
  ...scriptedAdapter({ script: { turns }, fetch: options.fetch, onCall: (c) => calls.push(c) }),
  id: "anthropic",
});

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

/** `enc` is given the secrets by the flow and passes them on in other encodings. */
const code = `
const inspect = (b) => "<Buffer " + [...b].map((x) => x.toString(16).padStart(2, "0")).join(" ") + ">";
export const give = { execute: async (input, ctx) => ({ token: await ctx.secret("TOKEN"), quoted: await ctx.secret("QUOTED") }) };
export const enc = { execute: async (input) => {
  const t = input.token;
  return {
    hex: Buffer.from(t).toString("hex"),
    hexUpper: Buffer.from(t).toString("hex").toUpperCase(),
    upper: t.toUpperCase(),
    inspected: inspect(Buffer.from(t)),
    basic: "Basic " + Buffer.from("user:" + t).toString("base64"),
    jsonInJson: JSON.stringify(JSON.stringify({ q: input.quoted })),
  };
} };
export const logs = { execute: async (input, ctx) => {
  ctx.log.info("config " + input.b);
  return { done: true };
} };
export const plain = { execute: async () => ({
  when: new Date().toISOString(),
  note: "postgres pool ready",
  tries: "attempt 1 of 3",
}) };
`;

function bundle(): Bundle {
  const unsigned = {
    formatVersion: 5 as const,
    sdkVersion: "0.5.0",
    core: { min: "0.0.0", below: "99.0.0" },
    manifests: [
      script("pass/give", "give", ["TOKEN", "QUOTED"]),
      script("pass/enc", "enc"),
      script("pass/plain", "plain"),
      script("pass/logs", "logs"),
      {
        kind: "table",
        schemaVersion: 1,
        path: "notes",
        ownership: "code" as const,
        body: { columns: { note: { type: "text" } } },
      } as unknown as BundleManifest,
      {
        kind: "flow",
        schemaVersion: 1,
        path: "pass/on",
        ownership: "code" as const,
        body: {
          nodes: {
            start: { type: "trigger", trigger: { type: "manual" } },
            give: { type: "script", script: "pass/give", input: "{}" },
            enc: {
              type: "script",
              script: "pass/enc",
              input: "{'token': steps.give.output.token, 'quoted': steps.give.output.quoted}",
            },
          },
          edges: [
            { from: "start", to: "give" },
            { from: "give", to: "enc" },
          ],
        },
      },
    ],
    code,
  };
  return { ...unsigned, digest: bundleDigest(unsigned) };
}

const ws = (w = dev) => `/tenants/${tenant}/workspaces/${w}`;
const workspace = (): WorkspaceRef => ({ id: dev, tenantId: tenant, slug: "dev" });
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

async function until<T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
  for (let i = 0; i < 300; i += 1) {
    const value = await read();
    if (done(value)) return value;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("It did not end.");
}

/** A request whose answer is a stream: its status, its text, and when each piece came. */
async function stream(who: Client, path: string, body: unknown) {
  const payload = JSON.stringify(body);
  const start = performance.now();
  return new Promise<{ status: number; text: string; at: { ms: number; piece: string }[] }>(
    (resolve, reject) => {
      const req = httpRequest(`${url}/api/v1${path}`, {
        method: "POST",
        headers: {
          ...who.headers,
          origin: t.config.publicUrl,
          "content-type": "application/json",
          "content-length": Buffer.byteLength(payload),
        },
      });
      req.on("response", (res) => {
        let text = "";
        const at: { ms: number; piece: string }[] = [];
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => {
          text += chunk;
          at.push({ ms: performance.now() - start, piece: chunk });
        });
        res.on("end", () => resolve({ status: res.statusCode ?? 0, text, at }));
      });
      req.on("error", reject);
      req.end(payload);
    },
  );
}

/** Does an action of a conversation, as its card's Do it does. */
const doIt = (who: Client, conversation: string, action: string) =>
  stream(who, `/tenants/${tenant}/assistant/conversations/${conversation}/actions/${action}`, {
    decision: "do",
  });

async function ask(who: Client, conversation: string, text: string, w = dev) {
  const payload = JSON.stringify({ text, context: { area: "operate", workspaceId: w } });
  const path = `/api/v1/tenants/${tenant}/assistant/conversations/${conversation}/messages`;
  return new Promise<{ status: number; text: string }>((resolve, reject) => {
    const req = httpRequest(`${url}${path}`, {
      method: "POST",
      headers: {
        ...who.headers,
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
const conversation = async (who: Client, w = dev, mode?: "auto") => {
  const made = await who.post(`/tenants/${tenant}/assistant/conversations`, {
    workspaceId: w,
    ...(mode ? { mode } : {}),
  });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  return made.body.id as string;
};
/** What the provider was sent last, as text. */
const lastSent = () => JSON.stringify(calls.at(-1)?.prompt);
/** The texts of the assistant's parts of a conversation as it is read. */
const assistantTexts = (read: Any) =>
  JSON.stringify((read.body.messages as Any[]).filter((one) => one.role !== "user"));
/** The tenant's export, the files of its conversations as text. */
async function exported(): Promise<string> {
  const answer = await alice.post(`/tenants/${tenant}/exports`, {
    passphrase: "a-long-export-passphrase",
    history: true,
  });
  expect(answer.status, JSON.stringify(answer.body)).toBe(200);
  const { mkdtemp, writeFile, open, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = await mkdtemp(join(tmpdir(), "masked-export-"));
  try {
    const path = join(dir, "export.tar");
    await writeFile(path, answer.bytes);
    const file = await open(path);
    const texts: string[] = [];
    try {
      for (const entry of await tarIndex(file)) {
        if (!entry.path.includes("assistant_")) continue;
        const body = await tarRead(file, entry);
        texts.push(
          body[0] === 0x1f && body[1] === 0x8b ? gunzipSync(body).toString() : body.toString(),
        );
      }
    } finally {
      await file.close();
    }
    return texts.join("\n");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
const decoded = (text: string, encoding: BufferEncoding) => Buffer.from(text, encoding).toString();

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
  aliceId = (
    await t.admin.post(`/tenants/${tenant}/members`, {
      email: "alice@acme.example",
      name: "alice",
      password: PASSWORD,
    })
  ).body.id;
  for (const roleId of [roles.tenant_admin, roles.assistant_user]) {
    await t.admin.post(`/tenants/${tenant}/bindings`, {
      principalType: "member",
      principalId: aliceId,
      roleId,
    });
  }
  const bobId = (
    await t.admin.post(`/tenants/${tenant}/members`, {
      email: "bob@acme.example",
      name: "bob",
      password: PASSWORD,
    })
  ).body.id;
  await t.admin.delete(`/tenants/${tenant}/access-grants/${grant.body.id}`);
  alice = await t.signIn("alice@acme.example", PASSWORD);
  dev = (
    await alice.post(`/tenants/${tenant}/workspaces`, { slug: "dev", name: "Dev", type: "dev" })
  ).body.id;
  priv = (
    await alice.post(`/tenants/${tenant}/workspaces`, { slug: "priv", name: "Priv", type: "dev" })
  ).body.id;
  // Bob works in dev only.
  for (const binding of [
    { roleId: roles.assistant_user },
    { roleId: roles.developer, workspaceId: dev },
  ]) {
    const bound = await alice.post(`/tenants/${tenant}/bindings`, {
      principalType: "member",
      principalId: bobId,
      ...binding,
    });
    expect(bound.status, JSON.stringify(bound.body)).toBe(201);
  }
  bob = await t.signIn("bob@acme.example", PASSWORD);
  // Carol keeps apps in dev: she reads its tables, not its runs. Dave works in dev, for now.
  for (const [who, role] of [
    ["carol", "app_maintainer"],
    ["dave", "developer"],
  ] as const) {
    const id = (
      await alice.post(`/tenants/${tenant}/members`, {
        email: `${who}@acme.example`,
        name: who,
        password: PASSWORD,
      })
    ).body.id;
    for (const binding of [
      { roleId: roles.assistant_user },
      { roleId: roles[role], workspaceId: dev },
    ]) {
      const bound = await alice.post(`/tenants/${tenant}/bindings`, {
        principalType: "member",
        principalId: id,
        ...binding,
      });
      expect(bound.status, JSON.stringify(bound.body)).toBe(201);
      if (who === "dave" && "workspaceId" in binding) daveDev = bound.body.id;
    }
  }
  carol = await t.signIn("carol@acme.example", PASSWORD);
  dave = await t.signIn("dave@acme.example", PASSWORD);

  for (const [w, name, value] of [
    [dev, "TOKEN", TOKEN],
    [dev, "QUOTED", QUOTED],
    // Too short to look for: a value this short would mask dates and counts.
    [dev, "YEAR", YEAR],
    [priv, "DB_PASS", TYPED_VALUE],
    [priv, "YEAR", YEAR],
    [priv, "PG", "postgres"],
    [priv, "ONE", "1"],
  ] as const) {
    expect((await alice.put(`${ws(w)}/secrets/${name}`, { value })).status).toBe(204);
  }
  const uploaded = await alice.post(`${ws()}/bundles`, bundle());
  expect(uploaded.status, JSON.stringify(uploaded.body)).toBeLessThan(300);
  expect((await alice.post(`${ws()}/deployments`, { bundleId: uploaded.body.id })).status).toBe(
    201,
  );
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
  const ended = await until(
    async () => (await alice.get(`${ws()}/flow-runs/${started.body.id}`)).body,
    (run: Any) => !["queued", "running"].includes(run.status),
  );
  expect(ended.status, JSON.stringify(ended)).toBe("succeeded");
  encRunId = (
    await t.db
      .selectFrom("step_run")
      .select("run_id")
      .where("flow_run_id", "=", started.body.id)
      .where("node_id", "=", "enc")
      .executeTakeFirstOrThrow()
  ).run_id as string;
  const plain = await alice.post(`${ws()}/runs`, { script: "pass/plain", input: {} });
  plainRunId = plain.body.id;
  await until(
    async () => (await alice.get(`${ws()}/runs/${plainRunId}`)).body,
    (run: Any) => run.status === "succeeded",
  );
}, 300_000);

afterAll(async () => {
  Reflect.deleteProperty(PROVIDER_ADAPTERS, "anthropic");
  worker?.stop();
  await working;
  await t?.stop();
});

describe("what a person types", () => {
  test("is shown back as typed, and says nothing of a workspace they cannot read", async () => {
    // Bob may not read priv's runs or secrets.
    expect((await bob.get(`${ws(priv)}/runs`)).status).toBe(403);
    say("typed values", [{ type: "text", text: "Noted." }]);
    const typedValues = `typed values: Fernhill-2018! | ${TYPED_VALUE} | Fernhill-2020!`;
    const id = await conversation(bob);
    const before = calls.length;
    expect((await ask(bob, id, typedValues)).status).toBe(200);
    const read = await bob.get(`/tenants/${tenant}/assistant/conversations/${id}`);
    const typed = (read.body.messages as Any[]).find((one) => one.role === "user").parts[0].text;
    expect(typed).toBe(typedValues);
    // The provider is sent every typed value alike.
    const sent = calls.slice(before).map((call) => JSON.stringify(call.prompt));
    expect(sent.at(-1)).toContain(TYPED_VALUE);
    expect(sent.at(-1)).toContain("Fernhill-2020!");
  }, 60_000);

  test("a refusal that repeats the call says nothing of a workspace they cannot read", async () => {
    const id = await conversation(bob);
    say(
      "read a table",
      [
        {
          type: "tool_call",
          id: "named_1",
          name: "read_rows",
          input: { workspace: "priv", table: TYPED_VALUE },
        },
        {
          type: "tool_call",
          id: "named_2",
          name: "read_rows",
          input: { workspace: "priv", table: "Fernhill-2018!" },
        },
      ],
      [{ type: "text", text: "Neither." }],
    );
    expect((await ask(bob, id, "read a table")).status).toBe(200);
    const sent = lastSent();
    expect(sent).toContain(TYPED_VALUE);
    expect(sent).toContain("Fernhill-2018!");
    const read = await bob.get(`/tenants/${tenant}/assistant/conversations/${id}`);
    const results = (read.body.messages as Any[])
      .filter((one) => one.role === "tool")
      .flatMap((one) => one.parts);
    expect(results).toHaveLength(2);
    expect(JSON.stringify(results[0])).toContain(TYPED_VALUE);
    expect(JSON.stringify(results[1])).toContain("Fernhill-2018!");
    expect(JSON.stringify(results)).not.toContain(REDACTED);
  }, 60_000);

  test("is sent and shown as typed, and the model's echo of it is masked once a tool read the workspace", async () => {
    say(
      "plain run, and my token",
      [{ type: "tool_call", id: "typed_1", name: "read_run", input: { runId: plainRunId } }],
      [{ type: "text", text: `You said ${TOKEN} there.` }],
    );
    const id = await conversation(alice);
    const said = `plain run, and my token is ${TOKEN}`;
    const answer = await ask(alice, id, said);
    expect(answer.status).toBe(200);
    // Theirs: sent as typed.
    expect(lastSent()).toContain(said);
    // The model's: masked as it is streamed, kept and read again.
    expect(answer.text).not.toContain(TOKEN);
    expect(answer.text).toContain(REDACTED);
    const read = await alice.get(`/tenants/${tenant}/assistant/conversations/${id}`);
    expect((read.body.messages as Any[]).find((one) => one.role === "user").parts[0].text).toBe(
      said,
    );
    expect(assistantTexts(read)).not.toContain(TOKEN);
    expect(assistantTexts(read)).toContain("there.");
  }, 60_000);
});

describe("what a tool reads", () => {
  test("is masked by the workspace's values, whatever permission let the person read it", async () => {
    // Carol may read dev's tables, not its runs.
    expect((await carol.get(`${ws()}/runs`)).status).toBe(403);
    const put = await alice.post(`${ws()}/rows/notes`, { rows: [{ note: `copied ${TOKEN}` }] });
    expect(put.status, JSON.stringify(put.body)).toBeLessThan(300);
    say(
      "read the notes",
      [{ type: "tool_call", id: "rows_1", name: "read_rows", input: { table: "notes" } }],
      [{ type: "text", text: "Read." }],
    );
    const id = await conversation(carol);
    expect((await ask(carol, id, "read the notes")).status).toBe(200);
    expect(lastSent()).toContain("copied");
    expect(lastSent()).not.toContain(TOKEN);
    expect(lastSent()).toContain(REDACTED);
    const kept = await t.db
      .selectFrom("assistant_message")
      .select("parts")
      .where("conversation_id", "=", id)
      .execute();
    expect(JSON.stringify(kept)).not.toContain(TOKEN);
  }, 60_000);

  test("stays masked for a person who can no longer read the workspace", async () => {
    say(
      "dave reads",
      [{ type: "tool_call", id: "dave_1", name: "read_run", input: { runId: plainRunId } }],
      [{ type: "text", text: "Read." }],
    );
    const id = await conversation(dave);
    expect((await ask(dave, id, "dave reads")).status).toBe(200);
    // What was kept before values were masked: a result and a text that hold one.
    const kept = await t.db
      .selectFrom("assistant_message")
      .select(["id", "role", "parts"])
      .where("conversation_id", "=", id)
      .execute();
    for (const message of kept) {
      if (message.role === "user") continue;
      const parts = (message.parts as Any[]).map((part) =>
        part.type === "tool_result"
          ? { ...part, content: { got: TOKEN } }
          : part.type === "text"
            ? { ...part, text: `${part.text} ${TOKEN}` }
            : part,
      );
      await t.db
        .updateTable("assistant_message")
        .set({ parts: JSON.stringify(parts) })
        .where("id", "=", message.id)
        .execute();
    }
    const before = await dave.get(`/tenants/${tenant}/assistant/conversations/${id}`);
    expect(before.status).toBe(200);
    expect(JSON.stringify(before.body)).not.toContain(TOKEN);
    expect((await alice.delete(`/tenants/${tenant}/bindings/${daveDev}`)).status).toBe(204);
    const after = await dave.get(`/tenants/${tenant}/assistant/conversations/${id}`);
    expect(after.status).toBe(200);
    expect(JSON.stringify(after.body)).not.toContain(TOKEN);
    expect(JSON.stringify(after.body)).toContain(REDACTED);
  }, 60_000);

  test("stays masked by the workspace a tool read, whichever workspace is open later", async () => {
    const later = `later-${randomBytes(10).toString("hex")}`;
    const bundled = await alice.post(`${ws(priv)}/bundles`, bundle());
    expect(bundled.status, JSON.stringify(bundled.body)).toBeLessThan(300);
    expect(
      (await alice.post(`${ws(priv)}/deployments`, { bundleId: bundled.body.id })).status,
    ).toBe(201);
    const started = await alice.post(`${ws(priv)}/runs`, {
      script: "pass/enc",
      input: { token: "t", quoted: later },
    });
    await until(
      async () => (await alice.get(`${ws(priv)}/runs/${started.body.id}`)).body,
      (run: Any) => !["queued", "running"].includes(run.status),
    );
    // Made in dev; this message is sent from priv, which is open, and reads a run there.
    const id = await conversation(alice, dev);
    say(
      "read in priv",
      [{ type: "tool_call", id: "open_1", name: "read_run", input: { runId: started.body.id } }],
      [{ type: "text", text: "Read." }],
    );
    expect((await ask(alice, id, "read in priv", priv)).status).toBe(200);
    // Not a secret yet: kept as it was read.
    const kept = await t.db
      .selectFrom("assistant_message")
      .select("parts")
      .where("conversation_id", "=", id)
      .execute();
    expect(JSON.stringify(kept)).toContain(later);
    expect(JSON.stringify(kept)).toContain(priv);
    expect((await alice.put(`${ws(priv)}/secrets/LATER`, { value: later })).status).toBe(204);
    const read = await alice.get(`/tenants/${tenant}/assistant/conversations/${id}`);
    expect(read.status).toBe(200);
    expect(JSON.stringify(read.body)).not.toContain(later);
    expect(JSON.stringify(read.body)).toContain(REDACTED);
  }, 120_000);

  test("kept before results said which workspace they read, is masked by every workspace of the tenant", async () => {
    // Made in priv: TOKEN is a value of dev.
    const id = await conversation(alice, priv);
    say(
      "list in priv",
      [{ type: "tool_call", id: "before_1", name: "list_runs", input: {} }],
      [{ type: "text", text: "Listed." }],
    );
    expect((await ask(alice, id, "list in priv", priv)).status).toBe(200);
    const tool = await t.db
      .selectFrom("assistant_message")
      .select(["id", "parts"])
      .where("conversation_id", "=", id)
      .where("role", "=", "tool")
      .executeTakeFirstOrThrow();
    await t.db
      .updateTable("assistant_message")
      .set({
        parts: JSON.stringify(
          (tool.parts as Any[]).map(({ workspaceId: _, ...part }) => ({
            ...part,
            content: { got: TOKEN },
          })),
        ),
      })
      .where("id", "=", tool.id)
      .execute();
    const read = await alice.get(`/tenants/${tenant}/assistant/conversations/${id}`);
    expect(JSON.stringify(read.body)).not.toContain(TOKEN);
    expect(JSON.stringify(read.body)).toContain(REDACTED);
  }, 60_000);

  test("kept before results said which workspace they read, masks what came before, and nothing new is masked by a workspace not read", async () => {
    // Bob cannot read priv. His conversation holds a result that does not say what it read.
    const id = await conversation(bob);
    say(
      "list them",
      [{ type: "tool_call", id: "old_1", name: "list_runs", input: {} }],
      [{ type: "text", text: "Listed." }],
    );
    expect((await ask(bob, id, "list them")).status).toBe(200);
    const tool = await t.db
      .selectFrom("assistant_message")
      .select(["id", "parts"])
      .where("conversation_id", "=", id)
      .where("role", "=", "tool")
      .executeTakeFirstOrThrow();
    await t.db
      .updateTable("assistant_message")
      .set({
        parts: JSON.stringify(
          (tool.parts as Any[]).map(({ workspaceId: _, ...part }) => ({
            ...part,
            content: { got: TYPED_VALUE },
          })),
        ),
      })
      .where("id", "=", tool.id)
      .execute();
    // Then a table named as priv's secret and one not, and the model's echo of them.
    say(
      "read again",
      [
        {
          type: "tool_call",
          id: "old_2",
          name: "read_rows",
          input: { workspace: "priv", table: TYPED_VALUE },
        },
        {
          type: "tool_call",
          id: "old_3",
          name: "read_rows",
          input: { workspace: "priv", table: "Fernhill-2018!" },
        },
      ],
      [{ type: "text", text: `Not ${TYPED_VALUE}, not Fernhill-2018!` }],
    );
    expect((await ask(bob, id, "read again")).status).toBe(200);
    const sent = lastSent();
    expect(sent).toContain(`rows of \`${TYPED_VALUE}\``);
    expect(sent).toContain("rows of `Fernhill-2018!`");
    const read = await bob.get(`/tenants/${tenant}/assistant/conversations/${id}`);
    const messages = read.body.messages as Any[];
    const results = messages.filter((one) => one.role === "tool").flatMap((one) => one.parts);
    // What was kept before is masked by every workspace.
    expect(JSON.stringify(results[0])).not.toContain(TYPED_VALUE);
    expect(JSON.stringify(results[0])).toContain(REDACTED);
    // What came after is as typed.
    expect(JSON.stringify(results.slice(1))).toContain(`rows of \`${TYPED_VALUE}\``);
    expect(JSON.stringify(results.slice(1))).toContain("rows of `Fernhill-2018!`");
    expect(JSON.stringify(results.slice(1))).not.toContain(REDACTED);
    expect(JSON.stringify(messages.at(-1))).toContain(`Not ${TYPED_VALUE}, not Fernhill-2018!`);
    // A refusal kept before results said which workspace they read is not masked by every one.
    const oldRefusal = {
      type: "tool_result",
      callId: "old_0",
      name: "read_rows",
      content: { error: `You may not read rows of \`${TYPED_VALUE}\`: that needs \`data:read\`.` },
      isError: true,
    };
    await t.db
      .updateTable("assistant_message")
      .set({
        parts: JSON.stringify([
          ...(tool.parts as Any[]).map(({ workspaceId: _, ...part }) => ({
            ...part,
            content: { got: TYPED_VALUE },
          })),
          oldRefusal,
        ]),
      })
      .where("id", "=", tool.id)
      .execute();
    const again = await bob.get(`/tenants/${tenant}/assistant/conversations/${id}`);
    const first = (again.body.messages as Any[]).find((one) => one.role === "tool").parts as Any[];
    expect(JSON.stringify(first[0])).not.toContain(TYPED_VALUE);
    expect(JSON.stringify(first.at(-1))).toContain(TYPED_VALUE);
    expect(JSON.stringify(first.at(-1))).not.toContain(REDACTED);
  }, 60_000);
});

describe("values of another workspace, and short values", () => {
  test("mask nothing in what a run in this workspace shows, to the console or the assistant", async () => {
    const run = (await alice.get(`${ws()}/runs/${plainRunId}`)).body;
    const read = (await (await readTool("read_run")).call({ runId: plainRunId })) as Any;
    for (const shown of [run.output, read.output]) {
      expect(shown.when.startsWith(YEAR)).toBe(true);
      expect(shown.note).toBe("postgres pool ready");
      expect(shown.tries).toBe("attempt 1 of 3");
    }
    expect(read.createdAt.startsWith(YEAR)).toBe(true);
  }, 30_000);

  test("mask nothing in what the assistant is sent", async () => {
    say(
      "plain run",
      [{ type: "tool_call", id: "plain_1", name: "read_run", input: { runId: plainRunId } }],
      [{ type: "text", text: "Read." }],
    );
    const id = await conversation(alice);
    const before = calls.length;
    expect((await ask(alice, id, "plain run")).status).toBe(200);
    const sent = calls
      .slice(before)
      .map((call) => JSON.stringify(call.prompt))
      .at(-1);
    expect(sent).toContain("postgres pool ready");
    expect(sent).toContain("attempt 1 of 3");
    expect(sent).toContain(`${YEAR}-`);
  }, 60_000);

  test("a mask never takes a key's place, so no two keys become one", () => {
    const known = maskFor(["2026-0"], { encoded: true });
    expect(redactKnown({ "2026-01": 1, "2026-02": 2, [`${REDACTED}1`]: 3 }, known)).toEqual({
      "2026-01": 1,
      "2026-02": 2,
      [`${REDACTED}1`]: 3,
    });
  });
});

describe("large values", () => {
  test("are masked where they stand, and nothing else is", async () => {
    const big = (
      await alice.post(`/tenants/${tenant}/workspaces`, { slug: "big", name: "Big", type: "dev" })
    ).body.id as string;
    const values = Array.from({ length: 33 }, () =>
      randomBytes(48 * 1024)
        .toString("base64")
        .slice(0, 64 * 1024),
    );
    for (const [index, value] of values.entries()) {
      expect((await alice.put(`${ws(big)}/secrets/BIG${index}`, { value })).status).toBe(204);
    }
    const known = await heldKnown(t.kernel, t.db, { tenantId: tenant, workspaceId: big });
    expect(redactText("hello, and a date: 2026-12-18", known)).toBe(
      "hello, and a date: 2026-12-18",
    );
    expect(redactText(values[5] as string, known)).toBe(REDACTED);
    expect(redactText(`loaded ${values[5]} here`, known)).toBe(`loaded ${REDACTED} here`);
    expect(redactKnown({ key: values[5], other: "kept" }, known)).toEqual({
      key: REDACTED,
      other: "kept",
    });
  }, 120_000);

  test("a bundle longer than 16 KB is masked by its lines: a key from it, a copy with other line ends, and a log of it", async () => {
    const lines = (bytes: number) =>
      randomBytes(bytes)
        .toString("base64")
        .replace(/(.{64})/g, "$1\n")
        .trimEnd();
    const pem = `-----BEGIN PRIVATE KEY-----\n${lines(1200)}\n-----END PRIVATE KEY-----`;
    const cert = () => `-----BEGIN CERTIFICATE-----\n${lines(6000)}\n-----END CERTIFICATE-----`;
    const bundled = `${cert()}\n${pem}\n${cert()}`;
    expect(bundled.length).toBeGreaterThan(16 * 1024);
    const logged = lines(15 * 1024);
    expect(logged.length).toBeGreaterThan(20 * 1000);
    const at = (
      await alice.post(`/tenants/${tenant}/workspaces`, {
        slug: "bundle",
        name: "Bundle",
        type: "dev",
      })
    ).body.id as string;
    expect((await alice.put(`${ws(at)}/secrets/BUNDLE`, { value: bundled })).status).toBe(204);
    const known = await heldKnown(t.kernel, t.db, { tenantId: tenant, workspaceId: at });
    const keyLines = pem.split("\n").filter((line) => line.length >= 32);
    const shownIn = (text: string) => keyLines.some((line) => text.includes(line));
    // The key alone, taken out of the bundle.
    expect(shownIn(redactText(pem, known))).toBe(false);
    expect(shownIn(redactText(`{"key":${JSON.stringify(pem)},"note":"other text"}`, known))).toBe(
      false,
    );
    // The bundle after other words, and with other line ends.
    expect(redactText(`loaded ${bundled}`, known)).toBe(`loaded ${REDACTED}`);
    expect(shownIn(redactText(bundled.replaceAll("\n", "\r\n"), known))).toBe(false);
    // A run that logs a value of 20 KB with other words before it.
    expect((await alice.put(`${ws()}/secrets/LOGGED`, { value: logged })).status).toBe(204);
    const run = await alice.post(`${ws()}/runs`, { script: "pass/logs", input: { b: logged } });
    expect(run.status, JSON.stringify(run.body)).toBeLessThan(300);
    await until(
      async () => (await alice.get(`${ws()}/runs/${run.body.id}`)).body,
      (one: Any) => !["queued", "running"].includes(one.status),
    );
    const shown = JSON.stringify((await alice.get(`${ws()}/runs/${run.body.id}/logs`)).body);
    expect(shown).toContain("config");
    for (const line of logged.split("\n")) expect(shown).not.toContain(line);
  }, 120_000);

  test("a value that is a JSON object is masked by its fields: a service account's key", async () => {
    const keyBody = randomBytes(1200)
      .toString("base64")
      .replace(/(.{64})/g, "$1\n")
      .trimEnd();
    const account = {
      type: "service_account",
      project_id: "fernhill-data",
      private_key_id: randomBytes(20).toString("hex"),
      private_key: `-----BEGIN PRIVATE KEY-----\n${keyBody}\n-----END PRIVATE KEY-----\n`,
      client_email: "loader@fernhill-data.iam.gserviceaccount.com",
      client_id: "104528830219473625102",
      token_uri: "https://oauth2.googleapis.com/token",
    };
    const at = (
      await alice.post(`/tenants/${tenant}/workspaces`, { slug: "gcp", name: "Gcp", type: "dev" })
    ).body.id as string;
    expect(
      (await alice.put(`${ws(at)}/secrets/GCP_KEY`, { value: JSON.stringify(account, null, 2) }))
        .status,
    ).toBe(204);
    const known = await heldKnown(t.kernel, t.db, { tenantId: tenant, workspaceId: at });
    const keyLines = keyBody.split("\n").filter((line) => line.length >= 32);
    const shownIn = (text: string) =>
      keyLines.some((line) => text.includes(line)) || text.includes(account.private_key_id);
    expect(redactKnown({ key: account.private_key }, known)).toEqual({ key: REDACTED });
    expect(redactText(`id ${account.private_key_id} in use`, known)).toBe(`id ${REDACTED} in use`);
    expect(shownIn(redactText(`key: ${account.private_key}`, known))).toBe(false);
    expect(shownIn(redactText(JSON.stringify({ k: account.private_key, at: 1 }), known))).toBe(
      false,
    );
    expect(shownIn(redactText(keyLines[3] as string, known))).toBe(false);
    // The fields every key file has alike stay readable.
    const common = `a ${account.type} key, from ${account.token_uri}`;
    expect(redactText(common, known)).toBe(common);
    expect(redactText("hello, and a date: 2026-12-18", known)).toBe(
      "hello, and a date: 2026-12-18",
    );
  }, 60_000);
});

describe("when what a workspace holds cannot be made ready", () => {
  test("a secret nested deep, as an array or an object, leaves the others masked", async () => {
    const at = (
      await alice.post(`/tenants/${tenant}/workspaces`, { slug: "deep", name: "Deep", type: "dev" })
    ).body.id as string;
    const normal = `normal-${randomBytes(12).toString("hex")}`;
    const deepArray = `{"a":${"[".repeat(10_000)}"${randomBytes(8).toString("hex")}"${"]".repeat(10_000)}}`;
    let deepObject = `"${randomBytes(8).toString("hex")}"`;
    for (let i = 0; i < 10_000; i++) deepObject = `{"k":${deepObject}}`;
    for (const [name, value] of [
      ["NORMAL", normal],
      ["DEEP_ARRAY", deepArray],
      ["DEEP_OBJECT", deepObject],
    ] as const) {
      expect((await alice.put(`${ws(at)}/secrets/${name}`, { value })).status).toBe(204);
    }
    const known = await heldKnown(t.kernel, t.db, { tenantId: tenant, workspaceId: at });
    expect(redactText(`the value is ${normal}.`, known)).toBe(`the value is ${REDACTED}.`);
    expect(redactText(deepArray, known)).toBe(REDACTED);
    expect(redactText("hello, and a date: 2026-12-18", known)).toBe(
      "hello, and a date: 2026-12-18",
    );
  }, 60_000);

  test("a read that fails is not answered, also after the rows changed: never shown in clear", async () => {
    const value = `closed-${randomBytes(12).toString("hex")}`;
    expect((await alice.put(`${ws()}/secrets/CLOSED`, { value })).status).toBe(204);
    const run = await alice.post(`${ws()}/runs`, { script: "pass/logs", input: { b: value } });
    expect(run.status, JSON.stringify(run.body)).toBeLessThan(300);
    await until(
      async () => (await alice.get(`${ws()}/runs/${run.body.id}`)).body,
      (one: Any) => !["queued", "running"].includes(one.status),
    );
    const logs = () => alice.get(`${ws()}/runs/${run.body.id}/logs`);
    const selectFrom = t.kernel.db.selectFrom.bind(t.kernel.db);
    const failing = vi.spyOn(t.kernel.db, "selectFrom").mockImplementation(((table: string) => {
      if (table === "secret") throw new Error("the database went away");
      return selectFrom(table as never);
    }) as never);
    try {
      // Nothing read before: no answer.
      forgetHeld();
      const refused = await logs();
      expect(refused.status).toBe(503);
      expect(JSON.stringify(refused.body)).not.toContain(value);
      // Read once; then the rows change and the next read fails: the set read before is not
      // used, since a value added since is in no set.
      failing.mockRestore();
      const read = await logs();
      expect(read.status).toBe(200);
      expect(JSON.stringify(read.body)).not.toContain(value);
      expect(JSON.stringify(read.body)).toContain(REDACTED);
      expect(
        (await alice.put(`${ws()}/secrets/CLOSED_TOO`, { value: "another-value" })).status,
      ).toBe(204);
      vi.spyOn(t.kernel.db, "selectFrom").mockImplementation(((table: string) => {
        if (table === "secret") throw new Error("the database went away");
        return selectFrom(table as never);
      }) as never);
      const before = await logs();
      expect(before.status).toBe(503);
      expect(JSON.stringify(before.body)).not.toContain(value);
    } finally {
      vi.restoreAllMocks();
    }
  }, 60_000);

  test("settings nested deep leave every value masked, also one added after them", async () => {
    let deep: unknown = "leaf";
    for (let i = 0; i < 8000; i++) deep = { deep };
    const before = `before-${randomBytes(12).toString("hex")}`;
    expect((await alice.put(`${ws()}/secrets/BEFORE_DEEP`, { value: before })).status).toBe(204);
    // Kept as if written before settings were checked when written (an import, an older version).
    await t.db
      .insertInto("connection_binding")
      .values({
        id: newId(),
        tenant_id: tenant,
        workspace_id: dev,
        path: "deep-settings",
        config: JSON.stringify({ baseUrl: "https://deep.test", deep }),
        credential: null,
        connector: null,
        updated_at: new Date(),
      })
      .execute();
    const after = `after-${randomBytes(12).toString("hex")}`;
    expect((await alice.put(`${ws()}/secrets/AFTER_DEEP`, { value: after })).status).toBe(204);
    const run = await alice.post(`${ws()}/runs`, {
      script: "pass/logs",
      input: { b: `${before} ${after}` },
    });
    expect(run.status, JSON.stringify(run.body)).toBeLessThan(300);
    const ended = await until(
      async () => (await alice.get(`${ws()}/runs/${run.body.id}`)).body,
      (one: Any) => !["queued", "running"].includes(one.status),
    );
    const logs = await alice.get(`${ws()}/runs/${run.body.id}/logs`);
    for (const shown of [JSON.stringify(ended), JSON.stringify(logs.body)]) {
      expect(shown).not.toContain(before);
      expect(shown).not.toContain(after);
    }
    expect(logs.status).toBe(200);
    expect(JSON.stringify(logs.body)).toContain(REDACTED);
    const known = await heldKnown(t.kernel, t.db, { tenantId: tenant, workspaceId: dev });
    expect(redactText(after, known)).toBe(REDACTED);
    await t.db.deleteFrom("connection_binding").where("path", "=", "deep-settings").execute();
  }, 60_000);

  test("settings nested deep, or too many, are refused when written", async () => {
    let deep: unknown = "leaf";
    for (let i = 0; i < 40; i++) deep = { deep };
    const many = Object.fromEntries(Array.from({ length: 10_001 }, (_, i) => [`k${i}`, i]));
    for (const config of [{ baseUrl: "https://deep.test", deep }, many]) {
      const bound = t.db
        .transaction()
        .execute((trx) =>
          bindConnection(
            t.kernel,
            trx,
            { tenantId: tenant, workspaceId: dev, path: "too-deep" },
            config,
            undefined,
          ),
        );
      await expect(bound).rejects.toMatchObject({ statusCode: 400 });
      await expect(bound).rejects.toThrow(/nested deeper than 32 levels/);
    }
  }, 30_000);
});

describe("what the model writes", () => {
  test("is masked as it is streamed, kept and read again", async () => {
    const id = await conversation(alice);
    // Written in pieces that part the value, after a tool read the workspace.
    say(
      "decode it",
      [{ type: "tool_call", id: "decode_1", name: "read_run", input: { runId: plainRunId } }],
      [
        { type: "text", text: `Decoded: ${TOKEN.slice(0, 9)}` },
        { type: "text", text: TOKEN.slice(9, 20) },
        { type: "text", text: `${TOKEN.slice(20)} is the token.` },
      ],
    );
    const answer = await ask(alice, id, "decode it");
    expect(answer.status).toBe(200);
    expect(answer.text).not.toContain(TOKEN);
    expect(answer.text).toContain(REDACTED);
    const kept = await t.db
      .selectFrom("assistant_message")
      .select("parts")
      .where("conversation_id", "=", id)
      .execute();
    expect(JSON.stringify(kept)).not.toContain(TOKEN);
    expect(JSON.stringify(kept)).not.toContain(TOKEN.slice(9, 20));
    expect(JSON.stringify(kept)).toContain("is the token.");
    const events = await t.db
      .selectFrom("assistant_turn_event")
      .select("data")
      .where("conversation_id", "=", id)
      .execute();
    expect(events.length).toBeGreaterThan(0);
    expect(JSON.stringify(events)).not.toContain(TOKEN);
    const read = await alice.get(`/tenants/${tenant}/assistant/conversations/${id}`);
    expect(JSON.stringify(read.body)).not.toContain(TOKEN);
    const replay = await alice.get(
      `/tenants/${tenant}/assistant/conversations/${id}/reply?after=0`,
    );
    expect(JSON.stringify(replay.body ?? "")).not.toContain(TOKEN);
  }, 60_000);

  test("a value parted across pieces is held back until it can be masked", () => {
    const masker = streamMasker(maskFor([TOKEN], { encoded: true }));
    let out = "";
    for (const piece of [
      "The value ",
      TOKEN.slice(0, 5),
      TOKEN.slice(5, 30),
      TOKEN.slice(30),
      " ends.",
    ])
      out += masker.push(piece);
    out += masker.end();
    expect(out).toBe(`The value ${REDACTED} ends.`);
  });

  test("a value written across two texts, with reasoning between them, is masked where it is kept, read and exported", async () => {
    const id = await conversation(alice);
    say(
      "split it",
      [{ type: "tool_call", id: "split_1", name: "read_run", input: { runId: plainRunId } }],
      [
        { type: "text", text: `First: ${TOKEN.slice(0, 15)}` },
        { type: "reasoning", text: `It holds ${TOKEN} whole.` },
        { type: "text", text: `${TOKEN.slice(15)} and the rest.` },
      ],
    );
    const answer = await ask(alice, id, "split it");
    expect(answer.status).toBe(200);
    expect(answer.text).not.toContain(TOKEN.slice(0, 15));
    const kept = await t.db
      .selectFrom("assistant_message")
      .select("parts")
      .where("conversation_id", "=", id)
      .where("role", "=", "assistant")
      .execute();
    const texts = kept.flatMap((one) =>
      (one.parts as Any[]).filter((part) => part.type === "text"),
    );
    expect(JSON.stringify(texts)).not.toContain(TOKEN.slice(0, 15));
    expect(JSON.stringify(texts)).not.toContain(TOKEN.slice(15));
    expect(JSON.stringify(texts)).toContain(`First: ${REDACTED}`);
    expect(JSON.stringify(texts)).toContain(" and the rest.");
    // Reasoning is kept as the provider wrote it, to be sent back to it.
    const reasoning = kept.flatMap((one) =>
      (one.parts as Any[]).filter((part) => part.type === "reasoning"),
    );
    expect(reasoning.length).toBe(1);
    const read = await alice.get(`/tenants/${tenant}/assistant/conversations/${id}`);
    expect(JSON.stringify(read.body)).not.toContain(TOKEN.slice(0, 15));
    expect(JSON.stringify(read.body)).not.toContain(TOKEN.slice(15));
    expect(JSON.stringify(read.body)).not.toContain("It holds");
    const all = await exported();
    expect(all).toContain("and the rest.");
    expect(all).not.toContain(TOKEN.slice(0, 15));
    expect(all).not.toContain(TOKEN.slice(15));
    expect(all).not.toContain("It holds");
  }, 120_000);

  test("streams in many pieces, the first early, where the workspace holds a value as long as a private key", async () => {
    const pem = (
      await alice.post(`/tenants/${tenant}/workspaces`, { slug: "pem", name: "Pem", type: "dev" })
    ).body.id as string;
    const key = [
      "-----BEGIN PRIVATE KEY-----",
      ...Array.from({ length: 40 }, () => randomBytes(48).toString("base64")),
      "-----END PRIVATE KEY-----",
    ].join("\n");
    const line = key.split("\n")[5] as string;
    expect((await alice.put(`${ws(pem)}/secrets/KEY`, { value: key })).status).toBe(204);
    const words = Array.from({ length: 400 }, (_, i) => `word${i % 37}`).join(" ");
    turns.push(
      {
        when: "contains",
        text: "a long reply",
        events: [{ type: "tool_call", id: "long_1", name: "list_runs", input: {} }],
      },
      {
        when: "contains",
        text: "a long reply",
        delayMs: 3,
        events: [{ type: "text", text: `${words} and ${line} ends.` }],
      },
    );
    const id = await conversation(alice, pem);
    const answer = await stream(
      alice,
      `/tenants/${tenant}/assistant/conversations/${id}/messages`,
      {
        text: "a long reply",
        context: { area: "operate", workspaceId: pem },
      },
    );
    expect(answer.status).toBe(200);
    const pieces = answer.text.split("event: text").length - 1;
    const first = answer.at.find((one) => one.piece.includes("event: text"));
    const last = answer.at.at(-1);
    expect(pieces).toBeGreaterThan(100);
    expect(first).toBeDefined();
    expect((first?.ms ?? 0) < (last?.ms ?? 0) / 3).toBe(true);
    expect(answer.text).not.toContain(line);
    expect(answer.text).toContain(REDACTED);
  }, 60_000);

  test("a call's input, words and change are kept masked, and Do it refuses the mask in a value's place", async () => {
    const id = await conversation(alice);
    say(
      "run plain with it",
      [{ type: "tool_call", id: "run_0", name: "read_run", input: { runId: plainRunId } }],
      [
        {
          type: "tool_call",
          id: "run_1",
          name: "run",
          input: { path: "pass/plain", input: { note: TOKEN } },
        },
      ],
    );
    expect((await ask(alice, id, "run plain with it")).status).toBe(200);
    const actions = await t.db
      .selectFrom("assistant_action")
      .select(["id", "input", "summary", "diff"])
      .where("conversation_id", "=", id)
      .execute();
    expect(actions.length).toBe(1);
    expect(JSON.stringify(actions)).not.toContain(TOKEN);
    const kept = await t.db
      .selectFrom("assistant_message")
      .select("parts")
      .where("conversation_id", "=", id)
      .execute();
    expect(JSON.stringify(kept)).not.toContain(TOKEN);
    expect((await doIt(alice, id, actions[0]?.id as string)).status).toBe(200);
    const after = await t.db
      .selectFrom("assistant_action")
      .select(["status", "result"])
      .where("id", "=", actions[0]?.id as string)
      .executeTakeFirstOrThrow();
    expect(after.status).toBe("failed");
    expect(JSON.stringify(after.result)).toContain("masked");
  }, 60_000);

  test("a proposed call is masked by the workspace it names, before any tool read it", async () => {
    const id = await conversation(alice);
    say("run plain at once", [
      {
        type: "tool_call",
        id: "named_1",
        name: "run",
        input: { path: "pass/plain", input: { note: TOKEN } },
      },
    ]);
    expect((await ask(alice, id, "run plain at once")).status).toBe(200);
    const action = await t.db
      .selectFrom("assistant_action")
      .select(["input", "summary", "diff", "masked"])
      .where("conversation_id", "=", id)
      .executeTakeFirstOrThrow();
    expect(JSON.stringify(action)).not.toContain(TOKEN);
    expect(action.masked).toBe(true);
  }, 60_000);

  test("Do it does a call that holds the words [redacted] itself", async () => {
    const id = await conversation(alice);
    const note = `the log shows ${REDACTED} where a value was`;
    say("run plain with words", [
      {
        type: "tool_call",
        id: "words_1",
        name: "run",
        input: { path: "pass/plain", input: { note } },
      },
    ]);
    expect((await ask(alice, id, "run plain with words")).status).toBe(200);
    const action = await t.db
      .selectFrom("assistant_action")
      .select("id")
      .where("conversation_id", "=", id)
      .executeTakeFirstOrThrow();
    expect((await doIt(alice, id, action.id)).status).toBe(200);
    const after = await t.db
      .selectFrom("assistant_action")
      .select(["status", "result"])
      .where("id", "=", action.id)
      .executeTakeFirstOrThrow();
    expect(after.status, JSON.stringify(after.result)).toBe("done");
    const ran = await t.db
      .selectFrom("run")
      .select("input")
      .where("workspace_id", "=", dev)
      .where("script_path", "=", "pass/plain")
      .orderBy("created_at", "desc")
      .executeTakeFirstOrThrow();
    expect(ran.input).toEqual({ note });
  }, 60_000);
});

describe("encodings", () => {
  test("hex, upper case, a printed Buffer and JSON in JSON are masked, as the console masks them", async () => {
    const console = (await alice.get(`${ws()}/runs/${encRunId}`)).body.output;
    const read = ((await (await readTool("read_run")).call({ runId: encRunId })) as Any).output;
    expect(read).toEqual(console);
    expect(decoded(read.hex, "hex")).not.toBe(TOKEN);
    expect(decoded(read.hexUpper, "hex")).not.toBe(TOKEN);
    expect(read.upper).not.toBe(TOKEN.toUpperCase());
    expect(read.inspected).toBe(`<Buffer ${REDACTED}>`);
    expect(decoded(read.basic.slice("Basic ".length), "base64")).not.toContain(TOKEN);
    expect(JSON.parse(JSON.parse(read.jsonInJson)).q).toBe(REDACTED);
    expect(JSON.stringify(read)).toContain(REDACTED);
  }, 30_000);
});

describe("a draft", () => {
  test("is refused when it would write the mask over a value", async () => {
    const tools = await assistantTools(t.kernel, caller(), workspace());
    const draft = tools.find((one) => one.name === "draft_resource");
    if (!draft) throw new Error("The assistant is not offered draft_resource");
    // TOKEN holds only hex, base64url and "/+=", so it sits in a string literal as it is.
    const source = `export default { execute: async () => ({ key: "${TOKEN}" }) };\n`;
    await draft.call({ kind: "script", path: "pass/literal", source });
    const refused = await summaryOf(draft, {
      kind: "script",
      path: "pass/literal",
      source: `${source.replace(TOKEN, REDACTED)}// one more line\n`,
    }).then(
      () => undefined,
      (error: Error) => error.message,
    );
    expect(refused).toContain("masked");
    // A change that does not touch the masked part goes on.
    const kept = await summaryOf(draft, {
      kind: "script",
      path: "pass/literal",
      source: `${source}// one more line\n`,
    });
    expect(kept.summary).toBeTruthy();
    // The words `[redacted]` where no value was are drafted as they are.
    const words = await summaryOf(draft, {
      kind: "script",
      path: "pass/words",
      source: `// The log shows ${REDACTED} where a value was.\nexport default { execute: async () => ({}) };\n`,
    });
    expect(words.summary).toBeTruthy();
  }, 60_000);

  test("in Auto, is refused where it would write the mask over a value, and done where the words are its own", async () => {
    const flow = (placed: string) => ({
      nodes: {
        by_hand: { type: "trigger", trigger: { type: "manual" } },
        place: { type: "set", values: { placed } },
      },
      edges: [{ from: "by_hand", to: "place" }],
    });
    const tools = await assistantTools(t.kernel, caller(), workspace());
    const draft = tools.find((one) => one.name === "draft_resource");
    if (!draft) throw new Error("The assistant is not offered draft_resource");
    await draft.call({
      kind: "flow",
      path: "pass/holds",
      title: "Holds",
      body: flow(`'${TOKEN}'`),
      create: true,
    });
    const words = `'shows ${REDACTED} here'`;
    say(
      "auto drafts",
      [
        {
          type: "tool_call",
          id: "auto_1",
          name: "draft_resource",
          input: { kind: "flow", path: "pass/holds", title: "Holds", body: flow(`'${REDACTED}'`) },
        },
        {
          type: "tool_call",
          id: "auto_2",
          name: "draft_resource",
          input: {
            kind: "flow",
            path: "pass/words",
            title: "Words",
            body: flow(words),
            create: true,
          },
        },
      ],
      [{ type: "text", text: "Done." }],
    );
    const id = await conversation(alice, dev, "auto");
    expect((await ask(alice, id, "auto drafts")).status).toBe(200);
    const drafts = await t.db
      .selectFrom("resource_draft")
      .select(["path", "body"])
      .where("workspace_id", "=", dev)
      .where("path", "in", ["pass/holds", "pass/words"])
      .execute();
    const body = (path: string) => JSON.stringify(drafts.find((one) => one.path === path)?.body);
    expect(body("pass/holds")).toContain(TOKEN);
    expect(body("pass/words")).toContain(REDACTED);
    const done = await t.db
      .selectFrom("assistant_action")
      .select(["call_id", "status", "auto"])
      .where("conversation_id", "=", id)
      .execute();
    expect(done.find((one) => one.call_id === "auto_2")).toMatchObject({
      status: "done",
      auto: true,
    });
    expect(lastSent()).toContain("masked");
  }, 60_000);
});

describe("the tenant's export", () => {
  test("masks what conversations hold, those kept before too", async () => {
    const id = await conversation(alice);
    say(
      "old one",
      [{ type: "tool_call", id: "old_1", name: "list_runs", input: {} }],
      [{ type: "text", text: "Listed." }],
    );
    expect((await ask(alice, id, "old one")).status).toBe(200);
    const tool = await t.db
      .selectFrom("assistant_message")
      .select(["id", "parts"])
      .where("conversation_id", "=", id)
      .where("role", "=", "tool")
      .executeTakeFirstOrThrow();
    await t.db
      .updateTable("assistant_message")
      .set({
        parts: JSON.stringify(
          (tool.parts as Any[]).map((part) => ({ ...part, content: { got: TOKEN } })),
        ),
      })
      .where("id", "=", tool.id)
      .execute();
    const all = await exported();
    expect(all).toContain("list_runs");
    expect(all).toContain(REDACTED);
    expect(all).not.toContain(TOKEN);
  }, 120_000);
});
