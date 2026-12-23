import { type Bundle, type BundleManifest, bundleDigest } from "@volvel/manifest";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { describeChange } from "./kernel/describe.js";
import { type Client, putSeen, startTestApp, type TestApp } from "./testing.js";

const PASSWORD = "a-good-long-password";
const TENANT_ADMIN = "00000000-0000-7000-8000-000000000002";

let t: TestApp;
let tenant: string;
let dev: string;
let prod: string;
let alice: Client; // tenant admin
let dan: Client; // developer: deploys to dev, may not promote
let roles: Record<string, string>;

const ws = (id = dev) => `/tenants/${tenant}/workspaces/${id}`;

function bundle(note: string): Bundle {
  const manifests: BundleManifest[] = [
    {
      kind: "script",
      schemaVersion: 1,
      path: "orders/sync",
      ownership: "code",
      body: {
        entry: "sync",
        input: { type: "object" },
        output: { type: "object" },
        timeoutSeconds: 30,
        retries: { limit: 0, delaySeconds: 0, backoff: false },
        uses: { connections: ["erp"], secrets: [], variables: [] },
      },
    },
    {
      kind: "connection",
      schemaVersion: 1,
      path: "erp",
      ownership: "code",
      body: { connector: "http" },
    },
  ];
  const unsigned = {
    formatVersion: 1 as const,
    sdkVersion: "0.5.0",
    core: { min: "0.0.0", below: "99.0.0" },
    manifests,
    code: `export const sync = { execute: async () => ({ note: ${JSON.stringify(note)} }) };\n`,
  };
  return { ...unsigned, digest: bundleDigest(unsigned) };
}

beforeAll(async () => {
  t = await startTestApp();
  roles = Object.fromEntries(
    (
      await t.db.selectFrom("role").select(["id", "name"]).where("builtin", "=", true).execute()
    ).map((role) => [role.name, role.id]),
  );
  tenant = (await t.admin.post("/tenants", { slug: "acme", name: "Acme" })).body.id;
  const grant = await t.admin.post(`/tenants/${tenant}/access-grants`, {
    reason: "Setup",
    roleId: TENANT_ADMIN,
  });
  const member = async (email: string, role: string) => {
    const made = await t.admin.post(`/tenants/${tenant}/members`, {
      email,
      name: email,
      password: PASSWORD,
    });
    await t.admin.post(`/tenants/${tenant}/bindings`, {
      principalType: "member",
      principalId: made.body.id,
      roleId: roles[role],
    });
    return t.signIn(email, PASSWORD);
  };
  alice = await member("alice@acme.example", "tenant_admin");
  dan = await member("dan@acme.example", "developer");
  await t.admin.delete(`/tenants/${tenant}/access-grants/${grant.body.id}`);
  prod = (
    await alice.post(`/tenants/${tenant}/workspaces`, {
      slug: "orders",
      name: "Orders",
      type: "production",
    })
  ).body.id;
  dev = (
    await alice.post(`/tenants/${tenant}/workspaces`, {
      slug: "orders-dev",
      name: "Orders dev",
      type: "dev",
      linkedWorkspaceId: prod,
    })
  ).body.id;
}, 60_000);
afterAll(() => t?.stop());

describe("deploying with something unbound", () => {
  test("a dev workspace takes it with a warning; production refuses it", async () => {
    const uploaded = await alice.post(`${ws()}/bundles`, bundle("one"));
    const deployed = await alice.post(`${ws()}/deployments`, {
      bundleId: uploaded.body.id,
      message: "First version",
    });
    expect(deployed.status, JSON.stringify(deployed.body)).toBe(201);
    expect(deployed.body.summary.warnings).toEqual([
      {
        path: "/connections/erp",
        message: 'the connection "erp" is not set up in this workspace',
        notSetUp: true,
      },
    ]);

    const toProd = await alice.post(`${ws(prod)}/bundles`, bundle("one"));
    const refused = await alice.post(`${ws(prod)}/deployments`, { bundleId: toProd.body.id });
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe("bindings_missing");
  });

  test("the ledger says who deployed, what they said, and where it runs", async () => {
    const ledger = (await alice.get(`${ws()}/deployments`)).body.items;
    expect(ledger[0]).toMatchObject({
      message: "First version",
      createdBy: "alice@acme.example",
      runningIn: [{ id: dev, name: "Orders dev", type: "dev" }],
    });
  });
});

