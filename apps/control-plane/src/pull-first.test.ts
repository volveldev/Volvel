import { type Bundle, type BundleManifest, bundleDigest } from "@volvel/manifest";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { consoleChangeMessage } from "./kernel/execution/basis.js";
import { type Client, CORE_VERSION, startTestApp, type TestApp } from "./testing.js";

const PASSWORD = "a-good-long-password";

let t: TestApp;
let tenant: string;
let alice: Client;
/** Each test works in a workspace of its own: the basis is the workspace's. */
let made = 0;

const ws = (id: string) => `/tenants/${tenant}/workspaces/${id}`;
const variable = (path: string, value: string): BundleManifest => ({
  kind: "variable",
  schemaVersion: 1,
  path,
  ownership: "ui",
  body: { default: value },
});
/** A bundle as the CLI builds it from a repository whose resources are files. */
function bundleOf(manifests: BundleManifest[]): Bundle {
  const unsigned = {
    formatVersion: 4 as const,
    sdkVersion: "0.5.0",
    core: { min: "0.0.0", below: "99.0.0" },
    manifests,
    code: "",
    assets: [],
  };
  return { ...unsigned, digest: bundleDigest(unsigned) };
}
async function workspace(): Promise<string> {
  made += 1;
  const created = await alice.post(`/tenants/${tenant}/workspaces`, {
    slug: `pull-first-${made}`,
    name: `Pull first ${made}`,
    type: "dev",
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  return created.body.id;
}
/** What `volvel deploy` does: upload the bundle, then deploy it. */
async function deploy(
  id: string,
  manifests: BundleManifest[],
  extra: Record<string, unknown> = {},
) {
  const uploaded = await alice.post(`${ws(id)}/bundles`, bundleOf(manifests));
  expect(uploaded.status, JSON.stringify(uploaded.body)).toBeLessThan(300);
  return alice.post(`${ws(id)}/deployments`, { bundleId: uploaded.body.id, ...extra });
}
/** A change made in the console: saved as a draft and deployed. */
async function editInConsole(id: string, path: string, value: string) {
  const seen = await alice.get(`${ws(id)}/drafts/${path}`);
  const saved = await alice.put(`${ws(id)}/drafts/${path}`, {
    kind: "variable",
    schemaVersion: 1,
    body: { default: value },
    ...(seen.status === 200 ? { revision: seen.body.revision } : {}),
  });
  expect(saved.status, JSON.stringify(saved.body)).toBe(200);
  const done = await alice.post(`${ws(id)}/changes/deploy`, { paths: [path] });
  expect(done.status, JSON.stringify(done.body)).toBe(201);
}
const valueAt = async (id: string, path: string) =>
  ((await alice.get(`${ws(id)}/resources/${path}`)).body.body as { default: string }).default;
const basisOf = async (id: string, path: string) =>
  (
    await t.db
      .selectFrom("resource")
      .select("basis_hash")
      .where("workspace_id", "=", id)
      .where("path", "=", path)
      .executeTakeFirstOrThrow()
  ).basis_hash;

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
  const created = await t.admin.post(`/tenants/${tenant}/members`, {
    email: "alice@acme.example",
    name: "Alice",
    password: PASSWORD,
  });
  await t.admin.post(`/tenants/${tenant}/bindings`, {
    principalType: "member",
    principalId: created.body.id,
    roleId: roles.tenant_admin,
  });
  alice = await t.signIn("alice@acme.example", PASSWORD);
  await t.admin.delete(`/tenants/${tenant}/access-grants/${grant.body.id}`);
}, 60_000);

afterAll(async () => {
  await t?.stop();
});

