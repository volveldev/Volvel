import { sql } from "@volvel/db";
import { bundleDigest } from "@volvel/manifest";
import { afterAll, beforeAll, beforeEach, expect, test } from "vitest";
import { type Client, CORE_VERSION, startTestApp, type TestApp } from "./testing.js";

/**
 * A draft's revision says one text at a path for good (#1474). An editor that was left open sends
 * the number it saw. When that draft is gone and another is there, the number is not that one's,
 * so the save is refused and nobody's work is replaced.
 */

// biome-ignore lint/suspicious/noExplicitAny: a test reads answers of many shapes.
type Any = any;

let t: TestApp;
let tenant: string;
let dev: string;
let me: Client;
const ws = () => `/tenants/${tenant}/workspaces/${dev}`;

beforeAll(async () => {
  t = await startTestApp({ version: CORE_VERSION });
  me = t.admin;
  tenant = (await me.post("/tenants", { slug: "acme", name: "Acme", addCreator: true })).body.id;
});
afterAll(async () => {
  await t?.stop();
});
let made = 0;
beforeEach(async () => {
  made += 1;
  const space = { slug: `dev-${made}`, name: `Dev ${made}`, type: "dev" };
  dev = (await me.post(`/tenants/${tenant}/workspaces`, space)).body.id;
});

const variable = (value: string) => ({
  kind: "variable",
  schemaVersion: 1,
  body: { default: value },
});
const put = (path: string, value: string, more: object = {}) =>
  me.put(`${ws()}/drafts/${path}`, { ...variable(value), ...more });
const ok = (answer: { status: number; body: Any }) => {
  expect(answer.status, JSON.stringify(answer.body)).toBeLessThan(300);
  return answer.body;
};
const save = async (path: string, value: string, more: object = {}): Promise<number> =>
  ok(await put(path, value, more)).revision;
const deploy = async () => ok(await me.post(`${ws()}/changes/deploy`, {}));
const discard = async (path: string) =>
  expect((await me.delete(`${ws()}/drafts/${path}`)).status).toBe(204);
const at = async (path: string) => (await me.get(`${ws()}/drafts/${path}`)).body.body?.default;

/** An editor that saw `revision` at the path saves: it is refused, and the draft there stays. */
async function refusedAt(path: string, revision: number) {
  const there = await at(path);
  expect(there).toBeDefined();
  const late = await put(path, "an old editor's", { revision });
  expect([late.status, late.body.code, await at(path)]).toEqual([409, "draft_changed", there]);
}

/** Deploys one variable from files, as `volvel deploy` does. */
async function fromFiles(
  one: { path: string; key?: string; ownership: "code" | "ui"; value?: string },
  settleDrafts?: { path: string; revision: number }[],
) {
  const { value = "0", ...named } = one;
  const unsigned = {
    formatVersion: 4 as const,
    sdkVersion: "0.5.0",
    core: { min: "0.0.0", below: "99.0.0" },
    manifests: [{ ...variable(value), ...named }],
    code: "",
    assets: [],
  };
  const { id } = ok(
    await me.post(`${ws()}/bundles`, { ...unsigned, digest: bundleDigest(unsigned) }),
  );
  return ok(
    await me.post(`${ws()}/deployments`, {
      bundleId: id,
      ...(settleDrafts ? { settleDrafts } : {}),
    }),
  );
}

test("after a deploy, a new draft is not the one that was deployed", async () => {
  const mine = await save("one", "mine");
  await deploy();
  await save("one", "theirs");
  await refusedAt("one", mine);
  // Nor after more deploys, of this and of something else.
  await deploy();
  await save("two", "other");
  await deploy();
  await save("one", "later");
  await refusedAt("one", mine);
});

test("after a deploy that ends a draft with several saves", async () => {
  const seen = [await save("one", "1")];
  for (const value of ["2", "3"]) seen.push(await save("one", value, { revision: seen.at(-1) }));
  await deploy();
  let now = await save("one", "a");
  for (const value of ["b", "c", "d"]) {
    for (const revision of seen) await refusedAt("one", revision);
    now = await save("one", value, { revision: now });
  }
});

