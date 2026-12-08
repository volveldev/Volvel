import { randomBytes } from "node:crypto";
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
import { Database, sql } from "@volvel/db";
import { createTestDatabase, type TestDatabase } from "@volvel/db/testing";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  bindingTools,
  SECRET_STAYS,
  TEST_WAIT,
  withoutSecret,
} from "./kernel/assistant/binding-tools.js";
import { systemText } from "./kernel/assistant/system.js";
import {
  type AssistantTool,
  type Caller,
  GATE,
  gateOf,
  inputProblem,
  toolSpec,
} from "./kernel/assistant/tools.js";
import { PROVIDER_ADAPTERS } from "./kernel/assistant.js";
import { check, checkMany } from "./kernel/authorize.js";
import { forbidden, type HttpError } from "./kernel/errors.js";
import type { WorkspaceRef } from "./kernel/http.js";
import { type Client, startTestApp, type TestApp } from "./testing.js";

/**
 * The assistant sets up a data source or a connection, and the person types its password on the
 * card (#379, decision 0010, 5): the model drafts and proposes the binding without the secret;
 * what the person types goes with Do it from the browser to the instance, and appears in no tool
 * input, message, audit entry, log or provider request.
 */

const PASSWORD = "a-good-long-password";

// biome-ignore lint/suspicious/noExplicitAny: bodies are inspected freely
type Any = any;

let t: TestApp;
let url: string;
let tenant: string;
let dev: string;
let prod: string;
let alice: Client;
let externalDb: TestDatabase;
let external: Database;
/** A role of its own on the external database, with a password nothing else holds. */
const ROLE = `binder_379_${randomBytes(4).toString("hex")}`;
const SECRET = `pw-379-${randomBytes(9).toString("hex")}`;
const CREDENTIAL = `tok-379-${randomBytes(9).toString("hex")}`;
let host: string;
let port: number;
let database: string;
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

// ---------------------------------------------------------------- the stream

interface Sent {
  event: string;
  data: Any;
}

/** Posts to a reply route and reads its stream to the end, with every byte it answered. */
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
  return { status: response?.statusCode, events, text };
}

const conversation = async (who: string, workspaceId = dev) => {
  const made = await people[who]?.client.post(`/tenants/${tenant}/assistant/conversations`, {
    workspaceId,
  });
  expect(made?.status, JSON.stringify(made?.body)).toBe(201);
  return made?.body.id as string;
};
const ask = (who: string, id: string, text: string, workspaceId = dev) =>
  post(people[who]?.client as Client, `/tenants/${tenant}/assistant/conversations/${id}/messages`, {
    text,
    context: { area: "build", workspaceId },
  });
const decide = (who: string, id: string, actionId: string, extra: Record<string, unknown> = {}) =>
  post(
    people[who]?.client as Client,
    `/tenants/${tenant}/assistant/conversations/${id}/actions/${actionId}`,
    { decision: "do", ...extra },
  );
const actionOf = (events: Sent[]) => events.find((one) => one.event === "action")?.data;

const ws = (id = dev) => `/tenants/${tenant}/workspaces/${id}`;
const workspace = (id = dev, slug = "dev"): WorkspaceRef => ({ id, tenantId: tenant, slug });

/** A member's `Caller`, checked as they are, writing nothing. */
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
const toolOf = async (who: string, at = workspace()): Promise<AssistantTool | undefined> =>
  (await bindingTools(t.kernel, callerOf(who), at)).find((one) => one.name === "set_up_binding");
const refusal = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    return error as HttpError;
  }
  throw new Error("It was not refused.");
};

