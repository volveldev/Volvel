import { newId, sql } from "@volvel/db";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { workspaceSchema } from "./kernel/data/apply.js";
import { startBackground } from "./kernel/execution/background.js";
import { CloneObjects, endLostClones } from "./kernel/tenancy/clone-end.js";
import { cloneHolds } from "./kernel/tenancy/clone-holds.js";
import { MemoryObjectStore } from "./storage.js";
import { startTestApp, type TestApp } from "./testing.js";

/**
 * A clone whose process is gone (#1220). Whether that is so is told by a lock that the process
 * holds, and never by the clone's age: a large copy can take hours.
 */

let t: TestApp;
let tenant: string;
let source: string;

/** A copy reads the source's files one by one: here it can be made to stand still, or to fail. */
class GatedStore extends MemoryObjectStore {
  /** Called before the second read of a copy, when its first file is in the store already. */
  second: (() => Promise<void>) | undefined;
  reads = 0;
  override async get(key: string) {
    if (key.startsWith("files/") && ++this.reads === 2) await this.second?.();
    return super.get(key);
  }
}
const storage = new GatedStore();

const ws = (id: string) => `/tenants/${tenant}/workspaces/${id}`;
const cloneOf = async (id: string) =>
  (await t.admin.get(`/tenants/${tenant}/workspace-clones/${id}`)).body;

async function until(what: string, done: () => Promise<boolean>, ms = 15_000) {
  const end = Date.now() + ms;
  while (!(await done())) {
    if (Date.now() > end) throw new Error(`not in time: ${what}`);
    await new Promise((go) => setTimeout(go, 50));
  }
}

/** Runs the background loop, as every replica does, while `during` runs. */
async function withLoop<T>(during: () => Promise<T>): Promise<T> {
  const loop = startBackground(t.kernel, undefined, 100);
  try {
    return await during();
  } finally {
    await loop.stop();
  }
}

/** What a process that is gone left: a clone it was making, and the empty workspace for it. */
async function cutOff(status: "queued" | "running", from = source) {
  const slug = `cut-${newId().slice(-8)}`;
  const made = await t.admin.post(`/tenants/${tenant}/workspaces`, {
    slug,
    name: "Cut off",
    type: "dev",
  });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  const id = newId();
  await t.db
    .insertInto("workspace_clone")
    .values({
      id,
      tenant_id: tenant,
      source_workspace_id: from,
      workspace_id: made.body.id,
      status,
      with_data: true,
      safe: true,
      report: "{}",
      error: null,
      created_by_type: "member",
      created_by_id: null,
      finished_at: null,
    })
    .execute();
  return { id, slug, workspace: made.body.id as string };
}

beforeAll(async () => {
  t = await startTestApp({ storage });
  tenant = (await t.admin.post("/tenants", { slug: "clinic", name: "Clinic" })).body.id;
  const role = await t.db
    .selectFrom("role")
    .select("id")
    .where("name", "=", "tenant_admin")
    .where("builtin", "=", true)
    .executeTakeFirstOrThrow();
  await t.admin.post(`/tenants/${tenant}/access-grants`, { reason: "Setup", roleId: role.id });
  source = (
    await t.admin.post(`/tenants/${tenant}/workspaces`, { slug: "main", name: "Main", type: "dev" })
  ).body.id;
});
afterAll(() => t?.stop());

describe("a clone whose process is gone", () => {
  test.each(["queued", "running"] as const)(
    "one that was %s is ended at once, says why, and both workspaces can be deleted",
    async (status) => {
      const from = (
        await t.admin.post(`/tenants/${tenant}/workspaces`, {
          slug: `from-${status}`,
          name: "From",
          type: "dev",
        })
      ).body.id as string;
      const lost = await cutOff(status, from);
      await withLoop(() =>
        until("the clone is ended", async () => (await cloneOf(lost.id)).status === "failed"),
      );
      const ended = await cloneOf(lost.id);
      expect(ended.error).toContain("Delete the workspace and clone again.");
      expect(ended.finishedAt).not.toBeNull();
      expect((await t.admin.delete(`${ws(from)}?confirm=from-${status}`)).status).toBe(204);
      expect((await t.admin.delete(`${ws(lost.workspace)}?confirm=${lost.slug}`)).status).toBe(204);
    },
  );

  test("the files that it had copied are removed, and the workspace's own stay", async () => {
    const lost = await cutOff("running");
    const at = { tenantId: tenant, workspaceId: lost.workspace, id: lost.id };
    const [own, file, bundle, unwritten] = ["own", "a", "b.json", "c"].map(
      (name) => `files/${tenant}/${lost.workspace}/${name}`,
    ) as [string, string, string, string];
    const objects = new CloneObjects(t.kernel, at);
    await objects.plan([bundle]);
    await objects.plan([file, unwritten]);
    for (const key of [own, file, bundle]) await storage.put(key, "x");
    await withLoop(() =>
      until("the clone is ended", async () => (await cloneOf(lost.id)).status === "failed"),
    );
    expect(await inStore(lost.workspace)).toEqual([own]);
  });
});

