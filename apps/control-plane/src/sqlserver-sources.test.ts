import { setTimeout as sleep } from "node:timers/promises";
import {
  createTestMssql,
  sourceEngineMissing,
  type TestMssqlDatabase,
} from "@volvel/db/testing-sources";
import { type BundleManifest, bundleDigest } from "@volvel/manifest";
import { Worker } from "@volvel/worker";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { readTools } from "./kernel/assistant/read-tools.js";
import { check, checkMany } from "./kernel/authorize.js";
import { forbidden } from "./kernel/errors.js";
import { runModelJobs, settleModelJobs } from "./kernel/pipelines.js";
import { type Client, startTestApp, type TestApp } from "./testing.js";

/**
 * A SQL Server data source signed in to with a SQL login (#591, decisions 0023 and 0025): bound,
 * tested, browsed and extracted, read-only. Two of #586's databases stand for a client's: one that
 * allows snapshot reads, one that does not.
 */
const missing = await sourceEngineMissing("mssql");

const PASSWORD = "a-good-long-password";
let t: TestApp;
let url: string;
let alice: Client;
let aliceId: string;
let tenant: string;
let dev: string;
let worker: Worker | undefined;
let working: Promise<unknown> | undefined;
let ledger: TestMssqlDatabase;
let archive: TestMssqlDatabase;

// biome-ignore lint/suspicious/noExplicitAny: answers are inspected freely
type Any = any;
const ws = () => `/tenants/${tenant}/workspaces/${dev}`;

