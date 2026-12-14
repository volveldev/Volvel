import { newId } from "@volvel/db";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { type Client, startTestApp, type TestApp } from "./testing.js";

const PASSWORD = "a-good-long-password";

let t: TestApp;
let tenant: string;
let dev: string;
let prod: string;
let alice: Client; // tenant admin
let dora: Client; // developer in dev only
let fred: Client; // may read flows, and nothing else
let runId: string;

/** Resources written straight into the workspace, as a deploy would leave them. */
async function resources(
  workspace: string,
  list: { kind: string; path: string; body?: object; title?: string }[],
) {
  const rows = list.map((one) => ({
    id: newId(),
    tenant_id: tenant,
    workspace_id: workspace,
    kind: one.kind,
    schema_version: 1,
    key: one.path,
    path: one.path,
    title: one.title ?? null,
    ownership: "code" as const,
    version: 1,
    body: JSON.stringify(one.body ?? {}),
    updated_at: new Date(),
  }));
  for (let start = 0; start < rows.length; start += 1000) {
    await t.db
      .insertInto("resource")
      .values(rows.slice(start, start + 1000) as never)
      .execute();
  }
}

const search = (as: Client, q: string, more = "") =>
  as.get(`/tenants/${tenant}/search?q=${encodeURIComponent(q)}&workspace=${dev}${more}`);
const found = (body: { items: { kind: string; ref: string; workspaceSlug: string | null }[] }) =>
  body.items.map((one) => `${one.kind} ${one.workspaceSlug}/${one.ref}`);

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
  const member = async (email: string, name: string) =>
    (await t.admin.post(`/tenants/${tenant}/members`, { email, name, password: PASSWORD })).body
      .id as string;
  const aliceId = await member("alice@acme.example", "Alice Archer");
  await t.admin.post(`/tenants/${tenant}/bindings`, {
    principalType: "member",
    principalId: aliceId,
    roleId: roles.tenant_admin,
  });
  const doraId = await member("dora@acme.example", "Dora Dev");
  const fredId = await member("fred@acme.example", "Fred Flows");
  await t.admin.delete(`/tenants/${tenant}/access-grants/${grant.body.id}`);
  alice = await t.signIn("alice@acme.example", PASSWORD);
  dev = (
    await alice.post(`/tenants/${tenant}/workspaces`, { slug: "dev", name: "Dev", type: "dev" })
  ).body.id;
  prod = (
    await alice.post(`/tenants/${tenant}/workspaces`, {
      slug: "main",
      name: "Main",
      type: "production",
    })
  ).body.id;
  await alice.post(`/tenants/${tenant}/bindings`, {
    workspaceId: dev,
    principalType: "member",
    principalId: doraId,
    roleId: roles.developer,
  });
  const flowsOnly = await alice.post(`/tenants/${tenant}/roles`, {
    name: "flow_reader",
    permissions: ["flow:read"],
  });
  expect(flowsOnly.status, JSON.stringify(flowsOnly.body)).toBe(201);
  await alice.post(`/tenants/${tenant}/bindings`, {
    principalType: "member",
    principalId: fredId,
    roleId: flowsOnly.body.id,
  });
  dora = await t.signIn("dora@acme.example", PASSWORD);
  fred = await t.signIn("fred@acme.example", PASSWORD);

  for (const workspace of [dev, prod]) {
    await resources(workspace, [
      { kind: "script", path: "reminders/send", body: { description: "Texts a reminder" } },
      { kind: "schedule", path: "reminders/hourly" },
      { kind: "flow", path: "reminders/chase" },
      { kind: "script", path: "orders/sync" },
      { kind: "connection", path: "sms" },
    ]);
  }
  // Two thousand more, so that the time a search takes means something.
  await resources(
    dev,
    Array.from({ length: 2000 }, (_, index) => ({
      kind: ["script", "flow", "table", "event"][index % 4] as string,
      path: `area${index % 40}/thing-${index}`,
    })),
  );
  runId = newId();
  const bundle = newId();
  await t.db
    .insertInto("bundle")
    .values({
      id: bundle,
      tenant_id: tenant,
      workspace_id: dev,
      version: 1,
      digest: "0".repeat(64),
      sdk_version: "0.5.0",
      core_min: "0.0.0",
      core_below: "99.0.0",
      storage_key: "k",
      size_bytes: 1,
      manifest_count: 0,
      created_by_type: "system",
    })
    .execute();
  await t.db
    .insertInto("run")
    .values({
      id: runId,
      tenant_id: tenant,
      workspace_id: dev,
      resource_id: newId(),
      script_path: "reminders/send",
      bundle_id: bundle,
      status: "failed",
      max_attempts: 1,
      trigger_type: "manual",
      trigger_detail: JSON.stringify({}),
      started_by_type: "system",
      idempotency_key: runId,
      tags: ["clinic:fernhill"],
      finished_at: new Date(),
    } as never)
    .execute();
}, 120_000);