/** Every stored object of a workspace. */
const inStore = async (workspace: string) =>
  [...storage.objects.keys()].filter((key) => key.includes(`/${workspace}/`));

/** A clone of a workspace with three files that stands still after the first, and lets go. */
async function halfCopied() {
  let reached = () => {};
  const atSecond = new Promise<void>((go) => {
    reached = go;
  });
  let go = () => {};
  const gate = new Promise<void>((open) => {
    go = open;
  });
  storage.reads = 0;
  storage.second = () => {
    reached();
    return gate;
  };
  const slug = `copy-${newId().slice(-8)}`;
  const asked = await t.admin.post(`${ws(source)}/clones`, { slug, name: "Copy", withData: true });
  expect(asked.status, JSON.stringify(asked.body)).toBe(202);
  await atSecond;
  return {
    id: asked.body.id as string,
    slug,
    workspace: asked.body.workspaceId as string,
    go,
    finished: () =>
      until(
        "the clone is finished",
        async () => (await cloneOf(asked.body.id)).status !== "running",
      ),
  };
}

/** Ends the connections that hold a clone's lock: the process's own, or the one that copies. */
async function cutConnections(which: "all" | "session") {
  const { rows } = await sql<{ pid: number }>`
    select a.pid, pg_terminate_backend(a.pid) from pg_stat_activity a
    where a.pid in (select l.pid from pg_locks l where l.locktype = 'advisory' and l.objsubid = 1 and l.mode = 'ShareLock'
      and l.database = (select oid from pg_database where datname = current_database()))
      ${which === "session" ? sql`and a.xact_start is null` : sql``}`.execute(t.db);
  expect(rows.length).toBe(which === "all" ? 2 : 1);
}

/** The background loop runs every 100 ms, so this is some ten turns of it. */
const someTurns = () => new Promise((go) => setTimeout(go, 1000));

