import { setTimeout as sleep } from "node:timers/promises";
import { type Kysely, type PlatformSchema, sql } from "@volvel/db";
import { createTestDatabase, type TestDatabase } from "@volvel/db/testing";
import { type Bundle, type BundleManifest, bundleDigest } from "@volvel/manifest";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { workspaceSchema } from "./kernel/data/apply.js";
import { changeMarks, foldChanges } from "./kernel/data/marks.js";
import { describeTable, insertRows, withData } from "./kernel/data/rows.js";
import { type Client, startTestApp, type TestApp } from "./testing.js";

/**
 * #423, decision 0014 §5: every write to a workspace table leaves a table-level change
 * mark, whichever way it is written. Each path that writes a table is taken here, and the
 * log is read after it. This suite runs twice: with the tenant's tables in the platform
 * database, and in a database of their own (change-marks-dedicated.test.ts).
 */
const DEDICATED = process.env.VX_DATA_MODE === "dedicated";
const PASSWORD = "a-good-long-password";

let t: TestApp;
let data: Kysely<PlatformSchema>;
let dedicatedDb: TestDatabase | undefined;
let tenant: string;
let dev: string;
let prod: string;
let alice: Client;
let carol: Client; // rows only, through the table's policy

// biome-ignore lint/suspicious/noExplicitAny: response bodies are inspected freely
type Any = any;

const table = (path: string, columns: Record<string, object>): BundleManifest => ({
  kind: "table",
  schemaVersion: 1,
  path,
  ownership: "code",
  body: { columns },
});
const items = table("items", { label: { type: "text" }, n: { type: "integer" } });
const notes = table("notes", { body: { type: "text" } });

let made = 0;
function bundle(manifests: BundleManifest[]): Bundle {
  made += 1;
  const unsigned = {
    formatVersion: 1 as const,
    sdkVersion: "0.2.0",
    core: { min: "0.0.0", below: "99.0.0" },
    manifests,
    code: `export const marker = ${made};`,
  };
  return { ...unsigned, digest: bundleDigest(unsigned) };
}
const ws = (id = dev) => `/tenants/${tenant}/workspaces/${id}`;
async function deploy(content: Bundle, workspace = dev) {
  const uploaded = await alice.post(`${ws(workspace)}/bundles`, content);
  expect(uploaded.status, JSON.stringify(uploaded.body)).toBe(201);
  const deployed = await alice.post(`${ws(workspace)}/deployments`, {
    bundleId: uploaded.body.id,
  });
  expect(deployed.status, JSON.stringify(deployed.body)).toBe(201);
}

async function tableId(workspace: string, name: string): Promise<string> {
  const row = await data
    .selectFrom("data_table")
    .select("id")
    .where("workspace_id", "=", workspace)
    .where("name", "=", name)
    .where("status", "=", "active")
    .executeTakeFirstOrThrow();
  return row.id;
}
/** Rows of the change log not folded yet, for one table. */
async function logged(id: string): Promise<number> {
  const found = await sql<{
    n: string;
  }>`select count(*) as n from data_change where table_id = ${id}`.execute(data);
  return Number(found.rows[0]?.n ?? 0);
}
/** How many log rows a piece of work adds for one table. */
async function added(id: string, work: () => Promise<unknown>): Promise<number> {
  const before = await logged(id);
  await work();
  return (await logged(id)) - before;
}
async function fold(): Promise<number> {
  for (let i = 0; i < 50; i++) {
    const done = await foldChanges(data);
    if (done !== "busy") return done;
    await sleep(20);
  }
  throw new Error("the fold stayed busy");
}

