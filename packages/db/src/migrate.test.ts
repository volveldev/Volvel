import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "kysely";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { Database } from "./database.js";
import {
  DatabaseNewerThanCodeError,
  MigrationChecksumError,
  MigrationFailedError,
  MigrationFilesError,
} from "./errors.js";
import { loadMigrations } from "./migrate.js";
import { createTestDatabase, type TestDatabase } from "./testing.js";

const FIXTURES = [
  ["0001_first.sql", "create table first (id integer primary key);"],
  [
    "0002_second.sql",
    "create table second (id integer primary key); insert into second values (1);",
  ],
  ["0003_third.sql", "alter table first add column note text;"],
] as const;

let testDb: TestDatabase;
let dirs: string[];
let databases: Database[];

async function migrationsDir(count: number, overrides: Record<string, string> = {}) {
  const dir = await mkdtemp(join(tmpdir(), "migrations-"));
  dirs.push(dir);
  for (const [name, contents] of FIXTURES.slice(0, count)) {
    await writeFile(join(dir, name), overrides[name] ?? contents);
  }
  return dir;
}

function open(migrationsDir?: string) {
  const database = new Database({
    connectionString: testDb.connectionString,
    ...(migrationsDir ? { migrationsDir } : {}),
  });
  databases.push(database);
  return database;
}

async function tables(database: Database) {
  const result = await sql<{ table_name: string }>`
    select table_name from information_schema.tables
    where table_schema = 'public' order by table_name
  `.execute(database.router.platform());
  return result.rows.map((row) => row.table_name);
}

beforeEach(async () => {
  testDb = await createTestDatabase();
  dirs = [];
  databases = [];
});

afterEach(async () => {
  await Promise.all(databases.map((database) => database.close()));
  await testDb.drop();
  await Promise.all(dirs.map((dir) => rm(dir, { recursive: true })));
});

describe("built-in migrations", () => {
  test("apply to an empty database", async () => {
    const database = open();
    const files = await loadMigrations(join(import.meta.dirname, "../migrations"));
    const result = await database.migrate();
    expect(result.applied).toHaveLength(files.length);
    expect(result.level).toBe(files.length);
    expect(await database.migrationLevel()).toBe(files.length);
    expect(await tables(database)).toContain("tenant");
  });

  test("a second run applies nothing", async () => {
    const database = open();
    await database.migrate();
    const again = await database.migrate();
    expect(again.applied).toEqual([]);
  });

  test("step input is optional, so a step from before it was kept reads as it did (#147)", async () => {
    const database = open();
    await database.migrate();
    const columns = await sql<{ column_name: string; is_nullable: string }>`
      select column_name, is_nullable from information_schema.columns
      where table_schema = 'public' and table_name = 'step_run' and column_name in ('input', 'input_ref')
      order by column_name
    `.execute(database.router.platform());
    expect(columns.rows).toEqual([
      { column_name: "input", is_nullable: "YES" },
      { column_name: "input_ref", is_nullable: "YES" },
    ]);
    // A start keeps one sample under a name.
    const unique = await sql<{ n: string }>`
      select count(*) as n from pg_indexes
      where tablename = 'flow_sample' and indexdef like '%UNIQUE%(workspace_id, flow_key, start_key, name)%'
    `.execute(database.router.platform());
    expect(Number(unique.rows[0]?.n)).toBe(1);
  });
});

