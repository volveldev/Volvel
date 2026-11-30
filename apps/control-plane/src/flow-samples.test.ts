import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { MAX_SAMPLE_BYTES, MAX_SAMPLES_PER_START } from "./routes/flow-samples.js";
import { type Client, CORE_VERSION, startTestApp, type TestApp } from "./testing.js";

const PASSWORD = "a-good-long-password";
const PASSPHRASE = "a long passphrase for the export";

let t: TestApp;
let tenant: string;
let dev: string;
let alice: Client; // tenant admin
let eve: Client; // a member with no part in the workspace
let devon: Client; // a developer: builds flows (resource:write), no flow:write
let vic: Client; // a viewer: reads everything

const ws = () => `/tenants/${tenant}/workspaces/${dev}`;
const object = (properties: Record<string, object> = {}, required: string[] = []) => ({
  type: "object",
  properties,
  required,
});

/** Two starts, one with a schema; a set step after the first. */
const flowBody = (first = "start") => ({
  description: "",
  nodes: {
    [first]: {
      type: "trigger",
      key: "start",
      trigger: {
        type: "manual",
        input: object({ sku: { type: "string" }, password: { type: "string" } }, ["sku"]),
      },
    },
    other: { type: "trigger", trigger: { type: "manual" } },
    done: { type: "set", values: { ordered: "trigger.sku" } },
  },
  edges: [{ from: first, to: "done" }],
});

const draft = async (path: string, body: Record<string, unknown>, extra: object = {}) => {
  const seen = await alice.get(`${ws()}/drafts/${path}`);
  return alice.put(`${ws()}/drafts/${path}`, {
    kind: "flow",
    schemaVersion: 1,
    body,
    ...(seen.status === 200 ? { revision: seen.body.revision } : {}),
    ...extra,
  });
};
const samples = (flow: string, start: string, as = alice) =>
  as.get(
    `${ws()}/flow-samples?flow=${encodeURIComponent(flow)}&start=${encodeURIComponent(start)}`,
  );
const keep = (body: object, as = alice) => as.post(`${ws()}/flow-samples`, body);

async function testRun(flow: string, input: unknown) {
  const started = await alice.post(`${ws()}/test-runs`, { flow, input });
  expect(started.status, JSON.stringify(started.body)).toBe(201);
  for (let i = 0; i < 100; i++) {
    const run = (await alice.get(`${ws()}/flow-runs/${started.body.runId}`)).body;
    if (run.status !== "running") break;
    await sleep(100);
  }
  return started.body.runId as string;
}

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
  const member = async (email: string) =>
    (await t.admin.post(`/tenants/${tenant}/members`, { email, name: email, password: PASSWORD }))
      .body.id as string;
  await t.admin.post(`/tenants/${tenant}/bindings`, {
    principalType: "member",
    principalId: await member("alice@acme.example"),
    roleId: roles.tenant_admin,
  });
  await member("eve@acme.example");
  for (const [email, role] of [
    ["devon@acme.example", roles.developer],
    ["vic@acme.example", roles.viewer],
  ] as const) {
    await t.admin.post(`/tenants/${tenant}/bindings`, {
      principalType: "member",
      principalId: await member(email),
      roleId: role,
    });
  }
  await t.admin.delete(`/tenants/${tenant}/access-grants/${grant.body.id}`);
  alice = await t.signIn("alice@acme.example", PASSWORD);
  eve = await t.signIn("eve@acme.example", PASSWORD);
  devon = await t.signIn("devon@acme.example", PASSWORD);
  vic = await t.signIn("vic@acme.example", PASSWORD);
  dev = (
    await alice.post(`/tenants/${tenant}/workspaces`, {
      slug: "main-dev",
      name: "Dev",
      type: "dev",
    })
  ).body.id;
}, 60_000);

afterAll(async () => {
  await t.stop();
});

