import { type Bundle, type BundleManifest, bundleDigest } from "@volvel/manifest";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { type Client, startTestApp, type TestApp } from "./testing.js";

/**
 * A list's or a table's rows grouped by a reference (`config.groupRows` on a reference column,
 * #290): the groups come in the order of the names of the rows it points to, each is named by its
 * row, and a row that points to none, or to one the reader's rules on the other table hide, is in
 * one group with no key. The rules of both tables decide what is grouped.
 */

// biome-ignore lint/suspicious/noExplicitAny: test responses are inspected freely
type Any = any;

const PASSWORD = "a-good-long-password";
const MAIN = "localhost:8080";

let t: TestApp;
let tenant: string;
let dev: string;
let alice: Client;
const clinicIds: Record<string, string> = {};

const ws = () => `/tenants/${tenant}/workspaces/${dev}`;
const VERSIONS: Record<string, number> = { interface: 2 };
const manifest = (kind: string, path: string, body: object): BundleManifest =>
  ({ kind, path, schemaVersion: VERSIONS[kind] ?? 1, ownership: "code", body }) as BundleManifest;

const table = (id: string, groupRows: object, config: object = {}, visual: object = {}) => ({
  id,
  type: "core/table",
  at: { x: 0, y: 0, w: 12, h: 6 },
  data: {
    rows: {
      source: {
        visual: { table: "visits", columns: ["number"], sort: [{ by: "number" }], ...visual },
      },
    },
  },
  config: { groupRows, ...config },
});

const screen = {
  title: "Visits",
  pages: [
    {
      id: "main",
      title: "Visits",
      widgets: [
        table("by_clinic", { column: "clinic" }),
        table("by_clinic_desc", { column: "clinic", descending: true }),
        // With a limit, the rows are chosen first and then grouped.
        table("by_clinic_latest", { column: "clinic" }, {}, { limit: 4 }),
      ],
    },
  ],
};

function bundle(): Bundle {
  const unsigned = {
    formatVersion: 3 as const,
    sdkVersion: "0.5.0",
    core: { min: "0.0.0", below: "99.0.0" },
    manifests: [
      manifest("table", "clinics", {
        columns: {
          code: { type: "text", required: true, unique: true },
          name: { type: "text", required: true },
          team: { type: "text" },
        },
        display: "name",
        // A clinic is read only by its own team.
        policy: {
          type: "rules",
          rules: [{ allow: "read", when: { column: "team", in: "groups" } }],
        },
      }),
      manifest("table", "visits", {
        columns: {
          number: { type: "text", required: true },
          clinic: { type: "reference", references: "clinics" },
          team: { type: "text" },
        },
        // A visit is read by the team it is for, whichever clinic it is at.
        policy: {
          type: "rules",
          rules: [{ allow: "read", when: { column: "team", in: "groups" } }],
        },
      }),
      manifest("interface", "screens/visits", screen),
      manifest("app", "desk", { title: "Desk", interface: "screens/visits" }),
      ...["desk", "clinics", "visits"].map((resource) =>
        manifest("binding", `bindings/${resource}`, {
          role: "portal_user",
          principal: { type: "end_users" },
          resource,
        }),
      ),
    ],
    code: "export {};",
    assets: [],
  };
  return { ...unsigned, digest: bundleDigest(unsigned) } as Bundle;
}

/** A browser at the instance's address: it keeps the cookies it is given. */
function browser() {
  const jar = new Map<string, string>();
  const call = async (method: "GET" | "POST", url: string, form?: Record<string, string>) => {
    const cookie = [...jar].map(([name, value]) => `${name}=${value}`).join("; ");
    const response = await t.app.inject({
      method,
      url,
      headers: {
        host: MAIN,
        ...(cookie ? { cookie } : {}),
        ...(form
          ? { origin: `http://${MAIN}`, "content-type": "application/x-www-form-urlencoded" }
          : {}),
      },
      ...(form ? { payload: new URLSearchParams(form).toString() } : {}),
    });
    for (const line of ([] as string[]).concat(response.headers["set-cookie"] ?? [])) {
      const [pair = ""] = line.split(";");
      const split = pair.indexOf("=");
      jar.set(pair.slice(0, split), pair.slice(split + 1));
    }
    let body: Any = response.body;
    if ((response.headers["content-type"] ?? "").toString().includes("json"))
      body = response.json();
    return { status: response.statusCode, body };
  };
  return {
    get: (url: string) => call("GET", url),
    form: (url: string, form: Record<string, string>) => call("POST", url, form),
  };
}

/** An end user in a group of end users, signed in. */
async function endUser(email: string, group: string) {
  const created = await alice.post(`/tenants/${tenant}/end-users`, { email, name: email });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const visitor = browser();
  const token = new URL(created.body.invitation.url).searchParams.get("token") as string;
  expect(
    (await visitor.form("/portal/acme/set-password", { token, password: PASSWORD })).status,
  ).toBe(303);
  const made = await alice.post(`/tenants/${tenant}/end-user-groups`, { name: group });
  await alice.put(
    `/tenants/${tenant}/end-user-groups/${made.body.id}/members/${created.body.endUser.id}`,
  );
  return visitor;
}

type Who = { get: (url: string) => Promise<{ status: number; body: Any }> };
let ivy: Who;
/** Ivy is an end user: her calls go through the API's own address. */
const prefixOf = (who: Who) => (who === alice ? "" : "/api/v1");

const rows = async (who: Who, widget: string, more: Record<string, string> = {}) => {
  const params = new URLSearchParams({
    of: "interface",
    path: "screens/visits",
    page: "main",
    widget,
    ...more,
  });
  const read = await who.get(`${prefixOf(who)}${ws()}/widget-data?${params}`);
  expect(read.status, JSON.stringify(read.body)).toBe(200);
  return read.body.inputs.rows;
};

