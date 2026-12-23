import { sql } from "@volvel/db";
import { type BundleManifest, bundleDigest } from "@volvel/manifest";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import {
  expectObjects,
  keepObjects,
  removeDueObjects,
  removeObjectsLater,
  removeUnkept,
  takeBackObjects,
} from "./kernel/object-removal.js";
import { MemoryObjectStore } from "./storage.js";
import { type Client, startTestApp, type TestApp, tenantWith } from "./testing.js";

/** Files of data that was deleted leave the file storage, later when it does not answer. */

// biome-ignore lint/suspicious/noExplicitAny: answers are inspected freely
type Any = any;
const PASSPHRASE = "correct horse battery staple";

/** A store that can refuse to remove, and that can be held while it removes or stores. */
class Store extends MemoryObjectStore {
  refuses = false;
  asked = 0;
  removing: ((key: string) => Promise<void>) | undefined;
  storing: ((key: string) => Promise<void>) | undefined;
  finding: (() => Promise<void>) | undefined;
  override async remove(key: string) {
    this.asked += 1;
    await this.removing?.(key);
    if (this.refuses) throw new Error("The store does not answer.");
    await super.remove(key);
  }
  override async find(key: string) {
    const found = await super.find(key);
    await this.finding?.();
    return found;
  }
  override async put(key: string, body: string | Buffer) {
    await this.storing?.(key);
    await super.put(key, body);
  }
}

/** Holds the next removal in a store until `go` is called. */
function heldRemoval(of: Store) {
  let go = () => {};
  const held = new Promise<void>((resolve) => {
    go = resolve;
  });
  const started = new Promise<void>((resolve) => {
    of.removing = async () => {
      resolve();
      await held;
    };
  });
  return { started, go: () => go() };
}