const manifest = (kind: string, path: string, body: Record<string, unknown>): BundleManifest => ({
  kind,
  schemaVersion: 1,
  path,
  ownership: "code",
  body,
});
const SOURCES = [
  manifest("data_source", "ledger", { connector: "sqlserver" }),
  manifest("data_source", "archive", { connector: "sqlserver" }),
];
const extract = (source: string, path: string) =>
  manifest("model", path, {
    extract: { source, table: "visit", zones: { seen_at: "America/Los_Angeles" } },
    writeMode: "merge",
    mergeKey: ["visit_no"],
    incremental: { by: "changed_at", lookback: "1 hour" },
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
  return answer.body;
}

const bind = (path: string, db: TestMssqlDatabase, password = db.readPassword) =>
  alice.put(`${ws()}/data-source-bindings/${path}`, {
    config: {
      host: db.host,
      port: db.port,
      database: db.database,
      // The test server signs its own certificate.
      tls: "encrypt",
      signIn: { kind: "sql-login", user: db.readUser },
    },
    password,
  });

async function ran(body: Record<string, unknown>): Promise<{ pipelineRun: Any; modelRuns: Any[] }> {
  const started = await alice.post(`${ws()}/models/run`, body);
  expect(started.status, JSON.stringify(started.body)).toBe(201);
  const id = started.body.pipelineRun.id as string;
  for (let i = 0; i < 600; i += 1) {
    await runModelJobs(t.kernel);
    await settleModelJobs(t.kernel);
    const now = await alice.get(`${ws()}/pipeline-runs/${id}`);
    if (now.body.pipelineRun.finishedAt) return now.body;
    await sleep(100);
  }
  throw new Error("the pipeline run did not end");
}

const VISITS = `
  create table visit (
    visit_no int primary key,
    seen_at datetime2(3),
    fee_amt decimal(10, 2),
    paid bit not null,
    photo varbinary(max),
    changed_at datetimeoffset(7) not null
  );
  with n as (select top 300 row_number() over (order by (select null)) as i from sys.all_columns)
  insert into visit (visit_no, seen_at, fee_amt, paid, changed_at)
    select i, dateadd(day, i, cast('2019-03-01T10:45:00' as datetime2(3))), i * 1.5, i % 2,
      dateadd(minute, i, cast('2026-01-01T00:00:00+00:00' as datetimeoffset(7)))
    from n;
`;

beforeAll(async () => {
  if (missing) return;
  t = await startTestApp();
  url = await t.app.listen({ host: "127.0.0.1", port: 0 });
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
  const member = await t.admin.post(`/tenants/${tenant}/members`, {
    email: "alice@acme.example",
    name: "alice",
    password: PASSWORD,
  });
  aliceId = member.body.id;
  await t.admin.post(`/tenants/${tenant}/bindings`, {
    principalType: "member",
    principalId: member.body.id,
    roleId: roles.tenant_admin,
  });
  await t.admin.delete(`/tenants/${tenant}/access-grants/${grant.body.id}`);
  alice = await t.signIn("alice@acme.example", PASSWORD);
  dev = (
    await alice.post(`/tenants/${tenant}/workspaces`, {
      slug: "main-dev",
      name: "Dev",
      type: "dev",
      triggersPaused: false,
    })
  ).body.id;

  ledger = await createTestMssql();
  archive = await createTestMssql(undefined, { snapshot: false });
  for (const db of [ledger, archive]) await db.query(VISITS);

  await deploy(SOURCES);
  for (const [path, db] of [
    ["ledger", ledger],
    ["archive", archive],
  ] as const) {
    const bound = await bind(path, db);
    expect(bound.status, JSON.stringify(bound.body)).toBe(204);
  }
  const token = (await alice.post(`/tenants/${tenant}/worker-credentials`, { name: "reader" })).body
    .token;
  worker = new Worker({ url, token, claimWaitSeconds: 1 });
  working = worker.run();
}, 180_000);

afterAll(async () => {
  worker?.stop();
  await working;
  await t?.stop();
  await ledger?.drop();
  await archive?.drop();
}, 60_000);

describe.skipIf(missing)("a SQL Server data source with a SQL login", () => {
  test("Test signs in, and a wrong password is said in words", async () => {
    const checked = await alice.post(`${ws()}/data-source-checks/ledger`, {});
    expect(checked.status).toBe(200);
    expect(checked.body, JSON.stringify(checked.body)).toMatchObject({ ok: true });
    expect((await bind("archive", archive, "not-its-password")).status).toBe(204);
    try {
      const refused = await alice.post(`${ws()}/data-source-checks/archive`, {});
      expect(refused.body).toMatchObject({
        ok: false,
        problem: 'The data source "archive" refused the SQL login or its password.',
      });
    } finally {
      expect((await bind("archive", archive)).status).toBe(204);
    }
  });

  test("its tables are browsed, read-only, saying when a copy may not be one moment", async () => {
    const tables = await alice.get(`${ws()}/data-source-tables/ledger`);
    expect(tables.status, JSON.stringify(tables.body)).toBe(200);
    const visit = (tables.body.items as Any[]).find((one) => one.name === "visit");
    expect(visit).toMatchObject({
      key: "visit_no",
      readOnly: "Volvel reads SQL Server sources and does not write to them.",
    });
    // About how many rows, from the catalog, and the copy its key and change column suit (#672).
    expect(visit).toMatchObject({
      rows: { estimate: 300, exact: false },
      changes: { column: "changed_at", type: "datetimeoffset" },
      suggestion: {
        copy: "changed",
        by: "changed_at",
        key: ["visit_no"],
        reason:
          "Rows whose changed_at is newer than the last copy, matched on visit_no. The first run copies everything.",
      },
    });
    expect(tables.body.note ?? null).toBeNull();
    const rc = await alice.get(`${ws()}/data-source-tables/archive`);
    expect(rc.body.note).toBe(
      `This database does not allow snapshot reads, so a copy may mix rows changed during it. Ask its administrator to allow them: ALTER DATABASE [${archive.database}] SET ALLOW_SNAPSHOT_ISOLATION ON.`,
    );

    const rows = await alice.get(`${ws()}/source-rows/visit/ledger?limit=2&sort=-visit_no`);
    expect(rows.status, JSON.stringify(rows.body)).toBe(200);
    expect(rows.body.items[0]).toMatchObject({
      visit_no: 300,
      fee_amt: 450,
      paid: false,
      seen_at: "2019-12-26T10:45:00.000Z",
      changed_at: "2026-01-01T05:00:00.000Z",
    });
    const written = await alice.post(`${ws()}/source-rows/visit/ledger`, { visit_no: 999 });
    expect(written.status).toBe(409);
    expect(written.body).toMatchObject({
      code: "source_read_only",
      detail: "Volvel reads SQL Server sources and does not write to them.",
    });
    const changed = await alice.post(`${ws()}/source-row-changes/visit/300/ledger`, {
      values: { fee_amt: 1 },
      from: { fee_amt: 450 },
    });
    expect([changed.status, changed.body.code]).toEqual([409, "source_read_only"]);

    // The assistant is told so in the same words, so that it says them rather than try (#601).
    const principal = { type: "member" as const, id: aliceId };
    const tools = await readTools(
      t.kernel,
      {
        principal,
        allowed: async (permission, target) =>
          (await check(t.db, principal, permission, target)).allowed,
        allowedMany: async (permission, targets) =>
          (await checkMany(t.db, principal, permission, targets)).map((one) => one.allowed),
        authorize: async (permission, target) => {
          if (!(await check(t.db, principal, permission, target)).allowed) {
            throw forbidden(permission);
          }
        },
        mutate: async () => {
          throw new Error("Nothing is written here.");
        },
      },
      { id: dev, tenantId: tenant, slug: "dev" },
    );
    const described = (await tools
      .find((one) => one.name === "describe_table")
      ?.call({ source: "ledger", table: "visit" })) as Any;
    expect(described.readOnly).toBe(written.body.detail);
  });

  test("an extract reads every row, then the rows past its watermark, snapshot or not", async () => {
    await deploy([
      ...SOURCES,
      extract("ledger", "ledger_visits"),
      extract("archive", "archive_visits"),
    ]);
    for (const [path, isolation] of [
      ["ledger_visits", "snapshot"],
      ["archive_visits", "read committed"],
    ] as const) {
      const first = await ran({ model: path });
      const run = first.modelRuns.find((one) => one.path === path);
      expect(first.pipelineRun.status, JSON.stringify(first.modelRuns)).toBe("succeeded");
      expect(run.rows).toMatchObject({ given: 300, inserted: 300 });
      expect(run.snapshot).toMatchObject({
        rows: 300,
        isolation,
        at: expect.stringMatching(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d{1,6})?\+00$/),
      });
      expect(Boolean(run.snapshot.note)).toBe(isolation === "read committed");
      expect(run.window.watermark).toBe("2026-01-01 05:00:00+00");
      const page = await alice.get(`${ws()}/rows/${path}?limit=1&sort=visit_no`);
      // A time without a zone, in Los Angeles's, as the moment it was (decision 0018 §6).
      expect(page.body.items[0]).toMatchObject({
        visit_no: 1,
        seen_at: "2019-03-02T18:45:00.000Z",
        fee_amt: 1.5,
        paid: true,
        changed_at: "2026-01-01T00:01:00.000Z",
      });
      expect(page.body.items[0]).not.toHaveProperty("photo");
    }

    await ledger.query(
      "update visit set fee_amt = 99, changed_at = '2026-01-02T00:00:00+00:00' where visit_no = 7; update visit set changed_at = '2099-01-01T00:00:00+00:00' where visit_no = 8",
    );
    const second = await ran({ model: "ledger_visits" });
    const next = second.modelRuns.find((one) => one.path === "ledger_visits");
    expect(next.window).toEqual({
      by: "changed_at",
      from: "2026-01-01 04:00:00+00",
      // The moment the read was asked for (decision 0034).
      to: expect.stringMatching(/^\d{4}-\d{2}-\d{2} .*\+00$/),
      watermark: "2026-01-02 00:00:00+00",
    });
    expect(next.rows).toMatchObject({ given: 62, inserted: 0, updated: 1 });
  }, 120_000);

  test("a copy of a varchar key and of a column of an alias type has every row and every column (#1302, #1303)", async () => {
    // Codes that a varchar and an nvarchar put in another order, in a database whose login may only
    // read: it does not see the type `part_code`.
    const code = (at: number) => `${["A-B", "AB", "A'B", "CO-OP", "COOP"][at % 5]}-${at}`;
    const rows = (from: number, to: number, day: string) =>
      Array.from({ length: to - from }, (_, at) => from + at)
        .map(
          (at) =>
            `('${code(at).replaceAll("'", "''")}', '${code(at + 1).replaceAll("'", "''")}', ${at}, '${day}')`,
        )
        .join(", ");
    const inSource = async (db: TestMssqlDatabase) =>
      (
        await alice.get(
          `${ws()}/source-rows/part/${db === ledger ? "ledger" : "archive"}?limit=1000&sort=n`,
        )
      ).body.items as Any[];
    for (const db of [ledger, archive]) {
      await db.query("create type part_code from varchar(20)");
      await db.query(
        `create table part (code part_code primary key, next_code part_code, n int, changed_at datetimeoffset not null);
         insert into part values ${rows(0, 400, "2026-01-01T00:00:00Z")}`,
      );
    }
    const copy = (source: string, path: string, how: Record<string, unknown>) =>
      manifest("model", path, { extract: { source, table: "part" }, ...how });
    const news = { mergeKey: ["code"], incremental: { by: "changed_at", lookback: "1 hour" } };
    const copies = ["ledger", "archive"].flatMap((source) => [
      copy(source, `${source}_whole`, { writeMode: "replace" }),
      copy(source, `${source}_new`, { writeMode: "merge", ...news }),
      copy(source, `${source}_kept`, { writeMode: "history", ...news }),
    ]);
    await deploy([
      ...SOURCES,
      // The models of the test before this one, which hold rows.
      extract("ledger", "ledger_visits"),
      extract("archive", "archive_visits"),
      ...copies,
    ]);
    const check = async (most: number) => {
      for (const { path } of copies) {
        const done = await ran({ model: path });
        expect(done.pipelineRun.status, JSON.stringify(done.modelRuns)).toBe("succeeded");
        const page = await alice.get(`${ws()}/rows/${path}?limit=1000&sort=n`);
        const given = (page.body.items as Any[]).map((row) => [row.code, row.next_code, row.n]);
        const db = path.startsWith("ledger") ? ledger : archive;
        expect(given, path).toEqual(
          Array.from({ length: most }, (_, at) => [code(at), code(at + 1), at]),
        );
        expect((await inSource(db)).map((row) => [row.code, row.next_code, row.n])).toEqual(given);
      }
    };
    await check(400);
    // New rows between the old ones, in either order.
    for (const db of [ledger, archive])
      await db.query(`insert into part values ${rows(400, 460, "2026-01-02T00:00:00Z")}`);
    await check(460);
  }, 180_000);

  test("a schema of 1,000 tables is read in parts, each a task's result can hold (#607)", async () => {
    const columns = Array.from({ length: 12 }, (_, at) => `, c${at} nvarchar(50)`).join("");
    const names = Array.from({ length: 1000 }, (_, at) => `wide_${String(at).padStart(4, "0")}`);
    for (let at = 0; at < names.length; at += 100) {
      await ledger.query(
        names
          .slice(at, at + 100)
          .map((name) => `create table ${name} (id int primary key${columns});`)
          .join("\n"),
      );
    }
    try {
      const asked = await alice.post(`${ws()}/data-source-reads/ledger`);
      expect(asked.status, JSON.stringify(asked.body)).toBe(202);
      let read: Any;
      for (let i = 0; i < 600; i++) {
        read = (await alice.get(`${ws()}/data-source-reads/ledger`)).body;
        if (read.reading === null || read.reading.status === "failed") break;
        await sleep(100);
      }
      expect(read.reading).toBeNull();
      const wide = read.items.filter((one: Any) => one.name.startsWith("wide_"));
      expect(wide.map((one: Any) => one.name)).toEqual(names);
      expect(wide.every((one: Any) => one.columns.length === 13 && one.key === "id")).toBe(true);
      const parts = (
        await t.db
          .selectFrom("task")
          .select(["request", "result"])
          .where("workspace_id", "=", dev)
          .where("kind", "=", "describe-source")
          .orderBy("created_at", "desc")
          .limit(6)
          .execute()
      ).filter((one) => Array.isArray((one.request as Any).tables));
      expect(parts.length).toBeGreaterThanOrEqual(5);
      for (const part of parts) {
        expect((part.request as Any).tables.length).toBeLessThanOrEqual(200);
        expect(Buffer.byteLength(JSON.stringify(part.result))).toBeLessThan(256 * 1024);
      }
    } finally {
      for (let at = 0; at < names.length; at += 100) {
        await ledger.query(`drop table if exists ${names.slice(at, at + 100).join(", ")}`);
      }
    }
  }, 180_000);
});

