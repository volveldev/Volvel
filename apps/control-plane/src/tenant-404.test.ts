import { newId, sql } from "@volvel/db";
import * as fc from "fast-check";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { type ApiResponse, type Client, startTestApp, type TestApp } from "./testing.js";
import {
  builtinRoles,
  SEED_PASSWORD,
  type SeededTenant,
  SLOTS,
  type Slot,
  seedTenant,
} from "./testing-seed.js";

/**
 * SECURITY.md promises that a request for another tenant's resource answers 404. This holds it
 * for every route the API has, read from the API's own description, rather than route by route.
 *
 * Tenants A and B are seeded alike (`testing-seed.ts`), with names that differ. A caller who
 * belongs to A calls each route with B's identifiers in one of three ways:
 *   - `tenant`: B's tenant, and B's identifiers for everything else;
 *   - `workspace`: A's tenant, B's workspace, and B's identifiers for the rest;
 *   - `resource`: A's tenant and workspace, and B's identifier for some of the rest.
 * The answer is a 404 in the shape of `problem.ts`. It is the answer an identifier that never
 * existed gets (the "ghost"), so it says nothing of what B has. A write changes nothing of B's,
 * writes no audit entry and queues nothing. The same call with A's own identifiers does not
 * answer 404 for A's admin, so a route that answers 404 to everyone does not pass by accident.
 *
 * A caller who may not do what the route does in A is refused by its standing in A before any
 * identifier past the tenant is looked at: 403 for B's identifier and for a ghost alike. That
 * says nothing of B, and is allowed for every caller but A's admin, who may do everything in A.
 * A's end user is no one in B, and is answered there as a caller who is not signed in is. A name
 * of B's used in A's own workspace (a path, a secret's name) is A's to use: a read with it is
 * answered as a name A never had, or with what A has by it, never with what B has.
 *
 * The exceptions are in lists below, each entry with its reason: routes out of the property by
 * kind, routes the seed cannot reach yet (`UNCOVERED`), routes that answer every tenant alike
 * (`OPEN_TO_ANYONE`, `THE_CALLERS_OWN`), refusals before the tenant is read, and what an operator
 * reaches anywhere. Each list only shrinks.
 *
 * Every route is called in each way that applies by every caller of A, in a fixed order. Then
 * fast-check picks the caller, the route, the way, which identifiers are B's, and the order, for
 * `RUNS` runs from a fixed seed. The nightly run (`GITHUB_EVENT_NAME=schedule`) picks a random
 * seed and runs more, and prints the seed; `TENANT_404_SEED` and `TENANT_404_RUNS` replay a run.
 * A failure names the route, the caller, the address and the answer.
 */

// biome-ignore lint/suspicious/noExplicitAny: descriptions and bodies are inspected freely
type Any = any;

const NIGHTLY = process.env.GITHUB_EVENT_NAME === "schedule";
const SEED = Number(
  process.env.TENANT_404_SEED ?? (NIGHTLY ? Math.floor(Math.random() * 2 ** 31) : 444),
);
const RUNS = Number(process.env.TENANT_404_RUNS ?? (NIGHTLY ? 10_000 : 1000));

/**
 * The kinds of route the property is not about, by `x-access`, and why. A route of these kinds
 * names no tenant that a caller of another tenant could swap for its own.
 */
const NOT_TENANT_ROUTES: Record<string, string> = {
  public: "anyone may call it: there is no caller to hold apart from another tenant",
  "permission:instance":
    "the instance's own, needing a permission at the instance: only an operator holds one",
  worker: "a worker's, under the worker protocol: its credential names its tenant",
  "worker-host": "the worker host's, with the instance's token: it names no tenant",
  scim: "an identity provider's, with the token made for it: the token names its tenant",
  "signed-in":
    "a member's own account (`/me`, `/tenants`), where it names no tenant: one that does is in the property",
  "sign-in library":
    "the sign-in library's own routes (`/auth/...`), which declare no access and name no tenant",
};

/** Routes that decide access in their handler and name no tenant in their address, and why. */
const CUSTOM_WITHOUT_TENANT: Record<string, string> = {
  "POST /api/v1/mcp":
    "the instance's MCP server, for an instance account's key: each tool names its tenant and asks again",
  "GET /api/v1/app-token":
    "answers the app token in the header, which was made for one app of one tenant",
  "GET /api/v1/app-handoffs/start":
    "a member's own sign-in at the instance's address, handed to an app's host",
  "GET /api/v1/oauth/connections/callback":
    "the member who began a connection's sign-in, with the one-time state they were given",
};

/**
 * Routes of the property that this test cannot reach yet, and why. A route is here only while the
 * seed cannot fill its address or its same-tenant call does not get past a 404. The list only
 * shrinks: a route on it that the test can reach fails the test, so that it is taken off.
 */
const UNCOVERED: Record<string, string> = {
  "POST /api/v1/tenants/{t}/assistant/conversations/{id}/actions/{actionId}":
    "an action is one the assistant proposed in a reply, and the test runs no assistant",
  "POST /api/v1/tenants/{t}/assistant/conversations/{id}/actions/{actionId}/undo":
    "an action is one the assistant proposed in a reply, and the test runs no assistant",
  "DELETE /api/v1/tenants/{t}/workspaces/{w}/aliases/{*}":
    "an alias is left by a rename, which the seed does not make yet",
  "PUT /api/v1/tenants/{t}/workspaces/{w}/connection-group-members/{key}/{*}":
    "the seed deploys no connection group yet",
  "DELETE /api/v1/tenants/{t}/workspaces/{w}/connection-group-members/{key}/{*}":
    "the seed deploys no connection group yet",
  "GET /api/v1/tenants/{t}/workspaces/{w}/tasks/{id}":
    "a task is made by a worker's read or a code model's draft, and the test runs no worker",
  "GET /api/v1/tenants/{t}/workspaces/{w}/model-previews/{id}":
    "a preview is of a code model, whose draft a worker describes first, and the test runs no worker",
  "GET /api/v1/tenants/{t}/workspaces/{w}/extract-previews/{id}":
    "a preview needs a worker to have read the source's tables, and the test runs no worker",
  "GET /api/v1/tenants/{t}/workspaces/{w}/source-rows/{table}/{*}":
    "rows of a source system: the seed binds no source a test can reach",
  "POST /api/v1/tenants/{t}/workspaces/{w}/source-rows/{table}/{*}":
    "rows of a source system: the seed binds no source a test can reach",
  "GET /api/v1/tenants/{t}/workspaces/{w}/source-row/{table}/{key}/{*}":
    "rows of a source system: the seed binds no source a test can reach",
  "PATCH /api/v1/tenants/{t}/workspaces/{w}/source-row/{table}/{key}/{*}":
    "rows of a source system: the seed binds no source a test can reach",
  "POST /api/v1/tenants/{t}/workspaces/{w}/source-row-changes/{table}/{key}/{*}":
    "rows of a source system: the seed binds no source a test can reach",
  "DELETE /api/v1/tenants/{t}/workspaces/{w}/source-row/{table}/{key}/{*}":
    "rows of a source system: the seed binds no source a test can reach",
  "DELETE /api/v1/tenants/{t}/identity-providers/{p}/links/{l}":
    "a link is made when someone signs in through the provider, which the test does not do",
  "DELETE /api/v1/tenants/{t}/workspaces/{w}/widgets/{name}/versions/{version}":
    "the seed deploys no widget of its own yet: a widget's bundle carries its files",
};

