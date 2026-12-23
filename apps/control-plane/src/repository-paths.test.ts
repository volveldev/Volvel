import { newId, sql } from "@volvel/db";
import { type Bundle, type BundleManifest, bundleDigest } from "@volvel/manifest";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { type Client, CORE_VERSION, startTestApp, type TestApp } from "./testing.js";

const PASSWORD = "a-good-long-password";
const PASSPHRASE = "correct horse battery staple";
let t: TestApp;
let tenant: string;
let workspace: string;
let alice: Client;

const base = () => `/tenants/${tenant}/workspaces/${workspace}`;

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

const limit = (path: string, file: string): BundleManifest => ({
  kind: "variable",
  schemaVersion: 1,
  path,
  ownership: "ui",
  body: { default: "1" },
  source: { file, generated: false },
});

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
    name: "Alice",
    password: PASSWORD,
  });
  await t.admin.post(`/tenants/${tenant}/bindings`, {
    principalType: "member",
    principalId: member.body.id,
    roleId: roles.tenant_admin,
  });
  await t.admin.delete(`/tenants/${tenant}/access-grants/${grant.body.id}`);
  alice = await t.signIn("alice@acme.example", PASSWORD);
  workspace = (
    await alice.post(`/tenants/${tenant}/workspaces`, { slug: "dev", name: "Dev", type: "dev" })
  ).body.id;
}, 60_000);

afterAll(async () => {
  await t?.stop();
});

