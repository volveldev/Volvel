import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  type AdapterOptions,
  type ProviderAdapter,
  SCRIPTED_KEY,
  type ScriptEvent,
  type ScriptedModelOptions,
  type ScriptTurn,
  scriptedAdapter,
} from "@volvel/assistant";
import { buildDocSet, packageOutput, readPage } from "@volvel/docs-engine";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { DOCS_NOT_INSTALLED, docsTools, PAGE_MAX_BYTES } from "./kernel/assistant/docs-tools.js";
import { screenWords } from "./kernel/assistant/screen.js";
import { systemText } from "./kernel/assistant/system.js";
import { PROVIDER_ADAPTERS } from "./kernel/assistant.js";
import { productDocs } from "./kernel/docs/product-docs.js";
import { type Client, startTestApp, type TestApp } from "./testing.js";

/**
 * The assistant's tools that answer from the product's docs and from the screen (#263): one
 * reader of the docs for `/docs` and the tools, a page that moved is followed, an instance
 * without the docs says so in words, and `where_am_i` names what the person looks at in the
 * product's words, from what the console sent and nothing else.
 */

const PASSWORD = "a-good-long-password";

// biome-ignore lint/suspicious/noExplicitAny: bodies are inspected freely
type Any = any;

const LONG = "A line about steps and their waits, kept long. ".repeat(1200);

const PAGES: Record<string, string> = {
  index: "---\ntitle: Welcome\ndescription: How the product works.\n---\n\nStart here.\n",
  "operate/approvals":
    "---\ntitle: Approvals\ndescription: Decide what waits for a person.\ntopic: operate-approvals\n---\n\n## Deciding an approval\n\nAn approval waits until someone with the permission approves or rejects it.\n",
  "build/flows/wait-for-approval":
    "---\ntitle: Make a flow wait for an approval\ndescription: An approval step pauses the flow.\n---\n\n## The approval step\n\nAdd an approval step, and the flow waits for a person to decide.\n",
  "build/flows/editor":
    "---\ntitle: The flow editor\ndescription: Steps on a canvas.\ntopic: build-flows-editor\n---\n\nSelect a step to change it.\n",
  "build/flows/long": `---\ntitle: A long page\ndescription: Very long.\n---\n\n${LONG}\n`,
  "data/tables": "---\ntitle: Tables\ndescription: Rows and columns.\n---\n\nA table holds rows.\n",
};