/**
 * Routes whose same-tenant call answers A's admin 404, and why. The property holds for them, but
 * a 404 to B proves less where A is answered 404 too: each is a route the seed could grow to reach.
 */
const NOT_FOUND_IN_A: Record<string, string> = {
  "GET /api/v1/tenants/{t}/assistant/conversations/{id}/reply":
    "a reply is kept only while the assistant answers, and the test runs no assistant",
  "POST /api/v1/tenants/{t}/service-accounts/{id}/tool-calls":
    "a tool is a script offered to the account, and the seed offers none",
  "GET /api/v1/tenants/{t}/workspaces/{w}/docs/page/{*}": "the seed deploys no docs app",
  "GET /api/v1/tenants/{t}/workspaces/{w}/filter-options": "the seed's interface has no filter",
  "GET /api/v1/tenants/{t}/workspaces/{w}/widget-choices": "the seed's interface has no input",
  "POST /api/v1/tenants/{t}/workspaces/{w}/page-actions": "the seed's interface has no action",
  "POST /api/v1/tenants/{t}/workspaces/{w}/page-approvals":
    "the seed's interface has no widget that asks for approval",
  "GET /api/v1/tenants/{t}/workspaces/{w}/models/{*}":
    "the partitions of a partitioned model, and the seed's model has none",
  "POST /api/v1/tenants/{t}/workspaces/{w}/model-previews":
    "a preview is of a code model, whose draft a worker describes first, and the test runs no worker",
  "POST /api/v1/tenants/{t}/workspaces/{w}/table-purges": "the seed retires no table",
  "DELETE /api/v1/tenants/{t}/git-repository": "the seed connects no repository",
  "DELETE /api/v1/tenants/{t}/promotion-requests/{id}":
    "only the person who asked withdraws a request: to anyone else it is not there",
};

/** The identifiers that are the same in every tenant: not an identifier of B's. */
const CONSTANTS: Record<string, string> = {
  principalType: "member",
  preferenceKey: "columns:probe",
  iconSize: "192",
  docsPage: "start",
};

/** Which slot of the seed fills a parameter, by the address up to it. The first match wins. */
const PARAMETERS: [RegExp, Slot | keyof typeof CONSTANTS][] = [
  [/\/tenants\/\{t\}$/, "tenant"],
  [/\/workspaces\/\{w\}$/, "workspace"],
  [/\/identity-providers\/\{p\}$/, "identityProvider"],
  [/\/provisioning\/\{p\}$/, "identityProvider"],
  [/\/identity-providers\/\{p\}\/domains\/\{d\}$/, "identityProviderDomain"],
  [/\/provisioning\/\{p\}\/tokens\/\{id\}$/, "provisioningToken"],
  [/\/flow-runs\/\{id\}$/, "flowRun"],
  [/\/approvals\/\{node\}$/, "approvalNode"],
  [/\/conversations\/\{id\}$/, "conversation"],
  [/\/pipeline-runs\/\{id\}$/, "pipelineRun"],
  [/\/pipeline-runs\/\{id\}\/models\/\{modelRunId\}$/, "modelRun"],
  [/\/runs\/\{id\}$/, "run"],
  [/\/service-accounts\/\{id\}$/, "serviceAccount"],
  [/\/api-keys\/\{keyId\}$/, "apiKey"],
  [/\/promotion-requests\/\{id\}$/, "promotionRequest"],
  [/\/access\/releases\/\{id\}$/, "accessRelease"],
  [/\/groups\/\{g\}\/members\/\{memberId\}$/, "member"],
  [/\/members\/\{memberId\}$/, "member"],
  [/\/end-user-groups\/\{g\}\/members\/\{userId\}$/, "endUser"],
  [/\/end-user-groups\/\{g\}$/, "endUserGroup"],
  [/\/groups\/\{g\}$/, "group"],
  [/\/end-users\/\{userId\}$/, "endUser"],
  [/\/files\/\{id\}$/, "file"],
  [/\/domains\/\{id\}$/, "domain"],
  [/\/workspace-clones\/\{id\}$/, "workspaceClone"],
  [/\/worker-pools\/\{id\}$/, "workerPool"],
  [/\/worker-credentials\/\{id\}$/, "workerCredential"],
  [/\/tasks\/\{id\}$/, "task"],
  [/\/roles\/\{id\}$/, "role"],
  [/\/model-previews\/\{id\}$/, "modelPreview"],
  [/\/flow-samples\/\{id\}$/, "flowSample"],
  [/\/extract-previews\/\{id\}$/, "extractPreview"],
  [/\/draft-history\/\{id\}$/, "draftHistory"],
  [/\/bindings\/\{id\}$/, "binding"],
  [/\/audit\/\{id\}$/, "auditEntry"],
  [/\/access-grants\/\{id\}$/, "accessGrant"],
  [/\/access\/\{principalType\}$/, "principalType"],
  [/\/access\/\{principalType\}\/\{id\}$/, "member"],
  [/\/secrets\/\{name\}$/, "secret"],
  [/\/dashboards\/\{d\}$/, "dashboard"],
  [/\/preferences\/\{key\}$/, "preferenceKey"],
  [/\/icons\/\{size\}$/, "iconSize"],
  [/\/bundle-assets\/\{sha256\}$/, "bundleAsset"],
  [/\/row\/\{id\}$/, "row"],
  [/\/row\/\{id\}\/\{\*\}$/, "table"],
  [/\/row-changes\/\{id\}$/, "row"],
  [/\/row-changes\/\{id\}\/\{\*\}$/, "table"],
  [/\/docs\/page\/\{\*\}$/, "docsPage"],
  [/\/(resources|drift|move-effects|rename-effects|presence|script-source)\/\{\*\}$/, "script"],
  [/\/(drafts|draft-history)\/\{\*\}$/, "draft"],
  [/\/(flows|flow-layouts)\/\{\*\}$/, "flow"],
  [/\/folders\/\{\*\}$/, "folder"],
  [/\/interfaces\/\{\*\}$/, "app"],
  [/\/(aggregate|rows|rows-export|row-deletions|tables)\/\{\*\}$/, "table"],
  [/\/models\/(pauses\/)?\{\*\}$/, "model"],
  [/\/aliases\/\{\*\}$/, "alias"],
  [/\/connection-bindings\/\{\*\}$/, "connection"],
  [/\/data-source-[a-z]+\/\{\*\}$/, "dataSource"],
  [/\/queries\/saved\/\{\*\}$/, "query"],
  [/\/trigger-pauses\/\{\*\}$/, "trigger"],
  [/\/variable-values\/\{\*\}$/, "variable"],
];

