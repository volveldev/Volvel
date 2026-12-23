import { setTimeout as sleep } from "node:timers/promises";
import { Database, sql } from "@volvel/db";
import { createTestDatabase, type TestDatabase } from "@volvel/db/testing";
import { type BundleManifest, bundleDigest } from "@volvel/manifest";
import { Worker } from "@volvel/worker";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { callTool } from "./kernel/assistant/loop.js";
import { NO_WORKER_GUIDANCE, readTools } from "./kernel/assistant/read-tools.js";
import type { Caller } from "./kernel/assistant/tools.js";
import { check, checkMany } from "./kernel/authorize.js";
import { eraseReadRows } from "./kernel/data/source-worker-rows.js";
import { forbidden } from "./kernel/errors.js";
import { type Client, startTestApp, type TestApp } from "./testing.js";

/**
 * The rows of a data source only workers reach (#594, decision 0024 §3, §5, §6): the source page's
 * rows, a widget's, and the assistant's reads go through a worker of its pool, read-only, and give
 * the same JSON as the instance's own read of the same source. Identical reads are shared for 30
 * seconds, never past a check of who asks; with no worker online, a read is answered at once. The
 * source is a Postgres of its own, as a client's would be; the worker a standalone one.
 */

const PASSWORD = "a-good-long-password";
let t: TestApp;
let url: string;
let alice: Client;
let aliceId: string;
let bob: Client;
let tenant: string;
let dev: string;
let workerToken: string;
let worker: Worker | undefined;
let working: Promise<unknown> | undefined;
let sourceDb: TestDatabase;
let source: Database;
let config: Record<string, unknown>;
let password: string;

// biome-ignore lint/suspicious/noExplicitAny: answers are inspected freely
type Any = any;
const ws = () => `/tenants/${tenant}/workspaces/${dev}`;
const there = () => source.router.platform();

const manifest = (kind: string, path: string, body: Record<string, unknown>): BundleManifest => ({
  kind,
  schemaVersion: 1,
  path,
  ownership: "code",
  body,
});

async function deploy(manifests: BundleManifest[]) {
  const unsigned = {
    formatVersion: 1 as const,
    sdkVersion: "0.5.0",
    core: { min: "0.0.0", below: "99.0.0" },
    manifests,
    code: "",
  };
  const stored = await alice.post(`${ws()}/bundles`, {
    ...unsigned,
    digest: bundleDigest(unsigned),
  });
  expect([200, 201], JSON.stringify(stored.body)).toContain(stored.status);
  const answer = await alice.post(`${ws()}/deployments`, { bundleId: stored.body.id });
  expect(answer.status, JSON.stringify(answer.body)).toBe(201);
}

function startWorker() {
  worker = new Worker({ url, token: workerToken, claimWaitSeconds: 1 });
  working = worker.run();
}
async function stopWorker() {
  worker?.stop();
  await working;
  worker = undefined;
}

/** Alice, as the assistant's tools check her. */
const caller = (): Caller => {
  const principal = { type: "member" as const, id: aliceId };
  return {
    principal,
    allowed: async (permission, target) =>
      (await check(t.db, principal, permission, target)).allowed,
    allowedMany: async (permission, targets) =>
      (await checkMany(t.db, principal, permission, targets)).map((one) => one.allowed),
    authorize: async (permission, target) => {
      if (!(await check(t.db, principal, permission, target)).allowed) throw forbidden(permission);
    },
    mutate: async () => {
      throw new Error("Nothing is written here.");
    },
  };
};

const bind = (reach: "instance" | "workers") =>
  alice.put(`${ws()}/data-source-bindings/old-records`, { config, password, reach });

/** The reads of rows asked of workers so far. */
const selects = () =>
  t.db
    .selectFrom("task")
    .selectAll()
    .where("workspace_id", "=", dev)
    .where("kind", "=", "read-source")
    .where(sql<boolean>`request->>'op' = 'select'`)
    .orderBy("created_at")
    .execute();

const filtered = (node: unknown) => encodeURIComponent(JSON.stringify(node));