/** Every place the secret could have been kept or sent, as text. */
async function everywhere(): Promise<string> {
  const rows = async (table: "assistant_message" | "assistant_action" | "audit_entry") =>
    JSON.stringify(
      await t.db.selectFrom(table).selectAll().where("tenant_id", "=", tenant).execute(),
    );
  return [
    JSON.stringify(calls),
    await rows("assistant_message"),
    await rows("assistant_action"),
    await rows("audit_entry"),
    JSON.stringify(
      await t.db
        .selectFrom("data_source_binding")
        .select(["config"])
        .where("tenant_id", "=", tenant)
        .execute(),
    ),
  ].join("\n");
}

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
  for (const roleId of [roles.tenant_admin, roles.assistant_user]) {
    await t.admin.post(`/tenants/${tenant}/bindings`, {
      principalType: "member",
      principalId: made.body.id,
      roleId,
    });
  }
  await t.admin.delete(`/tenants/${tenant}/access-grants/${grant.body.id}`);
  alice = await t.signIn("alice@fernhill.example", PASSWORD);
  people.alice = { id: made.body.id, client: alice };
  dev = (
    await alice.post(`/tenants/${tenant}/workspaces`, { slug: "dev", name: "Dev", type: "dev" })
  ).body.id;
  prod = (
    await alice.post(`/tenants/${tenant}/workspaces`, {
      slug: "prod",
      name: "Prod",
      type: "production",
    })
  ).body.id;

  // A viewer, who may not bind anything.
  const viewer = await alice.post(`/tenants/${tenant}/members`, {
    email: "vic@fernhill.example",
    name: "vic",
    password: PASSWORD,
  });
  for (const binding of [{ roleId: roles.assistant_user }, { roleId: roles.viewer }]) {
    await alice.post(`/tenants/${tenant}/bindings`, {
      principalType: "member",
      principalId: viewer.body.id,
      ...binding,
    });
  }
  people.vic = {
    id: viewer.body.id,
    client: await t.signIn("vic@fernhill.example", PASSWORD),
  };

  // An external database, reached as a role whose password only this test knows.
  externalDb = await createTestDatabase();
  external = new Database({ connectionString: externalDb.connectionString });
  const parsed = new URL(externalDb.connectionString);
  host = parsed.hostname;
  port = Number(parsed.port);
  database = parsed.pathname.slice(1);
  await sql
    .raw(`create role ${ROLE} login password '${SECRET}'`)
    .execute(external.router.platform());
  await sql
    .raw(`grant connect on database "${database}" to ${ROLE}`)
    .execute(external.router.platform());

  await alice.put(`/tenants/${tenant}/assistant/settings`, {
    provider: "anthropic",
    key: SCRIPTED_KEY,
    model: "scripted-quick",
    enabled: true,
  });

  say(
    "set up the ERP database",
    [
      {
        type: "tool_call",
        id: "call_bind",
        name: "set_up_binding",
        input: {
          kind: "data_source",
          path: "erp",
          config: { host, port, database, user: ROLE },
          description: "The old ERP's customers and orders.",
        },
      },
    ],
    [{ type: "text", text: "The ERP database is set up." }],
  );
  say(
    "set up the suppliers API",
    [
      {
        type: "tool_call",
        id: "call_api",
        name: "set_up_binding",
        input: {
          kind: "connection",
          path: "suppliers",
          connector: "http",
          config: { baseUrl: "https://api.suppliers.example" },
        },
      },
    ],
    [{ type: "text", text: "The suppliers API is set up." }],
  );
  say(
    "set up the production ERP",
    [
      {
        type: "tool_call",
        id: "call_prod",
        name: "set_up_binding",
        input: { kind: "data_source", path: "erp", config: { host, port, database, user: ROLE } },
      },
    ],
    [{ type: "text", text: "Production's ERP is bound." }],
  );
  TEST_WAIT.ms = 1000;
}, 90_000);

afterAll(async () => {
  Reflect.deleteProperty(PROVIDER_ADAPTERS, "anthropic");
  await t?.stop();
  await sql
    .raw(`drop owned by ${ROLE}`)
    .execute(external.router.platform())
    .catch(() => {});
  await sql
    .raw(`drop role if exists ${ROLE}`)
    .execute(external.router.platform())
    .catch(() => {});
  await external?.close();
  await externalDb?.drop();
});

