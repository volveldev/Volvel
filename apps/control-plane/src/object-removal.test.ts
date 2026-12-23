import { newId, sql } from "@volvel/db";
import { type BundleManifest, bundleDigest } from "@volvel/manifest";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import {
  expectObjects,
  keepObjects,
  removeDueObjects,
  removeObjectsLater,
} from "./kernel/object-removal.js";
import { MemoryObjectStore } from "./storage.js";
import { type Client, startTestApp, type TestApp, tenantWith } from "./testing.js";

/** Files of data that was deleted leave the file storage, later when it does not answer (#1324). */

// biome-ignore lint/suspicious/noExplicitAny: answers are inspected freely
type Any = any;
const PASSPHRASE = "correct horse battery staple";

/** A store that can refuse to remove, and that can be held while it removes or stores. */
class Store extends MemoryObjectStore {
  refuses = false;
  asked = 0;
  removing: ((key: string) => Promise<void>) | undefined;
  storing: ((key: string) => Promise<void>) | undefined;
  reading: (() => Promise<void>) | undefined;
  override async remove(key: string) {
    this.asked += 1;
    await this.removing?.(key);
    if (this.refuses) throw new Error("The store does not answer.");
    await super.remove(key);
  }
  override async get(key: string) {
    const found = await super.get(key);
    await this.reading?.();
    return found;
  }
  override async put(key: string, body: string | Buffer) {
    await this.storing?.(key);
    await super.put(key, body);
  }
}

let a: TestApp;
let b: TestApp;
const store = new Store();
const storeB = new Store();
beforeAll(async () => {
  [a, b] = await Promise.all([startTestApp({ storage: store }), startTestApp({ storage: storeB })]);
}, 120_000);
afterEach(async () => {
  for (const one of [store, storeB]) {
    one.refuses = false;
    one.removing = undefined;
    one.storing = undefined;
    one.reading = undefined;
    one.asked = 0;
  }
  await a.db.deleteFrom("object_removal").execute();
  await b.db.deleteFrom("object_removal").execute();
});
afterAll(async () => {
  await a?.stop();
  await b?.stop();
});

const fine = (r: Any) => {
  expect(r.status, JSON.stringify(r.body)).toBeLessThan(300);
  return r.body;
};
const table: BundleManifest = {
  kind: "table",
  schemaVersion: 1,
  path: "items",
  ownership: "code",
  body: { columns: { name: { type: "text" } } },
};

/** A tenant with a bundle, a file and an icon in the store. */
async function filled(slug: string) {
  const made = await tenantWith(a, slug, ["alice"]);
  const alice = made.clients.alice as Client;
  const w = fine(
    await alice.post(`/tenants/${made.id}/workspaces`, { slug: "dev", name: "Dev", type: "dev" }),
  ).id as string;
  const unsigned = {
    formatVersion: 1 as const,
    sdkVersion: "0.5.0",
    core: { min: "0.0.0", below: "99.0.0" },
    manifests: [table],
    code: "",
  };
  const ws = `/tenants/${made.id}/workspaces/${w}`;
  fine(await alice.post(`${ws}/bundles`, { ...unsigned, digest: bundleDigest(unsigned) }));
  fine(await alice.upload(`${ws}/files?name=a.txt`, "bytes", "text/plain"));
  const mine = () => [...store.objects.keys()].filter((key) => key.includes(made.id));
  expect(mine()).toHaveLength(2);
  return { ...made, slug, alice, w, ws, mine };
}
const entries = (t: TestApp) =>
  t.db.selectFrom("object_removal").selectAll().orderBy("key").execute();
const dueNow = (t: TestApp) =>
  t.db.updateTable("object_removal").set({ not_before: sql`now()` }).execute();
const deleteTenant = (t: TestApp, id: string, slug: string) =>
  t.admin.post(`/tenants/${id}/deletion`, { confirm: slug });