describe("looking before deploying (CLI-MP1)", () => {
  test("says what a deploy would do, and why it would be refused, and changes nothing", async () => {
    const before = (await alice.get(`${ws()}/deployments`)).body.items.length;
    const uploaded = await alice.post(`${ws()}/bundles?preview=true`, bundle("two"));
    expect(uploaded.status).toBe(201);
    const seen = await alice.get(`${ws()}/deployment-preview?bundleId=${uploaded.body.id}`);
    expect(seen.status, JSON.stringify(seen.body)).toBe(200);
    expect(seen.body).toMatchObject({ possible: true, refusal: null });
    expect(seen.body.summary.warnings).toEqual([
      {
        path: "/connections/erp",
        message: 'the connection "erp" is not set up in this workspace',
        notSetUp: true,
      },
    ]);
    // Production is told what it would refuse, as a deploy there is.
    const toProd = await alice.post(`${ws(prod)}/bundles?preview=true`, bundle("two"));
    const refused = await alice.get(`${ws(prod)}/deployment-preview?bundleId=${toProd.body.id}`);
    expect(refused.status).toBe(200);
    expect(refused.body).toMatchObject({
      possible: false,
      refusal: { code: "bindings_missing" },
      summary: null,
    });
    // Nothing was deployed or kept, and nothing is running from it.
    expect((await alice.get(`${ws()}/deployments`)).body.items).toHaveLength(before);
    const active = (await alice.get(`${ws()}/bundles`)).body.items.find(
      (one: { active: boolean }) => one.active,
    );
    expect(active.id).not.toBe(uploaded.body.id);
    // Whoever may not deploy may not ask what it would do.
    expect(
      (await dan.get(`${ws(prod)}/deployment-preview?bundleId=${toProd.body.id}`)).status,
    ).toBe(403);
  });
});

describe("previews give way", () => {
  test("a deploy preview that waits on a lock says the workspace is busy", async () => {
    const uploaded = await alice.post(`${ws()}/bundles?preview=true`, bundle("busy"));
    expect(uploaded.status).toBe(201);
    // Something else holds the workspace, as a deploy does while it runs.
    let release = () => {};
    const released = new Promise<void>((done) => {
      release = done;
    });
    let held = () => {};
    const holding = new Promise<void>((done) => {
      held = done;
    });
    const holder = t.db.transaction().execute(async (trx) => {
      await trx.selectFrom("workspace").select("id").where("id", "=", dev).forUpdate().execute();
      held();
      await released;
    });
    await holding;
    const started = Date.now();
    try {
      const seen = await Promise.race([
        alice.get(`${ws()}/deployment-preview?bundleId=${uploaded.body.id}`),
        new Promise<null>((done) => setTimeout(() => done(null), 12_000)),
      ]);
      expect(seen, "the preview waited for the lock").not.toBeNull();
      expect(seen?.status).toBe(200);
      expect(seen?.body).toMatchObject({ possible: false, refusal: { code: "busy" } });
      expect(Date.now() - started).toBeLessThan(10_000);
    } finally {
      release();
      await holder;
    }
  }, 20_000);

  test("one person's previews of deploys and promotions share one limit a minute", async () => {
    const member = await alice.post(`/tenants/${tenant}/members`, {
      email: "rita@acme.example",
      name: "rita",
      password: PASSWORD,
    });
    await alice.post(`/tenants/${tenant}/bindings`, {
      principalType: "member",
      principalId: member.body.id,
      roleId: roles.tenant_admin,
    });
    const rita = await t.signIn("rita@acme.example", PASSWORD);
    const missing = "00000000-0000-4000-8000-000000000000";
    const answers: number[] = [];
    for (let i = 0; i < 30; i++) {
      answers.push((await rita.get(`${ws()}/deployment-preview?bundleId=${missing}`)).status);
    }
    expect(answers).not.toContain(429);
    expect((await rita.get(`${ws()}/promotion-preview`)).status).toBe(429);
    // Another person is not held to rita's count.
    expect((await alice.get(`${ws()}/deployment-preview?bundleId=${missing}`)).status).not.toBe(
      429,
    );
  });
});