describe("an idempotency key of a script or flow (#1169)", () => {
  test("the first run of a pair that is there twice keeps the key", async () => {
    const files = await loadMigrations(join(import.meta.dirname, "../migrations"));
    const file = files.find((one) => one.name.includes("run_key_of_resource"));
    if (!file) throw new Error("no such migration");
    const database = open();
    await database.migrate(file.version - 1);
    const db = database.router.platform();
    const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
    await db.connection().execute(async (connection) => {
      // The rows these point to are not what is under test.
      await sql`set session_replication_role = replica`.execute(connection);
      // One resource that ran at three paths, another at the first of them, and none at all.
      for (const [n, resource, path, key, day] of [
        [3, uuid(90), "one", "today", 1],
        [2, uuid(90), "uno", "today", 2],
        [1, uuid(90), "eins", "today", 3],
        [4, uuid(90), "uno", "other", 4],
        [5, uuid(91), "two", "today", 5],
        [6, null, "gone", "today", 6],
        [7, null, "gone-too", "today", 7],
      ] as const) {
        const created = `2026-11-0${day}T00:00:00Z`;
        await sql`insert into run (id, tenant_id, workspace_id, resource_id, script_path, bundle_id, status, max_attempts, trigger_type, started_by_type, idempotency_key, created_at)
          values (${uuid(n)}, ${uuid(80)}, ${uuid(81)}, ${resource}, ${path}, ${uuid(82)}, 'succeeded', 1, 'manual', 'member', ${key}, ${created})`.execute(
          connection,
        );
        await sql`insert into flow_run (id, tenant_id, workspace_id, resource_id, flow_path, bundle_id, trigger_node, status, trigger_type, started_by_type, idempotency_key, created_at)
          values (${uuid(n)}, ${uuid(80)}, ${uuid(81)}, ${resource}, ${path}, ${uuid(82)}, 'start', 'succeeded', 'manual', 'member', ${key}, ${created})`.execute(
          connection,
        );
      }
    });
    await database.migrate();
    for (const table of ["run", "flow_run"] as const) {
      const kept = await db.selectFrom(table).select(["id", "idempotency_key as key"]).execute();
      const key = (n: number) => kept.find((one) => one.id === uuid(n))?.key;
      expect(kept).toHaveLength(7);
      expect([3, 4, 5, 6, 7].map(key)).toEqual(["today", "other", "today", "today", "today"]);
      // The later ones have one of their own, as a run that was sent none.
      expect(key(2)).toMatch(/^[0-9a-f-]{36}$/);
      expect(key(1)).toMatch(/^[0-9a-f-]{36}$/);
      expect(key(1)).not.toBe(key(2));
    }
  });
});

describe("runner", () => {
  test("reports level 0 before any migration exists", async () => {
    const database = open(await migrationsDir(0));
    const result = await database.migrate();
    expect(result).toEqual({ applied: [], level: 0 });
    expect(await database.migrationLevel()).toBe(0);
  });

  test.each([0, 1, 2])("reaches the newest version from migration point %i", async (start) => {
    if (start > 0) {
      await open(await migrationsDir(start)).migrate();
    }
    const database = open(await migrationsDir(3));
    const result = await database.migrate();
    expect(result.applied.map((m) => m.version)).toEqual([1, 2, 3].slice(start));
    expect(result.level).toBe(3);
    expect(await tables(database)).toEqual(["first", "platform_migration", "second"]);
  });

  test("racing runners apply each migration once", async () => {
    const dir = await migrationsDir(3);
    const results = await Promise.all([1, 2, 3, 4].map(() => open(dir).migrate()));
    const applied = results.flatMap((result) => result.applied.map((m) => m.version));
    expect(applied.sort()).toEqual([1, 2, 3]);
    expect(results.every((result) => result.level === 3)).toBe(true);
  });

  test("refuses a database newer than the code", async () => {
    await open(await migrationsDir(3)).migrate();
    const older = open(await migrationsDir(2));
    await expect(older.migrate()).rejects.toBeInstanceOf(DatabaseNewerThanCodeError);
  });

  test("refuses an edited migration", async () => {
    await open(await migrationsDir(2)).migrate();
    const edited = open(
      await migrationsDir(2, { "0001_first.sql": "create table first (id bigint primary key);" }),
    );
    await expect(edited.migrate()).rejects.toBeInstanceOf(MigrationChecksumError);
  });

  test("rolls back a failing migration and keeps the ones before it", async () => {
    const database = open(
      await migrationsDir(3, {
        "0002_second.sql": "create table second (id integer primary key); select 1 / 0;",
      }),
    );
    await expect(database.migrate()).rejects.toBeInstanceOf(MigrationFailedError);
    expect(await database.migrationLevel()).toBe(1);
    expect(await tables(database)).toEqual(["first", "platform_migration"]);
  });

  test("rejects a gap in versions and a badly named file", async () => {
    const gap = await migrationsDir(1);
    await writeFile(join(gap, "0003_third.sql"), "select 1;");
    await expect(loadMigrations(gap)).rejects.toBeInstanceOf(MigrationFilesError);

    const badName = await migrationsDir(1);
    await writeFile(join(badName, "second.sql"), "select 1;");
    await expect(loadMigrations(badName)).rejects.toBeInstanceOf(MigrationFilesError);
  });
});