test("after a draft is deleted, and when it is restored from its history", async () => {
  const mine = await save("one", "mine");
  await discard("one");
  const theirs = await save("one", "theirs");
  await refusedAt("one", mine);
  await discard("one");
  const kept = (await me.get(`${ws()}/draft-history/one`)).body.items;
  const back = kept.find((one: Any) => one.body.default === "mine");
  ok(await me.post(`${ws()}/draft-history/${back.id}/restore`, {}));
  expect(await at("one")).toBe("mine");
  await refusedAt("one", mine);
  await refusedAt("one", theirs);
});

test("a new draft at the path that a renamed resource left", async () => {
  await save("one", "0");
  await deploy();
  const mine = await save("one", "mine");
  // Renamed and deployed: nothing of it is at the path any more, not in the history either.
  await save("one", "mine", { revision: mine, path: "uno" });
  await deploy();
  await save("one", "theirs", { create: true });
  await refusedAt("one", mine);
});

test("a draft that moves to a path where another draft was", async () => {
  await save("one", "first");
  const mine = await save("one", "mine", { revision: 1 });
  await discard("one");
  // It is at its first revision, so that the next number is the one the other had.
  const other = await save("two", "theirs");
  await save("two", "theirs", { revision: other, path: "one" });
  await refusedAt("one", mine);
});

test("a draft that a deploy from files carries to the resource's new path", async () => {
  const bundle = (path: string) => fromFiles({ path, key: "one", ownership: "code" });
  const mine = await save("uno", "mine", { create: true });
  await discard("uno");
  await bundle("one");
  await t.db
    .insertInto("resource_draft")
    .values({
      tenant_id: tenant,
      workspace_id: dev,
      key: "one",
      path: "one",
      kind: "variable",
      schema_version: 1,
      body: JSON.stringify({ default: "theirs" }),
      // As a draft made before this rule: its number is one that a draft at the new path had.
      revision: mine,
      updated_by_type: "member",
    })
    .execute();
  await bundle("uno");
  await refusedAt("uno", mine);
});

test("a new draft at the path of a resource that was renamed, and then deleted", async () => {
  await save("one", "0");
  await deploy();
  const mine = await save("one", "mine");
  await save("one", "mine", { revision: mine, path: "uno" });
  await deploy();
  // With the resource, what says that it was at the first path is gone too.
  await save("uno", "", { body: {}, deleted: true });
  await deploy();
  await save("one", "theirs", { create: true });
  await refusedAt("one", mine);
});

test("a new draft at a path that a draft left, when its history no longer has it there", async () => {
  const mine = await save("one", "mine");
  let now = await save("one", "mine", { revision: mine, path: "uno" });
  // The history keeps the newest 30 of a resource.
  for (let count = 0; count < 35; count += 1) {
    now = await save("uno", `text ${count}`, { revision: now });
  }
  await save("one", "theirs", { create: true });
  await refusedAt("one", mine);
});

test.each(["deleted", "deployed"])(
  "a deploy of files that took a draft which was %s since leaves the new one",
  async (how) => {
    await fromFiles({ path: "one", ownership: "ui" });
    const taken = { path: "one", revision: await save("one", "taken") };
    if (how === "deleted") await discard("one");
    else await deploy();
    const revision = await save("one", "a colleague's");
    await fromFiles({ path: "one", ownership: "ui", value: "taken" }, [taken]);
    expect(await at("one")).toBe("a colleague's");
    // The one that is there now is removed when it is the one that was taken.
    await fromFiles({ path: "one", ownership: "ui", value: "taken" }, [{ path: "one", revision }]);
    expect((await me.get(`${ws()}/drafts/one`)).status).toBe(404);
  },
);

/** Waits until a deploy has written its deployment, and holds it there while `during` runs. */
async function whileDeploying(during: () => Promise<void>) {
  await sql`
    create function hold_deploy() returns trigger language plpgsql as
    $$ begin perform pg_advisory_xact_lock(1474); return new; end $$`.execute(t.db);
  await sql`
    create trigger hold_deploy after insert on deployment
    for each row execute function hold_deploy()`.execute(t.db);
  let deployed: ReturnType<typeof deploy> | undefined;
  try {
    await t.db.transaction().execute(async (held) => {
      await sql`select pg_advisory_xact_lock(1474)`.execute(held);
      deployed = deploy();
      await expect
        .poll(
          async () =>
            (
              await sql`select 1 from pg_stat_activity
                where wait_event_type = 'Lock' and wait_event = 'advisory'
                and datname = current_database()`.execute(t.db)
            ).rows.length,
          { timeout: 20_000 },
        )
        .toBe(1);
      await during();
    });
    await deployed;
  } finally {
    await deployed?.catch(() => undefined);
    await sql`drop trigger hold_deploy on deployment`.execute(t.db);
    await sql`drop function hold_deploy()`.execute(t.db);
  }
}

