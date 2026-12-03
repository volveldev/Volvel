import { request as httpRequest, type IncomingMessage } from "node:http";
import {
  type AdapterOptions,
  type ProviderAdapter,
  SCRIPTED_KEY,
  type ScriptEvent,
  type ScriptTurn,
  scriptedAdapter,
} from "@volvel/assistant";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { PROVIDER_ADAPTERS } from "./kernel/assistant.js";
import { EXPIRY_MS, Presence } from "./kernel/presence.js";
import { StreamHub } from "./kernel/stream.js";
import { type Client, startTestApp, type TestApp } from "./testing.js";

/**
 * Who is in a draft (#276): the people with its editor open, and the assistant while it reads or
 * prepares a change. Held in memory, shared between replicas on the stream's channel, shown only
 * to whoever may read the draft, and never more than a name. A draft open in an editor makes the
 * assistant's change wait for Apply (#266's comment).
 */

// biome-ignore lint/suspicious/noExplicitAny: bodies are inspected freely
type Any = any;

const PASSWORD = "a-good-long-password";
const place = { tenantId: "t", workspaceId: "w", path: "inventory/reorder" };

describe("presence on one replica, and between two", () => {
  /** Two replicas on one channel, and a clock the test moves. */
  const pair = () => {
    let now = 1_000_000;
    const changed: string[] = [];
    const replicas: Presence[] = [];
    const make = (name: string) =>
      new Presence({
        announce: async (payload) => {
          for (const one of replicas) one.receive(payload);
        },
        changed: (at) => changed.push(`${name}:${at.path}`),
        now: () => now,
      });
    replicas.push(make("a"), make("b"));
    return {
      a: replicas[0] as Presence,
      b: replicas[1] as Presence,
      changed,
      later: (ms: number) => {
        now += ms;
      },
      stop: () => {
        for (const one of replicas) one.stop();
      },
    };
  };

  test("an editor opened through one replica is seen through the other, by name only", async () => {
    const { a, b, stop } = pair();
    await a.open(place, {
      session: "tab-maya-1",
      who: "member:maya",
      name: "Maya",
      state: "editing",
    });
    expect(b.list(place, { who: "member:devi", session: "tab-devi-1" })).toEqual([
      { key: expect.any(String), name: "Maya", state: "editing", assistant: false, you: false },
    ]);
    // The tab that asks is not in its own list; the same person in another tab is "you".
    expect(b.list(place, { who: "member:maya", session: "tab-maya-1" })).toEqual([]);
    expect(b.list(place, { who: "member:maya", session: "tab-maya-2" })[0]?.you).toBe(true);
    // The key says nothing of the session.
    expect(JSON.stringify(b.list(place, { who: "member:devi" }))).not.toContain("tab-maya");
    stop();
  });

  test("a heartbeat that changes nothing is not announced; a change is, once per replica", async () => {
    const { a, changed, stop } = pair();
    const tab = {
      session: "tab-maya-1",
      who: "member:maya",
      name: "Maya",
      state: "editing" as const,
    };
    await a.open(place, tab);
    expect(changed).toEqual(["a:inventory/reorder", "b:inventory/reorder"]);
    await a.open(place, tab);
    await a.open(place, tab);
    expect(changed).toHaveLength(2);
    await a.open(place, { ...tab, state: "viewing" });
    expect(changed).toHaveLength(4);
    stop();
  });

  test("closing is seen at once; one that stops saying so is dropped after the expiry", async () => {
    const { a, b, later, stop } = pair();
    await a.open(place, {
      session: "tab-maya-1",
      who: "member:maya",
      name: "Maya",
      state: "editing",
    });
    await b.open(place, {
      session: "tab-devi-1",
      who: "member:devi",
      name: "Devi",
      state: "editing",
    });
    await a.close(place, { session: "tab-maya-1", who: "member:maya" });
    expect(b.list(place, { who: "member:x" }).map((one) => one.name)).toEqual(["Devi"]);
    later(EXPIRY_MS + 1);
    expect(a.list(place, { who: "member:x" })).toEqual([]);
    expect(b.editors(place)).toEqual([]);
    stop();
  });

  test("nobody speaks for another's session", async () => {
    const { a, b, stop } = pair();
    await a.open(place, {
      session: "tab-maya-1",
      who: "member:maya",
      name: "Maya",
      state: "editing",
    });
    expect(
      await b.open(place, {
        session: "tab-maya-1",
        who: "member:eve",
        name: "Eve",
        state: "viewing",
      }),
    ).toBe(false);
    await b.close(place, { session: "tab-maya-1", who: "member:eve" });
    expect(a.list(place, { who: "member:x" }).map((one) => one.name)).toEqual(["Maya"]);
    stop();
  });

  test("the assistant reads, prepares, and is gone when its reply ends; it is in one draft at a time", async () => {
    const { a, b, stop } = pair();
    const chat = { conversationId: "c1", who: "member:devi", name: "Devi" };
    await a.assistant(place, chat, "reading");
    expect(b.list(place, { who: "member:maya" })).toEqual([
      { key: expect.any(String), name: "Devi", state: "reading", assistant: true, you: false },
    ]);
    expect(b.list(place, { who: "member:devi" })[0]?.you).toBe(true);
    await a.assistant(place, chat, "preparing");
    expect(b.list(place, { who: "member:maya" })[0]?.state).toBe("preparing");
    // The assistant is not an editor: it never makes a change wait.
    expect(b.editors(place)).toEqual([]);
    // A reply that ends with the change waiting for the person keeps it shown being prepared.
    await a.assistantDone("c1", { keepPreparing: true });
    expect(b.list(place, { who: "member:maya" })[0]?.state).toBe("preparing");
    const other = { ...place, path: "inventory/quote" };
    await a.assistant(other, chat, "reading");
    expect(b.list(place, { who: "member:maya" })).toEqual([]);
    await a.assistantDone("c1");
    expect(b.list(other, { who: "member:maya" })).toEqual([]);
    stop();
  });

  test("only an editor that may change the draft makes a change wait", async () => {
    const { a, stop } = pair();
    await a.open(place, { session: "tab-vic-1", who: "member:vic", name: "Vic", state: "viewing" });
    await a.open(place, {
      session: "tab-maya-1",
      who: "member:maya",
      name: "Maya",
      state: "editing",
    });
    expect(a.editors(place)).toEqual([{ name: "Maya", who: "member:maya" }]);
    expect(a.editors(place, "tab-maya-1")).toEqual([]);
    stop();
  });
});

