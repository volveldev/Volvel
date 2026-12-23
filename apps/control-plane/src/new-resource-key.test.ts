import { sql } from "@volvel/db";
import { bundleDigest } from "@volvel/manifest";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { type Actor, mutate } from "./kernel/audit.js";
import { saveDraft } from "./kernel/authoring.js";
import type { WorkspaceRef } from "./kernel/http.js";
import { keepDraftsApart } from "./kernel/keys.js";
import { putResource } from "./kernel/resources.js";
import { type Client, CORE_VERSION, startTestApp, type TestApp } from "./testing.js";

/**
 * A new resource never takes the identity of another (#1078, decision 0002). A resource's key is
 * the path it was made with, so once it is renamed its old path is free and its key is not. What
 * is then made at the old path is a resource of its own, with a key of its own.
 */

const PASSWORD = "a-good-long-password";
// biome-ignore lint/suspicious/noExplicitAny: a test reads answers of many shapes.
type Any = any;

let t: TestApp;
let tenant: string;
let prod: string;
let alice: Client;

const ws = (id: string) => `/tenants/${tenant}/workspaces/${id}`;

beforeAll(async () => {
  t = await startTestApp({ version: CORE_VERSION });
  const roles = Object.fromEntries(
    (
      await t.db.selectFrom("role").select(["id", "name"]).where("builtin", "=", true).execute()
    ).map((role) => [role.name, role.id]),
  );
  tenant = (await t.admin.post("/tenants", { slug: "acme", name: "Acme" })).body.id;
  const grant = await t.admin.post(`/tenants/${tenant}/access-grants`, {
    reason: "Setup",
    roleId: roles.tenant_admin,
  });
  const member = await t.admin.post(`/tenants/${tenant}/members`, {
    email: "alice@acme.example",
    name: "Alice Admin",
    password: PASSWORD,
  });
  await t.admin.post(`/tenants/${tenant}/bindings`, {
    principalType: "member",
    principalId: member.body.id,
    roleId: roles.tenant_admin,
  });
  await t.admin.delete(`/tenants/${tenant}/access-grants/${grant.body.id}`);
  alice = await t.signIn("alice@acme.example", PASSWORD);
  prod = await production();
}, 60_000);

afterAll(async () => {
  await t.stop();
});

let made = 0;
async function production() {
  made += 1;
  const answer = await alice.post(`/tenants/${tenant}/workspaces`, {
    slug: `live-${made}`,
    name: `Live ${made}`,
    type: "production",
  });
  expect(answer.status, JSON.stringify(answer.body)).toBe(201);
  return answer.body.id as string;
}
async function space(linked = prod) {
  made += 1;
  const answer = await alice.post(`/tenants/${tenant}/workspaces`, {
    slug: `keys-${made}`,
    name: `Keys ${made}`,
    type: "dev",
    linkedWorkspaceId: linked,
  });
  expect(answer.status, JSON.stringify(answer.body)).toBe(201);
  return answer.body.id as string;
}
const variable = (value: string) => ({
  kind: "variable",
  schemaVersion: 1,
  body: { default: value },
});
const table = (...columns: string[]) => ({
  kind: "table",
  schemaVersion: 1,
  body: { columns: Object.fromEntries(columns.map((name) => [name, { type: "text" }])) },
});
const page = (source: string) => ({ kind: "doc", schemaVersion: 1, body: { source } });
const script = (code: string) => ({
  kind: "script",
  schemaVersion: 1,
  body: {
    description: "Written in the console.",
    input: { type: "object" },
    output: { type: "object" },
    timeoutSeconds: 30,
    retries: { limit: 0, delaySeconds: 0, backoff: false },
    uses: { connections: [], secrets: [], variables: [] },
    source: { language: "typescript", code },
  },
});
const save = async (id: string, path: string, body: Record<string, unknown>) => {
  const answer = await alice.put(`${ws(id)}/drafts/${path}`, body);
  expect(answer.status, JSON.stringify(answer.body)).toBe(200);
  return answer.body;
};
const deployed = async (id: string, paths?: string[]) => {
  const answer = await alice.post(`${ws(id)}/changes/deploy`, paths ? { paths } : {});
  expect(answer.status, JSON.stringify(answer.body)).toBe(201);
  return answer.body;
};
const rows = async (id: string) =>
  await t.db
    .selectFrom("resource")
    .select(["id", "path", "key", "title", "kind", "body"])
    .where("workspace_id", "=", id)
    .where("path", "not like", "core/%")
    .orderBy("path")
    .execute();
