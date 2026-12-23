import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Bundle, type BundleManifest, bundleDigest } from "@volvel/manifest";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { COLUMN_LIMITS, refuseColumn } from "./kernel/data/column-values.js";
import { type Client, startTestApp, type TestApp } from "./testing.js";

/**
 * One endpoint reads every widget's data, on the server, from the stored page, as whoever
 * asks (S9, Reading data): the rows each table's policy gives them, the draft only for those
 * who may edit it, and a bad filter or an unknown widget refused.
 */

// biome-ignore lint/suspicious/noExplicitAny: test responses are inspected freely
type Any = any;

const PASSWORD = "a-good-long-password";
const MAIN = "localhost:8080";

let t: TestApp;
let tenant: string;
let dev: string;
let alice: Client;
let roles: Record<string, string>;
let runtime: string;

const ws = () => `/tenants/${tenant}/workspaces/${dev}`;
const VERSIONS: Record<string, number> = { interface: 2, dashboard: 3 };
const manifest = (kind: string, path: string, body: object): BundleManifest =>
  ({
    kind,
    path,
    schemaVersion: VERSIONS[kind] ?? 1,
    ownership: "code",
    body,
  }) as BundleManifest;

const at = { x: 0, y: 0, w: 12, h: 6 };
const list = {
  id: "list",
  type: "core/table",
  at,
  data: {
    rows: {
      source: {
        visual: { table: "invoices", columns: ["number", "team"], sort: [{ by: "number" }] },
      },
    },
  },
};
const byTeam = {
  id: "by_team",
  type: "core/chart",
  at: { x: 0, y: 6, w: 6, h: 5 },
  data: {
    rows: {
      source: {
        visual: {
          table: "invoices",
          groupBy: [{ column: "team" }],
          measures: [{ fn: "sum", column: "total", as: "total" }],
        },
      },
    },
  },
  config: { mark: "bar" },
};
const filters = [
  { name: "team", type: "choice", from: { table: "invoices", column: "team" } },
  { name: "status", type: "choice", from: { table: "invoices", column: "status" } },
  { name: "fixed", type: "choice", choices: ["a", "b"] },
  { name: "find", type: "search" },
];
/** Totals by team that a page filter narrows, for the rows behind a group. */
const byTeamNarrowed = {
  ...byTeam,
  id: "by_team_narrowed",
  data: {
    rows: {
      ...byTeam.data.rows,
      filters: [{ filter: "status", column: "status" }],
    },
  },
};
/** Totals by month, so that a period's rows are found by the days it covers. */
const byMonth = {
  ...byTeam,
  id: "by_month",
  data: {
    rows: {
      source: {
        visual: {
          table: "invoices",
          groupBy: [{ column: "created_at", bucket: "month" }],
          measures: [{ fn: "count", as: "n" }],
        },
      },
    },
  },
};
const recordPage = {
  id: "invoice",
  title: "Invoice",
  kind: "record",
  record: { table: "invoices" },
  widgets: [
    {
      id: "detail",
      type: "core/detail",
      at,
      data: { record: { source: { record: "this" } } },
    },
    {
      id: "payments",
      type: "core/table",
      at: { x: 0, y: 6, w: 12, h: 5 },
      data: {
        rows: {
          source: {
            visual: {
              table: "payments",
              columns: ["amount"],
              filters: [{ column: "invoice", op: "eq", value: { record: "id" } }],
              sort: [{ by: "amount" }],
            },
          },
        },
      },
    },
    {
      id: "mine",
      type: "core/table",
      at: { x: 0, y: 11, w: 12, h: 5 },
      data: {
        rows: {
          source: {
            visual: {
              table: "payments",
              columns: ["amount"],
              filters: [{ column: "owner", op: "eq", value: { user: "id" } }],
              sort: [{ by: "amount" }],
            },
          },
        },
      },
    },
  ],
};
/** A create form: its input is a table, and no record. */
const newPayment = {
  id: "new_payment",
  title: "New payment",
  kind: "modal",
  widgets: [
    {
      id: "form",
      type: "core/form",
      at,
      data: { record: { source: { visual: { table: "payments" } } } },
      config: {
        mode: "create",
        fields: [{ column: "invoice" }, { column: "amount" }, { column: "method" }],
        submit: {
          steps: [
            {
              do: "create",
              table: "payments",
              set: {
                invoice: { asked: "invoice" },
                amount: { asked: "amount" },
                method: { asked: "method" },
              },
            },
            { do: "close" },
          ],
        },
      },
    },
  ],
};
/** Notes, found by the words typed into a search: over two columns, over a joined one, and over a saved query and SQL. */
const noteWidget = (id: string, binding: object, source: object = {}) => ({
  id,
  type: "core/table",
  at,
  data: {
    rows: {
      source: {
        visual: { table: "notes", columns: ["title", "body"], sort: [{ by: "title" }], ...source },
      },
      filters: [binding],
    },
  },
});
const searches = [
  noteWidget("notes_two", { filter: "find", columns: ["title", "body"] }),
  noteWidget("notes_one", { filter: "find", column: "body" }),
  noteWidget(
    "notes_joined",
    { filter: "find", columns: ["title", "invoice.number"] },
    { joins: ["invoice"] },
  ),
  {
    id: "notes_saved",
    type: "core/table",
    at,
    data: {
      rows: {
        source: { query: "reports/find-notes" },
        filters: [{ filter: "find", parameter: "words" }],
      },
    },
  },
];

/** SQL is written on dashboards only. */
const notesSql = {
  id: "notes_sql",
  type: "core/table",
  at,
  data: {
    rows: {
      source: {
        sql: "select title from notes where $1::text is null or title ilike '%' || $1 || '%' order by title",
      },
      filters: [{ filter: "find", parameter: "$1" }],
    },
  },
};

const screen = {
  title: "Invoices",
  pages: [
    {
      id: "main",
      title: "Invoices",
      widgets: [
        list,
        byTeam,
        byTeamNarrowed,
        byMonth,
        // The row chosen in the table above, and the user's own payment.
        {
          id: "chosen",
          type: "core/detail",
          at,
          data: { record: { source: { selected: "list" } } },
        },
        {
          id: "mine_own",
          type: "core/detail",
          at,
          data: { record: { source: { own: { table: "payments", by: "owner" } } } },
        },
        ...searches,
        {
          id: "filters",
          type: "core/filter",
          at: { x: 0, y: 30, w: 12, h: 2 },
          config: { filters: filters },
        },
      ],
    },
    recordPage,
    {
      id: "payment",
      title: "Payment",
      kind: "record",
      record: { table: "payments" },
      widgets: [
        {
          id: "detail",
          type: "core/detail",
          at,
          data: { record: { source: { record: "this" } } },
        },
      ],
    },
    newPayment,
  ],
};
/** A dashboard of SQL, and one that narrows rows by when they were made. */
const board = {
  title: "By team",
  widgets: [
    {
      id: "filters",
      type: "core/filter",
      at: { x: 0, y: 30, w: 12, h: 2 },
      config: {
        filters: [
          { name: "when", type: "date_range" },
          { name: "find", type: "search" },
        ],
      },
    },
    {
      id: "sql",
      type: "core/table",
      at,
      data: {
        rows: {
          source: {
            sql: "select team, sum(total) as total from invoices group by team order by team",
          },
        },
      },
    },
    {
      id: "dated_sql",
      type: "core/table",
      at,
      data: { rows: { source: { sql: "select number, created_at from invoices" } } },
    },
    {
      id: "sql_noted",
      type: "core/table",
      at,
      data: {
        rows: {
          // SQL that ends in a comment, with no line after it.
          source: { sql: "select number, team from invoices order by number -- by number" },
        },
      },
    },
    {
      ...list,
      id: "recent",
      data: {
        rows: {
          source: { visual: { table: "invoices", columns: ["number"], sort: [{ by: "number" }] } },
          filters: [{ filter: "when", column: "created_at" }],
        },
      },
    },
    {
      ...list,
      id: "dated",
      data: {
        rows: {
          source: {
            visual: {
              table: "invoices",
              columns: ["number", "created_at"],
              sort: [{ by: "number" }],
            },
          },
        },
      },
    },
    {
      ...byMonth,
      id: "monthly",
      at: { x: 0, y: 40, w: 12, h: 5 },
      data: {
        rows: {
          ...byMonth.data.rows,
          filters: [{ filter: "when", column: "created_at" }],
        },
      },
    },
    {
      ...byMonth,
      id: "against",
      at: { x: 0, y: 45, w: 12, h: 5 },
      data: {
        rows: {
          source: {
            visual: {
              table: "notes",
              groupBy: [{ column: "created_at", bucket: "day" }, { column: "invoice" }],
              measures: [{ fn: "count", as: "n" }],
            },
          },
          filters: [{ filter: "when", column: "created_at" }],
        },
      },
      config: { mark: "line", compare: true, compareTo: "when" },
    },
  ],
};

