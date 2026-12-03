import { newId } from "@volvel/db";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  appendMessage,
  PERSON_TEXT_MAX,
  TOOL_RESULT_MAX_BYTES,
  thisMonth,
  titleFrom,
} from "./kernel/conversations.js";
import { PREFERENCE_ROUTES } from "./kernel/http.js";
import { type Client, startTestApp, type TestApp } from "./testing.js";

/**
 * A person's conversations with the assistant (#261, decision 0010): each exists only for the
 * person who had it, tenant admins included; they go when the person leaves; and what they cost
 * is counted for the tenant admin.
 */

const PASSWORD = "a-good-long-password";

// biome-ignore lint/suspicious/noExplicitAny: bodies are inspected freely
type Any = any;

let t: TestApp;
let roles: Record<string, string>;
let tenant: string;
let other: string;
let dev: string;
let alice: Client; // tenant admin, without the assistant
const people: Record<string, { id: string; client: Client }> = {};

const conversations = (tenantId = tenant) => `/tenants/${tenantId}/assistant/conversations`;

async function person(
  name: string,
  roleNames: string[],
  tenantId = tenant,
  admin: Client = alice,
): Promise<{ id: string; client: Client }> {
  const made = await admin.post(`/tenants/${tenantId}/members`, {
    email: `${name}@chats.example`,
    name,
    password: PASSWORD,
  });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  for (const roleName of roleNames) {
    const bound = await admin.post(`/tenants/${tenantId}/bindings`, {
      principalType: "member",
      principalId: made.body.id,
      roleId: roles[roleName],
    });
    expect(bound.status, JSON.stringify(bound.body)).toBe(201);
  }
  const who = {
    id: made.body.id as string,
    client: await t.signIn(`${name}@chats.example`, PASSWORD),
  };
  people[name] = who;
  return who;
}

async function adminOf(tenantId: string, name: string) {
  const grant = await t.admin.post(`/tenants/${tenantId}/access-grants`, {
    reason: "Setup",
    roleId: roles.tenant_admin,
  });
  const made = await t.admin.post(`/tenants/${tenantId}/members`, {
    email: `${name}@chats.example`,
    name,
    password: PASSWORD,
  });
  await t.admin.post(`/tenants/${tenantId}/bindings`, {
    principalType: "member",
    principalId: made.body.id,
    roleId: roles.tenant_admin,
  });
  await t.admin.delete(`/tenants/${tenantId}/access-grants/${grant.body.id}`);
  const who = {
    id: made.body.id as string,
    client: await t.signIn(`${name}@chats.example`, PASSWORD),
  };
  people[name] = who;
  return who;
}

/** A person's message and the assistant's reply, as the loop (#262) keeps them. */
async function exchange(
  conversationId: string,
  tenantId: string,
  said: string,
  usage: { input: number; output: number; cached?: number },
) {
  await appendMessage(t.db, {
    conversationId,
    tenantId,
    role: "user",
    parts: [{ type: "text", text: said }],
    context: { workspace: "dev", screen: "flows" },
  });
  await appendMessage(t.db, {
    conversationId,
    tenantId,
    role: "assistant",
    parts: [{ type: "text", text: `You said: ${said}` }],
    provider: "scripted",
    model: "scripted-quick",
    usage,
    stop: "end",
  });
}

beforeAll(async () => {
  t = await startTestApp();
  roles = Object.fromEntries(
    (
      await t.db.selectFrom("role").select(["id", "name"]).where("builtin", "=", true).execute()
    ).map((row) => [row.name, row.id]),
  );
  tenant = (await t.admin.post("/tenants", { slug: "chats", name: "Chats" })).body.id;
  other = (await t.admin.post("/tenants", { slug: "elsewhere", name: "Elsewhere" })).body.id;
  alice = (await adminOf(tenant, "alice")).client;
  await adminOf(other, "olga");
  dev = (
    await alice.post(`/tenants/${tenant}/workspaces`, { slug: "dev", name: "Dev", type: "dev" })
  ).body.id;
  await person("uma", ["assistant_user"]);
  await person("vic", ["assistant_user"]);
  await person("nell", ["viewer"]); // *:read gives no assistant
}, 60_000);

afterAll(async () => {
  await t?.stop();
});

