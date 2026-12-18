import { type BundleManifest, bundleDigest } from "@volvel/manifest";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { type Client, startTestApp, type TestApp } from "./testing.js";

/**
 * The model resource (#398): one check of a model wherever it is written, and the graph the
 * models of a workspace make. The check itself is `checkModels` in `@volvel/sql`, tested there;
 * this is that the control plane calls it on every path a model reaches it by.
 */

const PASSWORD = "a-good-long-password";
let t: TestApp;
let alice: Client;
let tenant: string;
let dev: string;

// biome-ignore lint/suspicious/noExplicitAny: answers are inspected freely
type Any = any;
const ws = () => `/tenants/${tenant}/workspaces/${dev}`;
const putModel = (path: string, body: object) =>
  alice.put(`${ws()}/resources/${path}`, {
    kind: "model",
    schemaVersion: 1,
    ownership: "ui",
    body,
  });
const bundle = (manifests: BundleManifest[]) => {
  const unsigned = {
    formatVersion: 1 as const,
    sdkVersion: "0.5.0",
    core: { min: "0.0.0", below: "99.0.0" },
    manifests,
    code: "export {};\n",
  };
  return { ...unsigned, digest: bundleDigest(unsigned) };
};

beforeAll(async () => {
  t = await startTestApp();
  const roles = Object.fromEntries(
    (
      await t.db.selectFrom("role").select(["id", "name"]).where("builtin", "=", true).execute()
    ).map((role) => [role.name, role.id]),
  );
  const created = await t.admin.post("/tenants", { slug: "acme", name: "acme" });
  tenant = created.body.id;
  const grant = await t.admin.post(`/tenants/${tenant}/access-grants`, {
    reason: "Setup",
    roleId: roles.tenant_admin,
  });
  const admin = await t.admin.post(`/tenants/${tenant}/members`, {
    email: "alice@acme.example",
    name: "alice",
    password: PASSWORD,
  });
  await t.admin.post(`/tenants/${tenant}/bindings`, {
    principalType: "member",
    principalId: admin.body.id,
    roleId: roles.tenant_admin,
  });
  await t.admin.delete(`/tenants/${tenant}/access-grants/${grant.body.id}`);
  alice = await t.signIn("alice@acme.example", PASSWORD);
  dev = (
    await alice.post(`/tenants/${tenant}/workspaces`, { slug: "dev", name: "Dev", type: "dev" })
  ).body.id;
  const table = await alice.put(`${ws()}/resources/orders`, {
    kind: "table",
    schemaVersion: 1,
    ownership: "ui",
    body: { columns: { amount: { type: "number" }, region: { type: "text" } } },
  });
  expect(table.status, JSON.stringify(table.body)).toBe(201);
});

afterAll(async () => {
  await t?.stop();
});

