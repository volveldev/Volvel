import { sql } from "@volvel/db";
import { type BundleManifest, bundleDigest } from "@volvel/manifest";
import { checkModels, modelProblemText } from "@volvel/sql";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { workspaceSchema } from "./kernel/data/apply.js";
import { describeSelect } from "./kernel/data/derived.js";
import { codeLines, readLines, rulesCheck, windowPlace } from "./kernel/data/model-review.js";
import { type Client, startTestApp, type TestApp } from "./testing.js";

/**
 * The deploy review for models (#407): what a deploy does to each model's derived table, and what
 * reads it, said the same in a preview, a deploy's summary, and a preview of console drafts.
 */

const PASSWORD = "a-good-long-password";
let t: TestApp;
let alice: Client;
let tenant: string;
let dev: string;

// biome-ignore lint/suspicious/noExplicitAny: answers are inspected freely
type Any = any;
const ws = () => `/tenants/${tenant}/workspaces/${dev}`;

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
const manifest = (kind: string, path: string, body: object): BundleManifest => ({
  kind,
  schemaVersion: 1,
  path,
  ownership: "code",
  body: body as Record<string, unknown>,
});
const ORDERS = manifest("table", "orders", {
  columns: {
    amount: { type: "integer" },
    region: { type: "text" },
    owner_id: { type: "uuid" },
  },
  policy: { type: "owner", column: "owner_id" },
});
const READER = manifest("query", "reports/regions", {
  sql: 'select region from "sales/daily"',
});

async function store(manifests: BundleManifest[]) {
  const stored = await alice.post(`${ws()}/bundles`, bundle(manifests));
  expect([200, 201], JSON.stringify(stored.body)).toContain(stored.status);
  return stored.body.id as string;
}
async function deploy(manifests: BundleManifest[]) {
  return alice.post(`${ws()}/deployments`, { bundleId: await store(manifests) });
}
async function preview(manifests: BundleManifest[]) {
  return (await alice.get(`${ws()}/deployment-preview?bundleId=${await store(manifests)}`)).body;
}
const reviewOf = (summary: Any, path: string) =>
  (summary.models as Any[]).find((one) => one.path === path);

async function insert(path: string, values: string) {
  const row = await t.db
    .selectFrom("data_table")
    .select("physical_name")
    .where("workspace_id", "=", dev)
    .where("name", "=", path)
    .where("status", "=", "active")
    .executeTakeFirstOrThrow();
  await sql
    .raw(`insert into "${workspaceSchema(dev)}"."${row.physical_name}" ${values}`)
    .execute(t.db);
}

beforeAll(async () => {
  t = await startTestApp();
  const roles = Object.fromEntries(
    (
      await t.db.selectFrom("role").select(["id", "name"]).where("builtin", "=", true).execute()
    ).map((role) => [role.name, role.id]),
  );
  tenant = (await t.admin.post("/tenants", { slug: "acme", name: "acme" })).body.id;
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
});

afterAll(async () => {
  await t?.stop();
});