describe("samples of a start", () => {
  test("one is kept from a run, listed for its start only, and masked", async () => {
    expect((await draft("samples/flow", flowBody())).status).toBe(200);
    const runId = await testRun("samples/flow", { sku: "A-1", password: "hunter2" });

    const kept = await keep({
      flow: "samples/flow",
      start: "start",
      name: "Typical",
      flowRunId: runId,
    });
    expect(kept.status, JSON.stringify(kept.body)).toBe(201);
    expect(kept.body).toMatchObject({
      name: "Typical",
      flow: "samples/flow",
      start: "start",
      flowRunId: runId,
      // A value shaped like a secret is not kept.
      input: { sku: "A-1", password: "[redacted]" },
    });
    const row = await t.db.selectFrom("flow_sample").selectAll().executeTakeFirstOrThrow();
    expect(JSON.stringify(row.input)).not.toContain("hunter2");

    expect((await samples("samples/flow", "start")).body.items).toEqual([
      expect.objectContaining({ id: kept.body.id, name: "Typical" }),
    ]);
    // Not for another start of the same flow.
    expect((await samples("samples/flow", "other")).body.items).toEqual([]);
    // A run of another start is not kept for this one, and says what to do.
    const wrong = await keep({
      flow: "samples/flow",
      start: "other",
      name: "Wrong",
      flowRunId: runId,
    });
    expect(wrong.status).toBe(409);
    expect(wrong.body.detail).toContain('started at "start"');
  });

  test("a test run keeps the sample it was started with, and a run from one of its steps too", async () => {
    expect((await draft("samples/named", flowBody())).status).toBe(200);
    // Two samples with the same input: the run says which one, not which input.
    const input = { sku: "TWIN" };
    const first = await keep({ flow: "samples/named", start: "start", name: "One", input });
    const second = await keep({ flow: "samples/named", start: "start", name: "Two", input });
    expect([first.status, second.status]).toEqual([201, 201]);
    const started = await alice.post(`${ws()}/test-runs`, {
      flow: "samples/named",
      input,
      sample: second.body.id,
    });
    expect(started.status, JSON.stringify(started.body)).toBe(201);
    const run = (await alice.get(`${ws()}/flow-runs/${started.body.runId}`)).body;
    expect(run.trigger).toMatchObject({ type: "manual", draft: true, sample: second.body.id });
    for (let i = 0; i < 100; i++) {
      if ((await alice.get(`${ws()}/flow-runs/${started.body.runId}`)).body.status !== "running")
        break;
      await sleep(100);
    }
    const again = await alice.post(`${ws()}/test-runs`, {
      flow: "samples/named",
      testFrom: { flowRunId: started.body.runId, node: "done" },
    });
    expect(again.status, JSON.stringify(again.body)).toBe(201);
    expect((await alice.get(`${ws()}/flow-runs/${again.body.runId}`)).body.trigger).toMatchObject({
      sample: second.body.id,
    });
    // A run given no sample names none.
    const typed = await testRun("samples/named", input);
    expect((await alice.get(`${ws()}/flow-runs/${typed}`)).body.trigger.sample).toBeUndefined();
  });

  test("one typed is checked against the start's schema, and saving twice leaves one", async () => {
    const bad = await keep({ flow: "samples/flow", start: "start", name: "Bad", input: { n: 1 } });
    expect(bad.status).toBe(400);
    expect(bad.body.detail).toContain("Change it to fit");
    const body = { flow: "samples/flow", start: "start", name: "Typed", input: { sku: "B-2" } };
    const [first, second] = await Promise.all([keep(body), keep(body)]);
    expect([first.status, second.status].sort()).toEqual([201, 409]);
    const refused = first.status === 409 ? first : second;
    expect(refused.body.detail).toContain('A sample named "Typed" is already kept');
    expect(
      (await samples("samples/flow", "start")).body.items.filter(
        (one: { name: string }) => one.name === "Typed",
      ),
    ).toHaveLength(1);
    // Both or neither of a run and an input is refused.
    expect((await keep({ flow: "samples/flow", start: "start", name: "None" })).status).toBe(400);
    expect(
      (
        await keep({
          flow: "samples/flow",
          start: "start",
          name: "Both",
          input: { sku: "x" },
          flowRunId: "00000000-0000-4000-8000-000000000000",
        })
      ).status,
    ).toBe(400);
    const nowhere = await keep({ flow: "samples/nothing", start: "start", name: "X", input: {} });
    expect(nowhere.status).toBe(404);
    const noStart = await keep({ flow: "samples/flow", start: "missing", name: "X", input: {} });
    expect(noStart.status).toBe(404);
    expect(noStart.body.detail).toContain('"start"');
  });

  test("they stay through a rename of the step and of the flow", async () => {
    // The step is renamed and the flow moved; the start's key and the flow's key are what hold.
    const renamed = await draft("samples/renamed", flowBody("begin"), { path: "samples/renamed" });
    expect(renamed.status, JSON.stringify(renamed.body)).toBe(200);
    const before = (await samples("samples/flow", "start")).body.items.length;
    expect(before).toBeGreaterThan(0);
    // Same flow, seen by its key: move the draft's path.
    const moved = await alice.put(`${ws()}/drafts/samples/flow`, {
      kind: "flow",
      schemaVersion: 1,
      body: flowBody("begin"),
      path: "samples/moved",
      revision: (await alice.get(`${ws()}/drafts/samples/flow`)).body.revision,
    });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    const after = await samples("samples/moved", "begin");
    expect(after.status, JSON.stringify(after.body)).toBe(200);
    expect(after.body.items).toHaveLength(before);
    expect(after.body.items[0]).toMatchObject({ flow: "samples/moved", start: "begin" });
    // The key names it as well as the step's name does.
    expect((await samples("samples/moved", "start")).body.items).toHaveLength(before);
  });

  test("a start keeps twenty, and a deleted one can be kept again", async () => {
    await draft("samples/many", flowBody());
    for (let n = 0; n < MAX_SAMPLES_PER_START; n++) {
      const made = await keep({
        flow: "samples/many",
        start: "start",
        name: `s${n}`,
        input: { sku: `${n}` },
      });
      expect(made.status, JSON.stringify(made.body)).toBe(201);
    }
    const over = await keep({
      flow: "samples/many",
      start: "start",
      name: "one-more",
      input: { sku: "z" },
    });
    expect(over.status).toBe(409);
    expect(over.body.detail).toContain(`at most ${MAX_SAMPLES_PER_START}`);
    expect(over.body.detail).toContain("Delete one");

    const listed = (await samples("samples/many", "start")).body.items;
    expect(listed).toHaveLength(MAX_SAMPLES_PER_START);
    // Newest first.
    expect(listed[0].name).toBe(`s${MAX_SAMPLES_PER_START - 1}`);
    expect((await alice.delete(`${ws()}/flow-samples/${listed[0].id}`)).status).toBe(204);
    expect((await alice.delete(`${ws()}/flow-samples/${listed[0].id}`)).status).toBe(404);
    expect(
      (await keep({ flow: "samples/many", start: "start", name: "one-more", input: { sku: "z" } }))
        .status,
    ).toBe(201);
  });

  test("an input larger than a sample keeps is refused, saying what to do", async () => {
    const huge = await keep({
      flow: "samples/many",
      start: "other",
      name: "Huge",
      input: { blob: "x".repeat(MAX_SAMPLE_BYTES) },
    });
    expect(huge.status).toBe(400);
    expect(huge.body.detail).toContain("larger than a sample keeps");
  });

  test("someone with no part in the workspace sees nothing of them", async () => {
    expect((await samples("samples/many", "start", eve)).status).toBe(403);
    expect(
      (await keep({ flow: "samples/many", start: "start", name: "Mine", input: {} }, eve)).status,
    ).toBe(403);
  });

  test("they are kept by whoever may change the flow's draft, and read by whoever may read it", async () => {
    // A developer builds flows with resource:write, and keeps and deletes samples with it.
    const kept = await keep(
      { flow: "samples/named", start: "start", name: "Developer's", input: { sku: "D-1" } },
      devon,
    );
    expect(kept.status, JSON.stringify(kept.body)).toBe(201);
    expect((await samples("samples/named", "start", vic)).status).toBe(200);
    // A viewer reads them, and may not keep or delete one.
    const refused = await keep(
      { flow: "samples/named", start: "start", name: "Viewer's", input: { sku: "V-1" } },
      vic,
    );
    expect(refused.status).toBe(403);
    expect(refused.body.detail).toContain("resource:write");
    expect((await vic.delete(`${ws()}/flow-samples/${kept.body.id}`)).status).toBe(403);
    expect((await devon.delete(`${ws()}/flow-samples/${kept.body.id}`)).status).toBe(204);
  });

  test("a tenant export carries them, and an import brings them back", async () => {
    const before = await t.db
      .selectFrom("flow_sample")
      .select(["name", "flow_key", "start_key"])
      .orderBy("name")
      .execute();
    expect(before.length).toBeGreaterThan(0);
    const exported = await alice.post(`/tenants/${tenant}/exports`, { passphrase: PASSPHRASE });
    expect(exported.status).toBe(200);
    const other = await startTestApp();
    try {
      const imported = await other.admin.upload(
        "/instance/tenant-imports",
        exported.bytes,
        "application/x-tar",
        { "x-export-passphrase": PASSPHRASE },
      );
      expect(imported.status, JSON.stringify(imported.body)).toBe(201);
      expect(
        await other.db
          .selectFrom("flow_sample")
          .select(["name", "flow_key", "start_key"])
          .orderBy("name")
          .execute(),
      ).toEqual(before);
    } finally {
      await other.stop();
    }
  });

  test("deleting the flow takes its samples with it", async () => {
    const deployed = await alice.post(`${ws()}/changes/deploy`, { paths: ["samples/many"] });
    expect(deployed.status, JSON.stringify(deployed.body)).toBe(201);
    expect((await samples("samples/many", "start")).body.items.length).toBeGreaterThan(0);
    // Remove it: a draft of its deletion, then a deploy.
    expect((await alice.delete(`${ws()}/resources/samples/many`)).status).toBeLessThan(300);
    const left = await t.db
      .selectFrom("flow_sample")
      .select("id")
      .where("flow_key", "=", "samples/many")
      .execute();
    expect(left).toEqual([]);
  });
});
