import { type Kysely, type PlatformSchema, sql } from "@volvel/db";
import { bundleDigest } from "@volvel/manifest";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { upgradePolicies, workspaceSchema } from "./kernel/data/apply.js";
import { type DataPlace, type DataScope, withData } from "./kernel/data/rows.js";
import { type Client, startTestApp, type TestApp } from "./testing.js";

/**
 * The database keeps each workspace's rows to that workspace's requests (decision 0032). Every
 * policy the platform makes on a workspace table lets a request through only when its claim
 * names the table's own workspace and tenant, whatever else the table's rules say.
 *
 * Two tenants share the platform database here. Acme has two workspaces, Bolt one; each has an
 * open table and a table with rules, with rows in each.
 */

const PASSWORD = "a-good-long-password";

let t: TestApp;
let data: Kysely<PlatformSchema>;
let roles: Record<string, string>;
const place: Record<"acme" | "acmeOther" | "bolt", DataPlace> = {} as never;
const everyone: DataScope = { principalId: null, all: true };

// biome-ignore lint/suspicious/noExplicitAny: bodies are inspected freely
type Any = any;

const tables = {
  notes: { columns: { body: { type: "text", required: true } } },
  tasks: {
    columns: { title: { type: "text", required: true }, team: { type: "text" } },
    policy: { type: "rules", rules: [{ allow: "all", when: { column: "team", in: "groups" } }] },
  },
  owned: {
    columns: { title: { type: "text", required: true }, owner_id: { type: "uuid" } },
    policy: { type: "owner", column: "owner_id" },
  },
};

/** A tenant with an admin who signs in, and its workspaces with the tables and a row in each. */
async function tenantWith(slug: string, workspaces: string[]) {
  const tenantId = (await t.admin.post("/tenants", { slug, name: slug })).body.id as string;
  const grant = await t.admin.post(`/tenants/${tenantId}/access-grants`, {
    reason: "Setup",
    roleId: roles.tenant_admin,
  });
  const admin = await t.admin.post(`/tenants/${tenantId}/members`, {
    email: `admin@${slug}.example`,
    name: "Admin",
    password: PASSWORD,
  });
  await t.admin.post(`/tenants/${tenantId}/bindings`, {
    principalType: "member",
    principalId: admin.body.id,
    roleId: roles.tenant_admin,
  });
  await t.admin.delete(`/tenants/${tenantId}/access-grants/${grant.body.id}`);
  const client: Client = await t.signIn(`admin@${slug}.example`, PASSWORD);
  const made: DataPlace[] = [];
  for (const name of workspaces) {
    const workspaceId = (
      await client.post(`/tenants/${tenantId}/workspaces`, { slug: name, name, type: "dev" })
    ).body.id as string;
    const ws = `/tenants/${tenantId}/workspaces/${workspaceId}`;
    for (const [table, body] of Object.entries(tables)) {
      const put = await client.put(`${ws}/resources/${table}`, {
        kind: "table",
        schemaVersion: 1,
        ownership: "ui",
        body,
      });
      expect(put.status, JSON.stringify(put.body)).toBe(201);
    }
    await client.post(`${ws}/rows/notes`, { body: `a note of ${slug}/${name}` });
    await client.post(`${ws}/rows/tasks`, { title: `a task of ${slug}/${name}`, team: "red" });
    await client.post(`${ws}/rows/owned`, { title: `owned in ${slug}/${name}` });
    made.push({ tenantId, workspaceId });
  }
  return made;
}

const physical = async (at: DataPlace, name: string) =>
  (
    await data
      .selectFrom("data_table")
      .select("physical_name")
      .where("workspace_id", "=", at.workspaceId)
      .where("name", "=", name)
      .where("status", "=", "active")
      .executeTakeFirstOrThrow()
  ).physical_name;
const tableOf = async (at: DataPlace, name: string) =>
  sql.id(workspaceSchema(at.workspaceId), await physical(at, name));

/** How many rows of a table in `where` a request made for `asked` sees, by plain SQL. */
async function seen(asked: DataPlace, where: DataPlace, table: string, who = everyone) {
  const target = await tableOf(where, table);
  return withData(t.kernel, asked, who, async (trx) =>
    Number((await sql<{ n: string }>`select count(*) as n from ${target}`.execute(trx)).rows[0]?.n),
  );
}

