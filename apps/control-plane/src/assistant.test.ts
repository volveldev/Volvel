import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ProviderAdapter, SCRIPTED_KEY, scriptedAdapter } from "@volvel/assistant";
import { grants } from "@volvel/manifest";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  ASSISTANT_PROVIDERS,
  openAssistantKey,
  PROVIDER_ADAPTERS,
  sealAssistantKey,
} from "./kernel/assistant.js";
import type { Principal } from "./kernel/audit.js";
import { check } from "./kernel/authorize.js";
import { type Client, startTestApp, type TestApp } from "./testing.js";

/**
 * The assistant's settings, its permission and its role (#260, decision 0010): nobody has the
 * assistant by default, not even a tenant admin, and the key never leaves the instance's vault.
 */

const PASSWORD = "a-good-long-password";
/** A key no provider takes, to look for everywhere it must never be. */
const MARKER = "sk-marker-7f3e19c2b4d8-never-shown";

// biome-ignore lint/suspicious/noExplicitAny: bodies are inspected freely
type Any = any;

let t: TestApp;
let scripts: string;
let roles: Record<string, string>;
let tenant: string;
let other: string;
let dev: string;
let alice: Client; // tenant admin
const people: Record<string, { id: string; client: Client }> = {};

const settings = () => `/tenants/${tenant}/assistant/settings`;

/** A stand-in for a real provider's adapter, which takes one key and offers one model. */
const standIn = (id: string, good: string) => (): ProviderAdapter => ({
  ...scriptedAdapter({ script: { turns: [] } }),
  id,
  checkKey: async (key) =>
    key === good ? { status: "ok" } : { status: "refused", words: "The provider refused the key." },
  listModels: async () => [{ id: "sol", name: "Sol", suggested: true }],
});

/** The adapters this version registers, put back after a test stands in for them. */
const REGISTERED = { ...PROVIDER_ADAPTERS };
/** The real providers this version offers, in the order the settings list them. */
const REAL = ASSISTANT_PROVIDERS.filter((provider) => provider in REGISTERED);
/** As an instance with no real provider's adapter answers, whichever this version registers. */
function noRealProviders() {
  for (const provider of Object.keys(PROVIDER_ADAPTERS)) {
    Reflect.deleteProperty(PROVIDER_ADAPTERS, provider);
  }
}
function restoreAdapters() {
  noRealProviders();
  Object.assign(PROVIDER_ADAPTERS, REGISTERED);
}

async function person(
  name: string,
  held: { roleId: string; workspace?: boolean }[],
): Promise<{ id: string; client: Client }> {
  const made = await alice.post(`/tenants/${tenant}/members`, {
    email: `${name}@assistant.example`,
    name,
    password: PASSWORD,
  });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  for (const one of held) {
    const bound = await alice.post(`/tenants/${tenant}/bindings`, {
      principalType: "member",
      principalId: made.body.id,
      roleId: one.roleId,
      ...(one.workspace ? { workspaceId: dev } : {}),
    });
    expect(bound.status, JSON.stringify(bound.body)).toBe(201);
  }
  const who = {
    id: made.body.id as string,
    client: await t.signIn(`${name}@assistant.example`, PASSWORD),
  };
  people[name] = who;
  return who;
}

async function role(name: string, permissions: string[]) {
  const made = await alice.post(`/tenants/${tenant}/roles`, { name, permissions });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  return made.body.id as string;
}

const stateOf = async (client: Client) => {
  const answer = await client.get(`/tenants/${tenant}/assistant`);
  expect(answer.status, JSON.stringify(answer.body)).toBe(200);
  return answer.body;
};

