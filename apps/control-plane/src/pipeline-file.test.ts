import { setTimeout as sleep } from "node:timers/promises";
import {
  type Bundle,
  type BundleManifest,
  bundleDigest,
  parseResourceFiles,
  platformKinds,
  renderResourceFiles,
} from "@volvel/manifest";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { type Client, CORE_VERSION, startTestApp, type TestApp } from "./testing.js";

/**
 * A pipeline's optional file, `pipeline.yaml` in the folder of its models (#668, decision 0027):
 * deployed from the repository and from the console, said by the graph and the status answers,
 * pulled as the same bytes as one written by hand, and carried by a rollback, a clone, an export
 * and a rename of its folder.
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
const pipeline = (description: string, path = "vetbase"): BundleManifest => ({
  kind: "pipeline",
  schemaVersion: 1,
  path,
  ownership: "ui",
  body: { description },
});
/** The file a person writes by hand, as the CLI would write it. */
const HAND_WRITTEN =
  "schemaVersion: 1\nbody:\n  description: Copies VetBase visits each night, then counts them per clinic.\n";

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

describe("a repository with vetbase/pipeline.yaml", () => {
  test("deploys, and the graph and the status say each pipeline's description and where its file is kept", async () => {
    const id = await workspace();
    const files = fromFiles([{ path: "vetbase/pipeline.yaml", content: HAND_WRITTEN }]);
    const done = await deploy(id, [...STARTING, ...files]);
    expect(done.status, JSON.stringify(done.body)).toBe(201);

    const graph = (await alice.get(`${ws(id)}/models/graph`)).body as Any;
    expect(graph.pipelines).toEqual([
      { path: "lab", description: null, file: false, keptIn: null, draft: false },
      {
        path: "vetbase",
        description: "Copies VetBase visits each night, then counts them per clinic.",
        file: true,
        keptIn: "repository",
        draft: false,
      },
    ]);
    const status = (await alice.get(`${ws(id)}/models/status`)).body as Any;
    expect(status.pipelines).toEqual(graph.pipelines);
    const one = (await alice.get(`${ws(id)}/models/status?model=vetbase/daily_visits`)).body as Any;
    expect(one.pipelines.map((entry: Any) => entry.path)).toEqual(["vetbase"]);

    const listed = (await alice.get(`${ws(id)}/resources?kind=pipeline`)).body.items as Any[];
    expect(listed.map((entry) => [entry.path, entry.ownership, entry.keptIn])).toEqual([
      ["vetbase", "ui", "repository"],
    ]);
  });

  test("a folder with no pipeline.yaml deploys and lists as before", async () => {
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

  test("a pipeline.yaml with no models, or with a key it does not have, is refused in the CLI's words", async () => {
    const id = await workspace();
    const lone = await deploy(id, [...STARTING, pipeline("Supplies.", "supplies")]);
    expect(lone.status, JSON.stringify(lone.body)).toBe(400);
    expect(JSON.stringify(lone.body)).toContain(
      "supplies has a pipeline.yaml and no models. Add a model, or remove the file.",
    );
    const extra = await deploy(id, [
      ...STARTING,
      { ...pipeline("Visits."), body: { description: "Visits.", schedule: "daily" } },
    ]);
    expect(extra.status, JSON.stringify(extra.body)).toBe(400);
    // The refusal names the resource as its path, and says the rest as its message.
    expect((extra.body.errors as Any[]).map((one) => `${one.path}: ${one.message}`)).toContain(
      "vetbase (pipeline): /body must NOT have additional properties (schedule)",
    );
  });
});

describe("a description written in the console", () => {
  test("is a draft the graph shows, the deploy review lists, and a pull gives as the hand-written file's bytes", async () => {
    const id = await workspace();
    expect((await deploy(id, STARTING)).status).toBe(201);
    const saved = await alice.put(`${ws(id)}/drafts/vetbase`, {
      kind: "pipeline",
      schemaVersion: 1,
      body: { description: "Copies VetBase visits each night, then counts them per clinic." },
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);

    const drafted = (await alice.get(`${ws(id)}/models/graph?drafts=true`)).body as Any;
    expect(drafted.pipelines.find((one: Any) => one.path === "vetbase")).toMatchObject({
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
      expect.objectContaining({ kind: "pipeline", path: "vetbase" }),
    );

    const pulled = (await alice.get(`${ws(id)}/resource-files`)).body as Any;
    const file = pulled.files.find((one: Any) => one.path === "vetbase/pipeline.yaml");
    expect(file?.content).toBe(HAND_WRITTEN);
    // The CLI writes the same bytes for the same resource.
    expect(
      renderResourceFiles(
        fromFiles([{ path: "vetbase/pipeline.yaml", content: HAND_WRITTEN }]),
        platformKinds,
      ),
    ).toEqual([{ path: "vetbase/pipeline.yaml", content: file.content }]);

    const done = await alice.post(`${ws(id)}/changes/deploy`, { paths: ["vetbase"] });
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
    const seen = await alice.get(`${ws(id)}/drafts/vetbase`);
    const saved = await alice.put(`${ws(id)}/drafts/vetbase`, {
      kind: "pipeline",
      schemaVersion: 1,
      body: { description: "Visits, counted." },
      ...(seen.status === 200 ? { revision: seen.body.revision } : {}),
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect((await alice.post(`${ws(id)}/changes/deploy`, { paths: ["vetbase"] })).status).toBe(201);
    const kept = async (path: string) =>
      ((await alice.get(`${ws(id)}/resources/${path}`)).body as Any).keptIn as string;
    expect(await kept("vetbase")).toBe("console");
    expect(await kept("vetbase/daily_visits")).toBe("repository");

    const refused = await deploy(id, [...STARTING, pipeline("Visits.")]);
    expect(refused.status, JSON.stringify(refused.body)).toBe(409);
    expect(refused.body.code).toBe("console_changed");
    expect((refused.body.errors as Any[]).map((one) => one.path)).toEqual(["vetbase"]);
  });
});

describe("what carries a pipeline's file", () => {
  test("a rollback restores the description it had", async () => {
    const id = await workspace();
    const first = await deploy(id, [...STARTING, pipeline("Visits.")]);
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    const firstBundle = (await alice.get(`${ws(id)}/deployments`)).body.items[0].bundleId as string;
    expect((await deploy(id, [...STARTING, pipeline("Visits, counted.")])).status).toBe(201);
    const back = await alice.post(`${ws(id)}/deployments`, { bundleId: firstBundle });
    expect(back.status, JSON.stringify(back.body)).toBe(201);
    expect((await alice.get(`${ws(id)}/resources/vetbase`)).body.body).toEqual({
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
        .where("resource.kind", "=", "pipeline")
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
        { kind: "pipeline", path: "vetbase", to: "clinics", body: { description: "Visits." } },
      ],
    });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect(moved.body.paths).toEqual(["clinics/daily_visits", "clinics"]);
    const pulled = (await alice.get(`${ws(id)}/resource-files`)).body as Any;
    expect(pulled.files.map((one: Any) => one.path)).toContain("clinics/pipeline.yaml");
    expect(pulled.files.map((one: Any) => one.path)).not.toContain("vetbase/pipeline.yaml");

    const done = await alice.post(`${ws(id)}/changes/deploy`, {
      paths: ["clinics/daily_visits", "clinics"],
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
