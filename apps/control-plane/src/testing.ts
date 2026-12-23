import { randomBytes, randomUUID } from "node:crypto";
import {
  prepareTools,
  SCRIPTED_KEY,
  type ScriptedModelOptions,
  scriptedAdapter,
  translateSchema,
} from "@volvel/assistant";
import { Database, sql } from "@volvel/db";
import { createTestDatabase } from "@volvel/db/testing";
import { SDK_VERSION } from "@volvel/sdk";
import type { RouteOptions } from "fastify";
import { buildApp, describeApi as describe } from "./app.js";
import type { Config, LogLevel } from "./config.js";
import { assistantTools, toolSpec } from "./kernel/assistant/tools.js";
import { PROVIDER_ADAPTERS } from "./kernel/assistant.js";
import { recentAuthLog } from "./kernel/auth.js";
import { check, checkMany } from "./kernel/authorize.js";
import { bootstrapAdmin } from "./kernel/bootstrap.js";
import { createWorkerCredential, seeWorker } from "./kernel/execution/workers.js";
import { convertPipelineFiles } from "./kernel/folder-files.js";
import type { WorkspaceRef } from "./kernel/http.js";
import { removeDueObjects } from "./kernel/object-removal.js";
import { TELEMETRY_OFF } from "./kernel/telemetry.js";
import { type Caller, workspaceTools } from "./kernel/tools/workspace-tools.js";
import { MemoryObjectStore, type ObjectStore } from "./storage.js";

type App = Awaited<ReturnType<typeof buildApp>>;

/**
 * Names a row rule may not compare a column with: a person's attribute is a plain name, lowercase
 * letters, digits and _, starting with a letter, at most 63 characters.
 */
export const NOT_PLAIN_NAMES = ["a b", "Region", "1st", "o'neil", "a$b c", "a".repeat(64)];

export const ADMIN = { email: "operator@example.com", password: "operator-password-1" };

export function testConfig(overrides: Partial<Config> = {}): Config {
  return {
    databaseUrl: "",
    s3: {
      endpoint: undefined,
      region: "us-east-1",
      bucket: "test",
      accessKeyId: "test",
      secretAccessKey: "test",
      forcePathStyle: true,
    },
    host: "127.0.0.1",
    port: 0,
    logLevel: "silent",
    publicUrl: "http://localhost:8080",
    authSecret: randomBytes(32).toString("hex"),
    masterKey: randomBytes(32),
    masterKeySecondary: undefined,
    bootstrapAdmin: ADMIN,
    managedWorkers: false,
    workerHostToken: undefined,
    metricsWorkspaceLabels: true,
    metricsToken: undefined,
    telemetry: TELEMETRY_OFF,
    managedWorkerUser: "same",
    retention: {
      runsDays: 30,
      eventsDays: 30,
      refusalsDays: 7,
      auditDays: 400,
      figuresDays: 90,
      assistantDays: 90,
    },
    // The tests' stand-in services listen on this machine.
    egressAllow: { networks: ["127.0.0.0/8", "::1/128"], hosts: ["localhost"] },
    trustedProxies: 1,
    // Most suites sign in far more often than a person would. The limits are tested on their own.
    authLimits: false,
    consoleDir: undefined,
    screensDir: undefined,
    appsUrl: undefined,
    contentSecurityPolicy: "enforce",
    mail: undefined,
    mailCaptureDir: undefined,
    assistantScriptsDir: undefined,
    limits: {
      runSlots: undefined,
      runMemoryFloorMb: undefined,
      managedWorkersMax: undefined,
      databasePoolSize: 10,
      dataPoolSize: 10,
      dataTenantConnections: undefined,
      dataStatementTimeoutMs: 15_000,
      sqlStatementTimeoutMs: 15_000,
      modelPoolSize: 2,
      modelStatementTimeoutMs: 300_000,
      modelRowsMost: 1_000_000,
      backfillSlicesMost: 366,
      sourceSchemaReadHours: 6,
      modelTempFileLimitMb: 1024,
      modelRunsAtOnce: 2,
      modelRunsPerReplica: 2,
      landingSessionMbMost: 2048,
      landingPoolSize: 2,
      triggersPaused: false,
      scheduleBacklogLimit: 200,
      exportsAtOnce: 3,
      exportsPerTenant: 1,
      exportStallSeconds: 60,
      exportMaxMinutes: 30,
      assistantOff: false,
      assistantMaxSteps: 20,
      assistantAutoSteps: 25,
      assistantTurnSeconds: 300,
      assistantTrimAt: 40_000,
    },
    ...overrides,
  };
}