/** What each way of reading rows answers, the same for a source reached either way. */
async function answers() {
  const rows = (query: string) => alice.get(`${ws()}/source-rows/visit/old-records?${query}`);
  const page = await rows("sort=-seen_at&limit=20");
  expect(page.status, JSON.stringify(page.body)).toBe(200);
  const next = await rows(`sort=-seen_at&limit=20&cursor=${page.body.nextCursor}`);
  const found = await rows(`filter=${filtered({ column: "pet", op: "contains", value: "REX" })}`);
  const one = await alice.get(`${ws()}/source-row/visit/7/old-records`);
  const widget = await alice.get(`${ws()}/widget-data?of=dashboard&path=${board}&widget=w`);
  expect(widget.status, JSON.stringify(widget.body)).toBe(200);
  const tools = await readTools(t.kernel, caller(), { id: dev, tenantId: tenant, slug: "dev" });
  const call = (name: string, input: Record<string, unknown>) => {
    const tool = tools.find((candidate) => candidate.name === name);
    if (!tool) throw new Error(`no ${name}`);
    return tool.call(input) as Promise<Any>;
  };
  return {
    page: page.body,
    next: next.body,
    found: found.body,
    one: one.body,
    widget: widget.body.inputs.rows.rows,
    described: await call("describe_table", { source: "old-records", table: "visit" }),
    read: await call("read_rows", { source: "old-records", table: "visit", limit: 3 }),
    // While a read runs, the turn's line says what it waits on (#601).
    waiting: await tools
      .find((one) => one.name === "read_rows")
      ?.waiting?.({ source: "old-records", table: "visit" }),
    counted: await call("count_rows", { source: "old-records", table: "visit", groupBy: ["mood"] }),
  };
}

let board: string;
let direct: Awaited<ReturnType<typeof answers>>;

beforeAll(async () => {
  t = await startTestApp();
  url = await t.app.listen({ host: "127.0.0.1", port: 0 });
  const roles = Object.fromEntries(
    (
      await t.db.selectFrom("role").select(["id", "name"]).where("builtin", "=", true).execute()
    ).map((role) => [role.name, role.id]),
  );
  tenant = (await t.admin.post("/tenants", { slug: "clinic", name: "Clinic" })).body.id;
  const grant = await t.admin.post(`/tenants/${tenant}/access-grants`, {
    reason: "Setup",
    roleId: roles.tenant_admin,
  });
  const member = await t.admin.post(`/tenants/${tenant}/members`, {
    email: "alice@clinic.example",
    name: "alice",
    password: PASSWORD,
  });
  aliceId = member.body.id;
  await t.admin.post(`/tenants/${tenant}/bindings`, {
    principalType: "member",
    principalId: aliceId,
    roleId: roles.tenant_admin,
  });
  // Bob sees the workspace, and may not read its data sources.
  const other = await t.admin.post(`/tenants/${tenant}/members`, {
    email: "bob@clinic.example",
    name: "bob",
    password: PASSWORD,
  });
  const looker = await t.admin.post(`/tenants/${tenant}/roles`, {
    name: "looker",
    permissions: ["workspace:read", "data:read"],
  });
  await t.admin.post(`/tenants/${tenant}/bindings`, {
    principalType: "member",
    principalId: other.body.id,
    roleId: looker.body.id,
  });
  await t.admin.delete(`/tenants/${tenant}/access-grants/${grant.body.id}`);
  alice = await t.signIn("alice@clinic.example", PASSWORD);
  bob = await t.signIn("bob@clinic.example", PASSWORD);
  dev = (
    await alice.post(`/tenants/${tenant}/workspaces`, {
      slug: "dev",
      name: "Dev",
      type: "dev",
      triggersPaused: false,
    })
  ).body.id;

  // The clinic's own database, of every kind of column a visit needs.
  sourceDb = await createTestDatabase();
  source = new Database({ connectionString: sourceDb.connectionString });
  await sql`create type mood as enum ('calm', 'wary')`.execute(there());
  await sql`create table visit (
    visit_no bigint primary key, pet text not null, fee numeric(10, 2), seen_at timestamptz,
    booked timestamp, on_day date, tags text[], extra jsonb, ref uuid, paid boolean, mood mood,
    note text)`.execute(there());
  await sql`insert into visit
    select n, case when n % 3 = 1 then 'Rex ' || n else 'Tom ' || n end, n * 1.25,
      timestamptz '2026-01-01 00:00:00+00' + make_interval(mins => n * 7),
      timestamp '2026-02-01 09:30:00' + make_interval(hours => n),
      date '2026-03-01' + n, array['a' || n, 'b'], jsonb_build_object('n', n),
      ('00000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid, n % 2 = 0,
      (case when n % 4 = 0 then 'wary' else 'calm' end)::mood,
      case when n = 150 then repeat('n', 20000) end
    from generate_series(1, 300) as n`.execute(there());

  await deploy([manifest("data_source", "old-records", { connector: "postgres" })]);
  const parsed = new URL(sourceDb.connectionString);
  config = {
    host: parsed.hostname,
    port: Number(parsed.port),
    database: parsed.pathname.slice(1),
    user: decodeURIComponent(parsed.username),
  };
  password = decodeURIComponent(parsed.password);
  const bound = await bind("instance");
  expect(bound.status, JSON.stringify(bound.body)).toBe(204);
  const made = await alice.post(`${ws()}/dashboards`, { title: "Visits" });
  board = made.body.id;
  const saved = await alice.put(`${ws()}/dashboards/${board}`, {
    body: {
      widgets: [
        {
          id: "w",
          type: "core/table",
          at: { x: 0, y: 0, w: 12, h: 6 },
          data: {
            rows: {
              source: {
                visual: {
                  table: "old-records/visit",
                  columns: ["visit_no", "pet", "seen_at"],
                  sort: [{ by: "seen_at", descending: true }],
                  limit: 5,
                },
              },
            },
          },
        },
      ],
    },
  });
  expect(saved.status, JSON.stringify(saved.body)).toBe(200);
  // What the instance's own read of it gives, to compare with a worker's.
  direct = await answers();

  workerToken = (await alice.post(`/tenants/${tenant}/worker-credentials`, { name: "clinic" })).body
    .token;
  startWorker();
  expect((await bind("workers")).status).toBe(204);
  // Turned to workers, its tables are asked of one: waited for here.
  for (let i = 0; i < 200; i += 1) {
    const tables = (await alice.get(`${ws()}/data-source-tables/old-records`)).body;
    if (tables.items?.some((one: Any) => one.name === "visit")) break;
    await sleep(100);
  }
}, 120_000);

