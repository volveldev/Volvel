/**
 * A secret value is never stored or answered in plaintext where it is not meant to be (#445).
 *
 * Every kind of secret the platform holds is given a value of its own, random and long: a canary.
 * The test then works the platform broadly, as a tenant and an operator would, and looks for each
 * canary everywhere a value could land: every column of every table in every schema of the
 * database (found through `information_schema`, so a new table is searched without being named),
 * every line the instance logs, every answer and header it sends, every object it stores (the
 * retention job's audit archive too), the export file, an upload kept on disk to import later, the
 * mail it sends, and what the assistant's provider is sent. Each canary is looked
 * for as it is, as a URL encodes it, as base64 at each alignment, and as hex, so an encoded copy is
 * found too.
 *
 * A canary is allowed only in the places listed in `ALLOWED`, each with its reason. Every other
 * place it is found fails the test, naming the canary's kind and the place. An entry of the list
 * that nothing matches fails too, so the list can only get shorter.
 */
import { createHmac, randomBytes } from "node:crypto";
import { mkdtemp, open, rm, writeFile } from "node:fs/promises";
import { createServer, request as httpRequest, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Readable } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";
import { gunzipSync } from "node:zlib";
import {
  type AdapterOptions,
  type ProviderAdapter,
  SCRIPTED_KEY,
  type ScriptTurn,
  scriptedAdapter,
} from "@volvel/assistant";
import { type Kysely, type PlatformSchema, sql } from "@volvel/db";
import { type Bundle, type BundleManifest, bundleDigest } from "@volvel/manifest";
import { Worker } from "@volvel/worker";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { PROVIDER_ADAPTERS } from "./kernel/assistant.js";
import type { Message } from "./kernel/mail.js";
import { pruneOnce } from "./kernel/retention.js";
import { STAGE_DIR } from "./kernel/tenancy/staging.js";
import { tarIndex, tarRead } from "./kernel/tenancy/tar.js";
import { MemoryObjectStore } from "./storage.js";
import { type Client, startTestApp, type TestApp } from "./testing.js";

// biome-ignore lint/suspicious/noExplicitAny: answers are inspected freely
type Any = any;

// ---------------------------------------------------------------- the canaries

/** One planted value, and the strings that are it in another form. */
interface Canary {
  kind: string;
  forms: { form: string; text: string }[];
}
const canaries: Canary[] = [];

/** The value in every form a copy of it could take: as it is, in a URL, base64 and hex. */
function formsOf(value: Buffer, raw?: string): Canary["forms"] {
  const out: Canary["forms"] = [];
  const add = (form: string, text: string) => {
    if (text.length >= 16 && !out.some((one) => one.text === text)) out.push({ form, text });
  };
  if (raw !== undefined) {
    add("raw", raw);
    add("url-encoded", encodeURIComponent(raw));
  }
  // Base64 of a longer text holding the value: the characters only the value's bytes decide, for
  // each of the three places it can start in a group of three bytes.
  for (let offset = 0; offset < 3; offset++) {
    const encoded = Buffer.concat([Buffer.alloc(offset), value]).toString("base64");
    const start = Math.ceil((offset * 4) / 3);
    const end = Math.floor((offset + value.length) / 3) * 4;
    const middle = encoded.slice(start, end);
    add(`base64+${offset}`, middle);
    add(`base64url+${offset}`, middle.replaceAll("+", "-").replaceAll("/", "_"));
  }
  add("hex", value.toString("hex"));
  return out;
}

/** A value of the test's choosing for one kind of secret, planted under that kind. */
function chosen(kind: string): string {
  // Letters, digits and the characters a URL and base64 change, so each form differs.
  const value = `cnry${randomBytes(12).toString("hex")}/+=${randomBytes(9).toString("base64url")}`;
  canaries.push({ kind, forms: formsOf(Buffer.from(value), value) });
  return value;
}

/** A value the platform made (a token it showed once), looked for under its kind from now on. */
function issued(kind: string, value: unknown): string {
  if (typeof value !== "string" || value.length < 16) {
    throw new Error(`The platform did not give a ${kind}: ${JSON.stringify(value)}`);
  }
  canaries.push({ kind, forms: formsOf(Buffer.from(value), value) });
  return value;
}

/** Bytes, such as a key, that are never text: looked for as base64 and hex. */
function bytes(kind: string, value: Buffer) {
  canaries.push({ kind, forms: formsOf(value) });
}

/**
 * Not a secret: a value written on purpose where each search looks (a table's row, a file, an
 * approval's title, a logged address, the export). The searches must find it, or they look at
 * nothing.
 */
const CONTROL = `ctrl${randomBytes(16).toString("hex")}`;

// ---------------------------------------------------------------- where a canary may be

/**
 * The places a canary may be, by kind and by place, each with why. A place is written
 * `answer <METHOD> <route> <body|header name>`, `table <schema>.<table>.<column>`, `log`,
 * `object <key>`, `mail to <address>`, `export <entry>`, `staged <entry>` or `provider`.
 *
 * Only shrinks: an entry nothing matches fails the test.
 */