const live = async (id: string) => (await rows(id)).map((row) => [row.path, row.key]);
const idOf = async (id: string, path: string) =>
  (await rows(id)).find((row) => row.path === path)?.id;
const drafts = async (id: string) =>
  await t.db
    .selectFrom("resource_draft")
    .select(["path", "key", "title", "body", "deleted"])
    .where("workspace_id", "=", id)
    .orderBy("path")
    .execute();
/** `from`, deployed and then renamed to `to`. */
async function renamed(id: string, from: string, to: string, body: Record<string, unknown>) {
  await save(id, from, body);
  await deployed(id);
  await save(id, from, { ...body, path: to });
  await deployed(id);
}

/** A new draft at `from`, renamed to `to` before it is ever deployed. */
async function savedThenRenamed(
  id: string,
  from: string,
  to: string,
  body: Record<string, unknown>,
  then = body,
) {
  const { revision } = await save(id, from, body);
  await save(id, from, { ...then, revision, path: to });
}

/** Deploys a repository whose code defines one variable. */
async function fromRepository(id: string, path: string) {
  const unsigned = {
    formatVersion: 4 as const,
    sdkVersion: "0.5.0",
    core: { min: "0.0.0", below: "99.0.0" },
    manifests: [{ ...variable("1"), path, ownership: "code" as const }],
    code: "",
    assets: [],
  };
  const bundle = await alice.post(`${ws(id)}/bundles`, {
    ...unsigned,
    digest: bundleDigest(unsigned),
  });
  // 200 for one that is here already.
  expect(bundle.status, JSON.stringify(bundle.body)).toBeLessThan(300);
  const done = await alice.post(`${ws(id)}/deployments`, { bundleId: bundle.body.id });
  expect(done.status, JSON.stringify(done.body)).toBe(201);
}