describe("a person's own conversations", () => {
  test("a member with assistant_user makes one, lists it, renames it, reads it and deletes it", async () => {
    const uma = people.uma?.client as Client;
    const made = await uma.post(conversations(), { workspaceId: dev });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    expect(made.body).toMatchObject({
      title: null,
      workspace: { id: dev, slug: "dev", name: "Dev" },
      tokens: { input: 0, output: 0, cached: null },
    });
    const id = made.body.id as string;

    // The first line of the first message names it; titling never asks the provider.
    await exchange(id, tenant, "\n  Which flows failed last night?\nAnd why?", {
      input: 120,
      output: 30,
    });
    const listed = await uma.get(conversations());
    expect(listed.status).toBe(200);
    expect(listed.body.items.map((one: Any) => one.id)).toEqual([id]);
    expect(listed.body.items[0]).toMatchObject({
      title: "Which flows failed last night?",
      tokens: { input: 120, output: 30, cached: null },
    });

    const renamed = await uma.patch(`${conversations()}/${id}`, { title: "  Night failures " });
    expect(renamed.status, JSON.stringify(renamed.body)).toBe(200);
    expect(renamed.body.title).toBe("Night failures");
    expect((await uma.patch(`${conversations()}/${id}`, { title: "   " })).status).toBe(400);
    expect((await uma.patch(`${conversations()}/${id}`, { title: "x".repeat(81) })).status).toBe(
      400,
    );

    const read = await uma.get(`${conversations()}/${id}`);
    expect(read.status).toBe(200);
    expect(read.body.title).toBe("Night failures");
    expect(read.body.messages.map((one: Any) => [one.seq, one.role, one.stop])).toEqual([
      [1, "user", null],
      [2, "assistant", "end"],
    ]);
    expect(read.body.messages[0]).toMatchObject({
      parts: [{ type: "text", text: "\n  Which flows failed last night?\nAnd why?" }],
      context: { workspace: "dev", screen: "flows" },
      tokens: null,
    });
    expect(read.body.messages[1]).toMatchObject({
      provider: "scripted",
      model: "scripted-quick",
      tokens: { input: 120, output: 30, cached: null },
    });

    expect((await uma.delete(`${conversations()}/${id}`)).status).toBe(204);
    const after = await uma.get(`${conversations()}/${id}`);
    expect(after.status).toBe(404);
    expect(after.body.detail).toBe("This conversation was deleted or is not yours.");
    expect((await uma.get(conversations())).body.items).toEqual([]);
    expect(
      await t.db
        .selectFrom("assistant_message")
        .select("id")
        .where("conversation_id", "=", id)
        .execute(),
    ).toEqual([]);
  });

  test("another member with the same role gets 404 for each of them, and does not see them listed", async () => {
    const uma = people.uma?.client as Client;
    const vic = people.vic?.client as Client;
    const made = await uma.post(conversations(), { title: "Uma's own" });
    expect(made.status).toBe(201);
    const id = made.body.id as string;
    for (const answer of [
      await vic.get(`${conversations()}/${id}`),
      await vic.patch(`${conversations()}/${id}`, { title: "Mine now" }),
      await vic.delete(`${conversations()}/${id}`),
    ]) {
      expect(answer.status).toBe(404);
      expect(answer.body.detail).toBe("This conversation was deleted or is not yours.");
    }
    expect((await vic.get(conversations())).body.items).toEqual([]);
    expect((await uma.get(`${conversations()}/${id}`)).body.title).toBe("Uma's own");
    await uma.delete(`${conversations()}/${id}`);
  });

  test("the list is newest first, a page at a time", async () => {
    const uma = people.uma?.client as Client;
    const ids: string[] = [];
    for (const title of ["one", "two", "three"]) {
      ids.push((await uma.post(conversations(), { title })).body.id);
    }
    // The oldest gets a message now, so it is the newest.
    await exchange(ids[0] as string, tenant, "again", { input: 1, output: 1 });
    const first = await uma.get(`${conversations()}?limit=2`);
    expect(first.body.items.map((one: Any) => one.title)).toEqual(["one", "three"]);
    expect(first.body.nextCursor).toBeTruthy();
    // The tenant's retention, for the list's foot.
    expect(first.body.keptDays).toBe(90);
    const second = await uma.get(`${conversations()}?limit=2&cursor=${first.body.nextCursor}`);
    expect(second.body.items.map((one: Any) => one.title)).toEqual(["two"]);
    expect(second.body.nextCursor).toBeNull();
    expect((await uma.get(`${conversations()}?cursor=bm9wZQ`)).status).toBe(400);
    expect((await uma.delete(conversations())).body).toEqual({ deleted: 3 });
  });

  test("a workspace of another tenant, or none, is refused; a deleted workspace leaves the conversation", async () => {
    const uma = people.uma?.client as Client;
    const elsewhere = (
      await people.olga?.client.post(`/tenants/${other}/workspaces`, {
        slug: "far",
        name: "Far",
        type: "dev",
      })
    )?.body.id as string;
    expect((await uma.post(conversations(), { workspaceId: elsewhere })).status).toBe(404);
    expect((await uma.post(conversations(), { workspaceId: newId() })).status).toBe(404);

    const scratch = (
      await alice.post(`/tenants/${tenant}/workspaces`, {
        slug: "scratch",
        name: "Scratch",
        type: "dev",
      })
    ).body.id as string;
    const made = await uma.post(conversations(), { workspaceId: scratch, title: "In scratch" });
    expect(made.body.workspace.id).toBe(scratch);
    const gone = await alice.delete(`/tenants/${tenant}/workspaces/${scratch}?confirm=scratch`);
    expect(gone.status, JSON.stringify(gone.body)).toBeLessThan(300);
    const after = await uma.get(`${conversations()}/${made.body.id}`);
    expect(after.status).toBe(200);
    expect(after.body.workspace).toBeNull();
    await uma.delete(`${conversations()}/${made.body.id}`);
  });
});

