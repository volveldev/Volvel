import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { newId } from "@volvel/db";
import { folderResourceOf, readFolderFile } from "@volvel/docs-engine";
import { parseResourceFiles } from "@volvel/manifest";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { type Client, startTestApp, type TestApp } from "./testing.js";

/**
 * A workspace's folder tree (#761, decision 0031): one tree across kinds, with each folder's
 * title from its `folder.yaml`, what is in it and under it, deployed and in drafts, and only what
 * the caller may read. Built on Fernhill's own files: `inventory/` holds a flow, an event, a
 * schedule, a variable and six scripts, and the handbook's pages share their folder with a script.
 */

const PASSWORD = "a-good-long-password";
const FERNHILL = fileURLToPath(new URL("../../../examples/fernhill/", import.meta.url));

let t: TestApp;
let tenant: string;
let roles: Record<string, string>;
let alice: Client;
let made = 0;

// biome-ignore lint/suspicious/noExplicitAny: answers are inspected freely
type Any = any;
const ws = (id: string) => `/tenants/${tenant}/workspaces/${id}`;

interface Row {
  kind: string;
  path: string;
  key?: string;
  title?: string | null;
  ownership?: "code" | "ui";
  body?: Record<string, unknown>;
  meta?: Record<string, unknown>;
}

async function workspace(): Promise<string> {
  made += 1;
  const created = await alice.post(`/tenants/${tenant}/workspaces`, {
    slug: `folders-${made}`,
    name: `Folders ${made}`,
    type: "dev",
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  return created.body.id;
}

/** Puts resources in the registry as a deploy leaves them. The tree reads only the registry. */
async function put(workspaceId: string, rows: Row[]): Promise<Record<string, string>> {
  const ids: Record<string, string> = {};
  for (let at = 0; at < rows.length; at += 500) {
    const values = rows.slice(at, at + 500).map((row) => {
      const id = newId();
      ids[row.path] = id;
      return {
        id,
        tenant_id: tenant,
        workspace_id: workspaceId,
        kind: row.kind,
        schema_version: 1,
        key: row.key ?? row.path,
        path: row.path,
        title: row.title ?? null,
        ownership: row.ownership ?? "ui",
        meta: JSON.stringify(row.meta ?? {}),
        version: 1,
        body: JSON.stringify(row.body ?? {}),
        updated_at: new Date(),
      };
    });
    await t.db
      .insertInto("resource")
      .values(values as never)
      .execute();
  }
  return ids;
}

/** Saves drafts as the console leaves them. */
async function draft(workspaceId: string, rows: (Row & { deleted?: boolean })[]) {
  await t.db
    .insertInto("resource_draft")
    .values(
      rows.map((row) => ({
        tenant_id: tenant,
        workspace_id: workspaceId,
        key: row.key ?? row.path,
        title: row.title ?? null,
        path: row.path,
        kind: row.kind,
        schema_version: 1,
        body: JSON.stringify(row.body ?? {}),
        deleted: row.deleted ?? false,
        updated_by_type: "member",
        updated_by_id: null,
      })) as never,
    )
    .execute();
}

/**
 * Fernhill's inventory: its YAML files, the six scripts its TypeScript defines, and the table beside
 * it. Its folder file is left out: the tests put `INVENTORY_FILE`, which says what it says, with
 * where it was deployed from.
 */
function fernhillInventory(): Row[] {
  const dir = join(FERNHILL, "platform/inventory");
  const files = readdirSync(dir)
    .filter((name) => name !== "folder.yaml")
    .map((name) => ({
      path: `inventory/${name}`,
      content: readFileSync(join(dir, name), "utf8"),
    }));
  files.push({
    path: "inventory.table.yaml",
    content: readFileSync(join(FERNHILL, "platform/inventory.table.yaml"), "utf8"),
  });
  const read = parseResourceFiles(files);
  expect(read.problems).toEqual([]);
  const scripts = [
    ...readFileSync(join(FERNHILL, "src/scripts.ts"), "utf8").matchAll(
      /path: "(inventory\/[^"]+)"/g,
    ),
  ].map((match) => match[1] as string);
  expect(new Set(scripts).size).toBe(6);
  return [
    ...read.manifests.map((manifest) => ({
      kind: manifest.kind,
      path: manifest.path,
      title: manifest.title ?? null,
      body: manifest.body as Record<string, unknown>,
    })),
    ...[...new Set(scripts)].map((path) => ({ kind: "script", path, ownership: "code" as const })),
  ];
}