describe("who is offered it, and what it asks", () => {
  test("someone who may bind is offered one tool; a viewer is not", async () => {
    const tool = await toolOf("alice");
    expect(tool?.effect).toBe("bind");
    expect(tool?.takesSecret).toBe(true);
    // Offered with either permission; drafting a new one needs `resource:write` only at the call.
    expect(tool?.needs).toEqual({ any: ["data_source:write", "connection:write"] });
    expect((tool?.inputSchema.properties as Any)?.kind?.enum).toEqual([
      "data_source",
      "connection",
    ]);
    expect(await toolOf("vic")).toBeUndefined();
  });

  test("a binding always asks, Auto too: only the person can type the password", () => {
    expect(GATE.ask_first.bind).toBe("asks");
    expect(GATE.auto.bind).toBe("asks");
    const everything = new Set(["anything"]);
    expect(gateOf({ effect: "bind", resourceId: "anything" }, "auto", everything)).toBe("waits");
  });

  test("its schema has no place for a password, and a secret-named setting is refused", async () => {
    const tool = (await toolOf("alice")) as AssistantTool;
    const spec = JSON.stringify(toolSpec(tool));
    expect(spec).not.toMatch(/"password"|"credential"|"secret"/);
    expect(
      inputProblem(tool, {
        kind: "data_source",
        path: "erp",
        config: { host, database, user: ROLE },
        password: SECRET,
      }),
    ).toMatch(/does not fit its schema/);
    const refused = await refusal(
      Promise.resolve(
        tool.describe?.({
          kind: "connection",
          path: "suppliers",
          config: { baseUrl: "https://api.suppliers.example", apiKey: "x" },
        }),
      ),
    );
    expect(refused.message).toMatch(/Leave `apiKey` out .* The person types it on the card/);
  });

  test("a config that does not fit says what the connector takes", async () => {
    const tool = (await toolOf("alice")) as AssistantTool;
    const refused = await refusal(
      Promise.resolve(
        tool.describe?.({ kind: "connection", path: "mail", connector: "smtp", config: {} }),
      ),
    );
    expect(refused.message).toMatch(/does not fit the `smtp` connector/);
    expect(refused.message).toMatch(/It takes: .*host/);
  });

  test("a SQL Server's card is told how it signs in, and a sign-in that does not fit lists the ways (#598)", async () => {
    const tool = (await toolOf("alice")) as AssistantTool;
    const described = await tool.describe?.({
      kind: "data_source",
      path: "ledger",
      connector: "sqlserver",
      config: {
        host: "contoso.database.windows.net",
        database: "sales",
        signIn: {
          kind: "entra-secret",
          tenantId: "72f988bf-86f1-41af-91ab-2d7cd011db47",
          clientId: "0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0",
        },
      },
    });
    // The card names the secret it asks for by it: a client secret here.
    expect((described as { diff: Any }).diff.binding.signIn).toBe("entra-secret");
    const refused = await refusal(
      Promise.resolve(
        tool.describe?.({
          kind: "data_source",
          path: "ledger",
          connector: "sqlserver",
          config: { host: "sql.internal", database: "sales", signIn: { kind: "windows" } },
        }),
      ),
    );
    expect(refused.message).toMatch(/Its signIn is one of \{kind: "sql-login", user\}/);
    expect(refused.message).toMatch(/"azure-identity"/);
  });

  test("the instructions say never to ask for a password in the chat", () => {
    const text = systemText({
      person: { name: "Alice", email: "alice@fernhill.example" },
      tenant: { name: "Fernhill", slug: "fernhill" },
    });
    expect(text).toMatch(/Never ask for a password, token or key in the chat: set_up_binding/);
  });

  test("a check's words never carry what was typed", () => {
    expect(withoutSecret(`password authentication failed for ${SECRET}`, SECRET)).toBe(
      "password authentication failed for [redacted]",
    );
    expect(withoutSecret("no secret here", undefined)).toBe("no secret here");
  });
});