describe("a clone whose process is there", () => {
  beforeAll(async () => {
    for (const name of ["a", "b", "c"]) {
      const id = newId();
      const key = `files/${tenant}/${source}/${id}`;
      await storage.put(key, name);
      await t.db
        .insertInto("file")
        .values({
          id,
          tenant_id: tenant,
          workspace_id: source,
          name,
          content_type: "text/plain",
          size_bytes: 1,
          storage_key: key,
          created_by_type: "member",
          created_by_id: null,
          created_at: new Date(),
        })
        .execute();
    }
  });

  test("it is left alone, however long it takes, and so is one that waits for it", async () => {
    const copy = await halfCopied();
    await sql`update workspace_clone set created_at = now() - interval '5 hours'
      where id = ${copy.id}`.execute(t.db);
    const next = await t.admin.post(`${ws(source)}/clones`, {
      slug: "copy-next",
      name: "Next",
      withData: true,
    });
    await withLoop(someTurns);
    expect((await cloneOf(copy.id)).status).toBe("running");
    expect((await cloneOf(next.body.id)).status).toBe("queued");
    copy.go();
    await copy.finished();
    expect(await cloneOf(copy.id)).toMatchObject({ status: "succeeded", report: { files: 3 } });
    expect(await inStore(copy.workspace)).toHaveLength(3);
    await until("the next", async () => (await cloneOf(next.body.id)).status === "succeeded");
  });

  test("both are left alone when the process loses its session and makes a new one", async () => {
    const copy = await halfCopied();
    const next = await t.admin.post(`${ws(source)}/clones`, {
      slug: "copy-waits",
      name: "Waits",
      withData: true,
    });
    await withLoop(async () => {
      await cutConnections("session");
      await someTurns();
    });
    expect((await cloneOf(copy.id)).status).toBe("running");
    expect((await cloneOf(next.body.id)).status).toBe("queued");
    copy.go();
    await copy.finished();
    expect((await cloneOf(copy.id)).status).toBe("succeeded");
    await until("the next", async () => (await cloneOf(next.body.id)).status === "succeeded");
  });

  test("the reason of a failure is not said of a clone that succeeded after all", async () => {
    const lost = await cutOff("queued");
    await withLoop(() =>
      until("the clone is ended", async () => (await cloneOf(lost.id)).status === "failed"),
    );
    // A replica of an earlier version writes this whatever the clone says.
    await sql`update workspace_clone set status = 'succeeded' where id = ${lost.id}`.execute(t.db);
    expect(await cloneOf(lost.id)).toMatchObject({ status: "succeeded", error: null });
  });

  test("stopped in the middle, it is ended, leaves nothing, and does not finish later", async () => {
    const copy = await halfCopied();
    // The first file, and the list of all three.
    expect(await inStore(copy.workspace)).toHaveLength(2);
    // The process reaches the database no more, so it cannot take its locks again.
    const { openSession } = t.kernel;
    t.kernel.openSession = () => Promise.reject(new Error("no connection"));
    await cutConnections("all");
    await withLoop(() =>
      until("the clone is ended", async () => (await cloneOf(copy.id)).status === "failed"),
    );
    t.kernel.openSession = openSession;
    expect(await inStore(copy.workspace)).toEqual([]);
    const ended = await cloneOf(copy.id);
    // The process goes on, and finds that its clone has ended.
    copy.go();
    await someTurns();
    expect(await cloneOf(copy.id)).toEqual(ended);
    expect(await inStore(copy.workspace)).toEqual([]);
    expect((await t.admin.delete(`${ws(copy.workspace)}?confirm=${copy.slug}`)).status).toBe(204);
  });

  test("one that fails by itself leaves no file, and says so without the loop", async () => {
    const copy = await halfCopied();
    storage.second = undefined;
    // The third file cannot be read.
    const files = [...storage.objects.keys()].filter((key) => key.includes(`/${source}/`)).sort();
    const last = files.at(-1) as string;
    const kept = await storage.get(last);
    await storage.remove(last);
    copy.go();
    await copy.finished();
    await storage.put(last, kept);
    expect((await cloneOf(copy.id)).status).toBe("failed");
    expect(await inStore(copy.workspace)).toEqual([]);
  });

  test("no lock and no connection is kept once clones are done", async () => {
    await until("the locks are let go", async () => {
      const { rows } = await sql<{ n: number }>`
        select count(*)::int as n from pg_locks where locktype = 'advisory' and objsubid = 1
          and mode = 'ShareLock'
          and database = (select oid from pg_database where datname = current_database())`.execute(
        t.db,
      );
      return rows[0]?.n === 0;
    });
  });
});