function writeHelp(consoleDir: string) {
  const entries = Object.entries(PAGES).map(
    ([path, text]) => readPage(path, text, { profile: "product" }).entry,
  );
  const { set } = buildDocSet(entries);
  const files = packageOutput(set, { version: "9.9.9", productName: "Volvel" });
  files.set(
    "redirects.json",
    `${JSON.stringify({ "operate/old-approvals": "operate/approvals" })}\n`,
  );
  for (const [path, text] of Object.entries(PAGES)) files.set(`md/${path}.md`, text);
  for (const [name, text] of files) {
    const file = join(consoleDir, "help", name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
}

// ---------------------------------------------------------------- the stand-in provider

const turns: ScriptTurn[] = [];
const say = (text: string, ...steps: ScriptEvent[][]) => {
  for (const events of steps) turns.push({ when: "contains", text, events });
};
const calls: Parameters<NonNullable<ScriptedModelOptions["onCall"]>>[0][] = [];
const standIn = (options: AdapterOptions): ProviderAdapter => ({
  ...scriptedAdapter({
    script: { turns },
    fetch: options.fetch,
    onCall: (call) => calls.push(call),
  }),
  id: "anthropic",
});

// ---------------------------------------------------------------- the app

let dir: string;
let t: TestApp;
let url: string;
let tenant: string;
let dev: string;
let elsewhere: string;
let uma: Client;

interface Sent {
  event: string;
  data: Any;
}

/** Posts a message and reads the stream, or the error. */
function post(client: Client, path: string, body: unknown) {
  const events: Sent[] = [];
  const payload = JSON.stringify(body);
  return new Promise<{ status: number | undefined; events: Sent[]; json: Any }>(
    (resolve, reject) => {
      const req = httpRequest(`${url}/api/v1${path}`, {
        method: "POST",
        headers: {
          ...client.headers,
          origin: t.config.publicUrl,
          "content-type": "application/json",
          "content-length": Buffer.byteLength(payload),
        },
      });
      req.on("response", (res: IncomingMessage) => {
        res.setEncoding("utf8");
        let text = "";
        res.on("data", (chunk: string) => {
          text += chunk;
        });
        res.on("end", () => {
          for (const block of text.split("\n\n")) {
            const event = block.match(/^event: (.*)$/m)?.[1];
            const data = block.match(/^data: (.*)$/m)?.[1];
            if (event && data) events.push({ event, data: JSON.parse(data) });
          }
          const json = res.headers["content-type"]?.includes("json") ? JSON.parse(text) : null;
          resolve({ status: res.statusCode, events, json });
        });
      });
      req.on("error", reject);
      req.end(payload);
    },
  );
}

const conversation = async () => {
  const made = await uma.post(`/tenants/${tenant}/assistant/conversations`, { workspaceId: dev });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  return made.body.id as string;
};

const FLOW_SCREEN = () => ({
  path: `/t/${tenant}/workspaces/${dev}/flows/edit/inventory/reorder`,
  area: "build",
  section: "flows",
  sectionLabel: "Flows",
  editor: true,
  workspaceId: dev,
  workspaceSlug: "fernhill",
  topic: "build-flows-editor",
  object: { kind: "flow", ref: "inventory/reorder" },
  step: "quote",
});

const ask = (id: string, text: string, context: unknown = FLOW_SCREEN()) =>
  post(uma, `/tenants/${tenant}/assistant/conversations/${id}/messages`, { text, context });

/** What the tool answered, as the model was sent it on the next step. */
const lastPrompt = () => JSON.stringify(calls.at(-1)?.prompt);

/** Makes a tenant with an admin, and a workspace in it, through the API. */
async function tenantWithWorkspace(slug: string) {
  const roles = Object.fromEntries(
    (
      await t.db.selectFrom("role").select(["id", "name"]).where("builtin", "=", true).execute()
    ).map((row) => [row.name, row.id]),
  );
  const id = (await t.admin.post("/tenants", { slug, name: slug })).body.id as string;
  const grant = await t.admin.post(`/tenants/${id}/access-grants`, {
    reason: "Setup",
    roleId: roles.tenant_admin,
  });
  const workspace = await t.admin.post(`/tenants/${id}/workspaces`, {
    slug: "dev",
    name: "Dev",
    type: "dev",
  });
  expect(workspace.status, JSON.stringify(workspace.body)).toBe(201);
  const admin = await t.admin.post(`/tenants/${id}/members`, {
    email: `admin@${slug}.example`,
    name: "Admin",
    password: PASSWORD,
  });
  await t.admin.post(`/tenants/${id}/bindings`, {
    principalType: "member",
    principalId: admin.body.id,
    roleId: roles.tenant_admin,
  });
  await t.admin.delete(`/tenants/${id}/access-grants/${grant.body.id}`);
  return { id, workspace: workspace.body.id as string, roles };
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "vx-assistant-docs-"));
  writeHelp(dir);
  PROVIDER_ADAPTERS.anthropic = standIn;
  t = await startTestApp({ config: { consoleDir: dir } });
  url = await t.app.listen({ host: "127.0.0.1", port: 0 });

  const made = await tenantWithWorkspace("fernhill");
  tenant = made.id;
  dev = made.workspace;
  elsewhere = (await tenantWithWorkspace("other")).workspace;
  const admin = await t.signIn("admin@fernhill.example", PASSWORD);
  const member = await admin.post(`/tenants/${tenant}/members`, {
    email: "uma@fernhill.example",
    name: "Uma",
    password: PASSWORD,
  });
  for (const binding of [
    { roleId: made.roles.assistant_user },
    { roleId: made.roles.viewer, workspaceId: dev },
  ]) {
    const bound = await admin.post(`/tenants/${tenant}/bindings`, {
      principalType: "member",
      principalId: member.body.id,
      ...binding,
    });
    expect(bound.status, JSON.stringify(bound.body)).toBe(201);
  }
  uma = await t.signIn("uma@fernhill.example", PASSWORD);
  const set = await admin.put(`/tenants/${tenant}/assistant/settings`, {
    provider: "anthropic",
    key: SCRIPTED_KEY,
    model: "scripted-quick",
    enabled: true,
  });
  expect(set.status, JSON.stringify(set.body)).toBe(200);

  say(
    "what am i looking at",
    [{ type: "tool_call", id: "call_where", name: "where_am_i", input: {} }],
    [{ type: "text", text: "You are editing the flow inventory/reorder, on the step quote." }],
  );
  say(
    "how do approvals work",
    [{ type: "tool_call", id: "call_search", name: "search_docs", input: { query: "approval" } }],
    [{ type: "text", text: "See Approvals." }],
  );
  say(
    "read the docs",
    [
      { type: "tool_call", id: "call_s", name: "search_docs", input: { query: "approval" } },
      { type: "tool_call", id: "call_r", name: "read_doc_page", input: { path: "index" } },
    ],
    [{ type: "text", text: "The docs are not on this instance." }],
  );
}, 90_000);