beforeAll(async () => {
  scripts = mkdtempSync(join(tmpdir(), "vx-assistant-scripts-"));
  t = await startTestApp({ config: { assistantScriptsDir: scripts } });
  roles = Object.fromEntries(
    (
      await t.db.selectFrom("role").select(["id", "name"]).where("builtin", "=", true).execute()
    ).map((row) => [row.name, row.id]),
  );
  tenant = (await t.admin.post("/tenants", { slug: "assist", name: "Assist" })).body.id;
  other = (await t.admin.post("/tenants", { slug: "other", name: "Other" })).body.id;
  const grant = await t.admin.post(`/tenants/${tenant}/access-grants`, {
    reason: "Setup",
    roleId: roles.tenant_admin,
  });
  const made = await t.admin.post(`/tenants/${tenant}/members`, {
    email: "alice@assistant.example",
    name: "alice",
    password: PASSWORD,
  });
  await t.admin.post(`/tenants/${tenant}/bindings`, {
    principalType: "member",
    principalId: made.body.id,
    roleId: roles.tenant_admin,
  });
  await t.admin.delete(`/tenants/${tenant}/access-grants/${grant.body.id}`);
  people.alice = { id: made.body.id, client: await t.signIn("alice@assistant.example", PASSWORD) };
  alice = people.alice.client;
  dev = (
    await alice.post(`/tenants/${tenant}/workspaces`, { slug: "dev", name: "Dev", type: "dev" })
  ).body.id;
}, 60_000);

afterAll(async () => {
  await t?.stop();
  rmSync(scripts, { recursive: true, force: true });
});