const ALLOWED: { kinds: RegExp; at: RegExp; why: string }[] = [
  {
    kinds: /^a secret's value/,
    at: /^table public\.run\.(output|output_summary|input) \(instance [AB]\)$/,
    why: "A script returned it, and a flow passed it on as the next step's input. The tenant's own code chose to return, pass on or write it, so it is stored as given. It is masked whenever it is shown.",
  },
  {
    kinds: /^a secret's value/,
    at: /^table public\.step_run\.(input|output|detail) \(instance [AB]\)$/,
    why: "A flow passed it between steps and into an approval's detail. The tenant's own code chose to return, pass on or write it, so it is stored as given. It is masked whenever it is shown.",
  },
  {
    kinds: /^a secret's value/,
    at: /^object files\//,
    why: "A script wrote it into a file (POST /worker/runs/:id/files). The tenant's own code chose to return, pass on or write it, so it is stored as given. It is masked whenever it is shown.",
  },
  {
    kinds: /^a secret's value/,
    at: /^answer GET \/api\/v1\/tenants\/:t\/workspaces\/:w\/files\/:id\/content body$/,
    why: "The file a script wrote, downloaded as it was written. The tenant's own code chose to return, pass on or write it, so it is stored as given. It is masked whenever it is shown.",
  },
  {
    kinds: /^a secret's value/,
    at: /^answer POST \/api\/v1\/worker\/claim body$/,
    why: "A flow passed it on as the next step's input, and the worker is given that input to run the step. The tenant's own code chose to return, pass on or write it, so it is stored as given. It is masked whenever it is shown.",
  },
  {
    kinds: /^a secret's value/,
    at: /^(answer POST \/api\/v1\/tenants\/:t\/exports body|(export|staged) (platform\/(run|step_run)\.\d+\.jsonl|objects\/files\/.+|\(the whole file\)))$/,
    why: "A tenant's export carries its runs, flow steps and files as they are stored, so it carries what the tenant's code returned, passed on or wrote. An export uploaded to import later is kept on disk as it was sent. The tenant's own code chose to return, pass on or write it, so it is stored as given. It is masked whenever it is shown.",
  },
  {
    kinds: /^(a secret's value|a connection's credential)/,
    at: /^answer GET \/api\/v1\/worker\/runs\/:id\/(secrets\/:name|connections\/\*) body$/,
    why: "The worker protocol serves a run the secrets and connections its script declared (routes/worker.ts, kernel/execution/served.ts). The worker's credential is checked, and the run must be its own.",
  },
  {
    kinds: /^a connection's credential/,
    at: /^answer GET \/api\/v1\/worker\/tasks\/:id\/connection body$/,
    why: "A connection test is a task: the worker is served the one connection it tests.",
  },
  {
    kinds: /^instance [AB]'s claim key$/,
    at: /^table vx\.claim_key\.key \(instance [AB]\)$/,
    why: "The database checks who is asking with this key (decision 0003), so it keeps it, in a schema the restricted role cannot read (packages/db datastore.ts). It is not a secret of a tenant.",
  },
  {
    kinds: /^an API key$/,
    at: /^answer POST \/api\/v1\/tenants\/:t\/service-accounts\/:id\/api-keys body$/,
    why: "An API key is shown once, in the answer that makes it. It is stored hashed.",
  },
  {
    kinds: /^a worker credential$/,
    at: /^answer POST \/api\/v1\/tenants\/:t\/worker-credentials body$/,
    why: "A worker credential is shown once, in the answer that makes it. It is stored hashed.",
  },
  {
    kinds: /^a SCIM token$/,
    at: /^answer POST \/api\/v1\/tenants\/:t\/provisioning\/:p\/tokens body$/,
    why: "A SCIM token is shown once, in the answer that makes it. It is stored hashed.",
  },
  {
    kinds: /^an end user's invitation link$/,
    at: /^mail to customer@acme\.example$/,
    why: "The invitation is mailed to the end user it is for.",
  },
  {
    kinds: /^an approval link$/,
    at: /^mail to alice@acme\.example$/,
    why: "An approval's link is mailed to the member who may decide it. It is stored hashed and works once.",
  },
  {
    kinds: /^a member's password link$/,
    at: /^mail to bob@acme\.example$/,
    why: "A password link is mailed to its member, and to nobody else when the instance sends mail.",
  },
  {
    kinds: /^a webhook's token$/,
    at: /^answer GET \/api\/v1\/tenants\/:t\/workspaces\/:w\/triggers body$/,
    why: "A webhook's token is its address. It is shown to whoever may read the workspace's triggers, to give to the system that calls it.",
  },
  {
    kinds: /^an app's session$/,
    at: /^answer POST \/api\/v1\/tenants\/:t\/end-user-auth\/sign-in header set-cookie$/,
    why: "An end user's session is set as a cookie when they sign in. It is stored hashed.",
  },
];

// ---------------------------------------------------------------- what the instances do

interface Answer {
  instance: string;
  method: string;
  route: string;
  status: number;
  headers: Record<string, unknown>;
  body: string;
}
interface Watched {
  answers: Answer[];
  log: string[];
  mail: Message[];
  /** Every object ever written, under its key, removed later or not. */
  objects: { key: string; body: Buffer }[];
}
const watched = (): Watched => ({ answers: [], log: [], mail: [], objects: [] });

/** An object store that keeps a copy of everything written to it. */
class RecordingStore extends MemoryObjectStore {
  constructor(readonly written: Watched["objects"]) {
    super();
  }
  override async put(key: string, body: string | Buffer) {
    this.written.push({ key, body: Buffer.from(body) });
    await super.put(key, body);
  }
}

/** An instance whose answers, log, mail and objects are all kept. */
async function watchedInstance(name: string, seen: Watched, config: Partial<TestApp["config"]>) {
  const app = await startTestApp({
    storage: new RecordingStore(seen.objects),
    config,
    log: { level: "debug", stream: { write: (line) => seen.log.push(line) } },
    beforeReady: (fastify) =>
      fastify.addHook("onSend", async (request, reply, payload) => {
        let body: unknown = payload;
        const type = String(reply.getHeader("content-type") ?? "");
        const stream = payload as Readable | null;
        if (stream && typeof stream.pipe === "function" && !type.includes("event-stream")) {
          const chunks: Buffer[] = [];
          for await (const chunk of stream) chunks.push(Buffer.from(chunk));
          body = Buffer.concat(chunks);
        }
        seen.answers.push({
          instance: name,
          method: request.method,
          route: request.routeOptions.url ?? "(no route)",
          status: reply.statusCode,
          headers: { ...reply.getHeaders() },
          body:
            typeof body === "string"
              ? body
              : Buffer.isBuffer(body)
                ? body.toString("latin1")
                : body === null || body === undefined
                  ? ""
                  : "(a stream)",
        });
        return body;
      }),
  });
  app.kernel.mail.deliver = async (message) => {
    seen.mail.push(message);
  };
  return app;
}

// ---------------------------------------------------------------- stand-ins