describe.skipIf(missing)("a SQL Server source only workers reach (decision 0024)", () => {
  test("its Test, health, tables and rows go through a worker of its pool that reads SQL Server", async () => {
    const config = {
      host: ledger.host,
      port: ledger.port,
      database: ledger.database,
      tls: "encrypt",
      signIn: { kind: "sql-login", user: ledger.readUser },
    };
    const direct = await alice.get(`${ws()}/source-rows/visit/ledger?limit=2&sort=-visit_no`);
    expect(direct.status, JSON.stringify(direct.body)).toBe(200);
    const bound = await alice.put(`${ws()}/data-source-bindings/ledger`, {
      config,
      reach: "workers",
      pool: null,
    });
    expect(bound.status, JSON.stringify(bound.body)).toBe(204);
    try {
      // The worker of the default pool says it reads SQL Server, and is asked.
      const checked = await alice.post(`${ws()}/data-source-checks/ledger`, {});
      expect(checked.status, JSON.stringify(checked.body)).toBe(200);
      expect(checked.body).toMatchObject({ ok: true, problem: null });
      const task = await t.db
        .selectFrom("task")
        .select(["kind", "connector", "request"])
        .where("workspace_id", "=", dev)
        .where("kind", "=", "read-source")
        .orderBy("created_at", "desc")
        .executeTakeFirstOrThrow();
      expect(task).toMatchObject({ connector: "sqlserver", request: { op: "check" } });
      const listed = (await alice.get(`${ws()}/data-source-bindings`)).body.items.find(
        (one: Any) => one.path === "ledger",
      );
      expect(listed).toMatchObject({
        connector: "sqlserver",
        reach: "workers",
        pool: null,
        health: { ok: true },
      });

      // Its tables are as a worker read them.
      let tables: Any;
      for (let i = 0; i < 300; i += 1) {
        tables = (await alice.get(`${ws()}/data-source-tables/ledger`)).body;
        if (tables.reach === "workers" && tables.items?.some((one: Any) => one.name === "visit"))
          break;
        if (i === 0) await alice.post(`${ws()}/data-source-reads/ledger`);
        await sleep(100);
      }
      expect(tables.reach).toBe("workers");
      const visit = tables.items.find((one: Any) => one.name === "visit");
      expect(visit.columns.map((one: Any) => [one.name, one.type])).toEqual(
        expect.arrayContaining([
          ["paid", "boolean"],
          ["seen_at", "timestamp"],
          ["changed_at", "timestamp"],
          ["fee_amt", "number"],
        ]),
      );
      // Its count is as the worker last read it, with when (#672).
      expect(tables.describedAt).not.toBeNull();
      expect(visit).toMatchObject({
        rows: { estimate: 300, exact: false },
        suggestion: { copy: "changed", by: "changed_at", key: ["visit_no"] },
      });
      // Its rows are read through the worker too, the same as the instance read them (#594).
      const rows = await alice.get(`${ws()}/source-rows/visit/ledger?limit=2&sort=-visit_no`);
      expect(rows.status, JSON.stringify(rows.body)).toBe(200);
      expect(rows.body).toEqual(direct.body);
      const asked = await t.db
        .selectFrom("task")
        .select(["connector", "request"])
        .where("workspace_id", "=", dev)
        .where("kind", "=", "read-source")
        .orderBy("created_at", "desc")
        .executeTakeFirstOrThrow();
      expect(asked).toMatchObject({ connector: "sqlserver", request: { op: "select" } });
    } finally {
      const back = await alice.put(`${ws()}/data-source-bindings/ledger`, {
        config,
        password: ledger.readPassword,
        reach: "instance",
      });
      expect(back.status, JSON.stringify(back.body)).toBe(204);
    }
  }, 120_000);
});