describe("a model saved alone", () => {
  test("is checked against the workspace's tables and models, and said where it is wrong", async () => {
    const saved = await putModel("sales/daily", {
      sql: "select region, sum(amount) as total\nfrom orders group by region",
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(201);
    const wrong = await putModel("sales/weekly", {
      sql: 'select region, total\nfrom "sales/dialy"',
    });
    expect(wrong.status).toBe(400);
    expect(wrong.body.errors).toEqual([
      {
        path: "sales/weekly (model)",
        message:
          '/body/sql line 2, column 6 of the SQL: There is no table "sales/dialy" in this workspace, and no model builds one. Did you mean "sales/daily"? A table is named by its path, in double quotes when it has a "/" or a "-".',
        model: "sales/weekly",
        field: "/body/sql",
        sentence:
          'There is no table "sales/dialy" in this workspace, and no model builds one. Did you mean "sales/daily"? A table is named by its path, in double quotes when it has a "/" or a "-".',
        line: 2,
        column: 6,
      },
    ]);
    // Nothing of the refused save is kept.
    expect((await alice.get(`${ws()}/resources/sales/weekly`)).status).toBe(404);
  });

  test("a circle is refused on the model that closes it, and SQL that writes is refused", async () => {
    expect(
      (await putModel("sales/weekly", { sql: 'select region, total from "sales/daily"' })).status,
    ).toBe(201);
    const closing = await putModel("sales/daily", {
      sql: 'select region, total from "sales/weekly"',
    });
    expect(closing.status).toBe(400);
    expect(closing.body.errors.map((one: Any) => one.sentence)).toEqual([
      'Models may not read each other in a circle: "sales/daily" reads "sales/weekly", which reads "sales/daily". One of them has to read what the others read, not their tables.',
    ]);
    const writes = await putModel("sales/gone", { sql: "delete from orders" });
    expect(writes.status).toBe(400);
    expect(writes.body.errors[0].sentence).toBe(
      "Only SELECT is allowed. A model's SQL reads, and changes nothing.",
    );
    const table = await putModel("orders", { sql: "select 1 as one" });
    expect(table.status).toBe(409);
  });
});

describe("the graph", () => {
  test("is inferred from what each SELECT names, with the folder each model is in", async () => {
    const graph = await alice.get(`${ws()}/models/graph`);
    expect(graph.status, JSON.stringify(graph.body)).toBe(200);
    expect(graph.body).toEqual({
      models: [
        {
          path: "sales/daily",
          folder: "sales",
          writeMode: "replace",
          inputs: [{ name: "orders", line: 2, column: 6, kind: "table" }],
          draft: false,
        },
        {
          path: "sales/weekly",
          folder: "sales",
          writeMode: "replace",
          inputs: [{ name: "sales/daily", line: 1, column: 27, kind: "model" }],
          draft: false,
        },
      ],
      edges: [{ from: "sales/daily", to: "sales/weekly", draft: false }],
      order: ["sales/daily", "sales/weekly"],
      // Its folder is a pipeline, with no folder.yaml (decisions 0027 and 0031).
      pipelines: [
        {
          path: "sales",
          title: null,
          description: null,
          file: false,
          keptIn: null,
          draft: false,
          parent: null,
          children: [],
        },
      ],
    });
  });

  test("with drafts, marks the models a draft changes and the edges only a draft makes", async () => {
    const drafted = await alice.put(`${ws()}/drafts/top`, {
      kind: "model",
      schemaVersion: 1,
      body: { sql: 'select region from "sales/weekly"' },
    });
    expect(drafted.status, JSON.stringify(drafted.body)).toBeLessThan(300);
    const graph = (await alice.get(`${ws()}/models/graph?drafts=true`)).body;
    expect(graph.edges).toEqual([
      { from: "sales/daily", to: "sales/weekly", draft: false },
      { from: "sales/weekly", to: "top", draft: true },
    ]);
    expect(graph.models.find((one: Any) => one.path === "top")).toMatchObject({
      folder: "",
      draft: true,
    });
    expect(graph.order).toEqual(["sales/daily", "sales/weekly", "top"]);
    // A draft is held unfinished, as a query's is: what it reads is checked when it is deployed.
    const unfinished = await alice.put(`${ws()}/drafts/later`, {
      kind: "model",
      schemaVersion: 1,
      body: { sql: "select x from not_made_yet" },
    });
    expect(unfinished.status, JSON.stringify(unfinished.body)).toBeLessThan(300);
  });
});

describe("the check an editor asks for", () => {
  test("says each problem with its line and column in the SQL, and saves nothing", async () => {
    const checked = await alice.post(`${ws()}/models/check`, {
      path: "sales/monthly",
      body: {
        sql: "select region,\n  amount * 2\nfrom ordrs",
        writeMode: "merge",
      },
    });
    expect(checked.status, JSON.stringify(checked.body)).toBe(200);
    expect(
      checked.body.problems.map((one: Any) => [one.field, one.line ?? null, one.sentence]),
    ).toEqual([
      [
        "/body/mergeKey",
        null,
        "A merge needs a key: the columns that say which row a row of the SELECT is, as `mergeKey: [day, region]`.",
      ],
      [
        "/body/sql",
        3,
        'There is no table "ordrs" in this workspace, and no model builds one. Did you mean "orders"? A table is named by its path, in double quotes when it has a "/" or a "-".',
      ],
      [
        "/body/sql",
        2,
        "This column has no name. Name it with AS, as the derived table's column is to be called: `… as total`.",
      ],
    ]);
    const shape = await alice.post(`${ws()}/models/check`, {
      path: "sales/monthly",
      body: { sql: "select 1 as one", writeMode: "upsert" },
    });
    expect(shape.body.problems.map((one: Any) => one.field)).toEqual(["/body/writeMode"]);
    // A model reading a draft's table is checked with the drafts in place.
    const onDraft = await alice.post(`${ws()}/models/check`, {
      path: "sales/monthly",
      body: { sql: "select region from top" },
    });
    expect(onDraft.body.problems).toEqual([]);
    expect((await alice.get(`${ws()}/resources/sales/monthly`)).status).toBe(404);
  });
});

describe("a deploy", () => {
  test("refuses a bundle whose models are wrong, with the same words and where each is", async () => {
    const orders: BundleManifest = {
      kind: "table",
      schemaVersion: 1,
      path: "orders",
      ownership: "code",
      body: { columns: { amount: { type: "number" } } },
    };
    const model = (path: string, sql: string): BundleManifest => ({
      kind: "model",
      schemaVersion: 1,
      path,
      ownership: "code",
      body: { sql },
    });
    const refused = await alice.post(
      `${ws()}/bundles`,
      bundle([
        orders,
        model("a", "select amount as x from b"),
        model("b", "select x from\n  a"),
        model("c", "select amount as x from orders"),
      ]),
    );
    expect(refused.status).toBe(400);
    expect(refused.body.errors).toEqual([
      expect.objectContaining({
        path: "a (model)",
        model: "a",
        field: "/body/sql",
        line: 1,
        column: 25,
      }),
      expect.objectContaining({ path: "b (model)", model: "b", line: 2, column: 3 }),
    ]);
    expect(refused.body.errors[0].message).toMatch(
      /^\/body\/sql line 1, column 25 of the SQL: Models may not read each other in a circle: "a" reads "b", which reads "a"\./,
    );
    // The same models without the circle deploy, to a workspace of their own, as any kind does.
    const other = (
      await alice.post(`/tenants/${tenant}/workspaces`, { slug: "two", name: "Two", type: "dev" })
    ).body.id;
    const at = `/tenants/${tenant}/workspaces/${other}`;
    const stored = await alice.post(
      `${at}/bundles`,
      bundle([orders, model("a", "select amount as x from orders"), model("b", "select x from a")]),
    );
    expect(stored.status, JSON.stringify(stored.body)).toBe(201);
    const deployed = await alice.post(`${at}/deployments`, { bundleId: stored.body.id });
    expect(deployed.status, JSON.stringify(deployed.body)).toBe(201);
    expect((await alice.get(`${at}/resources/b`)).body).toMatchObject({
      kind: "model",
      ownership: "code",
      body: { sql: "select x from a" },
    });
    expect((await alice.get(`${at}/models/graph`)).body.order).toEqual(["a", "b"]);
  });

  test("the console's drafts of models deploy as any draft does", async () => {
    const drafts = await alice.post(`${ws()}/changes/deploy`, { paths: ["top"] });
    expect(drafts.status, JSON.stringify(drafts.body)).toBeLessThan(300);
    expect((await alice.get(`${ws()}/resources/top`)).body).toMatchObject({
      kind: "model",
      ownership: "ui",
    });
    expect((await alice.get(`${ws()}/models/graph`)).body.order).toEqual([
      "sales/daily",
      "sales/weekly",
      "top",
    ]);
  });
});

describe("what the editor asks of a model: what it reads, and a sample of its rows", () => {
  const sqlOf = "select region, amount\nfrom orders\nwhere amount > 0;  ";

  test("the check says the tables the SQL reads, the columns it gives, and what a preview allows", async () => {
    const checked = await alice.post(`${ws()}/models/check`, {
      path: "reads",
      body: { sql: 'select o.region, o.amount as total\nfrom orders o, "sales/daily", ghost' },
    });
    expect(checked.status, JSON.stringify(checked.body)).toBe(200);
    expect(checked.body.inputs).toEqual([
      { name: "orders", line: 2, column: 6, kind: "table" },
      { name: "sales/daily", line: 2, column: 16, kind: "model" },
      { name: "ghost", line: 2, column: 31, kind: "unknown" },
    ]);
    expect(checked.body.columns).toEqual(["region", "total"]);
    expect(checked.body.preview).toEqual({ timeoutSeconds: expect.any(Number), mostRows: 1000 });
    const star = await alice.post(`${ws()}/models/check`, {
      path: "reads",
      body: { sql: "select * from orders" },
    });
    expect(star.body.columns).toBeNull();
    // A body the schema refuses reads nothing, and still says what a preview allows.
    const shape = await alice.post(`${ws()}/models/check`, {
      path: "reads",
      body: { sql: "select 1 as one", writeMode: "upsert" },
    });
    expect(shape.body.inputs).toEqual([]);
    expect(shape.body.columns).toBeNull();
    expect(shape.body.preview.mostRows).toBe(1000);
  });

  test("a preview returns columns and rows, honours the limit, and finds a key that repeats", async () => {
    for (const [region, amount] of [
      ["north", 5],
      ["north", 7],
      ["south", 3],
      ["east", 9],
    ] as const) {
      const row = await alice.post(`${ws()}/rows/orders`, { region, amount });
      expect(row.status, JSON.stringify(row.body)).toBeLessThan(300);
    }
    const plain = await alice.post(`${ws()}/models/preview`, { sql: sqlOf });
    expect(plain.status, JSON.stringify(plain.body)).toBe(200);
    expect(plain.body.columns.map((one: Any) => one.name)).toEqual(["region", "amount"]);
    expect(plain.body.rows).toHaveLength(4);
    expect(plain.body.truncated).toBe(false);
    expect(plain.body.tables).toEqual(["orders"]);
    expect(plain.body.tookMs).toBeGreaterThanOrEqual(0);
    expect(plain.body.timeoutSeconds).toEqual(expect.any(Number));
    expect(plain.body.keyRepeats).toBeNull();

    const cut = await alice.post(`${ws()}/models/preview`, { sql: sqlOf, limit: 2 });
    expect(cut.body.rows).toHaveLength(2);
    expect(cut.body.truncated).toBe(true);

    const keyed = await alice.post(`${ws()}/models/preview`, {
      sql: sqlOf,
      limit: 1,
      mergeKey: ["region"],
    });
    expect(keyed.status, JSON.stringify(keyed.body)).toBe(200);
    // The whole result is counted, not the one row of the sample.
    expect(keyed.body.keyRepeats).toEqual({
      count: 1,
      examples: [{ values: ["north"], rows: 2 }],
    });
    const unique = await alice.post(`${ws()}/models/preview`, {
      sql: sqlOf,
      mergeKey: ["region", "amount"],
    });
    expect(unique.body.keyRepeats).toEqual({ count: 0, examples: [] });
    const absent = await alice.post(`${ws()}/models/preview`, { sql: sqlOf, mergeKey: ["day"] });
    expect(absent.body.keyRepeats).toBeNull();
    // SQL that ends in a comment, with no line after it, has its key counted all the same.
    const noted = await alice.post(`${ws()}/models/preview`, {
      sql: "select region, amount from orders where amount > 0 -- the orders",
      mergeKey: ["region"],
    });
    expect(noted.status, JSON.stringify(noted.body)).toBe(200);
    expect(noted.body.keyRepeats).toEqual({
      count: 1,
      examples: [{ values: ["north"], rows: 2 }],
    });
  });

  test("a preview is refused as a query is, on its line, and writes nothing", async () => {
    const refused = await alice.post(`${ws()}/models/preview`, {
      sql: "select region\nfrom ordrs",
    });
    expect(refused.status).toBeGreaterThanOrEqual(400);
    expect(refused.body.errors?.[0]?.path ?? "").toMatch(/\/2:\d+$/);
    const writes = await alice.post(`${ws()}/models/preview`, { sql: "delete from orders" });
    expect(writes.status).toBeGreaterThanOrEqual(400);
  });

  test("a preview is recorded in the audit log, and needs sql:read", async () => {
    const audited = await t.db
      .selectFrom("audit_entry")
      .select("action")
      .where("workspace_id", "=", dev)
      .where("action", "=", "sql.run")
      .execute();
    expect(audited.length).toBeGreaterThan(0);
    const role = await alice.post(`/tenants/${tenant}/roles`, {
      name: "rows_only",
      permissions: ["data:read", "data:write"],
    });
    const made = await alice.post(`/tenants/${tenant}/members`, {
      email: "ron@acme.example",
      name: "ron",
      password: PASSWORD,
    });
    await alice.post(`/tenants/${tenant}/bindings`, {
      principalType: "member",
      principalId: made.body.id,
      roleId: role.body.id,
    });
    const ron = await t.signIn("ron@acme.example", PASSWORD);
    const denied = await ron.post(`${ws()}/models/preview`, { sql: sqlOf });
    expect(denied.status).toBe(403);
  });
});

describe("what a model reads, in the references", () => {
  test("a table shows the models that read it, and a draft's model only with drafts", async () => {
    const saved = await putModel("reader", { sql: "select region from orders" });
    expect(saved.status, JSON.stringify(saved.body)).toBeLessThan(300);
    const deployed = (await alice.get(`${ws()}/references?kind=table&name=orders`)).body.items;
    expect(deployed).toContainEqual(
      expect.objectContaining({
        by: { kind: "model", path: "reader" },
        how: "reads it in its SELECT",
      }),
    );
    const drafted = await alice.put(`${ws()}/drafts/only-draft`, {
      kind: "model",
      schemaVersion: 1,
      ownership: "ui",
      body: { sql: "select amount from orders" },
    });
    expect(drafted.status, JSON.stringify(drafted.body)).toBeLessThan(300);
    const without = (await alice.get(`${ws()}/references?kind=table&name=orders`)).body.items;
    expect(without.map((one: Any) => one.by.path)).not.toContain("only-draft");
    const withDrafts = (await alice.get(`${ws()}/references?kind=table&name=orders&drafts=true`))
      .body.items;
    expect(withDrafts).toContainEqual(
      expect.objectContaining({ by: { kind: "model", path: "only-draft" }, draft: true }),
    );
  });
});