export interface ApiResponse {
  status: number;
  // biome-ignore lint/suspicious/noExplicitAny: test responses are inspected freely
  body: any;
  headers: Record<string, unknown>;
  /** The response exactly as sent, for answers that are not JSON. */
  bytes: Buffer;
}

/**
 * Saves a draft as a console editor does: it says which draft it saw, the revision there is now,
 * or none when there is no draft. A save that says nothing over a draft is refused.
 */
export async function putSeen(as: Client, url: string, body: Record<string, unknown>) {
  const seen = await as.get(url);
  return as.put(url, {
    ...body,
    ...(seen.status === 200 && body.revision === undefined && !body.create
      ? { revision: (seen.body as { revision: number }).revision }
      : {}),
  });
}

export interface Client {
  get(url: string): Promise<ApiResponse>;
  post(url: string, body?: unknown): Promise<ApiResponse>;
  put(url: string, body?: unknown): Promise<ApiResponse>;
  patch(url: string, body?: unknown): Promise<ApiResponse>;
  delete(url: string): Promise<ApiResponse>;
  /** Sends bytes as the request body, as a file upload does. */
  upload(
    url: string,
    content: Buffer | string,
    contentType: string,
    extraHeaders?: Record<string, string>,
    method?: "POST" | "PUT",
  ): Promise<ApiResponse>;
  /** The headers it sends, such as its session cookie, for requests made some other way. */
  readonly headers: Record<string, string>;
}

/** The database location every tenant is given with `tablesInOwnDatabase`. */
const OWN_LOCATION = "own-tables";

