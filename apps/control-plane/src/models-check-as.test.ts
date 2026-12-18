import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createModelRun, runModel } from "./kernel/data/model-run.js";
import { settleModelJobs } from "./kernel/pipelines.js";
import { type Client, NOT_PLAIN_NAMES, startTestApp, type TestApp } from "./testing.js";

/**
 * A model's row rules checked as a person before they are deployed (#670): on Fernhill's
 * `revenue/daily_by_clinic`, as its repository defines it, over invoices of three clinics.
 */

const PASSWORD = "a-good-long-password";
let t: TestApp;
let alice: Client;
let tom: Client;
let tenant: string;
let dev: string;
let northsider: string;
let northside: string;
let staff: string;

// biome-ignore lint/suspicious/noExplicitAny: answers are inspected freely
type Any = any;
const ws = () => `/tenants/${tenant}/workspaces/${dev}`;
const MODEL = "revenue/daily_by_clinic";

// Fernhill's model (examples/fernhill/platform/revenue/daily_by_clinic.model.yaml), without its
// schedule: the test runs it.
const DAILY_BY_CLINIC = {
  description: "Each clinic's invoices for each day they were issued.",
  sql: [
    "select i.issued_on as day,",
    "    c.code as clinic,",
    "    count(*) as invoices,",
    "    sum(i.total) as billed_cents,",
    "    coalesce(sum(i.total) filter (where i.status = 'paid'), 0) as paid_cents",
    "  from invoices i",
    "  join clinics c on c.id = i.clinic",
    "  where i.status <> 'void'",
    "  group by i.issued_on, c.code",
  ].join("\n"),
  writeMode: "merge",
  mergeKey: ["day", "clinic"],
  rules: { type: "rules", rules: [{ allow: "read", when: { column: "clinic", in: "groups" } }] },
};
const IN_GROUPS = DAILY_BY_CLINIC.rules;

/** Each clinic's days with invoices: northside 2, riverside 3, hilltop 1, so 6 rows. */
const DAYS: Record<string, string[]> = {
  northside: ["2026-11-02", "2026-11-03"],
  riverside: ["2026-11-02", "2026-11-03", "2026-11-04"],
  hilltop: ["2026-11-05"],
};

const checkAs = (who: Client, body: Record<string, unknown>) =>
  who.post(`${ws()}/models/check-as`, { path: MODEL, ...body });

beforeAll(async () => {
  t = await startTestApp();
  const roles = Object.fromEntries(
    (
      await t.db.selectFrom("role").select(["id", "name"]).where("builtin", "=", true).execute()
    ).map((row) => [row.name, row.id]),
  );
  tenant = (await t.admin.post("/tenants", { slug: "fernhill", name: "Fernhill" })).body.id;
  const grant = await t.admin.post(`/tenants/${tenant}/access-grants`, {
    reason: "Setup",
    roleId: roles.tenant_admin,
  });
  const made = await t.admin.post(`/tenants/${tenant}/members`, {
    email: "alice@fernhill.example",
    name: "alice",
    password: PASSWORD,
  });
  await t.admin.post(`/tenants/${tenant}/bindings`, {
    principalType: "member",
    principalId: made.body.id,
    roleId: roles.tenant_admin,
  });
  await t.admin.delete(`/tenants/${tenant}/access-grants/${grant.body.id}`);
  alice = await t.signIn("alice@fernhill.example", PASSWORD);
  dev = (
    await alice.post(`/tenants/${tenant}/workspaces`, { slug: "dev", name: "Dev", type: "dev" })
  ).body.id;

  const saved = [
    await alice.put(`${ws()}/drafts/clinics`, {
      kind: "table",
      schemaVersion: 1,
      body: { columns: { code: { type: "text" } } },
      create: true,
    }),
    await alice.put(`${ws()}/drafts/invoices`, {
      kind: "table",
      schemaVersion: 1,
      body: {
        columns: {
          clinic: { type: "reference", references: "clinics" },
          issued_on: { type: "date" },
          status: { type: "text" },
          total: { type: "integer" },
        },
      },
      create: true,
    }),
    await alice.put(`${ws()}/drafts/${MODEL}`, {
      kind: "model",
      schemaVersion: 1,
      body: DAILY_BY_CLINIC,
      create: true,
    }),
  ];
  for (const one of saved) expect(one.status, JSON.stringify(one.body)).toBe(200);
  const deployed = await alice.post(`${ws()}/changes/deploy`, {});
  expect(deployed.status, JSON.stringify(deployed.body)).toBe(201);

  for (const [code, days] of Object.entries(DAYS)) {
    const clinic = await alice.post(`${ws()}/rows/clinics`, { code });
    expect(clinic.status, JSON.stringify(clinic.body)).toBe(201);
    for (const day of days) {
      const invoice = await alice.post(`${ws()}/rows/invoices`, {
        clinic: clinic.body.items[0].id,
        issued_on: day,
        status: "paid",
        total: 1000,
      });
      expect(invoice.status, JSON.stringify(invoice.body)).toBe(201);
    }
  }

  // A northside end user, in the clinic's group as Fernhill names it.
  const group = await alice.post(`/tenants/${tenant}/end-user-groups`, { name: "northside" });
  expect(group.status, JSON.stringify(group.body)).toBe(201);
  northside = group.body.id;
  const person = await alice.post(`/tenants/${tenant}/end-users`, {
    email: "jess.morgan@fernhill.example",
    name: "Jess Morgan",
  });
  expect(person.status, JSON.stringify(person.body)).toBe(201);
  northsider = person.body.endUser.id;
  const joined = await alice.put(
    `/tenants/${tenant}/end-user-groups/${northside}/members/${northsider}`,
    {},
  );
  expect(joined.status, JSON.stringify(joined.body)).toBe(204);

  // Someone who reads the workspace's resources, and every row of no table.
  const reader = await alice.post(`/tenants/${tenant}/roles`, {
    name: "resource_reader",
    permissions: ["resource:read", "table:read", "data:read"],
  });
  expect(reader.status, JSON.stringify(reader.body)).toBe(201);
  const member = await alice.post(`/tenants/${tenant}/members`, {
    email: "tom@fernhill.example",
    name: "tom",
    password: PASSWORD,
  });
  staff = member.body.id;
  await alice.post(`/tenants/${tenant}/bindings`, {
    principalType: "member",
    principalId: staff,
    roleId: reader.body.id,
    workspaceId: dev,
  });
  tom = await t.signIn("tom@fernhill.example", PASSWORD);
}, 90_000);

