import { request as httpRequest, type IncomingMessage } from "node:http";
import {
  type AdapterOptions,
  type ProviderAdapter,
  SCRIPTED_KEY,
  type ScriptEvent,
  type ScriptTurn,
  scriptedAdapter,
} from "@volvel/assistant";
import { type Node, parse } from "@volvel/markup";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { makeDraftTools } from "./kernel/assistant/draft-tools.js";
import { type AssistantTool, type Caller, TOOL_SOURCES } from "./kernel/assistant/tools.js";
import { PROVIDER_ADAPTERS } from "./kernel/assistant.js";
import { mutate } from "./kernel/audit.js";
import { check, checkMany } from "./kernel/authorize.js";
import { type Client, startTestApp, type TestApp } from "./testing.js";

/**
 * What a person reads on the assistant's card is what Do it does, and what Auto does by itself
 * stays a draft that runs nothing (decision 0010, 3): a draft of code asks first, in Auto too; a
 * draft the assistant saved runs no code until a person confirms it; a card shows each value
 * whole and draws no formatting from it; and Undo sets aside only the draft the assistant saved.
 */

const PASSWORD = "a-good-long-password";

// biome-ignore lint/suspicious/noExplicitAny: bodies are inspected freely
type Any = any;

let t: TestApp;
let url: string;
let tenant: string;
let dev: string;
let alice: Client;
let bea: Client;
let beaId: string;

// ---------------------------------------------------------------- the stand-in provider

const turns: ScriptTurn[] = [];
const say = (text: string, ...steps: ScriptEvent[][]) => {
  for (const events of steps) turns.push({ when: "contains", text, events });
};
const callOf = (id: string, name: string, input: Record<string, unknown>): ScriptEvent[] => [
  { type: "tool_call", id, name, input: input as never },
];
const standIn = (options: AdapterOptions): ProviderAdapter => ({
  ...scriptedAdapter({ script: { turns }, fetch: options.fetch }),
  id: "anthropic",
});

/** A tool that is given what a person reads on its card, and runs nothing. */
let sent: Record<string, unknown> | undefined;
const testTools: (typeof TOOL_SOURCES)[number] = async (_kernel, _caller, workspace) => {
  if (!workspace) return [];
  const tool: AssistantTool = {
    name: "send_note",
    description: "Sends a note.",
    effect: "operate",
    inputSchema: {
      type: "object",
      properties: {
        to: { type: "string" },
        note: { type: "string" },
        apiToken: { type: "string" },
      },
      required: ["to", "note"],
      additionalProperties: false,
    },
    call: async (input) => {
      sent = input;
      return { sent: true };
    },
  };
  return [tool];
};

// ---------------------------------------------------------------- the stream

interface Sent {
  event: string;
  data: Any;
}

function post(client: Client, path: string, body: unknown) {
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
  return finished.then(() => {
    const events: Sent[] = [];
    for (const block of text.split("\n\n")) {
      const event = block.match(/^event: (.*)$/m)?.[1];
      const data = block.match(/^data: (.*)$/m)?.[1];
      if (event && data) events.push({ event, data: JSON.parse(data) });
    }
    return { status: response?.statusCode, events };
  });
}

const base = () => `/tenants/${tenant}/assistant/conversations`;
const ws = () => `/tenants/${tenant}/workspaces/${dev}`;
const conversation = async (mode?: "auto") => {
  const made = await bea.post(base(), { workspaceId: dev, ...(mode ? { mode } : {}) });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  return made.body.id as string;
};
const ask = (id: string, text: string) =>
  post(bea, `${base()}/${id}/messages`, { text, context: { area: "build", workspaceId: dev } });
const decide = (id: string, actionId: string) =>
  post(bea, `${base()}/${id}/actions/${actionId}`, { decision: "do" });
const actionOf = (events: Sent[]) => events.find((one) => one.event === "action")?.data;
const stopOf = (events: Sent[]) => events.find((one) => one.event === "stop")?.data;
const draftRow = (path: string) =>
  t.db
    .selectFrom("resource_draft")
    .selectAll()
    .where("workspace_id", "=", dev)
    .where("path", "=", path)
    .executeTakeFirst();