describe("the permission: no wildcard and no existing role gives the assistant", () => {
  test("grants: a wildcard gives neither verb; only the names do", () => {
    for (const held of [["*:*"], ["*:write", "*:read"], ["assistant:*"], ["*:*", "sql:read"]]) {
      expect(grants(held, "assistant:write"), held.join()).toBe(false);
      expect(grants(held, "assistant:read"), held.join()).toBe(false);
    }
    expect(grants(["assistant:read", "assistant:write"], "assistant:write")).toBe(true);
    expect(grants(["assistant:write"], "assistant:read")).toBe(false);
    // The settings are an ordinary kind: the tenant admin holds them, a viewer reads them.
    expect(grants(["*:*"], "assistant_settings:write")).toBe(true);
    expect(grants(["*:read"], "assistant_settings:read")).toBe(true);
    expect(grants(["*:read"], "assistant_settings:write")).toBe(false);
  });

  test("the built-in roles: only assistant_user names it", async () => {
    const all = await t.db
      .selectFrom("role")
      .select(["name", "permissions"])
      .where("builtin", "=", true)
      .execute();
    const holding = all
      .filter((one) => grants(one.permissions, "assistant:write"))
      .map((one) => one.name);
    expect(holding).toEqual(["assistant_user"]);
    const user = all.find((one) => one.name === "assistant_user");
    expect([...(user?.permissions ?? [])].sort()).toEqual(["assistant:read", "assistant:write"]);
  });

  test("check() refuses tenant_admin, workspace_admin, developer, viewer and a custom *:*, and gives it to assistant_user and a role that names it", async () => {
    const everything = await role("everything", ["*:*"]);
    const named = await role("chats", ["assistant:write", "workspace:read"]);
    const refused = {
      admin: people.alice as { id: string; client: Client },
      wsAdmin: await person("wendy", [{ roleId: roles.workspace_admin as string }]),
      developer: await person("devi", [{ roleId: roles.developer as string }]),
      viewer: await person("vic", [{ roleId: roles.viewer as string }]),
      everything: await person("evan", [{ roleId: everything }]),
      // A binding in a workspace gives nothing checked at the tenant.
      inWorkspace: await person("wanda", [
        { roleId: roles.assistant_user as string, workspace: true },
      ]),
    };
    const given = {
      user: await person("ursula", [{ roleId: roles.assistant_user as string }]),
      named: await person("nadia", [{ roleId: named }]),
    };
    const principal = (id: string): Principal => ({ type: "member", id });
    for (const [name, one] of Object.entries(refused)) {
      const decided = await check(t.db, principal(one.id), "assistant:write", { tenantId: tenant });
      expect(decided.allowed, name).toBe(false);
      expect((await stateOf(one.client)).state, name).toBe("no_permission");
    }
    for (const [name, one] of Object.entries(given)) {
      const decided = await check(t.db, principal(one.id), "assistant:write", { tenantId: tenant });
      expect(decided.allowed, name).toBe(true);
      expect((await stateOf(one.client)).state, name).not.toBe("no_permission");
    }
  });

  test("a tenant admin gives assistant_user to a member and to a group; a workspace admin cannot give it", async () => {
    // The settings count who may use it (#267): ursula and nadia so far. Not evan's `*:*`, nor
    // wanda's binding in a workspace.
    const members = async () => (await alice.get(settings())).body.members;
    expect(await members()).toBe(2);
    const mo = await person("mo", []);
    const bound = await alice.post(`/tenants/${tenant}/bindings`, {
      principalType: "member",
      principalId: mo.id,
      roleId: roles.assistant_user,
    });
    expect(bound.status, JSON.stringify(bound.body)).toBe(201);
    expect((await stateOf(mo.client)).state).not.toBe("no_permission");
    expect(await members()).toBe(3);

    const group = await alice.post(`/tenants/${tenant}/groups`, { name: "Chatters" });
    expect(group.status, JSON.stringify(group.body)).toBe(201);
    const gus = await person("gus", []);
    await alice.put(`/tenants/${tenant}/groups/${group.body.id}/members/${gus.id}`, {});
    const toGroup = await alice.post(`/tenants/${tenant}/bindings`, {
      principalType: "group",
      principalId: group.body.id,
      roleId: roles.assistant_user,
    });
    expect(toGroup.status, JSON.stringify(toGroup.body)).toBe(201);
    expect((await stateOf(gus.client)).state).not.toBe("no_permission");
    expect(await members()).toBe(4);

    // The workspace admin holds binding:* in the workspace, and not the assistant.
    const rowan = await person("rowan", [
      { roleId: roles.workspace_admin as string, workspace: true },
    ]);
    const kim = await person("kim", []);
    for (const place of [{}, { workspaceId: dev }]) {
      const refused = await rowan.client.post(`/tenants/${tenant}/bindings`, {
        principalType: "member",
        principalId: kim.id,
        roleId: roles.assistant_user,
        ...place,
      });
      expect(refused.status, JSON.stringify(refused.body)).toBe(403);
    }
    expect((await stateOf(kim.client)).state).toBe("no_permission");
  });

  test("someone who keeps assistant:read without assistant:write is told they may still read their chats", async () => {
    const reader = await role("chat_reader", ["assistant:read"]);
    const rita = await person("rita", [{ roleId: reader }]);
    expect(await stateOf(rita.client)).toEqual({ state: "no_permission", readChats: true });
  });

  test("the answer to someone without it says nothing of the settings", async () => {
    const answer = await stateOf(people.devi?.client as Client);
    expect(answer).toEqual({ state: "no_permission" });
  });

  test("someone of another tenant is told the tenant is not there; a key's caller is refused", async () => {
    const grant = await t.admin.post(`/tenants/${other}/access-grants`, {
      reason: "Setup",
      roleId: roles.tenant_admin,
    });
    const outsider = await t.admin.post(`/tenants/${other}/members`, {
      email: "out@assistant.example",
      name: "out",
      password: PASSWORD,
    });
    expect(outsider.status).toBe(201);
    await t.admin.delete(`/tenants/${other}/access-grants/${grant.body.id}`);
    const client = await t.signIn("out@assistant.example", PASSWORD);
    expect((await client.get(`/tenants/${tenant}/assistant`)).status).toBe(404);
    expect((await t.anonymous.get(`/tenants/${tenant}/assistant`)).status).toBe(401);
  });
});

