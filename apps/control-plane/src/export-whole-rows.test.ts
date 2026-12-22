import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { sql } from "@volvel/db";
import { type BundleManifest, bundleDigest } from "@volvel/manifest";
import { afterAll, beforeAll, expect, test } from "vitest";
import { workspaceSchema } from "./kernel/data/apply.js";
import { isWholeRow } from "./kernel/tenancy/export.js";
import { type Client, startTestApp, type TestApp, tenantWith } from "./testing.js";

/**
 * In Postgres a column wins over a table's alias of the same name: `to_jsonb(t)` over a table with
 * a column named t is that column, and the rest of the row is gone (#1114).
 */

// biome-ignore lint/suspicious/noExplicitAny: answers are inspected freely
type Any = any;
const PASSPHRASE = "correct horse battery staple";
let a: TestApp;
let b: TestApp;
beforeAll(async () => {
  [a, b] = await Promise.all([startTestApp(), startTestApp()]);
}, 120_000);
afterAll(async () => {
  await a?.stop();
  await b?.stop();
});
const fine = (r: Any) => {
  expect(r.status, JSON.stringify(r.body)).toBeLessThan(300);
  return r.body;
};

test("a table with columns named as aliases are is exported whole, and comes in as it was", async () => {
  const s = await tenantWith(a, "aliases", ["alice"]);
  const alice = s.clients.alice as Client;
  const w = fine(
    await alice.post(`/tenants/${s.id}/workspaces`, { slug: "dev", name: "Dev", type: "dev" }),
  ).id;
  const ws = `/tenants/${s.id}/workspaces/${w}`;
  const columns = {
    t: { type: "text" },
    r: { type: "json" },
    e: { type: "text" },
    row: { type: "text" },
    line: { type: "text" },
    amount: { type: "integer" },
  };
  fine(
    await alice.put(`${ws}/resources/readings`, {
      kind: "table",
      schemaVersion: 1,
      ownership: "ui",
      body: { columns },
    }),
  );
  fine(await alice.post(`${ws}/rows/readings`, { t: "KEPT-WORD", r: { id: "x" }, amount: 987654 }));
  // With an empty `t` too: the export of such a row failed.
  fine(await alice.post(`${ws}/rows/readings`, { e: "e", row: "row", line: "line", amount: 2 }));
  const out = await alice.post(`/tenants/${s.id}/exports`, {
    passphrase: PASSPHRASE,
    history: false,
  });
  expect(out.status).toBe(200);
  fine(
    await b.admin.upload("/instance/tenant-imports", out.bytes, "application/x-tar", {
      "x-export-passphrase": PASSPHRASE,
    }),
  );
  const rowsOf = async (t: TestApp) => {
    const { name } = await t.db
      .selectFrom("data_table")
      .select("physical_name as name")
      .where("workspace_id", "=", w)
      .executeTakeFirstOrThrow();
    return (
      await sql<Any>`select * from ${sql.id(workspaceSchema(w), name)} order by id`.execute(t.db)
    ).rows;
  };
  const before = await rowsOf(a);
  expect(before).toHaveLength(2);
  // A whole number is read as text here, so that a large one stays exact.
  expect(before[0]).toMatchObject({ t: "KEPT-WORD", amount: "987654" });
  expect(await rowsOf(b)).toEqual(before);
});

test("a merge key named r that the rows repeat is refused with its values", async () => {
  const s = await tenantWith(a, "keyed", ["alice"]);
  const alice = s.clients.alice as Client;
  const w = fine(
    await alice.post(`/tenants/${s.id}/workspaces`, { slug: "dev", name: "Dev", type: "dev" }),
  ).id;
  const ws = `/tenants/${s.id}/workspaces/${w}`;
  const deploy = async (mergeKey: string[]) => {
    const manifest = (kind: string, path: string, body: Record<string, unknown>) =>
      ({ kind, schemaVersion: 1, path, ownership: "code", body }) as BundleManifest;
    const unsigned = {
      formatVersion: 1 as const,
      sdkVersion: "0.5.0",
      core: { min: "0.0.0", below: "99.0.0" },
      manifests: [
        manifest("table", "orders", {
          columns: { r: { type: "text" }, amount: { type: "integer" } },
        }),
        manifest("model", "daily", {
          sql: "select r, max(amount) as amount from orders group by r",
          writeMode: "merge",
          mergeKey,
        }),
      ],
      code: "",
    };
    const stored = fine(
      await alice.post(`${ws}/bundles`, { ...unsigned, digest: bundleDigest(unsigned) }),
    );
    return alice.post(`${ws}/deployments`, { bundleId: stored.id });
  };
  fine(await deploy(["amount"]));
  const { name } = await a.db
    .selectFrom("data_table")
    .select("physical_name as name")
    .where("workspace_id", "=", w)
    .where("name", "=", "daily")
    .executeTakeFirstOrThrow();
  await sql`insert into ${sql.id(workspaceSchema(w), name)} (id, r, amount) values
    (gen_random_uuid(), 'east', 1), (gen_random_uuid(), 'east', 2)`.execute(a.db);
  const refused = await deploy(["r"]);
  expect(refused.status, JSON.stringify(refused.body)).toBe(409);
  expect(refused.body.detail).toContain('r "east" is in 2 rows');
});

test("a row is whole when it has its ID and every column", () => {
  const row = { id: "01a2", t: "x", amount: null };
  expect(isWholeRow(row, ["t", "amount"])).toBe(true);
  expect(isWholeRow(row, ["t", "amount", "other"])).toBe(false);
  // What a column named t leaves: its own value.
  for (const alone of ["x", 4, null, true, ["x"], { id: 5 }, { a: 1 }]) {
    expect(isWholeRow(alone, ["t"])).toBe(false);
  }
});

test("no query names a whole row by an alias alone: a column of the same name would be read instead", () => {
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  const files: string[] = [];
  const walk = (folder: string) => {
    for (const name of readdirSync(folder)) {
      if (name === "node_modules" || name === "dist") continue;
      const path = join(folder, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (/\.tsx?$/.test(name) && !/\.(test|suite)\.tsx?$/.test(name)) files.push(path);
    }
  };
  for (const area of ["apps", "packages"]) {
    for (const name of readdirSync(join(root, area))) {
      const src = join(root, area, name, "src");
      if (statSync(src, { throwIfNoEntry: false })) walk(src);
    }
  }
  expect(files.length).toBeGreaterThan(500);
  // `alias.*` is always the whole row. An alias that begins with vx_ is one no column has.
  const alone =
    /\b(?:to_jsonb?|row_to_json|jsonb?_agg|array_agg|jsonb?_build_array)\(\s*(?!vx_)[a-z][a-z0-9_]*\s*\)/g;
  // The audit archive writes Volvel's own columns, none of them named as its alias. #1121 changes it.
  const later = join(root, "apps/control-plane/src/kernel/retention.ts");
  const checked = files.filter((path) => path !== later);
  expect(checked).toHaveLength(files.length - 1);
  const found = checked.flatMap((path) =>
    [...readFileSync(path, "utf8").matchAll(alone)].map(
      ([text]) => `${relative(root, path)}: ${text}`,
    ),
  );
  expect(found, "write alias.* for a whole row, or table.column for a column").toEqual([]);
});