describe("promoting", () => {
  test("needs promotion:write, which a developer does not hold", async () => {
    await alice.put(`${ws(prod)}/connection-bindings/erp`, {
      config: { baseUrl: "https://erp.example.test" },
    });
    const preview = (await alice.get(`${ws()}/promotion-preview`)).body;
    expect(preview.possible).toBe(true);
    expect(preview.tried).toEqual({ runs: 0, failed: 0, flowRuns: 0, flowRunsFailed: 0 });
    expect(typeof preview.triggers).toBe("number");

    const refused = await dan.post(`${ws()}/promotions`, {});
    expect(refused.status).toBe(403);
    expect(refused.body.detail).toContain("promotion:write");
    const promoted = await alice.post(`${ws()}/promotions`, { message: "Ship it" });
    expect(promoted.status, JSON.stringify(promoted.body)).toBe(201);
    const ledger = (await alice.get(`${ws()}/deployments`)).body.items;
    // What whoever promoted said is kept with the version it made (CLI-MP2).
    expect((await alice.get(`${ws(prod)}/deployments`)).body.items[0].message).toBe("Ship it");
    expect(ledger[0].runningIn.map((one: { id: string }) => one.id).sort()).toEqual(
      [dev, prod].sort(),
    );
  });

  test("the built-in roles that could deploy may promote", async () => {
    const deployer = await t.db
      .selectFrom("role")
      .select("permissions")
      .where("name", "=", "deployer")
      .executeTakeFirstOrThrow();
    expect(deployer.permissions).toContain("promotion:write");
    const developer = await t.db
      .selectFrom("role")
      .select("permissions")
      .where("name", "=", "developer")
      .executeTakeFirstOrThrow();
    expect(developer.permissions).not.toContain("promotion:write");
  });
});

describe("drafts", () => {
  const save = (body: Record<string, unknown>, as = alice) =>
    putSeen(as, `${ws()}/drafts/orders/note`, { kind: "variable", schemaVersion: 1, body });

  test("each save keeps what it replaced, and setting a draft aside keeps it whole", async () => {
    expect((await save({ description: "First" })).status).toBe(200);
    expect((await save({ description: "Second" })).status).toBe(200);
    expect((await alice.delete(`${ws()}/drafts/orders/note`)).status).toBe(204);
    const history = (await alice.get(`${ws()}/draft-history/orders/note`)).body.items;
    expect(
      history.map((one: { reason: string; body: { description: string } }) => [
        one.reason,
        one.body.description,
      ]),
    ).toEqual([
      ["set_aside", "Second"],
      ["replaced", "First"],
    ]);

    const restored = await alice.post(`${ws()}/draft-history/${history[1].id}/restore`, {});
    expect(restored.status, JSON.stringify(restored.body)).toBe(200);
    expect((await alice.get(`${ws()}/drafts/orders/note`)).body.body).toEqual({
      description: "First",
    });
  });

  test("a draft says in words what deploying it changes", async () => {
    const drafts = (await alice.get(`${ws()}/drafts`)).body.items;
    expect(drafts.find((one: { path: string }) => one.path === "orders/note").about).toEqual([
      "A new variable.",
    ]);
  });
});

describe("describing a change", () => {
  test("a flow's steps and wiring", () => {
    const before = {
      nodes: {
        start: { type: "trigger", trigger: { type: "manual" } },
        send: { type: "script", script: "orders/send" },
      },
      edges: [{ from: "start", to: "send" }],
    };
    const after = {
      nodes: {
        start: { type: "trigger", trigger: { type: "manual" } },
        gate: { type: "approval", title: "Approve a large order" },
        send: { type: "script", script: "orders/send", input: "trigger" },
      },
      edges: [
        { from: "start", to: "gate" },
        { from: "gate", to: "send" },
      ],
    };
    expect(describeChange("flow", before, after)).toEqual([
      "Adds the step gate (an approval: Approve a large order).",
      "Changes input of the step send.",
      "Connects start → gate and gate → send.",
      "Disconnects start → send.",
    ]);
  });

  test("WLK-17h: a kind is said as people say it, with no underscore", () => {
    expect(describeChange("trigger_source", { a: 1 }, undefined)).toEqual([
      "Removes the trigger source.",
    ]);
    expect(describeChange("trigger_source", undefined, { a: 1 })).toEqual([
      "A new trigger source.",
    ]);
  });

  test("a script's reach and limits, a table's columns, and nothing at all", () => {
    expect(
      describeChange(
        "script",
        { uses: { connections: ["erp"] }, timeoutSeconds: 30 },
        { uses: { connections: ["erp", "alerts"] }, timeoutSeconds: 60 },
      ),
    ).toEqual(["Now uses the connection alerts.", "Gives up after 60s instead of 30s."]);
    expect(
      describeChange(
        "table",
        { columns: { a: { type: "text" } } },
        { columns: { b: { type: "text" } } },
      ),
    ).toEqual(["Adds the column b.", "Retires the column a; its data is kept."]);
    expect(describeChange("variable", { description: "x" }, { description: "x" })).toEqual([
      "No change that matters to how it runs.",
    ]);
    expect(describeChange("table", { columns: {} }, undefined)[0]).toContain("Retires the table");
  });
});

describe("the write path", () => {
  test("every change was audited", () => {
    expect(t.unaudited).toEqual([]);
    expect(t.unexercised((route) => route.includes("/draft-history/"))).toEqual([]);
  });
});
