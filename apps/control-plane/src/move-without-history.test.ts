import { sql } from "@volvel/db";
import { afterAll, beforeAll, expect, test } from "vitest";
import { tenantMonthTokens } from "./kernel/conversations.js";
import { pruneOnce } from "./kernel/retention.js";
import { type Client, startTestApp, type TestApp, tenantWith } from "./testing.js";

/** What a move brings along when the run history is left out, which is the default. */

// biome-ignore lint/suspicious/noExplicitAny: answers are inspected freely
type Any = any;
const PASSPHRASE = "correct horse battery";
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
async function move(tenant: string, by: Client) {
  const out = await by.post(`/tenants/${tenant}/exports`, { passphrase: PASSPHRASE });
  expect(out.status).toBe(200);
  return fine(
    await b.admin.upload("/instance/tenant-imports", out.bytes, "application/x-tar", {
      "x-export-passphrase": PASSPHRASE,
    }),
  );
}

test("what the assistant used this month still counts against the cap", async () => {
  const s = await tenantWith(a, "cap", ["alice"]);
  await a.db
    .insertInto("assistant_usage")
    .values({
      tenant_id: s.id,
      member_id: s.members.alice as string,
      month: new Date().toISOString().slice(0, 7),
      input_tokens: 900,
      output_tokens: 100,
    })
    .execute();
  await move(s.id, s.clients.alice as Client);
  expect(await tenantMonthTokens(b.db, s.id)).toBe(1000);
});

test("what a person used still counts after they were removed from the tenant", async () => {
  const s = await tenantWith(a, "left", ["alice", "bob"]);
  const alice = s.clients.alice as Client;
  const bob = s.members.bob as string;
  await a.db
    .insertInto("assistant_usage")
    .values({
      tenant_id: s.id,
      member_id: bob,
      month: new Date().toISOString().slice(0, 7),
      input_tokens: 900,
      output_tokens: 100,
    })
    .execute();
  fine(await alice.delete(`/tenants/${s.id}/members/${bob}`));

  await move(s.id, alice);
  const listed = await b.db
    .selectFrom("tenant_member")
    .select("member_id")
    .where("tenant_id", "=", s.id)
    .where("member_id", "=", bob)
    .execute();
  expect(listed).toEqual([]);
  expect(await tenantMonthTokens(b.db, s.id)).toBe(1000);
});

test("a replaced file goes when its time is over, and the row's own file stays", async () => {
  const s = await tenantWith(a, "files", ["alice"]);
  const alice = s.clients.alice as Client;
  const w = fine(
    await alice.post(`/tenants/${s.id}/workspaces`, { slug: "dev", name: "Dev", type: "dev" }),
  ).id;
  const ws = `/tenants/${s.id}/workspaces/${w}`;
  const columns = { attachment: { type: "file" } };
  fine(
    await alice.put(`${ws}/resources/docs`, {
      kind: "table",
      schemaVersion: 1,
      ownership: "ui",
      body: { columns },
    }),
  );
  const file = async (name: string) =>
    fine(await alice.upload(`${ws}/files?name=${name}`, `bytes of ${name}`, "text/plain")).id;
  const [old, now, unused] = [await file("old"), await file("now"), await file("unused")];
  const row = fine(await alice.post(`${ws}/rows/docs`, { attachment: old })).items[0];
  fine(await alice.patch(`${ws}/row/${row.id}/docs`, { attachment: now }));

  await move(s.id, alice);
  const here = async () =>
    (await b.db.selectFrom("file").select("id").where("tenant_id", "=", s.id).execute())
      .map((one) => one.id)
      .sort();
  expect(await here()).toEqual([old, now, unused].sort());
  // Every period there is has passed.
  const past = sql`now() - interval '4000 days'`;
  await sql`update row_file_history set replaced_at = ${past} where tenant_id = ${s.id}`.execute(
    b.db,
  );
  await sql`update file set created_at = ${past} where tenant_id = ${s.id}`.execute(b.db);
  await pruneOnce(b.kernel);
  expect(await here()).toEqual([now, unused].sort());
});