describe("a deletion", () => {
  test("of a tenant whose files cannot be removed now has them removed later", async () => {
    const s = await filled("later");
    const keys = s.mine().sort();
    store.refuses = true;
    expect((await deleteTenant(a, s.id, s.slug)).status).toBe(204);
    expect(s.mine()).toHaveLength(2);
    expect((await entries(a)).map((one) => [one.key, one.tries])).toEqual(
      keys.map((key) => [key, 1]),
    );

    // Not at once again: each try waits longer than the one before.
    const asked = store.asked;
    await removeDueObjects(a.kernel);
    expect(store.asked).toBe(asked);
    await dueNow(a);
    await removeDueObjects(a.kernel);
    const waits = (await entries(a)).map((one) => (one.not_before.getTime() - Date.now()) / 60_000);
    for (const minutes of waits) expect(minutes).toBeGreaterThan(1.5);

    store.refuses = false;
    await dueNow(a);
    expect(await removeDueObjects(a.kernel)).toBe(2);
    expect(s.mine()).toEqual([]);
    expect(await entries(a)).toEqual([]);
  });

  test("of a workspace whose files cannot be removed now has them removed later", async () => {
    const s = await filled("place");
    store.refuses = true;
    const gone = await s.alice.delete(`${s.ws}?confirm=dev`);
    expect(gone.status, JSON.stringify(gone.body)).toBe(204);
    expect(s.mine()).toHaveLength(2);
    store.refuses = false;
    await dueNow(a);
    await removeDueObjects(a.kernel);
    expect(s.mine()).toEqual([]);
  });

  test("leaves nothing to do when the store answers, and takes the icons too", async () => {
    const s = await filled("clean");
    const icon = `branding/${s.id}/icon-192-${newId()}`;
    await store.put(icon, "png");
    await sql`
      insert into tenant_portal (tenant_id, icons) values (${s.id}, ${JSON.stringify({ 192: icon })}::jsonb)
      on conflict (tenant_id) do update set icons = excluded.icons
    `.execute(a.db);
    expect((await deleteTenant(a, s.id, s.slug)).status).toBe(204);
    expect(s.mine()).toEqual([]);
    expect(await entries(a)).toEqual([]);
  });

  test("that rolls back leaves no entry", async () => {
    const s = await filled("undone");
    const undone = a.db.transaction().execute(async (trx) => {
      await removeObjectsLater(trx, s.mine());
      throw new Error("rolled back");
    });
    await expect(undone).rejects.toThrow("rolled back");
    await removeDueObjects(a.kernel);
    expect(s.mine()).toHaveLength(2);
  });
});

describe("the background step", () => {
  test("goes on past a batch, and stops when the store refuses a whole one", async () => {
    const keys = Array.from({ length: 45 }, (_, n) => `files/many/${n}`);
    for (const key of keys) await store.put(key, "x");
    await removeObjectsLater(a.db, keys);
    store.refuses = true;
    expect(await removeDueObjects(a.kernel)).toBe(0);
    expect(store.asked).toBe(20);
    store.refuses = false;
    await dueNow(a);
    expect(await removeDueObjects(a.kernel)).toBe(45);
    expect(keys.filter((key) => store.objects.has(key))).toEqual([]);
  });

  test("removes a file whose row never came, after its time and not before", async () => {
    await expectObjects(a.db, ["files/new/one"]);
    await store.put("files/new/one", "x");
    expect(await removeDueObjects(a.kernel)).toBe(0);
    const [entry] = await entries(a);
    expect((entry?.not_before.getTime() ?? 0) - Date.now()).toBeGreaterThan(23 * 3_600_000);
    await dueNow(a);
    expect(await removeDueObjects(a.kernel)).toBe(1);
    expect(store.objects.has("files/new/one")).toBe(false);
  });

  test("leaves a file that got its row, and tells a row that came too late", async () => {
    await expectObjects(a.db, ["files/new/two"]);
    await store.put("files/new/two", "x");
    const keep = () => a.db.transaction().execute((trx) => keepObjects(trx, ["files/new/two"]));
    expect([...(await keep())]).toEqual(["files/new/two"]);
    await removeDueObjects(a.kernel);
    expect(store.objects.has("files/new/two")).toBe(true);
    expect([...(await keep())]).toEqual([]);
  });

  test("a row that comes while its file is being removed waits, and is told", async () => {
    await removeObjectsLater(a.db, ["files/new/three"]);
    let go = () => {};
    const held = new Promise<void>((resolve) => {
      go = resolve;
    });
    const started = new Promise<void>((resolve) => {
      store.removing = async () => {
        resolve();
        await held;
      };
    });
    const step = removeDueObjects(a.kernel);
    await started;
    let answered = false;
    const kept = a.db
      .transaction()
      .execute((trx) => keepObjects(trx, ["files/new/three"]))
      .finally(() => {
        answered = true;
      });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(answered).toBe(false);
    go();
    expect((await kept).size).toBe(0);
    expect(await step).toBe(1);
  });
});