beforeAll(async () => {
  t = await startTestApp();
  const roles = Object.fromEntries(
    (
      await t.db.selectFrom("role").select(["id", "name"]).where("builtin", "=", true).execute()
    ).map((role) => [role.name, role.id]),
  );
  if (DEDICATED) {
    dedicatedDb = await createTestDatabase();
    const registered = await t.admin.put("/instance/database-locations/marks-db", {
      connectionString: dedicatedDb.connectionString,
      description: "Marks' own database",
    });
    expect(registered.status, JSON.stringify(registered.body)).toBe(204);
  }
  const created = await t.admin.post("/tenants", {
    slug: "marks",
    name: "Marks",
    ...(DEDICATED ? { dataLocation: "marks-db" } : {}),
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  tenant = created.body.id;
  const grant = await t.admin.post(`/tenants/${tenant}/access-grants`, {
    reason: "Setup",
    roleId: roles.tenant_admin,
  });
  const admin = await t.admin.post(`/tenants/${tenant}/members`, {
    email: "alice@marks.example",
    name: "Alice",
    password: PASSWORD,
  });
  await t.admin.post(`/tenants/${tenant}/bindings`, {
    principalType: "member",
    principalId: admin.body.id,
    roleId: roles.tenant_admin,
  });
  await t.admin.delete(`/tenants/${tenant}/access-grants/${grant.body.id}`);
  alice = await t.signIn("alice@marks.example", PASSWORD);
  prod = (
    await alice.post(`/tenants/${tenant}/workspaces`, {
      slug: "main",
      name: "Main",
      type: "production",
    })
  ).body.id;
  dev = (
    await alice.post(`/tenants/${tenant}/workspaces`, {
      slug: "main-dev",
      name: "Dev",
      type: "dev",
    })
  ).body.id;
  const rowsOnly = (
    await alice.post(`/tenants/${tenant}/roles`, {
      name: "rows_only",
      permissions: ["data:read", "data:write"],
    })
  ).body.id;
  const member = await alice.post(`/tenants/${tenant}/members`, {
    email: "carol@marks.example",
    name: "Carol",
    password: PASSWORD,
  });
  await alice.post(`/tenants/${tenant}/bindings`, {
    principalType: "member",
    principalId: member.body.id,
    roleId: rowsOnly,
  });
  carol = await t.signIn("carol@marks.example", PASSWORD);
  data = (await t.kernel.data.forTenant(tenant)).owner;
  await deploy(bundle([items, notes]));
}, 60_000);

afterAll(async () => {
  await t.stop();
  await dedicatedDb?.drop();
});

describe("the change trigger", () => {
  test("a deploy puts one statement trigger on each table, after every kind of write, naming its catalog ID", async () => {
    for (const name of ["items", "notes"]) {
      const id = await tableId(dev, name);
      const found = await sql<{ definition: string }>`
        select pg_get_triggerdef(g.oid) as definition from pg_trigger g
        join pg_class c on c.oid = g.tgrelid join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = ${workspaceSchema(dev)} and c.relname = ${`t_${name}`} and not g.tgisinternal
      `.execute(data);
      expect(found.rows).toHaveLength(1);
      expect(found.rows[0]?.definition).toMatch(
        /AFTER INSERT OR DELETE OR UPDATE OR TRUNCATE ON .* FOR EACH STATEMENT EXECUTE FUNCTION .*data_table_changed\('([0-9a-f-]{36})'\)/,
      );
      expect(found.rows[0]?.definition).toContain(`'${id}'`);
    }
  });

  test("the function runs as its owner: the rows role fires it, and cannot write the log or a mark itself", async () => {
    const store = await t.kernel.data.forTenant(tenant);
    const fn = await sql<{ definer: boolean; owner: string; me: string }>`
      select p.prosecdef as definer, pg_get_userbyid(p.proowner) as owner, current_user as me
      from pg_proc p where p.proname = 'data_table_changed'
    `.execute(store.owner);
    expect(fn.rows[0]).toMatchObject({ definer: true });
    expect(fn.rows[0]?.owner).toBe(fn.rows[0]?.me);
    const id = await tableId(dev, "items");
    await expect(
      sql`insert into data_change (table_id, at) values (${id}, now())`.execute(store.rows),
    ).rejects.toThrow(/permission denied/);
    await expect(
      sql`insert into data_mark (table_id, sequence, changed_at, folded_at) values (${id}, 99, now(), now())`.execute(
        store.rows,
      ),
    ).rejects.toThrow(/permission denied/);
    await expect(sql`delete from data_change`.execute(store.rows)).rejects.toThrow(
      /permission denied/,
    );
    await expect(sql`select * from data_mark`.execute(store.rows)).rejects.toThrow(
      /permission denied/,
    );
    // Nor can it put the function on a table of its own to write the log for another table.
    await expect(
      sql`create temporary table forged (id int)`
        .execute(store.rows)
        .then(() =>
          sql
            .raw(
              `create trigger forged after insert on forged for each statement execute function public.data_table_changed('${id}')`,
            )
            .execute(store.rows),
        ),
    ).rejects.toThrow(/permission denied/);
  });
});

describe("every way of writing a table marks it", () => {
  test("the row API: one log row a statement, for one row or a thousand", async () => {
    const id = await tableId(dev, "items");
    expect(await added(id, () => carol.post(`${ws()}/rows/items`, { label: "one", n: 1 }))).toBe(1);
    const many = Array.from({ length: 1000 }, (_, i) => ({ label: `bulk ${i}`, n: i }));
    let made: Any;
    expect(
      await added(id, async () => {
        made = await carol.post(`${ws()}/rows/items`, { rows: many });
      }),
    ).toBe(1);
    expect(made.status).toBe(201);
    const first = made.body.items[0].id as string;
    expect(
      await added(id, () => carol.patch(`${ws()}/row/${first}/items`, { label: "changed" })),
    ).toBe(1);
    expect(await added(id, () => carol.delete(`${ws()}/row/${first}/items`))).toBe(1);
    const some = made.body.items.slice(1, 50).map((row: Any) => row.id);
    expect(await added(id, () => carol.post(`${ws()}/row-deletions/items`, { ids: some }))).toBe(1);
    // Another table is not marked by them.
    expect(await logged(await tableId(dev, "notes"))).toBe(0);
  });

  test("a write the platform makes for no person, as an app's feedback row is kept, marks it too", async () => {
    const id = await tableId(dev, "notes");
    const store = await t.kernel.data.forTenant(tenant);
    const target = await describeTable(store.owner, dev, "notes");
    expect(
      await added(id, () =>
        withData(
          t.kernel,
          { tenantId: tenant, workspaceId: dev },
          { principalId: null, all: true },
          (db) =>
            insertRows(db, target, [{ body: "from an app" }], { principalId: null, all: true }),
        ),
      ),
    ).toBe(1);
  });

  test("a write that is rolled back leaves no mark; a truncate leaves one", async () => {
    const id = await tableId(dev, "notes");
    const target = sql.id(workspaceSchema(dev), "t_notes");
    expect(
      await added(id, async () => {
        await expect(
          data.transaction().execute(async (trx) => {
            await sql`insert into ${target} (id, body) select gen_random_uuid(), 'gone' from generate_series(1, 500)`.execute(
              trx,
            );
            await sql`update ${target} set body = 'gone too'`.execute(trx);
            throw new Error("rolled back");
          }),
        ).rejects.toThrow("rolled back");
      }),
    ).toBe(0);
    expect(await added(id, () => sql`truncate ${target}`.execute(data))).toBe(1);
    // A statement that changes no row still marks the table (decision 0014 §5).
    expect(
      await added(id, () => sql`update ${target} set body = 'x' where false`.execute(data)),
    ).toBe(1);
  });

  test("a table taken back after it was retired keeps marking", async () => {
    await deploy(bundle([items]));
    await deploy(bundle([items, notes]));
    const id = await tableId(dev, "notes");
    expect(
      await added(id, () => alice.post(`${ws()}/rows/notes`, { body: "after it came back" })),
    ).toBe(1);
  });

  test("a promotion makes each table with its trigger, and a write there marks it", async () => {
    expect((await alice.patch(ws(dev), { linkedWorkspaceId: prod })).status).toBe(200);
    const promoted = await alice.post(`${ws(dev)}/promotions`);
    expect(promoted.status, JSON.stringify(promoted.body)).toBe(201);
    const id = await tableId(prod, "items");
    expect(id).not.toBe(await tableId(dev, "items"));
    expect(
      await added(id, () => alice.post(`${ws(prod)}/rows/items`, { label: "in production" })),
    ).toBe(1);
  });

  test("a clone with data makes each table with a trigger of its own, and copying the rows marks it", async () => {
    const asked = await alice.post(`${ws(dev)}/clones`, {
      slug: "copy",
      name: "Copy",
      withData: true,
    });
    expect(asked.status, JSON.stringify(asked.body)).toBe(202);
    let now: Any = asked;
    for (let i = 0; i < 200; i++) {
      now = await alice.get(`/tenants/${tenant}/workspace-clones/${asked.body.id}`);
      if (now.body.status !== "running" && now.body.status !== "queued") break;
      await sleep(50);
    }
    expect(now.body.status, JSON.stringify(now.body)).toBe("succeeded");
    const copy = now.body.workspaceId as string;
    const id = await tableId(copy, "items");
    expect(id).not.toBe(await tableId(dev, "items"));
    expect(await logged(id)).toBeGreaterThan(0);
    const rows = (await alice.get(`${ws(copy)}/rows/items?limit=1`)).body.items;
    expect(rows.length).toBe(1);
  });
});

describe("the fold", () => {
  test("it counts statements into one mark a table, with the time of the last, and empties the log", async () => {
    const id = await tableId(dev, "items");
    await fold();
    const before = (await changeMarks(data, [id])).get(id);
    expect(before?.sequence).toBeGreaterThan(0);
    for (let i = 0; i < 3; i++) await alice.post(`${ws()}/rows/items`, { label: `x${i}` });
    const lastWrite = new Date();
    expect(await logged(id)).toBe(3);
    expect(await fold()).toBeGreaterThanOrEqual(3);
    expect(await logged(id)).toBe(0);
    const after = (await changeMarks(data, [id])).get(id);
    expect(after?.sequence).toBe((before?.sequence ?? 0) + 3);
    expect(after?.changedAt?.getTime()).toBeGreaterThan(before?.changedAt?.getTime() ?? 0);
    expect(after?.changedAt?.getTime()).toBeLessThanOrEqual(lastWrite.getTime() + 1000);
    // Nothing new: the mark stays as it was.
    await fold();
    expect((await changeMarks(data, [id])).get(id)).toEqual(after);
    // A table no statement wrote has none yet.
    const unknown = "01900000-0000-7000-8000-000000000000";
    expect((await changeMarks(data, [unknown])).get(unknown)).toEqual({
      sequence: 0,
      changedAt: null,
    });
  });

  test("one replica folds a database at a time", async () => {
    await data.transaction().execute(async (trx) => {
      await sql`select pg_advisory_xact_lock(hashtext('volvel:change-fold'))`.execute(trx);
      expect(await foldChanges(data)).toBe("busy");
    });
    expect(await foldChanges(data)).not.toBe("busy");
  });

  test("two writers to one table never wait for each other, nor for the fold", async () => {
    const id = await tableId(dev, "notes");
    const target = sql.id(workspaceSchema(dev), "t_notes");
    await fold();
    const before = (await changeMarks(data, [id])).get(id)?.sequence ?? 0;
    const first = await data.startTransaction().execute();
    const second = await data.startTransaction().execute();
    try {
      await sql`insert into ${target} (id, body) values (gen_random_uuid(), 'first')`.execute(
        first,
      );
      // With the first still open, the second goes through at once.
      await sql`set local lock_timeout = '500ms'`.execute(second);
      await sql`insert into ${target} (id, body) values (gen_random_uuid(), 'second')`.execute(
        second,
      );
      await second.commit().execute();
      // The fold sees what is committed, and does not wait for the first either.
      await sql`set lock_timeout = '500ms'`.execute(data);
      expect(await fold()).toBeGreaterThanOrEqual(1);
      expect((await changeMarks(data, [id])).get(id)?.sequence).toBe(before + 1);
      await first.commit().execute();
    } finally {
      await second
        .rollback()
        .execute()
        .catch(() => {});
      await first
        .rollback()
        .execute()
        .catch(() => {});
    }
    await fold();
    expect((await changeMarks(data, [id])).get(id)?.sequence).toBe(before + 2);
  });

  test("deleting a workspace takes its marks with it, and the fold drops the log of a table that is gone", async () => {
    const throwaway = (
      await alice.post(`/tenants/${tenant}/workspaces`, {
        slug: "throwaway",
        name: "Throwaway",
        type: "dev",
      })
    ).body.id as string;
    await deploy(bundle([notes]), throwaway);
    const id = await tableId(throwaway, "notes");
    await alice.post(`${ws(throwaway)}/rows/notes`, { body: "kept a moment" });
    await fold();
    expect((await changeMarks(data, [id])).get(id)?.sequence).toBe(1);
    await alice.post(`${ws(throwaway)}/rows/notes`, { body: "not folded" });
    expect(await logged(id)).toBe(1);
    const removed = await alice.delete(`${ws(throwaway)}?confirm=throwaway`);
    expect(removed.status, JSON.stringify(removed.body)).toBeLessThan(300);
    const marks = await data.selectFrom("data_mark").select("table_id").where("table_id", "=", id);
    expect(await marks.execute()).toEqual([]);
    await fold();
    expect(await logged(id)).toBe(0);
    expect(await marks.execute()).toEqual([]);
  });
});