describe("a new resource at the old path of a renamed one", () => {
  test("is a new resource, and the renamed one stays as it is", async () => {
    const id = await space();
    await renamed(id, "one", "uno", variable("1"));
    const uno = await idOf(id, "uno");
    await save(id, "one", { ...variable("new"), create: true });
    const preview = (await alice.get(`${ws(id)}/changes/preview`)).body;
    expect(preview.summary.changes).toEqual([{ change: "created", kind: "variable", path: "one" }]);
    await deployed(id);
    expect((await rows(id)).map((row) => [row.path, row.key, (row.body as Any).default])).toEqual([
      ["one", "one-2", "new"],
      ["uno", "one", "1"],
    ]);
    expect(await idOf(id, "uno")).toBe(uno);

    // Changed, renamed and deleted, it is still itself.
    await save(id, "one", variable("newer"));
    await save(id, "uno", variable("2"));
    await deployed(id);
    expect((await rows(id)).map((row) => (row.body as Any).default)).toEqual(["newer", "2"]);
    await save(id, "one", { ...variable("newer"), deleted: true });
    await deployed(id);
    expect(await live(id)).toEqual([["uno", "one"]]);
  });

  test("is new as well when it is saved without saying so", async () => {
    const id = await space();
    await renamed(id, "one", "uno", variable("1"));
    await save(id, "one", variable("new"));
    await deployed(id);
    expect(await live(id)).toEqual([
      ["one", "one-2"],
      ["uno", "one"],
    ]);
  });

  test("a table keeps its rows, and the new one has none", async () => {
    const id = await space();
    await save(id, "clients", table("name"));
    await deployed(id);
    expect((await alice.post(`${ws(id)}/rows/clients`, { name: "Ada" })).status).toBe(201);
    await save(id, "clients", { ...table("name"), path: "customers" });
    await deployed(id);
    await save(id, "clients", { ...table("email"), create: true });
    const done = await deployed(id);
    expect(done.summary.cautions).toEqual([]);
    const read = async (path: string) => (await alice.get(`${ws(id)}/rows/${path}`)).body.items;
    expect((await read("customers")).map((row: Any) => row.name)).toEqual(["Ada"]);
    expect(await read("clients")).toEqual([]);
    expect((await alice.post(`${ws(id)}/rows/clients`, { email: "a@b.example" })).status).toBe(201);
    expect(await read("customers")).toHaveLength(1);
  });

  test("a resource in a folder with the old name of a moved folder is new", async () => {
    const id = await space();
    await save(id, "inventory/limit", variable("1"));
    await save(id, "inventory/folder", {
      kind: "folder",
      schemaVersion: 1,
      title: "Stock",
      body: {},
    });
    await deployed(id);
    const moved = await alice.post(`${ws(id)}/drafts/batch`, {
      move: { from: "inventory", to: "stock" },
    });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    await deployed(id);
    await save(id, "inventory/limit", { ...variable("new"), create: true });
    await save(id, "inventory/folder", {
      kind: "folder",
      schemaVersion: 1,
      title: "New",
      body: {},
      create: true,
    });
    await deployed(id);
    expect((await rows(id)).map((row) => [row.path, row.key, row.title])).toEqual([
      ["inventory/folder", "inventory/folder-2", "New"],
      ["inventory/limit", "inventory/limit-2", null],
      ["stock/folder", "inventory/folder", "Stock"],
      ["stock/limit", "inventory/limit", null],
    ]);
  });

  test("one of another kind does not delete the renamed one", async () => {
    const id = await space();
    await renamed(id, "one", "uno", variable("1"));
    await save(id, "one", {
      kind: "event",
      schemaVersion: 1,
      create: true,
      body: { description: "e", payload: { type: "object" } },
    });
    const done = await deployed(id);
    expect(done.summary).toMatchObject({ created: 1, deleted: 0 });
    expect((await rows(id)).map((row) => [row.path, row.kind])).toEqual([
      ["one", "event"],
      ["uno", "variable"],
    ]);
  });

  test("can be drafted while the renamed one has a draft", async () => {
    const id = await space();
    await renamed(id, "one", "uno", variable("1"));
    await save(id, "uno", variable("edit"));
    await save(id, "one", { ...variable("new"), create: true });
    expect((await drafts(id)).map((draft) => [draft.path, draft.key])).toEqual([
      ["one", "one-2"],
      ["uno", "one"],
    ]);
  });

  test("so is one at the first path of a draft that was renamed before it was deployed", async () => {
    const id = await space();
    const first = await save(id, "one", variable("1"));
    await save(id, "one", { ...variable("1"), path: "uno", revision: first.revision });
    await save(id, "one", { ...variable("new"), create: true });
    await deployed(id);
    expect(await live(id)).toEqual([
      ["one", "one-2"],
      ["uno", "one"],
    ]);
  });

  test("after two resources swapped paths, a new one at either path is new", async () => {
    const id = await space();
    await save(id, "a", variable("A"));
    await save(id, "b", variable("B"));
    await deployed(id);
    await save(id, "a", { ...variable("A"), path: "tmp" });
    await deployed(id);
    await save(id, "b", { ...variable("B"), path: "a" });
    await deployed(id);
    await save(id, "tmp", { ...variable("A"), path: "b" });
    await deployed(id);
    expect(await live(id)).toEqual([
      ["a", "b"],
      ["b", "a"],
    ]);
    await save(id, "b", { ...variable("A"), deleted: true });
    await deployed(id);
    await save(id, "b", { ...variable("fresh"), create: true });
    await deployed(id);
    expect((await rows(id)).map((row) => [row.path, row.key, (row.body as Any).default])).toEqual([
      ["a", "b", "B"],
      ["b", "b-2", "fresh"],
    ]);
  });

  test("the next key is one that no path has either, and a third is a third", async () => {
    const id = await space();
    await save(id, "one-2", variable("own"));
    await renamed(id, "one", "uno", variable("1"));
    await save(id, "one", { ...variable("2"), create: true });
    await deployed(id);
    await save(id, "one", { ...variable("2"), path: "dos" });
    await deployed(id);
    await save(id, "one", { ...variable("3"), create: true });
    await deployed(id);
    expect(await live(id)).toEqual([
      ["dos", "one-3"],
      ["one", "one-4"],
      ["one-2", "one-2"],
      ["uno", "one"],
    ]);
  });

  test("a path of the greatest length has a key that is not longer", async () => {
    const id = await space();
    const long = "a".repeat(255);
    await renamed(id, long, "short", variable("1"));
    await save(id, long, { ...variable("new"), create: true });
    await deployed(id);
    expect((await live(id))[0]).toEqual([long, `${"a".repeat(253)}-2`]);
  });

  test("a script has code of its own, and the renamed one keeps its own", async () => {
    const id = await space();
    const code = (n: number) => `export default async () => ({ n: ${n} });\n`;
    await renamed(id, "jobs/sync", "jobs/pull", script(code(1)));
    await save(id, "jobs/sync", { ...script(code(2)), create: true });
    await deployed(id);
    const bodies = (await rows(id)).map((row) => [row.path, (row.body as Any).entry]);
    expect(bodies).toEqual([
      ["jobs/pull", "ui_script_jobs_ssync"],
      ["jobs/sync", "ui_script_jobs_ssync_d2"],
    ]);
  });
});

