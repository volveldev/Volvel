import { bundleDigest } from "@volvel/manifest";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { type Client, startTestApp, type TestApp } from "./testing.js";

/**
 * A table is changed as a script or a flow is: a draft, checked, and made real by a deploy (#272).
 */

const PASSWORD = "a-good-long-password";

let t: TestApp;
let tenant: string;
let alice: Client;
let made = 0;

const ws = (id: string) => `/tenants/${tenant}/workspaces/${id}`;

async function workspace(type: "dev" | "production" = "dev"): Promise<string> {
  made += 1;
  const created = await alice.post(`/tenants/${tenant}/workspaces`, {
    slug: `table-drafts-${made}`,
    name: `Table drafts ${made}`,
    type,
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  return created.body.id;
}

type Columns = Record<string, Record<string, unknown>>;
const draft = (id: string, path: string, body: Record<string, unknown>, extra = {}) =>
  alice.put(`${ws(id)}/drafts/${path}`, { kind: "table", schemaVersion: 1, body, ...extra });
const deployAll = (id: string, paths?: string[]) =>
  alice.post(`${ws(id)}/changes/deploy`, paths ? { paths } : {});
const preview = async (id: string, paths?: string[]) =>
  (await alice.get(`${ws(id)}/changes/preview${paths ? `?paths=${paths.join(",")}` : ""}`)).body;
const columnsOf = async (id: string, name: string) =>
  ((await alice.get(`${ws(id)}/tables/${name}`)).body.columns as { name: string; status: string }[])
    .filter((column) => column.status === "active")
    .map((column) => column.name)
    .sort();

/** A table made by a draft and deployed, with rows. */
async function inventory(id: string, columns: Columns = { item: { type: "text" } }) {
  const saved = await draft(id, "inventory", { columns }, { create: true });
  expect(saved.status, JSON.stringify(saved.body)).toBe(200);
  const done = await deployAll(id);
  expect(done.status, JSON.stringify(done.body)).toBe(201);
}

beforeAll(async () => {
  t = await startTestApp();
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

describe("a table's draft", () => {
  test("a new table is a draft until it is deployed, and is listed as one", async () => {
    const id = await workspace();
    const saved = await draft(
      id,
      "notes",
      { description: "Notes", columns: { title: { type: "text" } } },
      { create: true },
    );
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body.change).toBe("create");
    expect((await alice.get(`${ws(id)}/tables/notes`)).status).toBe(404);
    expect((await alice.get(`${ws(id)}/tables`)).body.items).toEqual([]);
    const listed = (await alice.get(`${ws(id)}/tables?drafts=true`)).body.items;
    expect(listed).toMatchObject([
      { name: "notes", status: "draft", draft: "new", columnCount: 1, description: "Notes" },
    ]);
    const read = (await alice.get(`${ws(id)}/drafts/notes`)).body;
    expect(read.about).toEqual(["A new table with the columns title."]);

    const done = await deployAll(id);
    expect(done.status, JSON.stringify(done.body)).toBe(201);
    expect(done.body.summary.data).toContain("Table notes created.");
    expect(await columnsOf(id, "notes")).toEqual(["title"]);
    expect((await alice.get(`${ws(id)}/drafts`)).body.items).toEqual([]);
  });

  test("a column added is not in the live table until deployed, and discarding leaves it as it was", async () => {
    const id = await workspace();
    await inventory(id);
    expect((await alice.post(`${ws(id)}/rows/inventory`, { item: "Kibble" })).status).toBe(201);

    const read = (await alice.get(`${ws(id)}/resources/inventory`)).body;
    const saved = await draft(id, "inventory", {
      ...read.body,
      columns: { ...read.body.columns, shelf: { type: "text" } },
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body.change).toBe("update");
    expect(await columnsOf(id, "inventory")).toEqual(["item"]);
    expect((await alice.get(`${ws(id)}/drafts/inventory`)).body.about).toEqual([
      "Adds the column shelf.",
    ]);
    const listed = (await alice.get(`${ws(id)}/tables`)).body.items;
    expect(listed).toMatchObject([{ name: "inventory", draft: "changed" }]);

    // Discarded: the live table is as it was.
    expect((await alice.delete(`${ws(id)}/drafts/inventory`)).status).toBe(204);
    expect(await columnsOf(id, "inventory")).toEqual(["item"]);

    // Saved again and deployed: the column is there, and the row with it.
    await draft(id, "inventory", {
      ...read.body,
      columns: { ...read.body.columns, shelf: { type: "text" } },
    });
    const seen = await preview(id, ["inventory"]);
    expect(seen.possible, JSON.stringify(seen)).toBe(true);
    expect(seen.summary.data).toContain("Table inventory: column shelf added.");
    expect(await columnsOf(id, "inventory")).toEqual(["item"]);
    const done = await deployAll(id, ["inventory"]);
    expect(done.status, JSON.stringify(done.body)).toBe(201);
    expect(await columnsOf(id, "inventory")).toEqual(["item", "shelf"]);
    expect((await alice.get(`${ws(id)}/rows/inventory`)).body.items).toHaveLength(1);
  });

  test("retiring a column that holds data is said in the preview, in plain words", async () => {
    const id = await workspace();
    await inventory(id, { item: { type: "text" }, note: { type: "text" } });
    await alice.post(`${ws(id)}/rows/inventory`, { item: "Kibble", note: "Top shelf" });
    await alice.post(`${ws(id)}/rows/inventory`, { item: "Leash" });
    await draft(id, "inventory", { columns: { item: { type: "text" } } });
    const seen = await preview(id);
    expect(seen.possible, JSON.stringify(seen)).toBe(true);
    expect(seen.summary.cautions).toEqual([
      {
        path: "inventory",
        message:
          "The column note of inventory holds a value in 1 row. Retired, it is hidden from every row and app; the values are kept, and come back if the column is brought back.",
      },
    ]);
    // An empty column says nothing.
    await alice.delete(`${ws(id)}/drafts/inventory`);
    await draft(id, "inventory", {
      columns: { item: { type: "text" }, note: { type: "text" }, spare: { type: "text" } },
    });
    expect((await deployAll(id)).status).toBe(201);
    await draft(id, "inventory", {
      columns: { item: { type: "text" }, note: { type: "text" } },
    });
    expect((await preview(id)).summary.cautions).toEqual([]);
  });

  test("a type that would risk its data is refused by the preview, and the live table is untouched", async () => {
    const id = await workspace();
    await inventory(id, { item: { type: "text" }, count: { type: "integer" } });
    await draft(id, "inventory", {
      columns: { item: { type: "text" }, count: { type: "boolean" } },
    });
    const seen = await preview(id);
    expect(seen.possible).toBe(false);
    expect(seen.refusal.errors[0].message).toMatch(/cannot become a boolean column/);
    expect((await deployAll(id)).status).toBe(400);
    expect(await columnsOf(id, "inventory")).toEqual(["count", "item"]);
  });

  test("a definition that is not valid is refused when it is saved", async () => {
    const id = await workspace();
    const saved = await draft(
      id,
      "notes",
      { columns: { title: { type: "text" } }, display: "nothing" },
      { create: true },
    );
    expect(saved.status).toBe(400);
    expect((await alice.get(`${ws(id)}/drafts`)).body.items).toEqual([]);
  });

  test("references and row rules are checked when the draft is deployed", async () => {
    const id = await workspace();
    await draft(
      id,
      "visits",
      { columns: { pet: { type: "reference", references: "pets" } } },
      { create: true },
    );
    const alone = await preview(id);
    expect(alone.possible).toBe(false);
    // With the table it points to, the two deploy together.
    await draft(
      id,
      "pets",
      { columns: { name: { type: "text" }, owner: { type: "text" } } },
      { create: true },
    );
    expect((await deployAll(id)).status).toBe(201);

    // A rule that reads a column through the reference holds that column in place.
    await draft(id, "visits", {
      columns: { pet: { type: "reference", references: "pets" } },
      policy: {
        type: "rules",
        rules: [{ allow: "read", when: { column: "pet.owner", in: "groups" } }],
      },
    });
    const ruled = await deployAll(id);
    expect(ruled.status, JSON.stringify(ruled.body)).toBe(201);
    await draft(id, "pets", { columns: { name: { type: "text" } } });
    const seen = await preview(id);
    expect(seen.possible).toBe(false);
    expect(JSON.stringify(seen.refusal.errors)).toMatch(/owner/);
    expect(await columnsOf(id, "pets")).toEqual(["name", "owner"]);
  });

  test("a table made before drafts, written straight, is retired by a draft that removes it", async () => {
    const id = await workspace();
    const put = await alice.put(`${ws(id)}/resources/legacy`, {
      kind: "table",
      schemaVersion: 1,
      ownership: "ui",
      body: { columns: { title: { type: "text" } } },
    });
    expect(put.status, JSON.stringify(put.body)).toBe(201);
    await alice.post(`${ws(id)}/rows/legacy`, { title: "Kept" });
    const removing = await draft(id, "legacy", { columns: {} }, { deleted: true });
    expect(removing.status, JSON.stringify(removing.body)).toBe(200);
    expect((await alice.get(`${ws(id)}/tables`)).body.items).toMatchObject([
      { name: "legacy", draft: "removed" },
    ]);
    const seen = await preview(id);
    expect(seen.possible, JSON.stringify(seen)).toBe(true);
    expect(seen.summary.deleted).toBe(1);
    expect(seen.summary.cautions[0].message).toMatch(/retired with its 1 row/);
    const done = await deployAll(id);
    expect(done.status, JSON.stringify(done.body)).toBe(201);
    expect((await alice.get(`${ws(id)}/tables/legacy`)).body.status).toBe("retired");
  });

  test("a draft's earlier versions are kept, and one can be brought back", async () => {
    const id = await workspace();
    await inventory(id);
    const first = await draft(id, "inventory", {
      columns: { item: { type: "text" }, shelf: { type: "text" } },
    });
    await draft(
      id,
      "inventory",
      { columns: { item: { type: "text" }, bin: { type: "text" } } },
      { revision: first.body.revision },
    );
    const history = (await alice.get(`${ws(id)}/draft-history/inventory`)).body.items;
    // The one this save replaced, and before it the one that was deployed.
    expect(history.map((one: { revision: number }) => one.revision)).toEqual([
      first.body.revision,
      1,
    ]);
    const back = await alice.post(`${ws(id)}/draft-history/${history[0].id}/restore`, {});
    expect(back.status, JSON.stringify(back.body)).toBe(200);
    expect((await alice.get(`${ws(id)}/drafts/inventory`)).body.body.columns).toHaveProperty(
      "shelf",
    );
  });

  test("a production workspace takes no drafts of a table", async () => {
    const id = await workspace("production");
    const saved = await draft(
      id,
      "notes",
      { columns: { title: { type: "text" } } },
      { create: true },
    );
    expect(saved.status).toBe(409);
    expect(saved.body.code).toBe("production_workspace");
  });

  test("a table from the repository is taken over by a draft, as a script is", async () => {
    const id = await workspace();
    const unsigned = {
      formatVersion: 4 as const,
      sdkVersion: "0.5.0",
      core: { min: "0.0.0", below: "99.0.0" },
      manifests: [
        {
          kind: "table",
          schemaVersion: 1,
          path: "notes",
          ownership: "code" as const,
          body: { columns: { title: { type: "text" } } },
        },
      ],
      code: "",
      assets: [],
    };
    const uploaded = await alice.post(`${ws(id)}/bundles`, {
      ...unsigned,
      digest: bundleDigest(unsigned),
    });
    expect(uploaded.status, JSON.stringify(uploaded.body)).toBeLessThan(300);
    expect((await alice.post(`${ws(id)}/deployments`, { bundleId: uploaded.body.id })).status).toBe(
      201,
    );
    const saved = await draft(id, "notes", {
      columns: { title: { type: "text" }, body: { type: "text" } },
    });
    expect(saved.body.change).toBe("take_over");
    expect((await alice.get(`${ws(id)}/tables/notes`)).body.managedIn).toBe("code");
    const done = await deployAll(id);
    expect(done.status, JSON.stringify(done.body)).toBe(201);
    const after = (await alice.get(`${ws(id)}/tables/notes`)).body;
    expect(after.managedIn).toBe("ui");
    expect(await columnsOf(id, "notes")).toEqual(["body", "title"]);
  });
  test("tables written straight, before drafts, are carried by the next deploy: one may refer to another, and a later write is kept", async () => {
    const id = await workspace();
    const put = (path: string, columns: Columns) =>
      alice.put(`${ws(id)}/resources/${path}`, {
        kind: "table",
        schemaVersion: 1,
        ownership: "ui",
        body: { columns },
      });
    expect((await put("devices", { name: { type: "text" } })).status).toBe(201);
    expect(
      (await put("loans", { device: { type: "reference", references: "devices" } })).status,
    ).toBe(201);
    await draft(id, "loans", {
      columns: {
        device: { type: "reference", references: "devices" },
        status: { type: "text" },
      },
    });
    const done = await deployAll(id);
    expect(done.status, JSON.stringify(done.body)).toBe(201);
    expect(await columnsOf(id, "loans")).toEqual(["device", "status"]);

    // Written straight again, then another draft deployed: the write is not taken back.
    expect(
      (await put("devices", { name: { type: "text" }, serial: { type: "text" } })).status,
    ).toBe(200);
    await draft(id, "notes", { columns: { title: { type: "text" } } }, { create: true });
    expect((await deployAll(id)).status).toBe(201);
    expect(await columnsOf(id, "devices")).toEqual(["name", "serial"]);
  });
});