describe("rules against an input's", () => {
  const open = { type: "open" } as const;
  const owner = { type: "owner", column: "owner_id" } as const;
  type When = Record<string, unknown>;
  const rules = (...when: (string | When)[]) =>
    ({
      type: "rules",
      rules: when.map((one) => ({
        allow: "read",
        when: typeof one === "string" ? { column: one, in: "groups" } : one,
      })),
    }) as never;
  const warning = (said: ReturnType<typeof rulesCheck>) =>
    said && "warning" in said ? said.warning : undefined;
  const note = (said: ReturnType<typeof rulesCheck>) =>
    said && "note" in said ? said.note : undefined;

  test("looser: a table that shows every row over an input that does not is warned of", () => {
    expect(warning(rulesCheck("m", open, "i", owner))).toMatch(
      /^`m`: everyone with `data:read` sees every row of its table, and it reads `i`, whose rows each person sees only their own of .* A model reads every row of what it reads, so its table is built from rows some people cannot see in `i`\./,
    );
    expect(warning(rulesCheck("m", open, "i", rules("team")))).toMatch(/whose row rules decide/);
    // A rule for everyone is as open as no rules.
    expect(warning(rulesCheck("m", rules({ everyone: true }), "i", rules("team")))).toMatch(
      /^`m`: a row rule of its table lets everyone see every row, and it reads `i`/,
    );
    // Rules over an owner's rows, as #395 found it.
    expect(warning(rulesCheck("m", rules("team"), "i", owner))).toMatch(
      /Check that its rules show no one what `i` would hide/,
    );
  });

  test("stricter: nothing, when the table's rules are among the input's, or the input shows every row", () => {
    expect(rulesCheck("m", rules("team"), "i", rules("team", "region"))).toBeUndefined();
    expect(rulesCheck("m", { type: "rules", rules: [] }, "i", rules("team"))).toBeUndefined();
    expect(rulesCheck("m", owner, "i", rules("team"))).toBeUndefined();
    // An input whose rule lets everyone read hides nothing (Fernhill's `clinics`).
    expect(rulesCheck("m", rules("clinic"), "i", rules({ everyone: true }))).toBeUndefined();
    expect(rulesCheck("m", open, "i", rules({ everyone: true }))).toBeUndefined();
  });

  test("equal: nothing, whatever each rule allows besides reading", () => {
    expect(rulesCheck("m", rules("team"), "i", rules("team"))).toBeUndefined();
    expect(rulesCheck("m", open, "i", open)).toBeUndefined();
    expect(
      rulesCheck("m", rules("team"), "i", {
        type: "rules",
        rules: [{ allow: "all", when: { column: "team", in: "groups" } }],
      } as never),
    ).toBeUndefined();
  });

  test("undecidable: rules that differ get the softer note, never the warning", () => {
    const one = rulesCheck("m", rules("team"), "i", rules("region"));
    expect(warning(one)).toBeUndefined();
    expect(note(one)).toBe(
      "`m`: its row rules differ from those of `i`, and the review cannot tell whether they are as strict. Check that they show no one what those of `i` would hide.",
    );
    // Fernhill's revenue model: its `clinic` is the code that `invoices` reads through `clinic.code`.
    expect(
      note(
        rulesCheck(
          "m",
          rules("clinic"),
          "i",
          rules("clinic.code", { column: "client.code", equals: { attribute: "client_id" } }),
        ),
      ),
    ).toMatch(/cannot tell whether they are as strict/);
    // One of the table's rules is the input's and one is not.
    expect(note(rulesCheck("m", rules("team", "region"), "i", rules("team")))).toBeDefined();
  });
});