afterAll(async () => {
  await stopWorker();
  await t?.stop();
  await source?.close();
  await sourceDb?.drop();
});

describe("rows of a source only workers reach", () => {
  test("are the same JSON a direct read gives: a page, the next, a filter, one row, a widget, the assistant", async () => {
    const before = (await selects()).length;
    const through = await answers();
    // The same, but that it is read-only, said as its page says it, and asked of a worker (#601).
    const words =
      '"old-records" is reached only through a worker of the default pool, and Volvel only reads it: rows cannot be added, changed or deleted here.';
    expect(through.described.readOnly).toBe(words);
    expect(through.read.readOnly).toBe(words);
    expect(through.waiting).toBe(
      "Asking a worker of the default pool to read the data source `old-records`…",
    );
    expect(direct.described.readOnly).toBeUndefined();
    expect(direct.waiting).toBeUndefined();
    const lean = ({ described, read, waiting: _waiting, ...rest }: Any) => ({
      ...rest,
      described: { ...described, readOnly: undefined },
      read: { ...read, readOnly: undefined },
    });
    expect(lean(through)).toEqual(lean(direct));
    // Each was a task of a worker, given the statement the control plane compiled, never a person.
    const asked = (await selects()).slice(before);
    expect(asked.length).toBeGreaterThanOrEqual(7);
    for (const task of asked) {
      expect(task.status).toBe("succeeded");
      expect(task.request).toMatchObject({ op: "select", source: "old-records" });
      expect(String(task.request.sql)).toMatch(/^\s*select /);
      expect(JSON.stringify(task.request)).not.toContain(aliceId);
    }
    // Each serve of the source to a task is audited, never with its password.
    const served = await t.db
      .selectFrom("audit_entry")
      .select("details")
      .where("tenant_id", "=", tenant)
      .where("action", "=", "data_source.served")
      .execute();
    expect(served.filter((one) => (one.details as Any)?.op === "select").length).toBe(asked.length);
    expect(JSON.stringify(served)).not.toContain(password);
  });

  test("a page holds at most 200 rows, and the next carries on without a gap; a long value is cut and says so", async () => {
    const first = await alice.get(`${ws()}/source-rows/visit/old-records?limit=250`);
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(first.body.items).toHaveLength(200);
    expect(first.body.nextCursor).not.toBeNull();
    const second = await alice.get(
      `${ws()}/source-rows/visit/old-records?limit=250&cursor=${first.body.nextCursor}`,
    );
    const numbers = [...first.body.items, ...second.body.items].map((row: Any) => row.visit_no);
    expect(numbers).toEqual(Array.from({ length: 300 }, (_, at) => at + 1));
    const long = first.body.items[149].note as string;
    expect(long.startsWith("n".repeat(16 * 1024))).toBe(true);
    expect(long.endsWith("… (cut: 20,000 characters in all)")).toBe(true);
  });

  test("identical reads share one task for 30 seconds; another read, or a changed binding, asks again", async () => {
    const query = `${ws()}/source-rows/visit/old-records?sort=pet&limit=10`;
    const before = (await selects()).length;
    const [a, b] = await Promise.all([alice.get(query), alice.get(query)]);
    expect(a.body).toEqual(b.body);
    expect(await alice.get(query)).toMatchObject({ status: 200, body: a.body });
    expect((await selects()).length).toBe(before + 1);
    await alice.get(`${ws()}/source-rows/visit/old-records?sort=pet&limit=11`);
    expect((await selects()).length).toBe(before + 2);
    // The binding saved again is another key.
    expect((await bind("workers")).status).toBe(204);
    await alice.get(query);
    expect((await selects()).length).toBe(before + 3);
  });

  test("a person who may not read the source is refused while an answer is shared", async () => {
    const query = `${ws()}/source-rows/visit/old-records?sort=visit_no&limit=3`;
    expect((await alice.get(query)).status).toBe(200);
    const refused = await bob.get(query);
    expect(refused.status).toBe(403);
    expect(JSON.stringify(refused.body)).not.toContain("Tom");
  });

  test("30 seconds after a read its rows are erased, and the same read asks again", async () => {
    const query = `${ws()}/source-rows/visit/old-records?sort=visit_no&limit=4`;
    expect((await alice.get(query)).status).toBe(200);
    const [task] = (await selects()).slice(-1);
    await t.db
      .updateTable("task")
      .set({ finished_at: new Date(Date.now() - 31_000) })
      .where("id", "=", task?.id as string)
      .execute();
    expect(await eraseReadRows(t.kernel)).toBeGreaterThanOrEqual(1);
    const erased = await t.db
      .selectFrom("task")
      .select("result")
      .where("id", "=", task?.id as string)
      .executeTakeFirstOrThrow();
    expect(erased.result).toEqual({ rows: 5, erased: true });
    const before = (await selects()).length;
    expect((await alice.get(query)).body.items).toHaveLength(4);
    expect((await selects()).length).toBe(before + 1);
  });

  test("a write is refused before anything reaches the source", async () => {
    const refused = await alice.patch(`${ws()}/source-row/visit/7/old-records`, { pet: "Rexy" });
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe("source_read_only");
  });

  test("a column gone since the tables were read says to read them again", async () => {
    await sql`alter table visit rename column note to remark`.execute(there());
    try {
      const gone = await alice.get(`${ws()}/source-rows/visit/old-records?sort=fee&limit=2`);
      expect(gone.status).toBe(409);
      expect(gone.body.code).toBe("source_changed");
      expect(gone.body.detail).toBe(
        'A table or a column of "old-records" is gone or changed since a worker last read its tables. Read the tables again, then try again.',
      );
    } finally {
      await sql`alter table visit rename column remark to note`.execute(there());
    }
  });

  test("when the first who asked goes away before a worker takes the read, the others still get their rows", async () => {
    // Seen a moment ago, so its pool counts as online, and it takes nothing until started again.
    await stopWorker();
    const query = `${ws()}/source-rows/visit/old-records?sort=pet&limit=13`;
    const waiting = async (count: number) =>
      vi.waitFor(async () => expect((await selects()).length).toBe(count), { timeout: 5000 });
    const before = (await selects()).length;
    // Over HTTP, as a browser asks: a closed tab closes its connection.
    const signedIn = await fetch(`${url}/api/v1/auth/sign-in/email`, {
      method: "POST",
      headers: { origin: t.config.publicUrl, "content-type": "application/json" },
      body: JSON.stringify({ email: "alice@clinic.example", password: PASSWORD }),
    });
    const cookie = signedIn.headers
      .getSetCookie()
      .map((one) => one.split(";")[0])
      .join("; ");
    const askAndLeave = () => {
      const tab = new AbortController();
      const asked = fetch(`${url}/api/v1${query}`, {
        headers: { cookie },
        signal: tab.signal,
      }).catch(() => undefined);
      return { close: () => tab.abort(), asked };
    };
    try {
      const first = askAndLeave();
      await waiting(before + 1);
      const second = askAndLeave();
      await sleep(300);
      const others = [alice.get(query), alice.get(query), alice.get(query)];
      // Each of them waits for the first one's read.
      await sleep(500);
      expect((await selects()).length).toBe(before + 1);
      first.close();
      await first.asked;
      // One of them asks again, for all; and again when that one leaves too.
      await waiting(before + 2);
      second.close();
      await second.asked;
      await sleep(500);
      startWorker();
      const answers = await Promise.all(others);
      expect(answers.map((one) => one.status)).toEqual([200, 200, 200]);
      expect(answers[0]?.body.items).toHaveLength(13);
      // Three at most: the second who left had asked again, or one of the others had.
      expect((await selects()).length).toBeLessThanOrEqual(before + 3);
    } finally {
      if (!worker) startWorker();
    }
  });

  test("with no worker of the pool online, every read says so at once and names the pool", async () => {
    await stopWorker();
    await t.db
      .updateTable("worker")
      .set({ last_seen_at: new Date(Date.now() - 5 * 60_000) })
      .where("tenant_id", "=", tenant)
      .execute();
    // What was answered earlier is past its 30 seconds.
    await t.db
      .updateTable("task")
      .set({ finished_at: new Date(Date.now() - 31_000) })
      .where("workspace_id", "=", dev)
      .where("kind", "=", "read-source")
      .where("status", "=", "succeeded")
      .execute();
    try {
      const started = Date.now();
      const page = await alice.get(`${ws()}/source-rows/visit/old-records?sort=fee&limit=7`);
      expect(page.status).toBe(503);
      expect(page.body.code).toBe("no_worker");
      expect(page.body.detail).toMatch(
        /^No worker of the default pool is online to read "old-records" \(last seen .+\)\. Start one, then try again\.$/,
      );
      // A widget's failed state says the same words.
      const widget = await alice.get(`${ws()}/widget-data?of=dashboard&path=${board}&widget=w`);
      expect(widget.status).toBe(503);
      expect(widget.body.detail).toBe(page.body.detail);
      // Its tables never read either: the same words, not a table that is not there (#600).
      const kept = await t.db
        .selectFrom("data_source_description")
        .selectAll()
        .where("tenant_id", "=", tenant)
        .execute();
      await t.db.deleteFrom("data_source_description").where("tenant_id", "=", tenant).execute();
      try {
        const unread = await alice.get(`${ws()}/widget-data?of=dashboard&path=${board}&widget=w`);
        expect(unread.status, JSON.stringify(unread.body)).toBe(503);
        expect(unread.body.detail).toBe(page.body.detail);
      } finally {
        if (kept.length > 0)
          await t.db.insertInto("data_source_description").values(kept).execute();
      }
      const tools = await readTools(t.kernel, caller(), { id: dev, tenantId: tenant, slug: "dev" });
      const read = tools.find((one) => one.name === "read_rows");
      await expect(
        read?.call({ source: "old-records", table: "visit", sort: ["-fee"], limit: 9 }),
      ).rejects.toMatchObject({ problemCode: "no_worker", message: page.body.detail });
      // The model is told not to ask again; the person's tool line shows only the pool's words
      // (#641), from each tool that reads its rows.
      for (const [name, input] of [
        ["read_rows", { source: "old-records", table: "visit", limit: 9 }],
        ["count_rows", { source: "old-records", table: "visit" }],
      ] as const) {
        const tool = tools.find((one) => one.name === name);
        if (!tool) throw new Error(`no ${name}`);
        const answer = await callTool(tool, input);
        expect(answer.isError, name).toBe(true);
        expect(answer.words, name).toMatch(/^No worker of the default pool is online/);
        expect(answer.words, name).not.toContain("do not read this source again");
        expect(answer.content, name).toEqual({
          error: answer.words,
          guidance: NO_WORKER_GUIDANCE,
        });
      }
      expect(Date.now() - started).toBeLessThan(5_000);
    } finally {
      startWorker();
    }
  });
});