afterAll(async () => {
  await t.stop();
});

describe("searching a tenant", () => {
  test("a name finds the script, the schedule and the flow, the current workspace first", async () => {
    const answer = await search(alice, "reminders");
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    // Within a workspace, the shorter path is the closer match.
    // The folder first, as it matches by its own path whole (decision 0031, section 11).
    expect(found(answer.body)).toEqual([
      "folder dev/reminders",
      "script dev/reminders/send",
      "flow dev/reminders/chase",
      "schedule dev/reminders/hourly",
      "folder main/reminders",
      "script main/reminders/send",
      "flow main/reminders/chase",
      "schedule main/reminders/hourly",
    ]);
    expect(answer.body.items[1]).toMatchObject({
      title: "reminders/send",
      path: "reminders/send",
      hint: "In reminders · Texts a reminder",
    });
    // An exact path comes first; a word anywhere in a path is found too.
    expect(found((await search(alice, "orders/sync")).body)[0]).toBe("script dev/orders/sync");
    expect(found((await search(alice, "SEND")).body)).toContain("script dev/reminders/send");
    // `%` and `_` are only themselves.
    expect((await search(alice, "%")).body.items).toEqual([]);
  });

  test("a typo still finds it, below what matches as typed (#733)", async () => {
    // "remnders" is in no path: the database's loose cut still reaches the candidates, and they
    // are ranked as the console ranks them.
    expect(found((await search(alice, "remnders")).body)).toEqual([
      "folder dev/reminders",
      "script dev/reminders/send",
      "flow dev/reminders/chase",
      "schedule dev/reminders/hourly",
      "folder main/reminders",
      "script main/reminders/send",
      "flow main/reminders/chase",
      "schedule main/reminders/hourly",
    ]);
    expect(found((await search(alice, "ordrs/snyc")).body)[0]).toBe("script dev/orders/sync");
    expect((await search(alice, "zzzqqq")).body.items).toEqual([]);
  });

  test("only what each member may read is found", async () => {
    // A developer of dev finds dev's, and nothing of production's.
    expect(found((await search(dora, "reminders")).body)).toEqual([
      "folder dev/reminders",
      "script dev/reminders/send",
      "flow dev/reminders/chase",
      "schedule dev/reminders/hourly",
    ]);
    // Someone who may read flows only finds flows, and the folders they are in.
    expect(found((await search(fred, "reminders")).body)).toEqual([
      "folder dev/reminders",
      "flow dev/reminders/chase",
      "folder main/reminders",
      "flow main/reminders/chase",
    ]);
    // Nor does anyone find another tenant's.
    const other = (await t.admin.post("/tenants", { slug: "globex", name: "Globex" })).body.id;
    expect((await alice.get(`/tenants/${other}/search?q=reminders`)).body.items ?? []).toEqual([]);
  });

  test("a run is found by its ID, the start of it, the 8-character tail Runs shows, or a tag", async () => {
    for (const q of [
      runId,
      runId.slice(0, 8),
      runId.slice(0, 13),
      runId.slice(-8),
      runId.slice(-8).toUpperCase(),
      "tag:clinic:fernhill",
    ]) {
      const answer = (await search(alice, q, "&only=runs")).body;
      expect(answer.items, q).toEqual([
        expect.objectContaining({
          kind: "run",
          id: runId,
          workspaceId: dev,
          title: "reminders/send",
          // Its status alone: the kind is said once, by `kind` (#494).
          hint: "failed",
        }),
      ]);
    }
    expect((await search(alice, runId.slice(0, 6), "&only=runs")).body.items).toEqual([]);
    // A tail is the last 8 alone: 7 or 9 characters of it are not taken for one.
    expect((await search(alice, runId.slice(-7), "&only=runs")).body.items).toEqual([]);
    // Without "only", as the palette asks, the run is found by its tail too (#491).
    expect(
      (await search(alice, runId.slice(-8))).body.items.map((one: { id: string }) => one.id),
    ).toContain(runId);
    // Someone who may not read runs does not find it.
    expect((await search(fred, runId, "&only=runs")).body.items).toEqual([]);
  });

  test("people only when asked, and only for those who may read them", async () => {
    expect(found((await search(alice, "dora", "&only=people")).body)).toEqual([
      expect.stringMatching(/^member null\//),
    ]);
    expect((await search(alice, "dora")).body.items).toEqual([]);
    expect((await search(fred, "dora", "&only=people")).body.items).toEqual([]);
  });

  test("variables, saved queries, data sources and secrets are found too, by those who may read each (SHL-13)", async () => {
    await resources(dev, [
      { kind: "variable", path: "zeta/region", body: { description: "Where we sell" } },
      { kind: "query", path: "zeta/late-orders", body: { sql: "select 1" } },
      { kind: "data_source", path: "zeta/warehouse" },
    ]);
    await t.db
      .insertInto("secret")
      .values({
        id: newId(),
        tenant_id: tenant,
        workspace_id: dev,
        name: "ZETA_API_TOKEN",
        ciphertext: Buffer.from("sealed"),
        updated_at: new Date(),
      } as never)
      .execute();
    expect(found((await search(alice, "zeta")).body).sort()).toEqual([
      "data_source dev/zeta/warehouse",
      "folder dev/zeta",
      "query dev/zeta/late-orders",
      "secret dev/ZETA_API_TOKEN",
      "variable dev/zeta/region",
    ]);
    // Someone who may read flows only finds none of them, nor the secret's name.
    expect((await search(fred, "zeta")).body.items).toEqual([]);
  });

  test("it answers quickly over two thousand resources", async () => {
    await search(alice, "thing-1999");
    const times: number[] = [];
    for (let i = 0; i < 5; i++) {
      const at = performance.now();
      const answer = await search(alice, i % 2 ? "area7" : "thing-17");
      times.push(performance.now() - at);
      expect(answer.body.items.length).toBeGreaterThan(0);
    }
    times.sort((a, b) => a - b);
    // The median, through the whole stack: authentication, the query, the permission checks.
    expect(times[2]).toBeLessThan(100);
  });
});

describe("what a member opened last", () => {
  test("is kept for them alone, newest first, without an audit entry, and leaves out what is gone", async () => {
    const audits = async () =>
      Number(
        (
          await t.db
            .selectFrom("audit_entry")
            .select((eb) => eb.fn.countAll().as("n"))
            .executeTakeFirstOrThrow()
        ).n,
      );
    const before = await audits();
    const keep = (body: object) => alice.put("/me/recent-items", { tenantId: tenant, ...body });
    expect((await keep({ workspaceId: dev, kind: "script", ref: "reminders/send" })).status).toBe(
      204,
    );
    expect((await keep({ workspaceId: dev, kind: "run", ref: runId })).status).toBe(204);
    expect((await keep({ workspaceId: dev, kind: "flow", ref: "no/longer" })).status).toBe(204);
    expect(await audits()).toBe(before);
    const items = (await alice.get(`/me/recent-items?tenant=${tenant}`)).body.items;
    expect(items.map((one: { kind: string; ref: string }) => `${one.kind} ${one.ref}`)).toEqual([
      `run ${runId}`,
      "script reminders/send",
    ]);
    expect(items[0]).toMatchObject({ title: "reminders/send", workspaceSlug: "dev" });
    // Someone else's are their own.
    expect((await dora.get(`/me/recent-items?tenant=${tenant}`)).body.items).toEqual([]);
    // Twenty are kept.
    for (let i = 0; i < 25; i++)
      await keep({ workspaceId: dev, kind: "script", ref: `area1/thing-${i}` });
    const kept = await t.db
      .selectFrom("member_recent_item")
      .select((eb) => eb.fn.countAll().as("n"))
      .executeTakeFirstOrThrow();
    expect(Number(kept.n)).toBe(20);
  });

  test("a page, a variable, a saved query and a data source are remembered too (SHL-13)", async () => {
    for (const [kind, ref] of [
      ["doc", "guides/start"],
      ["variable", "zeta/region"],
      ["query", "zeta/late-orders"],
      ["data_source", "zeta/warehouse"],
    ]) {
      const kept = await alice.put("/me/recent-items", {
        tenantId: tenant,
        workspaceId: dev,
        kind,
        ref,
      });
      expect(kept.status, `${kind}: ${JSON.stringify(kept.body)}`).toBe(204);
    }
    await resources(dev, [{ kind: "doc", path: "guides/start" }]);
    const recent = (await alice.get(`/me/recent-items?tenant=${tenant}`)).body.items;
    expect(recent.map((one: { kind: string }) => one.kind).slice(0, 4)).toEqual(
      expect.arrayContaining(["doc", "variable", "query", "data_source"]),
    );
  });
});

describe("folders, by their titles (decision 0031, section 11)", () => {
  beforeAll(async () => {
    await resources(dev, [
      {
        kind: "folder",
        path: "stockroom/folder",
        title: "Inventory",
        body: { description: "Stock at each clinic" },
      },
      { kind: "flow", path: "stockroom/reorder", title: "Reorder stock" },
      { kind: "script", path: "stockroom/count" },
      { kind: "table", path: "stocktake" },
      { kind: "folder", path: "stockroom/shelves/folder", title: "Shelves" },
      { kind: "script", path: "stockroom/shelves/label" },
    ]);
  });

  test("a folder is found by its title, first, then what is in it, with its path and its folder", async () => {
    const answer = await search(alice, "inventory");
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    // What is in it is found by its title, weighed less: the folder under it first, as folders
    // are listed before resources that score the same.
    expect(found(answer.body)).toEqual([
      "folder dev/stockroom",
      "folder dev/stockroom/shelves",
      "flow dev/stockroom/reorder",
      "script dev/stockroom/count",
      "script dev/stockroom/shelves/label",
    ]);
    expect(answer.body.items[0]).toMatchObject({
      kind: "folder",
      ref: "stockroom",
      path: "stockroom",
      title: "Inventory",
      folder: "",
      folderTitle: null,
      hint: "Stock at each clinic",
    });
    // A resource shows its own title, its path beside it, and its folder's title first in the hint.
    expect(answer.body.items[2]).toMatchObject({
      title: "Reorder stock",
      path: "stockroom/reorder",
      folder: "stockroom",
      folderTitle: "Inventory",
      hint: "In Inventory",
    });
    // One without a title shows its path.
    expect(answer.body.items[3]).toMatchObject({ title: "stockroom/count", hint: "In Inventory" });
    expect(answer.body.items[1]).toMatchObject({ title: "Shelves", hint: "In Inventory" });
  });

  test("a title and a path weigh the same; a folder's title less", async () => {
    // By its path, the folder comes first, then what is in it.
    expect(found((await search(alice, "stockroom")).body)[0]).toBe("folder dev/stockroom");
    // By its own title, a resource comes before what is found by its folder's title.
    expect(found((await search(alice, "reorder")).body)[0]).toBe("flow dev/stockroom/reorder");
    expect(found((await search(alice, "shelves")).body)).toEqual([
      "folder dev/stockroom/shelves",
      "script dev/stockroom/shelves/label",
    ]);
  });

  test("a folder is found only by who may read what is in it", async () => {
    // Fred reads flows alone: the folder of the flow he reads, and the flow.
    expect(found((await search(fred, "inventory")).body)).toEqual([
      "folder dev/stockroom",
      "flow dev/stockroom/reorder",
    ]);
  });

  test("a recent folder is kept with its title, and a resource with its own", async () => {
    const keep = (body: object) =>
      alice.put("/me/recent-items", { tenantId: tenant, workspaceId: dev, ...body });
    expect((await keep({ kind: "folder", ref: "stockroom" })).status).toBe(204);
    expect((await keep({ kind: "flow", ref: "stockroom/reorder" })).status).toBe(204);
    expect((await keep({ kind: "folder", ref: "nothing-here" })).status).toBe(204);
    const items = (await alice.get(`/me/recent-items?tenant=${tenant}`)).body.items;
    expect(items.slice(0, 2)).toMatchObject([
      { kind: "flow", ref: "stockroom/reorder", title: "Reorder stock", path: "stockroom/reorder" },
      { kind: "folder", ref: "stockroom", title: "Inventory", path: "stockroom" },
    ]);
    // A folder with nothing in it is gone.
    expect(items.some((one: { ref: string }) => one.ref === "nothing-here")).toBe(false);
  });
});