describe("a deploy from the repository, after the console changed a file resource", () => {
  test("is refused, with each path, what happened to it, and what to do", async () => {
    const id = await workspace();
    expect((await deploy(id, [variable("limit", "5"), variable("tier", "a")])).status).toBe(201);
    expect(await basisOf(id, "limit")).toMatch(/^[0-9a-f]{64}$/);
    await editInConsole(id, "limit", "9");

    const refused = await deploy(id, [variable("limit", "6"), variable("tier", "a")]);
    expect(refused.status, JSON.stringify(refused.body)).toBe(409);
    expect(refused.body.code).toBe("console_changed");
    expect(refused.body.detail).toContain("Run `volvel pull`, review, commit, and deploy again.");
    expect(refused.body.errors).toEqual([
      { path: "limit", message: expect.stringContaining("changed in the console") },
    ]);
    // Nothing was replaced.
    expect(await valueAt(id, "limit")).toBe("9");
  });

  test("is refused when it would remove a resource made in the console since", async () => {
    const id = await workspace();
    expect((await deploy(id, [variable("limit", "5")])).status).toBe(201);
    await editInConsole(id, "extra", "1");

    const refused = await deploy(id, [variable("limit", "5")]);
    expect(refused.status, JSON.stringify(refused.body)).toBe(409);
    expect(refused.body.code).toBe("console_changed");
    expect(refused.body.errors).toEqual([
      { path: "extra", message: expect.stringContaining("made in the console") },
    ]);
    expect((await alice.get(`${ws(id)}/resources/extra`)).status).toBe(200);

    // A removal asked for by name is not a surprise.
    const allowed = await deploy(id, [variable("limit", "5")], { allowDelete: ["extra"] });
    expect(allowed.status, JSON.stringify(allowed.body)).toBe(201);
    expect((await alice.get(`${ws(id)}/resources/extra`)).status).toBe(404);
  });

  test("passes after a pull, which says what the console had", async () => {
    const id = await workspace();
    expect((await deploy(id, [variable("limit", "5")])).status).toBe(201);
    await editInConsole(id, "limit", "9");

    // `volvel pull` reads the files, and tells the server what it took.
    const pulled = (await alice.get(`${ws(id)}/resource-files?drafts=false`)).body as {
      basis: { path: string; hash: string }[];
    };
    expect(pulled.basis.map((one) => one.path)).toEqual(["limit"]);
    const told = await alice.post(`${ws(id)}/resource-basis`, { resources: pulled.basis });
    expect(told.status, JSON.stringify(told.body)).toBe(200);

    const deployed = await deploy(id, [variable("limit", "10")]);
    expect(deployed.status, JSON.stringify(deployed.body)).toBe(201);
    expect(await valueAt(id, "limit")).toBe("10");
  });

  test("passes with --force, and the audit log says it was forced", async () => {
    const id = await workspace();
    expect((await deploy(id, [variable("limit", "5")])).status).toBe(201);
    await editInConsole(id, "limit", "9");

    const forced = await deploy(id, [variable("limit", "6")], { force: true });
    expect(forced.status, JSON.stringify(forced.body)).toBe(201);
    expect(await valueAt(id, "limit")).toBe("6");
    const entries = (await alice.get(`/tenants/${tenant}/audit?limit=200`)).body.items as {
      action: string;
      workspaceId?: string;
      details: { paths?: { path: string }[] };
    }[];
    const entry = entries.find(
      (one) => one.action === "deployment.forced" && one.workspaceId === id,
    );
    expect(entry?.details.paths?.map((one) => one.path)).toEqual(["limit"]);
    // A forced deploy is the repository's: the next one is not refused.
    expect((await deploy(id, [variable("limit", "7")])).status).toBe(201);
  });

  test("is shown refused by the preview, and not forced by it unless asked", async () => {
    const id = await workspace();
    expect((await deploy(id, [variable("limit", "5")])).status).toBe(201);
    await editInConsole(id, "limit", "9");
    const uploaded = await alice.post(`${ws(id)}/bundles`, bundleOf([variable("limit", "6")]));
    const preview = await alice.get(`${ws(id)}/deployment-preview?bundleId=${uploaded.body.id}`);
    expect(preview.body.possible).toBe(false);
    expect(preview.body.refusal.code).toBe("console_changed");
    const forced = await alice.get(
      `${ws(id)}/deployment-preview?bundleId=${uploaded.body.id}&force=true`,
    );
    expect(forced.body.possible).toBe(true);
  });
});

