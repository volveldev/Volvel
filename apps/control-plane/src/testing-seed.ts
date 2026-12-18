import { createHash } from "node:crypto";
import { bundleDigest } from "@volvel/manifest";
import { generate } from "selfsigned";
import { type Client, type TestApp, tenantWith } from "./testing.js";

/**
 * One tenant with one of each kind of thing the API can make, made through the API as its admin
 * would make it, and the identifier of each, by the name a route's address gives it (`SLOTS`).
 * For the tests that hold a promise for every route or every place a value can land: two tenants
 * seeded alike, with names that differ, so that a name found in the other tenant is its own.
 *
 * What the seed could not make is said in `missing`, with why: a test lists it, and a change that
 * stops the seed making something it made is seen there.
 */
export interface SeededTenant {
  id: string;
  slug: string;
  /** The folder every resource it deploys is in: different in each tenant, so names differ too. */
  folder: string;
  /** The tenant admin who made it all. */
  admin: Client;
  adminId: string;
  /** Every identifier the seed made, by its slot. */
  ids: Partial<Record<Slot, string>>;
  /** What the seed tried to make and could not, with the answer it was given. */
  missing: Partial<Record<Slot, string>>;
}

/**
 * The kinds of identifier a route's address takes, by slot. A UUID slot is a row's id; a name
 * slot is a path or a name inside the workspace.
 */
export const SLOTS = {
  tenant: "uuid",
  workspace: "uuid",
  /** The production workspace the main one is linked to. */
  prod: "uuid",
  member: "uuid",
  group: "uuid",
  role: "uuid",
  binding: "uuid",
  accessGrant: "uuid",
  accessRelease: "uuid",
  serviceAccount: "uuid",
  apiKey: "uuid",
  endUser: "uuid",
  endUserGroup: "uuid",
  identityProvider: "uuid",
  identityProviderDomain: "uuid",
  provisioningToken: "uuid",
  domain: "uuid",
  workerPool: "uuid",
  workerCredential: "uuid",
  conversation: "uuid",
  auditEntry: "uuid",
  run: "uuid",
  flowRun: "uuid",
  pipelineRun: "uuid",
  modelRun: "uuid",
  modelPreview: "uuid",
  extractPreview: "uuid",
  task: "uuid",
  file: "uuid",
  flowSample: "uuid",
  draftHistory: "uuid",
  promotionRequest: "uuid",
  workspaceClone: "uuid",
  dashboard: "uuid",
  bundle: "uuid",
  row: "uuid",
  bundleAsset: "name",
  secret: "name",
  script: "name",
  flow: "name",
  approvalNode: "name",
  table: "name",
  model: "name",
  query: "name",
  variable: "name",
  connection: "name",
  connectionGroup: "name",
  dataSource: "name",
  trigger: "name",
  event: "name",
  app: "name",
  folder: "name",
  draft: "name",
  alias: "name",
} as const;
export type Slot = keyof typeof SLOTS;

const PASSWORD = "a-good-long-password";

/** The roles every instance has, by name. */
export async function builtinRoles(t: TestApp): Promise<Record<string, string>> {
  const rows = await t.db
    .selectFrom("role")
    .select(["id", "name"])
    .where("builtin", "=", true)
    .execute();
  return Object.fromEntries(rows.map((role) => [role.name, role.id]));
}

const sha256 = (content: Buffer | string) => createHash("sha256").update(content).digest("hex");

/**
 * Seeds a tenant. `slug` names it; `folder` is the folder its resources are deployed in, and the
 * start of its secret's and its workspaces' names.
 */
