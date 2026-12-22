import { type Bundle, type BundleManifest, bundleDigest } from "@volvel/manifest";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { inRepository } from "./kernel/assistant/may.js";
import { mutate } from "./kernel/audit.js";
import { deployConsoleManaged, whatRuns } from "./kernel/authoring.js";
import type { WorkspaceRef } from "./kernel/http.js";
import { type Client, CORE_VERSION, startTestApp, type TestApp } from "./testing.js";

/**
 * Where a model is kept follows where it was last deployed from (#485): a deploy of the
 * repository's files, or a git sync pull, keeps it in the repository; a deploy of its draft keeps
 * it in the console. Other YAML-file kinds say "console" as before.
 */

const PASSWORD = "a-good-long-password";

let t: TestApp;
let tenant: string;
let alice: Client;
let made = 0;

// biome-ignore lint/suspicious/noExplicitAny: answers are inspected freely
type Any = any;
const ws = (id: string) => `/tenants/${tenant}/workspaces/${id}`;
const orders: BundleManifest = {
  kind: "table",
  schemaVersion: 1,
  path: "orders",
  ownership: "ui",
  body: { columns: { region: { type: "text" }, amount: { type: "number" } } },
};
const daily = (sql = "select region, sum(amount) as total from orders group by region\n") =>
  ({
    kind: "model",
    schemaVersion: 1,
    path: "sales/daily",
    ownership: "ui",
    body: { sql },
  }) satisfies BundleManifest;
const limit = (value: string): BundleManifest => ({
  kind: "variable",
  schemaVersion: 1,
  path: "limit",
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
    slug: `kept-${made}`,
    name: `Kept ${made}`,
    type: "dev",
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  return created.body.id;
}
/** What `volvel deploy` does: upload the bundle, then deploy it. */
async function deploy(id: string, manifests: BundleManifest[], extra: object = {}) {
  const uploaded = await alice.post(`${ws(id)}/bundles`, bundleOf(manifests));
  expect(uploaded.status, JSON.stringify(uploaded.body)).toBeLessThan(300);
  return alice.post(`${ws(id)}/deployments`, { bundleId: uploaded.body.id, ...extra });
}
/** A draft saved in the console and deployed. */
async function inConsole(id: string, manifest: BundleManifest) {
  const seen = await alice.get(`${ws(id)}/drafts/${manifest.path}`);
  const saved = await alice.put(`${ws(id)}/drafts/${manifest.path}`, {
    kind: manifest.kind,
    schemaVersion: 1,
    body: manifest.body,
    ...(seen.status === 200 ? { revision: seen.body.revision } : {}),
  });
  expect(saved.status, JSON.stringify(saved.body)).toBe(200);
  const done = await alice.post(`${ws(id)}/changes/deploy`, { paths: [manifest.path] });
  expect(done.status, JSON.stringify(done.body)).toBe(201);
}
const keptIn = async (id: string, path: string) =>
  ((await alice.get(`${ws(id)}/resources/${path}`)).body as Any).keptIn as string;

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

describe("a model deployed from the repository", () => {
  test("is kept in the repository; a table deployed with it is not, as before", async () => {
    const id = await workspace();
    const done = await deploy(id, [orders, daily()]);
    expect(done.status, JSON.stringify(done.body)).toBe(201);
    expect(await keptIn(id, "sales/daily")).toBe("repository");
    expect(await keptIn(id, "orders")).toBe("console");
    const listed = (await alice.get(`${ws(id)}/resources?kind=model`)).body.items as Any[];
    expect(listed.map((one) => [one.path, one.ownership, one.keptIn])).toEqual([
      ["sales/daily", "ui", "repository"],
    ]);
    // The assistant reads the same rule (#462).
    const row = await t.db
      .selectFrom("resource")
      .select(["ownership", "meta"])
      .where("workspace_id", "=", id)
      .where("path", "=", "sales/daily")
      .executeTakeFirstOrThrow();
    expect(inRepository(row)).toEqual({ file: undefined });
  });

  test("stays there through a console deploy of something else", async () => {
    const id = await workspace();
    expect((await deploy(id, [orders, daily()])).status).toBe(201);
    await inConsole(id, limit("5"));
    expect(await keptIn(id, "sales/daily")).toBe("repository");
  });

  test("taken over, its deployed draft keeps it in the console, and the next repository deploy is refused", async () => {
    const id = await workspace();
    expect((await deploy(id, [orders, daily()])).status).toBe(201);
    await inConsole(id, daily("select region, max(amount) as total from orders group by region\n"));
    expect(await keptIn(id, "sales/daily")).toBe("console");

    const refused = await deploy(id, [orders, daily()]);
    expect(refused.status, JSON.stringify(refused.body)).toBe(409);
    expect(refused.body.code).toBe("console_changed");
    expect((refused.body.errors as Any[]).map((one) => one.path)).toEqual(["sales/daily"]);
    // Forced, it is the repository's again.
    expect((await deploy(id, [orders, daily()], { force: true })).status).toBe(201);
    expect(await keptIn(id, "sales/daily")).toBe("repository");
  });

  test("moved from its file to code, nothing says a take-over was undone (#494)", async () => {
    const id = await workspace();
    expect((await deploy(id, [orders, daily()])).status).toBe(201);
    const moved = await deploy(id, [orders, { ...daily(), ownership: "code" }]);
    expect(moved.status, JSON.stringify(moved.body)).toBe(201);
    expect(JSON.stringify(moved.body.summary.warnings)).not.toMatch(/take-over/);
  });

  test("made in the console, it is kept in the console", async () => {
    const id = await workspace();
    expect((await deploy(id, [orders])).status).toBe(201);
    await inConsole(id, daily());
    expect(await keptIn(id, "sales/daily")).toBe("console");
  });

  test("a git sync pull keeps a model it changes in the repository, and leaves the rest as they were", async () => {
    const id = await workspace();
    expect((await deploy(id, [orders])).status).toBe(201);
    await inConsole(id, daily());
    const workspaceRef = (await t.db
      .selectFrom("workspace")
      .select(["id", "tenant_id as tenantId", "slug", "type"])
      .where("id", "=", id)
      .executeTakeFirstOrThrow()) as unknown as WorkspaceRef;
    const principal = { type: "system" as const, id: null };
    const pull = async (manifests: BundleManifest[]) => {
      const ran = await whatRuns(t.db, id);
      return await mutate(t.db, { principal } as never, (trx, audit) =>
        deployConsoleManaged(
          t.kernel,
          trx,
          audit,
          workspaceRef,
          principal as never,
          manifests,
          "Pulled from the branch",
          [],
          ran,
        ),
      );
    };
    // Unchanged on the branch: it stays the console's.
    await pull([orders, daily()]);
    expect(await keptIn(id, "sales/daily")).toBe("console");
    // Changed on the branch: the repository's.
    await pull([orders, daily("select region from orders\n")]);
    expect(await keptIn(id, "sales/daily")).toBe("repository");
  });

  test("search says where a model is kept", async () => {
    const id = await workspace();
    expect((await deploy(id, [orders, daily()])).status).toBe(201);
    const found = (await alice.get(`/tenants/${tenant}/search?q=sales%2Fdaily&workspace=${id}`))
      .body.items as Any[];
    expect(found.find((one) => one.ref === "sales/daily")).toMatchObject({
      kind: "model",
      keptIn: "repository",
    });
  });
});