/** A running app on a throwaway database, with the first operator admin created. */
export async function startTestApp(
  options: {
    storage?: ObjectStore;
    config?: Partial<Config>;
    /** The core version the instance reports. Default 1.2.3. */
    version?: string;
    /** Faster queue supervision, for tests that wait on timeouts. */
    queue?: { superviseIntervalSeconds?: number; heartbeatSeconds?: number };
    /**
     * Runs on the empty database before it is migrated: for tests that start
     * from the database an earlier version left behind.
     */
    prepare?: (database: Database) => Promise<void>;
    /** The size of the platform's connection pool. Default 6. */
    maxConnections?: number;
    /** Logs at this level to `stream`, for a test that reads what the instance logs. */
    log?: { level: LogLevel; stream: { write(line: string): void } };
    /** Called with the app before it is ready: to add hooks, for a test that watches every answer. */
    beforeReady?: (app: App) => void;
    /**
     * Every tenant made here keeps its tables in a database location, and the instance's own
     * database has no catalog of tables at all: code that asks it for a tenant's tables fails,
     * instead of finding none and going on as if there were none.
     */
    tablesInOwnDatabase?: boolean;
  } = {},
) {
  const testDb = await createTestDatabase();
  const ownDb = options.tablesInOwnDatabase ? await createTestDatabase() : undefined;
  const database = new Database({
    connectionString: testDb.connectionString,
    // Many test files run at once against one server, each with several pools.
    maxConnections: options.maxConnections ?? 6,
    ...(options.queue ? { queue: options.queue } : {}),
  });
  await options.prepare?.(database);
  await database.migrate();
  await database.queue.start();
  const routes: RouteOptions[] = [];
  const config = testConfig(options.config);
  const storage = options.storage ?? new MemoryObjectStore();
  const app = await buildApp({
    database,
    storage,
    version: options.version ?? "1.2.3",
    config,
    onRoute: (route) => routes.push(route),
    ...(options.log ? { logLevel: options.log.level, logStream: options.log.stream } : {}),
  });
  options.beforeReady?.(app);
  await convertPipelineFiles(database.router.platform(), app.log);
  await bootstrapAdmin(app.kernel, app.log);
  await app.kernel.data.platform();
  await app.ready();
  const db = database.router.platform();

  /** Mutating routes that were called successfully and left an audit entry. */
  const audited = new Set<string>();
  /** Mutating calls that succeeded without leaving an audit entry. Must stay empty. */
  const unaudited: string[] = [];

  async function auditCount() {
    const result = await sql<{ count: string }>`select count(*) from audit_entry`.execute(db);
    return Number(result.rows[0]?.count);
  }

  function client(headers: Record<string, string>): Client {
    const call = async (
      method: string,
      url: string,
      body?: unknown,
      contentType?: string,
      extraHeaders: Record<string, string> = {},
    ): Promise<ApiResponse> => {
      // Webhooks are public and are recorded on the run they start, not in the audit log.
      const mutating = method !== "GET" && !url.startsWith("/hooks/");
      const before = mutating ? await auditCount() : 0;
      const response = await app.inject({
        method: method as "GET",
        url: `/api/v1${url}`,
        headers: {
          origin: config.publicUrl,
          ...headers,
          ...(contentType ? { "content-type": contentType } : {}),
          ...extraHeaders,
        },
        ...(body === undefined ? {} : { payload: body as object }),
      });
      if (mutating && response.statusCode < 400) {
        const route = `${method} ${response.raw.req.url}`;
        const pattern = `${method} ${matchedRoute(method, `/api/v1${url}`)}`;
        if ((await auditCount()) > before) audited.add(pattern);
        else unaudited.push(route);
      }
      let parsed: unknown = null;
      if (response.body !== "") {
        try {
          parsed = response.json();
        } catch {
          parsed = response.body;
        }
      }
      return {
        status: response.statusCode,
        body: parsed,
        headers: response.headers,
        bytes: response.rawPayload,
      };
    };
    return {
      get: (url) => call("GET", url),
      post: (url, body) =>
        call(
          "POST",
          url,
          ownDb && url === "/tenants"
            ? { dataLocation: OWN_LOCATION, ...(body as object) }
            : (body ?? {}),
        ),
      put: (url, body) => call("PUT", url, body),
      patch: (url, body) => call("PATCH", url, body ?? {}),
      delete: (url) => call("DELETE", url),
      upload: (url, content, contentType, extraHeaders, method = "POST") =>
        call(method, url, content, contentType, extraHeaders),
      headers,
    };
  }

  /** The registered route pattern a URL falls under. */
  function matchedRoute(method: string, url: string): string {
    const path = url.split("?")[0] as string;
    const match = routes.find((route) => {
      if (!([] as string[]).concat(route.method).includes(method)) return false;
      const pattern = route.url
        .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
        .replace(/:\w+/g, "[^/]+")
        .replace(/\*$/, ".+");
      return new RegExp(`^${pattern}$`).test(path);
    });
    return match?.url ?? path;
  }

  async function signIn(email: string, password: string): Promise<Client> {
    let response = await app.inject({
      method: "POST",
      url: "/api/v1/auth/sign-in/email",
      headers: { origin: config.publicUrl },
      payload: { email, password },
    });
    if (response.statusCode !== 200) {
      // A correct password has been refused under load, rarely. Say all that can be known of it.
      const stored = await sql<{ password: string | null; n: string }>`
        select a.password, (select count(*) from member_account b where b.member_id = m.id) as n
        from member m left join member_account a on a.member_id = m.id and a.provider_id = 'credential'
        where m.email = ${email.toLowerCase()}
      `.execute(db);
      const hash = stored.rows[0]?.password ?? "";
      const hasher = (await app.kernel.auth.$context).password;
      const again = await Promise.all(
        [1, 2, 3].map(() => hasher.verify({ hash, password }).catch((error) => String(error))),
      );
      const retry = await app.inject({
        method: "POST",
        url: "/api/v1/auth/sign-in/email",
        headers: { origin: config.publicUrl },
        payload: { email, password },
      });
      const said = `Sign-in failed for ${email}: ${response.statusCode} ${response.body}. The authentication library said: ${recentAuthLog().join(" | ") || "nothing"}. Stored hash: ${hash.length} characters, ${hash
        .split(":")
        .map((part) => part.length)
        .join(
          "+",
        )}, accounts ${stored.rows[0]?.n}. Checked again directly: ${again.join(", ")}. Tried again over HTTP: ${retry.statusCode}. Password sent: ${password.length} characters.`;
      if (retry.statusCode !== 200) throw new Error(said);
      // Under the full run a correct password is refused once in a great while, and taken a
      // moment later. Why is not known: the hash on record is right, and hashing gives the same
      // answer however many run at once. The second answer is used, and this is said out loud so
      // that it is seen and counted. It is an open finding in the phase record.
      console.warn(`\nA CORRECT PASSWORD WAS REFUSED ONCE, THEN TAKEN. ${said}\n`);
      response = retry;
    }
    const cookies = ([] as string[]).concat(response.headers["set-cookie"] ?? []);
    return client({ cookie: cookies.map((cookie) => cookie.split(";")[0]).join("; ") });
  }

  const operator = await signIn(ADMIN.email, ADMIN.password);
  if (ownDb) {
    const put = await operator.put(`/instance/database-locations/${OWN_LOCATION}`, {
      connectionString: ownDb.connectionString,
    });
    if (put.status !== 204) throw new Error(`The location was refused: ${put.bytes}`);
    for (const table of ["data_table", "data_column"]) {
      await sql`alter table ${sql.table(table)} rename to ${sql.id(`${table}_not_here`)}`.execute(
        db,
      );
    }
  }

  return {
    app,
    kernel: app.kernel,
    database,
    db,
    /** The database that holds the tenants' tables and the catalog of them. */
    tables: ownDb ? (await app.kernel.data.location(OWN_LOCATION)).owner : db,
    config,
    routes,
    audited,
    unaudited,
    anonymous: client({}),
    admin: operator,
    signIn,
    withKey: (token: string) => client({ authorization: `Bearer ${token}` }),
    /** A client that sends these headers, for callers that are neither a member nor a key. */
    withHeaders: (headers: Record<string, string>) => client(headers),
    /** Every mutating route under `prefixes` that no test called successfully with an audit entry. */
    unexercised(include: (route: string) => boolean) {
      return (
        routes
          .filter((route) => route.url.startsWith("/api/v1/"))
          .flatMap((route) =>
            ([] as string[]).concat(route.method).map((method) => `${method} ${route.url}`),
          )
          .filter((route) => !/^(GET|HEAD|OPTIONS) /.test(route))
          // A batch route does each item through a route that is checked on its own;
          // batch.test.ts exercises the batch routes.
          .filter((route) => !/\/(batch|batch-discard)$/.test(route))
          .filter(include)
          .filter((route) => !audited.has(route))
      );
    },
    async stop() {
      await app.close();
      await database.close();
      await testDb.drop();
      await ownDb?.drop();
    },
  };
}