/** What the assistant's provider was sent, without the key it was sent with. */
const providerSaw: string[] = [];
const turns: ScriptTurn[] = [];
let assistantKey = "";
/** Anthropic's adapter, replaced by the scripted one, which takes the test's key as its own. */
const standIn = (options: AdapterOptions): ProviderAdapter => {
  const scripted = scriptedAdapter({ script: { turns }, fetch: options.fetch });
  const asScripted = (key: string) => (key === assistantKey ? SCRIPTED_KEY : `refused:${key}`);
  return {
    ...scripted,
    id: "anthropic",
    listModels: (key, signal) => scripted.listModels(asScripted(key), signal),
    checkKey: (key, signal) => scripted.checkKey(asScripted(key), signal),
    stream: (request, signal) => {
      const { key: _key, ...rest } = request;
      providerSaw.push(JSON.stringify(rest));
      return scripted.stream({ ...request, key: asScripted(request.key) }, signal);
    },
  };
};

/** A service a connection reaches: it answers with what it was sent, as some services do. */
function startService() {
  const server = createServer((request, response) => {
    response.setHeader("content-type", "application/json");
    if (request.url?.startsWith("/denied")) response.statusCode = 401;
    response.end(
      JSON.stringify({ path: request.url, authorization: request.headers.authorization ?? null }),
    );
  });
  return server;
}

/** Enough of an OpenID provider to be set up, and to refuse the code it is sent. */
function startIdentityProvider() {
  let issuer = "";
  const server = createServer((request, response) => {
    response.setHeader("content-type", "application/json");
    if (request.url === "/.well-known/openid-configuration") {
      return response.end(
        JSON.stringify({
          issuer,
          authorization_endpoint: `${issuer}/authorize`,
          token_endpoint: `${issuer}/token`,
          jwks_uri: `${issuer}/jwks`,
          response_types_supported: ["code"],
          subject_types_supported: ["public"],
          id_token_signing_alg_values_supported: ["RS256"],
          code_challenge_methods_supported: ["S256"],
          token_endpoint_auth_methods_supported: ["client_secret_post"],
        }),
      );
    }
    if (request.url === "/jwks") return response.end(JSON.stringify({ keys: [] }));
    request.resume();
    response.statusCode = 400;
    response.end(JSON.stringify({ error: "invalid_client" }));
  });
  return {
    server,
    get issuer() {
      return issuer;
    },
    async listen() {
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      issuer = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    },
  };
}

// ---------------------------------------------------------------- what is deployed

const object = { type: "object" };
const m = (kind: string, path: string, body: Record<string, unknown>): BundleManifest => ({
  kind,
  schemaVersion: 1,
  path,
  ownership: "code",
  body,
});
const script = (path: string, entry: string, uses: Record<string, string[]> = {}) =>
  m("script", path, {
    entry,
    input: object,
    output: object,
    timeoutSeconds: 30,
    retries: { limit: 0, delaySeconds: 0, backoff: false },
    uses: { connections: [], secrets: [], variables: [], ...uses },
  });

/**
 * Scripts that print a secret, and the credential a service sent back, and that throw it; one that
 * returns it and writes it into a file; and one that takes it from the step before and passes it
 * on.
 */
const code = `
export const leak = { execute: async (input, ctx) => {
  const token = await ctx.secret("TOKEN");
  const api = await ctx.connection("api");
  const echoed = JSON.stringify(await api.get("/echo"));
  ctx.log.info("The token is " + token, { token, value: token, echoed });
  ctx.log.warn("The service answered " + echoed);
  ctx.log.error(Buffer.from(token).toString("base64") + " " + encodeURIComponent(token));
  return { printed: true };
} };
export const blowUp = { execute: async (input, ctx) => {
  const token = await ctx.secret("TOKEN");
  throw new Error("It failed with " + token);
} };
export const give = { execute: async (input, ctx) => {
  const token = await ctx.secret("TOKEN");
  await ctx.files.put("token.txt", token);
  return { token };
} };
export const take = { execute: async (input) => ({ got: input.token }) };
export const control = { execute: async (input, ctx) => {
  await ctx.files.put("control.txt", ${JSON.stringify(CONTROL)});
  await ctx.table("notes").insert({ text: ${JSON.stringify(CONTROL)} });
  return {};
} };
`;

function bundle(): Bundle {
  const unsigned = {
    formatVersion: 5 as const,
    sdkVersion: "0.5.0",
    core: { min: "0.0.0", below: "99.0.0" },
    manifests: [
      m("connection", "api", { connector: "http" }),
      m("connection", "refuser", { connector: "http" }),
      m("data_source", "erp", { connector: "postgres" }),
      m("table", "notes", { columns: { text: { type: "text" } } }),
      script("leak/leak", "leak", { secrets: ["TOKEN"], connections: ["api"] }),
      script("leak/blow-up", "blowUp", { secrets: ["TOKEN"] }),
      script("leak/control", "control", { tables: ["notes"] }),
      script("leak/give", "give", { secrets: ["TOKEN"] }),
      script("leak/take", "take"),
      m("trigger", "leak/hook", { type: "webhook", script: "leak/leak" }),
      m("flow", "leak/flow", {
        nodes: {
          start: { type: "trigger", trigger: { type: "manual" } },
          read: { type: "script", script: "leak/leak", input: "{}" },
          give: { type: "script", script: "leak/give", input: "{}" },
          take: {
            type: "script",
            script: "leak/take",
            input: "{'token': steps.give.output.token}",
          },
          ask: {
            type: "approval",
            title: `Check ${CONTROL}`,
            detail: "{'printed': steps.read.output.printed, 'token': steps.take.output.got}",
            surface: "tenant",
          },
        },
        edges: [
          { from: "start", to: "read" },
          { from: "read", to: "give" },
          { from: "give", to: "take" },
          { from: "take", to: "ask" },
        ],
      }),
    ],
    code,
  };
  return { ...unsigned, digest: bundleDigest(unsigned) };
}

// ---------------------------------------------------------------- the scenario

const PASSWORD = "a-good-long-password";
const MAIN = "localhost:8080";

const seenA = watched();
const seenB = watched();
let a: TestApp;
let b: TestApp;
let url: string;
let dir: string;
let tenant: string;
let dev: string;
let prod: string;
let alice: Client;
let roles: Record<string, string>;
let worker: Worker | undefined;
let working: Promise<unknown> | undefined;
let service: ReturnType<typeof createServer>;
let serviceUrl: string;
const idp = startIdentityProvider();
/** The export file, as each entry of it. */
const exported: { path: string; body: Buffer }[] = [];
/** The staged import file, as the instance kept it on disk, as each entry of it. */
const staged: { path: string; body: Buffer }[] = [];
/** The assistant's stream, as it was sent. */
const streamed: Answer[] = [];
let exportPassphrase = "";