describe("who may", () => {
  test("a member without the permission is refused naming assistant:read, and so is a tenant admin", async () => {
    for (const client of [people.nell?.client as Client, alice]) {
      const listed = await client.get(conversations());
      expect(listed.status).toBe(403);
      expect(listed.body.detail).toBe("This needs the assistant:read permission.");
      const made = await client.post(conversations(), {});
      expect(made.status).toBe(403);
      expect(made.body.detail).toBe("This needs the assistant:write permission.");
    }
  });

  test("assistant:read alone reads, renames and deletes, but does not start one", async () => {
    const reader = (
      await alice.post(`/tenants/${tenant}/roles`, {
        name: "chat_reader",
        permissions: ["assistant:read"],
      })
    ).body.id as string;
    roles.chat_reader = reader;
    const rhea = await person("rhea", ["chat_reader"]);
    const made = await rhea.client.post(conversations(), {});
    expect(made.status).toBe(403);
    expect(made.body.detail).toBe("This needs the assistant:write permission.");
    // One kept from before the role changed.
    const id = newId();
    await t.db
      .insertInto("assistant_conversation")
      .values({ id, tenant_id: tenant, member_id: rhea.id, title: "Earlier" })
      .execute();
    expect((await rhea.client.get(conversations())).body.items).toHaveLength(1);
    expect((await rhea.client.patch(`${conversations()}/${id}`, { title: "Later" })).status).toBe(
      200,
    );
    expect((await rhea.client.delete(`${conversations()}/${id}`)).status).toBe(204);
  });

  test("a service account's key is refused on every conversation route, even bound to assistant_user", async () => {
    const account = await alice.post(`/tenants/${tenant}/service-accounts`, { name: "Robot" });
    expect(account.status, JSON.stringify(account.body)).toBe(201);
    const bound = await alice.post(`/tenants/${tenant}/bindings`, {
      principalType: "service_account",
      principalId: account.body.id,
      roleId: roles.assistant_user,
    });
    expect(bound.status, JSON.stringify(bound.body)).toBe(201);
    const key = await alice.post(
      `/tenants/${tenant}/service-accounts/${account.body.id}/api-keys`,
      { name: "robot" },
    );
    expect(key.status, JSON.stringify(key.body)).toBe(201);
    const robot = t.withKey(key.body.token);
    const id = newId();
    for (const [answer, permission] of [
      [await robot.get(conversations()), "assistant:read"],
      [await robot.post(conversations(), {}), "assistant:write"],
      [await robot.get(`${conversations()}/${id}`), "assistant:read"],
      [await robot.patch(`${conversations()}/${id}`, { title: "x" }), "assistant:read"],
      [await robot.delete(`${conversations()}/${id}`), "assistant:read"],
      [await robot.delete(conversations()), "assistant:read"],
    ] as const) {
      expect(answer.status).toBe(403);
      expect(answer.body.detail).toBe(`This needs the ${permission} permission.`);
    }
  });

  test("making, renaming and deleting are not audited, as saved views are not", async () => {
    const uma = people.uma?.client as Client;
    const made = await uma.post(conversations(), { title: "Quiet" });
    await uma.patch(`${conversations()}/${made.body.id}`, { title: "Still quiet" });
    await uma.delete(`${conversations()}/${made.body.id}`);
    await uma.delete(conversations());
    const audited = await t.db
      .selectFrom("audit_entry")
      .select("action")
      .where("tenant_id", "=", tenant)
      .where("action", "like", "assistant%")
      .execute();
    expect(audited).toEqual([]);
    // Every write that left no entry was one of these, and each of them is a preference route.
    expect(t.unaudited.length).toBeGreaterThan(0);
    for (const call of t.unaudited) expect(call).toMatch(/\/assistant\/conversations/);
    for (const route of [
      "POST /api/v1/tenants/:t/assistant/conversations",
      "PATCH /api/v1/tenants/:t/assistant/conversations/:id",
      "DELETE /api/v1/tenants/:t/assistant/conversations/:id",
      "DELETE /api/v1/tenants/:t/assistant/conversations",
    ]) {
      expect(PREFERENCE_ROUTES.has(route), route).toBe(true);
    }
  });
});