afterAll(async () => {
  await settleModelJobs(t?.kernel);
  await t?.stop();
});

describe("checking a model's row rules as a person (#670)", () => {
  test("a model never built answers not_built, a draft-only one too, and an unknown path 404", async () => {
    const before = await checkAs(alice, { as: northsider });
    expect(before.status, JSON.stringify(before.body)).toBe(409);
    expect(before.body).toMatchObject({
      code: "not_built",
      detail: `"${MODEL}" has never been built. Run it once to check who sees which rows.`,
    });

    const drafted = await alice.put(`${ws()}/drafts/revenue/later`, {
      kind: "model",
      schemaVersion: 1,
      body: { sql: "select code from clinics" },
      create: true,
    });
    expect(drafted.status, JSON.stringify(drafted.body)).toBe(200);
    const draft = await alice.post(`${ws()}/models/check-as`, {
      path: "revenue/later",
      as: northsider,
    });
    expect(draft.status).toBe(409);
    expect(draft.body.detail).toBe(
      '"revenue/later" has never been built. Deploy it, and run it once to check who sees which rows.',
    );
    const unknown = await alice.post(`${ws()}/models/check-as`, {
      path: "revenue/nothing",
      as: northsider,
    });
    expect(unknown.status).toBe(404);

    const run = await runModel(
      t.kernel,
      await createModelRun(t.kernel, { workspaceId: dev, path: MODEL }),
    );
    expect(run.status, JSON.stringify(run)).toBe("succeeded");
  });

  test("draft rules, clinic in their groups: a northside end user sees northside's rows, 1 of 3 clinics", async () => {
    const checked = await checkAs(alice, { rules: IN_GROUPS, as: northsider, column: "clinic" });
    expect(checked.status, JSON.stringify(checked.body)).toBe(200);
    expect(checked.body).toEqual({
      seen: 2,
      total: 6,
      column: { name: "clinic", seen: 1, total: 3 },
      builtAt: expect.any(String),
    });
    expect(Number.isNaN(Date.parse(checked.body.builtAt))).toBe(false);
  });

  test("without rules, the deployed ones: the count the rows route pages through as the person", async () => {
    const checked = await checkAs(alice, { as: northsider });
    expect(checked.status, JSON.stringify(checked.body)).toBe(200);
    const page = await alice.get(`${ws()}/rows/${MODEL}?as=${northsider}&limit=1000`);
    expect(page.status, JSON.stringify(page.body)).toBe(200);
    expect(checked.body.seen).toBe(page.body.items.length);
    expect(checked.body).toMatchObject({ seen: 2, total: 6 });
    expect(checked.body.column).toBeUndefined();
  });

  test("a group is checked as someone in it who owns no row, as the rows route reads it", async () => {
    const checked = await checkAs(alice, {
      rules: IN_GROUPS,
      asGroup: northside,
      column: "clinic",
    });
    expect(checked.status, JSON.stringify(checked.body)).toBe(200);
    const page = await alice.get(`${ws()}/rows/${MODEL}?asGroup=${northside}&limit=1000`);
    expect(checked.body.seen).toBe(page.body.items.length);
    expect(checked.body).toMatchObject({ seen: 2, total: 6, column: { seen: 1, total: 3 } });
  });

  test("the Access tab's three shapes: anyone sees every row, only the all-rows permission none", async () => {
    const open = await checkAs(alice, { rules: { type: "open" }, as: northsider });
    expect(open.body).toMatchObject({ seen: 6, total: 6 });
    const none = await checkAs(alice, {
      rules: { type: "rules", rules: [] },
      as: northsider,
      column: "clinic",
    });
    expect(none.body).toMatchObject({ seen: 0, total: 6, column: { seen: 0, total: 3 } });
  });

  test("nothing a check does is kept: the deployed rules stay as they were", async () => {
    await checkAs(alice, { rules: { type: "open" }, as: northsider });
    const page = await alice.get(`${ws()}/rows/${MODEL}?as=${northsider}&limit=1000`);
    expect(page.body.items).toHaveLength(2);
    const table = await alice.get(`${ws()}/tables`);
    const found = table.body.items.find((one: Any) => one.name === MODEL);
    expect(found.policy).toEqual(IN_GROUPS);
  });

  test("rules not valid for the table are refused in the deploy's words, naming the rule", async () => {
    const missing = await checkAs(alice, {
      rules: {
        type: "rules",
        rules: [{ allow: "read", when: { column: "clinik", in: "groups" } }],
      },
      as: northsider,
    });
    expect(missing.status, JSON.stringify(missing.body)).toBe(400);
    expect(missing.body.detail).toBe(`The rules of "${MODEL}" are not valid for its table.`);
    expect(missing.body.errors).toEqual([
      expect.objectContaining({
        model: MODEL,
        field: "/body/rules/rules/0/when/column",
        sentence: expect.stringContaining("names `clinik`, which the SELECT does not give."),
      }),
    ]);
    expect(missing.body.errors[0].sentence).toContain("Did you mean `clinic`?");

    const writes = await checkAs(alice, {
      rules: { type: "rules", rules: [{ allow: "all", when: { column: "clinic", in: "groups" } }] },
      as: northsider,
    });
    expect(writes.status).toBe(400);
    expect(writes.body.errors).toEqual([
      expect.objectContaining({
        field: "/body/rules/rules/0/allow",
        sentence: "A derived table is written only by its model, so a rule of it allows `read`.",
      }),
    ]);

    // A path through a reference, in the words of the deploy's check of rule paths.
    const through = await checkAs(alice, {
      rules: {
        type: "rules",
        rules: [{ allow: "read", when: { column: "clinic.code", in: "groups" } }],
      },
      as: northsider,
    });
    expect(through.status, JSON.stringify(through.body)).toBe(400);
    expect(through.body.errors).toEqual([
      expect.objectContaining({
        field: "/body/rules/rules/0/when/column",
        sentence: '"clinic.code" follows "clinic", which is a text column, not a reference',
      }),
    ]);

    const shape = await checkAs(alice, { rules: { type: "everyone" }, as: northsider });
    expect(shape.status).toBe(400);
    expect(shape.body.errors.length).toBeGreaterThan(0);
    for (const issue of shape.body.errors) expect(issue.field).toMatch(/^\/body\/rules/);

    const column = await checkAs(alice, { as: northsider, column: "clinics" });
    expect(column.status).toBe(400);
    expect(column.body.detail).toBe(`"clinics" is not a column of ${MODEL}.`);
  });

  test.each(NOT_PLAIN_NAMES)(
    "a row rule that compares with the attribute %j is refused, as a deploy refuses it",
    async (attribute) => {
      const checked = await checkAs(alice, {
        rules: {
          type: "rules",
          rules: [{ allow: "read", when: { column: "clinic", equals: { attribute } } }],
        },
        as: northsider,
      });
      expect(checked.status, JSON.stringify(checked.body)).toBe(400);
      expect(checked.body.errors.length).toBeGreaterThan(0);
      for (const issue of checked.body.errors)
        expect(issue.field).toMatch(/^\/body\/rules\/rules\/0/);
    },
  );

  test("who to check as is said once; without data_all:read the check is refused, naming it", async () => {
    expect((await checkAs(alice, {})).status).toBe(400);
    expect((await checkAs(alice, { as: northsider, asGroup: northside })).status).toBe(400);
    const stranger = await checkAs(alice, { as: "00000000-0000-4000-8000-000000000000" });
    expect(stranger.status).toBe(400);
    expect(stranger.body.detail).toBe("`as` is not an end user of this tenant.");

    const refused = await checkAs(tom, { rules: IN_GROUPS, as: northsider });
    expect(refused.status, JSON.stringify(refused.body)).toBe(403);
    expect(refused.body.detail).toBe("This needs the data_all:read permission.");
  });
});