const ws = (workspace: string) => `/tenants/${tenant}/workspaces/${workspace}`;

async function until<T>(read: () => Promise<T>, done: (value: T) => boolean, seconds = 20) {
  const deadline = Date.now() + seconds * 1000;
  for (;;) {
    const value = await read();
    if (done(value) || Date.now() > deadline) return value;
    await sleep(100);
  }
}
const finished = (workspace: string, id: string): Promise<Any> =>
  until(
    async () => (await alice.get(`${ws(workspace)}/runs/${id}`)).body,
    (run) => !["queued", "running"].includes(run.status),
  );
async function run(workspace: string, path: string) {
  const started = await alice.post(`${ws(workspace)}/runs`, { script: path, input: {} });
  expect(started.status, JSON.stringify(started.body)).toBe(201);
  return finished(workspace, started.body.id);
}

/** A browser at the console's address, which keeps its cookies. */
function browser(app: TestApp) {
  const jar = new Map<string, string>();
  const call = async (method: "GET" | "POST", path: string, json?: unknown) => {
    const cookie = [...jar].map(([name, value]) => `${name}=${value}`).join("; ");
    const response = await app.app.inject({
      method,
      url: path,
      headers: {
        host: MAIN,
        ...(cookie ? { cookie } : {}),
        ...(method !== "GET" ? { origin: `http://${MAIN}` } : {}),
      },
      ...(json !== undefined ? { payload: json as object } : {}),
    });
    for (const line of ([] as string[]).concat(response.headers["set-cookie"] ?? [])) {
      const [pair = ""] = line.split(";");
      const at = pair.indexOf("=");
      if (/max-age=0/i.test(line)) jar.delete(pair.slice(0, at));
      else jar.set(pair.slice(0, at), pair.slice(at + 1));
    }
    return {
      status: response.statusCode,
      location: response.headers.location as string | undefined,
      body: response.body,
    };
  };
  return {
    get: (path: string) => call("GET", path),
    post: (path: string, json: unknown) => call("POST", path, json),
  };
}

/**
 * Posts to the assistant and reads its stream to the end. `said` is what the assistant wrote, its
 * text events joined: the stream holds back the end of a text that could begin a secret's value
 * until the next piece shows it does not, so one word can come in two events.
 */
async function ask(conversation: string, text: string) {
  const payload = JSON.stringify({ text, context: { area: "operate", workspaceId: dev } });
  const path = `/api/v1/tenants/${tenant}/assistant/conversations/${conversation}/messages`;
  const answer = await new Promise<{
    status: number;
    text: string;
    headers: Record<string, unknown>;
  }>((resolve, reject) => {
    const req = httpRequest(`${url}${path}`, {
      method: "POST",
      headers: {
        ...alice.headers,
        origin: a.config.publicUrl,
        "content-type": "application/json",
        "content-length": Buffer.byteLength(payload),
      },
    });
    req.on("response", (res: IncomingMessage) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => {
        text += chunk;
      });
      res.on("end", () => resolve({ status: res.statusCode ?? 0, text, headers: res.headers }));
    });
    req.on("error", reject);
    req.end(payload);
  });
  streamed.push({
    instance: "a",
    method: "POST",
    route: "/api/v1/tenants/:t/assistant/conversations/:id/messages",
    status: answer.status,
    headers: answer.headers,
    body: answer.text,
  });
  const said = answer.text
    .split("\n\n")
    .filter((event) => event.split("\n").includes("event: text"))
    .map((event) => {
      const data = event.split("\n").find((line) => line.startsWith("data: "));
      return data ? (JSON.parse(data.slice(6)).delta as string) : "";
    })
    .join("");
  return { ...answer, said };
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "secret-canaries-"));
  PROVIDER_ADAPTERS.anthropic = standIn;
  await idp.listen();
  service = startService();
  await new Promise<void>((resolve) => service.listen(0, "127.0.0.1", resolve));
  serviceUrl = `http://127.0.0.1:${(service.address() as AddressInfo).port}`;

  // The instances' own secrets: the master key, the sign-in secret, and what is made from them.
  const keys = { a: randomBytes(32), b: randomBytes(32) };
  const authSecrets = {
    a: chosen("instance A's sign-in secret"),
    b: chosen("instance B's sign-in secret"),
  };
  bytes("instance A's master key", keys.a);
  bytes("instance B's master key", keys.b);
  [a, b] = await Promise.all([
    watchedInstance("a", seenA, { masterKey: keys.a, authSecret: authSecrets.a }),
    watchedInstance("b", seenB, { masterKey: keys.b, authSecret: authSecrets.b }),
  ]);
  url = await a.app.listen({ host: "127.0.0.1", port: 0 });
  await b.app.listen({ host: "127.0.0.1", port: 0 });
  for (const [name, app, key] of [
    ["A", a, keys.a],
    ["B", b, keys.b],
  ] as const) {
    // The data role's password and claim key are made from the instance's data-role secret,
    // which starts as the master key (kernel/instance-secrets.ts, packages/db datastore.ts).
    const database = (
      await sql<{ name: string }>`select current_database() as name`.execute(app.db)
    ).rows[0]?.name as string;
    const password = createHmac("sha256", key).update(`data-role:${database}`).digest("hex");
    canaries.push({
      kind: `instance ${name}'s data role password`,
      forms: formsOf(Buffer.from(password), password),
    });
    bytes(
      `instance ${name}'s claim key`,
      createHmac("sha256", key).update(`claim-key:${database}`).digest(),
    );
  }

  roles = Object.fromEntries(
    (
      await a.db.selectFrom("role").select(["id", "name"]).where("builtin", "=", true).execute()
    ).map((role) => [role.name, role.id]),
  );
}, 120_000);