describe("where else a path was taken for a key", () => {
  test("a resource written straight to the workspace at an old path is new", async () => {
    const id = await space();
    await renamed(id, "one", "uno", variable("1"));
    const answer = await alice.put(`${ws(id)}/resources/one`, {
      ...variable("new"),
      ownership: "ui",
      create: true,
    });
    expect(answer.status, JSON.stringify(answer.body)).toBe(201);
    expect(await live(id)).toEqual([
      ["one", "one-2"],
      ["uno", "one"],
    ]);
  });

  test("a resource of the repository that moved with its folder is kept in the bundle", async () => {
    const id = await space();
    await fromRepository(id, "inventory/limit");
    await alice.post(`${ws(id)}/drafts/batch`, { move: { from: "inventory", to: "stock" } });
    await deployed(id);
    await save(id, "inventory/limit", { ...variable("new"), create: true });
    await deployed(id);
    expect(await live(id)).toEqual([
      ["inventory/limit", "inventory/limit-2"],
      ["stock/limit", "inventory/limit"],
    ]);
  });

  test("promotion, and a clone, keep both apart", async () => {
    const target = await production();
    const id = await space(target);
    const promote = async () => {
      const answer = await alice.post(`${ws(id)}/promotions`, {});
      expect(answer.status, JSON.stringify(answer.body)).toBe(201);
    };
    await save(id, "one", variable("1"));
    await deployed(id);
    await promote();
    const first = await idOf(target, "one");
    await save(id, "one", { ...variable("1"), path: "uno" });
    await deployed(id);
    await save(id, "one", { ...variable("new"), create: true });
    await deployed(id);
    await promote();
    const both = [
      ["one", "one-2"],
      ["uno", "one"],
    ];
    expect(await live(target)).toEqual(both);
    expect(await idOf(target, "uno")).toBe(first);

    const asked = await alice.post(`${ws(id)}/clones`, { slug: "keys-copy", name: "Copy" });
    expect(asked.status, JSON.stringify(asked.body)).toBe(202);
    const cloned = async () =>
      (await alice.get(`/tenants/${tenant}/workspace-clones/${asked.body.id}`)).body;
    await expect.poll(async () => (await cloned()).status, { timeout: 20_000 }).toBe("succeeded");
    const copy = await t.db
      .selectFrom("workspace")
      .select("id")
      .where("slug", "=", "keys-copy")
      .executeTakeFirstOrThrow();
    expect(await live(copy.id)).toEqual(both);
  });

  test("a resource production still has at another path is not replaced by a new one of its key", async () => {
    const target = await production();
    const id = await space(target);
    const promote = async () => await alice.post(`${ws(id)}/promotions`, {});
    await renamed(id, "one", "uno", table("name"));
    expect((await promote()).status).toBe(201);
    await alice.post(`${ws(target)}/rows/uno`, { name: "Ada" });
    await save(id, "uno", { ...table("name"), deleted: true });
    await deployed(id);
    await save(id, "one", { ...table("email"), create: true });
    await deployed(id);
    // It is a delete and a create there too, so the deploy asks, and does not rename it.
    const asked = await promote();
    expect([asked.status, asked.body.code]).toEqual([409, "rename_suspected"]);
    expect(await live(target)).toEqual([["uno", "one"]]);
  });
});