/** The handbook's pages, at the paths their place under the docs root gives them. */
function fernhillHandbook(): Row[] {
  const root = join(FERNHILL, "platform/docs");
  const pages: Row[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const at = join(dir, entry.name);
      if (entry.isDirectory()) walk(at);
      else if (entry.name.endsWith(".md")) {
        pages.push({ kind: "doc", path: relative(root, at).slice(0, -".md".length) });
      } else if (entry.name === "folder.yaml") {
        // Each docs folder's file, as #762 moved its title and order out of its index.md.
        const info = readFolderFile(readFileSync(at, "utf8")) ?? {};
        const { title, body } = folderResourceOf(info);
        pages.push({
          kind: "folder",
          path: `${relative(root, dir)}/folder`,
          title: title ?? null,
          body,
        });
      }
    }
  };
  walk(join(root, "handbook"));
  return pages;
}

const INVENTORY_FILE: Row = {
  kind: "folder",
  path: "inventory/folder",
  title: "Inventory",
  body: {
    description: "Stock levels at each clinic, and the orders that refill them.",
    icon: "package",
    order: ["reorder", "low", "half-hourly"],
  },
  meta: { keptIn: "repository" },
};

test("Fernhill's inventory/folder.yaml says what INVENTORY_FILE says", () => {
  const read = parseResourceFiles([
    {
      path: "inventory/folder.yaml",
      content: readFileSync(join(FERNHILL, "platform/inventory/folder.yaml"), "utf8"),
    },
  ]);
  expect(read.problems).toEqual([]);
  const [file] = read.manifests;
  expect({ kind: file?.kind, path: file?.path, title: file?.title, body: file?.body }).toEqual({
    kind: INVENTORY_FILE.kind,
    path: INVENTORY_FILE.path,
    title: INVENTORY_FILE.title,
    body: INVENTORY_FILE.body,
  });
});

