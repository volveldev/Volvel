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
              { name: "status", type: "choice", from: { table: "visits", column: "status" } },
              { name: "kind", type: "choice", from: { table: "visits", column: "kind" } },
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
                { filter: "status", column: "status" },
                { filter: "kind", column: "kind" },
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
        {
          // Visits counted by clinic: a summary broken down by a reference.
          id: "bars",
          type: "core/chart",
          at: { x: 0, y: 8, w: 12, h: 6 },
          data: {
            rows: {
              source: {
                visual: {
                  table: "visits",
                  groupBy: [{ column: "clinic" }],
                  measures: [{ fn: "count", as: "visits" }],
                },
              },
              filters: [{ filter: "clinic", column: "clinic" }],
            },
          },
          config: { mark: "bar" },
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
          status: { type: "enum", values: ["open", "closed"] },
          kind: { type: "text" },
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

const options = (who: Who, filter = "clinic", set?: Record<string, unknown>) =>
  who.get(
    `${prefixOf(who)}${ws()}/filter-options?of=interface&path=screens/visits&page=main&filter=${filter}${
      set ? `&filters=${encodeURIComponent(JSON.stringify(set))}` : ""
    }`,
  );
const rows = async (who: Who, filters: Record<string, unknown>, widget = "list") => {
  const params = new URLSearchParams({
    of: "interface",
    path: "screens/visits",
    page: "main",
    widget,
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
      {
        number: "V-1",
        clinic: clinicIds.northside,
        room: rooms["Exam 1"],
        status: "open",
        kind: "checkup",
      },
      {
        number: "V-2",
        clinic: clinicIds.northside,
        room: rooms["Exam 2"],
        status: "closed",
        kind: "checkup",
      },
      {
        number: "V-3",
        clinic: clinicIds.southside,
        room: rooms["Exam 1"],
        status: "open",
        kind: "surgery",
      },
      { number: "V-4", clinic: clinicIds.hilltop, status: "open", kind: "checkup" },
      { number: "V-5", status: "closed" },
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

describe("the counts a choice filter shows", () => {
  test("come with an enum's values, in its order, and with a plain column's", async () => {
    expect((await options(alice, "status")).body).toEqual({
      values: ["open", "closed"],
      labels: { open: "Open", closed: "Closed" },
      counts: { open: 3, closed: 2 },
    });
    expect((await options(alice, "kind")).body).toEqual({
      values: ["checkup", "surgery"],
      counts: { checkup: 3, surgery: 1 },
    });
  });

  test("follow the page's other filters, and keep the same choices", async () => {
    // A reference, with an enum set: every clinic is still offered, Hilltop and Southside with none.
    expect((await options(alice, "clinic", { status: "closed" })).body).toEqual({
      values: ["hilltop", "northside", "southside"],
      labels: { hilltop: "Hilltop", northside: "Northside", southside: "Southside" },
      counts: { hilltop: 0, northside: 1, southside: 0 },
    });
    // An enum, with a reference set by its key.
    expect((await options(alice, "status", { clinic: "northside" })).body.counts).toEqual({
      open: 1,
      closed: 1,
    });
    // A plain column, with a reference and a search set.
    expect((await options(alice, "kind", { clinic: "northside", q: "V-2" })).body.counts).toEqual({
      checkup: 1,
      surgery: 0,
    });
    // A reference named by its display, with an enum set.
    expect((await options(alice, "room", { status: "open" })).body.counts).toEqual({
      "Exam 1": 2,
      "Exam 2": 0,
    });
  });

  test("leave out the filter's own value, so each choice keeps the count it would show", async () => {
    expect((await options(alice, "clinic", { clinic: "northside" })).body.counts).toEqual({
      hilltop: 1,
      northside: 2,
      southside: 1,
    });
  });

  test("count only the rows the person may read through the other table", async () => {
    // Jon reads every visit, and only Southside: a search for its name leaves V-3.
    expect((await options(jon, "status", { q: "south" })).body.counts).toEqual({
      open: 1,
      closed: 0,
    });
    expect((await options(jon, "status", { q: "north" })).body.counts).toEqual({
      open: 0,
      closed: 0,
    });
  });

  test("refuse filters that are not JSON, or name a filter the page lacks", async () => {
    const bad = await alice.get(
      `${ws()}/filter-options?of=interface&path=screens/visits&page=main&filter=clinic&filters=nope`,
    );
    expect(bad.status).toBe(400);
    expect((await options(alice, "clinic", { nope: "x" })).status).toBe(400);
  });
});

describe("the values the builder offers for a column", () => {
  const values = (who: Who, column: string, search?: string) =>
    who.get(
      `${prefixOf(who)}${ws()}/column-values?table=visits&column=${column}${
        search === undefined ? "" : `&search=${encodeURIComponent(search)}`
      }`,
    );

  test("are a reference's rows, by their key and display, the most used first", async () => {
    const read = await values(alice, "clinic");
    expect(read.status, JSON.stringify(read.body)).toBe(200);
    expect(read.body).toEqual({
      values: [
        { value: "northside", label: "Northside", count: 2 },
        { value: "hilltop", label: "Hilltop", count: 1 },
        { value: "southside", label: "Southside", count: 1 },
      ],
      distinct: 3,
      rows: 5,
      empty: 1,
    });
    // A table named by its display needs no label.
    expect((await values(alice, "room")).body.values).toEqual([
      { value: "Exam 1", count: 2 },
      { value: "Exam 2", count: 1 },
    ]);
  });

  test("are searched by the server, in any case, by a reference's display or key", async () => {
    expect((await values(alice, "clinic", "SOUTH")).body).toMatchObject({
      values: [{ value: "southside", label: "Southside", count: 1 }],
      distinct: 1,
    });
    expect((await values(alice, "kind", "surg")).body.values).toEqual([
      { value: "surgery", count: 1 },
    ]);
    expect((await values(alice, "status", "clo")).body.values).toEqual([
      { value: "closed", count: 2 },
    ]);
    // A `%` is looked for as it is, not as any text.
    expect((await values(alice, "kind", "%")).body.values).toEqual([]);
  });

  test("never list a row the person's rules on the other table hide", async () => {
    expect((await values(jon, "clinic")).body.values).toEqual([
      { value: "southside", label: "Southside", count: 1 },
    ]);
  });
});

describe("a summary broken down by a reference", () => {
  test("names each group by its row's display, and gives its key, which the filter takes", async () => {
    const read = await rows(alice, {}, "bars");
    expect(read.shape).toBe("summary");
    const north = clinicIds.northside as string;
    expect(read.names.clinic[north]).toBe("Northside");
    expect(read.keys.clinic[north]).toBe("northside");
    // The groups come by the names of the rows they point to, not by their IDs; visits with no
    // clinic come last.
    expect(read.rows.map((row: Any) => read.names.clinic[row.clinic] ?? row.clinic)).toEqual([
      "Hilltop",
      "Northside",
      "Southside",
      null,
    ]);
    // A group pressed hands on the key, and the page filter narrows by it.
    const narrowed = await rows(alice, { clinic: read.keys.clinic[north] }, "bars");
    expect(narrowed.rows.map((row: Any) => row.clinic)).toEqual([north]);
  });

  test("leaves out the names and keys of a row the person may not read", async () => {
    const read = await rows(jon, {}, "bars");
    expect(Object.values(read.names.clinic)).toEqual(["Southside"]);
    expect(Object.values(read.keys.clinic)).toEqual(["southside"]);
  });
});

describe("the rows API's filter on a reference (the data grid's filter box, #291)", () => {
  const found = (who: Who, filter: object, path = "rows") =>
    who.get(
      `${prefixOf(who)}${ws()}/${path}/visits?filter=${encodeURIComponent(JSON.stringify(filter))}${
        path === "rows" ? "&limit=50&sort=number" : ""
      }`,
    );
  const numbersOf = async (who: Who, filter: object) => {
    const read = await found(who, filter);
    expect(read.status, JSON.stringify(read.body)).toBe(200);
    return read.body.items.map((row: Any) => row.number);
  };

  test("finds a row by text its display or key contains, in any case", async () => {
    expect(await numbersOf(alice, { column: "clinic", op: "contains", value: "NORTH" })).toEqual([
      "V-1",
      "V-2",
    ]);
    expect(await numbersOf(alice, { column: "clinic", op: "contains", value: "hill" })).toEqual([
      "V-4",
    ]);
    // A row that points nowhere does not contain it, so it is among those that do not.
    expect(await numbersOf(alice, { column: "clinic", op: "not_contains", value: "side" })).toEqual(
      ["V-4", "V-5"],
    );
    // `%` is looked for as it is.
    expect(await numbersOf(alice, { column: "clinic", op: "contains", value: "%" })).toEqual([]);
  });

  test("finds a row by its key, by its display in any case, and by its ID, together", async () => {
    expect(await numbersOf(alice, { column: "clinic", op: "eq", value: "hilltop" })).toEqual([
      "V-4",
    ]);
    expect(await numbersOf(alice, { column: "clinic", op: "eq", value: "SOUTHSIDE" })).toEqual([
      "V-3",
    ]);
    expect(
      await numbersOf(alice, {
        column: "clinic",
        op: "in",
        value: ["southside", clinicIds.hilltop],
      }),
    ).toEqual(["V-3", "V-4"]);
    // Not exactly: a row that points nowhere is not among them, as with an ID.
    expect(await numbersOf(alice, { column: "clinic", op: "ne", value: "northside" })).toEqual([
      "V-3",
      "V-4",
    ]);
    // Nor when no row has that name.
    expect(await numbersOf(alice, { column: "clinic", op: "ne", value: "nortside" })).toEqual([
      "V-1",
      "V-2",
      "V-3",
      "V-4",
    ]);
    // A table with no unique column is named by its display.
    expect(await numbersOf(alice, { column: "room", op: "eq", value: "exam 1" })).toEqual([
      "V-1",
      "V-3",
    ]);
    // An ID alone is compared as before.
    expect(
      await numbersOf(alice, { column: "clinic", op: "eq", value: clinicIds.southside }),
    ).toEqual(["V-3"]);
  });

  test("matches no row through one the person's rules on the other table hide", async () => {
    expect(await numbersOf(jon, { column: "clinic", op: "contains", value: "north" })).toEqual([]);
    expect(await numbersOf(jon, { column: "clinic", op: "eq", value: "northside" })).toEqual([]);
    expect(await numbersOf(jon, { column: "clinic", op: "contains", value: "south" })).toEqual([
      "V-3",
    ]);
  });

  test("leaves out a row with no value with 'is not', in the rows, the count and a widget's query", async () => {
    // Every column that can be empty, with a value that rows have and with one that none has.
    for (const [column, value] of [
      ["clinic", "northside"],
      ["clinic", "nortside"],
      ["clinic", clinicIds.northside],
      ["room", "Exam 1"],
      ["room", "nowhere"],
      ["kind", "surgery"],
      ["kind", "nothing"],
    ] as const) {
      const filter = { column, op: "ne", value };
      const both = { or: [filter, { column, op: "is_null" }] };
      const is = await numbersOf(alice, { column, op: "eq", value });
      const none = await numbersOf(alice, { column, op: "is_null" });
      const not = await numbersOf(alice, filter);
      expect(none.length, column).toBeGreaterThan(0);
      expect([...is, ...none, ...not].sort(), `${column} ${value}`).toEqual([
        "V-1",
        "V-2",
        "V-3",
        "V-4",
        "V-5",
      ]);
      expect(await numbersOf(alice, both)).toEqual([...none, ...not].sort());
      const totals = await alice.get(
        `${ws()}/aggregate/visits?filter=${encodeURIComponent(JSON.stringify(filter))}`,
      );
      expect(totals.body.items[0].values.count).toBe(not.length);
      const query = {
        table: "visits",
        columns: ["number"],
        filters: [filter],
        sort: [{ by: "number" }],
      };
      const visual = await alice.get(
        `${ws()}/queries/visual?query=${encodeURIComponent(JSON.stringify(query))}`,
      );
      expect(visual.status, JSON.stringify(visual.body)).toBe(200);
      expect(visual.body.rows.map((row: Any) => row.number ?? row[0])).toEqual(not);
    }
  });

  test("works the same in totals and in a CSV export", async () => {
    const totals = await alice.get(
      `${ws()}/aggregate/visits?filter=${encodeURIComponent(
        JSON.stringify({ column: "clinic", op: "contains", value: "north" }),
      )}`,
    );
    expect(totals.status, JSON.stringify(totals.body)).toBe(200);
    expect(totals.body.items[0].values.count).toBe(2);
    const csv = await found(alice, { column: "clinic", op: "eq", value: "hilltop" }, "rows-export");
    expect(csv.status).toBe(200);
    expect(String(csv.body)).toContain("V-4");
    expect(String(csv.body)).not.toContain("V-1");
  });

  test("refuses a search for what is not text", async () => {
    const read = await found(alice, { column: "clinic", op: "contains", value: 5 });
    expect(read.status).toBe(400);
    expect(JSON.stringify(read.body)).toContain("needs text to look for");
  });
});