type Way = "tenant" | "workspace" | "resource" | "body";

interface Operation {
  method: string;
  /** As the description writes it: `/api/v1/tenants/{t}/...`. */
  path: string;
  key: string;
  access: Any;
  /** The slot of each parameter, in order. */
  slots: string[];
  operation: Any;
}

interface CallerOf {
  name: string;
  client: Client;
}

let t: TestApp;
let a: SeededTenant;
let b: SeededTenant;
let operations: Operation[];
let callers: CallerOf[];
let jobTables: string[];
let platformTables: { table: string; by: "tenant_id" | "workspace_id" | "id" }[];

beforeAll(async () => {
  t = await startTestApp();
  a = await seedTenant(t, "alpha", "alpha");
  b = await seedTenant(t, "beta", "beta");
  operations = await describeOperations();
  callers = await callersOfA();
  jobTables = (
    await sql<{ name: string }>`
      select table_schema || '.' || table_name as name from information_schema.tables
      where table_name = 'job' and table_type = 'BASE TABLE'
    `.execute(t.db)
  ).rows.map((row) => row.name);
  platformTables = (
    await sql<{ table: string; by: "tenant_id" | "workspace_id" | "id" }>`
      select c.table_name as table,
        case when bool_or(c.column_name = 'tenant_id') then 'tenant_id'
             when bool_or(c.column_name = 'workspace_id') then 'workspace_id'
             else 'id' end as by
      from information_schema.columns c
      join information_schema.tables tb
        on tb.table_schema = c.table_schema and tb.table_name = c.table_name
      join pg_catalog.pg_class k on k.relname = c.table_name
        and k.relnamespace = 'public'::regnamespace
      where c.table_schema = 'public' and tb.table_type = 'BASE TABLE' and not k.relispartition
      group by c.table_name
    `.execute(t.db)
  ).rows.filter((row) => row.by !== "id");
}, 300_000);

afterAll(async () => {
  await t?.stop();
});

/** Every operation of the API, with what it needs and what fills each part of its address. */
async function describeOperations(): Promise<Operation[]> {
  const description = (await t.app.inject({ url: "/api/v1/openapi.json" })).json();
  const found: Operation[] = [];
  for (const [path, item] of Object.entries(description.paths as Record<string, Any>)) {
    for (const [method, operation] of Object.entries(item as Record<string, Any>)) {
      if (!["get", "post", "put", "patch", "delete"].includes(method)) continue;
      const slots: string[] = [];
      for (const match of path.matchAll(/\{([^}]+)\}/g)) {
        const upTo = path.slice(0, (match.index ?? 0) + match[0].length);
        const rule = PARAMETERS.find(([pattern]) => pattern.test(upTo));
        slots.push(rule ? rule[1] : `?${match[1]}`);
      }
      found.push({
        method: method.toUpperCase(),
        path,
        key: `${method.toUpperCase()} ${path}`,
        access: operation["x-access"],
        slots,
        operation,
      });
    }
  }
  return found;
}

/** The kind of route an operation is, for `NOT_TENANT_ROUTES`; undefined for one of the property. */
function outside(operation: Operation): string | undefined {
  const declared = operation.access;
  if (!declared) return "sign-in library";
  if (declared.kind === "permission") {
    return declared.scope === "instance" ? "permission:instance" : undefined;
  }
  if (declared.kind === "custom") {
    return operation.path.includes("{t}") ? undefined : "custom without a tenant";
  }
  if (declared.kind === "signed-in" && operation.path.includes("{t}")) return undefined;
  return declared.kind;
}