describe("presence through the API", () => {
  let t: TestApp;
  let url: string;
  let tenant: string;
  let dev: string;
  let alice: Client;
  const people: Record<string, Client> = {};

  const turns: ScriptTurn[] = [];
  /** Who the assistant is shown as, in the flow, each time it asks its provider. */
  const seenAtCalls: Any[] = [];
  const standIn = (options: AdapterOptions): ProviderAdapter => ({
    ...scriptedAdapter({
      script: { turns },
      fetch: options.fetch,
      onCall: () => {
        seenAtCalls.push(
          t.kernel.stream.presence.list(
            { tenantId: tenant, workspaceId: dev, path: "inventory/reorder" },
            { who: "member:nobody" },
          ),
        );
      },
    }),
    id: "anthropic",
  });

  const ws = () => `/tenants/${tenant}/workspaces/${dev}`;
  const at = (path = "inventory/reorder") => `${ws()}/presence/${path}`;

  async function post(client: Client, path: string, body: unknown) {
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
      });
      req.on("error", reject);
      req.end(payload);
    });
    const events: { event: string; data: Any }[] = [];
    for (const block of text.split("\n\n")) {
      const event = block.match(/^event: (.*)$/m)?.[1];
      const data = block.match(/^data: (.*)$/m)?.[1];
      if (event && data) events.push({ event, data: JSON.parse(data) });
    }
    return { status: response?.statusCode, events, text };
  }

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
      name: "Alice Admin",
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
    const saved = await alice.put(`${ws()}/drafts/inventory/reorder`, {
      kind: "flow",
      schemaVersion: 1,
      body: {
        nodes: {
          by_hand: { type: "trigger", trigger: { type: "manual" } },
          place: { type: "set", values: { placed: "true" } },
        },
        edges: [{ from: "by_hand", to: "place" }],
      },
      create: true,
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);

    const role = async (name: string, permissions: string[]) =>
      (await alice.post(`/tenants/${tenant}/roles`, { name, permissions })).body.id as string;
    const builder = await role("builder", ["*:read", "resource:write"]);
    const reader = await role("reader", ["*:read"]);
    const runsOnly = await role("runs_only", ["run:read", "workspace:read"]);
    for (const [name, roleId] of [
      ["Maya Brooks", builder],
      ["Vic Reader", reader],
      ["Rhea Runs", runsOnly],
    ] as const) {
      const email = `${name.split(" ")[0]?.toLowerCase()}@fernhill.example`;
      const member = await alice.post(`/tenants/${tenant}/members`, {
        email,
        name,
        password: PASSWORD,
      });
      await alice.post(`/tenants/${tenant}/bindings`, {
        principalType: "member",
        principalId: member.body.id,
        roleId,
        workspaceId: dev,
      });
      people[name] = await t.signIn(email, PASSWORD);
    }
    await alice.put(`/tenants/${tenant}/assistant/settings`, {
      provider: "anthropic",
      key: SCRIPTED_KEY,
      model: "scripted-quick",
      enabled: true,
    });
  });

  afterAll(async () => {
    Reflect.deleteProperty(PROVIDER_ADAPTERS, "anthropic");
    await t?.stop();
  });

  const maya = () => people["Maya Brooks"] as Client;
  const vic = () => people["Vic Reader"] as Client;
  const rhea = () => people["Rhea Runs"] as Client;

  test("two members in one flow see each other, by name only, and the other is gone when one closes", async () => {
    const mine = await alice.put(at(), { session: "alice-tab-1", editing: true });
    expect(mine.status, JSON.stringify(mine.body)).toBe(200);
    expect(mine.body.people).toEqual([]);
    const hers = await maya().put(at(), { session: "maya-tab-1", editing: true });
    expect(hers.body.people).toEqual([
      {
        key: expect.any(String),
        name: "Alice Admin",
        state: "editing",
        assistant: false,
        you: false,
      },
    ]);
    const seen = await alice.get(`${at()}?session=alice-tab-1`);
    expect(seen.body.people.map((one: Any) => [one.name, one.state])).toEqual([
      ["Maya Brooks", "editing"],
    ]);
    expect(JSON.stringify(seen.body)).not.toMatch(/@fernhill|maya-tab|member:/);
    const closed = await maya().delete(`${at()}?session=maya-tab-1`);
    expect(closed.status).toBe(204);
    expect((await alice.get(`${at()}?session=alice-tab-1`)).body.people).toEqual([]);
  });

  test("someone who may only read the draft is shown as viewing, and never makes a change wait", async () => {
    const seen = await vic().put(at(), { session: "vic-tab-1", editing: true });
    expect(seen.status).toBe(200);
    const list = (await alice.get(`${at()}?session=alice-tab-1`)).body.people;
    expect(list.map((one: Any) => [one.name, one.state])).toEqual([["Vic Reader", "viewing"]]);
    expect(
      t.kernel.stream.presence.editors(
        { tenantId: tenant, workspaceId: dev, path: "inventory/reorder" },
        "alice-tab-1",
      ),
    ).toEqual([]);
    await vic().delete(`${at()}?session=vic-tab-1`);
  });

  test("a member who may not read the draft never learns it is open, and is sent no signal", async () => {
    await maya().put(at(), { session: "maya-tab-2", editing: true });
    const asked = await rhea().get(at());
    expect(asked.status).toBe(403);
    expect(JSON.stringify(asked.body)).not.toContain("Maya");
    expect((await rhea().put(at(), { session: "rhea-tab-1", editing: false })).status).toBe(403);
    // Their stream is open for runs, and carries nothing of the draft.
    const sent: Any[] = [];
    const hub = t.kernel.stream;
    const unsubscribe = await hub.subscribe({
      tenantId: tenant,
      may: new Map([[dev, { scripts: true, flows: false, drafts: false }]]),
      principal: "member:rhea-test",
      send: (event, data) => sent.push({ event, data }),
    });
    const readers: Any[] = [];
    const unsubscribeReader = await hub.subscribe({
      tenantId: tenant,
      may: new Map([[dev, { scripts: true, flows: true, drafts: true }]]),
      principal: "member:reader-test",
      send: (event, data) => readers.push({ event, data }),
    });
    await maya().delete(`${at()}?session=maya-tab-2`);
    expect(readers).toContainEqual({
      event: "presence",
      data: { k: "presence", w: dev, p: "inventory/reorder" },
    });
    expect(sent.filter((one) => one.event === "presence")).toEqual([]);
    if (unsubscribe) unsubscribe();
    if (unsubscribeReader) unsubscribeReader();
  });

  test("an editor opened through one replica is seen through another", async () => {
    const replica = new StreamHub(t.database, t.kernel.log);
    // A replica listens once it serves a stream.
    await replica.listenerPid();
    await maya().put(at(), { session: "maya-tab-3", editing: true });
    const where = { tenantId: tenant, workspaceId: dev, path: "inventory/reorder" };
    const deadline = Date.now() + 3000;
    while (
      replica.presence.list(where, { who: "member:x" }).length === 0 &&
      Date.now() < deadline
    ) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(replica.presence.list(where, { who: "member:x" }).map((one) => one.name)).toEqual([
      "Maya Brooks",
    ]);
    expect(replica.presence.editors(where).map((one) => one.name)).toEqual(["Maya Brooks"]);
    await maya().delete(`${at()}?session=maya-tab-3`);
    const gone = Date.now() + 3000;
    while (replica.presence.list(where, { who: "member:x" }).length > 0 && Date.now() < gone) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(replica.presence.list(where, { who: "member:x" })).toEqual([]);
    await replica.close();
  });

  test("the assistant is shown reading the flow, then preparing a change, then nothing; an open editor makes the change wait for Apply", async () => {
    const events = (...steps: ScriptEvent[][]) => steps;
    for (const step of events(
      [
        {
          type: "tool_call",
          id: "c_read",
          name: "read_resource",
          input: { path: "inventory/reorder" },
        },
      ],
      [
        {
          type: "tool_call",
          id: "c_draft",
          name: "draft_resource",
          input: {
            kind: "flow",
            path: "inventory/reorder",
            body: {
              nodes: {
                by_hand: { type: "trigger", trigger: { type: "manual" } },
                place: { type: "set", values: { placed: "2" } },
              },
              edges: [{ from: "by_hand", to: "place" }],
            },
          },
        },
      ],
      [{ type: "text", text: "Saved." }],
    )) {
      turns.push({ when: "contains", text: "place two", events: step });
    }
    const made = await alice.post(`/tenants/${tenant}/assistant/conversations`, {
      workspaceId: dev,
    });
    const conversation = made.body.id as string;
    seenAtCalls.length = 0;
    const said = vi.spyOn(t.kernel.stream.presence, "assistant");
    // Maya has the flow open while Alice asks.
    await maya().put(at(), { session: "maya-tab-4", editing: true });
    const asked = await post(
      alice,
      `/tenants/${tenant}/assistant/conversations/${conversation}/messages`,
      {
        text: "make reorder place two",
        context: { area: "build", workspaceId: dev },
      },
    );
    expect(asked.status, asked.text).toBe(200);
    const assistantAt = (list: Any[]) =>
      list.filter((one) => one.assistant).map((one) => one.state);
    // Before the first call it had read nothing; after reading, it is reading.
    expect(seenAtCalls.map(assistantAt)).toEqual([[], ["reading"]]);
    expect(said.mock.calls.map((call) => [call[0].path, call[2]])).toEqual([
      ["inventory/reorder", "reading"],
      ["inventory/reorder", "preparing"],
    ]);
    said.mockRestore();
    // Reading is over with the reply; the change it prepared waits for Alice, and is still shown
    // being prepared until she decides it.
    const list = (await maya().get(`${at()}?session=maya-tab-4`)).body.people;
    expect(list.filter((one: Any) => one.assistant)).toEqual([
      {
        key: expect.any(String),
        name: "Alice Admin",
        state: "preparing",
        assistant: true,
        you: false,
      },
    ]);
    const action = asked.events.find((one) => one.event === "action")?.data;
    expect(action?.diff?.path).toBe("inventory/reorder");

    // Do it waits: the flow is open in Maya's editor.
    const refused = await alice.post(
      `/tenants/${tenant}/assistant/conversations/${conversation}/actions/${action.id}`,
      { decision: "do" },
    );
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe("draft_open");
    expect(refused.body.detail).toMatch(
      /^Maya Brooks has this flow open, so the change is not saved behind them\./,
    );
    // In another tab of Alice's own, the words say so.
    await maya().delete(`${at()}?session=maya-tab-4`);
    await alice.put(at(), { session: "alice-tab-9", editing: true });
    const mine = await alice.post(
      `/tenants/${tenant}/assistant/conversations/${conversation}/actions/${action.id}`,
      { decision: "do" },
    );
    expect(mine.status).toBe(409);
    expect(mine.body.detail).toMatch(/^You have this flow open in another tab/);
    // Nothing was saved, and the change still waits.
    const status = await t.db
      .selectFrom("assistant_action")
      .select("status")
      .where("id", "=", action.id)
      .executeTakeFirstOrThrow();
    expect(status.status).toBe("pending");
    await alice.delete(`${at()}?session=alice-tab-9`);
    await alice.delete(`${at()}?session=alice-tab-1`);
    // Open nowhere: Do it saves, with the revision check.
    const done = await post(
      alice,
      `/tenants/${tenant}/assistant/conversations/${conversation}/actions/${action.id}`,
      { decision: "do" },
    );
    expect(done.status, done.text).toBe(200);
    const draft = await alice.get(`${ws()}/drafts/inventory/reorder`);
    expect(draft.body.body.nodes.place.values.placed).toBe("2");
    // Decided, and the reply after it over: the assistant is in the flow no more.
    expect((await alice.get(at())).body.people).toEqual([]);
  });
});