describe("an import", () => {
  /** A tenant that was exported, brought to the other instance, and deleted there, its files left. */
  async function leftBehind(slug: string) {
    const s = await filled(slug);
    const out = await s.alice.post(`/tenants/${s.id}/exports`, { passphrase: PASSPHRASE });
    const bring = () =>
      b.admin.upload("/instance/tenant-imports", out.bytes, "application/x-tar", {
        "x-export-passphrase": PASSPHRASE,
      });
    const there = () => [...storeB.objects.keys()].filter((key) => key.includes(s.id));
    fine(await bring());
    expect(there()).toHaveLength(2);
    expect(await entries(b)).toEqual([]);
    return { ...s, bring, there };
  }

  test("of a tenant whose files were still to be removed keeps them", async () => {
    const s = await leftBehind("again");
    storeB.refuses = true;
    expect((await deleteTenant(b, s.id, s.slug)).status).toBe(204);
    expect(await entries(b)).toHaveLength(2);
    storeB.refuses = false;
    await dueNow(b);
    // The step runs each time the import has just seen that a file is there, and after it.
    storeB.reading = async () => {
      await removeDueObjects(b.kernel);
    };
    fine(await s.bring());
    storeB.reading = undefined;
    await dueNow(b);
    await removeDueObjects(b.kernel);
    expect(s.there()).toHaveLength(2);
    expect(await entries(b)).toEqual([]);
  });

  test("that fails part way leaves no file", async () => {
    const s = await leftBehind("part");
    expect((await deleteTenant(b, s.id, s.slug)).status).toBe(204);
    expect(s.there()).toEqual([]);
    let stored = 0;
    storeB.storing = async () => {
      stored += 1;
      if (stored === 2) throw new Error("The store does not answer.");
    };
    // The store is away for the removal too, as it would be.
    storeB.refuses = true;
    expect((await s.bring()).status).toBeGreaterThanOrEqual(500);
    expect(s.there()).toHaveLength(1);
    storeB.refuses = false;
    storeB.storing = undefined;
    await dueNow(b);
    await removeDueObjects(b.kernel);
    expect(s.there()).toEqual([]);
  });

  test("that fails part way removes its files at once when the store answers", async () => {
    const s = await leftBehind("undo");
    expect((await deleteTenant(b, s.id, s.slug)).status).toBe(204);
    let stored = 0;
    storeB.storing = async () => {
      stored += 1;
      if (stored === 2) throw new Error("The store does not take this one.");
    };
    expect((await s.bring()).status).toBeGreaterThanOrEqual(500);
    expect(stored).toBe(2);
    expect(s.there()).toEqual([]);
  });

  test("has its files written down before it stores the first one", async () => {
    const s = await leftBehind("first");
    expect((await deleteTenant(b, s.id, s.slug)).status).toBe(204);
    const seen: number[] = [];
    storeB.storing = async () => {
      seen.push((await entries(b)).length);
    };
    fine(await s.bring());
    expect(seen).toEqual([2, 2]);
    expect(await entries(b)).toEqual([]);
  });
});