/** A's callers: each kind of principal that belongs to A, and an operator with a grant to A. */
async function callersOfA(): Promise<CallerOf[]> {
  const roles = await builtinRoles(t);
  const T = `/tenants/${a.id}`;
  const person = async (name: string, roleId?: string) => {
    const made = await a.admin.post(`${T}/members`, {
      email: `${name}@alpha.example`,
      name,
      password: SEED_PASSWORD,
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    if (roleId) {
      const bound = await a.admin.post(`${T}/bindings`, {
        principalType: "member",
        principalId: made.body.id,
        roleId,
      });
      expect(bound.status, JSON.stringify(bound.body)).toBe(201);
    }
    return t.signIn(`${name}@alpha.example`, SEED_PASSWORD);
  };
  const viewer = await person("vera", roles.viewer);
  const nobody = await person("nora");

  // A service account of A's, given everything in A, through an API key.
  const account = await a.admin.post(`${T}/service-accounts`, { name: "Caller" });
  await a.admin.post(`${T}/bindings`, {
    principalType: "service_account",
    principalId: account.body.id,
    roleId: roles.tenant_admin,
  });
  const key = await a.admin.post(`${T}/service-accounts/${account.body.id}/api-keys`, {
    name: "caller",
  });
  expect(key.status, JSON.stringify(key.body)).toBe(201);

  // An end user of A's, signed in to A's apps.
  const invited = await a.admin.post(`${T}/end-users`, { email: "eu@alpha.example", name: "Eu" });
  expect(invited.status, JSON.stringify(invited.body)).toBe(201);
  const token = new URL(invited.body.invitation.url).searchParams.get("token") as string;
  const set = await t.app.inject({
    method: "POST",
    url: `/portal/${a.slug}/set-password`,
    headers: {
      host: "localhost:8080",
      origin: "http://localhost:8080",
      "content-type": "application/x-www-form-urlencoded",
    },
    payload: new URLSearchParams({ token, password: SEED_PASSWORD }).toString(),
  });
  expect(set.statusCode, set.body).toBe(303);
  const signedIn = await t.app.inject({
    method: "POST",
    url: `/api/v1/tenants/${a.id}/end-user-auth/sign-in`,
    headers: { host: "localhost:8080", origin: "http://localhost:8080" },
    payload: { email: "eu@alpha.example", password: SEED_PASSWORD },
  });
  expect(signedIn.statusCode, signedIn.body).toBe(200);
  const cookie = ([] as string[])
    .concat(signedIn.headers["set-cookie"] ?? [])
    .map((line) => line.split(";")[0])
    .join("; ");

  // An operator with a grant to A, and none to B.
  const operator = await t.admin.post("/members", {
    email: "olga@ops.example",
    name: "Olga",
    password: SEED_PASSWORD,
  });
  await t.admin.post("/bindings", { memberId: operator.body.id, roleId: roles.operator_admin });
  const olga = await t.signIn("olga@ops.example", SEED_PASSWORD);
  const grant = await olga.post(`${T}/access-grants`, {
    reason: "Looking into a problem",
    roleId: roles.tenant_admin,
  });
  expect(grant.status, JSON.stringify(grant.body)).toBe(201);

  return [
    { name: ADMIN, client: a.admin },
    { name: "A's viewer", client: viewer },
    { name: "an A member with no role", client: nobody },
    { name: "A's service account, by its API key", client: t.withKey(key.body.token) },
    { name: END_USER, client: t.withHeaders({ cookie, host: "localhost:8080" }) },
    { name: OPERATOR, client: olga },
  ];
}

// ----- Calls -----

interface Call {
  operation: Operation;
  way: Way;
  /** The value of each parameter, in order. */
  values: string[];
  /** Which parameters are B's. */
  theirs: boolean[];
  /** The value of every slot for the rest of the call (its body and query): A's or B's. */
  context: Record<string, string>;
}

const valuesOf = (tenant: SeededTenant): Record<string, string> => ({
  ...CONSTANTS,
  ...(tenant.ids as Record<string, string>),
});

/** A value of the slot's kind that names nothing in any tenant. */
function ghostOf(slot: string): string {
  if (slot in CONSTANTS) return CONSTANTS[slot] as string;
  if (SLOTS[slot as Slot] === "uuid") return newId();
  if (slot === "secret") return `GHOST_${Math.random().toString(36).slice(2, 10).toUpperCase()}`;
  if (slot === "bundleAsset") return newId().replaceAll("-", "").padEnd(64, "0");
  if (slot === "approvalNode") return "ghost";
  return `ghost/none-${Math.random().toString(36).slice(2, 8)}`;
}

/** The parameters of an operation that differ between A and B: those a call can take from B. */
function swappable(operation: Operation): number[] {
  const ours = valuesOf(a);
  const theirs = valuesOf(b);
  return operation.slots
    .map((slot, index) => ({ slot, index }))
    .filter(({ slot }) => !(slot in CONSTANTS) && ours[slot] !== theirs[slot])
    .map(({ index }) => index);
}

/** The ways each operation of the property can be called with B's identifiers. */
function waysOf(operation: Operation): Way[] {
  const ways: Way[] = ["tenant"];
  if (operation.slots[1] === "workspace") ways.push("workspace");
  if (
    swappable(operation).some(
      (index) => !["tenant", "workspace"].includes(operation.slots[index] as string),
    )
  ) {
    ways.push("resource");
  }
  // B's identifiers in the body or the query, at A's own address.
  const named = (fill?: (values: Record<string, string>) => unknown) => (fill?.length ?? 0) > 0;
  if (named(BODIES[operation.key]) || named(QUERIES[operation.key])) ways.push("body");
  return ways;
}

/**
 * The call of an operation with B's identifiers, in a way. `pick` chooses which of the resource's
 * parameters are B's in the `resource` way: at least one is.
 */
function callOf(operation: Operation, way: Way, pick = 1): Call {
  const ours = valuesOf(a);
  const theirs = valuesOf(b);
  const open = swappable(operation).filter(
    (index) => !["tenant", "workspace"].includes(operation.slots[index] as string),
  );
  const chosen = new Set(
    way === "resource"
      ? open
          .filter((_, n) => (pick >> n) & 1)
          .concat(open.filter((_, n) => (pick >> n) & 1).length ? [] : [open[0] as number])
      : [],
  );
  const theirsAt = operation.slots.map((slot, index) => {
    if (!swappable(operation).includes(index)) return false;
    if (way === "tenant") return true;
    if (way === "workspace") return slot !== "tenant";
    if (way === "body") return false;
    return chosen.has(index);
  });
  const values = operation.slots.map((slot, index) =>
    theirsAt[index] ? (theirs[slot] as string) : (ours[slot] as string),
  );
  return {
    operation,
    way,
    values,
    theirs: theirsAt,
    context: way === "resource" ? ours : theirs,
  };
}

/** Every slot, as an identifier that never existed. */
const ghostContext = (): Record<string, string> =>
  Object.fromEntries(Object.keys(valuesOf(b)).map((slot) => [slot, ghostOf(slot)]));

/** The same call with an identifier that never existed wherever it has one of B's. */
function ghostCall(call: Call): Call {
  if (call.way === "body") return { ...call, context: ghostContext() };
  return {
    ...call,
    values: call.values.map((value, index) =>
      call.theirs[index] ? ghostOf(call.operation.slots[index] as string) : value,
    ),
  };
}

/** The same call with A's own identifiers. */
function ownCall(operation: Operation): Call {
  const ours = valuesOf(a);
  return {
    operation,
    way: "resource",
    values: operation.slots.map((slot) => ours[slot] as string),
    theirs: operation.slots.map(() => false),
    context: ours,
  };
}

/** The address of a call, under `/api/v1`. */
function addressOf(call: Call): string {
  let index = 0;
  const path = call.operation.path.replace(/^\/api\/v1/, "").replace(/\{[^}]+\}/g, (name) => {
    const value = call.values[index++] as string;
    return name === "{*}" ? value : encodeURIComponent(value);
  });
  const query = queryOf(call);
  return query ? `${path}?${query}` : path;
}

/** A value an operation's schema takes, the smallest it can be. */
function instance(schema: Any, name = ""): unknown {
  if (!schema || typeof schema !== "object") return {};
  if ("const" in schema) return schema.const;
  if (Array.isArray(schema.enum)) return schema.enum[0];
  if (schema.default !== undefined) return schema.default;
  if (Array.isArray(schema.examples) && schema.examples.length) return schema.examples[0];
  const branches = schema.anyOf ?? schema.oneOf;
  if (Array.isArray(branches)) {
    const usable = branches.find((one: Any) => one.type !== "null") ?? branches[0];
    return instance(usable, name);
  }
  if (Array.isArray(schema.allOf)) {
    return Object.assign({}, ...schema.allOf.map((one: Any) => instance(one, name)));
  }
  const type = Array.isArray(schema.type) ? schema.type[0] : schema.type;
  switch (type) {
    case "object": {
      const made: Record<string, unknown> = {};
      for (const key of schema.required ?? []) {
        made[key] = instance(schema.properties?.[key], key);
      }
      return made;
    }
    case "array":
      return Array.from({ length: schema.minItems ?? 0 }, () => instance(schema.items, name));
    case "integer":
    case "number":
      return schema.minimum ?? (schema.exclusiveMinimum ?? 0) + 1;
    case "boolean":
      return false;
    case "null":
      return null;
    case "string": {
      if (schema.format === "uuid") return newId();
      if (schema.format === "date-time") return new Date(Date.now() + 86_400_000).toISOString();
      if (schema.format === "email") return "someone@example.com";
      if (schema.pattern === "^[a-z0-9]+(-[a-z0-9]+)*$") return "probe";
      if (schema.pattern === "^[a-z][a-z0-9_]*$") return "probe";
      if (schema.pattern?.startsWith("^[a-z0-9][a-z0-9_-]*")) return "probe";
      if (schema.pattern === "^[A-Za-z_][A-Za-z0-9_]*$") return "PROBE";
      return "probe-value-long-enough"
        .padEnd(schema.minLength ?? 0, "x")
        .slice(0, schema.maxLength ?? 64);
    }
  }
  return {};
}

/** Bodies the schema alone does not make right, by operation: from the call's own values. */
const BODIES: Record<string, (values: Record<string, string>) => unknown> = {
  "POST /api/v1/tenants/{t}/approvals/batch": (values) => ({
    decision: "approve",
    approvals: [
      { workspaceId: values.workspace, flowRunId: values.flowRun, node: values.approvalNode },
    ],
  }),
  "POST /api/v1/tenants/{t}/workspaces/{w}/row-changes/{id}/{*}": () => ({
    values: { number: "probe" },
    from: { number: "O-1" },
  }),
  "POST /api/v1/tenants/{t}/roles": () => ({ name: "probe", permissions: ["table:read"] }),
  "POST /api/v1/tenants/{t}/workspaces/{w}/models/check-as": (values) => ({
    path: values.model,
    as: values.endUser,
  }),
  "PATCH /api/v1/tenants/{t}/assistant/conversations/{id}": () => ({ title: "Probe" }),
  "POST /api/v1/tenants/{t}/workspaces/{w}/runs": (values) => ({
    script: values.script,
    input: {},
  }),
  "POST /api/v1/tenants/{t}/workspaces/{w}/flow-runs": (values) => ({
    flow: values.flow,
    input: {},
  }),
  "POST /api/v1/tenants/{t}/workspaces/{w}/flow-samples": (values) => ({
    flow: values.flow,
    start: "start",
    name: "Probe",
    input: {},
  }),
  "POST /api/v1/tenants/{t}/workspaces/{w}/schedule-firings": (values) => ({
    path: values.trigger,
  }),
  "POST /api/v1/tenants/{t}/workspaces/{w}/events": (values) => ({
    name: values.event,
    payload: {},
  }),
  "POST /api/v1/tenants/{t}/workspaces/{w}/deployments": (values) => ({ bundleId: values.bundle }),
  "POST /api/v1/tenants/{t}/workspaces/{w}/connection-tests": (values) => ({
    path: values.connection,
  }),
  "POST /api/v1/tenants/{t}/workspaces/{w}/connection-oauth": (values) => ({
    path: values.connection,
  }),
  "POST /api/v1/tenants/{t}/workspaces/{w}/page-approvals": (values) => ({
    path: values.app,
    page: "main",
    widget: "list",
    id: values.row,
    decision: "approve",
  }),
  "POST /api/v1/tenants/{t}/workspaces/{w}/page-actions": (values) => ({
    of: "interface",
    path: values.app,
    page: "main",
    widget: "list",
    at: "on/click",
  }),
};

/** Queries an operation needs, by operation: from the call's own values. */
const QUERIES: Record<string, (values: Record<string, string>) => Record<string, string>> = {
  "GET /api/v1/tenants/{t}/workspaces/{w}/allowed": (values) => ({
    permissions: "resource:read,run:write",
    kind: "script",
    path: values.script as string,
  }),
  "GET /api/v1/tenants/{t}/service-accounts/{id}/tools": (values) => ({
    workspace: values.workspace as string,
  }),
  "GET /api/v1/tenants/{t}/workspaces/{w}/column-counts": (values) => ({
    table: values.table as string,
  }),
  "GET /api/v1/tenants/{t}/workspaces/{w}/column-values": (values) => ({
    table: values.table as string,
    column: "number",
  }),
  "GET /api/v1/tenants/{t}/workspaces/{w}/flow-samples": (values) => ({
    flow: values.flow as string,
    start: "start",
  }),
  "GET /api/v1/tenants/{t}/workspaces/{w}/widget-data": (values) => ({
    of: "interface",
    path: values.app as string,
    page: "main",
    widget: "list",
  }),
  "GET /api/v1/tenants/{t}/workspaces/{w}/filter-formats": (values) => ({
    of: "interface",
    path: values.app as string,
    page: "main",
  }),
  "GET /api/v1/tenants/{t}/workspaces/{w}/filter-options": (values) => ({
    of: "interface",
    path: values.app as string,
    page: "main",
    filter: "list",
  }),
  "GET /api/v1/tenants/{t}/workspaces/{w}/widget-choices": (values) => ({
    of: "interface",
    path: values.app as string,
    page: "main",
    widget: "list",
    input: "number",
    column: "number",
  }),
};

function queryOf(call: Call): string {
  const own = QUERIES[call.operation.key];
  if (own) return new URLSearchParams(own(call.context)).toString();
  const required = ((call.operation.operation.parameters ?? []) as Any[]).filter(
    (one) => one.in === "query" && one.required,
  );
  if (required.length === 0) return "";
  return new URLSearchParams(
    Object.fromEntries(required.map((one) => [one.name, String(instance(one.schema, one.name))])),
  ).toString();
}

function bodyOf(call: Call): { content: unknown; type?: string } | undefined {
  const own = BODIES[call.operation.key];
  if (own) return { content: own(call.context) };
  const content = call.operation.operation.requestBody?.content as Record<string, Any> | undefined;
  if (!content) return undefined;
  if (content["application/json"]) return { content: instance(content["application/json"].schema) };
  const [type = "application/octet-stream"] = Object.keys(content);
  return { content: Buffer.from("probe"), type };
}

/** Routes that answer with a stream that stays open: the same-tenant call sees it open. */
const STREAMS = new Set(["GET /api/v1/tenants/{t}/stream"]);

/** A call's answer, or an error that names it when none comes in 15 seconds. */
async function send(client: Client, call: Call, seconds = 15): Promise<ApiResponse> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () =>
        reject(
          new Error(
            `${call.operation.key} gave no answer in ${seconds} seconds: ${addressOf(call)}`,
          ),
        ),
      seconds * 1000,
    );
  });
  try {
    return await Promise.race([sendNow(client, call), late]);
  } finally {
    clearTimeout(timer);
  }
}