function bundle(): Bundle {
  const unsigned = {
    formatVersion: 3 as const,
    sdkVersion: "0.5.0",
    core: { min: "0.0.0", below: "99.0.0" },
    manifests: [
      manifest("table", "invoices", {
        columns: {
          number: { type: "text", required: true },
          team: { type: "text" },
          total: { type: "number" },
          status: { type: "enum", values: ["open", "paid"] },
        },
        policy: {
          type: "rules",
          rules: [{ allow: "read", when: { column: "team", in: "groups" } }],
        },
      }),
      manifest("table", "notes", {
        columns: {
          title: { type: "text", required: true },
          body: { type: "text" },
          team: { type: "text" },
          invoice: { type: "reference", references: "invoices" },
        },
        policy: {
          type: "rules",
          rules: [{ allow: "read", when: { column: "team", in: "groups" } }],
        },
      }),
      manifest("query", "reports/find-notes", {
        sql: "select title from notes where $1::text is null or title ilike '%' || $1 || '%' order by title",
        parameters: [{ name: "words", type: "text" }],
      }),
      // A table whose rows are named by a number.
      manifest("table", "gadgets", {
        display: "serial",
        columns: { serial: { type: "number", required: true } },
      }),
      manifest("table", "payments", {
        columns: {
          gadget: { type: "reference", references: "gadgets" },
          invoice: { type: "reference", references: "invoices", required: true },
          amount: { type: "number" },
          owner: { type: "text" },
          method: { type: "enum", values: ["card", "wire"] },
        },
      }),
      manifest("interface", "screens/invoices", screen),
      manifest("dashboard", "boards/by-team", {
        ...board,
        widgets: [...board.widgets, notesSql],
      }),
      manifest("app", "billing", { title: "Invoices", interface: "screens/invoices" }),
      // Number filters over money and a share: `costs` is a table that no end user may read.
      manifest("table", "fees", {
        columns: {
          fee: { type: "integer", description: "What is owed, in cents." },
          share: { type: "number" },
          nights: { type: "integer" },
        },
      }),
      manifest("table", "costs", {
        columns: { cost: { type: "integer", description: "What it costs us, in cents." } },
      }),
      manifest("interface", "screens/fees", {
        title: "Fees",
        pages: [
          {
            id: "main",
            title: "Fees",
            widgets: [
              {
                id: "filters",
                type: "core/filter",
                at: { x: 0, y: 0, w: 12, h: 2 },
                config: {
                  filters: ["fee", "share", "nights", "cost"].map((name) => ({
                    name,
                    type: "number",
                  })),
                },
              },
              {
                id: "fees",
                type: "core/table",
                at: { x: 0, y: 2, w: 12, h: 6 },
                data: {
                  rows: {
                    source: { visual: { table: "fees", columns: ["fee", "share", "nights"] } },
                    filters: ["fee", "share", "nights"].map((name) => ({
                      filter: name,
                      column: name,
                    })),
                  },
                },
                config: {
                  columns: [
                    { column: "fee" },
                    { column: "share", format: { style: "percent" } },
                    { column: "nights" },
                  ],
                },
              },
              {
                id: "costs",
                type: "core/table",
                at: { x: 0, y: 8, w: 12, h: 6 },
                data: {
                  rows: {
                    source: { visual: { table: "costs", columns: ["cost"] } },
                    filters: [
                      { filter: "cost", column: "cost" },
                      { filter: "nights", column: "cost" },
                      { filter: "fee", column: "cost" },
                    ],
                  },
                },
              },
            ],
          },
        ],
      }),
      manifest("app", "fees-app", { title: "Fees", interface: "screens/fees" }),
      manifest("binding", "bindings/fees-app", {
        role: "portal_user",
        principal: { type: "end_users" },
        resource: "fees-app",
      }),
      manifest("binding", "bindings/fees", {
        role: "portal_user",
        principal: { type: "end_users" },
        resource: "fees",
      }),
      manifest("binding", "bindings/app", {
        role: "portal_user",
        principal: { type: "end_users" },
        resource: "billing",
      }),
      manifest("binding", "bindings/rows", {
        role: "portal_user",
        principal: { type: "end_users" },
        resource: "invoices",
      }),
      manifest("binding", "bindings/notes", {
        role: "portal_user",
        principal: { type: "end_users" },
        resource: "notes",
      }),
      manifest("binding", "bindings/payments", {
        role: "portal_user",
        principal: { type: "end_users" },
        resource: "payments",
      }),
    ],
    code: "export {};",
    assets: [],
  };
  return { ...unsigned, digest: bundleDigest(unsigned) } as Bundle;
}

/** A browser at the instance's address: it keeps the cookies it is given. */
function browser() {
  const jar = new Map<string, string>();
  const call = async (
    method: "GET" | "POST" | "PUT" | "DELETE",
    url: string,
    form?: Record<string, string>,
    json?: unknown,
  ) => {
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
        ...(json !== undefined ? { "content-type": "application/json" } : {}),
        ...(json !== undefined || method === "DELETE" ? { origin: `http://${MAIN}` } : {}),
      },
      ...(form ? { payload: new URLSearchParams(form).toString() } : {}),
      ...(json !== undefined ? { payload: JSON.stringify(json) } : {}),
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
    put: (url: string, json: unknown) => call("PUT", url, undefined, json),
    delete: (url: string) => call("DELETE", url),
  };
}

/** Makes an end user who has chosen a password, in a group of end users, and signs them in. */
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
  return { browser: visitor, id: created.body.endUser.id as string };
}

/** The data of a widget, as someone signed in with a browser (an end user) reads it. */
const asked = (
  who: { get: (url: string) => Promise<{ status: number; body: Any }> },
  query: Record<string, string | object>,
  prefix = "",
) => {
  const params = new URLSearchParams(
    Object.entries(query).map(([key, value]): [string, string] => [
      key,
      typeof value === "string" ? value : JSON.stringify(value),
    ]),
  );
  return who.get(`${prefix}${ws()}/widget-data?${params}`);
};
const onPage = (widget: string, more: Record<string, string | object> = {}) => ({
  of: "interface",
  path: "screens/invoices",
  page: "main",
  widget,
  ...more,
});

let ivy: Awaited<ReturnType<typeof endUser>>;
let jon: Awaited<ReturnType<typeof endUser>>;