describe("deleting all", () => {
  test("removes only the caller's conversations in this tenant", async () => {
    const uma = people.uma as { id: string; client: Client };
    const vic = people.vic?.client as Client;
    // Uma in the other tenant too, with the assistant there. (Added through the API, an account
    // nobody proved starts over, which is not what this is about.)
    await t.db
      .insertInto("tenant_member")
      .values({ tenant_id: other, member_id: uma.id })
      .execute();
    const bound = await people.olga?.client.post(`/tenants/${other}/bindings`, {
      principalType: "member",
      principalId: uma.id,
      roleId: roles.assistant_user,
    });
    expect(bound?.status, JSON.stringify(bound?.body)).toBe(201);
    const mine = [
      (await uma.client.post(conversations(), { title: "a" })).body.id,
      (await uma.client.post(conversations(), { title: "b" })).body.id,
    ];
    const vics = (await vic.post(conversations(), { title: "Vic's" })).body.id;
    const elsewhere = await uma.client.post(conversations(other), { title: "Elsewhere" });
    expect(elsewhere.status, JSON.stringify(elsewhere.body)).toBe(201);

    const removed = await uma.client.delete(conversations());
    expect(removed.status).toBe(200);
    expect(removed.body).toEqual({ deleted: 2 });
    for (const id of mine)
      expect((await uma.client.get(`${conversations()}/${id}`)).status).toBe(404);
    expect((await vic.get(`${conversations()}/${vics}`)).status).toBe(200);
    expect((await uma.client.get(`${conversations(other)}/${elsewhere.body.id}`)).status).toBe(200);
    // Nothing left is still a success.
    expect((await uma.client.delete(conversations())).body).toEqual({ deleted: 0 });
    await vic.delete(conversations());
  });
});