async function sendNow(client: Client, call: Call): Promise<ApiResponse> {
  const url = addressOf(call);
  const body = bodyOf(call);
  switch (call.operation.method) {
    case "GET":
      return client.get(url);
    case "DELETE":
      return client.delete(url);
    default: {
      const method = call.operation.method.toLowerCase() as "post" | "put" | "patch";
      if (body?.type) {
        return client.upload(
          url,
          body.content as Buffer,
          body.type,
          {},
          call.operation.method as "POST" | "PUT",
        );
      }
      return client[method](url, body?.content);
    }
  }
}

// ----- What B holds -----

/** B's rows, as one digest: every table that has a tenant or a workspace. */
async function fingerprintOfB(): Promise<string> {
  const parts = platformTables.map(({ table, by }) =>
    by === "tenant_id"
      ? sql`select ${table} as t, md5(x::text) as h from ${sql.table(table)} x where x.tenant_id = ${b.id}`
      : sql`select ${table} as t, md5(x::text) as h from ${sql.table(table)} x
            where x.workspace_id in (select id from workspace where tenant_id = ${b.id})`,
  );
  const union = sql.join(parts, sql` union all `);
  const result = await sql<{ digest: string | null; n: string }>`
    select md5(string_agg(t || ':' || h, ',' order by t, h)) as digest, count(*) as n from (${union}) rows
  `.execute(t.db);
  return `${result.rows[0]?.n}:${result.rows[0]?.digest}`;
}