describe("a resource's file is a path inside the repository", () => {
  test("a bundle whose resource file leads out of the repository is refused", async () => {
    for (const file of [
      "../../outside/limit.variable.yaml",
      "/home/outside/limit.variable.yaml",
      "src\\..\\..\\limit.variable.yaml",
      "C:/outside/limit.variable.yaml",
    ]) {
      const uploaded = await alice.post(
        `${base()}/bundles`,
        bundleOf([limit("lending/limit", file)]),
      );
      expect(uploaded.status, file).toBe(400);
      expect(uploaded.body.errors, file).toEqual([
        expect.objectContaining({ path: "/body/manifests/0/source/file" }),
      ]);
    }
    const kept = await alice.post(
      `${base()}/bundles`,
      bundleOf([limit("lending/limit", "src/lending/limit.variable.yaml")]),
    );
    expect(kept.status, JSON.stringify(kept.body)).toBe(201);
  });

  test("one stored with a path that leads out is written in the console's folder, by a pull and git sync alike", async () => {
    const uploaded = await alice.post(
      `${base()}/bundles`,
      bundleOf([
        limit("lending/limit", "src/lending/limit.variable.yaml"),
        limit("lending/stray", "src/lending/stray.variable.yaml"),
      ]),
    );
    expect(uploaded.status, JSON.stringify(uploaded.body)).toBe(201);
    const deployed = await alice.post(`${base()}/deployments`, { bundleId: uploaded.body.id });
    expect(deployed.status, JSON.stringify(deployed.body)).toBeLessThan(300);
    // As a row stored before a resource's file had to be a path inside the repository.
    await sql`update resource set meta = jsonb_set(meta, '{source,file}', '"../../outside/stray.variable.yaml"')
      where workspace_id = ${workspace} and path = 'lending/stray'`.execute(t.db);

    const files = await alice.get(`${base()}/resource-files`);
    expect(files.status).toBe(200);
    expect(files.body.elsewhere.map((file: { path: string }) => file.path)).toEqual([
      "src/lending/limit.variable.yaml",
    ]);
    expect(files.body.files.map((file: { path: string }) => file.path)).toContain(
      "lending/stray.variable.yaml",
    );
    expect(JSON.stringify(files.body)).not.toContain("outside");
  });

  test("a workspace whose deployed bundle holds such a path still deploys from the console", async () => {
    const uploaded = await alice.post(
      `${base()}/bundles`,
      bundleOf([
        limit("lending/limit", "src/lending/limit.variable.yaml"),
        limit("lending/hooked", "src/lending/hooked.variable.yaml"),
      ]),
    );
    expect(uploaded.status, JSON.stringify(uploaded.body)).toBe(201);
    // As a bundle stored before a resource's file had to be a path inside the repository.
    const row = await t.db
      .selectFrom("bundle")
      .selectAll()
      .where("id", "=", uploaded.body.id)
      .executeTakeFirstOrThrow();
    const { digest: _digest, ...stored } = JSON.parse(
      (await t.kernel.storage.get(row.storage_key)).toString("utf8"),
    ) as Bundle;
    const unsigned = {
      ...stored,
      manifests: stored.manifests.map((manifest) =>
        manifest.path === "lending/hooked"
          ? { ...manifest, source: { file: ".git/hooks/hooked.variable.yaml", generated: false } }
          : manifest,
      ),
    };
    const digest = bundleDigest(unsigned);
    const older = {
      ...row,
      id: newId(),
      version: row.version + 1,
      digest,
      console_changes: null,
    };
    older.storage_key = `${row.storage_key}-${older.id}`;
    await t.kernel.storage.put(
      older.storage_key,
      JSON.stringify({ ...unsigned, digest }),
      "application/json",
    );
    await t.db.insertInto("bundle").values(older).execute();
    const deployed = await alice.post(`${base()}/deployments`, { bundleId: older.id });
    expect(deployed.status, JSON.stringify(deployed.body)).toBeLessThan(300);

    const saved = await alice.put(`${base()}/drafts/lending/other`, {
      kind: "variable",
      schemaVersion: 1,
      body: { default: "2" },
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    const fromConsole = await alice.post(`${base()}/changes/deploy`, {});
    expect(fromConsole.status, JSON.stringify(fromConsole.body)).toBe(201);
    const files = await alice.get(`${base()}/resource-files`);
    expect(files.body.files.map((file: { path: string }) => file.path)).toEqual([
      "lending/hooked.variable.yaml",
      "lending/other.variable.yaml",
    ]);
    expect(files.body.elsewhere.map((file: { path: string }) => file.path)).toEqual([
      "src/lending/limit.variable.yaml",
    ]);
    expect(JSON.stringify(files.body)).not.toContain(".git");
  });
});

describe("an export that holds such a path", () => {
  test("is imported, and the resource is the console's file", async () => {
    // As a row stored before a resource's file had to be one a build finds.
    await sql`update resource set meta = jsonb_set(meta, '{source}', '{"file": ".git/hooks/hooked.variable.yaml", "generated": false}')
      where workspace_id = ${workspace} and path = 'lending/hooked'`.execute(t.db);
    const exported = await alice.post(`/tenants/${tenant}/exports`, { passphrase: PASSPHRASE });
    expect(exported.status, JSON.stringify(exported.body)).toBe(200);
    const other = await startTestApp({ version: CORE_VERSION });
    try {
      const imported = await other.admin.upload(
        "/instance/tenant-imports",
        exported.bytes,
        "application/x-tar",
        { "x-export-passphrase": PASSPHRASE },
      );
      expect(imported.status, JSON.stringify(imported.body)).toBe(201);
      const roles = Object.fromEntries(
        (
          await other.db
            .selectFrom("role")
            .select(["id", "name"])
            .where("builtin", "=", true)
            .execute()
        ).map((role) => [role.name, role.id]),
      );
      await other.admin.post(`/tenants/${tenant}/access-grants`, {
        reason: "Read the imported workspace",
        roleId: roles.tenant_admin,
      });
      const files = await other.admin.get(`${base()}/resource-files`);
      expect(files.status, JSON.stringify(files.body)).toBe(200);
      expect(files.body.files.map((file: { path: string }) => file.path)).toEqual(
        expect.arrayContaining(["lending/hooked.variable.yaml"]),
      );
      expect(JSON.stringify(files.body)).not.toMatch(/outside|\.git\//);
      const hooked = await other.admin.get(`${base()}/resources/lending/hooked`);
      expect(hooked.status, JSON.stringify(hooked.body)).toBe(200);
      expect(hooked.body.definedIn).toBeNull();
    } finally {
      await other.stop();
    }
  }, 120_000);
});