describe("the settings", () => {
  test("not set up: the settings say so, and so does the state", async () => {
    const read = await alice.get(settings());
    expect(read.status).toBe(200);
    expect(read.body).toMatchObject({
      provider: null,
      model: null,
      enabled: false,
      keySet: false,
      keySetAt: null,
      keySetBy: null,
      blockedByOperator: false,
      offByInstance: false,
      providers: [...REAL, "scripted"],
    });
    expect((await stateOf(people.ursula?.client as Client)).state).toBe("not_set_up");
  });

  test("a viewer reads the settings and cannot change them", async () => {
    const vic = people.vic?.client as Client;
    expect((await vic.get(settings())).status).toBe(200);
    expect((await vic.put(settings(), { enabled: true })).status).toBe(403);
    expect((await vic.post(`${settings()}/check`, { provider: "scripted" })).status).toBe(403);
  });

  test("a refused key saves nothing, and answers with the provider's words", async () => {
    const refused = await alice.put(settings(), {
      provider: "scripted",
      key: MARKER,
      model: "scripted-quick",
    });
    expect(refused.status, JSON.stringify(refused.body)).toBe(400);
    expect(refused.body.code).toBe("assistant_key_refused");
    expect(refused.body.detail).toBe(`The scripted provider takes only the key ${SCRIPTED_KEY}.`);
    expect(await t.db.selectFrom("tenant_assistant").selectAll().execute()).toEqual([]);
  });

  test("a provider the instance does not offer is refused, in words that say which it does", async () => {
    noRealProviders();
    try {
      const anthropic = await alice.put(settings(), { provider: "anthropic", key: "sk-ant-x" });
      expect(anthropic.status).toBe(400);
      expect(anthropic.body.detail).toBe(
        "Anthropic is not offered by this version of Volvel yet. Choose the scripted provider.",
      );
    } finally {
      restoreAdapters();
    }
  });

  test("turning it on with no key or no model is refused with what is missing", async () => {
    const none = await alice.put(settings(), { provider: "scripted", enabled: true });
    expect(none.status).toBe(400);
    expect(none.body.detail).toBe("Turning the assistant on needs a key and a model.");
  });

  test("a working key is saved sealed, stamped with who set it, and never returned", async () => {
    const saved = await alice.put(settings(), {
      provider: "scripted",
      key: SCRIPTED_KEY,
      model: "scripted-quick",
      monthlyCapTokens: 500_000,
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body).toMatchObject({
      provider: "scripted",
      model: "scripted-quick",
      enabled: false,
      monthlyCapTokens: 500_000,
      keySet: true,
      keySetBy: "alice@assistant.example",
      lastCheck: { result: "ok", words: "The key works. It can use 2 models." },
    });
    expect(Date.parse(saved.body.keySetAt)).toBeGreaterThan(Date.now() - 60_000);
    expect(JSON.stringify(saved.body)).not.toContain(SCRIPTED_KEY);
    const read = await alice.get(settings());
    expect(JSON.stringify(read.body)).not.toContain(SCRIPTED_KEY);
    expect(read.body.keySet).toBe(true);

    const row = await t.db
      .selectFrom("tenant_assistant")
      .selectAll()
      .where("tenant_id", "=", tenant)
      .executeTakeFirstOrThrow();
    expect(row.credential?.toString("latin1")).not.toContain(SCRIPTED_KEY);
    expect(row.credential_set_by_type).toBe("member");
    expect(row.credential_set_by_id).toBe(people.alice?.id);
    expect(await openAssistantKey(t.kernel, t.db, tenant, row.credential as Buffer)).toBe(
      SCRIPTED_KEY,
    );
    // Sealed under this tenant's key and name: it does not open as another tenant's.
    await expect(
      openAssistantKey(t.kernel, t.db, other, row.credential as Buffer),
    ).rejects.toThrow();
    const otherSealed = await sealAssistantKey(t.kernel, t.db, other, SCRIPTED_KEY);
    await expect(openAssistantKey(t.kernel, t.db, tenant, otherSealed)).rejects.toThrow();
  });

  test("set up and off, then on: each state is said", async () => {
    const user = people.ursula?.client as Client;
    expect(await stateOf(user)).toEqual({ state: "off", offBy: "tenant" });
    const on = await alice.put(settings(), { enabled: true });
    expect(on.status, JSON.stringify(on.body)).toBe(200);
    expect(await stateOf(user)).toEqual({ state: "ready", auto: true });
    // The tenant admin holds the settings, and still not the assistant.
    expect(await stateOf(alice)).toEqual({ state: "no_permission" });
  });

  test("taking the model away while it is on is refused", async () => {
    const refused = await alice.put(settings(), { model: null });
    expect(refused.status).toBe(400);
    expect(refused.body.detail).toBe(
      "The assistant is on, so it needs a model. Send one, or turn it off.",
    );
  });

  test("how hard it thinks is Standard until a tenant admin changes it, and the change is audited (#375)", async () => {
    expect((await alice.get(settings())).body.thinking).toBe("standard");
    const changed = await alice.put(settings(), { thinking: "thorough" });
    expect(changed.status, JSON.stringify(changed.body)).toBe(200);
    expect(changed.body.thinking).toBe("thorough");
    const wrong = await alice.put(settings(), { thinking: "maximum" });
    expect(wrong.status).toBe(400);
    const vic = people.vic?.client as Client;
    expect((await vic.put(settings(), { thinking: "light" })).status).toBe(403);
    expect((await alice.put(settings(), { thinking: "standard" })).body.thinking).toBe("standard");
    const entries = (await alice.get(`/tenants/${tenant}/audit?area=assistant&limit=100`)).body
      .items as Any[];
    expect(entries.filter((one) => one.details?.thinking).map((one) => one.details)).toEqual([
      { thinking: "standard", key: "kept" },
      { thinking: "thorough", key: "kept" },
    ]);
  });

  test("checking the saved key keeps what was found; checking a sent one keeps nothing", async () => {
    const saved = await alice.post(`${settings()}/check`, { provider: "scripted" });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body).toEqual({
      result: "ok",
      words: "The key works. It can use 2 models.",
      models: [
        { id: "scripted-quick", name: "Scripted, quick", suggested: true },
        { id: "scripted-thorough", name: "Scripted, thorough", suggested: false },
      ],
    });
    const before = (await alice.get(settings())).body.lastCheck;
    const sent = await alice.post(`${settings()}/check`, { provider: "scripted", key: MARKER });
    expect(sent.status).toBe(200);
    expect(sent.body).toEqual({
      result: "refused",
      words: `The scripted provider takes only the key ${SCRIPTED_KEY}.`,
      models: [],
    });
    expect((await alice.get(settings())).body.lastCheck).toEqual(before);
  });

  test("the models are those that chat, the suggested first, and the one chosen stays listed (#355)", async () => {
    const was = (await alice.get(settings())).body.model;
    // The scripted list has `scripted-voice`, which cannot chat: it is not offered…
    const listed = await alice.post(`${settings()}/check`, { provider: "scripted" });
    expect(listed.body.models.map((one: { id: string }) => one.id)).toEqual([
      "scripted-quick",
      "scripted-thorough",
    ]);
    // …unless it is the model the tenant chose, so it is never shown as one the key lost.
    expect((await alice.put(settings(), { model: "scripted-voice" })).status).toBe(200);
    const kept = await alice.post(`${settings()}/check`, { provider: "scripted" });
    expect(kept.body).toMatchObject({
      result: "ok",
      words: "The key works. It can use 3 models.",
      models: [
        { id: "scripted-quick", suggested: true },
        { id: "scripted-thorough" },
        { id: "scripted-voice", name: "Scripted, voice", suggested: false },
      ],
    });
    expect((await alice.put(settings(), { model: was })).status).toBe(200);
  });

  test("changing the provider without a key is refused: a key is never sent to another provider", async () => {
    PROVIDER_ADAPTERS.openai = standIn("openai", "sk-openai-ok");
    PROVIDER_ADAPTERS.gemini = () => ({
      ...standIn("gemini", "never")(),
      checkKey: () => Promise.reject(new TypeError("fetch failed")),
    });
    try {
      const refused = await alice.put(settings(), { provider: "openai" });
      expect(refused.status).toBe(400);
      expect(refused.body.detail).toBe(
        "A key for OpenAI is needed: a key is never sent to another provider.",
      );
      // A provider that does not answer: the key could not be checked, so nothing is saved.
      const down = await alice.put(settings(), { provider: "gemini", key: "AIza-whatever" });
      expect(down.status, JSON.stringify(down.body)).toBe(502);
      expect(down.body.code).toBe("assistant_provider_unreachable");
      expect((await alice.get(settings())).body.provider).toBe("scripted");
      // With its own key it moves, and the model of the other provider does not come along.
      const moved = await alice.put(settings(), {
        provider: "openai",
        key: "sk-openai-ok",
        model: "sol",
      });
      expect(moved.status, JSON.stringify(moved.body)).toBe(200);
      expect(moved.body).toMatchObject({ provider: "openai", model: "sol", keySet: true });
      expect(await stateOf(people.ursula?.client as Client)).toEqual({
        state: "ready",
        auto: true,
      });
      const back = await alice.put(settings(), {
        provider: "scripted",
        key: SCRIPTED_KEY,
        model: "scripted-quick",
      });
      expect(back.status, JSON.stringify(back.body)).toBe(200);
    } finally {
      restoreAdapters();
    }
  });

  test("the operator turns it off for the tenant; the tenant admin cannot undo it", async () => {
    const user = people.ursula?.client as Client;
    const byAdmin = await alice.patch(`/tenants/${tenant}`, { assistantBlocked: false });
    expect(byAdmin.status).toBe(403);
    expect(byAdmin.body.detail).toBe("Only an operator of this instance can change this.");

    const blocked = await t.admin.patch(`/tenants/${tenant}`, { assistantBlocked: true });
    expect(blocked.status, JSON.stringify(blocked.body)).toBe(200);
    expect(blocked.body.assistantBlocked).toBe(true);
    expect(await stateOf(user)).toEqual({ state: "off", offBy: "operator" });
    expect((await alice.get(settings())).body.blockedByOperator).toBe(true);
    // The tenant's own switch does not undo it.
    expect((await alice.put(settings(), { enabled: true })).status).toBe(200);
    expect(await stateOf(user)).toEqual({ state: "off", offBy: "operator" });

    const entry = (await alice.get(`/tenants/${tenant}/audit?action=tenant.updated`)).body.items[0];
    expect(entry?.details).toMatchObject({ assistantBlocked: true });

    expect((await t.admin.patch(`/tenants/${tenant}`, { assistantBlocked: false })).status).toBe(
      200,
    );
    expect(await stateOf(user)).toEqual({ state: "ready", auto: true });
  });

  test("ASSISTANT_OFF turns it off for every tenant, whatever their settings say", async () => {
    const user = people.ursula?.client as Client;
    t.kernel.config.limits.assistantOff = true;
    try {
      expect(await stateOf(user)).toEqual({ state: "off", offBy: "instance" });
      expect((await alice.get(settings())).body.offByInstance).toBe(true);
      expect((await t.admin.get(`/tenants/${tenant}`)).body.assistantOffByInstance).toBe(true);
    } finally {
      t.kernel.config.limits.assistantOff = false;
    }
    expect(await stateOf(user)).toEqual({ state: "ready", auto: true });
  });

  test("clearing the key turns the assistant off", async () => {
    const cleared = await alice.put(settings(), { key: null });
    expect(cleared.status, JSON.stringify(cleared.body)).toBe(200);
    expect(cleared.body).toMatchObject({
      keySet: false,
      keySetAt: null,
      keySetBy: null,
      enabled: false,
      lastCheck: null,
    });
    expect(await stateOf(people.ursula?.client as Client)).toEqual({ state: "not_set_up" });
    // Put back for what follows.
    const again = await alice.put(settings(), { key: SCRIPTED_KEY, enabled: true });
    expect(again.status, JSON.stringify(again.body)).toBe(200);
  });

  test("the scripted provider is not offered on an instance not set up for tests", async () => {
    const saved = t.kernel.config.assistantScriptsDir;
    t.kernel.config.assistantScriptsDir = undefined;
    noRealProviders();
    try {
      const refused = await alice.put(settings(), { provider: "scripted", key: SCRIPTED_KEY });
      expect(refused.status).toBe(400);
      expect(refused.body.detail).toBe('There is no provider "scripted".');
      expect((await alice.get(settings())).body.providers).toEqual([]);
      // A tenant left on it is as good as not set up.
      expect(await stateOf(people.ursula?.client as Client)).toEqual({ state: "not_set_up" });
    } finally {
      t.kernel.config.assistantScriptsDir = saved;
      restoreAdapters();
    }
  });
});

