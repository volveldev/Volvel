import { createHash } from "node:crypto";
import { gunzipSync } from "node:zlib";
import { newId, sql } from "@volvel/db";
import { afterAll, beforeAll, beforeEach, expect, test } from "vitest";
import { exportAndDrop, pruneOnce } from "./kernel/retention.js";
import { MemoryObjectStore } from "./storage.js";
import { type Client, startTestApp, type TestApp, tenantWith } from "./testing.js";

/** What a month's archive holds is there for good, also when the month comes back (#1115). */

// biome-ignore lint/suspicious/noExplicitAny: answers are inspected freely
type Any = any;
const PASSPHRASE = "correct horse battery staple";

class Store extends MemoryObjectStore {
  /** Throws, for a store that fails at this moment. */
  onPut: (key: string) => void = () => {};
  onFind: (key: string) => void = () => {};
  override async put(key: string, body: string | Buffer) {
    this.onPut(key);
    await super.put(key, body);
  }
  override async find(key: string) {
    this.onFind(key);
    return super.find(key);
  }
}
const store = new Store();
let a: TestApp;
let b: TestApp;
let home: string;

beforeAll(async () => {
  [a, b] = await Promise.all([startTestApp(), startTestApp({ storage: store })]);
  home = (await tenantWith(b, "home", ["hal"])).id;
}, 120_000);
afterAll(async () => {
  await a?.stop();
  await b?.stop();
});

// Months that are past the period an instance keeps, one for each test.
let ago = 15;
let at: Date;
let month: string;
let partition: string;
beforeEach(() => {
  at = new Date();
  at.setUTCDate(15);
  at.setUTCMonth(at.getUTCMonth() - ago);
  ago += 1;
  month = at.toISOString().slice(0, 7);
  partition = `audit_entry_y${month.slice(0, 4)}m${month.slice(5)}`;
  store.onPut = () => {};
  store.onFind = () => {};
});

const entry = async (t: TestApp, tenant: string, action: string, id = newId()) => {
  await sql`select audit_partition(${at.toISOString()}::timestamptz)`.execute(t.db);
  await sql`
    insert into audit_entry (id, occurred_at, tenant_id, actor_type, action, target_type, details)
    values (${id}, ${at.toISOString()}, ${tenant}, 'system', ${action}, 'tenant', '{}')
  `.execute(t.db);
  return id;
};
const months = async () => {
  const pruned = await pruneOnce(b.kernel);
  return pruned === "busy" ? pruned : pruned.auditMonths;
};
const manifestText = () => store.objects.get(`audit/${month}/manifest.json`)?.toString("utf8");
/** The actions in the archive, as its manifest lists them. Holds the manifest to its parts. */
const archived = () => {
  const manifest = JSON.parse(manifestText() ?? "null");
  const actions = manifest.parts.flatMap((part: Any) => {
    const body = store.objects.get(part.key) as Buffer;
    expect(createHash("sha256").update(body).digest("hex")).toBe(part.sha256);
    const lines = gunzipSync(body).toString("utf8").trim().split("\n");
    expect(lines).toHaveLength(part.rows);
    return lines.map((line) => JSON.parse(line).action);
  });
  expect(manifest.rows).toBe(actions.length);
  return actions.sort();
};
const stillHere = async () =>
  (await sql<{ name: string | null }>`select to_regclass(${partition})::text as name`.execute(b.db))
    .rows[0]?.name === partition;

test("a month that an import brings back is added to its archive", async () => {
  await entry(b, home, "home.did_this");
  expect(await months()).toContain(month);
  const first = new Map(store.objects);
  const mover = await tenantWith(a, "mover", ["mia"]);
  const mia = mover.clients.mia as Client;
  expect((await mia.put(`/tenants/${mover.id}/retention`, { auditDays: 730 })).status).toBeLessThan(
    300,
  );
  await entry(a, mover.id, "mover.did_that");
  const out = await mia.post(`/tenants/${mover.id}/exports`, {
    passphrase: PASSPHRASE,
    history: false,
  });
  const came = await b.admin.upload("/instance/tenant-imports", out.bytes, "application/x-tar", {
    "x-export-passphrase": PASSPHRASE,
  });
  expect(came.status, JSON.stringify(came.body)).toBe(201);
  // The tenant keeps its log for longer, so the month stays for now.
  expect(await months()).not.toContain(month);
  await sql`delete from tenant_retention where tenant_id = ${mover.id}`.execute(b.db);
  expect(await months()).toContain(month);
  expect(archived()).toEqual(["home.did_this", "mover.did_that"]);
  for (const [key, body] of first) {
    if (key.includes("/part-")) expect(store.objects.get(key), key).toEqual(body);
  }
});

test("an entry that is in the archive and comes back is not written twice", async () => {
  const id = await entry(b, home, "home.did_this");
  await months();
  const before = manifestText();
  await entry(b, home, "home.did_this", id);
  expect(await months()).toContain(month);
  // Nothing was new, so the archive is as it was.
  expect([archived(), manifestText()]).toEqual([["home.did_this"], before]);
  // Another tenant's entry with the same ID is not the same entry.
  const other = (await b.admin.post("/tenants", { slug: "other", name: "Other" })).body.id;
  await entry(b, other, "other.did_that", id);
  await entry(b, home, "home.did_more");
  await months();
  expect(archived()).toEqual(["home.did_more", "home.did_this", "other.did_that"]);
});

test("a pass that fails before the manifest is written starts again, and what it had is kept", async () => {
  await entry(b, home, "home.did_this");
  await months();
  const before = manifestText();
  await entry(b, home, "home.did_more");
  store.onPut = (key) => {
    if (key.endsWith("manifest.json")) throw new Error("the store is down");
  };
  expect(await months()).not.toContain(month);
  expect([await stillHere(), archived(), manifestText()]).toEqual([
    true,
    ["home.did_this"],
    before,
  ]);
  store.onPut = () => {};
  // More arrives before the next pass.
  await entry(b, home, "home.did_yet_more");
  expect(await months()).toContain(month);
  expect(archived()).toEqual(["home.did_more", "home.did_this", "home.did_yet_more"]);
});

test("while the store cannot say what the archive holds, the month is kept", async () => {
  await entry(b, home, "home.did_this");
  await months();
  const before = new Map(store.objects);
  await entry(b, home, "home.did_more");
  store.onFind = () => {
    throw new Error("the store is down");
  };
  expect(await months()).not.toContain(month);
  expect(await stillHere()).toBe(true);
  expect(new Map(store.objects)).toEqual(before);
});

test("two passes at the same moment leave each entry in the archive once", async () => {
  await entry(b, home, "home.did_this");
  await months();
  await entry(b, home, "home.did_more");
  await entry(b, home, "home.did_yet_more");
  const [year, number] = month.split("-").map(Number) as [number, number];
  const passes = await Promise.allSettled(
    [1, 2, 3].map(() => exportAndDrop(b.kernel, partition, year, number)),
  );
  expect(passes.filter((one) => one.status === "fulfilled")).toHaveLength(1);
  expect(await stillHere()).toBe(false);
  expect(archived()).toEqual(["home.did_more", "home.did_this", "home.did_yet_more"]);
});
