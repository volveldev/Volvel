import { type Bundle, type BundleManifest, bundleDigest } from "@volvel/manifest";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { type Client, startTestApp, type TestApp } from "./testing.js";

/**
 * A reference column works as the text code it replaces (#280): a page filter on one offers the
 * rows it points to by their display and takes a link's stable value (the other table's unique
 * key), a search through one finds a row by the name of the row it points to, and the names a
 * confirmation's `{clinic}` and `{clinic.code}` print are read with the rows. The other table's
 * own rules decide what is offered and matched.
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

const screen = {
  title: "Visits",
  pages: [
    {
      id: "main",
      title: "Visits",
      widgets: [
        {
          id: "filters",
          type: "core/filter",
          at: { x: 0, y: 0, w: 12, h: 2 },
          config: {
            filters: [
              { name: "q", type: "search" },
              { name: "clinic", type: "choice", from: { table: "visits", column: "clinic" } },
              { name: "room", type: "choice", from: { table: "visits", column: "room" } },
            ],
          },
        },
        {
          id: "list",
          type: "core/table",
          at: { x: 0, y: 2, w: 12, h: 6 },
          data: {
            rows: {
              source: {
                visual: {
                  table: "visits",
                  columns: ["number", "clinic"],
                  sort: [{ by: "number" }],
                },
              },
              filters: [
                { filter: "q", columns: ["number", "clinic"] },
                { filter: "clinic", column: "clinic" },
                { filter: "room", column: "room" },
              ],
            },
          },
          config: {
            rowActions: [
              {
                id: "close",
                label: "Close",
                action: {
                  confirm: {
                    title: "Close {number}?",
                    text: "Close {number} at {clinic} ({clinic.code})?",
                    button: "Close",
                  },
                  steps: [{ do: "message", text: "Closed." }],
                },
              },
            ],
          },
        },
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
          room: { type: "reference", references: "rooms" },
        },
        // Every visit is read by everyone: only the clinics' rules hide anything here.
        policy: { type: "rules", rules: [{ allow: "read", when: { everyone: true } }] },
      }),
      // A table with no unique column: its rows are named by their display, which a link holds.
      manifest("table", "rooms", { columns: { name: { type: "text" } }, display: "name" }),
      manifest("interface", "screens/visits", screen),
      manifest("app", "desk", { title: "Desk", interface: "screens/visits" }),
      ...["desk", "clinics", "visits", "rooms"].map((resource) =>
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
let jon: Who;
/** Ivy and Jon are end users: their calls go through the API's own address. */
const prefixOf = (who: Who) => (who === alice ? "" : "/api/v1");

const options = (who: Who, filter = "clinic") =>
  who.get(
    `${prefixOf(who)}${ws()}/filter-options?of=interface&path=screens/visits&page=main&filter=${filter}`,
  );
const rows = async (who: Who, filters: Record<string, unknown>) => {
  const params = new URLSearchParams({
    of: "interface",
    path: "screens/visits",
    page: "main",
    widget: "list",
    filters: JSON.stringify(filters),
  });
  const read = await who.get(`${prefixOf(who)}${ws()}/widget-data?${params}`);
  expect(read.status, JSON.stringify(read.body)).toBe(200);
  return read.body.inputs.rows;
};
const numbers = async (who: Who, filters: Record<string, unknown>) =>
  (await rows(who, filters)).rows.map((row: Any) => row.number);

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
  const seeded = await alice.post(`${ws()}/rows/clinics`, {
    rows: [
      { code: "northside", name: "Northside", team: "north" },
      { code: "southside", name: "Southside", team: "south" },
      { code: "hilltop", name: "Hilltop", team: "hill" },
    ],
  });
  expect(seeded.status, JSON.stringify(seeded.body)).toBe(201);
  for (const row of (await alice.get(`${ws()}/rows/clinics?limit=10`)).body.items)
    clinicIds[row.code] = row.id;
  await alice.post(`${ws()}/rows/rooms`, { rows: [{ name: "Exam 1" }, { name: "Exam 2" }] });
  const rooms: Record<string, string> = {};
  for (const row of (await alice.get(`${ws()}/rows/rooms?limit=10`)).body.items)
    rooms[row.name] = row.id;
  const visits = await alice.post(`${ws()}/rows/visits`, {
    rows: [
      { number: "V-1", clinic: clinicIds.northside, room: rooms["Exam 1"] },
      { number: "V-2", clinic: clinicIds.northside, room: rooms["Exam 2"] },
      { number: "V-3", clinic: clinicIds.southside, room: rooms["Exam 1"] },
      { number: "V-4", clinic: clinicIds.hilltop },
      { number: "V-5" },
    ],
  });
  expect(visits.status, JSON.stringify(visits.body)).toBe(201);
  ivy = await endUser("ivy@customer.example", "north");
  jon = await endUser("jon@customer.example", "south");
}, 60_000);