describe("what the browser is sent", () => {
  test("no provider-private part reaches it, while the stored row keeps it", async () => {
    const uma = people.uma?.client as Client;
    const id = (await uma.post(conversations(), {})).body.id as string;
    const SIGNATURE = "sig-EqQBCgIYAhIM-never-shown";
    await appendMessage(t.db, {
      conversationId: id,
      tenantId: tenant,
      role: "user",
      parts: [{ type: "text", text: "Find the order" }],
    });
    await appendMessage(t.db, {
      conversationId: id,
      tenantId: tenant,
      role: "assistant",
      parts: [
        {
          type: "reasoning",
          text: "The person wants an order; look it up.",
          meta: { anthropic: { signature: SIGNATURE } },
        },
        {
          type: "tool_call",
          id: "call-1",
          name: "rows_find",
          input: { table: "orders", id: 7 },
          meta: { anthropic: { cacheHint: SIGNATURE } },
        },
      ],
      provider: "anthropic",
      model: "claude",
      usage: { input: 50, output: 20, cached: 40 },
      stop: "tool",
    });
    await appendMessage(t.db, {
      conversationId: id,
      tenantId: tenant,
      role: "tool",
      parts: [
        {
          type: "tool_result",
          callId: "call-1",
          name: "rows_find",
          content: { id: 7 },
          isError: false,
        },
      ],
    });
    await appendMessage(t.db, {
      conversationId: id,
      tenantId: tenant,
      role: "assistant",
      parts: [{ type: "text", text: "Order 7.", meta: { anthropic: { citations: SIGNATURE } } }],
      provider: "anthropic",
      model: "claude",
      usage: { input: 80, output: 5 },
      stop: "end",
    });

    const read = await uma.get(`${conversations()}/${id}`);
    expect(read.status).toBe(200);
    const text = JSON.stringify(read.body);
    expect(text).not.toContain(SIGNATURE);
    expect(text).not.toContain("look it up");
    expect(text).not.toContain('"reasoning"');
    expect(text).not.toContain('"meta"');
    expect(read.body.messages[1]).toMatchObject({
      stop: "tool",
      parts: [
        { type: "tool_call", id: "call-1", name: "rows_find", input: { table: "orders", id: 7 } },
      ],
    });
    expect(read.body.messages[2].parts).toEqual([
      {
        type: "tool_result",
        callId: "call-1",
        name: "rows_find",
        content: { id: 7 },
        isError: false,
      },
    ]);

    const stored = await t.db
      .selectFrom("assistant_message")
      .select(["parts", "cached_tokens"])
      .where("conversation_id", "=", id)
      .where("seq", "=", 2)
      .executeTakeFirstOrThrow();
    expect(JSON.stringify(stored.parts)).toContain(SIGNATURE);
    expect(stored.parts[0]).toMatchObject({
      type: "reasoning",
      meta: { anthropic: { signature: SIGNATURE } },
    });
    expect(stored.cached_tokens).toBe(40);
    await uma.delete(`${conversations()}/${id}`);
  });

  test("a person's message holds at most 20,000 characters, and a long tool result is cut with a note", async () => {
    const uma = people.uma?.client as Client;
    const id = (await uma.post(conversations(), { title: "Bounds" })).body.id as string;
    await expect(
      appendMessage(t.db, {
        conversationId: id,
        tenantId: tenant,
        role: "user",
        parts: [{ type: "text", text: "x".repeat(PERSON_TEXT_MAX + 1) }],
      }),
    ).rejects.toThrow("at most 20,000 characters");
    await appendMessage(t.db, {
      conversationId: id,
      tenantId: tenant,
      role: "user",
      parts: [{ type: "text", text: "x".repeat(PERSON_TEXT_MAX) }],
    });
    await appendMessage(t.db, {
      conversationId: id,
      tenantId: tenant,
      role: "tool",
      parts: [
        {
          type: "tool_result",
          callId: "c",
          name: "rows_list",
          content: { rows: "y".repeat(TOOL_RESULT_MAX_BYTES * 2) },
          isError: false,
        },
      ],
    });
    const read = await uma.get(`${conversations()}/${id}`);
    const result = read.body.messages[1].parts[0].content;
    expect(result.cut).toBe(true);
    expect(result.note).toBe("This result was 200 KB, so only its first 99 KB were kept.");
    expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThan(TOOL_RESULT_MAX_BYTES + 200);
    // The title stays the one given.
    expect(read.body.title).toBe("Bounds");
    await uma.delete(`${conversations()}/${id}`);
  });

  test("a title is the first line, cut to 80 characters", () => {
    expect(titleFrom("  \n  Hello   there \nmore")).toBe("Hello there");
    expect(titleFrom("   ")).toBeNull();
    const long = titleFrom("a".repeat(200)) as string;
    expect([...long]).toHaveLength(80);
    expect(long.endsWith("…")).toBe(true);
  });
});

describe("when a person leaves", () => {
  test("removing a member from the tenant removes their conversations in it, and only those", async () => {
    const wes = await person("wes", ["assistant_user"]);
    const vic = people.vic?.client as Client;
    const wesOwn = (await wes.client.post(conversations(), { title: "Wes" })).body.id as string;
    await exchange(wesOwn, tenant, "hello", { input: 3, output: 4 });
    const vicOwn = (await vic.post(conversations(), { title: "Vic" })).body.id as string;
    // Wes in the other tenant too.
    await t.db
      .insertInto("tenant_member")
      .values({ tenant_id: other, member_id: wes.id })
      .execute();
    const theirs = newId();
    await t.db
      .insertInto("assistant_conversation")
      .values({ id: theirs, tenant_id: other, member_id: wes.id, title: "Elsewhere" })
      .execute();

    const removed = await alice.delete(`/tenants/${tenant}/members/${wes.id}`);
    expect(removed.status, JSON.stringify(removed.body)).toBe(204);
    const left = (
      await t.db
        .selectFrom("assistant_conversation")
        .select("id")
        .where("id", "in", [wesOwn, vicOwn, theirs])
        .execute()
    ).map((row) => row.id);
    expect(left.sort()).toEqual([vicOwn, theirs].sort());
    expect(
      await t.db
        .selectFrom("assistant_message")
        .select("id")
        .where("conversation_id", "=", wesOwn)
        .execute(),
    ).toEqual([]);
    await vic.delete(conversations());
  });
});

