import { sql } from "@volvel/db";
import { createTestDatabase, type TestDatabase } from "@volvel/db/testing";
import { afterAll, beforeAll, expect, test } from "vitest";
import { workspaceSchema } from "./kernel/data/apply.js";
import { type Client, startTestApp, type TestApp, tenantWith } from "./testing.js";

// biome-ignore lint/suspicious/noExplicitAny: answers are inspected freely
type Any = any;
const PASSPHRASE = "correct horse battery staple";
let t: TestApp;
let own: TestDatabase;

beforeAll(async () => {
  t = await startTestApp();
  own = await createTestDatabase();
  fine(
    await t.admin.put("/instance/database-locations/own", {
      connectionString: own.connectionString,
    }),
  );
}, 60_000);
afterAll(async () => {
  await t?.stop();
  await own?.drop();
});

const fine = (r: Any) => {
  expect(r.status, JSON.stringify(r.body)).toBeLessThan(300);
  return r.body;
};

/** The location at this address, for this instance: another one is as a server that is down. */
async function address(connectionString: string) {
  await t.db
    .updateTable("database_location")
    .set({
      connection_encrypted: t.kernel.data.seal("own", connectionString),
      updated_at: new Date(),
    })
    .where("name", "=", "own")
    .execute();
  await t.kernel.data.forget("own");
}

test("a tenant deleted while its database was down comes back to it once its schemas are dropped (#1058)", async () => {
  const acme = await tenantWith(t, "acme", ["alice"]);
  const alice = acme.clients.alice as Client;
  const w = fine(
    await alice.post(`/tenants/${acme.id}/workspaces`, { slug: "dev", name: "Dev", type: "dev" }),
  ).id;
  const ws = `/tenants/${acme.id}/workspaces/${w}`;
  fine(
    await alice.put(`${ws}/resources/notes`, {
      kind: "table",
      schemaVersion: 1,
      ownership: "ui",
      body: { columns: { text: { type: "text" } } },
    }),
  );
  fine(await alice.post(`${ws}/rows/notes`, { text: "kept" }));
  const { bytes } = await alice.post(`/tenants/${acme.id}/exports`, {
    passphrase: PASSPHRASE,
    history: false,
  });
  const arrive = () =>
    t.admin.upload("/instance/tenant-imports?dataLocation=own", bytes, "application/x-tar", {
      "x-export-passphrase": PASSPHRASE,
    });
  const confirm = { confirm: "acme" };
  fine(await t.admin.post(`/tenants/${acme.id}/deletion`, confirm));
  fine(await arrive());
  const { id: roleId } = await t.db
    .selectFrom("role")
    .select("id")
    .where("builtin", "=", true)
    .where("name", "=", "tenant_admin")
    .executeTakeFirstOrThrow();
  // Its members' passwords went with it, so the operator looks, with access of their own.
  const query = async () => {
    fine(await t.admin.post(`/tenants/${acme.id}/access-grants`, { reason: "Look", roleId }));
    return t.admin.post(`${ws}/queries/run`, { sql: "select text from notes" });
  };
  const before = await query();

  await address("postgres://nobody:nothing@127.0.0.1:1/none");
  expect((await t.admin.post(`/tenants/${acme.id}/deletion`, confirm)).status).toBe(503);
  fine(await t.admin.post(`/tenants/${acme.id}/deletion`, { ...confirm, tablesLeftBehind: true }));
  await address(own.connectionString);

  // Its tables are still there: the answer names what to drop, and nothing is touched.
  const refused = await arrive();
  expect(refused.status).toBe(409);
  expect(refused.body.detail).toContain('The database location "own" still holds tables');
  expect(refused.body.detail).toContain(workspaceSchema(w));
  const data = (await t.kernel.data.location("own")).owner;
  const listed = () => data.selectFrom("data_table").select("name").execute();
  expect(await listed()).toEqual([{ name: "notes" }]);

  const entry = (await t.admin.get("/audit?action=tenant.deleted")).body.items[0];
  expect(entry.details).toMatchObject({ tablesLeftIn: "own", schemas: [workspaceSchema(w)] });
  for (const schema of entry.details.schemas) {
    await sql`drop schema ${sql.id(schema)} cascade`.execute(data);
  }
  fine(await arrive());
  expect(await listed()).toEqual([{ name: "notes" }]);
  const after = await query();
  expect([after.status, after.body.rows]).toEqual([before.status, before.body.rows]);
  expect(before.status, JSON.stringify(before.body)).toBe(200);
});