/** A group's key as the clinic's name: the rows of a page name only their own clinics. */
const nameOf = (key: string | null) =>
  key === null ? "none" : Object.keys(clinicIds).find((name) => clinicIds[name] === key);

/** Two rows at a time: the rest are counted by group. */
const TWO = { input: "rows", size: "2" };

/** The rows as their groups head them: the name of the clinic, or "none". */
const grouped = (wire: Any) =>
  wire.rows.map((row: Any) => [row.number, wire.names?.clinic?.[row.clinic] ?? "none"]);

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
  dev = (
    await alice.post(`/tenants/${tenant}/workspaces`, { slug: "dev", name: "Dev", type: "dev" })
  ).body.id;
  const uploaded = await alice.post(`${ws()}/bundles`, bundle());
  expect(uploaded.status, JSON.stringify(uploaded.body)).toBe(201);
  const deployed = await alice.post(`${ws()}/deployments`, { bundleId: uploaded.body.id });
  expect(deployed.status, JSON.stringify(deployed.body)).toBe(201);
  // Made in an order that is not their names' order, and with codes in yet another.
  const seeded = await alice.post(`${ws()}/rows/clinics`, {
    rows: [
      { code: "a-south", name: "Southside", team: "south" },
      { code: "b-north", name: "Northside", team: "north" },
      { code: "c-hill", name: "Hilltop", team: "hill" },
    ],
  });
  expect(seeded.status, JSON.stringify(seeded.body)).toBe(201);
  for (const row of (await alice.get(`${ws()}/rows/clinics?limit=10`)).body.items)
    clinicIds[row.name] = row.id;
  const visits = await alice.post(`${ws()}/rows/visits`, {
    rows: [
      { number: "V-1", clinic: clinicIds.Northside, team: "north" },
      { number: "V-2", clinic: clinicIds.Southside, team: "north" },
      { number: "V-3", clinic: clinicIds.Southside, team: "south" },
      { number: "V-4", team: "north" },
      { number: "V-5", clinic: clinicIds.Hilltop, team: "north" },
      { number: "V-6", clinic: clinicIds.Northside, team: "north" },
      { number: "V-7", clinic: clinicIds.Hilltop, team: "hill" },
    ],
  });
  expect(visits.status, JSON.stringify(visits.body)).toBe(201);
  ivy = await endUser("ivy@customer.example", "north");
}, 60_000);

afterAll(async () => {
  await t?.stop();
});

describe("rows grouped by a reference", () => {
  test("come in the order of the names of the rows it points to, and those that point to none last", async () => {
    const read = await rows(alice, "by_clinic");
    expect(grouped(read)).toEqual([
      ["V-5", "Hilltop"],
      ["V-7", "Hilltop"],
      ["V-1", "Northside"],
      ["V-6", "Northside"],
      ["V-2", "Southside"],
      ["V-3", "Southside"],
      ["V-4", "none"],
    ]);
    // Every row carries what it is grouped by, though the widget reads only the number.
    expect(read.columns.find((one: Any) => one.name === "clinic")?.type).toBe("reference");
  });

  test("the last name first, and those that point to none still last", async () => {
    expect(grouped(await rows(alice, "by_clinic_desc"))).toEqual([
      ["V-2", "Southside"],
      ["V-3", "Southside"],
      ["V-1", "Northside"],
      ["V-6", "Northside"],
      ["V-5", "Hilltop"],
      ["V-7", "Hilltop"],
      ["V-4", "none"],
    ]);
  });

  test("a page of them carries each group's count over every page", async () => {
    const read = await rows(alice, "by_clinic", TWO);
    expect(grouped(read)).toEqual([
      ["V-5", "Hilltop"],
      ["V-7", "Hilltop"],
    ]);
    const counts = Object.fromEntries(read.groups.map((one: Any) => [nameOf(one.key), one.count]));
    expect(counts).toEqual({ Hilltop: 2, Northside: 2, Southside: 2, none: 1 });
    // In the order of the rows: by the clinics' names, and those that point to none last (#1202).
    expect(read.groups.map((one: Any) => nameOf(one.key))).toEqual([
      "Hilltop",
      "Northside",
      "Southside",
      "none",
    ]);
  });

  test("with a limit, the rows it keeps are grouped", async () => {
    // The first four by number, then put in their groups.
    expect(grouped(await rows(alice, "by_clinic_latest"))).toEqual([
      ["V-1", "Northside"],
      ["V-2", "Southside"],
      ["V-3", "Southside"],
      ["V-4", "none"],
    ]);
  });

  test("follow both tables' rules: a hidden row of the other table is with those that point to none", async () => {
    // Ivy reads the north team's visits, and only the Northside clinic.
    const read = await rows(ivy, "by_clinic");
    expect(grouped(read)).toEqual([
      ["V-1", "Northside"],
      ["V-6", "Northside"],
      ["V-2", "none"],
      ["V-4", "none"],
      ["V-5", "none"],
    ]);
    expect(Object.values(read.names.clinic)).toEqual(["Northside"]);
    const paged = await rows(ivy, "by_clinic", TWO);
    expect(
      Object.fromEntries(paged.groups.map((one: Any) => [nameOf(one.key), one.count])),
    ).toEqual({ Northside: 2, none: 3 });
    // The group of hidden rows gives nothing away: no key, and no name.
    expect(JSON.stringify(paged.groups)).not.toContain(clinicIds.Southside as string);
    expect(JSON.stringify(paged.groups)).not.toContain(clinicIds.Hilltop as string);
  });
});