describe("a draft whose key is the path of what a repository brings", () => {
  const listed = async (id: string) =>
    (await alice.get(`${ws(id)}/drafts`)).body.items.map((item: Any) => [
      item.path,
      item.key,
      item.change,
      item.renamedFrom,
    ]);

  test("is not taken for a rename of it", async () => {
    const id = await space();
    await renamed(id, "one", "uno", variable("first"));
    const { revision } = await save(id, "one", variable("new"));
    await save(id, "one", { ...variable("newer"), revision });
    expect((await drafts(id)).map((row) => row.key)).toEqual(["one-2"]);
    await fromRepository(id, "one-2");
    expect(await listed(id)).toEqual([["one", "one-3", "create", undefined]]);
    // Its history is still its own.
    const history = await alice.get(`${ws(id)}/draft-history/one`);
    expect(history.body.items.map((item: Any) => item.body.default)).toEqual(["new"]);
    await deployed(id);
    expect((await rows(id)).map((row) => [row.path, row.key, (row.body as Any).default])).toEqual([
      ["one", "one-3", "newer"],
      ["one-2", "one-2", "1"],
      ["uno", "one", "first"],
    ]);
  });

  test("nor when it was renamed before it was ever deployed", async () => {
    const id = await space();
    await savedThenRenamed(id, "a", "b", variable("mine"));
    await fromRepository(id, "a");
    expect(await listed(id)).toEqual([["b", "b", "create", undefined]]);
    await deployed(id);
    expect(await live(id)).toEqual([
      ["a", "a"],
      ["b", "b"],
    ]);
  });

  test("a page says its new key, and a script's code is named by it", async () => {
    const id = await space();
    await renamed(id, "one", "uno", page("---\ntitle: One\n---\n\nOne.\n"));
    await renamed(id, "two", "dos", script("export default async () => 1;"));
    await save(id, "one", page("---\ntitle: New\n---\n\nNew.\n"));
    await save(id, "two", script("export default async () => 2;"));
    await fromRepository(id, "one-2");
    await fromRepository(id, "two-2");
    const [first, second] = await drafts(id);
    expect([first?.key, second?.key]).toEqual(["one-3", "two-3"]);
    expect((first as Any).body.source).toContain("key: one-3");
    expect((second as Any).body.entry).toBe("ui_script_two_d3");
    await deployed(id);
    expect(await live(id)).toContainEqual(["one", "one-3"]);
    expect(await live(id)).toContainEqual(["two", "two-3"]);
  });

  test("a draft that gets another key does not get that of a deleted draft", async () => {
    const id = await space();
    await savedThenRenamed(id, "b", "c", variable("deleted"));
    expect((await alice.delete(`${ws(id)}/drafts/c`)).status).toBe(204);
    const kept = await t.db
      .selectFrom("resource_draft_history")
      .select("id")
      .where("workspace_id", "=", id)
      .where("path", "=", "c")
      .executeTakeFirstOrThrow();
    await savedThenRenamed(id, "a", "b", variable("kept"));
    await fromRepository(id, "a");
    const answer = await alice.post(`${ws(id)}/draft-history/${kept.id}/restore`, {});
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    expect((await drafts(id)).map((row) => [row.path, (row.body as Any).default])).toEqual([
      ["b", "kept"],
      ["c", "deleted"],
    ]);
  });

  /** What an editor sends (`putDraft`, `kit/draftApi.ts`): the path, the revision it saw, the body. */
  const editorSaves = (id: string, path: string, revision: number, body: object) =>
    alice.put(`${ws(id)}/drafts/${path}`, { ...body, revision });

  test("an editor that was open saves the same draft, and renames it", async () => {
    const id = await space();
    const code = (text: string) => script(`export default async () => ${text};`);
    const text = (words: string) => page(`---\ntitle: New\n---\n\n${words}\n`);
    await renamed(id, "one", "uno", text("One."));
    await renamed(id, "two", "dos", code("1"));
    await renamed(id, "six", "seis", variable("first"));
    const open: Record<string, Any> = {};
    for (const [path, body] of [
      ["one", text("New.")],
      ["two", code("2")],
      ["six", variable("new")],
    ] as const) {
      await save(id, path, body);
      open[path] = (await alice.get(`${ws(id)}/drafts/${path}`)).body;
    }
    // Each deploy takes away what the one before it brought, so `one-2` is gone again.
    for (const path of ["one-2", "two-2", "six-2"]) await fromRepository(id, path);

    for (const [path, now] of Object.entries(open)) {
      // The body as the editor read it: a page still says its old key, a script its old name.
      const seen = { kind: now.kind, schemaVersion: now.schemaVersion, body: now.body };
      const first = await editorSaves(id, path, now.revision, seen);
      expect(first.status, JSON.stringify(first.body)).toBe(200);
      expect([first.body.path, first.body.key]).toEqual([path, `${path}-3`]);
      const second = await editorSaves(id, path, first.body.revision, {
        ...seen,
        path: `new/${path}`,
      });
      expect(second.status, JSON.stringify(second.body)).toBe(200);
      // One that still has the first revision is told, and changes nothing.
      const late = await editorSaves(id, path, now.revision, seen);
      expect([late.status, late.body.code]).toEqual([409, "draft_changed"]);
    }
    expect(await listed(id)).toEqual([
      ["new/one", "one-3", "create", undefined],
      ["new/six", "six-3", "create", undefined],
      ["new/two", "two-3", "create", undefined],
    ]);
    const [first, , third] = await drafts(id);
    expect((first as Any).body.source).toContain("key: one-3");
    expect((third as Any).body.entry).toBe("ui_script_two_d3");
  });

  test("a save that waits for the change of the key is of the same draft", async () => {
    const id = await space();
    await renamed(id, "one", "uno", variable("first"));
    const { revision } = await save(id, "one", variable("new"));
    let saving: Promise<Any> | undefined;
    await t.db.transaction().execute(async (trx) => {
      await keepDraftsApart(trx, id, ["one-2"]);
      saving = editorSaves(id, "one", revision, variable("newer"));
      await expect
        .poll(
          async () =>
            (
              await sql<{ n: number }>`select count(*)::int as n from pg_stat_activity
                where datname = current_database() and wait_event_type = 'Lock'`.execute(t.db)
            ).rows[0]?.n,
          { timeout: 10_000 },
        )
        .toBe(1);
    });
    const answer = await saving;
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    const [draft, ...others] = await drafts(id);
    expect([others, draft?.path, draft?.key, (draft as Any).body.default]).toEqual([
      [],
      "one",
      answer.body.key,
      "newer",
    ]);
    const history = await alice.get(`${ws(id)}/draft-history/one`);
    expect(history.body.items.map((item: Any) => item.body.default)).toEqual(["new"]);
  });

  test("a rename of a resource that was gone and comes back is still that rename", async () => {
    const id = await space();
    await fromRepository(id, "x");
    await save(id, "x", { ...variable("1"), path: "y" });
    await fromRepository(id, "other");
    expect(await live(id)).toEqual([["other", "other"]]);
    await fromRepository(id, "x");
    expect((await drafts(id)).map((row) => [row.path, row.key])).toEqual([["y", "x"]]);
  });

  test("a numbered key is not one that a deleted resource had", async () => {
    const id = await space();
    await renamed(id, "one", "uno", variable("first"));
    await save(id, "one-2", variable("second"));
    await deployed(id);
    expect((await alice.delete(`${ws(id)}/resources/one-2`)).status).toBeLessThan(300);
    await save(id, "one", variable("new"));
    expect((await drafts(id)).map((row) => row.key)).toEqual(["one-3"]);
  });
});