describe("a workspace that never had a deploy from a repository", () => {
  test("is not held back: a console-only workspace, and the first deploy into one", async () => {
    const id = await workspace();
    await editInConsole(id, "limit", "1");
    await editInConsole(id, "limit", "2");
    expect(await basisOf(id, "limit")).toBeNull();
    // The first bundle from a repository replaces what the console made, as it always did.
    const first = await deploy(id, [variable("tier", "a")]);
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    expect(await basisOf(id, "tier")).not.toBeNull();
  });
});

/** A code-managed variable: one the repository's TypeScript defines. */
const inCode = (path: string, value: string): BundleManifest => ({
  ...variable(path, value),
  ownership: "code",
});
/** A resource deleted in the console: a draft of its deletion, deployed. */
async function deleteInConsole(id: string, path: string) {
  const { kind } = (await alice.get(`${ws(id)}/resources/${path}`)).body;
  const saved = await alice.put(`${ws(id)}/drafts/${path}`, {
    kind,
    schemaVersion: 1,
    body: {},
    deleted: true,
  });
  expect(saved.status, JSON.stringify(saved.body)).toBeLessThan(300);
  const done = await alice.post(`${ws(id)}/changes/deploy`, { paths: [path] });
  expect(done.status, JSON.stringify(done.body)).toBe(201);
}
const deletedIn = async (id: string) =>
  (
    await t.db
      .selectFrom("resource_deletion")
      .select("key")
      .where("workspace_id", "=", id)
      .orderBy("key")
      .execute()
  ).map((row) => row.key);
/** The bundle the workspace runs now. */
const running = async (id: string) =>
  (await alice.get(`${ws(id)}/deployments`)).body.items[0].bundleId as string;
/** What the console's "Roll back to this version" and `volvel rollback` do. */
const choose = (id: string, bundleId: string, extra: Record<string, unknown> = {}) =>
  alice.post(`${ws(id)}/deployments`, { bundleId, ...extra });
const markOf = async (id: string, path: string) =>
  (
    await t.db
      .selectFrom("resource")
      .select("meta")
      .where("workspace_id", "=", id)
      .where("path", "=", path)
      .executeTakeFirstOrThrow()
  ).meta;
/** A resource saved at another path in the console, and deployed. */
async function renameInConsole(id: string, from: string, to: string, value: string) {
  const saved = await alice.put(`${ws(id)}/drafts/${from}`, {
    kind: "variable",
    schemaVersion: 1,
    path: to,
    body: { default: value },
  });
  expect(saved.status, JSON.stringify(saved.body)).toBe(200);
  const done = await alice.post(`${ws(id)}/changes/deploy`, { paths: [to] });
  expect(done.status, JSON.stringify(done.body)).toBe(201);
}
const model = (sql: string): BundleManifest => ({
  kind: "model",
  schemaVersion: 1,
  path: "daily",
  ownership: "ui",
  body: { sql },
});

