import { readFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { sql } from "@volvel/db";
import {
  type Bundle,
  type BundleManifest,
  bundleDigest,
  parseResourceFiles,
  platformKinds,
  renderResourceFiles,
} from "@volvel/manifest";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { contentHash } from "./kernel/execution/basis.js";
import { convertPipelineFiles } from "./kernel/folder-files.js";
import { type Client, CORE_VERSION, startTestApp, type TestApp } from "./testing.js";

/**
 * A folder's optional file, `folder.yaml` in the folder it names (#760, decision 0031), as a
 * pipeline's file (#668, decision 0027): deployed from the repository and from the console, said
 * by the graph and the status answers, pulled as the same bytes as one written by hand, and
 * carried by a rollback, a clone, an export and a rename of its folder. A pipeline's file from
 * before 0.13 (kind `pipeline`, `pipeline.yaml`) is read as the folder's file.
 */

const PASSWORD = "a-good-long-password";
const PASSPHRASE = "correct horse battery staple";

let t: TestApp;
let tenant: string;
let alice: Client;
let made = 0;

// biome-ignore lint/suspicious/noExplicitAny: answers are inspected freely
type Any = any;
const ws = (id: string, tenantId = tenant) => `/tenants/${tenantId}/workspaces/${id}`;

const visits: BundleManifest = {
  kind: "table",
  schemaVersion: 1,
  path: "visits",
  ownership: "ui",
  body: { columns: { clinic: { type: "text" }, day: { type: "date" } } },
};
const model = (path: string): BundleManifest => ({
  kind: "model",
  schemaVersion: 1,
  path,
  ownership: "ui",
  body: { sql: "select clinic, count(*) as visits from visits group by clinic\n" },
});
const pipeline = (description: string, folder = "vetbase"): BundleManifest => ({
  kind: "folder",
  schemaVersion: 1,
  path: `${folder}/folder`,
  ownership: "ui",
  body: { description },
});
/** A pipeline's file as a CLI before 0.13 put it in a bundle. */
const oldPipeline = (description: string, path = "vetbase"): BundleManifest => ({
  kind: "pipeline",
  schemaVersion: 1,
  path,
  ownership: "ui",
  body: { description },
});
/** The file a person writes by hand, as the CLI would write it. */
const HAND_WRITTEN =
  "title: VetBase\nschemaVersion: 1\nbody:\n  description: Copies VetBase visits each night, then counts them per clinic.\n";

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
    slug: `pipes-${made}`,
    name: `Pipes ${made}`,
    type: "dev",
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  return created.body.id;
}
/** What `volvel deploy` does: upload the bundle, then deploy it. */
async function deploy(id: string, manifests: BundleManifest[], extra: object = {}) {
  const uploaded = await alice.post(`${ws(id)}/bundles`, bundleOf(manifests));
  if (uploaded.status >= 300) return uploaded;
  return alice.post(`${ws(id)}/deployments`, { bundleId: uploaded.body.id, ...extra });
}
/** The repository's files, read as the CLI reads them. */
const fromFiles = (files: { path: string; content: string }[]) => {
  const read = parseResourceFiles(files);
  expect(read.problems).toEqual([]);
  return read.manifests;
};
const STARTING = [visits, model("vetbase/daily_visits"), model("lab/results")];

beforeAll(async () => {
  t = await startTestApp({ version: CORE_VERSION });
  const roles = Object.fromEntries(
    (
      await t.db.selectFrom("role").select(["id", "name"]).where("builtin", "=", true).execute()
    ).map((role) => [role.name, role.id]),
  );
  tenant = (await t.admin.post("/tenants", { slug: "fernhill", name: "Fernhill" })).body.id;
  const grant = await t.admin.post(`/tenants/${tenant}/access-grants`, {
    reason: "Setup",
    roleId: roles.tenant_admin,
  });
  const created = await t.admin.post(`/tenants/${tenant}/members`, {
    email: "alice@fernhill.example",
    name: "Alice",
    password: PASSWORD,
  });
  await t.admin.post(`/tenants/${tenant}/bindings`, {
    principalType: "member",
    principalId: created.body.id,
    roleId: roles.tenant_admin,
  });
  alice = await t.signIn("alice@fernhill.example", PASSWORD);
  await t.admin.delete(`/tenants/${tenant}/access-grants/${grant.body.id}`);
}, 60_000);