describe("a page at the old path of a renamed page", () => {
  test("says its key in its file, so that it is read back as itself", async () => {
    const id = await space();
    await renamed(id, "guide/start", "guide/first", page("---\ntitle: First\n---\n\nOne.\n"));
    await save(id, "guide/start", { ...page("---\ntitle: Start\n---\n\nTwo.\n"), create: true });
    await deployed(id);
    expect((await rows(id)).map((row) => [row.path, row.key, (row.body as Any).source])).toEqual([
      ["guide/first", "guide/start", "---\ntitle: First\n---\n\nOne.\n"],
      ["guide/start", "guide/start-2", "---\ntitle: Start\nkey: guide/start-2\n---\n\nTwo.\n"],
    ]);
    // Saved again without the line, by an editor that had the page open, it still says it.
    await save(id, "guide/start", page("---\ntitle: Start\n---\n\nThree.\n"));
    expect((await drafts(id)).map((draft) => (draft.body as Any).source)).toEqual([
      "---\ntitle: Start\nkey: guide/start-2\n---\n\nThree.\n",
    ]);
  });

  test("an ordinary page and a renamed one are left as they were written", async () => {
    const id = await space();
    const source = "---\ntitle: First\n---\n\nOne.\n";
    await renamed(id, "a", "b", page(source));
    await save(id, "c", page(source));
    await deployed(id);
    expect((await rows(id)).map((row) => (row.body as Any).source)).toEqual([source, source]);
  });
});

