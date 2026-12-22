import { type BundleManifest, bundleDigest } from "@volvel/manifest";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { type Client, CORE_VERSION, startTestApp, type TestApp } from "./testing.js";

/**
 * A deploy removes the drafts it made true, and no others: one that only changes a title (#1084),
 * and one that deletes a resource no bundle has (#1075), stay until they are deployed.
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
    slug: `left-${made}`,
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

const save = async (id: string, path: string, body: Record<string, unknown>) => {
  const answer = await alice.put(`${ws(id)}/drafts/${path}`, body);
  expect(answer.status, JSON.stringify(answer.body)).toBe(200);
  return answer.body;
};
const deploy = (id: string, paths?: string[]) =>
  alice.post(`${ws(id)}/changes/deploy`, paths ? { paths } : {});
const deployed = async (id: string, paths?: string[]) => {
  const answer = await deploy(id, paths);
  expect(answer.status, JSON.stringify(answer.body)).toBe(201);
  return answer.body;
};
const live = async (id: string) =>
  Object.fromEntries(
    (
      await t.db
        .selectFrom("resource")
        .select(["path", "body"])
        .where("workspace_id", "=", id)
        .where("path", "not like", "core/%")
        .orderBy("path")
        .execute()
    ).map((row) => [row.path, (row.body as Any).default]),
  );
const drafts = async (id: string) =>
  Object.fromEntries(
    (
      await t.db
        .selectFrom("resource_draft")
        .select(["path", "body"])
        .where("workspace_id", "=", id)
        .orderBy("path")
        .execute()
    ).map((row) => [row.path, (row.body as Any).default]),
  );

const titleOf = async (id: string, path: string) =>
  (
    await t.db
      .selectFrom("resource")
      .select("title")
      .where("workspace_id", "=", id)
      .where("path", "=", path)
      .executeTakeFirstOrThrow()
  ).title;

/** Deploys files as the repository's build does. */
const fromFiles = async (
  id: string,
  manifests: Omit<BundleManifest, "ownership">[],
  settleDrafts?: { path: string; revision: number }[],
) => {
  const unsigned = {
    formatVersion: 4 as const,
    sdkVersion: "0.5.0",
    core: { min: "0.0.0", below: "99.0.0" },
    manifests: manifests.map((one) => ({ ...one, ownership: "ui" as const })),
    code: "",
    assets: [],
  };
  const bundle = await alice.post(`${ws(id)}/bundles`, {
    ...unsigned,
    digest: bundleDigest(unsigned),
  });
  expect(bundle.status, JSON.stringify(bundle.body)).toBeLessThan(300);
  const answer = await alice.post(`${ws(id)}/deployments`, {
    bundleId: bundle.body.id,
    force: true,
    ...(settleDrafts ? { settleDrafts } : {}),
  });
  expect(answer.status, JSON.stringify(answer.body)).toBe(201);
};

describe("a deploy of another draft", () => {
  test("keeps a draft that only gives a title, changes it or takes it away", async () => {
    const id = await space();
    const all = ["gives", "changes", "takes", "two"];
    for (const path of all)
      await save(id, path, {
        ...variable("1"),
        ...(path === "changes" || path === "takes" ? { title: "Was" } : {}),
      });
    await deployed(id);
    await save(id, "gives", { ...variable("1"), title: "New" });
    await save(id, "changes", { ...variable("1"), title: "Is" });
    await save(id, "takes", { ...variable("1"), title: null });
    await save(id, "two", variable("2"));
    await deployed(id, ["two"]);
    expect(Object.keys(await drafts(id))).toEqual(["changes", "gives", "takes"]);
    await deployed(id);
    expect(await drafts(id)).toEqual({});
    expect([
      await titleOf(id, "gives"),
      await titleOf(id, "changes"),
      await titleOf(id, "takes"),
    ]).toEqual(["New", "Is", null]);
  });

  test("removes a draft that says what is deployed, with its title or without one", async () => {
    const id = await space();
    for (const path of ["same", "silent"]) await save(id, path, { ...variable("1"), title: "T" });
    await save(id, "two", variable("1"));
    await deployed(id);
    await save(id, "same", { ...variable("1"), title: "T" });
    await save(id, "silent", variable("1"));
    await save(id, "two", variable("2"));
    await deployed(id, ["two"]);
    expect(await drafts(id)).toEqual({});
    expect(await titleOf(id, "silent")).toBe("T");
  });

  test("removes a page's draft and a renamed resource's draft that say what is deployed", async () => {
    const id = await space();
    const page = {
      kind: "doc",
      schemaVersion: 1,
      title: "Start",
      body: { source: "---\ntitle: Start\n---\n\nHere.\n" },
    };
    await save(id, "start", page);
    await save(id, "uno", { ...variable("1"), title: "T" });
    await save(id, "two", variable("1"));
    await deployed(id);
    // Renamed since, so that its file says its key.
    await save(id, "uno", { ...variable("1"), path: "one" });
    await deployed(id);
    await save(id, "start", page);
    await save(id, "one", variable("1"));
    await save(id, "two", variable("2"));
    await deployed(id, ["two"]);
    expect(await drafts(id)).toEqual({});
  });

  test("keeps the draft of a rename when the files bring a new resource at its new path", async () => {
    const id = await space();
    await fromFiles(id, [{ path: "old", ...variable("1") }]);
    await save(id, "old", { ...variable("1"), path: "neu" });
    await fromFiles(id, [
      { path: "old", ...variable("1") },
      { path: "neu", ...variable("1") },
    ]);
    expect(Object.keys(await live(id))).toEqual(["neu", "old"]);
    expect(Object.keys(await drafts(id))).toEqual(["neu"]);
  });

  test("removes the draft of a renamed page that the files make true without saying its key", async () => {
    const id = await space();
    const page = (text: string) => ({
      kind: "doc",
      schemaVersion: 1,
      body: { source: `---\ntitle: Start\n---\n\n${text}\n` },
    });
    await save(id, "old", page("One."));
    await deployed(id);
    await save(id, "old", { ...page("One."), path: "neu" });
    await deployed(id);
    await save(id, "neu", page("Two."));
    await fromFiles(id, [{ path: "neu", ...page("Two.") }]);
    expect(await drafts(id)).toEqual({});
    const now = await t.db
      .selectFrom("resource")
      .select(["path", "key"])
      .where("workspace_id", "=", id)
      .execute();
    expect(now).toEqual([{ path: "neu", key: "old" }]);
  });

  test("keeps a draft that deletes a resource written straight to the workspace", async () => {
    const id = await space();
    await save(id, "two", variable("1"));
    await deployed(id);
    const put = await alice.put(`${ws(id)}/resources/one`, { ...variable("1"), ownership: "ui" });
    expect(put.status, JSON.stringify(put.body)).toBeLessThan(300);
    await save(id, "one", { ...variable("1"), deleted: true });
    await save(id, "two", variable("2"));
    await deployed(id, ["two"]);
    expect(Object.keys(await live(id))).toEqual(["one", "two"]);
    expect(Object.keys(await drafts(id))).toEqual(["one"]);
    // Deployed itself, it deletes the resource, and is done.
    await deployed(id);
    expect([Object.keys(await live(id)), await drafts(id)]).toEqual([["two"], {}]);
  });
});