test("a draft that was saved while its text was deployed, and was removed with it", async () => {
  const mine = await save("one", "same");
  let meanwhile = 0;
  // The text stays what is deployed, so the deploy removes this draft too, after it kept a number.
  await whileDeploying(async () => {
    meanwhile = await save("one", "same", { revision: mine });
  });
  expect(meanwhile).toBe(mine + 1);
  expect((await me.get(`${ws()}/drafts/one`)).status).toBe(404);
  expect(await save("one", "another text")).toBeGreaterThan(meanwhile);
  await refusedAt("one", meanwhile);
}, 60_000);

test("a draft that got only a title while its text was deployed stays", async () => {
  const mine = await save("one", "same");
  await whileDeploying(async () => {
    await save("one", "same", { title: "Theirs", revision: mine });
  });
  expect((await me.get(`${ws()}/drafts/one`)).body).toMatchObject({
    title: "Theirs",
    revision: mine + 1,
  });
}, 60_000);

test("a draft that got another text while it was deployed stays, at its own number", async () => {
  const mine = await save("one", "deployed");
  let meanwhile = 0;
  await whileDeploying(async () => {
    meanwhile = await save("one", "newer", { revision: mine });
  });
  expect(await at("one")).toBe("newer");
  await refusedAt("one", mine);
  expect(await save("one", "newest", { revision: meanwhile })).toBe(meanwhile + 1);
  await discard("one");
  await save("one", "after");
  await refusedAt("one", meanwhile + 1);
}, 60_000);

test("a first draft is at 1, a save adds 1, and a list of deploys says nothing of the number", async () => {
  expect(await save("one", "1")).toBe(1);
  expect(await save("one", "2", { revision: 1 })).toBe(2);
  const { summary } = await deploy();
  expect(await save("one", "3")).toBe(3);
  const listed = (await me.get(`${ws()}/deployments`)).body.items;
  expect(listed[0].summary).toEqual(summary);
});

test("no number comes back, whatever is done", async () => {
  // The same numbers each time, so that a failure can be seen again.
  let seed = 7;
  const pick = (n: number) => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return Math.floor((seed / 2147483648) * n);
  };
  const paths = ["a", "b", "c"];
  const texts = new Map<string, string>();
  let count = 0;
  for (let step = 0; step < 120; step += 1) {
    const path = paths[pick(3)] as string;
    const now = (await me.get(`${ws()}/drafts/${path}`)).body as Any;
    const revision = now.revision as number | undefined;
    const what = pick(8);
    if (what === 0) await me.post(`${ws()}/changes/deploy`, {});
    else if (what === 1) await me.delete(`${ws()}/drafts/${path}`);
    else if (what === 2) {
      const kept = (await me.get(`${ws()}/draft-history/${path}`)).body.items ?? [];
      if (kept.length) {
        await me.post(`${ws()}/draft-history/${kept[pick(kept.length)].id}/restore`, {});
      }
    } else {
      count += 1;
      await put(path, `text ${count}`, {
        ...(revision ? { revision } : {}),
        ...(what === 3 ? { path: paths[pick(3)] } : {}),
      });
    }
    const drafts = await t.db
      .selectFrom("resource_draft")
      .select(["path", "revision", "body", "key", sql<string>`updated_at::text`.as("saved")])
      .where("workspace_id", "=", dev)
      .execute();
    for (const draft of drafts) {
      const name = `${draft.path} ${draft.revision}`;
      const text = JSON.stringify([draft.key, draft.body, draft.saved]);
      expect([name, texts.get(name) ?? text]).toEqual([name, text]);
      texts.set(name, text);
    }
  }
  expect(texts.size).toBeGreaterThan(40);
}, 60_000);