describe("a database that takes no writes", () => {
  /** Makes the test database read-only for every connection made from now on. */
  async function readOnly(database: Database) {
    const name = new URL(testDb.connectionString).pathname.slice(1);
    await sql`alter database ${sql.id(name)} set default_transaction_read_only = on`.execute(
      database.router.platform(),
    );
  }

  test("an up-to-date one is found to be so by reading alone", async () => {
    const dir = await migrationsDir(3);
    const first = open(dir);
    await first.migrate();
    await readOnly(first);
    const later = open(dir);
    expect(await later.readOnly()).toBe(true);
    expect(await later.migrate()).toEqual({ applied: [], level: 3 });
    await expect(
      sql`insert into first (id) values (1)`.execute(later.router.platform()),
    ).rejects.toMatchObject({ code: "25006" });
  });

  test("one with migrations to apply still fails to migrate", async () => {
    const first = open(await migrationsDir(2));
    await first.migrate();
    expect(await first.readOnly()).toBe(false);
    await readOnly(first);
    await expect(open(await migrationsDir(3)).migrate()).rejects.toThrow();
  });
});

describe("0111, an approval's outcomes", () => {
  const OLD = {
    nodes: {
      low: { type: "trigger", trigger: { type: "manual" } },
      approve: { type: "approval", title: "Approve" },
      place: { type: "set", values: { a: "1" } },
      refused: { type: "set", values: { a: "2" } },
    },
    edges: [
      { from: "low", to: "approve" },
      { from: "approve", to: "place" },
      { from: "approve", to: "refused", error: true },
    ],
  };
  const NEW_EDGES = [
    { from: "low", to: "approve" },
    { from: "approve", to: "place", output: "approved" },
    { from: "approve", to: "refused", output: "refused" },
    { from: "approve", to: "refused", output: "timed_out" },
  ];
  const PLAIN = {
    nodes: { low: OLD.nodes.low, place: OLD.nodes.place },
    edges: [{ from: "low", to: "place" }],
  };

  test("rewrites the edges of every stored flow with an approval, and nothing else", async () => {
    const database = open();
    await database.migrate(110);
    const db = database.router.platform();
    const tenant = "00000000-0000-4000-8000-000000000001";
    const workspace = "00000000-0000-4000-8000-000000000002";
    const resource = "00000000-0000-4000-8000-000000000003";
    const plainResource = "00000000-0000-4000-8000-000000000004";
    const run = "00000000-0000-4000-8000-000000000005";
    const draft = JSON.stringify({ edges: OLD.edges, nodes: OLD.nodes });
    await db.connection().execute(async (connection) => {
      // The rows these point to are not what is under test.
      await sql`set session_replication_role = replica`.execute(connection);
      for (const [id, path, body] of [
        [resource, "inventory/reorder", OLD],
        [plainResource, "plain", PLAIN],
      ] as const) {
        await sql`insert into resource (id, tenant_id, workspace_id, kind, schema_version, path, key, ownership, version, body)
          values (${id}, ${tenant}, ${workspace}, 'flow', 1, ${path}, ${path}, 'code', 1, ${JSON.stringify(body)}::jsonb)`.execute(
          connection,
        );
      }
      await sql`insert into resource_version (resource_id, version, tenant_id, workspace_id, kind, schema_version, path, key, ownership, body)
        values (${resource}, 1, ${tenant}, ${workspace}, 'flow', 1, 'inventory/reorder', 'inventory/reorder', 'code', ${JSON.stringify(OLD)}::jsonb)`.execute(
        connection,
      );
      await sql`insert into resource_draft (tenant_id, workspace_id, path, key, kind, schema_version, body, updated_by_type)
        values (${tenant}, ${workspace}, 'inventory/reorder', 'inventory/reorder', 'flow', 1, ${draft}::json, 'member')`.execute(
        connection,
      );
      await sql`insert into resource_draft_history (id, tenant_id, workspace_id, path, key, kind, schema_version, body, revision, reason, saved_by_type, saved_at)
        values (${run}, ${tenant}, ${workspace}, 'inventory/reorder', 'inventory/reorder', 'flow', 1, ${JSON.stringify(OLD)}::jsonb, 1, 'replaced', 'member', now())`.execute(
        connection,
      );
      await sql`insert into flow_run (id, tenant_id, workspace_id, flow_path, bundle_id, trigger_node, trigger_type, status, started_by_type, idempotency_key) values (${run}, ${tenant}, ${workspace}, 'inventory/reorder', ${run}, 'low', 'manual', 'succeeded', 'member', 'k')`.execute(
        connection,
      );
      const step = (node: string, status: string, error: string | null, detail: string) =>
        sql`insert into step_run (flow_run_id, node_id, item_key, status, error, detail)
          values (${run}, ${node}, '', ${status}, ${error}::jsonb, ${detail}::jsonb)`.execute(
          connection,
        );
      await step("yes", "succeeded", null, '{"title":"A"}');
      await step("no", "failed", '{"message":"Rejected: too dear"}', '{"title":"B"}');
      await step(
        "late",
        "failed",
        '{"message":"Nobody decided before the approval timed out."}',
        '{"title":"C"}',
      );
      await step(
        "broken",
        "failed",
        '{"message":"detail could not be worked out"}',
        '{"title":"D"}',
      );
      await step("waiting", "waiting", null, '{"title":"E"}');
      await step("script", "succeeded", null, "{}");
    });

    await database.migrate();

    const edges = async (table: string) =>
      (
        await sql<{
          edges: unknown;
        }>`select body->'edges' as edges from ${sql.id(table)} where kind = 'flow' and path in ('inventory/reorder')`.execute(
          db,
        )
      ).rows.map((row) => row.edges);
    expect(await edges("resource")).toEqual([NEW_EDGES]);
    expect(await edges("resource_version")).toEqual([NEW_EDGES]);
    expect(await edges("resource_draft_history")).toEqual([NEW_EDGES]);
    const stored = await sql<{
      text: string;
    }>`select body::text as text from resource_draft`.execute(db);
    const text = stored.rows[0]?.text ?? "";
    // A draft keeps the order its author gave: `edges` still comes first.
    expect(text.indexOf('"edges"')).toBeLessThan(text.indexOf('"nodes"'));
    expect(JSON.parse(text).edges).toEqual(NEW_EDGES);
    expect(JSON.parse(text).nodes).toEqual(OLD.nodes);
    const plain = await sql<{
      body: unknown;
    }>`select body from resource where path = 'plain'`.execute(db);
    expect(plain.rows[0]?.body).toEqual(PLAIN);

    const steps = await sql<{ node_id: string; output_name: string | null }>`
      select node_id, output_name from step_run where flow_run_id = ${run} order by node_id`.execute(
      db,
    );
    expect(Object.fromEntries(steps.rows.map((row) => [row.node_id, row.output_name]))).toEqual({
      yes: "approved",
      no: "refused",
      late: "timed_out",
      broken: null,
      waiting: null,
      script: null,
    });
  });
});