describe("a deleted draft that is restored from its history (#1080)", () => {
  const restore = async (id: string, path: string) => {
    const kept = (await alice.get(`${ws(id)}/draft-history/${path}`)).body.items;
    return await alice.post(`${ws(id)}/draft-history/${kept[0].id}/restore`, {});
  };
  const restored = async (id: string, path: string) => {
    const answer = await restore(id, path);
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    return answer.body;
  };

  test("a rename is the rename again", async () => {
    const id = await space();
    await save(id, "one", variable("1"));
    await deployed(id);
    await save(id, "one", { ...variable("1"), path: "uno" });
    expect((await alice.delete(`${ws(id)}/drafts/uno`)).status).toBe(204);
    expect(await restored(id, "uno")).toMatchObject({ change: "rename", renamedFrom: "one" });
    await deployed(id);
    expect(await live(id)).toEqual([["uno", "one"]]);
  });

  test("a rename is refused, and nothing is changed, when its path is another's now", async () => {
    const id = await space();
    await save(id, "one", variable("1"));
    await deployed(id);
    await save(id, "one", { ...variable("1"), path: "uno" });
    await alice.delete(`${ws(id)}/drafts/uno`);
    await save(id, "uno", { ...variable("other"), create: true });
    const kept = await t.db
      .selectFrom("resource_draft_history")
      .select("id")
      .where("workspace_id", "=", id)
      .where("key", "=", "one")
      .executeTakeFirstOrThrow();
    const answer = await alice.post(`${ws(id)}/draft-history/${kept.id}/restore`, {});
    expect([answer.status, answer.body.code]).toEqual([409, "path_taken"]);
    expect((await drafts(id)).map((draft) => [draft.path, draft.key])).toEqual([["uno", "uno"]]);
  });

  test("the history of a resource is its own, wherever it was, and not of what had its path", async () => {
    const id = await space();
    await save(id, "one", variable("1"));
    await deployed(id);
    const renamed = await save(id, "one", { ...variable("2"), path: "uno" });
    await save(id, "uno", { ...variable("3"), revision: renamed.revision });
    await deployed(id);
    const made = await save(id, "one", { ...variable("new"), create: true });
    await save(id, "one", { ...variable("newer"), revision: made.revision });
    const listed = async (path: string) =>
      (await alice.get(`${ws(id)}/draft-history/${path}`)).body.items.map((item: Any) => [
        item.path,
        item.body.default,
      ]);
    expect(await listed("one")).toEqual([["one", "new"]]);
    expect(await listed("uno")).toEqual([["uno", "2"]]);
    // A rename that was deleted is found again from where the resource is.
    await save(id, "uno", { ...variable("3"), path: "eins" });
    expect((await alice.delete(`${ws(id)}/drafts/eins`)).status).toBe(204);
    expect(await listed("uno")).toEqual([
      ["eins", "3"],
      ["uno", "2"],
    ]);
  });

  test("a new draft, a deletion and an earlier save come back as they were", async () => {
    const id = await space();
    await save(id, "gone", variable("1"));
    await deployed(id);
    await save(id, "gone", { ...variable("1"), deleted: true });
    await alice.delete(`${ws(id)}/drafts/gone`);
    expect(await restored(id, "gone")).toMatchObject({ change: "delete" });
    const first = await save(id, "new", variable("first"));
    await save(id, "new", { ...variable("second"), revision: first.revision });
    expect(await restored(id, "new")).toMatchObject({ change: "create", key: "new" });
    expect((await drafts(id)).map((draft) => (draft.body as Any).default)).toEqual(["1", "first"]);
  });

  test("a resource of the repository that moved with its folder stays the repository's", async () => {
    const id = await space();
    await fromRepository(id, "inventory/limit");
    await alice.post(`${ws(id)}/drafts/batch`, { move: { from: "inventory", to: "stock" } });
    await alice.delete(`${ws(id)}/drafts/stock/limit`);
    expect(await restored(id, "stock/limit")).toMatchObject({
      change: "rename",
      keptInRepository: true,
    });
    await deployed(id);
    expect(await live(id)).toEqual([["stock/limit", "inventory/limit"]]);
  });
});