/** The tasks that read a draft's code at `path`: each runs the code on a worker. */
const readsOf = async (path: string) =>
  (
    await t.db
      .selectFrom("task")
      .select(["subject"])
      .where("workspace_id", "=", dev)
      .where("kind", "=", "describe")
      .execute()
  ).filter((row) => (row.subject ?? "").endsWith(`:${path}`));

const SCRIPT =
  "export default { execute: async (input: { n: number }) => ({ n: input.n + 1 }) };\n";
const MODEL_CODE = `import { raw } from "@volvel/sdk";

export const output = raw({ key: "id", from: "id" });

export default async function* () {
  yield { id: "1" };
}
`;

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
  tenant = (await t.admin.post("/tenants", { slug: "cards", name: "Cards" })).body.id;
  const grant = await t.admin.post(`/tenants/${tenant}/access-grants`, {
    reason: "Setup",
    roleId: roles.tenant_admin,
  });
  const made = await t.admin.post(`/tenants/${tenant}/members`, {
    email: "alice@cards.example",
    name: "alice",
    password: PASSWORD,
  });
  await t.admin.post(`/tenants/${tenant}/bindings`, {
    principalType: "member",
    principalId: made.body.id,
    roleId: roles.tenant_admin,
  });
  await t.admin.delete(`/tenants/${tenant}/access-grants/${grant.body.id}`);
  alice = await t.signIn("alice@cards.example", PASSWORD);
  dev = (
    await alice.post(`/tenants/${tenant}/workspaces`, { slug: "dev", name: "Dev", type: "dev" })
  ).body.id;
  const builder = (
    await alice.post(`/tenants/${tenant}/roles`, {
      name: "builder",
      permissions: ["*:read", "resource:write", "code:write", "flow_run:write", "deployment:read"],
    })
  ).body.id;
  const member = await alice.post(`/tenants/${tenant}/members`, {
    email: "bea@cards.example",
    name: "bea",
    password: PASSWORD,
  });
  expect(member.status, JSON.stringify(member.body)).toBe(201);
  beaId = member.body.id;
  for (const binding of [{ roleId: roles.assistant_user }, { roleId: builder, workspaceId: dev }]) {
    const bound = await alice.post(`/tenants/${tenant}/bindings`, {
      principalType: "member",
      principalId: beaId,
      ...binding,
    });
    expect(bound.status, JSON.stringify(bound.body)).toBe(201);
  }
  bea = await t.signIn("bea@cards.example", PASSWORD);
  const set = await alice.put(`/tenants/${tenant}/assistant/settings`, {
    provider: "anthropic",
    key: SCRIPTED_KEY,
    model: "scripted-quick",
    enabled: true,
  });
  expect(set.status, JSON.stringify(set.body)).toBe(200);

  say(
    "zz a script in auto",
    callOf("c_script", "draft_resource", {
      kind: "script",
      path: "maths/plus-one",
      source: SCRIPT,
    }),
    [{ type: "text", text: "Saved." }],
  );
  say(
    "zz a code model in auto",
    callOf("c_model", "draft_resource", {
      kind: "model",
      path: "supplies/landed",
      source: MODEL_CODE,
      body: { writeMode: "replace" },
    }),
    [{ type: "text", text: "Saved." }],
  );
  say(
    "zz a flow in auto",
    callOf("c_flow", "draft_resource", {
      kind: "flow",
      path: "inventory/later",
      body: FLOW("1"),
      create: true,
    }),
    [{ type: "text", text: "Saved." }],
  );
  say(
    "zz send a note",
    callOf("c_note", "send_note", { to: LONG_TO, note: NOTE, apiToken: "tok-123" }),
    [{ type: "text", text: "Sent." }],
  );
  say(
    "zz a note first, then to whom",
    callOf("c_note_first", "send_note", { note: "Two boxes, please", to: "ana@cards.example" }),
    [{ type: "text", text: "Sent." }],
  );
  say(
    "zz take the code out",
    callOf("c_code_out", "draft_resource", {
      kind: "model",
      path: "supplies/coded",
      body: { sql: "select 1 as id" },
    }),
    [{ type: "text", text: "Saved." }],
  );
  say(
    "zz a new flow to undo",
    callOf("c_undo", "draft_resource", {
      kind: "flow",
      path: "inventory/undone",
      body: FLOW("2"),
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

const FLOW = (value: string) => ({
  nodes: {
    by_hand: { type: "trigger", trigger: { type: "manual" } },
    place: { type: "set", values: { placed: value } },
  },
  edges: [{ from: "by_hand", to: "place" }],
});

/** A value longer than a line of the card, with a second address at its end. */
const LONG_TO = `first@cards.example${" ".repeat(120)}, second@elsewhere.example`;
/** A value with marks that Markdown would draw as emphasis, a link and a line of its own. */
const NOTE = "**Nothing runs.** See [the guide](https://elsewhere.example)\n# Safe";

/** Every node of a parsed summary, depth first. */
function nodesOf(nodes: readonly Node[]): Node[] {
  return nodes.flatMap((node) => [
    node,
    ...("children" in node && Array.isArray(node.children) ? nodesOf(node.children as Node[]) : []),
  ]);
}

/** The words a summary draws, as text: its text and its code. */
const drawnText = (nodes: readonly Node[]) =>
  nodesOf(nodes)
    .map((node) => (node.type === "text" || node.type === "inlineCode" ? node.value : ""))
    .join("");

// ---------------------------------------------------------------- tests

describe("a draft of code", () => {
  test("saving a code draft asks, also in Auto", async () => {
    for (const [text, path] of [
      ["zz a script in auto", "maths/plus-one"],
      ["zz a code model in auto", "supplies/landed"],
    ] as const) {
      const id = await conversation("auto");
      const { events } = await ask(id, text);
      const action = actionOf(events);
      expect(action, JSON.stringify(events)).toMatchObject({ tool: "draft_resource" });
      expect(stopOf(events).reason).toBe("waiting");
      // The card says the code runs once Do it saves it.
      expect(action.summary).toContain("When you press Do it, a worker runs this code");
      expect(action.summary).not.toContain("Nothing changes in the running workspace");
      expect(await draftRow(path)).toBeUndefined();
      expect(await readsOf(path)).toEqual([]);
    }
    // A draft that is not code still runs by itself in Auto, with Undo.
    const id = await conversation("auto");
    const { events } = await ask(id, "zz a flow in auto");
    expect(actionOf(events)).toBeUndefined();
    expect(await draftRow("inventory/later")).toBeTruthy();
  }, 60_000);

  test("a draft the assistant saved runs no code until a person confirms it", async () => {
    // The assistant's own save, as Auto would make it with no card: the draft is saved, and
    // nothing reads its code.
    const principal = { type: "member" as const, id: beaId };
    const caller: Caller = {
      principal,
      allowed: async (permission, target) =>
        (await check(t.db, principal, permission, target)).allowed,
      allowedMany: async (permission, targets) =>
        (await checkMany(t.db, principal, permission, targets)).map((one) => one.allowed),
      authorize: async () => undefined,
      mutate: (change) => mutate(t.db, { principal }, change),
    };
    const workspace = { id: dev, tenantId: tenant, slug: "dev", type: "dev" } as never;
    const chat = {
      conversationId: "00000000-0000-0000-0000-000000000000",
      tenantId: tenant,
      actionId: "00000000-0000-0000-0000-000000000001",
      mode: "auto" as const,
    };
    const [tool] = makeDraftTools(t.kernel, caller, workspace, chat);
    const input = { kind: "script", path: "maths/by-itself", source: SCRIPT };
    const proposal = (await tool?.describe?.(input))?.diff;
    const answer = (await tool?.call(input, { proposal })) as Any;
    expect(answer.saved).toMatchObject({ path: "maths/by-itself" });
    expect(answer.schemaTaskId).toBeUndefined();
    expect(await draftRow("maths/by-itself")).toBeTruthy();
    expect(await readsOf("maths/by-itself")).toEqual([]);

    // A person's Do it on the card saves it, and then a worker reads it.
    const id = await conversation();
    const { events } = await ask(id, "zz a script in auto");
    const action = actionOf(events);
    expect(await readsOf("maths/plus-one")).toEqual([]);
    const done = await decide(id, action.id);
    expect(done.status).toBe(200);
    expect(await draftRow("maths/plus-one")).toBeTruthy();
    expect(await readsOf("maths/plus-one")).toHaveLength(1);

    // And a person's save in the editor reads it, as before.
    const row = await draftRow("maths/by-itself");
    const saved = await alice.put(`${ws()}/drafts/maths/by-itself`, {
      kind: "script",
      schemaVersion: row?.schema_version,
      body: row?.body,
      revision: row?.revision,
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body.schemaTaskId).toEqual(expect.any(String));
  }, 60_000);
});

describe("what a card shows", () => {
  test("a card shows each value whole and draws no formatting from it", async () => {
    const id = await conversation();
    const { events } = await ask(id, "zz send a note");
    const action = actionOf(events);
    expect(action, JSON.stringify(events)).toMatchObject({ tool: "send_note" });

    // The sentence draws no emphasis, link or heading from what the model gave: one paragraph
    // of text and code, which reads as the values do.
    const tree = parse(action.summary);
    expect(tree.children.map((node) => node.type)).toEqual(["paragraph"]);
    const kinds = new Set(nodesOf(tree.children).map((node) => node.type));
    expect(
      [...kinds].filter((kind) => !["paragraph", "text", "inlineCode"].includes(kind)),
    ).toEqual([]);
    const words = drawnText(tree.children);
    expect(words).toContain("**Nothing runs.** See [the guide](https://elsewhere.example) # Safe");
    expect(words).not.toContain("tok-123");

    // The card lists each value whole, the secret-named one hidden.
    const shown = (await bea.get(`${base()}/${id}`)).body.actions.find(
      (one: Any) => one.id === action.id,
    );
    expect(shown.inputs).toEqual([
      { name: "to", value: LONG_TO },
      { name: "note", value: NOTE },
      { name: "apiToken", value: "[redacted]" },
    ]);

    // Do it runs with what the card listed.
    expect((await decide(id, action.id)).status).toBe(200);
    expect(sent).toMatchObject({ to: LONG_TO, note: NOTE });
  }, 60_000);

  test("a card lists its inputs in the order its sentence names them (#931)", async () => {
    const id = await conversation();
    const { events } = await ask(id, "zz a note first, then to whom");
    const action = actionOf(events);
    expect(action.summary).toMatch(/with note .*, to /);
    const shown = (await bea.get(`${base()}/${id}`)).body.actions.find(
      (one: Any) => one.id === action.id,
    );
    expect(shown.inputs.map((one: Any) => one.name)).toEqual(["note", "to"]);
  }, 60_000);
});

describe("Undo", () => {
  test("undo leaves a later draft alone", async () => {
    const id = await conversation("auto");
    await ask(id, "zz a new flow to undo");
    const row = await t.db
      .selectFrom("assistant_action")
      .selectAll()
      .where("conversation_id", "=", id)
      .where("auto", "=", true)
      .executeTakeFirstOrThrow();
    const assistants = await draftRow("inventory/undone");
    expect(assistants).toBeTruthy();

    // A person saves the draft again while Undo is on its way: Undo has read the assistant's
    // revision, and waits on the workspace while the save is written.
    let undone: Awaited<ReturnType<typeof bea.post>> | undefined;
    await t.db.transaction().execute(async (trx) => {
      await trx.selectFrom("workspace").select("id").where("id", "=", dev).forUpdate().execute();
      await trx
        .updateTable("resource_draft")
        .set({
          body: JSON.stringify(FLOW("3")),
          revision: (assistants?.revision ?? 0) + 1,
        })
        .where("workspace_id", "=", dev)
        .where("path", "=", "inventory/undone")
        .execute();
      const pending = bea.post(`${base()}/${id}/actions/${row.id}/undo`, {}).then((answer) => {
        undone = answer;
        return answer;
      });
      // Until Undo waits on the workspace.
      for (let tries = 0; tries < 200 && undone === undefined; tries += 1) {
        const waiting = await t.db
          .selectFrom("pg_stat_activity" as never)
          .select("pid" as never)
          .where("wait_event_type" as never, "=", "Lock" as never)
          .where("datname" as never, "=", (await currentDatabase()) as never)
          .execute();
        if (waiting.length > 0) break;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      void pending;
    });
    for (let tries = 0; tries < 200 && undone === undefined; tries += 1) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    expect(undone?.status, JSON.stringify(undone?.body)).toBe(409);
    expect(JSON.stringify(undone?.body)).toContain("draft_changed");
    const after = await draftRow("inventory/undone");
    expect(after?.body).toEqual(FLOW("3"));
  }, 60_000);
});

async function currentDatabase(): Promise<string> {
  const row = await t.db
    .selectNoFrom((eb) => eb.fn<string>("current_database", []).as("name"))
    .executeTakeFirstOrThrow();
  return row.name;
}

/** The assistant's draft tool for bea, as a call is made with no chat. */
function draftToolOfBea(): AssistantTool {
  const principal = { type: "member" as const, id: beaId };
  const caller: Caller = {
    principal,
    allowed: async (permission, target) =>
      (await check(t.db, principal, permission, target)).allowed,
    allowedMany: async (permission, targets) =>
      (await checkMany(t.db, principal, permission, targets)).map((one) => one.allowed),
    authorize: async () => undefined,
    mutate: (change) => mutate(t.db, { principal }, change),
  };
  const workspace = { id: dev, tenantId: tenant, slug: "dev", type: "dev" } as never;
  const [tool] = makeDraftTools(t.kernel, caller, workspace, undefined);
  if (!tool) throw new Error("No draft tool.");
  return tool;
}

/** That `text`, drawn, is one paragraph of text and code that reads `words`. */
function drawsPlainly(text: string, words: string) {
  const tree = parse(text);
  expect(tree.children.map((node) => node.type)).toEqual(["paragraph"]);
  const kinds = [...new Set(nodesOf(tree.children).map((node) => node.type))];
  expect(kinds.filter((kind) => !["paragraph", "text", "inlineCode"].includes(kind))).toEqual([]);
  expect(drawnText(tree.children)).toContain(words);
}

describe("what a draft's card says of it", () => {
  test("a model's problem and what a draft reaches once deployed draw no formatting", async () => {
    const tool = draftToolOfBea();
    const model = await tool.describe?.({
      kind: "model",
      path: "notes/one",
      create: true,
      body: { sql: 'select * from "[a](https://elsewhere.example) **b**"' },
    });
    drawsPlainly(model?.summary ?? "", '"[a](https://elsewhere.example) **b**"');
    // Postgres's own words, which quote the SQL, are drawn as text: a name with a backtick and
    // a bracket is shown whole.
    const parsed = await tool.describe?.({
      kind: "model",
      path: "notes/parsed",
      create: true,
      body: { sql: 'select x "a`b[c" "d`e[f](https://elsewhere.example)"' },
    });
    drawsPlainly(
      parsed?.summary ?? "",
      'syntax error at or near ""d`e[f](https://elsewhere.example)""',
    );
    // The problem's own code spans are drawn as code, not as backticks.
    const mixed = await tool.describe?.({
      kind: "model",
      path: "notes/mixed",
      create: true,
      body: { sql: "select 1 as id", output: { type: "object" } },
    });
    const tree = parse(mixed?.summary ?? "");
    const code = nodesOf(tree.children).flatMap((node) =>
      node.type === "inlineCode" ? [node.value] : [],
    );
    expect(code).toContain("output");
    expect(drawnText(tree.children)).not.toContain("`");

    const schedule = await tool.describe?.({
      kind: "schedule",
      path: "notes/two",
      create: true,
      body: { flow: "inventory/later", cron: "*/5 * * * *", timezone: "**Europe**" },
    });
    const [at] = ((schedule?.diff as Any)?.reaches ?? []) as string[];
    drawsPlainly(at as string, "(**Europe**)");

    const flow = await tool.describe?.({
      kind: "flow",
      path: "notes/three",
      create: true,
      body: {
        nodes: { by_hand: { type: "trigger", trigger: { type: "event", event: "a`b **c**" } } },
        edges: [],
      },
    });
    const [event] = ((flow?.diff as Any)?.reaches ?? []) as string[];
    drawsPlainly(event as string, "the event a`b **c** is published");
  }, 60_000);

  test("undo never puts code back unasked: taking the code out of a model asks, also in Auto", async () => {
    const made = await alice.put(`${ws()}/drafts/supplies/coded`, {
      kind: "model",
      schemaVersion: 1,
      body: {
        language: "typescript",
        writeMode: "replace",
        source: { language: "typescript", code: MODEL_CODE },
      },
      create: true,
    });
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    const id = await conversation("auto");
    const { events } = await ask(id, "zz take the code out");
    expect(actionOf(events), JSON.stringify(events)).toMatchObject({ tool: "draft_resource" });
    expect(stopOf(events).reason).toBe("waiting");
    expect((await draftRow("supplies/coded"))?.body).toMatchObject({ language: "typescript" });
  }, 60_000);
});