afterAll(async () => {
  await t?.stop();
});

describe("a repository with vetbase/folder.yaml", () => {
  test("deploys, and the graph and the status say each pipeline's title, description and where its file is kept", async () => {
    const id = await workspace();
    const files = fromFiles([{ path: "vetbase/folder.yaml", content: HAND_WRITTEN }]);
    const done = await deploy(id, [...STARTING, ...files]);
    expect(done.status, JSON.stringify(done.body)).toBe(201);

    const graph = (await alice.get(`${ws(id)}/models/graph`)).body as Any;
    expect(graph.pipelines).toEqual([
      {
        path: "lab",
        title: null,
        description: null,
        file: false,
        keptIn: null,
        draft: false,
        parent: null,
        children: [],
      },
      {
        path: "vetbase",
        title: "VetBase",
        description: "Copies VetBase visits each night, then counts them per clinic.",
        file: true,
        keptIn: "repository",
        draft: false,
        parent: null,
        children: [],
      },
    ]);
    const status = (await alice.get(`${ws(id)}/models/status`)).body as Any;
    expect(status.pipelines).toEqual(graph.pipelines);
    const one = (await alice.get(`${ws(id)}/models/status?model=vetbase/daily_visits`)).body as Any;
    expect(one.pipelines.map((entry: Any) => entry.path)).toEqual(["vetbase"]);

    const listed = (await alice.get(`${ws(id)}/resources?kind=folder`)).body.items as Any[];
    expect(listed.map((entry) => [entry.path, entry.ownership, entry.keptIn])).toEqual([
      ["vetbase/folder", "ui", "repository"],
    ]);
  });

  test("a folder with no folder.yaml deploys and lists as before", async () => {
    const id = await workspace();
    const done = await deploy(id, STARTING);
    expect(done.status, JSON.stringify(done.body)).toBe(201);
    const graph = (await alice.get(`${ws(id)}/models/graph`)).body as Any;
    expect(graph.models.map((one: Any) => one.path).sort()).toEqual([
      "lab/results",
      "vetbase/daily_visits",
    ]);
    expect(graph.pipelines.map((one: Any) => [one.path, one.file])).toEqual([
      ["lab", false],
      ["vetbase", false],
    ]);
  });

  test("a folder.yaml with nothing in its folder, or with a key it does not have, is refused in the CLI's words", async () => {
    const id = await workspace();
    const lone = await deploy(id, [...STARTING, pipeline("Supplies.", "supplies")]);
    expect(lone.status, JSON.stringify(lone.body)).toBe(400);
    expect(JSON.stringify(lone.body)).toContain(
      "supplies has a folder.yaml and nothing in it. Add something to the folder, or remove the file.",
    );
    const extra = await deploy(id, [
      ...STARTING,
      { ...pipeline("Visits."), body: { description: "Visits.", schedule: "daily" } },
    ]);
    expect(extra.status, JSON.stringify(extra.body)).toBe(400);
    // The refusal names the resource as its path, and says the rest as its message.
    expect((extra.body.errors as Any[]).map((one) => `${one.path}: ${one.message}`)).toContain(
      "vetbase/folder (folder): /body must NOT have additional properties (schedule)",
    );
    // Another kind at a folder file's path is refused, saying why.
    const named = await deploy(id, [...STARTING, model("vetbase/folder")]);
    expect(named.status, JSON.stringify(named.body)).toBe(400);
    expect((named.body.errors as Any[]).map((one) => `${one.path}: ${one.message}`)).toContain(
      "vetbase/folder (model): vetbase/folder is the path of a folder's file. Give the model another name.",
    );
  });

  test("a folder file over a folder of other kinds is no pipeline", async () => {
    const id = await workspace();
    const flowless: BundleManifest = { ...visits, path: "inventory/stock" };
    const done = await deploy(id, [...STARTING, flowless, pipeline("Stock.", "inventory")]);
    expect(done.status, JSON.stringify(done.body)).toBe(201);
    const graph = (await alice.get(`${ws(id)}/models/graph`)).body as Any;
    expect(graph.pipelines.map((one: Any) => one.path)).toEqual(["lab", "vetbase"]);
  });
});