describe("usage", () => {
  test("three messages' tokens add up on the conversation and in the month's usage, per person and in total, and deleting one keeps them", async () => {
    const uma = people.uma as { id: string; client: Client };
    const vic = people.vic as { id: string; client: Client };
    // What the tests above used, counted from nothing here.
    await t.db.deleteFrom("assistant_usage").where("tenant_id", "=", tenant).execute();
    const one = (await uma.client.post(conversations(), {})).body.id as string;
    await exchange(one, tenant, "first", { input: 100, output: 10 });
    // Only the second step reported a cached figure (#463): the first counts as none, not 0.
    await exchange(one, tenant, "second", { input: 200, output: 20, cached: 150 });
    const two = (await vic.client.post(conversations(), {})).body.id as string;
    await exchange(two, tenant, "third", { input: 1000, output: 1 });
    // Another tenant's do not count here.
    const elsewhere = (await uma.client.post(conversations(other), {})).body.id as string;
    await exchange(elsewhere, other, "not here", { input: 9999, output: 9999 });

    const read = (await uma.client.get(`${conversations()}/${one}`)).body;
    expect(read.tokens).toEqual({ input: 300, output: 30, cached: 150 });
    expect(read.messages.map((one: Any) => one.tokens)).toEqual([
      null,
      { input: 100, output: 10, cached: null },
      null,
      { input: 200, output: 20, cached: 150 },
    ]);
    // A provider that never reported one: none, not 0.
    expect((await vic.client.get(`${conversations()}/${two}`)).body.tokens).toEqual({
      input: 1000,
      output: 1,
      cached: null,
    });

    // A tenant admin reads it with assistant_settings:read; a person using the assistant does not.
    const usage = await alice.get(`/tenants/${tenant}/assistant/usage?month=${thisMonth()}`);
    expect(usage.status, JSON.stringify(usage.body)).toBe(200);
    // The conversations still kept that were started this month: the tests above made some too.
    const kept = await t.db
      .selectFrom("assistant_conversation")
      .select((eb) => eb.fn.countAll<string>().as("n"))
      .where("tenant_id", "=", tenant)
      .executeTakeFirstOrThrow();
    expect(usage.body).toEqual({
      month: thisMonth(),
      total: { input: 1300, output: 31, cached: 150 },
      // Written here with no thinking setting, so under none of them.
      thinking: {},
      conversations: Number(kept.n),
      people: [
        {
          memberId: vic.id,
          name: "vic",
          email: "vic@chats.example",
          input: 1000,
          output: 1,
          cached: null,
        },
        {
          memberId: uma.id,
          name: "uma",
          email: "uma@chats.example",
          input: 300,
          output: 30,
          cached: 150,
        },
      ],
    });
    expect((await alice.get(`/tenants/${tenant}/assistant/usage`)).body.total).toEqual({
      input: 1300,
      output: 31,
      cached: 150,
    });
    const forbidden = await uma.client.get(`/tenants/${tenant}/assistant/usage`);
    expect(forbidden.status).toBe(403);
    expect(forbidden.body.detail).toBe("This needs the assistant_settings:read permission.");

    // Another month has none.
    const last = await alice.get(`/tenants/${tenant}/assistant/usage?month=2020-01`);
    expect(last.body).toEqual({
      month: "2020-01",
      total: { input: 0, output: 0, cached: null },
      thinking: {},
      conversations: 0,
      people: [],
    });
    expect((await alice.get(`/tenants/${tenant}/assistant/usage?month=2020-13`)).status).toBe(400);

    // Deleting a conversation does not lower the month's usage, so the cap cannot be dodged.
    expect((await uma.client.delete(`${conversations()}/${one}`)).status).toBe(204);
    const after = (await alice.get(`/tenants/${tenant}/assistant/usage`)).body;
    expect(after.total).toEqual({ input: 1300, output: 31, cached: 150 });
    // The conversation itself is no longer counted: only what is kept is.
    expect(after.conversations).toBe(Number(kept.n) - 1);
  });
});