beforeAll(async () => {
  runtime = mkdtempSync(join(tmpdir(), "vx-screens-"));
  mkdirSync(join(runtime, "assets"));
  writeFileSync(join(runtime, "index.html"), "<!doctype html><html><body></body></html>");
  t = await startTestApp({ config: { screensDir: runtime } });
  roles = Object.fromEntries(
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
  const seeded = await alice.post(`${ws()}/rows/invoices`, {
    rows: [
      { number: "INV-1", team: "finance", total: 10, status: "open" },
      { number: "INV-2", team: "finance", total: 20, status: "paid" },
      { number: "INV-3", team: "sales", total: 5, status: "open" },
    ],
  });
  expect(seeded.status, JSON.stringify(seeded.body)).toBe(201);
  const invoiceIds = Object.fromEntries(
    (await alice.get(`${ws()}/rows/invoices?limit=1000`)).body.items.map((row: Any) => [
      row.number,
      row.id,
    ]),
  );
  const noted = await alice.post(`${ws()}/rows/notes`, {
    rows: [
      {
        title: "Late payment",
        body: "call about the 100% discount",
        team: "finance",
        invoice: invoiceIds["INV-1"],
      },
      {
        title: "Reminder_sent",
        body: "awaiting a reply",
        team: "finance",
        invoice: invoiceIds["INV-2"],
      },
      { title: "Discount", body: "100 percent paid", team: "finance" },
      {
        title: "Late reminder",
        body: "ping the buyer about 100%",
        team: "sales",
        invoice: invoiceIds["INV-3"],
      },
    ],
  });
  expect(noted.status, JSON.stringify(noted.body)).toBe(201);
  ivy = await endUser("ivy@customer.example", "finance");
  jon = await endUser("jon@customer.example", "sales");
}, 60_000);

afterAll(async () => {
  await t?.stop();
  rmSync(runtime, { recursive: true, force: true });
});

describe("rows and totals of a widget, as whoever asks", () => {
  test("two groups of end users open one widget and are given different rows", async () => {
    const rows = async (who: typeof ivy) => {
      const read = await asked(who.browser, onPage("list"), "/api/v1");
      expect(read.status, JSON.stringify(read.body)).toBe(200);
      return read.body.inputs.rows;
    };
    const finance = await rows(ivy);
    expect(finance.shape).toBe("rows");
    expect(finance.rows.map((row: Any) => row.number)).toEqual(["INV-1", "INV-2"]);
    expect(finance.columns.map((column: Any) => [column.name, column.label])).toEqual([
      ["id", "Id"],
      ["number", "Number"],
      ["team", "Team"],
    ]);
    expect((await rows(jon)).rows.map((row: Any) => row.number)).toEqual(["INV-3"]);
    // Totals are of the rows each is given, too.
    const total = async (who: typeof ivy) =>
      (await asked(who.browser, onPage("by_team"), "/api/v1")).body.inputs.rows;
    const summary = await total(ivy);
    expect(summary.shape).toBe("summary");
    expect(summary.breakdowns).toEqual(["team"]);
    expect(summary.values).toEqual(["total"]);
    expect(summary.rows).toEqual([{ team: "finance", total: 30 }]);
    expect((await total(jon)).rows).toEqual([{ team: "sales", total: 5 }]);
    // Staff who may read every row are given every row.
    const staff = await asked(alice, onPage("by_team"));
    expect(staff.body.inputs.rows.rows).toEqual([
      { team: "finance", total: 30 },
      { team: "sales", total: 5 },
    ]);
  });

  test("an end user can read the page's widgets only if they may open an app that serves it", async () => {
    const guest = await asked(browser(), onPage("list"), "/api/v1");
    expect(guest.status).toBe(404);
    expect(
      (await asked(ivy.browser, onPage("list", { path: "screens/never" }), "/api/v1")).status,
    ).toBe(404);
  });

  test("a widget that is not on the page, and a page that is not there, are 404", async () => {
    expect((await asked(alice, onPage("nope"))).status).toBe(404);
    expect((await asked(alice, onPage("list", { page: "other" }))).status).toBe(404);
    expect((await asked(alice, onPage("list", { input: "other" }))).status).toBe(404);
    expect(
      (await asked(alice, { of: "dashboard", path: "boards/by-team", widget: "nope" })).status,
    ).toBe(404);
    expect(
      (await asked(alice, { of: "dashboard", path: "boards/never", widget: "sql" })).status,
    ).toBe(404);
    // An interface's widget is on a page: say which.
    expect(
      (await asked(alice, { of: "interface", path: "screens/invoices", widget: "list" })).status,
    ).toBe(400);
  });

  test("a bad filter value is a 400", async () => {
    const ask = (filters: unknown) =>
      asked(alice, {
        of: "dashboard",
        path: "boards/by-team",
        widget: "recent",
        filters: filters as object,
      });
    expect((await ask({ when: "sometime" })).status).toBe(400);
    expect((await ask({ when: { from: "2026-02-30", to: "2026-03-01" } })).status).toBe(400);
    expect((await ask({ when: { from: "2026-03-02", to: "2026-03-01" } })).status).toBe(400);
    // A month that does not exist is no date at all, and not another day.
    for (const when of [
      { from: "2026-13-01", to: "2026-12-31" },
      { from: "2026-01-01", to: "2026-01-99" },
    ]) {
      const odd = await ask({ when });
      expect(odd.status).toBe(400);
      expect(odd.body.errors[0]).toMatchObject({
        path: "/filters/when",
        message: expect.stringContaining("is a day as YYYY-MM-DD"),
      });
    }
    expect((await ask({ unknown: 1 })).status).toBe(400);
    expect((await ask([1])).status).toBe(400);
    const notJson = await alice.get(
      `${ws()}/widget-data?of=dashboard&path=boards/by-team&widget=recent&filters=%7Bnope`,
    );
    expect(notJson.status).toBe(400);
    // The kernel's usual error body says what is wrong, and where.
    const refused = await ask({ when: "sometime" });
    expect(refused.body.errors[0].path).toBe("/filters/when");
  });
});

describe("a search", () => {
  const find = (
    who: { get: (url: string) => Promise<{ status: number; body: Any }> },
    widget: string,
    words: unknown,
    prefix = "",
  ) => asked(who, onPage(widget, { filters: { find: words } as object }), prefix);
  const titles = async (widget: string, words: unknown, who: Any = ivy.browser) => {
    const read = await find(who, widget, words, who === alice ? "" : "/api/v1");
    expect(read.status, JSON.stringify(read.body)).toBe(200);
    return read.body.inputs.rows.rows.map((row: Any) => row.title);
  };

  test("keeps a row when a word is in any of its columns, whatever the case", async () => {
    expect(await titles("notes_two", "late")).toEqual(["Late payment"]);
    expect(await titles("notes_two", "REPLY")).toEqual(["Reminder_sent"]);
    // The body alone: "late" is only in a title.
    expect(await titles("notes_one", "late")).toEqual([]);
    expect(await titles("notes_one", "reply")).toEqual(["Reminder_sent"]);
  });

  test("needs every word, each in any column", async () => {
    // "late" is in a title and "call" in the body of the same note.
    expect(await titles("notes_two", "late call")).toEqual(["Late payment"]);
    expect(await titles("notes_two", "  late   call ")).toEqual(["Late payment"]);
    // "late" and "reply" are in two different notes.
    expect(await titles("notes_two", "late reply")).toEqual([]);
  });

  test("looks for a word as written: % and _ are letters", async () => {
    expect(await titles("notes_two", "%")).toEqual(["Late payment"]);
    expect(await titles("notes_two", "_")).toEqual(["Reminder_sent"]);
    expect(await titles("notes_two", "100%")).toEqual(["Late payment"]);
    expect(await titles("notes_two", "\\")).toEqual([]);
  });

  test("narrows nothing when it is empty or only spaces", async () => {
    const all = ["Discount", "Late payment", "Reminder_sent"];
    expect(await titles("notes_two", "")).toEqual(all);
    expect(await titles("notes_two", "   ")).toEqual(all);
    expect(await titles("notes_two", null)).toEqual(all);
    const left = await asked(ivy.browser, onPage("notes_two"), "/api/v1");
    expect(left.body.inputs.rows.rows).toHaveLength(3);
  });

  test("reaches a column of a joined table", async () => {
    expect(await titles("notes_joined", "inv-2")).toEqual(["Reminder_sent"]);
    expect(await titles("notes_joined", "inv-2 reminder")).toEqual(["Reminder_sent"]);
    expect(await titles("notes_joined", "inv-2 late")).toEqual([]);
  });

  test("fills the parameter of a saved query or of SQL with the words, or nothing", async () => {
    expect(await titles("notes_saved", "  reminder ")).toEqual(["Reminder_sent"]);
    expect(await titles("notes_saved", "")).toEqual(["Discount", "Late payment", "Reminder_sent"]);
    // SQL is on a dashboard, which staff read.
    const sql = async (words: string) => {
      const read = await asked(alice, {
        of: "dashboard",
        path: "boards/by-team",
        widget: "notes_sql",
        filters: { find: words } as object,
      });
      expect(read.status, JSON.stringify(read.body)).toBe(200);
      return read.body.inputs.rows.rows.map((row: Any) => row.title);
    };
    expect(await sql("  reminder ")).toEqual(["Late reminder", "Reminder_sent"]);
    expect(await sql("   ")).toHaveLength(4);
  });

  test("is read under each group's row policy", async () => {
    expect(await titles("notes_two", "late")).toEqual(["Late payment"]);
    expect(await titles("notes_two", "late", jon.browser)).toEqual(["Late reminder"]);
    expect(await titles("notes_two", "100%", jon.browser)).toEqual(["Late reminder"]);
    expect(await titles("notes_two", "discount", jon.browser)).toEqual([]);
    expect(await titles("notes_joined", "inv-3", jon.browser)).toEqual(["Late reminder"]);
    // Staff who may read every row see them all.
    expect(await titles("notes_two", "late", alice)).toEqual(["Late payment", "Late reminder"]);
  });

  test("is refused when it is not words, or too long, or too many", async () => {
    for (const bad of [5, ["a"], "x".repeat(201), "a b c d e f g h i j k"]) {
      const read = await find(alice, "notes_two", bad);
      expect(read.status).toBe(400);
      expect(read.body.errors[0].path).toBe("/filters/find");
    }
  });

  test("is not offered as a choice's values", async () => {
    const read = await alice.get(
      `${ws()}/filter-options?of=interface&path=screens/invoices&page=main&filter=find`,
    );
    expect(read.status).toBe(400);
  });
});

describe("a date range", () => {
  test("includes its last day, and a name stands for days counted back from today", async () => {
    const day = (offset: number) =>
      new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
    const read = async (when: unknown) => {
      const answer = await asked(alice, {
        of: "dashboard",
        path: "boards/by-team",
        widget: "recent",
        filters: { when } as object,
      });
      expect(answer.status, JSON.stringify(answer.body)).toBe(200);
      return answer.body.inputs.rows.rows.map((row: Any) => row.number);
    };
    // Everything was made a moment ago: a range that ends today has it, a range that ended yesterday does not.
    expect(await read({ from: day(-3), to: day(0) })).toEqual(["INV-1", "INV-2", "INV-3"]);
    expect(await read({ from: day(0), to: day(0) })).toEqual(["INV-1", "INV-2", "INV-3"]);
    expect(await read({ from: day(-3), to: day(-1) })).toEqual([]);
    expect(await read({ to: day(0) })).toEqual(["INV-1", "INV-2", "INV-3"]);
    expect(await read("today")).toEqual(["INV-1", "INV-2", "INV-3"]);
    expect(await read("last_month")).toEqual([]);
    // Not set, it narrows nothing.
    expect(await read(null)).toEqual(["INV-1", "INV-2", "INV-3"]);
  });
});

describe("a summary says the period it was cut into, and the days asked for (WID-16)", () => {
  test("a chart can put back the periods with nothing in them by that step, to those ends", async () => {
    const read = async (filters: object) => {
      const answer = await asked(alice, {
        of: "dashboard",
        path: "boards/by-team",
        widget: "monthly",
        filters,
      });
      expect(answer.status, JSON.stringify(answer.body)).toBe(200);
      return answer.body.inputs.rows;
    };
    const ranged = await read({ when: { from: "2026-01-01", to: "2026-12-31" } });
    expect(ranged.buckets).toEqual({ created_at_month: "month" });
    // And what each value is, so that a pivot totals only what can be totalled (WID-20).
    expect(ranged.measures).toEqual({ n: "count" });
    expect(ranged.span).toEqual({ from: "2026-01-01", to: "2026-12-31" });
    // No range asked for: the period is known and there are no ends to give.
    const open = await read({ when: null });
    expect(open.buckets).toEqual({ created_at_month: "month" });
    expect(open.span).toBeUndefined();
  });
});

describe("a summary compared with the period before (#997)", () => {
  test("says the days it is compared over, and names the groups only the period before has", async () => {
    const day = (offset: number) =>
      new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
    // Every note was made a moment ago: none in the two days asked for, all in the two before.
    const when = { from: day(1), to: day(2) };
    const answer = await asked(alice, {
      of: "dashboard",
      path: "boards/by-team",
      widget: "against",
      filters: { when },
    });
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    const read = answer.body.inputs.rows;
    expect(read.rows).toEqual([]);
    expect(read.compared).toEqual(when);
    expect(read.previous).toHaveLength(4);
    expect(Object.values(read.names.invoice).sort()).toEqual(["INV-1", "INV-2", "INV-3"]);
  });
});

describe("a date range in the reader's zone (D21)", () => {
  test("the day a row was made in is the reader's day, whatever UTC's is", async () => {
    // Everything was made a moment ago. Of these two zones, one is on another day than UTC now.
    for (const zone of ["Pacific/Kiritimati", "Pacific/Pago_Pago"]) {
      const today = new Intl.DateTimeFormat("en-CA", { timeZone: zone }).format(new Date());
      const answer = await alice.get(
        `${ws()}/widget-data?of=dashboard&path=boards/by-team&widget=recent&zone=${zone}&filters=${encodeURIComponent(
          JSON.stringify({ when: { from: today, to: today } }),
        )}`,
      );
      expect(answer.status, JSON.stringify(answer.body)).toBe(200);
      expect(answer.body.inputs.rows.rows.length, zone).toBe(3);
      // And "today" by name is that day too.
      const named = await alice.get(
        `${ws()}/widget-data?of=dashboard&path=boards/by-team&widget=recent&zone=${zone}&filters=${encodeURIComponent(
          JSON.stringify({ when: "today" }),
        )}`,
      );
      expect(named.body.inputs.rows.rows.length, `${zone} today`).toBe(3);
    }
  });
});

describe("a dashboard's widget over SQL", () => {
  test("is read under each table's row policy, for whoever asks", async () => {
    // Members who hold the permission to read dashboards and rows, in a group a rule names.
    const role = await alice.post(`/tenants/${tenant}/roles`, {
      name: "board_reader",
      permissions: ["dashboard:read", "data:read"],
    });
    expect(role.status, JSON.stringify(role.body)).toBe(201);
    const bob = await alice.post(`/tenants/${tenant}/members`, {
      email: "bob@acme.example",
      name: "Bob",
      password: PASSWORD,
    });
    await alice.post(`/tenants/${tenant}/bindings`, {
      principalType: "member",
      principalId: bob.body.id,
      roleId: role.body.id,
      workspaceId: dev,
    });
    const group = await alice.post(`/tenants/${tenant}/groups`, { name: "finance" });
    expect(group.status, JSON.stringify(group.body)).toBe(201);
    await alice.put(`/tenants/${tenant}/groups/${group.body.id}/members/${bob.body.id}`);
    const bobs = await t.signIn("bob@acme.example", PASSWORD);

    const sql = { of: "dashboard", path: "boards/by-team", widget: "sql" };
    const mine = await asked(bobs, sql);
    expect(mine.status, JSON.stringify(mine.body)).toBe(200);
    // Bob is in finance: the SQL sees the finance rows, and not the sales one.
    expect(mine.body.inputs.rows.rows).toEqual([{ team: "finance", total: 30 }]);
    expect(mine.body.inputs.rows.shape).toBe("rows");
    expect(mine.body.inputs.rows.columns.map((column: Any) => column.name)).toEqual([
      "team",
      "total",
    ]);
    // Alice reads every row.
    expect((await asked(alice, sql)).body.inputs.rows.rows).toEqual([
      { team: "finance", total: 30 },
      { team: "sales", total: 5 },
    ]);
    // Someone who may not read the table is told which permission is missing.
    const plain = await alice.post(`/tenants/${tenant}/members`, {
      email: "pat@acme.example",
      name: "Pat",
      password: PASSWORD,
    });
    const viewer = await alice.post(`/tenants/${tenant}/roles`, {
      name: "board_only",
      permissions: ["dashboard:read"],
    });
    await alice.post(`/tenants/${tenant}/bindings`, {
      principalType: "member",
      principalId: plain.body.id,
      roleId: viewer.body.id,
      workspaceId: dev,
    });
    const pats = await t.signIn("pat@acme.example", PASSWORD);
    const refused = await asked(pats, sql);
    expect(refused.status).toBe(403);
    expect(refused.body.detail).toContain("data:read");
  });
});

describe("a draft", () => {
  const draft = (extra: object) => ({
    ...screen,
    // Its filters are kept: the page's Search and filter widget is its last.
    pages: [
      { ...screen.pages[0], widgets: [list, byTeam, extra, screen.pages[0]?.widgets.at(-1)] },
    ],
  });
  const added = {
    id: "extra",
    type: "core/table",
    at: { x: 0, y: 11, w: 12, h: 5 },
    data: { rows: { source: { visual: { table: "invoices", columns: ["number"] } } } },
  };

  test("is read by an editor, and by nobody who may only use the app", async () => {
    const saved = await alice.put(`${ws()}/drafts/screens/invoices`, {
      kind: "interface",
      schemaVersion: 2,
      body: draft(added),
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    const asEditor = await asked(alice, onPage("extra", { draft: "1" }));
    expect(asEditor.status, JSON.stringify(asEditor.body)).toBe(200);
    expect(asEditor.body.inputs.rows.rows.map((row: Any) => row.number).sort()).toEqual([
      "INV-1",
      "INV-2",
      "INV-3",
    ]);
    // What is deployed has no such widget.
    expect((await asked(alice, onPage("extra"))).status).toBe(404);
    // An end user is refused the draft, though they may open the app, and the deployed page is theirs.
    const refused = await asked(ivy.browser, onPage("extra", { draft: "1" }), "/api/v1");
    expect(refused.status).toBe(403);
    expect((await asked(ivy.browser, onPage("list", { draft: "1" }), "/api/v1")).status).toBe(403);
    expect((await asked(ivy.browser, onPage("list"), "/api/v1")).status).toBe(200);
    // The interface read says the same.
    expect(
      (await ivy.browser.get(`/api/v1${ws()}/interfaces/screens/invoices?draft=1`)).status,
    ).toBe(403);
    const body = (await alice.get(`${ws()}/interfaces/screens/invoices?draft=1`)).body;
    expect(body.body.pages[0].widgets.map((widget: Any) => widget.id)).toEqual([
      "list",
      "by_team",
      "extra",
      "filters",
    ]);
    expect(
      (await alice.get(`${ws()}/interfaces/screens/invoices`)).body.body.pages[0].widgets,
    ).toHaveLength(7 + searches.length);
    // A dashboard's draft is read the same way.
    expect(
      (await asked(alice, { of: "dashboard", path: "boards/by-team", widget: "sql", draft: "1" }))
        .status,
    ).toBe(200);
    expect(
      (
        await asked(
          ivy.browser,
          { of: "dashboard", path: "boards/by-team", widget: "sql", draft: "1" },
          "/api/v1",
        )
      ).status,
    ).toBe(403);
  });
});

describe("how the number filters of a page are typed", () => {
  const formats = (
    who: { get: (url: string) => Promise<{ status: number; body: Any }> },
    prefix = "",
    more = "",
  ) => who.get(`${prefix}${ws()}/filter-formats?of=interface&path=screens/fees&page=main${more}`);
  const cents = { style: "currency", currency: "USD", minorUnits: true };

  test("is as their columns are shown, and a plain number is left out", async () => {
    const read = await formats(alice);
    expect(read.status, JSON.stringify(read.body)).toBe(200);
    expect(read.body).toEqual({
      formats: { fee: cents, share: { style: "percent" }, cost: cents },
    });
  });

  test("says nothing of a table that the caller may not read", async () => {
    const read = await formats(ivy.browser, "/api/v1");
    expect(read.status, JSON.stringify(read.body)).toBe(200);
    expect(read.body).toEqual({ formats: { fee: cents, share: { style: "percent" } } });
  });

  test("is not there for someone who may not open the page", async () => {
    expect((await formats(browser(), "/api/v1")).status).toBe(404);
    expect((await formats(ivy.browser, "/api/v1", "&draft=1")).status).toBe(403);
  });
});

describe("the values a choice filter offers", () => {
  const options = (
    who: { get: (url: string) => Promise<{ status: number; body: Any }> },
    filter: string,
    prefix = "",
    more = "",
  ) =>
    who.get(
      `${prefix}${ws()}/filter-options?of=interface&path=screens/invoices&page=main&filter=${filter}${more}`,
    );

  test("are the column's distinct values, as the caller may read the table, sorted", async () => {
    expect((await options(alice, "team")).body.values).toEqual(["finance", "sales"]);
    // Two groups of end users are offered only what their rows hold.
    expect((await options(ivy.browser, "team", "/api/v1")).body.values).toEqual(["finance"]);
    expect((await options(jon.browser, "team", "/api/v1")).body.values).toEqual(["sales"]);
  });

  test("are an enum's own values, and a filter's own choices are not read from a table", async () => {
    expect((await options(alice, "status")).body.values).toEqual(["open", "paid"]);
    // In the choice's words: its own label, else the value with a capital ("Paid").
    expect((await options(alice, "status")).body.labels).toEqual({ open: "Open", paid: "Paid" });
    expect((await options(alice, "team")).body.labels).toBeUndefined();
    expect((await options(alice, "fixed")).status).toBe(400);
  });

  test("are not there for a filter the page lacks, or for someone who may not open the page", async () => {
    expect((await options(alice, "nope")).status).toBe(404);
    expect((await options(browser(), "team", "/api/v1")).status).toBe(404);
    // A draft is only for those who may edit it.
    expect((await options(ivy.browser, "team", "/api/v1", "&draft=1")).status).toBe(403);
    expect((await options(alice, "team", "", "&draft=1")).status).toBe(200);
  });
});

describe("what a column holds, counted", () => {
  const values = (
    who: { get: (url: string) => Promise<{ status: number; body: Any }> },
    table: string,
    column: string,
    prefix = "",
  ) =>
    who.get(`${prefix}${ws()}/column-values?table=${encodeURIComponent(table)}&column=${column}`);
  const counts = (
    who: { get: (url: string) => Promise<{ status: number; body: Any }> },
    table: string,
    prefix = "",
  ) => who.get(`${prefix}${ws()}/column-counts?table=${encodeURIComponent(table)}`);

  test("the values come with their rows, the most first, as the caller may read the table", async () => {
    const all = (await values(alice, "invoices", "team")).body;
    expect(all).toEqual({
      values: [
        { value: "finance", count: 2 },
        { value: "sales", count: 1 },
      ],
      distinct: 2,
      rows: 3,
      empty: 0,
    });
    // Two groups of end users are counted what their rows hold, and nothing else.
    expect((await values(ivy.browser, "invoices", "team", "/api/v1")).body).toEqual({
      values: [{ value: "finance", count: 2 }],
      distinct: 1,
      rows: 2,
      empty: 0,
    });
    expect((await values(jon.browser, "invoices", "team", "/api/v1")).body.values).toEqual([
      { value: "sales", count: 1 },
    ]);
    // Every row differs: as many different values as rows.
    expect((await values(alice, "invoices", "number")).body).toMatchObject({
      distinct: 3,
      rows: 3,
    });
  });

  test("an enum lists all its values in its own order, the ones no row has with a zero", async () => {
    expect((await values(alice, "invoices", "status")).body.values).toEqual([
      { value: "open", count: 2 },
      { value: "paid", count: 1 },
    ]);
    // Jon sees one open invoice, and none paid.
    const jons = (await values(jon.browser, "invoices", "status", "/api/v1")).body;
    expect(jons.values).toEqual([
      { value: "open", count: 1 },
      { value: "paid", count: 0 },
    ]);
    expect(jons.distinct).toBe(2);
    // A column with no value in a row counts those apart.
    expect((await values(alice, "payments", "method")).body).toMatchObject({
      values: [
        { value: "card", count: 0 },
        { value: "wire", count: 0 },
      ],
      empty: expect.any(Number),
    });
  });

  test("a column that is not there, or holds no single value, is refused, and so is a table", async () => {
    expect((await values(alice, "invoices", "nope")).status).toBe(400);
    expect((await values(alice, "nothing", "team")).status).toBe(404);
    expect((await values(alice, "invoices", "team", "")).status).toBe(200);
    for (const type of ["json", "file", "enum_list"]) {
      expect(() =>
        refuseColumn(
          {
            name: "t",
            schema: "s",
            table: "t",
            key: "id",
            columns: [
              {
                name: "c",
                physicalName: "c",
                type,
                required: false,
                hasDefault: false,
                writable: true,
              },
            ],
            managed: true,
            policy: { type: "open" } as never,
            resourceId: null,
          },
          "c",
        ),
      ).toThrow(/not listed/);
    }
  });

  test("whoever may not read the table is refused", async () => {
    // Pat, made above, may open dashboards and read no table.
    const pat = await t.signIn("pat@acme.example", PASSWORD);
    expect((await values(pat, "invoices", "team")).status).toBe(403);
    expect((await counts(pat, "invoices")).status).toBe(403);
    expect((await values(browser(), "invoices", "team", "/api/v1")).status).toBeGreaterThanOrEqual(
      401,
    );
  });

  test("the number of different values of every column comes in one answer, as each caller reads the table", async () => {
    expect((await counts(alice, "invoices")).body).toEqual({
      rows: 3,
      columns: {
        id: 3,
        created_at: 1,
        updated_at: 1,
        number: 3,
        team: 2,
        total: 3,
        status: 2,
      },
    });
    const ivys = (await counts(ivy.browser, "invoices", "/api/v1")).body;
    expect(ivys.rows).toBe(2);
    expect(ivys.columns).toMatchObject({ team: 1, number: 2, status: 2 });
    expect((await counts(jon.browser, "invoices", "/api/v1")).body.rows).toBe(1);
    expect((await counts(alice, "nothing")).status).toBe(404);
  });

  test("only so many rows are looked at, so many values listed, and so many different counted, and it says so", async () => {
    const was = { ...COLUMN_LIMITS };
    try {
      COLUMN_LIMITS.sampleRows = 2;
      const sampled = (await values(alice, "invoices", "team")).body;
      expect(sampled).toMatchObject({ rows: 2, sampled: true });
      expect(sampled.values.reduce((sum: number, one: Any) => sum + one.count, 0)).toBe(2);
      const sampledCounts = (await counts(alice, "invoices")).body;
      expect(sampledCounts).toMatchObject({ rows: 2, sampled: true });
      COLUMN_LIMITS.sampleRows = was.sampleRows;

      COLUMN_LIMITS.listed = 1;
      expect((await values(alice, "invoices", "number")).body).toMatchObject({
        values: [{ count: 1 }],
        distinct: 3,
      });
      COLUMN_LIMITS.listed = was.listed;

      COLUMN_LIMITS.distinct = 2;
      expect((await values(alice, "invoices", "number")).body).toMatchObject({
        distinct: 2,
        more: true,
      });
      expect((await counts(alice, "invoices")).body).toMatchObject({
        columns: { number: 2, team: 2 },
        more: expect.arrayContaining(["number", "id"]),
      });
    } finally {
      Object.assign(COLUMN_LIMITS, was);
    }
    // Back at the real limits, nothing is said to be cut short.
    const whole = (await values(alice, "invoices", "number")).body;
    expect(whole.more).toBeUndefined();
    expect(whole.sampled).toBeUndefined();
  });
});

describe("a rows input is read a page at a time", () => {
  test("by a cursor that ends when the rows do", async () => {
    const more = Array.from({ length: 120 }, (_, index) => ({
      number: `B-${String(index).padStart(3, "0")}`,
      team: "bulk",
      total: 1,
    }));
    expect((await alice.post(`${ws()}/rows/invoices`, { rows: more })).status).toBe(201);
    // A table's page is its "Rows at a time", 25 unless it says; the first page says how many there are.
    const first = (await asked(alice, onPage("list"))).body.inputs.rows;
    expect(first.rows).toHaveLength(25);
    expect(first.total).toBe(123);
    expect(typeof first.next).toBe("string");
    const all = first.rows.map((row: Any) => row.id);
    let next: string | undefined = first.next;
    while (next) {
      const page = (await asked(alice, onPage("list", { input: "rows", cursor: next }))).body.inputs
        .rows;
      expect(page.total).toBeUndefined();
      all.push(...page.rows.map((row: Any) => row.id));
      next = page.next;
    }
    expect(all).toHaveLength(123);
    expect(new Set(all).size).toBe(123);
    // A download asks for bigger pages, and the order is the table's, over every row.
    const big = (
      await asked(alice, onPage("list", { input: "rows", cursor: first.next, size: "200" }))
    ).body.inputs.rows;
    expect(big.rows).toHaveLength(98);
    const sorted = (await asked(alice, onPage("list", { sort: "-number" }))).body.inputs.rows;
    expect(sorted.rows[0].number >= sorted.rows[24].number).toBe(true);
    expect((await asked(alice, onPage("list", { sort: "nope" }))).status).toBe(400);
    // A column of the table that the widget does not read: its order is not for asking either.
    expect((await asked(alice, onPage("list", { sort: "total" }))).status).toBe(400);
    // A cursor that was not given is refused, and so is a cursor with no input.
    expect((await asked(alice, onPage("list", { input: "rows", cursor: "!!" }))).status).toBe(400);
    expect((await asked(alice, onPage("list", { cursor: first.next }))).status).toBe(400);
  });
});

describe("a reader's filters by column (#731)", () => {
  const rowsOf = async (
    who: { get: (url: string) => Promise<{ status: number; body: Any }> },
    widget: object,
    prefix = "",
  ) => {
    const read = await asked(who, widget as Record<string, string | object>, prefix);
    expect(read.status, JSON.stringify(read.body)).toBe(200);
    return read.body.inputs.rows;
  };

  test("narrow every row the page's filters leave, on the server, and the count is of what they leave", async () => {
    // 100 of the 123 invoices are B-000 to B-099: the first page has 25 of them, and says 100.
    const first = await rowsOf(
      alice,
      onPage("list", { filter: [{ column: "number", op: "contains", value: "b-0" }] }),
    );
    expect(first.rows).toHaveLength(25);
    expect(first.total).toBe(100);
    expect(first.rows.every((row: Any) => row.number.startsWith("B-0"))).toBe(true);
    // The next page is read under the same filters.
    const second = await rowsOf(
      alice,
      onPage("list", {
        input: "rows",
        cursor: first.next,
        filter: [{ column: "number", op: "contains", value: "b-0" }],
      }),
    );
    expect(second.rows.every((row: Any) => row.number.startsWith("B-0"))).toBe(true);
    // A few values, with the order asked of the server too.
    const teams = await rowsOf(
      alice,
      onPage("list", {
        sort: "-number",
        filter: [{ column: "team", op: "in", value: ["finance"] }],
      }),
    );
    expect(teams.rows.map((row: Any) => row.number)).toEqual(["INV-2", "INV-1"]);
    // Two filters are both kept.
    const both = await rowsOf(
      alice,
      onPage("list", {
        filter: [
          { column: "team", op: "in", value: ["finance", "sales"] },
          { column: "number", op: "contains", value: "3" },
        ],
      }),
    );
    expect(both.rows.map((row: Any) => row.number)).toEqual(["INV-3"]);
  });

  test("a reader filters only the rows they may see, and no count tells of the others", async () => {
    // Ivy's group sees the finance invoices only: a filter for sales finds none, and says no total.
    const sales = await rowsOf(
      ivy.browser,
      onPage("list", { filter: [{ column: "team", op: "in", value: ["sales"] }] }),
      "/api/v1",
    );
    expect(sales.rows).toEqual([]);
    expect(sales.total).toBeUndefined();
    const bulk = await rowsOf(
      ivy.browser,
      onPage("list", { filter: [{ column: "number", op: "contains", value: "B-" }] }),
      "/api/v1",
    );
    expect(bulk.rows).toEqual([]);
    expect(bulk.total).toBeUndefined();
  });

  test("a saved query and SQL are filtered as their result", async () => {
    const saved = await rowsOf(
      alice,
      onPage("notes_saved", { filter: [{ column: "title", op: "contains", value: "LATE" }] }),
    );
    expect(saved.rows.map((row: Any) => row.title).sort()).toEqual(
      saved.rows
        .map((row: Any) => row.title)
        .filter((title: string) => /late/i.test(title))
        .sort(),
    );
    expect(saved.rows.length).toBeGreaterThan(0);
    // A dashboard's SQL: numbers from and to, both included.
    const sql = (filter: object[]) =>
      rowsOf(alice, { of: "dashboard", path: "boards/by-team", widget: "sql", filter });
    const all = (await sql([])).rows as { team: string; total: number }[];
    const least = Math.min(...all.map((row) => Number(row.total)));
    const from = await sql([{ column: "total", op: "gte", value: least + 1 }]);
    expect(from.rows.every((row: Any) => Number(row.total) >= least + 1)).toBe(true);
    expect(from.rows.length).toBe(all.length - 1);
    const between = await sql([{ column: "total", op: "between", value: [least, least] }]);
    expect(between.rows.map((row: Any) => Number(row.total))).toEqual([least]);
    expect((await sql([{ column: "team", op: "in", value: ["sales"] }])).rows).toEqual([
      expect.objectContaining({ team: "sales" }),
    ]);
  });

  test("SQL that ends in a comment keeps its filters and its count", async () => {
    const noted = (filter: object[]) =>
      rowsOf(alice, { of: "dashboard", path: "boards/by-team", widget: "sql_noted", filter });
    const all = await noted([]);
    expect(all.rows).toHaveLength(25);
    expect(all.total).toBe(123);
    const some = await noted([{ column: "number", op: "contains", value: "b-0" }]);
    expect(some.rows).toHaveLength(25);
    expect(some.total).toBe(100);
    expect(some.rows.every((row: Any) => row.number.startsWith("B-0"))).toBe(true);
  });

  test("days are whole, from and to", async () => {
    const today = new Date().toISOString().slice(0, 10);
    const dated = (filter: object[]) =>
      rowsOf(alice, { of: "dashboard", path: "boards/by-team", widget: "dated", filter });
    // Every invoice was made today (UTC): up to today keeps them all, today to today too, and
    // days before or after keep none.
    const all = await dated([]);
    const every = all.total ?? all.rows.length;
    const upTo = await dated([{ column: "created_at", op: "lte", value: today }]);
    expect(upTo.total ?? upTo.rows.length).toBe(every);
    const on = await dated([{ column: "created_at", op: "between", value: [today, today] }]);
    expect(on.total ?? on.rows.length).toBe(every);
    expect((await dated([{ column: "created_at", op: "lte", value: "2000-01-01" }])).rows).toEqual(
      [],
    );
    expect((await dated([{ column: "created_at", op: "gte", value: "2999-01-01" }])).rows).toEqual(
      [],
    );
  });

  test("a day that does not exist is refused, by a table and by a saved query", async () => {
    const odd = async (query: Record<string, string | object>) => {
      const read = await asked(alice, query);
      return { status: read.status, code: read.body.code, errors: read.body.errors };
    };
    const board = { of: "dashboard", path: "boards/by-team" };
    for (const day of ["2026-13-01", "2026-02-30"]) {
      for (const filter of [
        [{ column: "created_at", op: "gte", value: day }],
        [{ column: "created_at", op: "lte", value: day }],
        [{ column: "created_at", op: "between", value: ["2026-01-01", day] }],
      ]) {
        expect(await odd({ ...board, widget: "dated", filter })).toMatchObject({ status: 400 });
        expect(await odd({ ...board, widget: "dated_sql", filter })).toMatchObject({ status: 400 });
      }
    }
  });

  test("what is not a filter, or a column the widget does not read, is refused", async () => {
    const status = async (filter: string) =>
      (await alice.get(`${ws()}/widget-data?${new URLSearchParams({ ...onPage("list"), filter })}`))
        .status;
    expect(await status("{nope")).toBe(400);
    expect(await status(JSON.stringify({ column: "number" }))).toBe(400);
    expect(await status(JSON.stringify([{ column: "number", op: "like", value: "x" }]))).toBe(400);
    expect(await status(JSON.stringify([{ column: "number", op: "contains", value: " " }]))).toBe(
      400,
    );
    // The table has a total, which this widget does not read: its rows are not filtered by it.
    expect(await status(JSON.stringify([{ column: "total", op: "gte", value: 1 }]))).toBe(400);
  });
});

describe("an end user's own settings (#731)", () => {
  const prefs = () => `/api/v1/tenants/${tenant}/session/preferences`;

  test("are their own, kept between visits, and only an app's keys are taken", async () => {
    const key = "columns:app/screens/invoices/main/list";
    const none = await ivy.browser.get(prefs());
    expect(none.body.items, JSON.stringify(none.body)).toEqual([]);
    const kept = await ivy.browser.put(`${prefs()}/${encodeURIComponent(key)}`, {
      value: { order: ["team", "number"] },
    });
    expect(kept.status, JSON.stringify(kept.body)).toBe(204);
    const read = (await ivy.browser.get(prefs())).body.items;
    expect(read.map((one: Any) => [one.key, one.value])).toEqual([
      [key, { order: ["team", "number"] }],
    ]);
    // Jon keeps none of Ivy's.
    expect((await jon.browser.get(prefs())).body.items).toEqual([]);
    // A console setting is not an app's.
    expect((await ivy.browser.put(`${prefs()}/theme`, { value: "dark" })).status).toBe(400);
    // Too big is refused.
    expect(
      (
        await ivy.browser.put(`${prefs()}/${encodeURIComponent(key)}`, {
          value: { order: ["x".repeat(5000)] },
        })
      ).status,
    ).toBe(400);
    // Forgotten, the author's order is back.
    expect((await ivy.browser.delete(`${prefs()}/${encodeURIComponent(key)}`)).status).toBe(204);
    expect((await ivy.browser.get(prefs())).body.items).toEqual([]);
    // Someone not signed in keeps none, and may not write one.
    const guest = browser();
    expect((await guest.get(prefs())).body.items).toEqual([]);
    expect(
      (await guest.put(`${prefs()}/${encodeURIComponent(key)}`, { value: { order: [] } })).status,
    ).toBeGreaterThanOrEqual(400);
  });

  test("a member keeps theirs where the console keeps them, and no audit entry is written", async () => {
    const key = "columns:dashboard/by-team/recent";
    const before = await t.db
      .selectFrom("audit_entry")
      .select((eb) => eb.fn.countAll<string>().as("n"))
      .executeTakeFirstOrThrow();
    expect(
      (
        await alice.put(`/tenants/${tenant}/session/preferences/${encodeURIComponent(key)}`, {
          value: { order: ["number"] },
        })
      ).status,
    ).toBe(204);
    const mine = (await alice.get("/me/preferences")).body.items;
    expect(mine.find((one: Any) => one.key === key)?.value).toEqual({ order: ["number"] });
    // The console's own route takes the same key.
    expect(
      (await alice.put(`/me/preferences/${encodeURIComponent(key)}`, { value: { order: [] } }))
        .status,
    ).toBe(204);
    const after = await t.db
      .selectFrom("audit_entry")
      .select((eb) => eb.fn.countAll<string>().as("n"))
      .executeTakeFirstOrThrow();
    expect(after.n).toBe(before.n);
  });
});

/** The page a record is opened on, read as whoever asks. */
const onRecord = (widget: string, more: Record<string, string | object> = {}) => ({
  of: "interface",
  path: "screens/invoices",
  page: "invoice",
  widget,
  ...more,
});

describe("a record page", () => {
  let ids: Record<string, string>;
  let paymentId: string;

  beforeAll(async () => {
    const read = await alice.get(`${ws()}/rows/invoices?limit=1000`);
    ids = Object.fromEntries(
      read.body.items
        .filter((row: Any) => /^INV-\d$/.test(row.number))
        .map((row: Any) => [row.number, row.id]),
    );
    const made = await alice.post(`${ws()}/rows/payments`, {
      rows: [
        { invoice: ids["INV-1"], amount: 4, owner: "someone" },
        { invoice: ids["INV-1"], amount: 6, owner: "someone" },
        { invoice: ids["INV-1"], amount: 7, owner: ivy.id },
        { invoice: ids["INV-2"], amount: 9, owner: "someone" },
        { invoice: ids["INV-3"], amount: 11, owner: jon.id },
      ],
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const paid = await asked(alice, {
      of: "interface",
      path: "screens/invoices",
      page: "invoice",
      widget: "payments",
      record: ids["INV-2"] as string,
    });
    paymentId = paid.body.inputs.rows.rows[0].id;
  });

  const detail = (who: typeof alice | typeof ivy.browser, id: string, prefix = "") =>
    asked(who, onRecord("detail", { record: id }), prefix);
  const amounts = (read: { body: Any }, input = "rows") =>
    read.body.inputs[input].rows.map((row: Any) => row.amount);

  test("its detail reads its record, with the columns that say what each is", async () => {
    const read = await detail(alice, ids["INV-1"] as string);
    expect(read.status, JSON.stringify(read.body)).toBe(200);
    const record = read.body.inputs.record;
    expect(record.shape).toBe("record");
    expect(record.record).toMatchObject({ id: ids["INV-1"], number: "INV-1", team: "finance" });
    const number = record.columns.find((column: Any) => column.name === "number");
    expect(number).toMatchObject({ type: "text", required: true });
  });

  test("gives the names of what its reference columns point to", async () => {
    const read = await asked(
      alice,
      onRecord("detail", { page: "payment", record: paymentId, widget: "detail" }),
    );
    expect(read.status, JSON.stringify(read.body)).toBe(200);
    expect(read.body.inputs.record.record.invoice).toBe(ids["INV-2"]);
    expect(read.body.inputs.record.names).toEqual({
      invoice: { [ids["INV-2"] as string]: "INV-2" },
    });
    expect(read.body.inputs.record.columns.find((c: Any) => c.name === "invoice")).toMatchObject({
      type: "reference",
      references: "invoices",
    });
  });

  test("is a 404 for a record the caller may not read, and for one that is not there", async () => {
    expect((await detail(ivy.browser, ids["INV-1"] as string, "/api/v1")).status).toBe(200);
    expect((await detail(ivy.browser, ids["INV-3"] as string, "/api/v1")).status).toBe(404);
    expect((await detail(jon.browser, ids["INV-1"] as string, "/api/v1")).status).toBe(404);
    expect((await detail(alice, "00000000-0000-4000-8000-000000000000")).status).toBe(404);
    expect((await detail(alice, "not-an-id")).status).toBe(404);
  });

  test("shows the payments where the invoice is this record", async () => {
    const of = (number: string) =>
      asked(alice, onRecord("payments", { record: ids[number] as string }));
    expect(amounts(await of("INV-1"))).toEqual([4, 6, 7]);
    expect(amounts(await of("INV-2"))).toEqual([9]);
    // With no record, there is nothing that belongs to it.
    expect(amounts(await asked(alice, onRecord("payments")))).toEqual([]);
  });

  test("narrows to the caller's own rows with the user's id", async () => {
    expect(amounts(await asked(ivy.browser, onRecord("mine"), "/api/v1"))).toEqual([7]);
    expect(amounts(await asked(jon.browser, onRecord("mine"), "/api/v1"))).toEqual([11]);
    expect(amounts(await asked(alice, onRecord("mine")))).toEqual([]);
  });
});

describe("the rows behind a group of a summary", () => {
  const behind = (
    group: object,
    more: Record<string, string | object> = {},
    who: Parameters<typeof asked>[0] = alice,
    prefix = "",
  ) => asked(who, onPage("by_team_narrowed", { input: "rows", behind: group, ...more }), prefix);
  const numbers = (read: { body: Any }) =>
    read.body.inputs.rows.rows.map((row: Any) => row.number).sort();

  test("are exactly the rows of the group clicked, as a rows input", async () => {
    const read = await behind({ team: "finance" });
    expect(read.status, JSON.stringify(read.body)).toBe(200);
    expect(read.body.inputs.rows.shape).toBe("rows");
    expect(numbers(read)).toEqual(["INV-1", "INV-2"]);
    expect(read.body.inputs.rows.columns.map((column: Any) => column.name)).toContain("number");
    expect(numbers(await behind({ team: "sales" }))).toEqual(["INV-3"]);
    expect(numbers(await behind({ team: "nobody" }))).toEqual([]);
    // No group (a number that isn't broken down, a stat): every row behind it.
    expect(numbers(await behind({})).length).toBeGreaterThan(
      numbers(await behind({ team: "sales" })).length,
    );
  });

  test("still have the page's filters applied, and the caller's row policy", async () => {
    expect(numbers(await behind({ team: "finance" }, { filters: { status: "open" } }))).toEqual([
      "INV-1",
    ]);
    expect(numbers(await behind({ team: "finance" }, { filters: { status: "paid" } }))).toEqual([
      "INV-2",
    ]);
    expect(numbers(await behind({ team: "finance" }, {}, jon.browser, "/api/v1"))).toEqual([]);
    expect(numbers(await behind({ team: "sales" }, {}, jon.browser, "/api/v1"))).toEqual(["INV-3"]);
  });

  test("find a period's rows by the days it covers", async () => {
    const month = new Date().toISOString().slice(0, 7);
    const read = await asked(
      ivy.browser,
      onPage("by_month", { input: "rows", behind: { created_at_month: `${month}-01` } }),
      "/api/v1",
    );
    expect(read.status, JSON.stringify(read.body)).toBe(200);
    expect(numbers(read)).toEqual(["INV-1", "INV-2"]);
    const before = await asked(
      ivy.browser,
      onPage("by_month", { input: "rows", behind: { created_at_month: "2001-01-01" } }),
      "/api/v1",
    );
    expect(before.body.inputs.rows.rows).toEqual([]);
  });

  test("are refused for a name that is no group, a bad value, or no input", async () => {
    expect((await behind({ status: "open" })).status).toBe(400);
    expect((await behind({ team: { a: 1 } })).status).toBe(400);
    expect(
      (
        await asked(
          alice,
          onPage("by_month", { input: "rows", behind: { created_at_month: "last week" } }),
        )
      ).status,
    ).toBe(400);
    const odd = await asked(
      alice,
      onPage("by_month", { input: "rows", behind: { created_at_month: "2026-13-01" } }),
    );
    expect(odd.status).toBe(400);
    expect(odd.body.errors[0].message).toBe("is a day as YYYY-MM-DD");
    expect(
      (await asked(alice, onPage("by_team_narrowed", { behind: { team: "finance" } }))).status,
    ).toBe(400);
    expect(
      (await asked(alice, onPage("list", { input: "rows", behind: { team: "x" } }))).status,
    ).toBe(400);
    const notJson = await alice.get(
      `${ws()}/widget-data?of=interface&path=screens/invoices&page=main&widget=by_team&input=rows&behind=%7B`,
    );
    expect(notJson.status).toBe(400);
  });
});

describe("a form's input over a table", () => {
  const onForm = (more: Record<string, string | object> = {}) => ({
    of: "interface",
    path: "screens/invoices",
    page: "new_payment",
    widget: "form",
    ...more,
  });

  test("with no record gives the table's columns and no record", async () => {
    const read = await asked(alice, onForm());
    expect(read.status, JSON.stringify(read.body)).toBe(200);
    const record = read.body.inputs.record;
    expect(record.shape).toBe("record");
    expect(record.record).toBeNull();
    const column = (name: string) => record.columns.find((one: Any) => one.name === name);
    expect(column("invoice")).toMatchObject({
      type: "reference",
      references: "invoices",
      required: true,
    });
    expect(column("amount")).toMatchObject({ type: "number", required: false });
    expect(column("method")).toMatchObject({
      type: "enum",
      values: [{ value: "card" }, { value: "wire" }],
    });
  });

  test("is read by someone who may open the app, and as a draft only by an editor", async () => {
    expect((await asked(ivy.browser, onForm(), "/api/v1")).status).toBe(200);
    expect((await asked(browser(), onForm(), "/api/v1")).status).toBe(404);
    expect((await asked(ivy.browser, onForm({ draft: "1" }), "/api/v1")).status).toBe(403);
  });
});

describe("what a field may be set to", () => {
  const choices = (
    who: { get: (url: string) => Promise<{ status: number; body: Any }> },
    column: string,
    more = "",
    prefix = "",
    widget = "form",
  ) =>
    who.get(
      `${prefix}${ws()}/widget-choices?of=interface&path=screens/invoices&page=new_payment&widget=${widget}&input=record&column=${column}${more}`,
    );
  const labels = (read: { body: Any }) => read.body.choices.map((one: Any) => one.label);

  test("for a reference are the rows it may point to, by name, as the caller reads that table", async () => {
    const all = await choices(alice, "invoice", "&search=INV");
    expect(all.status, JSON.stringify(all.body)).toBe(200);
    expect(all.body.choices.length).toBeGreaterThan(0);
    expect(all.body.choices[0].value).toMatch(/^[0-9a-f-]{36}$/);
    expect(labels(await choices(ivy.browser, "invoice", "&search=INV", "/api/v1"))).toEqual([
      "INV-1",
      "INV-2",
    ]);
    expect(labels(await choices(jon.browser, "invoice", "&search=INV", "/api/v1"))).toEqual([
      "INV-3",
    ]);
  });

  test("for a reference are searched by name, and at most 50", async () => {
    expect(labels(await choices(alice, "invoice", "&search=inv-2"))).toEqual(["INV-2"]);
    expect(labels(await choices(alice, "invoice", "&search=INV"))).toEqual([
      "INV-1",
      "INV-2",
      "INV-3",
    ]);
    expect(labels(await choices(alice, "invoice", "&search=zzz"))).toEqual([]);
    // The paging test made 120 more: the first 50 are given, and it says there are others (#291).
    const first = await choices(alice, "invoice");
    expect(first.body.choices).toHaveLength(50);
    expect(first.body.more).toBe(true);
    const narrowed = await choices(alice, "invoice", "&search=B-05");
    expect(labels(narrowed)).toHaveLength(10);
    expect(narrowed.body.more).toBeUndefined();
  });

  test("names the rows already chosen, past the first 50, and leaves out one the caller may not read (#300)", async () => {
    const rows = (await alice.get(`${ws()}/rows/invoices?limit=1000&sort=number`)).body.items;
    const byNumber = (number: string) => rows.find((row: Any) => row.number === number).id;
    // B-119 sorts after the first 50; INV-3 is hidden from Ivy by the row rules.
    const late = byNumber("B-119");
    const hers = byNumber("INV-1");
    const hidden = byNumber("INV-3");
    const first = await choices(alice, "invoice", `&chosen=${late},${hers}`);
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(labels(first)).not.toContain("B-119");
    expect(first.body.named).toEqual(
      expect.arrayContaining([
        { value: late, label: "B-119" },
        { value: hers, label: "INV-1" },
      ]),
    );
    const ivys = await choices(ivy.browser, "invoice", `&chosen=${hers},${hidden}`, "/api/v1");
    expect(ivys.body.named).toEqual([{ value: hers, label: "INV-1" }]);
    // Without `chosen`, nothing is named; an ID that is not one is refused.
    expect((await choices(alice, "invoice")).body.named).toBeUndefined();
    expect((await choices(alice, "invoice", "&chosen=nope")).status).toBe(400);
  });

  test("TAB2: a reference to rows named by a number is searched by that number, not refused", async () => {
    await alice.post(`${ws()}/rows/gadgets`, { rows: [{ serial: 1017 }, { serial: 2044 }] });
    const found = await choices(alice, "gadget", "&search=10");
    expect(found.status, JSON.stringify(found.body)).toBe(200);
    expect(labels(found)).toEqual(["1017"]);
    expect(labels(await choices(alice, "gadget", "&search=zzz"))).toEqual([]);
    expect(labels(await choices(alice, "gadget"))).toEqual(["1017", "2044"]);
  });

  test("for an enum are its values, searched", async () => {
    expect((await choices(alice, "method")).body.choices).toEqual([
      { value: "card", label: "card" },
      { value: "wire", label: "wire" },
    ]);
    expect((await choices(alice, "method", "&search=wi")).body.choices).toEqual([
      { value: "wire", label: "wire" },
    ]);
  });

  test("is refused for a column that offers none, and for what the page lacks or the caller may not open", async () => {
    expect((await choices(alice, "amount")).status).toBe(400);
    expect((await choices(alice, "nope")).status).toBe(404);
    expect((await choices(alice, "invoice", "", "", "nope")).status).toBe(404);
    expect((await choices(browser(), "invoice", "", "/api/v1")).status).toBe(404);
    expect((await choices(ivy.browser, "invoice", "&draft=1", "/api/v1")).status).toBe(403);
  });
});

describe("a record from the row chosen, or the user's own", () => {
  let ids: Record<string, string>;
  const chosenOn = (
    who: typeof alice | typeof ivy.browser,
    number: string | undefined,
    prefix = "",
  ) =>
    asked(
      who,
      onPage("chosen", number === undefined ? {} : { chosen: { list: ids[number] as string } }),
      prefix,
    );

  beforeAll(async () => {
    const read = await alice.get(`${ws()}/rows/invoices?limit=1000`);
    ids = Object.fromEntries(
      read.body.items
        .filter((row: Any) => /^INV-\d$/.test(row.number))
        .map((row: Any) => [row.number, row.id]),
    );
    const made = await alice.post(`${ws()}/rows/payments`, {
      rows: [
        { invoice: ids["INV-1"], amount: 31, owner: "ivy@customer.example" },
        { invoice: ids["INV-3"], amount: 32, owner: "jon@customer.example" },
      ],
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
  });

  test("reads the row chosen in the table, as a record", async () => {
    const read = await chosenOn(alice, "INV-1");
    expect(read.status, JSON.stringify(read.body)).toBe(200);
    expect(read.body.inputs.record).toMatchObject({
      shape: "record",
      record: { id: ids["INV-1"], number: "INV-1" },
    });
  });

  test("with no row chosen, it is empty and says what to do", async () => {
    const read = await chosenOn(alice, undefined);
    expect(read.status, JSON.stringify(read.body)).toBe(200);
    expect(read.body.inputs.record.record).toBeNull();
    expect(read.body.inputs.record.empty).toBe("Choose a row in Invoices");
    expect(read.body.inputs.record.columns.length).toBeGreaterThan(0);
  });

  test("a row the caller's policy hides is read as empty, not as a row", async () => {
    const seen = await chosenOn(ivy.browser, "INV-1", "/api/v1");
    expect(seen.body.inputs.record.record).toMatchObject({ number: "INV-1" });
    const hidden = await chosenOn(ivy.browser, "INV-3", "/api/v1");
    expect(hidden.status, JSON.stringify(hidden.body)).toBe(200);
    expect(hidden.body.inputs.record.record).toBeNull();
    expect(hidden.body.inputs.record.empty).toBe("Choose a row in Invoices");
    // Not JSON is refused; not an id is nothing chosen.
    expect((await asked(alice, onPage("chosen", { chosen: "[" }))).status).toBe(400);
    const odd = await asked(alice, onPage("chosen", { chosen: { list: "nope" } }));
    expect(odd.body.inputs.record.record).toBeNull();
  });

  test("the user's own row is the one whose column holds their email", async () => {
    const mine = await asked(ivy.browser, onPage("mine_own"), "/api/v1");
    expect(mine.status, JSON.stringify(mine.body)).toBe(200);
    expect(mine.body.inputs.record.record).toMatchObject({ amount: 31 });
    const his = await asked(jon.browser, onPage("mine_own"), "/api/v1");
    expect(his.body.inputs.record.record).toMatchObject({ amount: 32 });
  });

  test("the user's own row is found whatever the capitals of the email held", async () => {
    const made = await alice.post(`${ws()}/rows/payments`, {
      rows: [{ invoice: ids["INV-2"], amount: 33, owner: "Mia.Shouting@Customer.example" }],
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const mia = (await endUser("mia.shouting@customer.example", "finance")).browser;
    const mine = await asked(mia, onPage("mine_own"), "/api/v1");
    expect(mine.body.inputs.record.record).toMatchObject({ amount: 33 });
  });

  test("with no row of their own, it is empty and says so", async () => {
    const none = await asked(alice, onPage("mine_own"));
    expect(none.status, JSON.stringify(none.body)).toBe(200);
    expect(none.body.inputs.record.record).toBeNull();
    expect(none.body.inputs.record.empty).toBe("There is no payment for you yet");
  });
});