beforeAll(async () => {
  t = await startTestApp();
  roles = Object.fromEntries(
    (
      await t.db.selectFrom("role").select(["id", "name"]).where("builtin", "=", true).execute()
    ).map((role) => [role.name, role.id]),
  );
  const [acme, acmeOther] = await tenantWith("acme", ["main", "other"]);
  const [bolt] = await tenantWith("bolt", ["main"]);
  Object.assign(place, { acme, acmeOther, bolt });
  data = (await t.kernel.data.forTenant(place.acme.tenantId)).owner;
}, 120_000);

afterAll(async () => {
  await t?.stop();
});

const red: DataScope = { principalId: null, all: false, groups: ["red"] };

describe("a workspace's rows are its own, in the database", () => {
  test("a request for one workspace reads its own rows, in an open table and in one with rules", async () => {
    expect(await seen(place.acme, place.acme, "notes")).toBe(1);
    expect(await seen(place.acme, place.acme, "tasks", red)).toBe(1);
    expect(await seen(place.acme, place.acme, "owned")).toBe(1);
  });

  test("a request for one workspace reads no row of another workspace of the same tenant", async () => {
    for (const table of ["notes", "tasks", "owned"]) {
      expect(await seen(place.acme, place.acmeOther, table), table).toBe(0);
      expect(await seen(place.acme, place.acmeOther, table, red), table).toBe(0);
    }
  });

  test("two tenants share a database, and a request for each reads only its own workspace's rows", async () => {
    for (const table of ["notes", "tasks", "owned"]) {
      expect(await seen(place.acme, place.bolt, table), table).toBe(0);
      expect(await seen(place.bolt, place.acme, table, red), table).toBe(0);
    }
  });

  test("a request names its workspace and its tenant: either one wrong, and it reads nothing", async () => {
    const mixed = { tenantId: place.bolt.tenantId, workspaceId: place.acme.workspaceId };
    expect(await seen(mixed, place.acme, "notes")).toBe(0);
    expect(await seen(mixed, place.acme, "tasks", red)).toBe(0);
  });

  test("a request for one workspace writes no row of another workspace", async () => {
    for (const where of [place.acmeOther, place.bolt]) {
      const notes = await tableOf(where, "notes");
      const tasks = await tableOf(where, "tasks");
      const changed = await withData(t.kernel, place.acme, everyone, async (trx) => [
        Number((await sql`update ${notes} set body = 'changed'`.execute(trx)).numAffectedRows),
        Number((await sql`delete from ${tasks}`.execute(trx)).numAffectedRows),
      ]);
      expect(changed).toEqual([0, 0]);
      await expect(
        withData(t.kernel, place.acme, everyone, (trx) =>
          sql`insert into ${notes} (id, body) values (vx.uuid7(), 'added')`.execute(trx),
        ),
      ).rejects.toMatchObject({ statusCode: 403 });
      expect(await seen(where, where, "notes")).toBe(1);
      expect(await seen(where, where, "tasks", red)).toBe(1);
    }
    // Its own workspace's rows it writes as before.
    const own = await tableOf(place.acme, "notes");
    await withData(t.kernel, place.acme, everyone, (trx) =>
      sql`insert into ${own} (id, body) values (vx.uuid7(), 'added here')`.execute(trx),
    );
    expect(await seen(place.acme, place.acme, "notes")).toBe(2);
  });

  test("a request whose claim names no workspace sees no rows and writes none", async () => {
    const store = await t.kernel.data.forTenant(place.acme.tenantId);
    const notes = await tableOf(place.acme, "notes");
    const signed = store.sign(
      JSON.stringify({
        principal: "",
        all: true,
        groups: [],
        attrs: {},
        exp: Math.floor(Date.now() / 1000) + 60,
      }),
    );
    const asked = <T>(work: (trx: Any) => Promise<T>) =>
      store.rows.transaction().execute(async (trx) => {
        await sql`select set_config('app.claim', ${signed}, true)`.execute(trx);
        return work(trx);
      });
    expect(
      (await asked((trx) => sql<{ n: string }>`select count(*) as n from ${notes}`.execute(trx)))
        .rows[0]?.n,
    ).toBe("0");
    await expect(
      asked((trx) =>
        sql`insert into ${notes} (id, body) values (vx.uuid7(), 'nobody')`.execute(trx),
      ),
    ).rejects.toThrow(/row-level security/);
    // And with no claim at all.
    expect(
      (
        await store.rows
          .transaction()
          .execute((trx) => sql<{ n: string }>`select count(*) as n from ${notes}`.execute(trx))
      ).rows[0]?.n,
    ).toBe("0");
  });

  test("a table's rows reached through the API are its own workspace's, as before", async () => {
    const client = await t.signIn("admin@acme.example", PASSWORD);
    const ws = `/tenants/${place.acme.tenantId}/workspaces/${place.acmeOther.workspaceId}`;
    const listed = await client.get(`${ws}/rows/notes`);
    expect(listed.status, JSON.stringify(listed.body)).toBe(200);
    expect(listed.body.items.map((row: Any) => row.body)).toEqual(["a note of acme/other"]);
  });
});