describe("the deploy review of a model", () => {
  test("a new model: an empty table, what reads it, a numeric kept as a number, and rules looser than its input's", async () => {
    const model = manifest("model", "sales/daily", {
      sql: "select region, avg(amount) as mean, count(*)::int as n from orders group by region",
    });
    const said = await preview([ORDERS, model, READER]);
    expect(said.possible, JSON.stringify(said)).toBe(true);
    const daily = reviewOf(said.summary, "sales/daily");
    expect(daily).toMatchObject({
      change: "created",
      writeMode: "replace",
      changed: [],
      rows: null,
      fromScratch: false,
      readers: [{ kind: "query", path: "reports/regions", how: "reads it in its SQL" }],
    });
    expect(daily.why).toMatch(
      /A new derived table: it replaces all its rows at each run, and is empty until its first run/,
    );
    expect(daily.table).toEqual([
      expect.stringMatching(/^Column `mean` is numeric in the SQL and kept as a number/),
    ]);
    expect(daily.warnings).toEqual([
      expect.stringMatching(
        /`sales\/daily`: everyone with `data:read` sees every row of its table, and it reads `orders`, whose rows each person sees only their own of/,
      ),
    ]);
    // Nothing was kept by the preview.
    const tables = (await alice.get(`${ws()}/tables`)).body.items.map((one: Any) => one.name);
    expect(tables).not.toContain("sales/daily");

    // The deploy says the same in its summary.
    const deployed = await deploy([ORDERS, model, READER]);
    expect(deployed.status, JSON.stringify(deployed.body)).toBe(201);
    expect(reviewOf(deployed.body.summary, "sales/daily").warnings).toEqual(daily.warnings);
  });

  test("a merge model carries on with its rows: a new column is empty on them, a changed type moves its values", async () => {
    const merge = (sqlText: string, extra = {}) =>
      manifest("model", "sales/daily", {
        sql: sqlText,
        writeMode: "merge",
        mergeKey: ["region"],
        rules: { type: "owner", column: "owner_id" },
        ...extra,
      });
    const first = await deploy([
      ORDERS,
      merge(
        "select region, max(owner_id::text)::uuid as owner_id, count(*)::int as n from orders group by region",
      ),
      READER,
    ]);
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    await insert(
      "sales/daily",
      "(id, region, n) values (gen_random_uuid(), 'north', 1), (gen_random_uuid(), 'south', 2)",
    );

    const said = await preview([
      ORDERS,
      merge(
        "select region, max(owner_id::text)::uuid as owner_id, (count(*) > 1) as n, max(amount) as top from orders group by region",
      ),
      READER,
    ]);
    expect(said.possible, JSON.stringify(said)).toBe(true);
    const daily = reviewOf(said.summary, "sales/daily");
    expect(daily).toMatchObject({
      change: "updated",
      writeMode: "merge",
      mergeKey: ["region"],
      changed: ["SQL"],
      rows: 2,
      fromScratch: false,
      warnings: [],
    });
    expect(daily.why).toBe(
      "It carries on: the 2 rows it holds are kept, and its next run merges into them on `region`.",
    );
    expect(daily.table).toEqual([
      "Column `n` changes from integer to boolean. Its values on the 2 rows it holds move to a retired column, kept and hidden, and the new `n` starts empty. The 2 rows already there have no value in it until a run merges into them.",
      "Column `top` is added. The 2 rows already there have no value in it until a run merges into them.",
    ]);
  });

  test("a merge key the rows repeat is refused before the deploy, naming the values", async () => {
    await insert("sales/daily", "(id, region, n) values (gen_random_uuid(), 'east', 2)");
    const said = await preview([
      ORDERS,
      manifest("model", "sales/daily", {
        sql: "select region, max(owner_id::text)::uuid as owner_id, count(*)::int as n from orders group by region",
        writeMode: "merge",
        mergeKey: ["n"],
        rules: { type: "owner", column: "owner_id" },
      }),
      READER,
    ]);
    expect(said.possible, JSON.stringify(said)).toBe(false);
    expect(said.refusal.detail).toMatch(
      /already repeat one key, so a run could not tell them apart: n 2 is in 2 rows\./,
    );
    expect(said.refusal.errors).toEqual([
      expect.objectContaining({
        path: "sales/daily",
        model: "sales/daily",
        field: "/body/mergeKey",
      }),
    ]);
  });

  test("a new write mode is said, and replace warns of the rows it drops", async () => {
    const said = await preview([
      ORDERS,
      manifest("model", "sales/daily", {
        sql: "select region, max(owner_id::text)::uuid as owner_id, count(*)::int as n from orders group by region",
        rules: { type: "owner", column: "owner_id" },
      }),
      READER,
    ]);
    const daily = reviewOf(said.summary, "sales/daily");
    expect(daily).toMatchObject({
      changed: ["write mode", "merge key"],
      fromScratch: true,
      rows: 3,
    });
    expect(daily.why).toBe("A replace model writes every row again at its next run.");
    expect(daily.table[0]).toBe(
      "It merged rows at each run, and now replaces all its rows at each run.",
    );
    expect(daily.warnings).toEqual([
      expect.stringMatching(
        /^`sales\/daily` now replaces all its rows: its next run writes the table again from its inputs, and the 3 rows it holds go\./,
      ),
    ]);
  });

  test("a model whose input changes is reviewed though it did not change; one that is the same is not", async () => {
    const daily = manifest("model", "sales/daily", {
      sql: "select region, count(*)::int as n from orders group by region",
    });
    expect((await deploy([ORDERS, daily])).status).toBe(201);
    const same = await preview([ORDERS, daily]);
    expect(same.summary.models).toEqual([]);
    // The input's rules change: its readers' rules are checked again.
    const stricter = await preview([
      manifest("table", "orders", {
        columns: {
          amount: { type: "integer" },
          region: { type: "text" },
          owner_id: { type: "uuid" },
        },
        policy: {
          type: "rules",
          rules: [{ allow: "read", when: { column: "region", in: "groups" } }],
        },
      }),
      daily,
    ]);
    expect(stricter.possible, JSON.stringify(stricter)).toBe(true);
    expect(reviewOf(stricter.summary, "sales/daily")).toMatchObject({
      change: "inputs",
      changed: [],
    });
  });

  test("a console draft's preview says it too, and a model that is not valid is refused in the editor's words", async () => {
    const put = await alice.put(`${ws()}/drafts/sales/daily`, {
      kind: "model",
      schemaVersion: 1,
      body: {
        sql: "select region, count(*)::int as n, avg(amount) as total from orders group by region",
      },
    });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    const drafts = (await alice.get(`${ws()}/drafts`)).body.items;
    expect(drafts.find((one: Any) => one.path === "sales/daily").about).toEqual([
      "Changes its SQL.",
    ]);
    const said = (await alice.get(`${ws()}/changes/preview`)).body;
    expect(said.possible, JSON.stringify(said)).toBe(true);
    expect(reviewOf(said.summary, "sales/daily").table).toEqual([
      "Column `total` is added: its next run fills it.",
      expect.stringMatching(/^Column `total` is numeric in the SQL/),
    ]);

    const wrong = { sql: "select region from ordrs" };
    await alice.delete(`${ws()}/drafts/sales/daily`);
    const saved = await alice.put(`${ws()}/drafts/sales/daily`, {
      kind: "model",
      schemaVersion: 1,
      body: wrong,
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    const refused = (await alice.get(`${ws()}/changes/preview`)).body;
    expect(refused.possible, JSON.stringify(refused)).toBe(false);
    const { problems } = await checkModels([{ path: "sales/daily", body: wrong }], {
      tables: new Set(["orders"]),
    });
    expect(problems.length).toBeGreaterThan(0);
    const [where, ...rest] = modelProblemText(problems[0] as never).split(": ");
    expect(refused.refusal.errors).toContainEqual(
      expect.objectContaining({ path: where, message: rest.join(": ") }),
    );
    await alice.delete(`${ws()}/drafts/sales/daily`);
  });

  test("rules as strict as the input's say nothing; rules it cannot compare are a note, not a warning (#505)", async () => {
    const orders = manifest("table", "orders", {
      columns: {
        amount: { type: "integer" },
        region: { type: "text" },
        owner_id: { type: "uuid" },
      },
      policy: {
        type: "rules",
        rules: [{ allow: "read", when: { column: "region", in: "groups" } }],
      },
    });
    const daily = (when: object) =>
      manifest("model", "sales/daily", {
        sql: "select region, count(*)::int as n from orders group by region",
        rules: { type: "rules", rules: [{ allow: "read", when }] },
      });
    const same = await preview([orders, daily({ column: "region", in: "groups" })]);
    expect(same.possible, JSON.stringify(same)).toBe(true);
    const quiet = reviewOf(same.summary, "sales/daily");
    expect(quiet.warnings).toEqual([]);
    expect(quiet.notes).toEqual([]);

    const differs = await preview([
      orders,
      daily({ column: "region", equals: { attribute: "area" } }),
    ]);
    expect(differs.possible, JSON.stringify(differs)).toBe(true);
    const noted = reviewOf(differs.summary, "sales/daily");
    expect(noted.warnings).toEqual([]);
    expect(noted.notes).toEqual([
      "`sales/daily`: its row rules differ from those of `orders`, and the review cannot tell whether they are as strict. Check that they show no one what those of `orders` would hide.",
    ]);
  });

  test("a removed model's file restored: its table comes back with the rows it kept (#494)", async () => {
    const daily = manifest("model", "sales/daily", {
      sql: "select region, count(*)::int as n from orders group by region",
    });
    expect((await deploy([ORDERS, daily])).status).toBe(201);
    await insert("sales/daily", "(id, region, n) values (gen_random_uuid(), 'west', 4)");
    const rows = Number(
      (
        await sql
          .raw<{ n: string }>(
            `select count(*) as n from "${workspaceSchema(dev)}"."${
              (
                await t.db
                  .selectFrom("data_table")
                  .select("physical_name")
                  .where("workspace_id", "=", dev)
                  .where("name", "=", "sales/daily")
                  .where("status", "=", "active")
                  .executeTakeFirstOrThrow()
              ).physical_name
            }"`,
          )
          .execute(t.db)
      ).rows[0]?.n,
    );
    const removed = await deploy([ORDERS]);
    expect(removed.status, JSON.stringify(removed.body)).toBe(201);

    const said = await preview([ORDERS, daily]);
    expect(said.possible, JSON.stringify(said)).toBe(true);
    const back = reviewOf(said.summary, "sales/daily");
    expect(back).toMatchObject({ change: "created", rows, fromScratch: true });
    expect(back.why).toBe(
      `Its derived table is brought back with the ${rows} rows it holds, and its next run replaces them.`,
    );
    expect(JSON.stringify(said.summary)).not.toMatch(/empty until its first run/);
  });
});

describe("how a model reads and keeps its rows (#528, decisions 0019 §5 and 0020 §10)", () => {
  const base = { writeMode: "merge" as const, mergeKey: ["code"] };
  const sqlA = "select code, region, changed as changed_at from events";
  const sqlB = "select code, upper(region) as region, changed as changed_at from events";

  test("incremental turned on with new SQL warns that only the window is made again, and offers a full refresh", () => {
    const said = readLines(
      "sales/orders",
      { ...base, sql: sqlA },
      { ...base, sql: sqlB, incremental: { by: "changed_at" } },
      40,
      true,
    );
    expect(said.table).toEqual([
      "It now reads only new rows, by `changed_at`: its next run reads from the highest `changed_at` its table holds, less 1 day, to when it starts.",
    ]);
    expect(said.fullRefresh).toBe(true);
    expect(said.warnings[0]).toMatch(
      /^`sales\/orders` now reads only new rows, and its SQL changes: the 40 rows it holds were made by the old SQL.*`volvel run sales\/orders --full-refresh`/,
    );
    // The same SQL: the rows there were made by it, so nothing is offered.
    const same = readLines(
      "sales/orders",
      { ...base, sql: sqlA },
      { ...base, sql: sqlA, incremental: { by: "changed_at" } },
      40,
      false,
    );
    expect(same.warnings).toEqual([]);
    expect(same.fullRefresh).toBe(false);
  });

  test("turned off, its column changed, its lookback changed", () => {
    const on = { ...base, sql: sqlA, incremental: { by: "changed_at" } };
    expect(readLines("m", on, { ...base, sql: sqlA }, 5, false).table).toEqual([
      "It no longer reads only new rows: its next run reads every row of what it reads, and the rows already there are kept.",
    ]);
    const moved = readLines("m", on, { ...on, incremental: { by: "day" } }, 5, false);
    expect(moved.fullRefresh).toBe(true);
    expect(moved.table[0]).toMatch(/^It reads new rows by `day` in place of `changed_at`/);
    expect(moved.warnings[0]).toMatch(/Run a full refresh after the deploy/);
    expect(
      readLines(
        "m",
        on,
        { ...on, incremental: { by: "changed_at", lookback: "6 hours" } },
        5,
        false,
      ).table,
    ).toEqual(["It looks back 6 hours in place of 1 day for rows that arrive late."]);
  });

  test("an extract that reads only new rows, and copies another way, says its rows were copied by the old extract", () => {
    const extract = { source: "clinic-db", table: "visit" };
    const on = { ...base, extract, incremental: { by: "changed_at" } };
    const said = readLines(
      "ops/visits",
      on,
      { ...on, extract: { ...extract, columns: ["code", "changed_at"] } },
      12,
      true,
    );
    expect(said.fullRefresh).toBe(true);
    expect(said.warnings[0]).toMatch(
      /^`ops\/visits` reads only new rows, and what it copies changes: the 12 rows it holds were copied by the old extract, and only the rows of its next window are copied by the new one\./,
    );
  });

  test("a history's settings: versions already there were made with the old ones", () => {
    const history = { writeMode: "history" as const, mergeKey: ["code"], sql: sqlA };
    const said = readLines(
      "m",
      history,
      { ...history, history: { track: ["region"], at: "changed_at", gone: "keep" } },
      3,
      false,
    );
    expect(said.table).toEqual([
      "A version now opens when `region` changes; a change to another column is made in place.",
      "Its versions are dated by `changed_at` in place of the time of the run.",
      "A key a full read no longer gives is now kept current.",
      "Versions already there were made with the old setting.",
    ]);
  });

  test("where a window lands, from its plan", () => {
    const scan = (filter: string) => ({
      "Node Type": "Seq Scan",
      "Relation Name": "t",
      Filter: filter,
    });
    expect(
      windowPlace({
        "Node Type": "Index Scan",
        "Relation Name": "t",
        "Index Cond": "(changed >= $1)",
      }),
    ).toBe("index");
    expect(windowPlace({ "Node Type": "Hash Join", Plans: [scan("(day >= $1)")] })).toBe("scan");
    expect(
      windowPlace({
        "Node Type": "Subquery Scan",
        Filter: "(vx_q.n >= $1)",
        Plans: [{ "Node Type": "WindowAgg", Plans: [scan("(region <> ''::text)")] }],
      }),
    ).toBe("after");
  });

  test("the deploy review says it, with where the window lands and the full refresh offered", async () => {
    const EVENTS = manifest("table", "events", {
      columns: {
        code: { type: "text" },
        region: { type: "text" },
        changed: { type: "timestamp" },
      },
      indexes: [["changed"]],
    });
    const model = (body: object) =>
      manifest("model", "sales/orders", { ...base, sql: sqlA, ...body });
    const first = await deploy([ORDERS, EVENTS, model({})]);
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    await insert(
      "sales/orders",
      "(id, code, region, changed_at) values (gen_random_uuid(), 'a', 'north', now()), (gen_random_uuid(), 'b', 'south', now())",
    );
    const said = await preview([
      ORDERS,
      EVENTS,
      model({ sql: sqlB, incremental: { by: "changed_at" } }),
    ]);
    expect(said.possible, JSON.stringify(said)).toBe(true);
    const orders = reviewOf(said.summary, "sales/orders");
    expect(orders.changed).toEqual(["SQL", "which rows it reads"]);
    expect(orders.fullRefresh).toBe(true);
    expect(orders.table).toContain(
      "An index finds its window: each run reads only the rows from the highest `changed_at` kept, less its lookback.",
    );
    expect(orders.warnings.join(" ")).toMatch(
      /only the rows of its next window are made by the new one/,
    );

    // A day worked out from the column: no index serves it.
    const daily = await preview([
      ORDERS,
      EVENTS,
      model({
        sql: "select code, region, date_trunc('day', changed) as changed_at from events",
        incremental: { by: "changed_at" },
      }),
    ]);
    expect(reviewOf(daily.summary, "sales/orders").table.join(" ")).toMatch(
      /No index serves its window/,
    );

    // A merge becoming a history: the rows become current versions, and the three columns are not
    // said as columns a run fills.
    const history = await preview([
      ORDERS,
      EVENTS,
      manifest("model", "sales/orders", { ...base, sql: sqlA, writeMode: "history" }),
    ]);
    const kept = reviewOf(history.summary, "sales/orders");
    expect(kept.table).toContain(
      "The rows already there become current versions, valid from this deploy. Their history before it is not known.",
    );
    expect(kept.table.join(" ")).not.toMatch(/Column `valid_from`/);
  });

  test("a model's SELECT is described and planned with Postgres's own functions only", async () => {
    // A function of the same name in another schema, which would be chosen were it on the path.
    await sql`
      create or replace function public.lower(varchar) returns integer
      language plpgsql immutable as 'begin raise exception ''not pg_catalog''; end'
    `.execute(t.db);
    try {
      const described = await t.db.transaction().execute(async (trx) => {
        const before = await sql<{
          path: string;
        }>`select current_setting('search_path') as path`.execute(trx);
        const columns = await describeSelect(trx, "select lower('A'::varchar) as low");
        const after = await sql<{
          path: string;
        }>`select current_setting('search_path') as path`.execute(trx);
        expect(after.rows[0]?.path).toBe(before.rows[0]?.path);
        return columns;
      });
      expect(described.map((one) => [one.name, one.type])).toEqual([["low", "text"]]);

      const EVENTS = manifest("table", "events", {
        columns: {
          code: { type: "text" },
          region: { type: "text" },
          changed: { type: "timestamp" },
        },
        indexes: [["changed"]],
      });
      const said = await preview([
        ORDERS,
        EVENTS,
        manifest("model", "sales/orders", {
          ...base,
          sql: "select code, region, changed as changed_at from events where lower('A'::varchar) = 'a'",
          incremental: { by: "changed_at" },
        }),
      ]);
      expect(said.possible, JSON.stringify(said)).toBe(true);
      expect(reviewOf(said.summary, "sales/orders").table).toContain(
        "An index finds its window: each run reads only the rows from the highest `changed_at` kept, less its lookback.",
      );
    } finally {
      await sql`drop function public.lower(varchar)`.execute(t.db);
    }
  });
});

describe("what the deploy review says of a code model's settings (decision 0017, #517)", () => {
  const code = {
    language: "typescript" as const,
    entry: "feed",
    output: { type: "object", properties: { n: { type: "integer" } } },
    reads: ["orders"],
    uses: { connections: ["erp"] },
  };

  test("its reads, what it uses, its pool and its limits are each said, and nothing when none changed", () => {
    expect(codeLines(code, code)).toEqual([]);
    expect(
      codeLines(code, {
        ...code,
        reads: ["clients"],
        uses: { connections: ["erp", "crm"], secrets: ["key"] },
        worker: "nightly",
        timeoutSeconds: 60,
        memoryMb: 1024,
        retries: { limit: 2 },
      }),
    ).toEqual([
      "Its code may now read `clients`.",
      "Its code no longer reads `orders`: a call to it fails its run.",
      "Its code now uses the connection `crm`: in a production workspace, the deploy is refused until it is set there.",
      "Its code now uses the secret `key`: in a production workspace, the deploy is refused until it is set there.",
      "Its code runs on a worker of the `nightly` pool in place of the default pool. With no worker of it, a run fails after 10 minutes.",
      "Its code may run for 60 seconds in place of 900 seconds.",
      "Its code may use 1024 MB of memory in place of 512 MB.",
      "A run whose code fails is tried again up to 2 times, each time from nothing.",
    ]);
  });

  test("a model that becomes code, or stops being code, says where its rows come from", () => {
    const select = { sql: "select 1 as n" };
    expect(codeLines(select, code)).toEqual([
      "Its rows now come from its TypeScript, run on a worker of the default pool, in place of a SELECT.",
    ]);
    expect(codeLines(code, select)).toEqual([
      "Its rows now come from a SELECT, in place of its TypeScript run on a worker.",
    ]);
    expect(codeLines(select, { sql: "select 2 as n" })).toEqual([]);
  });

  test("the lines are part of what is said of how it reads and keeps its rows", () => {
    const said = readLines("shop/feed", code, { ...code, reads: ["orders", "clients"] }, 3, false);
    expect(said.table).toEqual(["Its code may now read `clients`."]);
  });
});