export type TestApp = Awaited<ReturnType<typeof startTestApp>>;

/** The password `tenantWith` gives each person it makes. */
export const TENANT_PASSWORD = "a-good-long-password";

/**
 * A tenant, with these people as its tenant admins (directly), and a client signed in as each.
 * The operator opens a grant to make them and closes it after, as an operator setting up a
 * tenant would: the operator has no access to the tenant when it returns.
 */
export async function tenantWith(t: TestApp, slug: string, who: string[]) {
  const roleId = (
    await t.db
      .selectFrom("role")
      .select("id")
      .where("builtin", "=", true)
      .where("name", "=", "tenant_admin")
      .executeTakeFirstOrThrow()
  ).id;
  const id = (await t.admin.post("/tenants", { slug, name: slug })).body.id as string;
  const grant = await t.admin.post(`/tenants/${id}/access-grants`, { reason: "Setup", roleId });
  const members: Record<string, string> = {};
  for (const name of who) {
    const made = await t.admin.post(`/tenants/${id}/members`, {
      email: `${name}@${slug}.example`,
      name,
      password: TENANT_PASSWORD,
    });
    members[name] = made.body.id;
    await t.admin.post(`/tenants/${id}/bindings`, {
      principalType: "member",
      principalId: made.body.id,
      roleId,
    });
  }
  await t.admin.delete(`/tenants/${id}/access-grants/${grant.body.id}`);
  const clients: Record<string, Client> = {};
  for (const name of who) {
    clients[name] = await t.signIn(`${name}@${slug}.example`, TENANT_PASSWORD);
  }
  return { id, members, clients };
}

/**
 * Every worker of a tenant's pool is gone, and was last seen this long ago, until `back` is called.
 *
 * To set `last_seen_at` back is not enough after a worker is stopped. The worker drops its open
 * claim, but the server may not have read that claim yet: it then records the worker as seen now,
 * and a read waits 30 seconds for it. So the pool's credentials are revoked, and a worker of a
 * credential nobody holds is the one last seen. A claim that arrives late changes nothing.
 */
export async function poolGone(
  t: TestApp,
  pool: { tenantId: string; pool: string | null },
  agoMs: number,
) {
  const at = new Date();
  await t.db
    .updateTable("worker_credential")
    .set({ revoked_at: at })
    .where("tenant_id", "=", pool.tenantId)
    .where("pool", "is not distinct from", pool.pool)
    .where("revoked_at", "is", null)
    .execute();
  const { row } = await createWorkerCredential(t.db, { ...pool, name: "gone" });
  const scope = {
    credentialId: row.id,
    tenantId: pool.tenantId,
    workspaceId: null,
    pool: pool.pool,
  };
  await seeWorker(t.kernel, scope, randomUUID());
  await t.db
    .updateTable("worker")
    .set({ last_seen_at: new Date(Date.now() - agoMs) })
    .where("credential_id", "=", row.id)
    .execute();
  return {
    /** The pool's one live credential, for a test that has another worker of it seen. */
    scope,
    /** The pool's own credentials work again, and the worker that was gone is forgotten. */
    async back() {
      await t.db.deleteFrom("worker_credential").where("id", "=", row.id).execute();
      await t.db
        .updateTable("worker_credential")
        .set({ revoked_at: null })
        .where("tenant_id", "=", pool.tenantId)
        .where("revoked_at", "=", at)
        .execute();
    },
  };
}