describe("a pipeline's file from before 0.13 (decision 0031)", () => {
  test("a 0.12 bundle deploys it as the folder's file, and a rollback to it does too", async () => {
    const id = await workspace();
    const done = await deploy(id, [...STARTING, oldPipeline("Visits.")]);
    expect(done.status, JSON.stringify(done.body)).toBe(201);
    const read = await alice.get(`${ws(id)}/resources/vetbase/folder`);
    expect(read.status, JSON.stringify(read.body)).toBe(200);
    expect(read.body).toMatchObject({
      kind: "folder",
      key: "vetbase/folder",
      body: { description: "Visits." },
    });
    expect((await alice.get(`${ws(id)}/resources/vetbase`)).status).toBe(404);
    const graph = (await alice.get(`${ws(id)}/models/graph`)).body as Any;
    expect(graph.pipelines.find((one: Any) => one.path === "vetbase")).toMatchObject({
      description: "Visits.",
      file: true,
    });
    const pulled = (await alice.get(`${ws(id)}/resource-files`)).body as Any;
    expect(pulled.files.map((one: Any) => one.path)).toContain("vetbase/folder.yaml");
    expect(pulled.files.map((one: Any) => one.path)).not.toContain("vetbase/pipeline.yaml");
  });

  test("one deployed before the upgrade is read as the folder's file, and the next deploy replaces it", async () => {
    const id = await workspace();
    expect((await deploy(id, [...STARTING, pipeline("Visits.")])).status).toBe(201);
    // What the instance held before 0.13: the kind `pipeline` at the folder's path.
    await t.db
      .updateTable("resource")
      .set({ kind: "pipeline", path: "vetbase", key: "vetbase" })
      .where("workspace_id", "=", id)
      .where("path", "=", "vetbase/folder")
      .execute();
    const graph = (await alice.get(`${ws(id)}/models/graph`)).body as Any;
    expect(graph.pipelines.find((one: Any) => one.path === "vetbase")).toMatchObject({
      description: "Visits.",
      file: true,
    });
    const pulled = (await alice.get(`${ws(id)}/resource-files`)).body as Any;
    expect(pulled.files.map((one: Any) => one.path)).toContain("vetbase/folder.yaml");

    const again = await deploy(id, [...STARTING, oldPipeline("Visits, counted.")]);
    expect(again.status, JSON.stringify(again.body)).toBe(201);
    const kinds = await t.db
      .selectFrom("resource")
      .select(["kind", "path"])
      .where("workspace_id", "=", id)
      .where("kind", "in", ["pipeline", "folder"])
      .execute();
    expect(kinds).toEqual([{ kind: "folder", path: "vetbase/folder" }]);
    expect((await alice.get(`${ws(id)}/resources/vetbase/folder`)).body.body).toEqual({
      description: "Visits, counted.",
    });
  });

  test("an instance upgraded from 0.12.2 makes its deployed pipeline files folder files at start, before any deploy", async () => {
    const id = await workspace();
    expect((await deploy(id, [...STARTING, pipeline("Visits.")])).status).toBe(201);
    // What 0.12.2 left: the kind `pipeline` at the folder's path, its history the same, and a
    // basis in step with what the repository had (a repository deploy, so a take-over can tell).
    const was = { path: "vetbase", key: "vetbase", title: null, body: { description: "Visits." } };
    const [row] = await t.db
      .updateTable("resource")
      .set({ kind: "pipeline", path: "vetbase", key: "vetbase", basis_hash: contentHash(was) })
      .where("workspace_id", "=", id)
      .where("path", "=", "vetbase/folder")
      .returning("id")
      .execute();
    await t.db
      .updateTable("resource_version")
      .set({ kind: "pipeline", path: "vetbase", key: "vetbase" })
      .where("resource_id", "=", row?.id as string)
      .execute();
    expect((await alice.get(`${ws(id)}/resources/vetbase/folder`)).status).toBe(404);

    // The instance starts: the step after the migrations.
    expect(await convertPipelineFiles(t.db)).toEqual({ converted: 1, left: 0 });
    expect(await convertPipelineFiles(t.db)).toEqual({ converted: 0, left: 0 });
    const found = await alice.get(`${ws(id)}/resources/vetbase/folder`);
    expect(found.status, JSON.stringify(found.body)).toBe(200);
    expect(found.body).toMatchObject({ kind: "folder", body: { description: "Visits." } });
    const stored = await t.db
      .selectFrom("resource")
      .select(["id", "key", "basis_hash"])
      .where("workspace_id", "=", id)
      .where("path", "=", "vetbase/folder")
      .executeTakeFirstOrThrow();
    // The same resource, still in step with the repository.
    expect(stored.id).toBe(row?.id);
    expect(stored.key).toBe("vetbase/folder");
    expect(stored.basis_hash).toBe(
      contentHash({ ...was, path: "vetbase/folder", key: "vetbase/folder" }),
    );
    const history = await t.db
      .selectFrom("resource_version")
      .select(["kind", "path"])
      .where("resource_id", "=", stored.id)
      .execute();
    expect(history.every((one) => one.kind === "folder" && one.path === "vetbase/folder")).toBe(
      true,
    );
    // A deploy of the same repository is not refused as a console change.
    const same = await deploy(id, [...STARTING, oldPipeline("Visits.")]);
    expect(same.status, JSON.stringify(same.body)).toBe(201);

    // Rename, as the console sends it: the file at its new path, read first by that path.
    const moved = await alice.post(`${ws(id)}/drafts/batch`, {
      changes: [
        {
          kind: "model",
          path: "vetbase/daily_visits",
          to: "clinics/daily_visits",
          body: model("x").body,
        },
        { kind: "folder", path: "vetbase/folder", to: "clinics/folder", body: found.body.body },
      ],
    });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    const done = await alice.post(`${ws(id)}/changes/deploy`, {
      paths: ["clinics/daily_visits", "clinics/folder"],
    });
    expect(done.status, JSON.stringify(done.body)).toBe(201);
    const graph = (await alice.get(`${ws(id)}/models/graph`)).body as Any;
    expect(graph.pipelines.map((one: Any) => [one.path, one.description])).toEqual([
      ["clinics", "Visits."],
      ["lab", null],
    ]);
    // Remove, as the console sends it.
    const removed = await alice.post(`${ws(id)}/drafts/batch`, {
      changes: [{ kind: "folder", path: "clinics/folder", deleted: true }],
    });
    expect(removed.status, JSON.stringify(removed.body)).toBe(200);
    expect(
      (await alice.post(`${ws(id)}/changes/deploy`, { paths: ["clinics/folder"] })).status,
    ).toBe(201);
    expect((await alice.get(`${ws(id)}/resources/clinics/folder`)).status).toBe(404);
  });

  test("a pipeline file whose new path another resource has is left as it was, and still read as the folder's file", async () => {
    const id = await workspace();
    expect((await deploy(id, [...STARTING, pipeline("Lab.", "lab")])).status).toBe(201);
    await t.db
      .updateTable("resource")
      .set({ kind: "pipeline", path: "lab", key: "lab" })
      .where("workspace_id", "=", id)
      .where("path", "=", "lab/folder")
      .execute();
    // 0.12 let a variable be called folder.
    await t.db
      .updateTable("resource")
      .set({ path: "lab/folder", key: "lab/folder" })
      .where("workspace_id", "=", id)
      .where("path", "=", "visits")
      .execute();
    expect(await convertPipelineFiles(t.db)).toEqual({ converted: 0, left: 1 });
    const graph = (await alice.get(`${ws(id)}/models/graph`)).body as Any;
    expect(graph.pipelines.find((one: Any) => one.path === "lab")).toMatchObject({
      description: "Lab.",
    });
    // Cleared, so that no other test's start finds it.
    await t.db
      .deleteFrom("resource")
      .where("workspace_id", "=", id)
      .where("kind", "=", "pipeline")
      .execute();
  });

  test("migration 0143 makes its drafts, and their history, drafts of the folder's file", async () => {
    const id = await workspace();
    expect((await deploy(id, STARTING)).status).toBe(201);
    const saved = await alice.put(`${ws(id)}/drafts/vetbase/folder`, {
      kind: "folder",
      schemaVersion: 1,
      body: { description: "Visits." },
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    const again = await alice.put(`${ws(id)}/drafts/vetbase/folder`, {
      kind: "folder",
      schemaVersion: 1,
      body: { description: "Visits, counted." },
      revision: saved.body.revision,
    });
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    // As 0.12 kept them.
    for (const table of ["resource_draft", "resource_draft_history"] as const) {
      await t.db
        .updateTable(table)
        .set({ kind: "pipeline", path: "vetbase", key: "vetbase" })
        .where("workspace_id", "=", id)
        .where("path", "=", "vetbase/folder")
        .execute();
    }
    const text = await readFile(
      new URL("../../../packages/db/migrations/0143_folder_files.sql", import.meta.url),
      "utf8",
    );
    await sql.raw(text.slice(0, text.indexOf("-- The palette"))).execute(t.db);
    const drafts = await t.db
      .selectFrom("resource_draft")
      .select(["kind", "path", "key"])
      .where("workspace_id", "=", id)
      .execute();
    expect(drafts).toEqual([{ kind: "folder", path: "vetbase/folder", key: "vetbase/folder" }]);
    const kept = await t.db
      .selectFrom("resource_draft_history")
      .select(["kind", "path", "key"])
      .where("workspace_id", "=", id)
      .execute();
    expect(kept).toEqual([{ kind: "folder", path: "vetbase/folder", key: "vetbase/folder" }]);
    const deployed = await alice.post(`${ws(id)}/changes/deploy`, { paths: ["vetbase/folder"] });
    expect(deployed.status, JSON.stringify(deployed.body)).toBe(201);
    expect((await alice.get(`${ws(id)}/resources/vetbase/folder`)).body.body).toEqual({
      description: "Visits, counted.",
    });
  });
});

describe("a folder's file in the console", () => {
  test("a draft over an empty folder saves, and its deploy check names it on its own row", async () => {
    const id = await workspace();
    expect((await deploy(id, STARTING)).status).toBe(201);
    const saved = await alice.put(`${ws(id)}/drafts/stock/folder`, {
      kind: "folder",
      schemaVersion: 1,
      title: "Stock",
      body: { description: "What each clinic holds." },
      create: true,
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    const preview = (await alice.get(`${ws(id)}/changes/preview`)).body as Any;
    expect(preview.possible, JSON.stringify(preview)).toBe(false);
    expect(JSON.stringify(preview)).toContain(
      "stock has a folder.yaml and nothing in it. Add something to the folder, or remove the file.",
    );
  });

  test("a draft at a folder file's path is refused for another kind, and one of a folder's file elsewhere", async () => {
    const id = await workspace();
    expect((await deploy(id, STARTING)).status).toBe(201);
    const other = await alice.put(`${ws(id)}/drafts/vetbase/folder`, {
      kind: "model",
      schemaVersion: 1,
      body: model("x").body,
      create: true,
    });
    expect(other.status).toBe(400);
    expect(JSON.stringify(other.body)).toContain(
      "vetbase/folder is the path of a folder's file. Give the model another name.",
    );
    const top = await alice.put(`${ws(id)}/drafts/vetbase`, {
      kind: "folder",
      schemaVersion: 1,
      body: {},
      create: true,
    });
    expect(top.status).toBe(400);
    expect(JSON.stringify(top.body)).toContain("a folder's file is at <folder>/folder");
  });
});

describe("a description written in the console", () => {
  test("is a draft the graph shows, the deploy review lists, and a pull gives as the hand-written file's bytes", async () => {
    const id = await workspace();
    expect((await deploy(id, STARTING)).status).toBe(201);
    const saved = await alice.put(`${ws(id)}/drafts/vetbase/folder`, {
      kind: "folder",
      schemaVersion: 1,
      title: "VetBase",
      body: { description: "Copies VetBase visits each night, then counts them per clinic." },
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);

    const drafted = (await alice.get(`${ws(id)}/models/graph?drafts=true`)).body as Any;
    expect(drafted.pipelines.find((one: Any) => one.path === "vetbase")).toMatchObject({
      title: "VetBase",
      description: "Copies VetBase visits each night, then counts them per clinic.",
      file: true,
      keptIn: "console",
      draft: true,
    });
    const deployedOnly = (await alice.get(`${ws(id)}/models/graph`)).body as Any;
    expect(deployedOnly.pipelines.find((one: Any) => one.path === "vetbase").file).toBe(false);

    const preview = (await alice.get(`${ws(id)}/changes/preview`)).body as Any;
    expect(preview.possible, JSON.stringify(preview)).toBe(true);
    expect(preview.summary.changes).toContainEqual(
      expect.objectContaining({ kind: "folder", path: "vetbase/folder" }),
    );

    const pulled = (await alice.get(`${ws(id)}/resource-files`)).body as Any;
    const file = pulled.files.find((one: Any) => one.path === "vetbase/folder.yaml");
    expect(file?.content).toBe(HAND_WRITTEN);
    // The CLI writes the same bytes for the same resource.
    expect(
      renderResourceFiles(
        fromFiles([{ path: "vetbase/folder.yaml", content: HAND_WRITTEN }]),
        platformKinds,
      ),
    ).toEqual([{ path: "vetbase/folder.yaml", content: file.content }]);

    const done = await alice.post(`${ws(id)}/changes/deploy`, { paths: ["vetbase/folder"] });
    expect(done.status, JSON.stringify(done.body)).toBe(201);
    const graph = (await alice.get(`${ws(id)}/models/graph`)).body as Any;
    expect(graph.pipelines.find((one: Any) => one.path === "vetbase")).toMatchObject({
      file: true,
      keptIn: "console",
    });
  });

  test("taking over a repository's file takes over that file alone, and the next repository deploy is refused until a pull", async () => {
    const id = await workspace();
    expect((await deploy(id, [...STARTING, pipeline("Visits.")])).status).toBe(201);
    const seen = await alice.get(`${ws(id)}/drafts/vetbase/folder`);
    const saved = await alice.put(`${ws(id)}/drafts/vetbase/folder`, {
      kind: "folder",
      schemaVersion: 1,
      body: { description: "Visits, counted." },
      ...(seen.status === 200 ? { revision: seen.body.revision } : {}),
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(
      (await alice.post(`${ws(id)}/changes/deploy`, { paths: ["vetbase/folder"] })).status,
    ).toBe(201);
    const kept = async (path: string) =>
      ((await alice.get(`${ws(id)}/resources/${path}`)).body as Any).keptIn as string;
    expect(await kept("vetbase/folder")).toBe("console");
    expect(await kept("vetbase/daily_visits")).toBe("repository");

    const refused = await deploy(id, [...STARTING, pipeline("Visits.")]);
    expect(refused.status, JSON.stringify(refused.body)).toBe(409);
    expect(refused.body.code).toBe("console_changed");
    expect((refused.body.errors as Any[]).map((one) => one.path)).toEqual(["vetbase/folder"]);
  });
});

describe("what carries a folder's file", () => {
  test("a rollback restores the description it had", async () => {
    const id = await workspace();
    const first = await deploy(id, [...STARTING, pipeline("Visits.")]);
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    const firstBundle = (await alice.get(`${ws(id)}/deployments`)).body.items[0].bundleId as string;
    expect((await deploy(id, [...STARTING, pipeline("Visits, counted.")])).status).toBe(201);
    const back = await alice.post(`${ws(id)}/deployments`, { bundleId: firstBundle });
    expect(back.status, JSON.stringify(back.body)).toBe(201);
    expect((await alice.get(`${ws(id)}/resources/vetbase/folder`)).body.body).toEqual({
      description: "Visits.",
    });
  });

  test("a clone and an export carry it", async () => {
    const id = await workspace();
    expect((await deploy(id, [...STARTING, pipeline("Visits.")])).status).toBe(201);
    const asked = await alice.post(`${ws(id)}/clones`, { slug: `copy-${made}`, name: "Copy" });
    expect(asked.status, JSON.stringify(asked.body)).toBe(202);
    let now: Any = asked;
    for (let i = 0; i < 200; i++) {
      now = await alice.get(`/tenants/${tenant}/workspace-clones/${asked.body.id}`);
      if (now.body.status !== "running" && now.body.status !== "queued") break;
      await sleep(50);
    }
    expect(now.body.status, JSON.stringify(now.body)).toBe("succeeded");
    const copy = now.body.workspaceId as string;
    const cloned = (await alice.get(`${ws(copy)}/models/graph`)).body as Any;
    expect(cloned.pipelines.find((one: Any) => one.path === "vetbase")).toMatchObject({
      description: "Visits.",
      file: true,
    });

    const exported = await alice.post(`/tenants/${tenant}/exports`, { passphrase: PASSPHRASE });
    expect(exported.status).toBe(200);
    // A tenant is imported into another instance: this one has it already.
    const other = await startTestApp({ version: CORE_VERSION });
    try {
      const imported = await other.admin.upload(
        "/instance/tenant-imports?slug=fernhill-back",
        exported.bytes,
        "application/x-tar",
        { "x-export-passphrase": PASSPHRASE },
      );
      expect(imported.status, JSON.stringify(imported.body)).toBe(201);
      const back = imported.body.tenant.id as string;
      const row = await other.db
        .selectFrom("resource")
        .innerJoin("workspace", "workspace.id", "resource.workspace_id")
        .select(["resource.body"])
        .where("resource.tenant_id", "=", back)
        .where("workspace.slug", "=", "pipes-1")
        .where("resource.kind", "=", "folder")
        .executeTakeFirstOrThrow();
      expect(row.body).toEqual({
        description: "Copies VetBase visits each night, then counts them per clinic.",
      });
    } finally {
      await other.stop();
    }
  }, 120_000);

  test("a rename of its folder moves its models and its file in one draft, and its pause with them", async () => {
    const id = await workspace();
    expect((await deploy(id, [...STARTING, pipeline("Visits.")])).status).toBe(201);
    // The pipeline's pause is kept by its folder's path.
    const paused = await alice.put(`${ws(id)}/models/pauses/vetbase`, {});
    expect(paused.status, JSON.stringify(paused.body)).toBeLessThan(300);

    const moved = await alice.post(`${ws(id)}/drafts/batch`, {
      changes: [
        {
          kind: "model",
          path: "vetbase/daily_visits",
          to: "clinics/daily_visits",
          body: model("x").body,
        },
        {
          kind: "folder",
          path: "vetbase/folder",
          to: "clinics/folder",
          body: { description: "Visits." },
        },
      ],
    });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect(moved.body.paths).toEqual(["clinics/daily_visits", "clinics/folder"]);
    const pulled = (await alice.get(`${ws(id)}/resource-files`)).body as Any;
    expect(pulled.files.map((one: Any) => one.path)).toContain("clinics/folder.yaml");
    expect(pulled.files.map((one: Any) => one.path)).not.toContain("vetbase/folder.yaml");

    const done = await alice.post(`${ws(id)}/changes/deploy`, {
      paths: ["clinics/daily_visits", "clinics/folder"],
    });
    expect(done.status, JSON.stringify(done.body)).toBe(201);
    const graph = (await alice.get(`${ws(id)}/models/graph`)).body as Any;
    expect(graph.pipelines.map((one: Any) => [one.path, one.description])).toEqual([
      ["clinics", "Visits."],
      ["lab", null],
    ]);
    const status = (await alice.get(`${ws(id)}/models/status`)).body as Any;
    expect(status.pausedFolders).toEqual(["clinics"]);
  });
});

describe("Delete on a pipeline that is only a rename draft (#780)", () => {
  /** Rename, as the console's Rename… sends it: each model and the file to the new folder. */
  const rename = (id: string, from: string, to: string) =>
    alice.post(`${ws(id)}/drafts/batch`, {
      changes: [
        {
          kind: "model",
          path: `${from}/daily_visits`,
          to: `${to}/daily_visits`,
          body: model("x").body,
        },
        {
          kind: "folder",
          path: `${from}/folder`,
          to: `${to}/folder`,
          body: { description: "Visits." },
        },
      ],
    });
  /** Delete…, as the console's pipeline page sends it: each model and the file at its path. */
  const remove = (id: string, folder: string) =>
    alice.post(`${ws(id)}/drafts/batch`, {
      changes: [
        { kind: "model", path: `${folder}/daily_visits`, deleted: true },
        { kind: "folder", path: `${folder}/folder`, deleted: true },
      ],
    });
  const drafts = async (id: string) =>
    ((await alice.get(`${ws(id)}/drafts`)).body as Any).items.map((one: Any) => one.path);

  test("deletes the drafts, the deployed pipeline keeps its path, and a deploy after it deploys there", async () => {
    const id = await workspace();
    expect((await deploy(id, [...STARTING, pipeline("Visits.")])).status).toBe(201);
    expect((await rename(id, "vetbase", "clinics")).status).toBe(200);
    expect(await drafts(id)).toEqual(["clinics/daily_visits", "clinics/folder"]);

    const removed = await remove(id, "clinics");
    expect(removed.status, JSON.stringify(removed.body)).toBe(200);
    // Nothing is deployed at the new paths, so nothing is drafted for removal there.
    expect(removed.body.paths).toEqual([]);
    expect(await drafts(id)).toEqual([]);
    // Each draft is kept in its history, as a deleted draft is.
    const history = (await alice.get(`${ws(id)}/draft-history/clinics/daily_visits`)).body as Any;
    expect(history.items.map((one: Any) => one.reason)).toEqual(["set_aside"]);
    // The deployed pipeline is as it was, at its old path.
    expect((await alice.get(`${ws(id)}/resources/vetbase/daily_visits`)).status).toBe(200);
    expect((await alice.get(`${ws(id)}/resources/vetbase/folder`)).status).toBe(200);

    // Then a deploy: a change to the pipeline at its old path deploys there, and nothing is renamed.
    const changed = await alice.put(`${ws(id)}/drafts/vetbase/folder`, {
      kind: "folder",
      schemaVersion: 1,
      body: { description: "Visits, counted." },
    });
    expect(changed.status, JSON.stringify(changed.body)).toBe(200);
    const done = await alice.post(`${ws(id)}/changes/deploy`, { paths: ["vetbase/folder"] });
    expect(done.status, JSON.stringify(done.body)).toBe(201);
    const graph = (await alice.get(`${ws(id)}/models/graph`)).body as Any;
    expect(graph.pipelines.map((one: Any) => [one.path, one.description])).toEqual([
      ["lab", null],
      ["vetbase", "Visits, counted."],
    ]);
    expect(graph.models.map((one: Any) => one.path)).toContain("vetbase/daily_visits");
    expect((await alice.get(`${ws(id)}/resources/clinics/daily_visits`)).status).toBe(404);

    // And a Delete at its deployed path still deletes it once deployed.
    expect((await remove(id, "vetbase")).status).toBe(200);
    const gone = await alice.post(`${ws(id)}/changes/deploy`, {
      paths: ["vetbase/daily_visits", "vetbase/folder"],
    });
    expect(gone.status, JSON.stringify(gone.body)).toBe(201);
    expect((await alice.get(`${ws(id)}/resources/vetbase/daily_visits`)).status).toBe(404);
  });

  test("a delete of one resource at its rename's path, or at its old path, is refused in words that say which draft", async () => {
    const id = await workspace();
    expect((await deploy(id, [...STARTING, pipeline("Visits.")])).status).toBe(201);
    expect((await rename(id, "vetbase", "clinics")).status).toBe(200);
    // At the new path, the one save of a draft (the API, the assistant) says it is only a draft.
    const atNew = await alice.put(`${ws(id)}/drafts/clinics/daily_visits`, {
      kind: "model",
      schemaVersion: 1,
      body: {},
      deleted: true,
    });
    expect(atNew.status, JSON.stringify(atNew.body)).toBe(409);
    expect(atNew.body.detail).toBe(
      "clinics/daily_visits is only a draft: it renames vetbase/daily_visits. Delete the draft, and vetbase/daily_visits stays as it is deployed.",
    );
    // At the old path, a second draft of the same model is refused, not failed in the database.
    const atOld = await alice.put(`${ws(id)}/drafts/vetbase/daily_visits`, {
      kind: "model",
      schemaVersion: 1,
      body: {},
      deleted: true,
    });
    expect(atOld.status, JSON.stringify(atOld.body)).toBe(409);
    expect(atOld.body.detail).toBe(
      "A draft renames vetbase/daily_visits to clinics/daily_visits. Change the draft at clinics/daily_visits, or delete that draft first.",
    );
    // A pipeline whose new path also holds a new model: that one's draft is deleted too.
    const fresh = await alice.put(`${ws(id)}/drafts/clinics/weekly_visits`, {
      kind: "model",
      schemaVersion: 1,
      body: model("x").body,
      create: true,
    });
    expect(fresh.status, JSON.stringify(fresh.body)).toBe(200);
    // A path whose draft went earlier in the same step (here, given twice) is not refused.
    const removed = await alice.post(`${ws(id)}/drafts/batch`, {
      changes: [
        { kind: "model", path: "clinics/daily_visits", deleted: true },
        { kind: "model", path: "clinics/weekly_visits", deleted: true },
        { kind: "folder", path: "clinics/folder", deleted: true },
        { kind: "folder", path: "clinics/folder", deleted: true },
      ],
    });
    expect(removed.status, JSON.stringify(removed.body)).toBe(200);
    expect(await drafts(id)).toEqual([]);
  });
});