export async function seedTenant(t: TestApp, slug: string, folder: string): Promise<SeededTenant> {
  const roles = await builtinRoles(t);
  const made = await tenantWith(t, slug, ["admin"]);
  const admin = made.clients.admin as Client;
  const ids: SeededTenant["ids"] = { tenant: made.id };
  const missing: SeededTenant["missing"] = {};
  const T = `/tenants/${made.id}`;

  /** Keeps what a call made, by slot, or why it could not be made. */
  async function keep(
    slot: Slot,
    call: () => Promise<{ status: number; body: unknown }>,
    pick: (body: Record<string, unknown>) => unknown = (body) => body.id,
  ): Promise<string | undefined> {
    try {
      const answer = await call();
      const value =
        answer.status < 300 ? pick((answer.body ?? {}) as Record<string, unknown>) : undefined;
      if (typeof value === "string" && value !== "") {
        ids[slot] = value;
        return value;
      }
      missing[slot] = `${answer.status} ${JSON.stringify(answer.body).slice(0, 300)}`;
    } catch (error) {
      missing[slot] = String(error);
    }
    return undefined;
  }

  // ----- The tenant's people and their access -----
  // Access released from a set, first: a release removes what the tenant has and the set lacks.
  await keep("accessRelease", () =>
    admin.post(`${T}/access/releases`, {
      resources: [
        { kind: "end_user_group", key: `${folder}-students`, body: { title: "Students" } },
      ],
    }),
  );
  // A developer, given the developer role in the workspace below: asks for promotions.
  await keep("member", () =>
    admin.post(`${T}/members`, {
      email: `dana@${slug}.example`,
      name: "Dana",
      password: PASSWORD,
    }),
  );
  // The assistant is only for whoever holds `assistant:write`, which no wildcard gives.
  const helper = await admin.post(`${T}/roles`, {
    name: `${folder}_assistant`,
    permissions: ["assistant:read", "assistant:write"],
  });
  await admin.post(`${T}/bindings`, {
    principalType: "member",
    principalId: made.members.admin,
    roleId: helper.body?.id,
  });
  await keep("group", () => admin.post(`${T}/groups`, { name: `${folder} desk` }));
  if (ids.group && ids.member) await admin.put(`${T}/groups/${ids.group}/members/${ids.member}`);
  await keep("role", () =>
    admin.post(`${T}/roles`, { name: `${folder}_reader`, permissions: ["table:read"] }),
  );
  await keep("serviceAccount", () =>
    admin.post(`${T}/service-accounts`, { name: `${folder} robot` }),
  );
  await keep("apiKey", () =>
    admin.post(`${T}/service-accounts/${ids.serviceAccount}/api-keys`, { name: "seed" }),
  );
  await keep(
    "endUser",
    () => admin.post(`${T}/end-users`, { email: `customer@${slug}.example`, name: "Customer" }),
    (body) => (body.endUser as { id?: string } | undefined)?.id,
  );
  await keep("endUserGroup", () =>
    admin.post(`${T}/end-user-groups`, { name: `${folder} customers` }),
  );
  if (ids.endUserGroup && ids.endUser) {
    await admin.put(`${T}/end-user-groups/${ids.endUserGroup}/members/${ids.endUser}`);
  }
  await keep("workerPool", () => admin.post(`${T}/worker-pools`, { name: `${folder}-lan` }));
  await keep("workerCredential", () =>
    admin.post(`${T}/worker-credentials`, { name: `${folder} worker` }),
  );

  // ----- Workspaces, and what is deployed in them -----
  await keep("prod", () =>
    admin.post(`${T}/workspaces`, { slug: `${folder}-prod`, name: "Prod", type: "production" }),
  );
  const workspace = await keep("workspace", () =>
    admin.post(`${T}/workspaces`, { slug: `${folder}-dev`, name: "Dev", type: "dev" }),
  );
  const W = `${T}/workspaces/${workspace}`;
  if (ids.prod) await admin.patch(W, { linkedWorkspaceId: ids.prod });
  await keep("binding", () =>
    admin.post(`${T}/bindings`, {
      principalType: "member",
      principalId: ids.member,
      roleId: roles.developer,
    }),
  );

  const at = (name: string) => `${folder}/${name}`;
  const drafts: [string, string, number, Record<string, unknown>][] = [
    [
      at("orders"),
      "table",
      1,
      { columns: { number: { type: "text" }, amount: { type: "number" } } },
    ],
    [
      at("greet"),
      "script",
      1,
      {
        input: { type: "object" },
        output: { type: "object" },
        timeoutSeconds: 30,
        retries: { limit: 0, delaySeconds: 0, backoff: false },
        uses: { connections: [], secrets: [], variables: [] },
        source: {
          language: "typescript",
          code: "export default { execute: async () => ({ hello: 1 }) };",
        },
      },
    ],
    [
      at("refund"),
      "flow",
      1,
      {
        nodes: {
          start: { type: "trigger", trigger: { type: "manual" } },
          ask: { type: "approval", title: "Refund", surface: "tenant" },
          done: { type: "set", values: { refunded: "true" } },
        },
        edges: [
          { from: "start", to: "ask" },
          { from: "ask", to: "done", output: "approved" },
        ],
      },
    ],
    [at("by_number"), "model", 1, { sql: `select number from "${at("orders")}"` }],
    [at("open"), "query", 1, { sql: "select 1 as n" }],
    [at("size"), "variable", 1, { default: "5" }],
    [at("api"), "connection", 1, { connector: "http" }],
    [at("erp"), "data_source", 1, { connector: "postgres" }],
    [at("hourly"), "schedule", 1, { script: at("greet"), cron: "0 * * * *", input: {} }],
    [
      at("screens"),
      "interface",
      2,
      {
        title: "Orders",
        pages: [
          {
            id: "main",
            title: "Orders",
            widgets: [
              {
                id: "list",
                type: "core/table",
                at: { x: 0, y: 0, w: 12, h: 6 },
                data: {
                  rows: { source: { visual: { table: at("orders"), columns: ["number"] } } },
                },
              },
            ],
          },
        ],
      },
    ],
    [at("portal"), "app", 1, { title: "Orders", interface: at("screens") }],
    [at("placed"), "event", 1, { payload: { type: "object", properties: {} } }],
  ];
  for (const [path, kind, schemaVersion, body] of drafts) {
    await admin.put(`${W}/drafts/${path}`, { kind, schemaVersion, body, create: true });
  }
  const deployed = await admin.post(`${W}/changes/deploy`, {});
  if (deployed.status >= 300) missing.script = `deploy: ${JSON.stringify(deployed.body)}`;
  ids.table = at("orders");
  ids.script = at("greet");
  ids.flow = at("refund");
  ids.approvalNode = "ask";
  ids.model = at("by_number");
  ids.query = at("open");
  ids.variable = at("size");
  ids.connection = at("api");
  ids.dataSource = at("erp");
  ids.trigger = at("hourly");
  ids.folder = folder;
  ids.app = at("screens");
  ids.event = at("placed");
  await admin.put(`${W}/connection-bindings/${at("api")}`, {
    config: { baseUrl: "http://127.0.0.1:9" },
  });
  // A bundle as a repository's build sends it, uploaded and not deployed.
  const unsigned = {
    formatVersion: 1 as const,
    sdkVersion: "0.5.0",
    core: { min: "0.0.0", below: "99.0.0" },
    manifests: [
      {
        kind: "variable",
        schemaVersion: 1,
        path: at("from-code"),
        ownership: "code" as const,
        body: { default: "1" },
      },
    ],
    code: "export {};",
  };
  await keep("bundle", () =>
    admin.post(`${W}/bundles`, { ...unsigned, digest: bundleDigest(unsigned) }),
  );

  // A draft that stays a draft, saved twice so that it has history.
  await admin.put(`${W}/drafts/${at("notes")}`, {
    kind: "variable",
    schemaVersion: 1,
    body: { default: "1" },
    create: true,
  });
  const second = await admin.get(`${W}/drafts/${at("notes")}`);
  await admin.put(`${W}/drafts/${at("notes")}`, {
    kind: "variable",
    schemaVersion: 1,
    body: { default: "2" },
    revision: second.body?.revision,
  });
  ids.draft = at("notes");
  await keep(
    "draftHistory",
    () => admin.get(`${W}/draft-history/${at("notes")}`),
    (body) => (body.items as { id: string }[] | undefined)?.[0]?.id,
  );

  await keep(
    "secret",
    () =>
      admin.post(`${W}/secrets`, { name: `${folder.toUpperCase()}_TOKEN`, value: "seed-value" }),
    () => `${folder.toUpperCase()}_TOKEN`,
  );
  await keep(
    "row",
    () => admin.post(`${W}/rows/${at("orders")}`, { number: "A-1", amount: 3 }),
    (body) => (body.items as { id: string }[] | undefined)?.[0]?.id,
  );
  await keep("dashboard", () => admin.post(`${W}/dashboards`, { title: `${folder} board` }));
  await keep("run", () => admin.post(`${W}/runs`, { script: at("greet"), input: {} }));
  await keep("flowRun", () => admin.post(`${W}/flow-runs`, { flow: at("refund"), input: {} }));
  await keep(
    "pipelineRun",
    () => admin.post(`${W}/models/run`, { model: at("by_number") }),
    (body) => (body.pipelineRun as { id?: string } | undefined)?.id,
  );
  await keep(
    "modelRun",
    () => admin.get(`${W}/pipeline-runs/${ids.pipelineRun}`),
    (body) => (body.modelRuns as { id: string }[] | undefined)?.[0]?.id,
  );
  // A preview is of a model's draft.
  await admin.put(`${W}/drafts/${at("by_number")}`, {
    kind: "model",
    schemaVersion: 1,
    body: { sql: `select number, amount from "${at("orders")}"` },
  });
  await keep(
    "modelPreview",
    () => admin.post(`${W}/model-previews`, { model: at("by_number") }),
    (body) => body.runId,
  );
  await admin.put(`${W}/data-source-bindings/${at("erp")}`, {
    config: { host: "127.0.0.1", port: 9, database: "erp", user: "reader" },
    credential: "seed-password",
  });
  await keep(
    "extractPreview",
    () => admin.post(`${W}/extract-previews`, { extract: { source: at("erp"), table: "orders" } }),
    (body) => body.taskId,
  );
  if (ids.extractPreview) ids.task = ids.extractPreview;
  await keep("file", () =>
    admin.upload(`${W}/files?name=${folder}.csv`, "number,amount\nA-1,3\n", "text/csv"),
  );
  if (ids.flowRun) {
    await keep("flowSample", () =>
      admin.post(`${W}/flow-samples`, {
        flow: at("refund"),
        start: "start",
        name: "Typical",
        flowRunId: ids.flowRun,
      }),
    );
  }
  const content = Buffer.from(`asset of ${folder}`);
  await keep(
    "bundleAsset",
    () =>
      admin.upload(
        `${W}/bundle-assets/${sha256(content)}`,
        content,
        "application/octet-stream",
        {},
        "PUT",
      ),
    () => sha256(content),
  );
  await keep("workspaceClone", () =>
    admin.post(`${W}/clones`, { slug: `${folder}-copy`, name: "Copy", safe: false }),
  );

  // A developer asks for what is in the workspace to be promoted.
  if (ids.member) {
    const dana = await t.signIn(`dana@${slug}.example`, PASSWORD);
    await keep("promotionRequest", () =>
      dana.post(`${W}/promotion-requests`, { note: "The first tables" }),
    );
  }

  // ----- What the tenant keeps around them -----
  const certificate = (
    await generate([{ name: "commonName", value: "idp" }], { keySize: 2048, algorithm: "sha256" })
  ).cert;
  await keep("identityProvider", () =>
    admin.post(`${T}/identity-providers`, {
      audience: "members",
      protocol: "saml",
      name: `${folder} directory`,
      config: {
        entryPoint: `https://idp.${slug}.test/saml/sso`,
        idpIssuer: `https://idp.${slug}.test/saml`,
        certificates: [certificate],
      },
    }),
  );
  await keep("identityProviderDomain", () =>
    admin.post(`${T}/identity-providers/${ids.identityProvider}/domains`, {
      domain: `${slug}.example`,
    }),
  );
  await keep("provisioningToken", () =>
    admin.post(`${T}/provisioning/${ids.identityProvider}/tokens`, { name: "Directory" }),
  );
  await keep("conversation", () =>
    admin.post(`${T}/assistant/conversations`, { title: "Seed", workspaceId: workspace }),
  );
  await keep("domain", () =>
    admin.post(`${T}/domains`, {
      workspaceId: workspace,
      app: "",
      hostname: `${slug}.portal.test`,
    }),
  );
  await keep("accessGrant", () =>
    t.admin.post(`${T}/access-grants`, { reason: "Seeded", roleId: roles.viewer }),
  );
  await keep(
    "auditEntry",
    () => admin.get(`${T}/audit?limit=1`),
    (body) => (body.items as { id: string }[] | undefined)?.[0]?.id,
  );

  return {
    id: made.id,
    slug,
    folder,
    admin,
    adminId: made.members.admin as string,
    ids,
    missing,
  };
}

export { PASSWORD as SEED_PASSWORD };