afterAll(async () => {
  Reflect.deleteProperty(PROVIDER_ADAPTERS, "anthropic");
  await t?.stop();
  rmSync(dir, { recursive: true, force: true });
});

const tools = () => docsTools(productDocs({ consoleDir: dir }));
const tool = (name: string) => {
  const found = tools().find((one) => one.name === name);
  if (!found) throw new Error(`No tool ${name}`);
  return found;
};

describe("search_docs", () => {
  test('"approval" finds the approvals pages first, each with a ?help= link and a /docs/ link that opens', async () => {
    const answer = (await tool("search_docs").call({ query: "approval" })) as Any;
    const paths = answer.pages.map((one: Any) => one.path);
    expect(paths.slice(0, 2).sort()).toEqual([
      "build/flows/wait-for-approval",
      "operate/approvals",
    ]);
    expect(paths).not.toContain("data/tables");
    for (const page of answer.pages) {
      expect(page.help).toBe(`?help=${page.path}`);
      expect(page.docs).toMatch(/^\/docs\//);
      expect(page.title).not.toBe("");
      const opened = await t.app.inject({
        method: "GET",
        url: page.docs.replace(/#.*$/, ""),
        headers: { host: "localhost:8080" },
      });
      expect(opened.statusCode, page.docs).toBe(200);
    }
    expect(tool("search_docs").effect).toBe("read");
  });

  test("answers at most 8, and in words when nothing matches", async () => {
    const answer = (await tool("search_docs").call({ query: "a", limit: 50 })) as Any;
    expect(answer.pages?.length ?? 0).toBeLessThanOrEqual(8);
    expect(await tool("search_docs").call({ query: "zzqqxx" })).toMatch(
      /^Nothing in the product's documentation matches/,
    );
  });
});

describe("read_doc_page", () => {
  test("reads a page as Markdown with both links, by its path or its /docs/ address", async () => {
    const page = (await tool("read_doc_page").call({ path: "operate/approvals" })) as Any;
    expect(page.title).toBe("Approvals");
    expect(page.markdown).toMatch(/^# Approvals\n\n## Deciding an approval/);
    expect(page.help).toBe("?help=operate/approvals");
    expect(page.docs).toBe("/docs/operate/approvals");
    const again = (await tool("read_doc_page").call({ path: "/docs/operate/approvals.md" })) as Any;
    expect(again.markdown).toBe(page.markdown);
  });

  test("a page that moved is read where it is now", async () => {
    const page = (await tool("read_doc_page").call({ path: "operate/old-approvals" })) as Any;
    expect(page.path).toBe("operate/approvals");
    expect(page.title).toBe("Approvals");
    expect(page.moved).toContain("operate/old-approvals");
  });

  test("an unknown path says so, and offers the nearest pages", async () => {
    const answer = (await tool("read_doc_page").call({ path: "operate/approval-rules" })) as Any;
    expect(answer.error).toBe(
      'There is no page "operate/approval-rules" in the product\'s documentation. These are the nearest:',
    );
    expect(answer.nearest.length).toBeGreaterThan(0);
    expect(answer.nearest.length).toBeLessThanOrEqual(3);
    expect(answer.nearest.map((one: Any) => one.path)).toContain("operate/approvals");
    expect(answer.nearest[0].help).toMatch(/^\?help=/);
  });

  test("a page over 40 KB is cut, and says so", async () => {
    const page = (await tool("read_doc_page").call({ path: "build/flows/long" })) as Any;
    expect(Buffer.byteLength(page.markdown)).toBeLessThanOrEqual(PAGE_MAX_BYTES);
    expect(page.cut).toContain("40 KB");
  });
});

describe("with no console build", () => {
  test("both tools answer in words", async () => {
    const none = docsTools(productDocs({ consoleDir: join(dir, "nowhere") }));
    for (const one of none) {
      const input = one.name === "search_docs" ? { query: "approval" } : { path: "index" };
      expect(await one.call(input)).toBe(DOCS_NOT_INSTALLED);
    }
  });

  test("and the reply goes on", async () => {
    const manifest = join(dir, "help", "manifest.json");
    renameSync(manifest, `${manifest}.away`);
    try {
      const id = await conversation();
      const { status, events } = await ask(id, "read the docs");
      expect(status).toBe(200);
      const done = events.filter((one) => one.event === "tool" && one.data.phase === "done");
      expect(done.map((one) => one.data.name)).toEqual(["search_docs", "read_doc_page"]);
      expect(lastPrompt()).toContain(DOCS_NOT_INSTALLED);
      expect(events.at(-1)).toEqual({ event: "stop", data: { reason: "end", message: "" } });
    } finally {
      renameSync(`${manifest}.away`, manifest);
    }
  });
});

describe("the /docs route reads through the same reader", () => {
  test("search and a page's Markdown answer as the tools read them", async () => {
    const search = await t.app.inject({
      method: "GET",
      url: "/docs/_search.json?q=approval",
      headers: { host: "localhost:8080" },
    });
    expect(search.statusCode).toBe(200);
    const urls = JSON.parse(search.body).pages.map((one: Any) => one.url);
    const hits = productDocs({ consoleDir: dir }).grouped("approval") ?? [];
    expect(urls).toEqual(hits.map((one) => one.url));
    const markdown = await t.app.inject({
      method: "GET",
      url: "/docs/operate/approvals.md",
      headers: { host: "localhost:8080" },
    });
    expect(markdown.statusCode).toBe(200);
    expect(markdown.body).toBe(productDocs({ consoleDir: dir }).markdownAt("operate/approvals.md"));
  });
});

describe("where_am_i", () => {
  test('"what am I looking at?" calls where_am_i, and the reply is given the flow and the step in the product\'s words', async () => {
    const id = await conversation();
    const { status, events } = await ask(id, "What am I looking at?");
    expect(status).toBe(200);
    expect(
      events.some(
        (one) =>
          one.event === "tool" && one.data.name === "where_am_i" && one.data.phase === "done",
      ),
    ).toBe(true);
    const sent = lastPrompt();
    expect(sent).toContain("the flow `inventory/reorder`");
    expect(sent).toContain("with the step `quote` selected");
    expect(sent).toContain("on Build › Flows");
    // The help for the screen is named by its page, to read first.
    expect(sent).toContain("?help=build/flows/editor");
    const said = events
      .filter((one) => one.event === "text")
      .map((one) => one.data.delta)
      .join("");
    expect(said).toContain("inventory/reorder");
    expect(said).toContain("quote");
  });

  test("names things as the product does, never by their route", () => {
    expect(screenWords(FLOW_SCREEN())).toBe(
      "The person is in the workspace `fernhill`, on Build › Flows, in the editor of the flow `inventory/reorder`, with the step `quote` selected.",
    );
    expect(
      screenWords({
        area: "operate",
        section: "runs",
        sectionLabel: "Runs",
        editor: false,
        workspaceId: "00000000-0000-4000-8000-000000000000",
        workspaceSlug: "fernhill",
        object: { kind: "run", ref: "01J0RUN", title: "orders/sync" },
      }),
    ).toBe(
      "The person is in the workspace `fernhill`, on Operate › Runs, looking at the run `01J0RUN` of `orders/sync`.",
    );
    expect(
      screenWords({
        area: "build",
        section: "screens",
        workspaceId: dev,
        object: { kind: "interface", ref: "shop" },
        editor: true,
      }),
    ).toContain("the app `shop`");
  });

  test("the context is kept on the person's message, holding only the shape it has", async () => {
    const id = await conversation();
    await ask(id, "What am I looking at?", {
      ...FLOW_SCREEN(),
      rows: [{ secret: "no" }],
      typed: "x",
    });
    const kept = await t.db
      .selectFrom("assistant_message")
      .select(["context"])
      .where("conversation_id", "=", id)
      .where("role", "=", "user")
      .executeTakeFirstOrThrow();
    expect(kept.context).toEqual(FLOW_SCREEN());
  });

  test("the instructions name the docs tools and where_am_i", () => {
    const text = systemText({
      person: { name: "Uma", email: "uma@fernhill.example" },
      tenant: { name: "Fernhill", slug: "fernhill" },
    });
    expect(text).toContain("search_docs");
    expect(text).toContain("read_doc_page");
    expect(text).toContain("where_am_i");
  });
});

describe("the screen sent with a message", () => {
  test("a context naming another tenant's workspace is refused with 400", async () => {
    const id = await conversation();
    const { status, json } = await ask(id, "What am I looking at?", {
      ...FLOW_SCREEN(),
      workspaceId: elsewhere,
    });
    expect(status).toBe(400);
    expect(json.detail).toBe(
      "The screen sent with the message names a workspace that is not in this tenant.",
    );
  });

  test("a context over the size limit is refused with 400", async () => {
    const id = await conversation();
    for (const context of [
      { ...FLOW_SCREEN(), path: `/t/${"x".repeat(400)}` },
      { ...FLOW_SCREEN(), object: { kind: "flow", ref: "y".repeat(301) } },
      { ...FLOW_SCREEN(), step: "z".repeat(301) },
    ]) {
      const { status } = await ask(id, "What am I looking at?", context);
      expect(status).toBe(400);
    }
  });

  test("goes with the person's message: replies from other screens, and in Auto, send the same tools, system and history before the new message (#369)", async () => {
    const id = await conversation();
    const RUNS_SCREEN = {
      area: "operate",
      section: "runs",
      sectionLabel: "Runs",
      editor: false,
      workspaceId: dev,
      workspaceSlug: "fernhill",
      object: { kind: "run", ref: "01J0RUN", title: "orders/sync" },
    };
    /** The calls one reply made, in order. */
    const reply = async (context: unknown) => {
      const from = calls.length;
      const { status } = await ask(id, "How do approvals work?", context);
      expect(status).toBe(200);
      return calls.slice(from);
    };
    const first = await reply(FLOW_SCREEN());
    const second = await reply(RUNS_SCREEN);
    // Auto, turned on between messages, changes the person's next message and nothing before it.
    await t.db
      .updateTable("tenant_assistant")
      .set({ auto_allowed: true })
      .where("tenant_id", "=", tenant)
      .execute();
    await t.db
      .updateTable("assistant_conversation")
      .set({ mode: "auto" })
      .where("id", "=", id)
      .execute();
    const third = await reply(RUNS_SCREEN);
    await t.db
      .updateTable("tenant_assistant")
      .set({ auto_allowed: false })
      .where("tenant_id", "=", tenant)
      .execute();

    const all = [...first, ...second, ...third];
    expect(first.length).toBe(2);
    const bytes = (value: unknown) => JSON.stringify(value);
    const system = all[0]?.prompt[0];
    expect(system?.role).toBe("system");
    for (const call of all) {
      expect(bytes(call.tools)).toBe(bytes(all[0]?.tools));
      expect(bytes(call.prompt[0])).toBe(bytes(system));
    }
    const systemWords = String(system?.content);
    expect(systemWords).not.toContain("inventory/reorder");
    expect(systemWords).not.toContain(new Date().toISOString().slice(0, 10));
    expect(systemWords).not.toContain("turned on Auto");

    // Each reply's first request starts with the whole of the request before it, byte for byte.
    for (const [before, after] of [
      [first.at(-1), second[0]],
      [second.at(-1), third[0]],
    ]) {
      const kept = before?.prompt ?? [];
      expect(bytes(after?.prompt.slice(0, kept.length))).toBe(bytes(kept));
    }

    // The new message says the day, the screen and the mode before the person's words.
    const said = (call: (typeof all)[number] | undefined) => bytes(call?.prompt.at(-1));
    expect(said(first[0])).toContain("the flow `inventory/reorder`");
    expect(said(first[0])).toContain(`Sent on ${new Date().toISOString().slice(0, 10)}.`);
    expect(said(first[0])).toContain("The chat is in Ask first.");
    expect(said(second[0])).toContain("the run `01J0RUN` of `orders/sync`");
    expect(said(third[0])).toContain("turned on Auto");
    expect(third[0]?.prompt.at(-1)?.content).toEqual([
      { type: "text", text: expect.stringMatching(/^<context>\n[\s\S]*\n<\/context>$/) },
      { type: "text", text: "How do approvals work?" },
    ]);
  });
});
