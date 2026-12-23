import { sql } from "@volvel/db";
import { type BundleManifest, bundleDigest } from "@volvel/manifest";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { lockAccess } from "./kernel/access-lock.js";
import { workspaceSchema } from "./kernel/data/apply.js";
import { type Client, putSeen, startTestApp, type TestApp } from "./testing.js";

/**
 * A preview deploys and takes it back, so it waits for the locks a deploy waits for. It waits a few
 * seconds at most, on the platform's database and on the one that holds the tenant's tables.
 */

const PASSWORD = "a-good-long-password";

describe.each([
  ["the instance's own database", false],
  ["a database location", true],
])("with the tables in %s", (_, tablesInOwnDatabase) => {
  let t: TestApp;
  let alice: Client;
  let tenant: string;
  let dev: string;
  let prod: string;
  const ws = (id = dev) => `/tenants/${tenant}/workspaces/${id}`;

  const columns = (more: object = {}) => ({ ref: { type: "text" }, ...more });
  const bundle = (more?: object) => {
    const visits: BundleManifest = {
      kind: "table",
      schemaVersion: 1,
      path: "visits",
      ownership: "code",
      body: { columns: columns(more) },
    };
    const unsigned = {
      formatVersion: 1 as const,
      sdkVersion: "0.5.0",
      core: { min: "0.0.0", below: "99.0.0" },
      manifests: [visits],
      code: "",
    };
    return { ...unsigned, digest: bundleDigest(unsigned) };
  };
  const upload = async (more?: object) =>
    (await alice.post(`${ws()}/bundles`, bundle(more))).body.id as string;
  const deploy = async (more?: object) => {
    const answer = await alice.post(`${ws()}/deployments`, { bundleId: await upload(more) });
    expect(answer.status, JSON.stringify(answer.body)).toBe(201);
  };

  /** Asks while something reads the table of a workspace, as a long query does. */
  async function whileRead(path: string, workspace: string, table: string) {
    const db = (await t.kernel.data.forTenant(tenant)).owner;
    const { physical_name } = await db
      .selectFrom("data_table")
      .select("physical_name")
      .where("workspace_id", "=", workspace)
      .where("name", "=", table)
      .executeTakeFirstOrThrow();
    const reading = await db.startTransaction().execute();
    await sql`select count(*) from ${sql.id(workspaceSchema(workspace), physical_name)}`.execute(
      reading,
    );
    const asked = alice.get(path);
    try {
      const seen = await Promise.race([
        asked,
        new Promise<null>((done) => setTimeout(() => done(null), 9_000)),
      ]);
      expect(seen, "the preview waited for the lock").not.toBeNull();
      return seen;
    } finally {
      await reading.rollback().execute();
      await asked;
    }
  }
  test("while someone changes the tenant's access", async () => {
    const id = await upload({ more: { type: "text" } });
    const drafted = await alice.put(`${ws()}/drafts/halls`, {
      kind: "table",
      schemaVersion: 1,
      body: { columns: columns() },
      create: true,
    });
    expect(drafted.status, JSON.stringify(drafted.body)).toBeLessThan(300);
    const other = await t.db.startTransaction().execute();
    await lockAccess(other, tenant, "exclusive");
    const asked = Promise.all([
      alice.get(`${ws()}/deployment-preview?bundleId=${id}`),
      alice.get(`${ws()}/promotion-preview`),
      alice.get(`${ws()}/changes/preview`),
    ]);
    try {
      const seen = await Promise.race([
        asked,
        new Promise<null>((done) => setTimeout(() => done(null), 9_000)),
      ]);
      expect(seen, "a preview waited for the lock").not.toBeNull();
      expect(seen?.map((one) => one.body)).toMatchObject([
        busy("this workspace"),
        busy("Prod"),
        // The check of drafts asks for no lock on access.
        { possible: true, refusal: null },
      ]);
    } finally {
      await other.rollback().execute();
      await asked;
    }
  }, 20_000);

  const busy = (place: string) => ({
    possible: false,
    refusal: {
      code: "busy",
      detail: `Another change to ${place} is in progress. Check again in a moment.`,
    },
    summary: null,
  });

  beforeAll(async () => {
    t = await startTestApp({ tablesInOwnDatabase });
    const role = await t.db
      .selectFrom("role")
      .select("id")
      .where("builtin", "=", true)
      .where("name", "=", "tenant_admin")
      .executeTakeFirstOrThrow();
    tenant = (await t.admin.post("/tenants", { slug: "acme", name: "acme" })).body.id;
    const grant = await t.admin.post(`/tenants/${tenant}/access-grants`, {
      reason: "Setup",
      roleId: role.id,
    });
    const member = await t.admin.post(`/tenants/${tenant}/members`, {
      email: "alice@acme.example",
      name: "alice",
      password: PASSWORD,
    });
    await t.admin.post(`/tenants/${tenant}/bindings`, {
      principalType: "member",
      principalId: member.body.id,
      roleId: role.id,
    });
    await t.admin.delete(`/tenants/${tenant}/access-grants/${grant.body.id}`);
    alice = await t.signIn("alice@acme.example", PASSWORD);
    const make = async (body: object) =>
      (await alice.post(`/tenants/${tenant}/workspaces`, body)).body.id as string;
    prod = await make({ slug: "prod", name: "Prod", type: "production" });
    dev = await make({ slug: "dev", name: "Dev", type: "dev", linkedWorkspaceId: prod });
    await deploy();
    const promoted = await alice.post(`${ws()}/promotions`);
    expect(promoted.status, JSON.stringify(promoted.body)).toBe(201);
  }, 60_000);
  afterAll(() => t?.stop());

  test("the preview of a deploy", async () => {
    const id = await upload({ more: { type: "text" } });
    const seen = await whileRead(`${ws()}/deployment-preview?bundleId=${id}`, dev, "visits");
    expect(seen?.body).toMatchObject(busy("this workspace"));
    // The lock is gone, so is the refusal.
    const after = await alice.get(`${ws()}/deployment-preview?bundleId=${id}`);
    expect(after.body).toMatchObject({ possible: true, refusal: null });
  }, 20_000);

  test("the preview of a promotion", async () => {
    await deploy({ more: { type: "text" } });
    const seen = await whileRead(`${ws()}/promotion-preview`, prod, "visits");
    expect(seen?.body).toMatchObject(busy("Prod"));
  }, 20_000);

  test("the preview of drafts", async () => {
    const body = (more: object = {}) => ({
      kind: "table",
      schemaVersion: 1,
      body: { columns: columns(more) },
    });
    const made = await alice.put(`${ws()}/drafts/rooms`, { ...body(), create: true });
    expect(made.status, JSON.stringify(made.body)).toBeLessThan(300);
    expect((await alice.post(`${ws()}/changes/deploy`, {})).status).toBeLessThan(300);
    const changed = await putSeen(alice, `${ws()}/drafts/rooms`, body({ more: { type: "text" } }));
    expect(changed.status, JSON.stringify(changed.body)).toBeLessThan(300);
    const seen = await whileRead(`${ws()}/changes/preview`, dev, "rooms");
    expect(seen?.body).toMatchObject(busy("this workspace"));
  }, 20_000);
});