async function member(name: string, binding: Record<string, unknown>): Promise<Client> {
  const email = `${name}@folders.example`;
  // Alice, once she is in, as the operator's grant is gone by then.
  const by = alice ?? t.admin;
  const created = await by.post(`/tenants/${tenant}/members`, {
    email,
    name,
    password: PASSWORD,
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  if (Object.keys(binding).length > 0) {
    const bound = await by.post(`/tenants/${tenant}/bindings`, {
      principalType: "member",
      principalId: created.body.id,
      ...binding,
    });
    expect(bound.status, JSON.stringify(bound.body)).toBe(201);
  }
  return t.signIn(email, PASSWORD);
}

beforeAll(async () => {
  t = await startTestApp();
  roles = Object.fromEntries(
    (
      await t.db.selectFrom("role").select(["id", "name"]).where("builtin", "=", true).execute()
    ).map((role) => [role.name, role.id]),
  );
  tenant = (await t.admin.post("/tenants", { slug: "fernhill", name: "Fernhill" })).body.id;
  const grant = await t.admin.post(`/tenants/${tenant}/access-grants`, {
    reason: "Setup",
    roleId: roles.tenant_admin,
  });
  alice = await member("alice", { roleId: roles.tenant_admin });
  await t.admin.delete(`/tenants/${tenant}/access-grants/${grant.body.id}`);
}, 60_000);

afterAll(async () => {
  await t?.stop();
});

describe("the tree across kinds", () => {
  let id: string;
  beforeAll(async () => {
    id = await workspace();
    await put(id, [
      ...fernhillInventory(),
      INVENTORY_FILE,
      ...fernhillHandbook(),
      // A folder of pages and a folder of other kinds at one path are one folder.
      { kind: "script", path: "handbook/feedback" },
      { kind: "app", path: "handbook", body: { docs: "handbook" } },
      { kind: "script", path: "core/table-read", ownership: "code" },
    ]);
  });

  test("Fernhill's inventory is one folder, with its title, what its file says, and each kind counted", async () => {
    const answer = await alice.get(`${ws(id)}/folders`);
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    const inventory = answer.body.items.find((one: Any) => one.path === "inventory");
    expect(inventory).toEqual({
      path: "inventory",
      name: "inventory",
      parent: "",
      title: "Inventory",
      description: "Stock levels at each clinic, and the orders that refill them.",
      icon: "package",
      order: ["reorder", "low", "half-hourly"],
      key: "inventory/folder",
      keptIn: "repository",
      draft: false,
      kinds: {
        flow: { here: 1, total: 1, draftsHere: 0, draftsTotal: 0 },
        event: { here: 1, total: 1, draftsHere: 0, draftsTotal: 0 },
        schedule: { here: 1, total: 1, draftsHere: 0, draftsTotal: 0 },
        variable: { here: 1, total: 1, draftsHere: 0, draftsTotal: 0 },
        script: { here: 6, total: 6, draftsHere: 0, draftsTotal: 0 },
      },
    });
    // The table beside the folder is at the top, not in it; the platform's nodes are in no folder.
    expect(answer.body.top.kinds.table).toEqual({
      here: 1,
      total: 1,
      draftsHere: 0,
      draftsTotal: 0,
    });
    expect(answer.body.items.map((one: Any) => one.path)).toEqual([
      "handbook",
      "handbook/front-desk",
      "handbook/front-desk/checking-in",
      "inventory",
    ]);
  });

  test("one folder lists its items in its order, then by title and name", async () => {
    const answer = await alice.get(`${ws(id)}/folders/inventory`);
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    expect(answer.body.parents).toEqual([]);
    expect(answer.body.folders).toEqual([]);
    expect(answer.body.items.map((item: Any) => [item.kind, item.path, item.ownership])).toEqual([
      ["flow", "inventory/reorder", "ui"],
      ["event", "inventory/low", "ui"],
      ["schedule", "inventory/half-hourly", "ui"],
      ["variable", "inventory/approval-threshold", "ui"],
      ["script", "inventory/check", "code"],
      ["script", "inventory/place-order", "code"],
      ["script", "inventory/quote", "code"],
      ["script", "inventory/record-refused", "code"],
      ["script", "inventory/reorder-line", "code"],
      ["script", "inventory/use", "code"],
    ]);
    expect(answer.body.items[0]).toEqual({
      kind: "flow",
      path: "inventory/reorder",
      key: "inventory/reorder",
      title: null,
      ownership: "ui",
      draft: null,
    });
  });

  test("a folder of pages and a script at one path are one folder, and a kind keeps its folders and their parents", async () => {
    const all = await alice.get(`${ws(id)}/folders/handbook/front-desk`);
    expect(all.status, JSON.stringify(all.body)).toBe(200);
    expect(all.body.parents).toEqual([{ path: "handbook", title: "Fernhill handbook" }]);
    expect(all.body.folders.map((one: Any) => one.path)).toEqual([
      "handbook/front-desk/checking-in",
    ]);
    const handbook = (await alice.get(`${ws(id)}/folders/handbook`)).body;
    expect(handbook.kinds).toEqual({
      doc: { here: 1, total: 7, draftsHere: 0, draftsTotal: 0 },
      script: { here: 1, total: 1, draftsHere: 0, draftsTotal: 0 },
    });

    const scripts = (await alice.get(`${ws(id)}/folders?kind=script`)).body.items;
    expect(scripts.map((one: Any) => one.path)).toEqual(["handbook", "inventory"]);
    const pages = (await alice.get(`${ws(id)}/folders?kind=doc,flow`)).body.items;
    expect(pages.map((one: Any) => one.path)).toEqual([
      "handbook",
      "handbook/front-desk",
      "handbook/front-desk/checking-in",
      "inventory",
    ]);
    const onlyPages = (await alice.get(`${ws(id)}/folders/handbook?kind=doc`)).body.items;
    expect(onlyPages.map((one: Any) => one.path)).toEqual(["handbook/index"]);
    const none = await alice.get(`${ws(id)}/folders/inventory?kind=doc`);
    expect(none.status).toBe(404);
  });

  test("an unknown folder is a 404 that names it, and a path that is not one is refused", async () => {
    const missing = await alice.get(`${ws(id)}/folders/nowhere/at-all`);
    expect(missing.status).toBe(404);
    expect(missing.body.detail).toBe("The folder nowhere/at-all was not found.");
    // A resource's path is not a folder.
    expect((await alice.get(`${ws(id)}/folders/inventory/reorder`)).status).toBe(404);
    expect((await alice.get(`${ws(id)}/folders/Not%20a%20path`)).status).toBe(400);
  });

  test("the top of the workspace answers as a folder with no file: its folders, and what is in no folder", async () => {
    const top = await alice.get(`${ws(id)}/folders/`);
    expect(top.status, JSON.stringify(top.body)).toBe(200);
    expect([top.body.path, top.body.title, top.body.key, top.body.parents]).toEqual([
      "",
      null,
      null,
      [],
    ]);
    expect(top.body.folders.map((one: Any) => one.path)).toEqual(["handbook", "inventory"]);
    // The table and the app beside their folders are at the top; Volvel's own nodes are in no folder.
    expect(top.body.items.map((item: Any) => item.path).sort()).toEqual(
      top.body.items
        .map((item: Any) => item.path)
        .filter((path: string) => !path.includes("/"))
        .sort(),
    );
    expect(top.body.items.map((item: Any) => item.path)).toContain("inventory");
    expect(top.body.items.map((item: Any) => item.path)).not.toContain("core/table-read");
    expect(top.body.kinds.table.here).toBe(1);
  });

  test("deep lists what is under a folder at any depth, its own items first", async () => {
    const deep = await alice.get(`${ws(id)}/folders/handbook?deep=true`);
    expect(deep.status, JSON.stringify(deep.body)).toBe(200);
    const paths = deep.body.items.map((item: Any) => item.path);
    expect(paths.length).toBe(8);
    expect(paths.slice(0, 2).sort()).toEqual(["handbook/feedback", "handbook/index"]);
    expect(paths.some((path: string) => path.startsWith("handbook/front-desk/checking-in/"))).toBe(
      true,
    );
    const pages = await alice.get(`${ws(id)}/folders/handbook?deep=true&kind=doc`);
    expect(pages.body.items.every((item: Any) => item.kind === "doc")).toBe(true);
    const everything = await alice.get(`${ws(id)}/folders/?deep=true`);
    expect(everything.body.items.length).toBeGreaterThan(paths.length);
  });

  test("each resource says its folder and that folder's title", async () => {
    const listed = (await alice.get(`${ws(id)}/resources`)).body.items as Any[];
    const place = (path: string) => {
      const one = listed.find((entry) => entry.path === path);
      return [one.folder, one.folderTitle];
    };
    expect(place("inventory/reorder")).toEqual(["inventory", "Inventory"]);
    expect(place("inventory")).toEqual(["", null]);
    // A docs folder is named by its folder.yaml since #762.
    expect(place("handbook/front-desk/booking")).toEqual(["handbook/front-desk", "Front desk"]);
    const one = (await alice.get(`${ws(id)}/resources/inventory/low`)).body;
    expect([one.folder, one.folderTitle]).toEqual(["inventory", "Inventory"]);
  });
});

describe("drafts", () => {
  let id: string;
  beforeAll(async () => {
    id = await workspace();
    await put(id, [...fernhillInventory(), INVENTORY_FILE]);
    await draft(id, [
      { kind: "script", path: "inventory/count", title: "Count stock" },
      { kind: "script", path: "inventory/use", deleted: true },
      { kind: "flow", path: "stock/reorder", key: "inventory/reorder" },
      { ...INVENTORY_FILE, title: "Stock", body: { description: "What each clinic holds." } },
      { kind: "folder", path: "ideas/later/folder", title: "Later" },
    ]);
  });

  test("as deployed, each folder counts its drafts, and an item says what its draft does", async () => {
    const tree = (await alice.get(`${ws(id)}/folders`)).body.items as Any[];
    expect(tree.map((one) => one.path)).toEqual(["inventory"]);
    const [inventory] = tree;
    expect(inventory.title).toBe("Inventory");
    expect(inventory.draft).toBe(true);
    expect(inventory.kinds.script).toEqual({ here: 6, total: 6, draftsHere: 2, draftsTotal: 2 });
    expect(inventory.kinds.flow).toEqual({ here: 1, total: 1, draftsHere: 0, draftsTotal: 0 });

    const items = (await alice.get(`${ws(id)}/folders/inventory`)).body.items as Any[];
    const drafted = Object.fromEntries(items.map((item) => [item.path, item.draft]));
    expect(drafted["inventory/use"]).toBe("delete");
    expect(drafted["inventory/reorder"]).toBe("rename");
    expect(drafted["inventory/check"]).toBe(null);
    expect(drafted["inventory/count"]).toBeUndefined();

    const summaries = (await alice.get(`${ws(id)}/drafts`)).body.items as Any[];
    const count = summaries.find((one) => one.path === "inventory/count");
    expect([count.folder, count.folderTitle]).toEqual(["inventory", "Stock"]);
  });

  test("with drafts, the tree is as it will be once deployed, and an empty draft folder is in it", async () => {
    const tree = (await alice.get(`${ws(id)}/folders?drafts=true`)).body.items as Any[];
    expect(tree.map((one) => [one.path, one.title, one.empty ?? false])).toEqual([
      ["ideas", null, true],
      ["ideas/later", "Later", true],
      ["inventory", "Stock", false],
      ["stock", null, false],
    ]);
    const inventory = tree.find((one) => one.path === "inventory");
    expect(inventory).toMatchObject({
      description: "What each clinic holds.",
      icon: null,
      order: null,
      keptIn: "console",
      draft: true,
    });
    expect(inventory.kinds.script).toEqual({ here: 6, total: 6, draftsHere: 2, draftsTotal: 2 });
    expect(inventory.kinds.flow).toBeUndefined();
    const items = (await alice.get(`${ws(id)}/folders/inventory?drafts=true`)).body.items as Any[];
    expect(items.find((item: Any) => item.path === "inventory/count")).toEqual({
      kind: "script",
      path: "inventory/count",
      key: "inventory/count",
      title: "Count stock",
      ownership: "ui",
      draft: "create",
    });
    expect(items.some((item: Any) => item.path === "inventory/use")).toBe(false);

    // A kind screen hides a folder with nothing of its kind, and so an empty draft folder.
    const scripts = (await alice.get(`${ws(id)}/folders?drafts=true&kind=script`)).body.items;
    expect(scripts.map((one: Any) => one.path)).toEqual(["inventory"]);
    const empty = await alice.get(`${ws(id)}/folders/ideas/later?drafts=true`);
    expect(empty.status).toBe(200);
    expect(empty.body).toMatchObject({ empty: true, items: [], parents: [{ path: "ideas" }] });
    expect((await alice.get(`${ws(id)}/folders/ideas/later`)).status).toBe(404);
  });
});

describe("what a caller may read", () => {
  let id: string;
  let ids: Record<string, string>;
  beforeAll(async () => {
    id = await workspace();
    ids = await put(id, [
      ...fernhillInventory(),
      INVENTORY_FILE,
      ...fernhillHandbook(),
      { kind: "script", path: "handbook/feedback" },
    ]);
  });

  test("a writer of documentation sees the folders of pages, and counts only the pages", async () => {
    const dora = await member("dora", { workspaceId: id, roleId: roles.doc_writer });
    const tree = (await dora.get(`${ws(id)}/folders`)).body.items as Any[];
    // Each named by its folder.yaml, which a writer of documentation reads (#762).
    expect(tree.map((one) => [one.path, one.title])).toEqual([
      ["handbook", "Fernhill handbook"],
      ["handbook/front-desk", "Front desk"],
      ["handbook/front-desk/checking-in", "Checking in"],
    ]);
    expect(Object.keys(tree[0].kinds)).toEqual(["doc"]);
    const handbook = (await dora.get(`${ws(id)}/folders/handbook`)).body;
    expect(handbook.items.map((item: Any) => item.path)).toEqual(["handbook/index"]);
    expect((await dora.get(`${ws(id)}/folders/inventory`)).status).toBe(404);
  });

  test("someone bound to one flow sees its folder, with that flow alone", async () => {
    const rita = await member("rita", {
      workspaceId: id,
      resourceId: ids["inventory/reorder"],
      roleId: roles.viewer,
    });
    const tree = (await rita.get(`${ws(id)}/folders`)).body.items as Any[];
    expect(tree.map((one) => [one.path, one.title])).toEqual([["inventory", "Inventory"]]);
    expect(tree[0].kinds).toEqual({ flow: { here: 1, total: 1, draftsHere: 0, draftsTotal: 0 } });
  });

  test("someone who may read nothing in the workspace is refused", async () => {
    const nobody = await member("nobody", {});
    const answer = await nobody.get(`${ws(id)}/folders`);
    expect([403, 404]).toContain(answer.status);
  });
});

describe("a moved folder", () => {
  test("its old path answers with the new one, while the old paths of what moved last", async () => {
    const id = await workspace();
    const ids = await put(id, [
      { kind: "script", path: "stock/check" },
      { kind: "flow", path: "stock/reorder" },
    ]);
    const expires = new Date(Date.now() + 86_400_000);
    await t.db
      .insertInto("resource_alias")
      .values([
        {
          workspace_id: id,
          path: "inventory/check",
          tenant_id: tenant,
          resource_id: ids["stock/check"] as string,
          kind: "script",
          expires_at: expires,
          last_used_at: null,
        },
      ])
      .execute();
    const answer = await alice.get(`${ws(id)}/folders/inventory`);
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    expect(answer.body.path).toBe("stock");
    expect(answer.headers["volvel-resource-moved"]).toBe("stock");
    expect(answer.body.items.map((item: Any) => item.path)).toEqual([
      "stock/check",
      "stock/reorder",
    ]);
  });
});

describe("a big workspace", () => {
  test("2,000 resources in 200 folders answer quickly", async () => {
    const id = await workspace();
    const rows: Row[] = [];
    const kinds = ["script", "flow", "table", "variable", "event"];
    for (let folder = 0; folder < 200; folder += 1) {
      const at = `area-${Math.floor(folder / 20)}/part-${folder}`;
      for (let item = 0; item < 10; item += 1) {
        rows.push({ kind: kinds[item % kinds.length] as string, path: `${at}/item-${item}` });
      }
    }
    await put(id, rows);
    await alice.get(`${ws(id)}/folders`);
    const times: number[] = [];
    for (let run = 0; run < 5; run += 1) {
      const started = performance.now();
      const answer = await alice.get(`${ws(id)}/folders`);
      times.push(performance.now() - started);
      expect(answer.status).toBe(200);
      expect(answer.body.items).toHaveLength(210);
    }
    times.sort((a, b) => a - b);
    // The walk machine's figure is in the pull request; this keeps it from growing unseen.
    expect(times[2]).toBeLessThan(1000);
  });
});