describe("a deploy of files that says which drafts it carries, by path and revision", () => {
  const history = async (id: string, path: string) =>
    (await alice.get(`${ws(id)}/draft-history/${path}`)).body.items.map((one: Any) => [
      one.revision,
      one.body.default,
    ]);

  test("removes the draft that was pulled, and keeps it in its history", async () => {
    const id = await space();
    await fromFiles(id, [{ path: "a", ...variable("1") }]);
    const pulled = await save(id, "a", variable("2"));
    await fromFiles(
      id,
      [{ path: "a", ...variable("2, and more") }],
      [{ path: "a", revision: pulled.revision }],
    );
    expect(await drafts(id)).toEqual({});
    expect(await history(id, "a")).toEqual([[pulled.revision, "2"]]);
  });

  const since: [string, (id: string) => Promise<unknown>][] = [
    ["deleted", (id) => alice.delete(`${ws(id)}/drafts/a`)],
    ["deployed", (id) => deployed(id)],
  ];
  for (const [what, end] of since) {
    test(`keeps another draft at the path, made after the pulled one was ${what}`, async () => {
      const id = await space();
      await fromFiles(id, [{ path: "a", ...variable("1") }]);
      const pulled = await save(id, "a", variable("2"));
      await end(id);
      await save(id, "a", variable("another person's"));
      await fromFiles(
        id,
        [{ path: "a", ...variable("2") }],
        [{ path: "a", revision: pulled.revision }],
      );
      expect(await drafts(id)).toEqual({ a: "another person's" });
    });
  }

  test("keeps a new resource's draft at a path that the pulled one was renamed away from", async () => {
    const id = await space();
    await save(id, "a", variable("1"));
    await deployed(id);
    // Its key is not the path it has: only its alias says later that it was at `b`.
    await save(id, "a", { ...variable("1"), path: "b" });
    await deployed(id);
    const pulled = await save(id, "b", variable("2"));
    await save(id, "b", { ...variable("2"), path: "c", revision: pulled.revision });
    await deployed(id);
    const other = await save(id, "b", { ...variable("another person's"), create: true });
    expect(other.revision).toBeGreaterThan(pulled.revision);
    await fromFiles(
      id,
      [{ path: "c", key: "a", ...variable("2") }],
      [{ path: "b", revision: pulled.revision }],
    );
    expect(await drafts(id)).toEqual({ b: "another person's" });
  });

  test("keeps a draft that was renamed to the path of the pulled one", async () => {
    const id = await space();
    await save(id, "x", variable("x"));
    await deployed(id);
    const pulled = await save(id, "a", variable("1"));
    await save(id, "a", { ...variable("2"), revision: pulled.revision });
    await alice.delete(`${ws(id)}/drafts/a`);
    const first = await save(id, "x", variable("y"));
    const moved = await save(id, "x", { ...variable("y"), path: "a", revision: first.revision });
    expect(moved.revision).toBeGreaterThan(pulled.revision + 1);
  });
});

test("a history keeps the newest thirty, also of drafts that were deployed", async () => {
  const id = await space();
  for (let n = 1; n <= 32; n += 1) {
    await save(id, "a", variable(`${n}`));
    await deployed(id);
  }
  const items = (await alice.get(`${ws(id)}/draft-history/a`)).body.items;
  expect(items.map((one: Any) => one.revision)).toEqual(
    Array.from({ length: 30 }, (_, n) => 32 - n),
  );
}, 60_000);