describe("two new resources made at the same moment (#1144)", () => {
  /** How many connections wait for a lock now. */
  const waiting = async () =>
    Number(
      (
        await sql<{ n: string }>`select count(*) as n from pg_stat_activity
          where datname = current_database() and wait_event_type = 'Lock'`.execute(t.db)
      ).rows[0]?.n,
    );
  const place = async (id: string): Promise<WorkspaceRef> => {
    const row = await t.db
      .selectFrom("workspace")
      .select(["tenant_id", "slug"])
      .where("id", "=", id)
      .executeTakeFirstOrThrow();
    return { id, tenantId: row.tenant_id, slug: row.slug };
  };
  const actor: Actor = { principal: { type: "system", id: null } };
  /** Writes a resource straight to the workspace, and holds the transaction open for `meanwhile`. */
  const written = async (id: string, path: string, meanwhile: () => Promise<void>) => {
    const workspace = await place(id);
    await mutate(t.db, actor, async (trx, audit) => {
      await putResource(t.kernel, trx, audit, workspace, {
        ...variable("straight"),
        path,
        ownership: "ui",
      });
      await meanwhile();
    });
  };
  /** Starts a request, and goes on once it is answered or waits for a lock. */
  const begun = async (request: Promise<Any>) => {
    let done = false;
    void request.then(() => {
      done = true;
    });
    await expect.poll(async () => done || (await waiting()) > 0, { timeout: 10_000 }).toBe(true);
  };

  test("a draft, while a resource is written straight to the workspace, gets another key", async () => {
    const id = await space();
    await renamed(id, "one", "uno", variable("first"));
    let draft: Promise<Any> | undefined;
    await written(id, "one-2", async () => {
      draft = alice.put(`${ws(id)}/drafts/one`, { ...variable("new"), create: true });
      await begun(draft);
    });
    const answer = await draft;
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    expect((await drafts(id)).map((row) => [row.path, row.key])).toEqual([["one", "one-3"]]);
    await deployed(id);
    expect(await live(id)).toEqual([
      ["one", "one-3"],
      ["one-2", "one-2"],
      ["uno", "one"],
    ]);
  });

  test("a resource written straight to the workspace, while a draft is saved, gets another key", async () => {
    const id = await space();
    await renamed(id, "one", "uno", variable("first"));
    const workspace = await place(id);
    let put: Promise<Any> | undefined;
    await mutate(t.db, actor, async (trx, audit) => {
      await saveDraft(t.kernel, trx, audit, workspace, actor.principal, {
        ...variable("new"),
        path: "one",
        create: true,
      });
      put = alice.put(`${ws(id)}/resources/one-2`, { ...variable("straight"), ownership: "ui" });
      await begun(put);
    });
    const answer = await put;
    expect(answer.status, JSON.stringify(answer.body)).toBeLessThan(300);
    expect((await drafts(id)).map((row) => row.key)).toEqual(["one-2"]);
    expect(await live(id)).toEqual([
      ["one-2", "one-2-2"],
      ["uno", "one"],
    ]);
  });

  test("a draft at the same path as the resource written meanwhile is of that resource", async () => {
    const id = await space();
    let draft: Promise<Any> | undefined;
    await written(id, "two", async () => {
      draft = alice.put(`${ws(id)}/drafts/two`, variable("new"));
      await begun(draft);
    });
    expect((await draft).status).toBe(200);
    expect((await drafts(id)).map((row) => [row.path, row.key])).toEqual([["two", "two"]]);
    expect(await live(id)).toEqual([["two", "two"]]);
  });

  test("the next save of a draft does not wait for a new key", async () => {
    const id = await space();
    const { revision } = await save(id, "mine", variable("1"));
    await written(id, "other", async () => {
      const answer = await alice.put(`${ws(id)}/drafts/mine`, { ...variable("2"), revision });
      expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    });
  }, 15_000);

  test("two batches that each change a draft and make one do not wait in a circle", async () => {
    const id = await space();
    const { revision } = await save(id, "mine", variable("1"));
    const change = { path: "mine", ...variable("2"), revision };
    const make = (path: string) => ({ path, ...variable("1"), create: true });
    const batch = (changes: object[]) => alice.post(`${ws(id)}/drafts/batch`, { changes });
    let answers: Promise<Any>[] = [];
    await t.db.transaction().execute(async (trx) => {
      await trx
        .selectFrom("resource_draft")
        .select("key")
        .where("workspace_id", "=", id)
        .forUpdate()
        .execute();
      // The first is where it changes the draft, before the second has made its own.
      const first = batch([change, make("a")]);
      await expect.poll(waiting, { timeout: 10_000 }).toBe(1);
      const second = batch([make("b"), change]);
      await expect.poll(waiting, { timeout: 10_000 }).toBe(2);
      answers = [first, second];
    });
    const said = (await Promise.all(answers)).map((one) => [one.status, one.body.code]);
    // The first changed the draft: the second is told so, and has made nothing.
    expect(said).toEqual([
      [200, undefined],
      [409, "draft_changed"],
    ]);
    expect((await drafts(id)).map((row) => row.path)).toEqual(["a", "mine"]);
  });
});