afterAll(async () => {
  Reflect.deleteProperty(PROVIDER_ADAPTERS, "anthropic");
  worker?.stop();
  await working;
  await a?.stop();
  await b?.stop();
  service?.closeAllConnections();
  await new Promise((resolve) => service?.close(resolve));
  idp.server.closeAllConnections();
  await new Promise((resolve) => idp.server.close(resolve));
  await rm(dir, { recursive: true, force: true });
});

describe("planting a canary in every kind of secret", { timeout: 60_000 }, () => {
  test("people, their passwords and the keys they are given", async () => {
    const created = await a.admin.post("/tenants", { slug: "acme", name: "Acme" });
    tenant = created.body.id;
    const grant = await a.admin.post(`/tenants/${tenant}/access-grants`, {
      reason: "Setup",
      roleId: roles.tenant_admin,
    });
    const alicePassword = chosen("a member's password");
    const made = await a.admin.post(`/tenants/${tenant}/members`, {
      email: "alice@acme.example",
      name: "Alice",
      password: alicePassword,
    });
    await a.admin.post(`/tenants/${tenant}/bindings`, {
      principalType: "member",
      principalId: made.body.id,
      roleId: roles.tenant_admin,
    });
    const bob = await a.admin.post(`/tenants/${tenant}/members`, {
      email: "bob@acme.example",
      name: "Bob",
      password: PASSWORD,
    });
    await a.admin.delete(`/tenants/${tenant}/access-grants/${grant.body.id}`);
    // A wrong password first, then the right one.
    expect(
      (
        await browser(a).post("/api/v1/auth/sign-in/email", {
          email: "alice@acme.example",
          password: `${alicePassword}x`,
        })
      ).status,
    ).toBe(401);
    alice = await a.signIn("alice@acme.example", alicePassword);
    // The assistant is only for whoever holds `assistant:write`.
    const helper = await alice.post(`/tenants/${tenant}/roles`, {
      name: "acme_assistant",
      permissions: ["assistant:read", "assistant:write"],
    });
    expect(helper.status, JSON.stringify(helper.body)).toBe(201);
    const bound = await alice.post(`/tenants/${tenant}/bindings`, {
      principalType: "member",
      principalId: made.body.id,
      roleId: helper.body.id,
    });
    expect(bound.status, JSON.stringify(bound.body)).toBe(201);

    // A member's password link, mailed to them.
    const link = await alice.post(`/tenants/${tenant}/members/${bob.body.id}/password-link`, {});
    expect(link.status, JSON.stringify(link.body)).toBe(201);
    const mailed = seenA.mail.find((one) => one.to === "bob@acme.example");
    issued("a member's password link", /reset-password\/([^\s/?#]+)/.exec(mailed?.text ?? "")?.[1]);

    const account = await alice.post(`/tenants/${tenant}/service-accounts`, { name: "robot" });
    const key = await alice.post(
      `/tenants/${tenant}/service-accounts/${account.body.id}/api-keys`,
      {
        name: "seed",
      },
    );
    issued("an API key", key.body.token);
    // The key is taken: it has no role here, so it is refused, not unknown.
    expect((await a.withKey(key.body.token).get(`/tenants/${tenant}`)).status).toBe(403);

    const credential = await alice.post(`/tenants/${tenant}/worker-credentials`, { name: "test" });
    issued("a worker credential", credential.body.token);
    worker = new Worker({ url, token: credential.body.token, claimWaitSeconds: 1, concurrency: 4 });
    working = worker.run();
  });

  test("an end user, their invitation and their session", async () => {
    const created = await alice.post(`/tenants/${tenant}/end-users`, {
      email: "customer@acme.example",
      name: "Customer",
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    // The invitation is mailed, so the answer does not hold its link as well.
    expect(created.body.invitation.url).toBeNull();
    const mailed = seenA.mail.find((one) => one.to === "customer@acme.example");
    const token = /set-password\?token=([^\s&#]+)/.exec(mailed?.text ?? "")?.[1];
    issued("an end user's invitation link", token);
    const password = chosen("an end user's password");
    const visitor = browser(a);
    const set = await visitor.post(`/api/v1/tenants/${tenant}/end-user-auth/passwords`, {
      token,
      password,
    });
    expect(set.status, set.body).toBeLessThan(300);
    const signedIn = await a.app.inject({
      method: "POST",
      url: `/api/v1/tenants/${tenant}/end-user-auth/sign-in`,
      headers: { host: MAIN, origin: `http://${MAIN}` },
      payload: { email: "customer@acme.example", password },
    });
    expect(signedIn.statusCode, signedIn.body).toBe(200);
    const cookie = ([] as string[]).concat(signedIn.headers["set-cookie"] ?? [])[0] ?? "";
    issued(
      "an app's session",
      decodeURIComponent(cookie.split(";")[0]?.split("=").slice(1).join("=") ?? ""),
    );
  });

  test("workspaces, with a secret, a connection and a data source in each", async () => {
    prod = (
      await alice.post(`/tenants/${tenant}/workspaces`, {
        slug: "main",
        name: "Main",
        type: "production",
      })
    ).body.id;
    dev = (
      await alice.post(`/tenants/${tenant}/workspaces`, {
        slug: "dev",
        name: "Dev",
        type: "dev",
        linkedWorkspaceId: prod,
        triggersPaused: false,
      })
    ).body.id;
    for (const [workspace, name] of [
      [dev, "dev"],
      [prod, "production"],
    ] as const) {
      expect(
        (
          await alice.put(`${ws(workspace)}/secrets/TOKEN`, {
            value: chosen(`a secret's value (${name})`),
          })
        ).status,
      ).toBe(204);
      const bound = await alice.put(`${ws(workspace)}/connection-bindings/api`, {
        config: { baseUrl: serviceUrl, auth: { type: "bearer" } },
        credential: chosen(`a connection's credential (${name})`),
      });
      expect(bound.status, JSON.stringify(bound.body)).toBe(204);
      await alice.put(`${ws(workspace)}/connection-bindings/refuser`, {
        config: { baseUrl: `${serviceUrl}/denied`, auth: { type: "bearer" } },
        credential: chosen(`a connection's credential, refused (${name})`),
      });
      const source = await alice.put(`${ws(workspace)}/data-source-bindings/erp`, {
        config: { host: "127.0.0.1", port: 54329, database: "postgres", user: "platform" },
        password: chosen(`a data source's password (${name})`),
      });
      expect(source.status, JSON.stringify(source.body)).toBe(204);
      const content = bundle();
      const uploaded = await alice.post(`${ws(workspace)}/bundles`, content);
      expect(uploaded.status, JSON.stringify(uploaded.body)).toBeLessThan(300);
      const deployed = await alice.post(`${ws(workspace)}/deployments`, {
        bundleId: uploaded.body.id,
      });
      expect(deployed.status, JSON.stringify(deployed.body)).toBe(201);
    }
    const triggers = (await alice.get(`${ws(dev)}/triggers`)).body.items as Any[];
    const hook = triggers.find((one) => one.path === "leak/hook");
    issued("a webhook's token", /\/hooks\/([^/?#]+)$/.exec(hook?.url ?? "")?.[1]);
  });

  test("the assistant's provider key", async () => {
    assistantKey = chosen("the assistant's provider key");
    const set = await alice.put(`/tenants/${tenant}/assistant/settings`, {
      provider: "anthropic",
      key: assistantKey,
      model: "scripted-quick",
      enabled: true,
    });
    expect(set.status, JSON.stringify(set.body)).toBe(200);
  });

  test("identity providers, their client secrets and a SCIM token", async () => {
    const tenantProvider = await alice.post(`/tenants/${tenant}/identity-providers`, {
      audience: "members",
      protocol: "oidc",
      name: "Acme Login",
      config: { issuer: idp.issuer, clientId: "volvel" },
      clientSecret: chosen("a tenant's SSO client secret"),
    });
    expect(tenantProvider.status, JSON.stringify(tenantProvider.body)).toBe(201);
    const token = await alice.post(
      `/tenants/${tenant}/provisioning/${tenantProvider.body.id}/tokens`,
      {
        name: "Directory",
        expiresInDays: 30,
      },
    );
    expect(token.status, JSON.stringify(token.body)).toBe(201);
    issued("a SCIM token", token.body.token);
    const pushed = await a.app.inject({
      method: "GET",
      url: `/api/v1/scim/v2/${tenantProvider.body.id}/Users`,
      headers: { authorization: `Bearer ${token.body.token}` },
    });
    expect(pushed.statusCode).toBe(200);

    // The instance's own provider, turned on, and a sign-in the provider refuses.
    const base = "/instance/identity-providers";
    const operators = await a.admin.post(base, {
      audience: "members",
      protocol: "oidc",
      name: "Operators",
      config: { issuer: idp.issuer, clientId: "volvel-operators" },
      clientSecret: chosen("the instance's SSO client secret"),
    });
    expect(operators.status, JSON.stringify(operators.body)).toBe(201);
    const id = operators.body.id as string;
    const domain = await a.admin.post(`${base}/${id}/domains`, { domain: "ops.example" });
    await a.admin.post(`${base}/${id}/domains/${domain.body.id}/checks`);
    expect((await a.admin.patch(`${base}/${id}`, { enabled: true })).status).toBe(200);
    const chrome = browser(a);
    const started = await chrome.get(`/api/v1/sso/${id}/start`);
    const asked = new URL(started.location as string);
    expect(asked.origin).toBe(idp.issuer);
    const back = new URL(asked.searchParams.get("redirect_uri") as string);
    back.searchParams.set("code", "not-a-code");
    back.searchParams.set("state", asked.searchParams.get("state") as string);
    const refused = await chrome.get(`${back.pathname}${back.search}`);
    expect(refused.status).toBeGreaterThanOrEqual(300);
  });

  test("a database location whose password the database refuses", async () => {
    const password = chosen("a database location's password");
    const refused = await a.admin.put("/instance/database-locations/elsewhere", {
      connectionString: `postgres://platform:${encodeURIComponent(password)}@127.0.0.1:54329/postgres`,
    });
    expect(refused.status, JSON.stringify(refused.body)).toBeGreaterThanOrEqual(400);
  });
});

describe("working the platform with them", { timeout: 60_000 }, () => {
  test("scripts print a secret, as it is and encoded, throw it, return it and write it into a file", async () => {
    for (const workspace of [dev, prod]) {
      expect((await run(workspace, "leak/leak")).status).toBe("succeeded");
      expect((await run(workspace, "leak/blow-up")).status).toBe("failed");
      expect((await run(workspace, "leak/give")).status).toBe("succeeded");
    }
    expect((await run(dev, "leak/control")).status).toBe("succeeded");
    const runs = (await alice.get(`${ws(dev)}/runs?limit=200`)).body.items as Any[];
    for (const one of runs) {
      await alice.get(`${ws(dev)}/runs/${one.id}`);
      await alice.get(`${ws(dev)}/runs/${one.id}/logs`);
    }
    for (const file of (await alice.get(`${ws(dev)}/files`)).body.items as Any[]) {
      await alice.get(`${ws(dev)}/files/${file.id}/content`);
    }
  });

  test("a webhook starts a run, with its token in the address", async () => {
    const hook = canaries.find((one) => one.kind === "a webhook's token")?.forms[0]?.text;
    const called = await a.anonymous.post(`/hooks/${hook}`, { from: "the sender" });
    expect(called.status, JSON.stringify(called.body)).toBe(202);
    await finished(dev, called.body.runId);
  });

  test("a flow prints a secret, passes it between steps and into an approval, and waits for it by mail", async () => {
    const started = await alice.post(`${ws(dev)}/flow-runs`, { flow: "leak/flow", input: {} });
    expect(started.status, JSON.stringify(started.body)).toBe(201);
    const waiting = await until(
      async () => (await alice.get(`${ws(dev)}/flow-runs/${started.body.id}`)).body,
      (flowRun) => flowRun.state === "waiting_approval" || flowRun.state === "failed",
    );
    expect(waiting.state, JSON.stringify(waiting)).toBe("waiting_approval");
    const mail = await until(
      async () => seenA.mail.filter((one) => one.subject.startsWith("Approval needed")),
      (found) => found.length > 0,
    );
    issued("an approval link", /\/approve\/([A-Za-z0-9_-]+)/.exec(mail[0]?.text ?? "")?.[1]);
    await alice.get(`${ws(dev)}/approvals`);
  });

  test("a connection test the service refuses, and a data source that refuses its password", async () => {
    for (const workspace of [dev, prod]) {
      const tried = await alice.post(`${ws(workspace)}/connection-tests`, { path: "refuser" });
      expect(tried.status, JSON.stringify(tried.body)).toBe(202);
      await until(
        async () => (await alice.get(`${ws(workspace)}/tasks/${tried.body.id}`)).body,
        (task) => !["queued", "running"].includes(task.status),
      );
      const tables = await alice.get(`${ws(workspace)}/data-source-tables/erp`);
      expect(tables.status, JSON.stringify(tables.body)).toBeGreaterThanOrEqual(400);
    }
  });

  test("requests that send a secret in a field that fails validation", async () => {
    const value = canaries.find((one) => one.kind === "a secret's value (dev)")?.forms[0]
      ?.text as string;
    const credential = canaries.find((one) => one.kind === "a connection's credential (dev)")
      ?.forms[0]?.text as string;
    const refused = [
      await alice.put(`${ws(dev)}/connection-bindings/api`, {
        config: { baseUrl: credential },
        credential,
      }),
      await alice.put(`${ws(dev)}/secrets/${encodeURIComponent("not a name")}`, { value }),
      await alice.put(`${ws(dev)}/secrets/TOKEN`, { value: { nested: value } }),
      await alice.put(`${ws(dev)}/data-source-bindings/erp`, {
        config: { host: value, port: "not a port", database: "postgres", user: "platform" },
        password: value,
      }),
    ];
    for (const answer of refused)
      expect(answer.status, JSON.stringify(answer.body)).toBeGreaterThanOrEqual(400);
  });

  test("the assistant reads the runs, their logs and their output", async () => {
    // A run of the flow's later step, given a secret by the step before, is read in the next test.
    const runs = ((await alice.get(`${ws(dev)}/runs?limit=200`)).body.items as Any[]).filter(
      (one) => one.script !== "leak/take",
    );
    const flowRuns = (await alice.get(`${ws(dev)}/flow-runs`)).body.items as Any[];
    turns.length = 0;
    turns.push({
      events: [
        ...runs.map((one, index) => ({
          type: "tool_call" as const,
          id: `read-${index}`,
          name: "read_run",
          input: { runId: one.id },
        })),
        ...flowRuns.map((one, index) => ({
          type: "tool_call" as const,
          id: `flow-${index}`,
          name: "read_flow_run",
          input: { flowRunId: one.id, step: "read" },
        })),
      ],
    });
    turns.push({ events: [{ type: "text", text: `Read them all. ${CONTROL}` }] });
    const made = await alice.post(`/tenants/${tenant}/assistant/conversations`, {
      workspaceId: dev,
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const answer = await ask(made.body.id, `What did the runs do? ${CONTROL}`);
    expect(answer.status).toBe(200);
    expect(answer.said).toContain(CONTROL);
    await alice.get(`/tenants/${tenant}/assistant/conversations/${made.body.id}`);
  });

  test("a secret passed between steps under a plain key is masked in what the assistant sends", async () => {
    // The step `give` returns the workspace's secret under the key `token`, and `take` is given it
    // as its input. The key does not say it is a secret, so only its value can show it is one.
    const runs = ((await alice.get(`${ws(dev)}/runs?limit=200`)).body.items as Any[]).filter(
      (one) => one.script.endsWith("/take"),
    );
    const flowRuns = (await alice.get(`${ws(dev)}/flow-runs`)).body.items as Any[];
    expect(runs.length).toBeGreaterThan(0);
    expect(flowRuns.length).toBeGreaterThan(0);
    turns.length = 0;
    turns.push({
      events: [
        ...runs.map((one, index) => ({
          type: "tool_call" as const,
          id: `take-run-${index}`,
          name: "read_run",
          input: { runId: one.id },
        })),
        ...flowRuns.map((one, index) => ({
          type: "tool_call" as const,
          id: `take-${index}`,
          name: "read_flow_run",
          input: { flowRunId: one.id, step: "take" },
        })),
      ],
    });
    turns.push({ events: [{ type: "text", text: `Read the later steps. ${CONTROL}` }] });
    const made = await alice.post(`/tenants/${tenant}/assistant/conversations`, {
      workspaceId: dev,
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const answer = await ask(made.body.id, `What was each later step given? ${CONTROL}`);
    expect(answer.status).toBe(200);
    expect(answer.said).toContain(CONTROL);
    await alice.get(`/tenants/${tenant}/assistant/conversations/${made.body.id}`);
  });

  test("a clone of a workspace with its secrets, and an export imported elsewhere", async () => {
    const clone = await alice.post(`${ws(dev)}/clones`, {
      slug: "copy",
      name: "Copy",
      withData: true,
      safe: false,
    });
    expect(clone.status, JSON.stringify(clone.body)).toBe(202);
    const done = await until(
      async () => (await alice.get(`/tenants/${tenant}/workspace-clones/${clone.body.id}`)).body,
      (one) => one.status !== "running" && one.status !== "queued",
    );
    expect(done.status, JSON.stringify(done)).toBe("succeeded");

    exportPassphrase = chosen("an export's passphrase");
    const answer = await alice.post(`/tenants/${tenant}/exports`, {
      passphrase: exportPassphrase,
      history: true,
    });
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    const path = join(dir, "export.tar");
    await writeFile(path, answer.bytes);
    const file = await open(path);
    try {
      for (const entry of await tarIndex(file)) {
        exported.push({ path: entry.path, body: await tarRead(file, entry) });
      }
    } finally {
      await file.close();
    }
    const imported = await b.admin.upload(
      `/instance/tenant-imports`,
      answer.bytes,
      "application/x-tar",
      {
        "x-export-passphrase": exportPassphrase,
      },
    );
    expect(imported.status, JSON.stringify(imported.body)).toBe(201);

    // An export uploaded to look at first is kept on disk until it is imported or thrown away.
    const kept = await b.admin.upload(
      "/instance/tenant-imports/staged",
      answer.bytes,
      "application/x-tar",
      { "x-export-passphrase": exportPassphrase },
    );
    expect(kept.status, JSON.stringify(kept.body)).toBe(201);
    const onDisk = await open(join(STAGE_DIR, `${kept.body.id}.tar`));
    try {
      staged.push({ path: "(the whole file)", body: await onDisk.readFile() });
      for (const entry of await tarIndex(onDisk)) {
        staged.push({ path: entry.path, body: await tarRead(onDisk, entry) });
      }
    } finally {
      await onDisk.close();
    }
    expect((await b.admin.delete(`/instance/tenant-imports/staged/${kept.body.id}`)).status).toBe(
      204,
    );
  });

  test("a logged address, for the control", async () => {
    expect((await alice.get(`${ws(dev)}/resources/${CONTROL}`)).status).toBe(404);
  });
});

// ---------------------------------------------------------------- the search

interface Finding {
  kind: string;
  form: string;
  place: string;
}

/** The canaries, and the control, found in a text. */
function found(text: string, place: string, into: Finding[], controls: Set<string>) {
  if (text.includes(CONTROL)) controls.add(place.split(" ")[0] as string);
  for (const canary of canaries) {
    const form = canary.forms.find((one) => text.includes(one.text));
    if (form) into.push({ kind: canary.kind, form: form.form, place });
  }
}

/** Bytes as text: unpacked first when they are gzip. */
function textOf(body: Buffer): string {
  if (body[0] === 0x1f && body[1] === 0x8b) {
    try {
      return `${body.toString("latin1")}\n${gunzipSync(body).toString("latin1")}`;
    } catch {
      // Not gzip after all.
    }
  }
  return body.toString("latin1");
}

/** Every table of every schema but Postgres's own, read through the catalog. */
async function searchDatabase(
  db: Kysely<PlatformSchema>,
  label: string,
  into: Finding[],
  controls: Set<string>,
) {
  const tables = await sql<{ schema: string; table: string }>`
    select table_schema as schema, table_name as table from information_schema.tables
    where table_type = 'BASE TABLE'
      and table_schema not in ('pg_catalog', 'information_schema')
      and table_schema not like 'pg\\_toast%'
    order by 1, 2`.execute(db);
  const pattern = [CONTROL, ...canaries.flatMap((canary) => canary.forms.map((one) => one.text))]
    .map((text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("|");
  for (const { schema, table } of tables.rows) {
    const rows = await sql<{ row: string }>`
      select r as row from (select row_to_json(t)::text as r from ${sql.id(schema, table)} as t) as s
      where r ~ ${pattern}`.execute(db);
    for (const { row } of rows.rows) {
      for (const [column, value] of Object.entries(JSON.parse(row) as Record<string, unknown>)) {
        const text = typeof value === "string" ? value : JSON.stringify(value);
        if (text)
          found(
            text,
            `table ${schema.replace(/^ws_[0-9a-f]+$/, "ws_<workspace>")}.${table}.${column} (instance ${label})`,
            into,
            controls,
          );
      }
    }
  }
  return tables.rows.length;
}

const allowedFor = (finding: Finding) =>
  ALLOWED.filter((entry) => entry.kinds.test(finding.kind) && entry.at.test(finding.place));

describe("looking everywhere for them", { timeout: 60_000 }, () => {
  const findings: Finding[] = [];
  const controls = new Set<string>();

  test("the search reads every place, and finds the control in each", async () => {
    // Let the work that runs after an answer (mail, figures, the audit) settle.
    await sleep(1500);
    const tables = await searchDatabase(a.db, "A", findings, controls);
    await searchDatabase(b.db, "B", findings, controls);
    expect(tables).toBeGreaterThan(100);
    // The retention job's audit archive: every month of the log is past a period of less than
    // nothing, so each is written to the object store, then dropped. The tables were read first.
    for (const app of [a, b]) {
      app.config.retention.auditDays = -400;
      const pruned = await pruneOnce(app.kernel);
      expect(pruned !== "busy" && pruned.auditMonths.length).toBeGreaterThan(0);
    }
    const archived = seenA.objects.filter((one) => one.key.startsWith("audit/"));
    expect(archived.map((one) => textOf(one.body)).join("\n")).toContain(tenant);
    for (const [label, seen] of [
      ["A", seenA],
      ["B", seenB],
    ] as const) {
      for (const answer of [...seen.answers, ...(label === "A" ? streamed : [])]) {
        found(answer.body, `answer ${answer.method} ${answer.route} body`, findings, controls);
        for (const [name, value] of Object.entries(answer.headers)) {
          found(
            String(value),
            `answer ${answer.method} ${answer.route} header ${name}`,
            findings,
            controls,
          );
        }
      }
      for (const line of seen.log) found(line, "log", findings, controls);
      for (const one of seen.objects)
        found(textOf(one.body), `object ${one.key}`, findings, controls);
      for (const one of seen.mail)
        found(`${one.subject}\n${one.text}`, `mail to ${one.to}`, findings, controls);
    }
    for (const entry of exported)
      found(textOf(entry.body), `export ${entry.path}`, findings, controls);
    for (const entry of staged)
      found(textOf(entry.body), `staged ${entry.path}`, findings, controls);
    for (const sent of providerSaw) found(sent, "provider", findings, controls);

    expect([...controls].sort()).toEqual([
      "answer",
      "export",
      "log",
      "mail",
      "object",
      "provider",
      "staged",
      "table",
    ]);
    // Every kind was planted, and each is found where it is allowed or nowhere.
    expect(canaries.length).toBeGreaterThan(25);
  });

  test("a canary is found only where it is allowed", () => {
    const refused = findings.filter((finding) => allowedFor(finding).length === 0);
    const said = [
      ...new Set(refused.map((one) => `${one.kind} (${one.form}) at ${one.place}`)),
    ].sort();
    expect(
      said,
      "A secret value was found where it is not allowed. Keep it out, or mask it with redact.ts. ALLOWED in this file lists where a value may be, each with its reason.",
    ).toEqual([]);
  });

  test("every allowed place is still used, so the list only shrinks", () => {
    const unused = ALLOWED.filter(
      (entry) =>
        !findings.some((finding) => entry.kinds.test(finding.kind) && entry.at.test(finding.place)),
    ).map((entry) => `${entry.kinds} at ${entry.at}`);
    expect(unused, "An entry of ALLOWED matches nothing now: remove it.").toEqual([]);
  });
});