/** Audit entries, but an operator's note that they reached A, which their grant writes. */
async function auditCount(): Promise<number> {
  const result = await sql<{ n: string }>`
    select count(*) as n from audit_entry
    where not (action = 'operator.access' and tenant_id = ${a.id})
  `.execute(t.db);
  return Number(result.rows[0]?.n);
}

/** Jobs queued that name B or one of its workspaces. */
async function jobsOfB(): Promise<number> {
  let total = 0;
  for (const table of jobTables) {
    const result = await sql<{ n: string }>`
      select count(*) as n from ${sql.raw(table)} where data::text like ${`%${b.id}%`}
        or data::text like ${`%${b.ids.workspace}%`}
    `.execute(t.db);
    total += Number(result.rows[0]?.n);
  }
  return total;
}

// ----- The property -----

const ADMIN = "A's tenant admin";
const OPERATOR = "an operator with a grant to A and none to B";
const END_USER = "A's end user, signed in to A's apps";

/**
 * What an operator reaches in any tenant by being an operator, and why: the property holds for
 * every other caller on these routes, and for the operator on every other route.
 */
function operatorsOwn(operation: Operation): string | undefined {
  if (operation.access?.scope === "tenant-or-instance") {
    return "declared `tenant-or-instance`: an operator manages every tenant's record and retention";
  }
  return OPERATORS_OWN[operation.key];
}

const OPERATORS_OWN: Record<string, string> = {
  "GET /api/v1/tenants/{t}/access-grants":
    "an operator reads every tenant's grants, as the tenant's admins read their own",
  "POST /api/v1/tenants/{t}/access-grants":
    "an operator opens a grant to any tenant, with a reason, and it is audited: that is what a grant is",
};

/**
 * Routes that refuse A's admin by what A's admin is, before any tenant is looked at, and why:
 * the answer is the same for B's identifiers as for ones that never existed, which the test
 * checks. Every other route answers A's admin 404.
 */
const REFUSED_BEFORE_THE_TENANT: Record<string, string> = {
  "POST /api/v1/tenants/{t}/access-grants":
    "an operator's own: only an operator holds `access_grant:write`, at the instance",
  "PUT /api/v1/tenants/{t}/end-user-auth/password": "an end user's own: a member is not one",
};

/**
 * Routes an app calls for anyone, signed in or not, and why. A caller of A is told no more of B
 * by them than anyone is: the answer has the status a caller who is not signed in is given, and
 * holds none of B's identifiers.
 */