describe("the audit and the key", () => {
  test("changes and checks are in the audit log, by the area Assistant, with what changed and no key", async () => {
    const changed = (await alice.get(`/tenants/${tenant}/audit?area=assistant&limit=100`)).body
      .items as Any[];
    const actions = new Set(changed.map((one) => one.action));
    expect(actions).toEqual(new Set(["assistant.settings_changed", "assistant.key_checked"]));
    const first = changed.filter((one) => one.action === "assistant.settings_changed").at(-1);
    expect(first.details).toEqual({
      provider: "scripted",
      model: "scripted-quick",
      monthlyCapTokens: 500_000,
      key: "set",
    });
    const cleared = changed.find(
      (one) => one.action === "assistant.settings_changed" && one.details.key === "cleared",
    );
    expect(cleared.details).toEqual({ enabled: false, key: "cleared" });
    const checkedEntry = changed.find(
      (one) => one.action === "assistant.key_checked" && one.details.result === "refused",
    );
    expect(checkedEntry.details).toEqual({ provider: "scripted", result: "refused", key: "sent" });
    const text = JSON.stringify(changed);
    expect(text).not.toContain(SCRIPTED_KEY);
    expect(text).not.toContain(MARKER);
  });

  test("the key is in no response, audit entry or line written out, whatever the path", async () => {
    const written: string[] = [];
    const out = process.stdout.write.bind(process.stdout);
    const err = process.stderr.write.bind(process.stderr);
    process.stdout.write = ((chunk: unknown, ...rest: unknown[]) => {
      written.push(String(chunk));
      return out(chunk as string, ...(rest as []));
    }) as typeof process.stdout.write;
    process.stderr.write = ((chunk: unknown, ...rest: unknown[]) => {
      written.push(String(chunk));
      return err(chunk as string, ...(rest as []));
    }) as typeof process.stderr.write;
    const answers: unknown[] = [];
    try {
      answers.push((await alice.put(settings(), { key: MARKER })).body);
      answers.push(
        (await alice.post(`${settings()}/check`, { provider: "scripted", key: MARKER })).body,
      );
      PROVIDER_ADAPTERS.openai = standIn("openai", "sk-openai-ok");
      answers.push((await alice.put(settings(), { provider: "openai", key: MARKER })).body);
      restoreAdapters();
      answers.push((await alice.get(settings())).body);
    } finally {
      restoreAdapters();
      process.stdout.write = out;
      process.stderr.write = err;
    }
    const audit = await t.db.selectFrom("audit_entry").select("details").execute();
    for (const [where, text] of [
      ["responses", JSON.stringify(answers)],
      ["audit", JSON.stringify(audit)],
      ["output", written.join("")],
    ] as const) {
      expect(text.includes(MARKER), where).toBe(false);
    }
    // The saved key is in neither. (The scripted provider's own refusal names the one key it
    // takes, so a response may say it: that is the test stand-in's words, not a saved key.)
    for (const text of [JSON.stringify(audit), written.join("")]) {
      expect(text.includes(SCRIPTED_KEY)).toBe(false);
    }
  });

  test("every changing route of the assistant was called and left an audit entry", () => {
    // A person's own conversations are not audited, as saved views are not (#261).
    expect(
      t.unexercised(
        (route) => route.includes("/assistant") && !route.includes("/assistant/conversations"),
      ),
    ).toEqual([]);
    expect(t.unaudited).toEqual([]);
  });
});