describe("a data source, from the chat to its check", () => {
  test("the card asks for the password; Do it binds, checks, and tells the model only that", async () => {
    const id = await conversation("alice");
    const asked = await ask("alice", id, "set up the ERP database");
    expect(asked.status).toBe(200);
    const action = actionOf(asked.events);
    expect(action?.tool).toBe("set_up_binding");
    expect(action.summary).toContain("Save a draft of the data source `erp`, and bind it");
    expect(action.summary).toContain(`${host}:${port}/${database}`);
    expect(action.summary).toContain(SECRET_STAYS);
    expect(action.diff).toEqual({
      binding: {
        kind: "data_source",
        path: "erp",
        connector: "postgres",
        stored: false,
        keepsStored: false,
      },
    });
    // Nothing is bound or drafted until Do it.
    expect(
      await t.db.selectFrom("data_source_binding").select("id").where("path", "=", "erp").execute(),
    ).toHaveLength(0);

    // What the instance writes to its own output while Do it runs: never the secret.
    const written: string[] = [];
    const out = process.stdout.write.bind(process.stdout);
    const err = process.stderr.write.bind(process.stderr);
    process.stdout.write = ((chunk: unknown, ...rest: unknown[]) => {
      written.push(String(chunk));
      return (out as Any)(chunk, ...rest);
    }) as typeof process.stdout.write;
    process.stderr.write = ((chunk: unknown, ...rest: unknown[]) => {
      written.push(String(chunk));
      return (err as Any)(chunk, ...rest);
    }) as typeof process.stderr.write;
    let done: Awaited<ReturnType<typeof decide>>;
    try {
      done = await decide("alice", id, action.id, { secret: SECRET });
    } finally {
      process.stdout.write = out;
      process.stderr.write = err;
    }
    expect(done.status).toBe(200);
    expect(done.text).not.toContain(SECRET);
    expect(written.join("")).not.toContain(SECRET);

    // Bound, with the password sealed, drafted, and checked.
    const listed = await alice.get(`${ws()}/data-source-bindings`);
    const erp = listed.body.items.find((one: Any) => one.path === "erp");
    expect(erp).toMatchObject({ bound: true, hasPassword: true });
    expect(erp.health?.ok, JSON.stringify(erp.health)).toBe(true);
    const draft = await alice.get(`${ws()}/drafts/erp`);
    expect(draft.body.kind ?? draft.body.draft?.kind).toBe("data_source");

    // The model is told it was bound and that the check passed: nothing more.
    const result = await t.db
      .selectFrom("assistant_action")
      .select(["status", "result", "input"])
      .where("id", "=", action.id)
      .executeTakeFirstOrThrow();
    expect(result.status).toBe("done");
    expect(result.result).toMatchObject({
      kind: "data_source",
      path: "erp",
      bound: true,
      drafted: true,
      password: "typed by the person",
      check: "passed",
    });

    // Audited as the person, through the assistant, with where it points and never the password.
    const bound = await t.db
      .selectFrom("audit_entry")
      .select(["details"])
      .where("tenant_id", "=", tenant)
      .where("action", "=", "data_source.bound")
      .executeTakeFirstOrThrow();
    expect(bound.details).toMatchObject({
      via: "assistant",
      conversationId: id,
      actionId: action.id,
      user: ROLE,
      passwordChanged: true,
    });

    // The secret is in no tool input, message, action, audit entry or provider request.
    expect(calls.length).toBeGreaterThan(1);
    expect(await everywhere()).not.toContain(SECRET);
  });

  test("changing it keeps the stored password when it points the same way; production is bound, not drafted", async () => {
    const id = await conversation("alice", prod);
    const asked = await ask("alice", id, "set up the production ERP", prod);
    const action = actionOf(asked.events);
    expect(action.summary).toMatch(/^Bind the data source `erp` in `prod`/);
    expect(action.summary).toContain("Nothing here declares it yet");
    const done = await decide("alice", id, action.id, { secret: SECRET });
    expect(done.status).toBe(200);
    const row = await t.db
      .selectFrom("resource_draft")
      .select("path")
      .where("workspace_id", "=", prod)
      .execute();
    expect(row).toHaveLength(0);

    // Again in dev: it points the same way, so the card says the stored one is kept.
    const tool = (await toolOf("alice")) as AssistantTool;
    const again = await tool.describe?.({
      kind: "data_source",
      path: "erp",
      config: { host, port, database, user: ROLE },
    });
    expect(again?.summary).toMatch(/^Change the binding of the data source `erp`/);
    expect(again?.summary).toContain("Leave the password empty to keep the stored one.");
    expect(again?.diff).toMatchObject({ binding: { stored: true, keepsStored: true } });
    expect(await everywhere()).not.toContain(SECRET);
  });

  test("a secret goes only with Do it, to a change that takes one", async () => {
    const id = await conversation("alice");
    const asked = await ask("alice", id, "set up the ERP database");
    const action = actionOf(asked.events);
    const declined = await decide("alice", id, action.id, { decision: "decline", secret: SECRET });
    expect(declined.status).toBe(400);
    expect(JSON.stringify(declined.text)).toMatch(/Only Do it takes a password/);
    // Still waiting: the refusal moved nothing.
    const still = await t.db
      .selectFrom("assistant_action")
      .select("status")
      .where("id", "=", action.id)
      .executeTakeFirstOrThrow();
    expect(still.status).toBe("pending");
    expect(await everywhere()).not.toContain(SECRET);
  });
});

describe("a connection", () => {
  test("bound with its credential sealed, audited without it, and tested", async () => {
    const id = await conversation("alice");
    const asked = await ask("alice", id, "set up the suppliers API");
    const action = actionOf(asked.events);
    expect(action.summary).toContain(
      "Save a draft of the connection `suppliers`, and bind it in `dev` to `https://api.suppliers.example`.",
    );
    expect(action.diff).toMatchObject({ binding: { kind: "connection", connector: "http" } });
    const done = await decide("alice", id, action.id, { secret: CREDENTIAL });
    expect(done.status).toBe(200);
    const listed = await alice.get(`${ws()}/connection-bindings/suppliers`);
    expect(listed.body).toMatchObject({ bound: true, hasCredential: true });
    const result = await t.db
      .selectFrom("assistant_action")
      .select(["status", "result"])
      .where("id", "=", action.id)
      .executeTakeFirstOrThrow();
    expect(result.status).toBe("done");
    // No worker runs here: the Test is queued, and the model is told it goes on.
    expect((result.result as Any).check).toMatch(/not finished .* the Test goes on/);
    const audited = await t.db
      .selectFrom("audit_entry")
      .select(["details"])
      .where("tenant_id", "=", tenant)
      .where("action", "=", "connection.bound")
      .executeTakeFirstOrThrow();
    expect(audited.details).toMatchObject({ via: "assistant", credentialChanged: true });
    const text = await everywhere();
    expect(text).not.toContain(CREDENTIAL);
    expect(text).not.toContain(SECRET);
  });
});