afterAll(async () => {
  await t?.stop();
});

describe("a page filter on a reference column", () => {
  test("offers the rows it points to by their display, each by its key, with how many rows point to it", async () => {
    const read = await options(alice);
    expect(read.status, JSON.stringify(read.body)).toBe(200);
    expect(read.body).toEqual({
      values: ["hilltop", "northside", "southside"],
      labels: { hilltop: "Hilltop", northside: "Northside", southside: "Southside" },
      counts: { hilltop: 1, northside: 2, southside: 1 },
    });
  });

  test("offers a table named by its display by that display, which a link then holds", async () => {
    const read = await options(alice, "room");
    expect(read.status, JSON.stringify(read.body)).toBe(200);
    expect(read.body).toEqual({
      values: ["Exam 1", "Exam 2"],
      counts: { "Exam 1": 2, "Exam 2": 1 },
    });
    expect(await numbers(alice, { room: "Exam 1" })).toEqual(["V-1", "V-3"]);
  });

  test("never offers a row the person's rules on the other table hide", async () => {
    const north = await options(ivy);
    expect(north.status, JSON.stringify(north.body)).toBe(200);
    expect(north.body).toEqual({
      values: ["northside"],
      labels: { northside: "Northside" },
      counts: { northside: 2 },
    });
    expect((await options(jon)).body.values).toEqual(["southside"]);
  });

  test("narrows by the key a link names, by the row's ID, and by several", async () => {
    expect(await numbers(alice, { clinic: "northside" })).toEqual(["V-1", "V-2"]);
    expect(await numbers(alice, { clinic: clinicIds.southside })).toEqual(["V-3"]);
    expect(await numbers(alice, { clinic: "nowhere" })).toEqual([]);
    expect(await numbers(alice, {})).toEqual(["V-1", "V-2", "V-3", "V-4", "V-5"]);
  });

  test("matches no row through one the person may not read", async () => {
    expect(await numbers(ivy, { clinic: "northside" })).toEqual(["V-1", "V-2"]);
    // Jon reads every visit, and not Northside: its key matches nothing for him.
    expect(await numbers(jon, { clinic: "northside" })).toEqual([]);
    expect(await numbers(jon, {})).toEqual(["V-1", "V-2", "V-3", "V-4", "V-5"]);
  });
});

describe("a search through a reference", () => {
  test("finds a row by the name of the row it points to, not by its ID", async () => {
    expect(await numbers(alice, { q: "north" })).toEqual(["V-1", "V-2"]);
    expect(await numbers(alice, { q: "hill" })).toEqual(["V-4"]);
    expect(await numbers(alice, { q: "V-3" })).toEqual(["V-3"]);
    // Every word is found somewhere: one in the number, one in the clinic's name.
    expect(await numbers(alice, { q: "V-1 north" })).toEqual(["V-1"]);
    expect(await numbers(alice, { q: clinicIds.northside?.slice(0, 8) ?? "" })).toEqual([]);
  });

  test("finds nothing through a row the person may not read", async () => {
    expect(await numbers(jon, { q: "north" })).toEqual([]);
    expect(await numbers(jon, { q: "south" })).toEqual(["V-3"]);
  });
});

describe("the names a confirmation's words read through a reference", () => {
  test("are read with the rows: the row's display, and each column `{reference.column}` names", async () => {
    const read = await rows(alice, {});
    const north = clinicIds.northside as string;
    expect(read.names.clinic[north]).toBe("Northside");
    expect(read.names["clinic.code"][north]).toBe("northside");
    expect(Object.keys(read.names).sort()).toEqual(["clinic", "clinic.code"]);
  });

  test("leave out a row the person may not read", async () => {
    const read = await rows(jon, {});
    expect(Object.values(read.names.clinic)).toEqual(["Southside"]);
    expect(Object.values(read.names["clinic.code"])).toEqual(["southside"]);
  });
});