describe("a version chosen from the workspace's own", () => {
  test("rolled back and forward, what the console changed is still the console's (#1082)", async () => {
    const id = await workspace();
    expect((await deploy(id, [variable("limit", "5"), variable("tier", "a")])).status).toBe(201);
    const first = await running(id);
    const had = await basisOf(id, "limit");
    await editInConsole(id, "limit", "9");
    const second = await running(id);
    expect((await choose(id, first, { force: true })).status).toBe(201);
    expect((await choose(id, second)).status).toBe(201);
    expect(await valueAt(id, "limit")).toBe("9");
    expect(await basisOf(id, "limit")).toBe(had);
    const refused = await deploy(id, [variable("limit", "5"), variable("tier", "a")]);
    expect([refused.status, refused.body.code]).toEqual([409, "console_changed"]);
    // What the repository has of that version is not held back.
    expect(refused.body.errors.map((one: { path: string }) => one.path)).toEqual(["limit"]);
  });

  test("a later change of what was made in the console is asked about, by the preview too (#1190)", async () => {
    const id = await workspace();
    expect((await deploy(id, [inCode("fixed", "1"), variable("limit", "5")])).status).toBe(201);
    await editInConsole(id, "extra", "1");
    const second = await running(id);
    await editInConsole(id, "extra", "2");
    await editInConsole(id, "limit", "6");
    const last = await running(id);
    const asked = [
      { path: "extra", message: consoleChangeMessage("made_over") },
      { path: "limit", message: consoleChangeMessage("changed") },
    ];
    const preview = await alice.get(`${ws(id)}/deployment-preview?bundleId=${second}`);
    expect([preview.body.possible, preview.body.refusal?.errors]).toEqual([false, asked]);
    const refused = await choose(id, second);
    expect([refused.status, refused.body.code]).toEqual([409, "console_changed"]);
    expect(refused.body.errors).toEqual(asked);
    expect(await valueAt(id, "extra")).toBe("2");

    expect((await choose(id, second, { force: true })).status).toBe(201);
    expect(await valueAt(id, "extra")).toBe("1");
    // Forward again: nobody changed anything since, so nothing is asked.
    const forward = await alice.get(`${ws(id)}/deployment-preview?bundleId=${last}`);
    expect(forward.body.possible, JSON.stringify(forward.body.refusal)).toBe(true);
    expect((await choose(id, last)).status).toBe(201);
    expect(await valueAt(id, "extra")).toBe("2");
  });

  test("what the console deleted is asked about before it is made again (#1197)", async () => {
    const id = await workspace();
    const files = [variable("limit", "5"), variable("tier", "a")];
    expect((await deploy(id, files)).status).toBe(201);
    const first = await running(id);
    await deleteInConsole(id, "limit");
    const second = await running(id);
    const asked = [{ path: "limit", message: consoleChangeMessage("deleted") }];

    // The repository's deploy and its preview, and a rollback and its preview.
    const refused = await deploy(id, files);
    expect([refused.status, refused.body.code, refused.body.errors]).toEqual([
      409,
      "console_changed",
      asked,
    ]);
    expect(refused.body.detail).toContain("deleted resources that this deploy would make again");
    const preview = await alice.get(`${ws(id)}/deployment-preview?bundleId=${first}`);
    expect([preview.body.possible, preview.body.refusal?.errors]).toEqual([false, asked]);
    expect((await choose(id, first)).body.errors).toEqual(asked);
    expect((await alice.get(`${ws(id)}/resources/limit`)).status).toBe(404);

    // Forced, it is back, and nothing is left to ask about.
    expect((await choose(id, first, { force: true })).status).toBe(201);
    expect(await valueAt(id, "limit")).toBe("5");
    expect(await deletedIn(id)).toEqual([]);
    expect((await deploy(id, files)).status).toBe(201);

    // The version it was deleted in still says so when it is put back.
    expect((await choose(id, second)).status).toBe(201);
    expect(await deletedIn(id)).toEqual(["limit"]);
    expect((await deploy(id, files)).body.errors).toEqual(asked);

    // A repository without it agrees, so one that has it again later makes it.
    expect((await deploy(id, [variable("tier", "a")])).status).toBe(201);
    expect(await deletedIn(id)).toEqual([]);
    expect((await deploy(id, files)).status).toBe(201);
    expect(await valueAt(id, "limit")).toBe("5");
  });

  test("a deletion is one of what the repository had, by its key", async () => {
    const id = await workspace();
    const files = [variable("limit", "5"), variable("tier", "a"), variable("gone", "1")];
    expect((await deploy(id, files)).status).toBe(201);
    // Made in the console, and deleted there: the repository never had it.
    await editInConsole(id, "extra", "1");
    await deleteInConsole(id, "extra");
    expect(await deletedIn(id)).toEqual([]);
    // Moved in the console: it is not deleted.
    await renameInConsole(id, "limit", "limits/first", "5");
    expect(await deletedIn(id)).toEqual([]);
    // Deleted and made again in the console: it is changed, not deleted.
    await deleteInConsole(id, "gone");
    expect(await deletedIn(id)).toEqual(["gone"]);
    await editInConsole(id, "gone", "2");
    expect(await deletedIn(id)).toEqual([]);
    // Deleted through the API, after its move: known by its key.
    expect((await alice.delete(`${ws(id)}/resources/limits/first`)).status).toBe(204);
    expect(await deletedIn(id)).toEqual(["limit"]);
    // What the repository removes itself is not deleted here.
    expect(
      (await deploy(id, [variable("limit", "5"), variable("gone", "2")], { force: true })).status,
    ).toBe(201);
    expect(await deletedIn(id)).toEqual([]);
  });

  test("a clone knows what was deleted, and it goes with its workspace", async () => {
    const id = await workspace();
    const files = [variable("limit", "5"), variable("tier", "a")];
    expect((await deploy(id, files)).status).toBe(201);
    await deleteInConsole(id, "limit");
    const slug = `copy-${made}`;
    const asked = await alice.post(`${ws(id)}/clones`, { slug, name: "Copy" });
    expect(asked.status, JSON.stringify(asked.body)).toBe(202);
    await expect
      .poll(
        async () =>
          (await alice.get(`/tenants/${tenant}/workspace-clones/${asked.body.id}`)).body.status,
        { timeout: 20_000 },
      )
      .toBe("succeeded");
    const copy = asked.body.workspaceId as string;
    expect(await deletedIn(copy)).toEqual(["limit"]);
    expect((await deploy(copy, files)).body.code).toBe("console_changed");
    expect((await alice.delete(`${ws(copy)}?confirm=${slug}`)).status).toBeLessThan(300);
    expect(await deletedIn(copy)).toEqual([]);
  });

  test("a rollback that leaves what the console made as it is asks nothing", async () => {
    const id = await workspace();
    expect((await deploy(id, [variable("limit", "5")])).status).toBe(201);
    await editInConsole(id, "extra", "1");
    const second = await running(id);
    expect((await deploy(id, [variable("limit", "7"), variable("extra", "1")])).status).toBe(201);
    expect((await choose(id, second)).status).toBe(201);
    expect(await valueAt(id, "limit")).toBe("5");
  });

  test("rolled back to a version of the repository, the next deploy of the repository passes", async () => {
    const id = await workspace();
    expect((await deploy(id, [variable("limit", "1")])).status).toBe(201);
    const first = await running(id);
    expect((await deploy(id, [variable("limit", "2")])).status).toBe(201);
    expect((await choose(id, first)).status).toBe(201);
    expect((await deploy(id, [variable("limit", "3")])).status).toBe(201);
    expect(await valueAt(id, "limit")).toBe("3");
  });

  test("a model the console changed is not marked as kept in the repository", async () => {
    const id = await workspace();
    const one = "select 1 as n\n";
    expect((await deploy(id, [model(one), variable("limit", "1")])).status).toBe(201);
    const first = await running(id);
    await editInConsole(id, "limit", "2");
    const second = await running(id);
    const saved = await alice.put(`${ws(id)}/drafts/daily`, {
      kind: "model",
      schemaVersion: 1,
      body: { sql: "select 2 as n\n" },
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect((await alice.post(`${ws(id)}/changes/deploy`, {})).status).toBe(201);
    const third = await running(id);
    expect((await choose(id, first, { force: true })).status).toBe(201);
    expect((await markOf(id, "daily")).keptIn).toBe("repository");
    expect((await choose(id, third)).status).toBe(201);
    expect((await markOf(id, "daily")).keptIn).toBeUndefined();
    // The version between them has the repository's model, unchanged.
    expect((await choose(id, second, { force: true })).status).toBe(201);
    expect((await markOf(id, "daily")).keptIn).toBe("repository");
  });

  test("a takeover rolled back and forward is still refused, and still named as defined in code", async () => {
    const id = await workspace();
    expect((await deploy(id, [inCode("limit", "1"), inCode("tier", "a")])).status).toBe(201);
    const first = await running(id);
    await editInConsole(id, "limit", "9");
    const second = await running(id);
    expect((await choose(id, first, { force: true })).status).toBe(201);
    expect((await choose(id, second)).status).toBe(201);
    expect((await markOf(id, "limit")).inCode).toBeDefined();
    const refused = await deploy(id, [inCode("limit", "1"), inCode("tier", "b")]);
    expect([refused.status, refused.body.code]).toEqual([409, "console_changed"]);
  });

  test("a folder the console moved is still named as moved, rolled back and forward", async () => {
    const id = await workspace();
    expect((await deploy(id, [inCode("stock/limit", "1"), inCode("tier", "a")])).status).toBe(201);
    const first = await running(id);
    const moved = await alice.post(`${ws(id)}/drafts/batch`, {
      move: { from: "stock", to: "store" },
    });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect((await alice.post(`${ws(id)}/changes/deploy`, {})).status).toBe(201);
    const second = await running(id);
    expect((await choose(id, first, { allowMove: ["stock/limit"] })).status).toBe(201);
    expect((await markOf(id, "stock/limit")).moved).toBeUndefined();
    expect((await choose(id, second)).status).toBe(201);
    expect((await markOf(id, "store/limit")).moved).toMatchObject({ from: "stock/limit" });
    const refused = await deploy(id, [inCode("stock/limit", "2"), inCode("tier", "a")]);
    expect([refused.status, refused.body.code]).toEqual([409, "moved_back"]);
  });

  test("a rename the repository made is not taken for one of the console", async () => {
    const id = await workspace();
    expect((await deploy(id, [inCode("limit", "1")])).status).toBe(201);
    await editInConsole(id, "extra", "1");
    const before = await running(id);
    const renamed = { ...inCode("cap", "1"), key: "limit" };
    expect((await deploy(id, [renamed])).status).toBe(201);
    const after = await running(id);
    expect((await choose(id, before)).status).toBe(201);
    expect((await markOf(id, "limit")).moved).toBeUndefined();
    expect((await choose(id, after)).status).toBe(201);
    expect((await markOf(id, "cap")).moved).toBeUndefined();
    expect((await deploy(id, [{ ...renamed, body: { default: "2" } }])).status).toBe(201);
  });

  test("marks the workspace ahead of its branch, and a deploy of code alone does not (#1081)", async () => {
    const id = await workspace();
    await t.db
      .insertInto("workspace_git")
      .values({ workspace_id: id, tenant_id: tenant, branch: "main", state: "synced" })
      .execute();
    const state = async () => {
      const row = await t.db
        .selectFrom("workspace_git")
        .select("state")
        .where("workspace_id", "=", id)
        .executeTakeFirstOrThrow();
      await t.db
        .updateTable("workspace_git")
        .set({ state: "synced" })
        .where("workspace_id", "=", id)
        .execute();
      return row.state;
    };
    expect((await deploy(id, [variable("limit", "1"), inCode("tier", "a")])).status).toBe(201);
    const first = await running(id);
    expect(await state()).toBe("ahead");
    await editInConsole(id, "limit", "2");
    await state();
    expect((await choose(id, first, { force: true })).status).toBe(201);
    expect(await state()).toBe("ahead");
    expect((await deploy(id, [inCode("tier", "b")])).status).toBe(201);
    expect(await state()).toBe("synced");
  });

  test("a version made in the console that the repository then uploads is the repository's", async () => {
    const id = await workspace();
    expect((await deploy(id, [variable("limit", "1")])).status).toBe(201);
    await editInConsole(id, "limit", "2");
    // `volvel pull`, then a deploy whose bundle is the very one the workspace runs.
    const row = await t.db
      .selectFrom("bundle")
      .select("storage_key")
      .where("id", "=", await running(id))
      .executeTakeFirstOrThrow();
    const same = JSON.parse((await t.kernel.storage.get(row.storage_key)).toString("utf8"));
    const uploaded = await alice.post(`${ws(id)}/bundles`, same);
    expect(uploaded.body.id).toBe(await running(id));
    expect((await choose(id, uploaded.body.id)).status).toBe(201);
    expect((await deploy(id, [variable("limit", "3")])).status).toBe(201);
  });
});

describe("a repository that has only code, beside what the console made", () => {
  test("does not make the console's resources its own", async () => {
    const id = await workspace();
    expect((await deploy(id, [inCode("tier", "a"), variable("limit", "1")])).status).toBe(201);
    await editInConsole(id, "extra", "1");
    expect((await deploy(id, [inCode("tier", "b")])).status).toBe(201);
    expect(await basisOf(id, "extra")).toBeNull();
    // Its next deploy has files again, and none for what the console made.
    const refused = await deploy(id, [inCode("tier", "b"), variable("limit", "1")]);
    expect([refused.status, refused.body.code]).toEqual([409, "console_changed"]);
    expect(refused.body.errors.map((one: { path: string }) => one.path)).toEqual(["extra"]);
  });

  test("is refused when it defines what the console took over and renamed (#1083)", async () => {
    const id = await workspace();
    expect((await deploy(id, [inCode("limit", "1"), inCode("tier", "a")])).status).toBe(201);
    await editInConsole(id, "limit", "9");
    await renameInConsole(id, "limit", "cap", "9");
    const refused = await deploy(id, [inCode("limit", "1"), inCode("tier", "b")]);
    expect([refused.status, refused.body.code]).toEqual([409, "console_changed"]);
    expect(refused.body.errors.map((one: { path: string }) => one.path)).toEqual(["cap"]);
    expect(await valueAt(id, "tier")).toBe("a");
    // Forced, the code takes it back, as the same resource.
    const forced = await deploy(id, [inCode("limit", "1"), inCode("tier", "b")], { force: true });
    expect(forced.status, JSON.stringify(forced.body)).toBe(201);
    expect(await valueAt(id, "limit")).toBe("1");
    expect((await alice.get(`${ws(id)}/resources?kind=variable`)).body.items).toHaveLength(2);
  });

  test("is refused when it defines at its path what the console made", async () => {
    const id = await workspace();
    expect((await deploy(id, [variable("limit", "1")])).status).toBe(201);
    await editInConsole(id, "extra", "console");
    const refused = await deploy(id, [variable("limit", "1"), variable("extra", "file")]);
    expect([refused.status, refused.body.code]).toEqual([409, "console_changed"]);
    expect(refused.body.errors).toEqual([
      { path: "extra", message: expect.stringContaining("would replace it") },
    ]);
    expect(await valueAt(id, "extra")).toBe("console");
  });
});

describe("the write path", () => {
  test("every change was audited", () => {
    expect(t.unaudited).toEqual([]);
  });
});

describe("a binding in an uploaded bundle", () => {
  const binding = (role: string): BundleManifest => ({
    kind: "binding",
    schemaVersion: 1,
    path: "bindings/who",
    ownership: "ui",
    body: { principal: { type: "group", key: "tech-desk" }, role },
  });
  test("is refused when it names a role the tenant does not have, and passes for a built-in one", async () => {
    const id = await workspace();
    const unknown = await alice.post(`${ws(id)}/bundles`, bundleOf([binding("no_such_role")]));
    expect(unknown.status, JSON.stringify(unknown.body)).toBe(400);
    expect(JSON.stringify(unknown.body)).toContain("no_such_role");
    const known = await alice.post(`${ws(id)}/bundles`, bundleOf([binding("viewer")]));
    expect(known.status, JSON.stringify(known.body)).toBeLessThan(300);
  });
});