describe("a tenant whose tables are in a database of its own", () => {
  let own: TestApp;
  beforeAll(async () => {
    own = await startTestApp({ tablesInOwnDatabase: true });
  });
  afterAll(() => own?.stop());
  /** A clone is ended when it was found lost twice in a row. */
  const endTwice = async () => {
    await endLostClones(own.kernel);
    await endLostClones(own.kernel);
  };
  const lostCloneOf = async (at: string, workspace: string) => {
    const id = newId();
    await sql`insert into workspace_clone (id, tenant_id, source_workspace_id, workspace_id, status,
        with_data, safe, created_by_type, created_at)
      values (${id}, ${at}, ${newId()}, ${workspace}, 'running', true, true, 'member',
        now() - interval '9 days')`.execute(own.db);
    return id;
  };
  const statusOf = async (id: string) =>
    (
      await own.db
        .selectFrom("workspace_clone")
        .select(["status", "error"])
        .where("id", "=", id)
        .executeTakeFirstOrThrow()
    ).status;

  test("the tables that a cut-off clone left there are dropped, unless the workspace is in use", async () => {
    const at = (await own.admin.post("/tenants", { slug: "own", name: "Own" })).body.id as string;
    const left = async (used: boolean) => {
      const workspace = newId();
      await own.db
        .insertInto("workspace")
        .values({
          id: workspace,
          tenant_id: at,
          slug: `w-${workspace.slice(-8)}`,
          name: "Cut off",
          type: "dev",
          linked_workspace_id: null,
          active_bundle_id: null,
          triggers_paused: true,
        })
        .execute();
      if (used) {
        await sql`insert into resource (id, tenant_id, workspace_id, path, kind, key, schema_version, version, ownership, body)
          values (${newId()}, ${at}, ${workspace}, 'v', 'variable', ${newId()}, 1, 1, 'ui', '{}')`.execute(
          own.db,
        );
      }
      const schema = workspaceSchema(workspace);
      await sql`create schema ${sql.id(schema)}`.execute(own.tables);
      await sql`create table ${sql.id(schema, "t_left")} (id uuid)`.execute(own.tables);
      await sql`insert into workspace_clone (id, tenant_id, source_workspace_id, workspace_id, status,
          with_data, safe, created_by_type)
        values (${newId()}, ${at}, ${newId()}, ${workspace}, 'running', true, true, 'member')`.execute(
        own.db,
      );
      return schema;
    };
    const unused = await left(false);
    const used = await left(true);
    await endTwice();
    const { rows } = await sql<{ name: string }>`
      select nspname as name from pg_namespace where nspname in (${unused}, ${used})`.execute(
      own.tables,
    );
    expect(rows).toEqual([{ name: used }]);
    const states = await own.db.selectFrom("workspace_clone").select("status").execute();
    expect(states.map((one) => one.status)).toEqual(["failed", "failed"]);
  });

  test.each([
    ["its wait is over", false],
    ["its connection ends", true],
  ])(
    "tables stay when a drop fails because %s, and the clone ends all the same",
    async (_, cut) => {
      const slug = cut ? "cut" : "busy";
      const at = (await own.admin.post("/tenants", { slug, name: "Busy" })).body.id as string;
      const workspace = newId();
      await sql`insert into workspace (id, tenant_id, slug, name, type)
      values (${workspace}, ${at}, 'busy', 'Busy', 'dev')`.execute(own.db);
      const table = sql.id(workspaceSchema(workspace), "t_left");
      await sql`create schema ${sql.id(workspaceSchema(workspace))}`.execute(own.tables);
      await sql`create table ${table} (id uuid)`.execute(own.tables);
      const id = await lostCloneOf(at, workspace);
      // Somebody reads the table for longer than a drop waits.
      await own.tables.transaction().execute(async (reader) => {
        await sql`select * from ${table}`.execute(reader);
        const ended = endTwice();
        if (cut) {
          await until("the drop that waits is cut", async () => {
            const { rows } = await sql`select pg_terminate_backend(pid) from pg_stat_activity
            where datname = current_database() and wait_event_type = 'Lock'
              and query like 'lock table %'`.execute(own.tables);
            return rows.length > 0;
          });
        }
        await ended;
      });
      expect(await statusOf(id)).toBe("failed");
      expect((await sql`select * from ${table}`.execute(own.tables)).rows).toEqual([]);
    },
  );

  test("the rows of a table that somebody deleted are kept", async () => {
    const at = (await own.admin.post("/tenants", { slug: "kept", name: "Kept" })).body.id as string;
    const role = await own.db
      .selectFrom("role")
      .select("id")
      .where("name", "=", "tenant_admin")
      .where("builtin", "=", true)
      .executeTakeFirstOrThrow();
    await own.admin.post(`/tenants/${at}/access-grants`, { reason: "Setup", roleId: role.id });
    const made = await own.admin.post(`/tenants/${at}/workspaces`, {
      slug: "kept",
      name: "Kept",
      type: "dev",
    });
    const workspace = made.body.id as string;
    const root = `/tenants/${at}/workspaces/${workspace}`;
    const put = await own.admin.put(`${root}/resources/patients`, {
      kind: "table",
      schemaVersion: 1,
      ownership: "ui",
      body: { columns: { name: { type: "text" } } },
    });
    expect(put.status, JSON.stringify(put.body)).toBeLessThan(300);
    const table = sql.id(workspaceSchema(workspace), "t_patients");
    await sql`insert into ${table} (id, name) values (${newId()}, 'Ann')`.execute(own.tables);
    const gone = await own.admin.delete(`${root}/resources/patients`);
    expect(gone.status, JSON.stringify(gone.body)).toBeLessThan(300);

    const id = await lostCloneOf(at, workspace);
    await endTwice();
    expect(await statusOf(id)).toBe("failed");
    const { rows } = await sql`select name from ${table}`.execute(own.tables);
    expect(rows).toEqual([{ name: "Ann" }]);
  });
});

test("with the smallest pool of connections, requests are answered while a clone is made", async () => {
  const small = await startTestApp({ maxConnections: 2, storage });
  try {
    const holds = cloneHolds(small.kernel);
    const id = newId();
    await holds.hold(id);
    // The transaction that copies has one of the two. The lock has none of them.
    await small.db.transaction().execute(async (copying) => {
      await sql`select 1`.execute(copying);
      expect((await small.admin.get("/tenants")).status).toBe(200);
    });
    await holds.release(id);
  } finally {
    await small.stop();
  }
});