const OPEN_TO_ANYONE: Record<string, string> = {
  "GET /api/v1/tenants/{t}/session":
    "says who is calling, as the tenant's apps see them, and whether the tenant lets people sign up",
  "POST /api/v1/tenants/{t}/end-user-auth/sign-out":
    "ends the sign-in to the tenant's apps that the request carries: with none, there is nothing to end",
  "GET /api/v1/tenants/{t}/workspaces/{w}/terms":
    "what the workspace's words mean, each only to whoever may use what it describes",
};

/**
 * Routes that answer every tenant with the caller's own, and why: a member's own settings, or what
 * the caller may see, which is nothing of B's. They answer B's identifiers as they answer ones
 * that never existed: the same status and the same body.
 */
const THE_CALLERS_OWN: Record<string, string> = {
  "GET /api/v1/tenants/{t}/me/groups": "the groups the caller is in: none of B's",
  "GET /api/v1/tenants/{t}/workspaces/{w}/allowed":
    "which of the permissions asked the caller holds there, from the caller's own grants",
  "GET /api/v1/tenants/{t}/search": "finds what the caller may see in the tenant: nothing of B's",
  "GET /api/v1/tenants/{t}/session/preferences":
    "a member's own settings, kept for the member wherever they open an app",
  "PUT /api/v1/tenants/{t}/session/preferences/{key}":
    "a member's own settings, kept for the member wherever they open an app",
  "DELETE /api/v1/tenants/{t}/session/preferences/{key}":
    "a member's own settings, kept for the member wherever they open an app",
};

/**
 * Routes that do a list of things, each through the route that does one, and answer 200 with how
 * each went: each of B's is answered 404 there.
 */
const BATCHES = new Set(["POST /api/v1/tenants/{t}/approvals/batch"]);

/** What an answer comes to: its status, and for a batch the status of each item. */
const outcome = (answer: ApiResponse) =>
  `${answer.status}${Array.isArray(answer.body?.results) ? ` ${(answer.body.results as { status: number }[]).map((one) => one.status).join(",")}` : ""}`;

/** An answer without what differs from one request to the next. */
const steady = (answer: ApiResponse) => {
  const {
    instance: _instance,
    requestId: _id,
    ...rest
  } = (answer.body ?? {}) as Record<string, unknown>;
  return `${answer.status} ${JSON.stringify(rest)}`;
};

/** B's identifiers that are rows' ids: one in an answer would be something of B's. */
function idsOfB(): string[] {
  return Object.entries(b.ids)
    .filter(([slot]) => SLOTS[slot as Slot] === "uuid")
    .map(([, value]) => value as string)
    .concat(b.adminId);
}

/** Whether the call names one of B's rows by its id, rather than only a name in A's workspace. */
const namesARowOfB = (call: Call) =>
  call.operation.slots.some((slot, index) => call.theirs[index] && SLOTS[slot as Slot] === "uuid");

/** What is wrong with the answer to a call with B's identifiers, or undefined when nothing is. */
async function judge(caller: CallerOf, call: Call): Promise<string | undefined> {
  if (caller.name === OPERATOR && operatorsOwn(call.operation)) return undefined;
  try {
    return await judgeNow(caller, call);
  } catch (error) {
    return String(error);
  }
}

async function judgeNow(caller: CallerOf, call: Call): Promise<string | undefined> {
  const writes = call.operation.method !== "GET";
  const before = writes
    ? { b: await fingerprintOfB(), audit: await auditCount(), jobs: await jobsOfB() }
    : undefined;
  const answer = await send(caller.client, call);
  const said = `${call.operation.key} (${call.way}) as ${caller.name}: ${addressOf(call)} answered ${answer.status} ${JSON.stringify(answer.body).slice(0, 300)}`;
  if (before) {
    if ((await fingerprintOfB()) !== before.b) return `${said}, and changed B's rows`;
    if ((await jobsOfB()) !== before.jobs) return `${said}, and queued a job for B`;
  }
  // The problem's `instance` repeats the address the caller sent; anything else of B's is B's.
  const { instance: _sent, ...rest } = (answer.body ?? {}) as Record<string, unknown>;
  const text = typeof answer.body === "object" ? JSON.stringify(rest) : String(answer.body);
  const sent = addressOf(call) + JSON.stringify(bodyOf(call)?.content ?? null);
  const shown = idsOfB().find((id) => text.includes(id) && !sent.includes(id));
  if (shown) return `${said}, which holds B's identifier ${shown}`;
  if (answer.status >= 500) return said;
  // A limit counts the caller's own calls, whatever they name.
  if (answer.status === 429) return undefined;

  if (call.way === "body") {
    // A's own address, with B's identifiers in what it is sent: answered as identifiers that
    // never existed are.
    const ghost = await send(caller.client, ghostCall(call));
    return outcome(ghost) === outcome(answer)
      ? undefined
      : `${said}, where identifiers that never existed were answered ${outcome(ghost)}`;
  }
  if (BATCHES.has(call.operation.key) && answer.status === 200) {
    const items = (answer.body?.results ?? []) as { status: number }[];
    return items.length > 0 && items.every((one) => one.status === 404)
      ? undefined
      : `${said}, where each of B's items is answered 404`;
  }
  if (!namesARowOfB(call)) {
    // Only names of B's, used in A's own workspace: they are A's to use. A write there is A's
    // own; a read is answered as a name A never had is.
    if (writes) return undefined;
    const ghost = await send(caller.client, ghostCall(call));
    if (ghost.status === answer.status) return undefined;
    // A has something by that name now, perhaps from a call before this one. It must be A's, not
    // what B has by the name.
    const theirs = await send(b.admin, {
      ...call,
      values: callOf(call.operation, "tenant").values,
    });
    if (theirs.status < 300 && steady(theirs) === steady(answer)) {
      return `${said}, which is what B has by that name`;
    }
    return undefined;
  }

  if (before && (await auditCount()) !== before.audit) return `${said}, and wrote an audit entry`;
  if (answer.status !== 404 && call.operation.key in THE_CALLERS_OWN) {
    const ghost = await send(caller.client, ghostCall(call));
    return steady(ghost) === steady(answer)
      ? undefined
      : `${said}, where an identifier that never existed was answered ${steady(ghost).slice(0, 200)}`;
  }
  if (answer.status !== 404 && call.operation.key in OPEN_TO_ANYONE) {
    const anyone = await send(t.anonymous, call);
    return anyone.status === answer.status
      ? undefined
      : `${said}, where a caller who is not signed in was answered ${anyone.status}`;
  }
  if (answer.status < 400) return said;
  const type = String(answer.headers["content-type"] ?? "");
  if (!type.startsWith("application/problem+json") || answer.body?.status !== answer.status) {
    return `${said}, not in the problem shape`;
  }
  if (answer.status === 404) return undefined;
  if (caller.name === END_USER && call.way === "tenant") {
    // Signed in to A's apps only: in B they are no one, and are answered as anyone is.
    const anyone = await send(t.anonymous, call);
    return anyone.status === answer.status && anyone.body?.code === answer.body?.code
      ? undefined
      : `${said}, where a caller who is not signed in was answered ${anyone.status} ${anyone.body?.code}`;
  }
  if (caller.name === ADMIN && !(call.operation.key in REFUSED_BEFORE_THE_TENANT)) return said;
  if (![401, 403].includes(answer.status)) return said;
  // A refusal by the caller's standing in A: the same for an identifier that never existed.
  const ghost = await send(caller.client, ghostCall(call));
  if (ghost.status !== answer.status || ghost.body?.code !== answer.body?.code) {
    return `${said}, where an identifier that never existed answered ${ghost.status} ${ghost.body?.code}`;
  }
  return undefined;
}