describe("an upgrade brings every table's policies up to this", () => {
  /** Every policy on a workspace table, and whether it names the workspace. */
  const policies = async () =>
    (
      await sql<{ line: string; placed: boolean }>`
        select schemaname || '.' || tablename || ' ' || policyname as line,
          (coalesce(qual, '') || coalesce(with_check, '')) like '%->> ''workspace''::text) =%'
            as placed
        from pg_policies where schemaname ~ '^ws_[0-9a-f]{32}$' order by 1
      `.execute(data)
    ).rows;

  /** Puts back a table's policies as 0.13.1 made them: what the rules say, and nothing of the workspace. */
  async function asBefore(at: DataPlace, table: string, kind: "open" | "rules" | "owner") {
    const store = await t.kernel.data.forTenant(at.tenantId);
    const target = await tableOf(at, table);
    const role = sql.id(store.role);
    const claim = sql`(select vx.claim())`;
    const everything = sql`coalesce((${claim} ->> 'all')::boolean, false)`;
    await data.transaction().execute(async (trx) => {
      for (const name of ["rows", "rows_read", "rows_insert", "rows_update", "rows_delete"]) {
        await sql`drop policy if exists ${sql.id(name)} on ${target}`.execute(trx);
      }
      if (kind === "open") {
        await sql`create policy rows on ${target} for all to ${role} using (true) with check (true)`.execute(
          trx,
        );
      } else if (kind === "owner") {
        const allowed = sql`${everything} or (coalesce((${claim} ->> 'principal'), '') <> '' and owner_id::text = (${claim} ->> 'principal'))`;
        await sql`create policy rows on ${target} for all to ${role} using (${allowed}) with check (${allowed})`.execute(
          trx,
        );
      } else {
        const allowed = sql`${everything} or team::text in (select jsonb_array_elements_text(coalesce(${claim} -> 'groups', '[]'::jsonb)))`;
        await sql`create policy rows_read on ${target} for select to ${role} using (${allowed})`.execute(
          trx,
        );
        await sql`create policy rows_insert on ${target} for insert to ${role} with check (${allowed})`.execute(
          trx,
        );
        await sql`create policy rows_update on ${target} for update to ${role} using (${allowed}) with check (${allowed})`.execute(
          trx,
        );
        await sql`create policy rows_delete on ${target} for delete to ${role} using (${allowed})`.execute(
          trx,
        );
      }
    });
  }

  test("every table made by the platform has policies that name its workspace", async () => {
    const found = await policies();
    expect(found.length).toBeGreaterThanOrEqual(3 * 3);
    expect(found.filter((one) => !one.placed)).toEqual([]);
  });

  test("tables with the policies of 0.13.1 are given the new ones, and keep their rows", async () => {
    const store = await t.kernel.data.forTenant(place.acme.tenantId);
    for (const at of [place.acme, place.acmeOther, place.bolt]) {
      await asBefore(at, "notes", "open");
      await asBefore(at, "tasks", "rules");
      await asBefore(at, "owned", "owner");
    }
    expect((await policies()).filter((one) => !one.placed).length).toBeGreaterThan(0);
    // As they were: another workspace's rows are let through by the open table's policy.
    expect(await seen(place.acme, place.bolt, "notes")).toBe(1);

    expect(await upgradePolicies(store.owner, store.role)).toBe(9);
    expect((await policies()).filter((one) => !one.placed)).toEqual([]);
    expect(await upgradePolicies(store.owner, store.role)).toBe(0);
    expect(await seen(place.acme, place.bolt, "notes")).toBe(0);
    expect(await seen(place.acme, place.bolt, "tasks", red)).toBe(0);
    expect(await seen(place.bolt, place.bolt, "notes")).toBe(1);
    expect(await seen(place.bolt, place.bolt, "tasks", red)).toBe(1);
    expect(await seen(place.bolt, place.bolt, "owned")).toBe(1);
  });

  test("an upgrade does not wait long for a table in use: it does the others, and that one later", async () => {
    const store = await t.kernel.data.forTenant(place.acme.tenantId);
    await asBefore(place.acme, "notes", "open");
    await asBefore(place.bolt, "notes", "open");
    const held = await physical(place.acme, "notes");
    const busy: string[] = [];
    // A long read of one table, still open while the upgrade runs.
    let release = () => {};
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    let reading = () => {};
    const isReading = new Promise<void>((resolve) => {
      reading = resolve;
    });
    const reader = data.transaction().execute(async (trx) => {
      await sql`select count(*) from ${await tableOf(place.acme, "notes")}`.execute(trx);
      reading();
      await released;
    });
    await isReading;
    try {
      const began = Date.now();
      const done = await upgradePolicies(store.owner, store.role, {
        lockWaitMs: 50,
        onLeft: (_schema, table) => busy.push(table),
      });
      expect(done).toBe(1);
      expect(busy).toEqual([held]);
      // Five tries, each waiting a little longer: well under a second in all.
      expect(Date.now() - began).toBeLessThan(5_000);
    } finally {
      release();
      await reader;
    }
    expect(await upgradePolicies(store.owner, store.role)).toBe(1);
    expect((await policies()).filter((one) => !one.placed)).toEqual([]);
  });

  test("an upgrade stops at its time budget, and leaves the rest for the next try", async () => {
    const store = await t.kernel.data.forTenant(place.acme.tenantId);
    await asBefore(place.acme, "notes", "open");
    await asBefore(place.bolt, "notes", "open");
    const left: string[] = [];
    const done = await upgradePolicies(store.owner, store.role, {
      budgetMs: -1,
      onLeft: (schema, table) => left.push(`${schema}.${table}`),
    });
    expect(done).toBe(0);
    const notes = [
      `${workspaceSchema(place.acme.workspaceId)}.${await physical(place.acme, "notes")}`,
      `${workspaceSchema(place.bolt.workspaceId)}.${await physical(place.bolt, "notes")}`,
    ];
    expect(left.filter((table) => notes.includes(table))).toHaveLength(2);
    expect(await upgradePolicies(store.owner, store.role)).toBe(2);
  });

  test("one replica upgrades a database at a time: another finds it under way and does nothing", async () => {
    const store = await t.kernel.data.forTenant(place.acme.tenantId);
    await asBefore(place.acme, "notes", "open");
    let held = false;
    await data.connection().execute(async (db) => {
      await sql`select pg_advisory_lock(7265100899)`.execute(db);
      try {
        const done = await upgradePolicies(store.owner, store.role, {
          onHeld: () => {
            held = true;
          },
        });
        expect(done).toBe(0);
      } finally {
        await sql`select pg_advisory_unlock(7265100899)`.execute(db);
      }
    });
    expect(held).toBe(true);
    expect(await upgradePolicies(store.owner, store.role)).toBe(1);
  });

  test("a table the upgrade left is brought up to date at its workspace's next deploy", async () => {
    await asBefore(place.acme, "notes", "open");
    expect((await policies()).filter((one) => !one.placed).length).toBeGreaterThan(0);
    const client = await t.signIn("admin@acme.example", PASSWORD);
    const ws = `/tenants/${place.acme.tenantId}/workspaces/${place.acme.workspaceId}`;
    const unsigned = {
      formatVersion: 1 as const,
      sdkVersion: "0.2.0",
      core: { min: "0.0.0", below: "99.0.0" },
      manifests: [
        {
          kind: "table",
          schemaVersion: 1,
          path: "deployed",
          ownership: "code" as const,
          body: { columns: { label: { type: "text" } } },
        },
      ],
      code: "export const x = 1;",
    };
    const uploaded = await client.post(`${ws}/bundles`, {
      ...unsigned,
      digest: bundleDigest(unsigned as never),
    });
    expect(uploaded.status, JSON.stringify(uploaded.body)).toBe(201);
    const deployed = await client.post(`${ws}/deployments`, { bundleId: uploaded.body.id });
    expect(deployed.status, JSON.stringify(deployed.body)).toBe(201);
    expect((await policies()).filter((one) => !one.placed)).toEqual([]);
    expect(await seen(place.acme, place.acme, "notes")).toBe(2);
  });

  test("a workspace table the catalog does not know is left with no policy, so nothing reads it", async () => {
    const store = await t.kernel.data.forTenant(place.acme.tenantId);
    const schema = workspaceSchema(place.acme.workspaceId);
    const stray = sql.id(schema, "t_stray");
    await sql`create table ${stray} (id uuid primary key, note text)`.execute(data);
    await sql`alter table ${stray} enable row level security`.execute(data);
    await sql`grant select on ${stray} to ${sql.id(store.role)}`.execute(data);
    await sql`create policy rows on ${stray} for all to ${sql.id(store.role)} using (true) with check (true)`.execute(
      data,
    );
    await sql`insert into ${stray} values (gen_random_uuid(), 'kept')`.execute(data);
    try {
      expect(await upgradePolicies(store.owner, store.role)).toBe(1);
      const left = await sql`
        select 1 from pg_policies where schemaname = ${schema} and tablename = 't_stray'
      `.execute(data);
      expect(left.rows).toEqual([]);
      const read = await withData(t.kernel, place.acme, everyone, async (trx) =>
        Number(
          (await sql<{ n: string }>`select count(*) as n from ${stray}`.execute(trx)).rows[0]?.n,
        ),
      );
      expect(read).toBe(0);
      // Its rows are still there for the platform.
      const kept = await sql<{ n: string }>`select count(*) as n from ${stray}`.execute(data);
      expect(kept.rows[0]?.n).toBe("1");
      expect(await upgradePolicies(store.owner, store.role)).toBe(0);
    } finally {
      await sql`drop table ${stray}`.execute(data);
    }
  });

  test("a rule's function made before the workspace check is dropped, or kept from the data role while a table still calls it", async () => {
    const store = await t.kernel.data.forTenant(place.acme.tenantId);
    const schema = workspaceSchema(place.acme.workspaceId);
    const notes = await tableOf(place.acme, "notes");
    const role = sql.id(store.role);
    const made = async (name: string) => {
      const fn = sql.id(schema, name);
      await sql`
        create function ${fn}() returns setof uuid language sql stable security definer
        set search_path = pg_catalog, pg_temp
        as ${sql.raw(`$rr$ select id from ${schema}.${await physical(place.acme, "notes")} $rr$`)}
      `.execute(data);
      await sql`grant execute on function ${fn}() to ${role}`.execute(data);
      return fn;
    };
    const callable = async (name: string) =>
      (
        await sql<{ ok: boolean | null }>`
          select has_function_privilege(${store.role}, p.oid, 'execute') as ok
          from pg_proc p join pg_namespace n on n.oid = p.pronamespace
          where n.nspname = ${schema} and p.proname = ${name}
        `.execute(data)
      ).rows[0]?.ok ?? null;

    // One no policy calls: dropped.
    await made("rr_t_unused");
    expect(await callable("rr_t_unused")).toBe(true);
    await upgradePolicies(store.owner, store.role);
    expect(await callable("rr_t_unused")).toBeNull();

    // One a table not yet upgraded still calls: kept from the data role until it is.
    const fn = await made("rr_t_called");
    await asBefore(place.acme, "notes", "open");
    await sql`drop policy rows on ${notes}`.execute(data);
    await sql`create policy rows on ${notes} for all to ${role} using (id = any (array(select ${fn}())))`.execute(
      data,
    );
    let release = () => {};
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    let reading = () => {};
    const isReading = new Promise<void>((resolve) => {
      reading = resolve;
    });
    const reader = data.transaction().execute(async (trx) => {
      await sql`select count(*) from ${notes}`.execute(trx);
      reading();
      await released;
    });
    await isReading;
    try {
      await upgradePolicies(store.owner, store.role, { lockWaitMs: 50 });
      expect(await callable("rr_t_called")).toBe(false);
    } finally {
      release();
      await reader;
    }
    await upgradePolicies(store.owner, store.role);
    expect(await callable("rr_t_called")).toBeNull();
    expect((await policies()).filter((one) => !one.placed)).toEqual([]);
  });
});