let a: TestApp;
let b: TestApp;
const store = new Store();
const storeB = new Store();
beforeAll(async () => {
  // One connection: nothing may need a second one while it holds the first.
  [a, b] = await Promise.all([
    startTestApp({ maxConnections: 1, storage: store }),
    startTestApp({ storage: storeB }),
  ]);
}, 120_000);
afterEach(async () => {
  for (const one of [store, storeB]) {
    one.refuses = false;
    one.removing = undefined;
    one.storing = undefined;
    one.finding = undefined;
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

/** A tenant with a bundle and a file in the store. */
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
/** Waits until something is so, or for as long as it may take. */
async function until(so: () => boolean | Promise<boolean>, ms = 10_000) {
  const end = Date.now() + ms;
  while (!(await so()) && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 20));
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

  test("leaves nothing to do when the store answers", async () => {
    const s = await filled("clean");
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

test("a promoted bundle has a file of its own, so the deletion of one workspace leaves the other's", async () => {
  const s = await filled("promoted");
  const prod = fine(
    await s.alice.post(`/tenants/${s.id}/workspaces`, {
      slug: "prod",
      name: "Prod",
      type: "production",
    }),
  ).id as string;
  fine(await s.alice.patch(s.ws, { linkedWorkspaceId: prod }));
  const [source] = fine(await s.alice.get(`${s.ws}/bundles`)).items;
  fine(await s.alice.post(`${s.ws}/deployments`, { bundleId: source.id }));
  fine(await s.alice.post(`${s.ws}/promotions`));
  expect((await s.alice.delete(`${s.ws}?confirm=dev`)).status).toBe(204);
  const rows = await a.db
    .selectFrom("bundle")
    .select("storage_key")
    .where("workspace_id", "=", prod)
    .execute();
  expect(rows).toHaveLength(1);
  expect(s.mine()).toEqual(rows.map((row) => row.storage_key));
  expect(await entries(a)).toEqual([]);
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

  test("holds no connection while the store is asked, and a row that comes then is refused", async () => {
    await removeObjectsLater(a.db, ["files/new/three"]);
    const { started, go } = heldRemoval(store);
    const step = removeDueObjects(a.kernel);
    await started;
    // The pool has one connection. This would wait for the store otherwise.
    const kept = await a.db.transaction().execute((trx) => keepObjects(trx, ["files/new/three"]));
    expect(kept.size).toBe(0);
    // Nobody else removes it meanwhile.
    expect(await removeDueObjects(a.kernel)).toBe(0);
    go();
    expect(await step).toBe(1);
    expect(await entries(a)).toEqual([]);
  });

  test("takes over a file whose removal was cut off, once its hold has run out", async () => {
    await store.put("files/new/four", "x");
    await removeObjectsLater(a.db, ["files/new/four"]);
    const hold = (until: string) =>
      sql`update object_removal set held_until = now() + ${until}::interval`.execute(a.db);
    await hold("1 minute");
    expect(await removeDueObjects(a.kernel)).toBe(0);
    const back = a.db.transaction().execute((trx) => takeBackObjects(trx, ["files/new/four"], 0));
    expect(await back).toBeUndefined();
    await hold("-1 second");
    // Whether the file is there is not known, so a row must not name it.
    expect(
      (await a.db.transaction().execute((trx) => keepObjects(trx, ["files/new/four"]))).size,
    ).toBe(0);
    expect(await removeDueObjects(a.kernel)).toBe(1);
    expect(store.objects.has("files/new/four")).toBe(false);
  });

  test("lets a late answer change nothing about a hold that another replica has by now", async () => {
    const key = "files/new/six";
    for (const late of ["removed", "refused"]) {
      await store.put(key, "x");
      await removeObjectsLater(a.db, [key]);
      const first = heldRemoval(store);
      const slow = removeDueObjects(a.kernel);
      await first.started;
      await sql`update object_removal set held_until = now() - interval '1 second'`.execute(a.db);
      const second = heldRemoval(store);
      const next = removeDueObjects(a.kernel);
      await second.started;
      const [held] = await entries(a);
      store.refuses = late === "refused";
      first.go();
      await slow;
      expect(await entries(a)).toEqual([held]);
      store.refuses = false;
      second.go();
      expect(await next).toBe(1);
      expect(await entries(a)).toEqual([]);
    }
  });
});

test("a file whose row is being saved when its upload fails stays, once the row is there", async () => {
  await expectObjects(b.db, ["files/new/five"]);
  await storeB.put("files/new/five", "x");
  let commit = () => {};
  const saved = new Promise<void>((resolve) => {
    commit = resolve;
  });
  let keeping = () => {};
  const kept = new Promise<void>((resolve) => {
    keeping = resolve;
  });
  // The row is saved and its commit goes on. The answer to it was lost, so the upload fails.
  const row = b.db.transaction().execute(async (trx) => {
    expect((await keepObjects(trx, ["files/new/five"])).size).toBe(1);
    keeping();
    await saved;
  });
  await kept;
  let ended = false;
  const failed = removeUnkept(b.kernel, ["files/new/five"]).finally(() => {
    ended = true;
  });
  await new Promise((resolve) => setTimeout(resolve, 500));
  // It waits to know how the commit ends.
  expect(ended).toBe(false);
  commit();
  await Promise.all([row, failed]);
  expect(storeB.objects.has("files/new/five")).toBe(true);
  expect(await entries(b)).toEqual([]);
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
    storeB.finding = async () => {
      await removeDueObjects(b.kernel);
    };
    fine(await s.bring());
    storeB.finding = undefined;
    await dueNow(b);
    await removeDueObjects(b.kernel);
    expect(s.there()).toHaveLength(2);
    expect(await entries(b)).toEqual([]);
  });

  test("waits for files that are being removed at this moment, and stores them again", async () => {
    const s = await leftBehind("now");
    storeB.refuses = true;
    expect((await deleteTenant(b, s.id, s.slug)).status).toBe(204);
    storeB.refuses = false;
    await dueNow(b);
    const { started, go } = heldRemoval(storeB);
    const step = removeDueObjects(b.kernel);
    await started;
    let answered = false;
    const brought = s.bring().finally(() => {
      answered = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 1000));
    expect(answered).toBe(false);
    go();
    expect(await step).toBe(2);
    fine(await brought);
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

  /** Ends the connection of the import that is in its transaction, as a failover does. */
  const loseConnection = async () => {
    const { rows } = await sql`
      select pg_terminate_backend(pid) from pg_stat_activity
      where datname = current_database() and state = 'idle in transaction'
        and query not like '%hold the commit%'
    `.execute(b.db);
    expect(rows).toHaveLength(1);
  };

  test("that waits for another one of the same tenant has its files when that one fails", async () => {
    const s = await leftBehind("twice");
    expect((await deleteTenant(b, s.id, s.slug)).status).toBe(204);
    // The first stores every file and loses its connection. The second waits for it until then,
    // and sees the files that the first one is about to remove, slowly.
    let second: Promise<Any> | undefined;
    let stored = 0;
    storeB.removing = () => new Promise((resolve) => setTimeout(resolve, 700));
    storeB.storing = async () => {
      stored += 1;
      if (stored !== 2) return;
      second = s.bring();
      await new Promise((resolve) => setTimeout(resolve, 700));
      await loseConnection();
    };
    expect((await s.bring()).status).toBe(500);
    fine(await second);
    expect(s.there()).toHaveLength(2);
    await dueNow(b);
    await removeDueObjects(b.kernel);
    expect(s.there()).toHaveLength(2);
    expect(await entries(b)).toEqual([]);
  });

  test("that lost its connection changes nothing about the files of the one that came after", async () => {
    const s = await leftBehind("gone");
    expect((await deleteTenant(b, s.id, s.slug)).status).toBe(204);
    let found = 0;
    storeB.finding = async () => {
      found += 1;
      if (found !== 2) return;
      await loseConnection();
      fine(await s.bring());
    };
    expect((await s.bring()).status).toBe(500);
    expect(found).toBe(4);
    expect(await entries(b)).toEqual([]);
    expect(s.there()).toHaveLength(2);
  });

  test("that lost its connection while it writes its files down leaves the next one its files", async () => {
    const s = await leftBehind("slow-commit");
    expect((await deleteTenant(b, s.id, s.slug)).status).toBe(204);
    // The commit of the first import's entries waits until the test lets it go.
    await sql`
      create function hold_commit() returns trigger language plpgsql as
      $$ begin perform pg_advisory_xact_lock_shared(1350); return null; end $$
    `.execute(b.db);
    await sql`
      create constraint trigger hold_commit after insert on object_removal
      deferrable initially deferred for each row execute function hold_commit()
    `.execute(b.db);
    const waiting = async (count: number) => {
      const { rows } = await sql`
        select 1 from pg_locks where locktype = 'advisory' and not granted
          and database = (select oid from pg_database where datname = current_database())
      `.execute(b.db);
      return rows.length >= count;
    };
    let found = 0;
    storeB.finding = async () => {
      found += 1;
      // The next import, if it did not wait: it sees the files that the first one stores now.
      if (found === 3) await until(() => s.there().length === 2);
    };
    storeB.removing = () => until(() => found >= 4, 1000);
    try {
      let first: Promise<Any> | undefined;
      let next: Promise<Any> | undefined;
      await b.db.transaction().execute(async (trx) => {
        await sql`select pg_advisory_xact_lock(1350) /* hold the commit */`.execute(trx);
        first = s.bring();
        await until(() => waiting(1));
        await loseConnection();
        next = s.bring();
        await until(async () => found > 2 || (await waiting(2)));
      });
      expect((await first)?.status).toBe(500);
      fine(await next);
    } finally {
      await sql`drop trigger hold_commit on object_removal`.execute(b.db);
      await sql`drop function hold_commit()`.execute(b.db);
    }
    expect(s.there()).toHaveLength(2);
    expect(await entries(b)).toEqual([]);
  });

  test("that is refused leaves no entry", async () => {
    const s = await leftBehind("refused");
    const [other] = s.there();
    expect((await deleteTenant(b, s.id, s.slug)).status).toBe(204);
    await storeB.put(other as string, "other bytes");
    expect((await s.bring()).status).toBe(400);
    expect(await entries(b)).toEqual([]);
    expect(s.there()).toEqual([other]);
  });

  test("whose files were removed meanwhile is refused as a whole", async () => {
    const s = await leftBehind("meanwhile");
    expect((await deleteTenant(b, s.id, s.slug)).status).toBe(204);
    storeB.storing = async () => {
      await b.db.deleteFrom("object_removal").execute();
    };
    const refused = await s.bring();
    expect(refused.status).toBe(409);
    expect(refused.body.detail).toMatch(/were removed while it was imported/);
    expect((await b.admin.get(`/tenants/${s.id}`)).status).toBe(404);
  });
});