describe("every route answers another tenant's resource with 404", () => {
  test("every route is in the property, or out of it with its reason", () => {
    const unknown = operations
      .map((one) => ({ one, kind: outside(one) }))
      .filter(({ one, kind }) =>
        kind === "custom without a tenant"
          ? !(one.key in CUSTOM_WITHOUT_TENANT)
          : kind !== undefined && !(kind in NOT_TENANT_ROUTES),
      )
      .map(({ one, kind }) => `${one.key}: ${kind}`);
    expect(unknown, "say why the route is not one of a tenant's, or make it one").toEqual([]);
    const unfillable = (one: Operation) =>
      one.slots.some((slot) => slot.startsWith("?") || valuesOf(a)[slot] === undefined);
    const known = new Set(operations.map((one) => one.key));
    // The list only shrinks: a route the test can now fill, or that is gone, is taken off.
    const stale = Object.keys(UNCOVERED).filter(
      (key) =>
        !known.has(key) || !unfillable(operations.find((one) => one.key === key) as Operation),
    );
    expect(stale, "take these off UNCOVERED: the test can fill them now, or they are gone").toEqual(
      [],
    );
    const unfilled = operations
      .filter((one) => !outside(one) && !(one.key in UNCOVERED))
      .filter((one) =>
        one.slots.some((slot) => slot.startsWith("?") || valuesOf(a)[slot] === undefined),
      )
      .map(
        (one) =>
          `${one.key}: ${one.slots.filter((slot) => slot.startsWith("?") || valuesOf(a)[slot] === undefined).join(", ")}`,
      );
    expect(
      unfilled,
      "teach the seed (testing-seed.ts) and PARAMETERS to fill the route's address, or add it to UNCOVERED with why",
    ).toEqual([]);
  });

  test("each caller of A is answered 404 for each route, in each way it can name B", async () => {
    const wrong: string[] = [];
    for (const caller of callers) {
      for (const operation of covered()) {
        for (const way of waysOf(operation)) {
          const found = await judge(caller, callOf(operation, way));
          if (found) wrong.push(found);
        }
      }
    }
    expect(wrong).toEqual([]);
  }, 600_000);

  test("the property holds for any caller of A, any route, any of B's identifiers, in any order", async () => {
    const calls = covered().flatMap((operation) =>
      waysOf(operation).map((way) => ({ operation, way })),
    );
    console.log(
      `tenant-404: seed ${SEED}, ${RUNS} runs over ${calls.length} calls of ${covered().length} routes. Replay: TENANT_404_SEED=${SEED} TENANT_404_RUNS=${RUNS}`,
    );
    const byName = new Map(calls.map((one) => [`${one.operation.key} (${one.way})`, one]));
    const callerByName = new Map(callers.map((one) => [one.name, one]));
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...byName.keys()),
        fc.constantFrom(...callerByName.keys()),
        fc.integer({ min: 1, max: 255 }),
        async (route, caller, pick) => {
          const { operation, way } = byName.get(route) as (typeof calls)[number];
          const found = await judge(
            callerByName.get(caller) as CallerOf,
            callOf(operation, way, pick),
          );
          if (found) throw new Error(found);
        },
      ),
      { seed: SEED, numRuns: RUNS, endOnFailure: true },
    );
  }, 600_000);

  // Last: these change A.
  test("the same calls with A's own identifiers are not answered 404 for A's admin", async () => {
    const admin = callers.find((one) => one.name === ADMIN) as CallerOf;
    const order = (one: Operation) =>
      one.method === "GET" ? 0 : one.method !== "DELETE" ? 1 : 2 + 100 - one.path.split("/").length;
    const wrong: string[] = [];
    for (const operation of covered().sort(
      (x, y) => order(x) - order(y) || x.key.localeCompare(y.key),
    )) {
      const call = ownCall(operation);
      if (STREAMS.has(operation.key)) {
        // It stays open, so its answer has not come by then: an answer that did is a refusal.
        const opened = await send(admin.client, call, 2).then(
          (answer) => answer.status !== 404,
          () => true,
        );
        if (!opened) wrong.push(`${operation.key}: ${addressOf(call)} answered 404`);
        continue;
      }
      const answer = await send(admin.client, call);
      if (operation.key in NOT_FOUND_IN_A) {
        if (answer.status !== 404) {
          wrong.push(`${operation.key} answered ${answer.status}: take it off NOT_FOUND_IN_A`);
        }
        continue;
      }
      if (answer.status === 404) {
        wrong.push(
          `${operation.key}: ${addressOf(call)} answered 404 ${JSON.stringify(answer.body?.detail)}`,
        );
      }
    }
    expect(
      wrong,
      "a route that answers 404 to its own tenant proves little: seed what it needs, or add it to NOT_FOUND_IN_A with why",
    ).toEqual([]);
  }, 600_000);
});

/** The operations of the property this test can reach. */
function covered(): Operation[] {
  return operations.filter((one) => !outside(one) && !(one.key in UNCOVERED));
}