/** A tool as it is listed: by MCP, or to a provider for the assistant. */
export interface ListedTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

/**
 * The tools a member has in a workspace: as MCP lists them, and as a provider is given them for
 * the assistant (#370), checked as the member is. For a test that measures them on a real
 * repository's resources.
 */
export async function toolListsOf(
  t: TestApp,
  memberId: string,
  workspace: WorkspaceRef,
): Promise<{ mcp: ListedTool[]; assistant: ListedTool[] }> {
  const listed = ({ name, description, inputSchema }: ListedTool) => ({
    name,
    description,
    inputSchema,
  });
  const mcp = await workspaceTools(t.kernel, memberCaller(t, memberId), workspace, {
    via: "mcp",
    mask: "others",
  });
  const assistant = await assistantToolsOf(t, memberId, workspace);
  return {
    mcp: mcp.map(listed),
    assistant: prepareTools(assistant.map(toolSpec), translateSchema).tools.map(listed),
  };
}

/**
 * The assistant's tools for a member in a workspace, to call: for a test that measures what they
 * answer on a real repository (#372). Nothing they would write is written.
 */
export function assistantToolsOf(t: TestApp, memberId: string, workspace: WorkspaceRef) {
  return assistantTools(t.kernel, memberCaller(t, memberId), workspace, {
    conversationId: "00000000-0000-0000-0000-000000000000",
    tenantId: workspace.tenantId,
  });
}

/** A member as a tool is called by them, checked as they are; nothing is written. */
function memberCaller(t: TestApp, memberId: string): Caller {
  const principal = { type: "member" as const, id: memberId };
  return {
    principal,
    allowed: async (permission, target) =>
      (await check(t.db, principal, permission, target)).allowed,
    allowedMany: async (permission, targets) =>
      (await checkMany(t.db, principal, permission, targets)).map((one) => one.allowed),
    authorize: async () => undefined,
    mutate: async () => {
      throw new Error("Nothing is written here.");
    },
  };
}

/** The API's OpenAPI description, made with no database to connect to. */
/**
 * The version a release gives the instance, which the SDK carries: a test that deploys a bundle
 * the real SDK built starts its instance at this, or the bundle's core range refuses it once a
 * release moves the minor version (0.6.0's bundles ask for a core from 0.6.0).
 */
export const CORE_VERSION: string = SDK_VERSION;

export const describeApi = (version = "0.0.0", config: Partial<Config> = {}) =>
  describe({ version, config: testConfig(config) });
export { DEFAULT_THEME, themeCss } from "./kernel/apps/theme.js";

/** What one step of the assistant was sent: the spec's call, as the provider package is given it. */
export type AssistantCall = Parameters<NonNullable<ScriptedModelOptions["onCall"]>>[0];

/**
 * Puts a scripted stand-in in place of Anthropic's adapter, for a test in another package: every
 * step is answered with `text`, and `onCall` is given what the step was sent. Anthropic is then
 * set up with `key`. Returns what puts the real adapter back.
 */
export function standInForAnthropic(onCall: (call: AssistantCall) => void, text = "Done.") {
  const real = PROVIDER_ADAPTERS.anthropic;
  PROVIDER_ADAPTERS.anthropic = (options) => ({
    ...scriptedAdapter({
      script: { turns: [{ events: [{ type: "text", text }] }] },
      fetch: options.fetch,
      onCall,
    }),
    id: "anthropic",
  });
  return {
    key: SCRIPTED_KEY,
    restore: () => {
      if (real) PROVIDER_ADAPTERS.anthropic = real;
      else Reflect.deleteProperty(PROVIDER_ADAPTERS, "anthropic");
    },
  };
}

/** Does something while the file storage refuses each removal. */
export async function whileStorageRefuses<T>(t: TestApp, act: () => Promise<T>): Promise<T> {
  const { storage } = t.kernel;
  const remove = storage.remove;
  storage.remove = async () => {
    throw new Error("The store does not answer.");
  };
  try {
    return await act();
  } finally {
    storage.remove = remove;
  }
}

/** Runs the background step on every file that is still to be removed, without its wait. */
export async function removeWhatIsLeft(t: TestApp) {
  await t.db
    .updateTable("object_removal")
    .set({ not_before: new Date(0) })
    .execute();
  await removeDueObjects(t.kernel);
}
