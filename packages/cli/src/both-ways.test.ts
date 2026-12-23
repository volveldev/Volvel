import {
  CORE_VERSION,
  startTestApp,
  TENANT_PASSWORD,
  type TestApp,
} from "@volvel/control-plane/testing";
import {
  type BothWays,
  type Made,
  type Side,
  startBothWays,
} from "@volvel/control-plane/testing-both-ways";
import { afterAll, beforeAll, expect, test } from "vitest";
import { run } from "./cli.js";

/**
 * What is built in the console and what is built in the repository are the same thing (#660): each
 * resource here is made both ways, as the body a console editor saves and as the file a person
 * writes, and then it is used. `sameBothWays` says how the two are compared.
 */

let t: TestApp;
let both: BothWays;
/** Two end users, each in a group of their own. */
const people: Record<string, { id: string; cookie: string }> = {};

beforeAll(async () => {
  t = await startTestApp({ version: CORE_VERSION, maxConnections: 12 });
  both = await startBothWays(t, run);
  await endUser("ivy", "north");
  await endUser("jon", "south");
}, 60_000);

afterAll(async () => {
  await both?.stop();
  await t?.stop();
});

// biome-ignore lint/suspicious/noExplicitAny: answers are inspected freely
type Any = any;
const HOST = "localhost:8080";

/** An end user who has chosen a password and signed in, in a group with this key. */
async function endUser(name: string, group: string) {
  const at = `/tenants/${both.tenant}`;
  const made = await both.api.post(`${at}/end-users`, { email: `${name}@both.example`, name });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  const token = new URL(made.body.invitation.url).searchParams.get("token") as string;
  const chosen = await t.app.inject({
    method: "POST",
    url: "/portal/both/set-password",
    headers: {
      host: HOST,
      origin: `http://${HOST}`,
      "content-type": "application/x-www-form-urlencoded",
    },
    payload: new URLSearchParams({ token, password: TENANT_PASSWORD }).toString(),
  });
  expect(chosen.statusCode, chosen.body).toBe(303);
  const cookies = ([] as string[]).concat(chosen.headers["set-cookie"] ?? []);
  const { id } = (await both.api.post(`${at}/end-user-groups`, { name: group })).body;
  await both.api.put(`${at}/end-user-groups/${id}/members/${made.body.endUser.id}`);
  people[name] = {
    id: made.body.endUser.id,
    cookie: cookies.map((one) => one.split(";")[0]).join("; "),
  };
}

/** An answer as it is compared: its status and its body. */
const answer = async (asked: Promise<{ status: number; body: Any }>) => {
  const { status, body } = await asked;
  return { status, says: body };
};

/** A request of an end user, as an app in their browser sends it. */
async function as(name: string, method: "GET" | "POST", url: string, body?: object) {
  const { cookie } = people[name] as { cookie: string };
  const sent = await t.app.inject({
    method,
    url: `/api/v1${url}`,
    headers: { host: HOST, origin: `http://${HOST}`, cookie },
    ...(body ? { payload: body } : {}),
  });
  return { status: sent.statusCode, body: sent.json() as Any };
}

const at = (x: number, y: number, w: number, h: number) => ({ x, y, w, h });

// ------------------------------------------------------------------------------------ A flow

const PRICE_CODE = `// What an order costs: three for each piece.
export default async function (input, ctx) {
  if (input.amount < 0) throw new Error("No such amount: " + input.amount);
  ctx.log.info("Priced", { item: input.item });
  return { item: input.item, total: input.amount * 3 };
}
`;
const PRICE_IO = {
  input: {
    type: "object",
    properties: { item: { type: "string" }, amount: { type: "integer" } },
    required: ["item", "amount"],
  },
  output: {
    type: "object",
    properties: { item: { type: "string" }, total: { type: "number" } },
    required: ["item", "total"],
  },
};
const ORDERS_INPUT = {
  type: "object",
  properties: {
    who: { type: "string", title: "Who asks" },
    orders: { type: "array", items: { type: "object" } },
  },
  required: ["who", "orders"],
};

const flow: Made[] = [
  {
    kind: "script",
    path: "orders/price",
    title: "Price an order",
    body: {
      description: "What an order costs.",
      ...PRICE_IO,
      timeoutSeconds: 30,
      retries: { limit: 0, delaySeconds: 0, backoff: false },
      uses: { connections: [], secrets: [], variables: [] },
      source: { language: "typescript", code: PRICE_CODE },
    },
  },
  {
    kind: "flow",
    path: "orders/approve",
    title: "Approve orders",
    body: {
      description: "Prices each order, then asks a person.",
      direction: "vertical",
      nodes: {
        start: { type: "trigger", trigger: { type: "manual", input: ORDERS_INPUT } },
        price: {
          type: "foreach",
          items: "trigger.orders",
          script: "orders/price",
          input: "{'item': item.name, 'amount': item.amount}",
          concurrency: 2,
          continueOnError: true,
          retries: { limit: 0 },
          timeoutSeconds: 20,
        },
        ask: {
          type: "approval",
          title: "Approve the orders",
          detail: "{'Who': trigger.who, 'Orders': size(price)}",
          timeoutSeconds: 3600,
          surface: "tenant",
        },
        placed: { type: "set", values: { first: "price[0].total", by: "ask.outcome" } },
        turned_down: { type: "fail", message: "'Refused: ' + ask.comment" },
      },
      edges: [
        { from: "start", to: "price" },
        { from: "price", to: "ask" },
        { from: "ask", to: "placed", output: "approved" },
        { from: "ask", to: "turned_down", output: "refused" },
      ],
      layout: { start: { x: 0, y: 0 }, price: { x: 0, y: 120 } },
    },
  },
];

const flowFiles = {
  "orders/price.script.ts": PRICE_CODE,
  "orders/price.script.yaml": `# What an order costs, for the flow beside it.
title: Price an order
schemaVersion: 1
body:
  description: What an order costs.
  input:
    type: object
    properties:
      item: { type: string }
      amount: { type: integer }
    required: [item, amount]
  output:
    type: object
    properties:
      item: { type: string }
      total: { type: number }
    required: [item, total]
  timeoutSeconds: 30
  retries: { limit: 0, delaySeconds: 0, backoff: false }
  uses: { connections: [], secrets: [], variables: [] }
`,
  "orders/approve.flow.yaml": `title: Approve orders
schemaVersion: 1
body:
  description: Prices each order, then asks a person.
  direction: vertical
  nodes:
    start:
      type: trigger
      trigger:
        type: manual
        input:
          type: object
          properties:
            who: { type: string, title: Who asks }
            orders:
              type: array
              items: { type: object }
          required: [who, orders]
    price:
      type: foreach
      items: trigger.orders
      script: orders/price
      input: "{'item': item.name, 'amount': item.amount}"
      concurrency: 2
      continueOnError: true
      retries: { limit: 0 }
      timeoutSeconds: 20
    ask:
      type: approval
      title: Approve the orders
      detail: "{'Who': trigger.who, 'Orders': size(price)}"
      timeoutSeconds: 3600
      surface: tenant
    placed:
      type: set
      values:
        first: price[0].total
        by: ask.outcome
    turned_down:
      type: fail
      message: "'Refused: ' + ask.comment"
  edges:
    - { from: start, to: price }
    - { from: price, to: ask }
    - { from: ask, to: placed, output: approved }
    - { from: ask, to: turned_down, output: refused }
  layout:
    start: { x: 0, y: 0 }
    price: { x: 0, y: 120 }
`,
};

const ended = (body: Any) =>
  !["running", "waiting", "queued"].includes((body.pipelineRun ?? body).status);

/** Starts the flow, waits until it asks, decides, and gives the run as it ended. */
async function approveOrders({ ws, api, until }: Side, decision: "approve" | "reject") {
  const input = {
    who: "Ada",
    orders: [
      { name: "tea", amount: 2 },
      { name: "nothing", amount: -1 },
      { name: "milk", amount: 5 },
    ],
  };
  const started = await api.post(`${ws}/flow-runs`, { flow: "orders/approve", input });
  expect(started.status, JSON.stringify(started.body)).toBe(201);
  const at = `${ws}/flow-runs/${started.body.id}`;
  await until(`${ws}/approvals`, (body) =>
    body.items.some((one: Any) => one.flowRunId === started.body.id),
  );
  const asked = await answer(api.get(`${ws}/approvals`));
  const decided = await answer(
    api.post(`${at}/approvals/ask`, { decision, comment: "Seen by Ada" }),
  );
  const run = await until(at, ended);
  return { started: started.body, asked, decided, run };
}

test("a flow with a For each and an approval", async () => {
  await both.sameBothWays({ resources: flow, files: flowFiles }, async (side) => {
    const { ws, api } = side;
    const approved = await approveOrders(side, "approve");
    // It did what it is for, both ways: two sides that fail alike are no proof.
    expect(approved.run.status, JSON.stringify(approved.run)).toBe("succeeded");
    const refused = await approveOrders(side, "reject");
    expect(refused.run.status).toBe("failed");
    return {
      approved,
      refused,
      wrongInput: await answer(
        api.post(`${ws}/flow-runs`, { flow: "orders/approve", input: { who: 1 } }),
      ),
      definition: await answer(api.get(`${ws}/flow-runs/${approved.run.id}/definition`)),
      runs: await answer(api.get(`${ws}/runs?limit=50`)),
      flow: await answer(api.get(`${ws}/resources/orders/approve`)),
      script: await answer(api.get(`${ws}/resources/orders/price`)),
      scriptAlone: await answer(
        api.post(`${ws}/runs`, { script: "orders/price", input: { item: "tea" } }),
      ),
    };
  });
});

// ---------------------------------------------------------------------------------- The models

const model = (path: string, body: Record<string, unknown>): Made => ({
  kind: "model",
  path,
  body,
});
const BY_REGION = `select region, count(*) as orders, sum(amount) as total
from sales
group by region
`;
const LATEST = `select code, region, amount, changed_at
from sales
`;
const models: Made[] = [
  {
    kind: "table",
    path: "sales",
    body: {
      columns: {
        code: { type: "text", required: true },
        region: { type: "text" },
        amount: { type: "integer" },
        changed_at: { type: "timestamp" },
      },
    },
  },
  model("daily/by_region", {
    description: "What each region sold.",
    sql: BY_REGION,
    columns: { total: { description: "In whole dollars." } },
    tests: [
      { type: "not_null", column: "orders" },
      {
        type: "sql",
        name: "not_below_zero",
        description: "No region sold less than nothing.",
        sql: "select region, total from this where total < 0\n",
      },
    ],
    triggers: [{ type: "schedule", cron: "15 6 * * *", timezone: "America/Chicago" }],
    freshness: { withinSeconds: 86400 },
  }),
  model("daily/log", { sql: "select code, amount from sales\n", writeMode: "append" }),
  model("daily/latest", {
    sql: LATEST,
    writeMode: "merge",
    mergeKey: ["code"],
    incremental: { by: "changed_at", lookback: "2 days" },
    indexes: [["region"]],
  }),
  model("daily/versions", {
    sql: "select code, region, amount from sales\n",
    writeMode: "history",
    mergeKey: ["code"],
    history: { track: ["amount"], gone: "close" },
  }),
];
const modelFiles = {
  "sales.table.yaml": `schemaVersion: 1
body:
  columns:
    code: { type: text, required: true }
    region: { type: text }
    amount: { type: integer }
    changed_at: { type: timestamp }
`,
  "daily/by_region.model.yaml": `schemaVersion: 1
body:
  description: What each region sold.
  sql: |
    select region, count(*) as orders, sum(amount) as total
    from sales
    group by region
  columns:
    total:
      description: In whole dollars.
  tests:
    - type: not_null
      column: orders
    - type: sql
      name: not_below_zero
      description: No region sold less than nothing.
      sql: |
        select region, total from this where total < 0
  triggers:
    - type: schedule
      cron: 15 6 * * *
      timezone: America/Chicago
  freshness:
    withinSeconds: 86400
`,
  "daily/log.model.yaml": `schemaVersion: 1
body:
  sql: |
    select code, amount from sales
  writeMode: append
`,
  "daily/latest.model.yaml": `schemaVersion: 1
body:
  sql: |
    select code, region, amount, changed_at
    from sales
  writeMode: merge
  mergeKey: [code]
  incremental:
    by: changed_at
    lookback: 2 days
  indexes:
    - [region]
`,
  "daily/versions.model.yaml": `schemaVersion: 1
body:
  sql: |
    select code, region, amount from sales
  writeMode: history
  mergeKey: [code]
  history:
    track: [amount]
    gone: close
`,
};
const MODELS = ["by_region", "log", "latest", "versions"];

test("a model of each write mode, and its tests", async () => {
  await both.sameBothWays({ resources: models, files: modelFiles }, async (side) => {
    const { ws, api, until } = side;
    /** Runs the pipeline, and gives the run and the rows of every model after it. */
    const runAll = async () => {
      const started = await api.post(`${ws}/models/run`, { pipeline: "daily" });
      expect(started.status, JSON.stringify(started.body)).toBe(201);
      const run = await until(`${ws}/pipeline-runs/${started.body.pipelineRun.id}`, ended);
      const rows: Record<string, unknown> = {};
      for (const name of MODELS) {
        const { status, body } = await api.get(`${ws}/rows/daily/${name}?limit=100`);
        // A run writes its rows in no order: they are compared by what they hold.
        const items = (body.items as Any[]).map(({ id: _id, ...row }) => JSON.stringify(row));
        rows[name] = { status, items: items.sort().map((row) => JSON.parse(row)) };
      }
      // Its models run side by side, so they are listed in the order that they ended.
      const by = (one: Any, other: Any) => (one.path < other.path ? -1 : 1);
      run.modelRuns.sort(by);
      return { run, rows };
    };
    const sale = (code: string, region: string, amount: number, day: string) => ({
      ...{ code, region, amount, changed_at: `${day}T08:00:00.000Z` },
    });
    const sold = await api.post(`${ws}/rows/sales`, {
      rows: [
        sale("A", "north", 10, "2026-03-01"),
        sale("B", "south", 7, "2026-03-02"),
        sale("C", "north", 1, "2026-03-03"),
      ],
    });
    expect(sold.status, JSON.stringify(sold.body)).toBe(201);
    const first = await runAll();
    expect(first.run.pipelineRun.status, JSON.stringify(first.run)).toBe("succeeded");
    // One order changes, one goes, one is new; then a region is below nothing, and its test fails.
    const [a, b] = sold.body.items;
    await api.patch(`${ws}/row/${a.id}/sales`, { amount: 12, changed_at: "2026-03-04T08:00:00Z" });
    await api.delete(`${ws}/row/${b.id}/sales`);
    await api.post(`${ws}/rows/sales`, sale("D", "west", 4, "2026-03-05"));
    const second = await runAll();
    await api.post(`${ws}/rows/sales`, sale("E", "east", -4, "2026-03-06"));
    const third = await runAll();
    expect(third.run.pipelineRun.status).toBe("failed");
    return {
      first,
      second,
      third,
      graph: await answer(api.get(`${ws}/models/graph`)),
      status: await answer(api.get(`${ws}/models/status`)),
      table: await answer(api.get(`${ws}/tables/daily/latest`)),
    };
  });
});

// ------------------------------------------------------------------------- A table's row rules

const table: Made[] = [
  {
    kind: "table",
    path: "visits",
    title: "Visits",
    body: {
      description: "A visit to a clinic.",
      columns: {
        code: { type: "text", required: true, unique: true },
        clinic: {
          type: "enum",
          required: true,
          values: [{ value: "north", label: "North", color: "green" }, { value: "south" }],
        },
        kind: { type: "text", default: "checkup" },
        cost: { type: "number", default: 12.5 },
        on: { type: "date" },
        more: { type: "json", default: { seen: false } },
        after: { type: "reference", references: "visits", onDelete: "set_null" },
      },
      display: "code",
      policy: {
        type: "rules",
        rules: [
          { allow: "write", when: { column: "clinic", in: "groups" } },
          { allow: "read", when: { column: "kind", equals: { attribute: "email" } } },
        ],
      },
      indexes: [["clinic", "on"]],
    },
  },
  {
    kind: "binding",
    path: "access/visits",
    body: { role: "portal_user", principal: { type: "end_users" }, resource: "visits" },
  },
];
const tableFiles = {
  "visits.table.yaml": `title: Visits
schemaVersion: 1
body:
  description: A visit to a clinic.
  columns:
    code: { type: text, required: true, unique: true }
    clinic:
      type: enum
      required: true
      values:
        - { value: north, label: North, color: green }
        - value: south
    kind: { type: text, default: checkup }
    cost: { type: number, default: 12.5 }
    on: { type: date }
    more: { type: json, default: { seen: false } }
    after: { type: reference, references: visits, onDelete: set_null }
  display: code
  policy:
    type: rules
    rules:
      - allow: write
        when: { column: clinic, in: groups }
      - allow: read
        when: { column: kind, equals: { attribute: email } }
  indexes:
    - [clinic, on]
`,
  "access/visits.binding.yaml": `schemaVersion: 1
body:
  role: portal_user
  principal:
    type: end_users
  resource: visits
`,
};

test("a table with row rules", async () => {
  await both.sameBothWays({ resources: table, files: tableFiles }, async ({ ws, api }) => {
    const rows = `${ws}/rows/visits`;
    const added = await api.post(rows, {
      rows: [
        { code: "V-1", clinic: "north", on: "2026-05-01" },
        { code: "V-2", clinic: "south", cost: 3, kind: "ivy@both.example" },
        { code: "V-3", clinic: "south", more: { seen: true } },
      ],
    });
    expect(added.status, JSON.stringify(added.body)).toBe(201);
    const [first] = added.body.items;
    const ivy = await as("ivy", "GET", `${rows}?sort=code`);
    expect(ivy.status, JSON.stringify(ivy.body)).toBe(200);
    expect(ivy.body.items.map((row: Any) => row.code)).toContain("V-1");
    expect(ivy.body.items.map((row: Any) => row.code)).not.toContain("V-3");
    return {
      added: added.body,
      ivy,
      jon: await as("jon", "GET", `${rows}?sort=code`),
      seenAs: await answer(api.get(`${rows}?sort=code&as=${people.jon?.id}`)),
      ivyAdds: await as("ivy", "POST", rows, { code: "V-4", clinic: "north", after: first.id }),
      ivyAddsForSouth: await as("ivy", "POST", rows, { code: "V-5", clinic: "south" }),
      twice: await answer(api.post(rows, { code: "V-1", clinic: "north" })),
      noClinic: await answer(api.post(rows, { code: "V-6" })),
      wrongClinic: await answer(api.post(rows, { code: "V-6", clinic: "west" })),
      removed: await answer(api.delete(`${ws}/row/${first.id}/visits`)),
      left: await answer(api.get(`${rows}?sort=code&expand=after`)),
      table: await answer(api.get(`${ws}/tables/visits`)),
      tables: await answer(api.get(`${ws}/tables`)),
    };
  });
});

// ------------------------------------------------------------------------------------- An app

const invoices: Made = {
  kind: "table",
  path: "invoices",
  body: {
    columns: {
      number: { type: "text", required: true },
      status: { type: "enum", values: ["open", "paid"], default: "open" },
      total: { type: "integer" },
      issued: { type: "date" },
      note: { type: "text" },
    },
  },
};
const INVOICES_FILE = `schemaVersion: 1
body:
  columns:
    number: { type: text, required: true }
    status: { type: enum, values: [open, paid], default: open }
    total: { type: integer }
    issued: { type: date }
    note: { type: text }
`;
const app: Made[] = [
  invoices,
  {
    kind: "interface",
    path: "screens/invoices",
    body: {
      title: "Invoices",
      pages: [
        {
          id: "main",
          title: "All invoices",
          widgets: [
            {
              id: "filters",
              type: "core/filter",
              at: at(0, 0, 12, 2),
              config: {
                filters: [
                  { name: "q", label: "Find", type: "search" },
                  { name: "status", label: "Status", type: "choice", choices: ["open", "paid"] },
                ],
              },
            },
            {
              id: "list",
              type: "core/table",
              title: "Invoices",
              at: at(0, 2, 12, 6),
              data: {
                rows: {
                  source: {
                    visual: {
                      table: "invoices",
                      columns: ["number", "status", "total"],
                      sort: [{ by: "number" }],
                    },
                  },
                  filters: [
                    { filter: "q", columns: ["number", "note"] },
                    { filter: "status", column: "status" },
                  ],
                },
              },
              config: {
                rowActions: [
                  {
                    id: "pay",
                    label: "Mark paid",
                    action: {
                      when: [{ field: "status", of: "event", test: "is", value: "open" }],
                      confirm: {
                        title: "Mark it paid?",
                        ask: [{ name: "why", label: "Why", type: "text", required: true }],
                      },
                      steps: [
                        {
                          do: "update",
                          record: "event",
                          set: { status: { value: "paid" }, note: { asked: "why" } },
                        },
                        { do: "message", text: "Marked paid", tone: "success" },
                      ],
                    },
                  },
                ],
              },
            },
          ],
        },
      ],
    },
  },
  {
    kind: "app",
    path: "billing",
    body: { title: "Billing", description: "Invoices.", interface: "screens/invoices" },
  },
  {
    kind: "binding",
    path: "access/billing",
    body: { role: "portal_user", principal: { type: "end_users" }, resource: "billing" },
  },
  {
    kind: "binding",
    path: "access/invoices",
    body: { role: "portal_user", principal: { type: "end_users" }, resource: "invoices" },
  },
];
const bindingFile = (resource: string) => `schemaVersion: 1
body:
  role: portal_user
  principal: { type: end_users }
  resource: ${resource}
`;
const appFiles = {
  "invoices.table.yaml": INVOICES_FILE,
  "screens/invoices.interface.yaml": `schemaVersion: 2
body:
  title: Invoices
  pages:
    - id: main
      title: All invoices
      widgets:
        - id: filters
          type: core/filter
          at: { x: 0, y: 0, w: 12, h: 2 }
          config:
            filters:
              - { name: q, label: Find, type: search }
              - { name: status, label: Status, type: choice, choices: [open, paid] }
        - id: list
          type: core/table
          title: Invoices
          at: { x: 0, y: 2, w: 12, h: 6 }
          data:
            rows:
              source:
                visual:
                  table: invoices
                  columns: [number, status, total]
                  sort: [{ by: number }]
              filters:
                - { filter: q, columns: [number, note] }
                - { filter: status, column: status }
          config:
            rowActions:
              - id: pay
                label: Mark paid
                action:
                  when:
                    - { field: status, of: event, test: is, value: open }
                  confirm:
                    title: Mark it paid?
                    ask:
                      - { name: why, label: Why, type: text, required: true }
                  steps:
                    - do: update
                      record: event
                      set:
                        status: { value: paid }
                        note: { asked: why }
                    - { do: message, text: Marked paid, tone: success }
`,
  "billing.app.yaml": `schemaVersion: 1
body:
  title: Billing
  description: Invoices.
  interface: screens/invoices
`,
  "access/billing.binding.yaml": bindingFile("billing"),
  "access/invoices.binding.yaml": bindingFile("invoices"),
};

const INVOICES = [
  { number: "I-1", total: 10, issued: "2026-01-05", note: "tea" },
  { number: "I-2", total: 20, issued: "2026-02-05" },
  { number: "I-3", total: 5, issued: "2026-02-07", status: "paid" },
];

test("an app with a page and an action", async () => {
  await both.sameBothWays({ resources: app, files: appFiles }, async ({ ws, api }) => {
    const added = await api.post(`${ws}/rows/invoices`, { rows: INVOICES });
    expect(added.status, JSON.stringify(added.body)).toBe(201);
    const [first] = added.body.items;
    const data = (more: Record<string, string> = {}) =>
      `${ws}/widget-data?${new URLSearchParams({
        ...{ of: "interface", path: "screens/invoices", page: "main", widget: "list" },
        ...more,
      })}`;
    const pay = (inputs: object) =>
      as("ivy", "POST", `${ws}/page-actions`, {
        ...{ of: "interface", path: "screens/invoices", page: "main", widget: "list" },
        at: "config/rowActions/0/action",
        records: { event: first.id },
        inputs,
      });
    const read = await as("ivy", "GET", data());
    expect(read.status, JSON.stringify(read.body)).toBe(200);
    const unsaid = await pay({});
    const paid = await pay({ why: "By card" });
    expect(paid.status, JSON.stringify(paid.body)).toBe(200);
    return {
      read,
      unsaid,
      paid,
      paidTwice: await pay({ why: "Again" }),
      found: await as("ivy", "GET", data({ filters: '{"q":"card"}' })),
      open: await answer(api.get(data({ filters: '{"status":["open"]}' }))),
      apps: await answer(api.get(`${ws}/apps`)),
      page: await answer(api.get(`${ws}/resources/screens/invoices`)),
      rows: await answer(api.get(`${ws}/rows/invoices?sort=number`)),
    };
  });
});

// ------------------------------------------------------------------------------- A dashboard

const dashboard: Made[] = [
  invoices,
  {
    kind: "query",
    path: "reports/by-month",
    title: "Invoices by month",
    body: {
      description: "From a day on.",
      sql: "select date_trunc('month', issued) as month, sum(total) as total\nfrom invoices where issued >= $1::date group by 1 order by 1\n",
      parameters: [{ name: "since", type: "date", label: "From", default: "2026-01-01" }],
    },
  },
  {
    kind: "dashboard",
    path: "reports/money",
    body: {
      title: "Money",
      description: "What came in.",
      refresh: 15,
      widgets: [
        {
          id: "filters",
          type: "core/filter",
          at: at(0, 0, 12, 2),
          config: { filters: [{ name: "issued", label: "Issued", type: "date_range" }] },
        },
        {
          id: "months",
          type: "core/table",
          title: "By month",
          at: at(0, 2, 6, 6),
          data: {
            rows: {
              source: { query: "reports/by-month" },
              filters: [{ filter: "issued", parameter: "since", part: "from" }],
            },
          },
        },
        {
          id: "count",
          type: "core/stat",
          title: "Invoices",
          at: at(6, 2, 3, 4),
          data: {
            value: {
              source: {
                visual: { table: "invoices", measures: [{ fn: "count", as: "invoices" }] },
              },
              filters: [{ filter: "issued", column: "issued" }],
            },
          },
        },
      ],
    },
  },
];
const dashboardFiles = {
  "invoices.table.yaml": INVOICES_FILE,
  "reports/by-month.query.yaml": `title: Invoices by month
schemaVersion: 1
body:
  description: From a day on.
  sql: |
    select date_trunc('month', issued) as month, sum(total) as total
    from invoices where issued >= $1::date group by 1 order by 1
  parameters:
    - { name: since, type: date, label: From, default: "2026-01-01" }
`,
  "reports/money.dashboard.yaml": `schemaVersion: 3
body:
  title: Money
  description: What came in.
  refresh: 15
  widgets:
    - id: filters
      type: core/filter
      at: { x: 0, y: 0, w: 12, h: 2 }
      config:
        filters:
          - { name: issued, label: Issued, type: date_range }
    - id: months
      type: core/table
      title: By month
      at: { x: 0, y: 2, w: 6, h: 6 }
      data:
        rows:
          source:
            query: reports/by-month
          filters:
            - { filter: issued, parameter: since, part: from }
    - id: count
      type: core/stat
      title: Invoices
      at: { x: 6, y: 2, w: 3, h: 4 }
      data:
        value:
          source:
            visual:
              table: invoices
              measures: [{ fn: count, as: invoices }]
          filters:
            - { filter: issued, column: issued }
`,
};

test("a dashboard with a widget of a saved query", async () => {
  await both.sameBothWays({ resources: dashboard, files: dashboardFiles }, async ({ ws, api }) => {
    const added = await api.post(`${ws}/rows/invoices`, { rows: INVOICES });
    expect(added.status, JSON.stringify(added.body)).toBe(201);
    const data = (widget: string, filters?: object) =>
      answer(
        api.get(
          `${ws}/widget-data?${new URLSearchParams({
            ...{ of: "dashboard", path: "reports/money", widget },
            ...(filters ? { filters: JSON.stringify(filters) } : {}),
          })}`,
        ),
      );
    const february = { issued: { from: "2026-02-01", to: "2026-02-28" } };
    const months = await data("months");
    expect(months.status, JSON.stringify(months.says)).toBe(200);
    return {
      months,
      monthsFromFebruary: await data("months", february),
      count: await data("count"),
      countInFebruary: await data("count", february),
      noWidget: await data("nothing"),
      query: await answer(api.get(`${ws}/queries/saved/reports/by-month`)),
      queries: await answer(api.get(`${ws}/queries`)),
      dashboards: await answer(api.get(`${ws}/dashboards`)),
    };
  });
});

// ------------------------------------------------------------------------- What starts a run

const form = (name: string, type: string) => ({
  ...{ type: "form", title: "Ask", fields: [{ name, label: "What", type, required: true }] },
});
const starts: Made[] = [
  {
    kind: "script",
    path: "take",
    body: {
      ...{ input: {}, output: {}, timeoutSeconds: 30 },
      retries: { limit: 0, delaySeconds: 0, backoff: false },
      uses: { connections: [], secrets: [], variables: [] },
      source: {
        language: "typescript",
        code: "export default async (input) => ({ got: input });\n",
      },
    },
  },
  {
    kind: "event",
    path: "orders/placed",
    title: "Placed",
    body: {
      payload: { type: "object", properties: { n: { type: "integer" } }, required: ["n"] },
    },
  },
  {
    kind: "schedule",
    path: "nightly",
    body: {
      ...{ cron: "0 3 * * *", timezone: "Europe/Berlin", script: "take", overlap: "skip" },
      input: { list: [1, null, "x"] },
    },
  },
  {
    kind: "trigger",
    path: "hook",
    body: { type: "webhook", script: "take", input: "request", tags: ["'by:hook'"] },
  },
  {
    kind: "trigger",
    path: "heard",
    body: {
      ...{ type: "event", script: "take", event: "orders/placed" },
      filter: "event.payload.n > 5.0",
    },
  },
  { kind: "trigger", path: "asked", body: { ...form("who", "text"), script: "take" } },
  {
    kind: "flow",
    path: "all",
    body: {
      nodes: {
        tick: { type: "trigger", trigger: { type: "schedule", cron: "5 4 * * *" } },
        heard: { type: "trigger", trigger: { type: "event", event: "orders/placed" } },
        asked: { type: "trigger", trigger: form("n", "number") },
        done: { type: "set", values: { ok: "true" } },
      },
      edges: ["tick", "heard", "asked"].map((from) => ({ from, to: "done" })),
    },
  },
];

test("a schedule, a webhook, an event, a form, and a flow that all of them start", async () => {
  await both.sameBothWays({ resources: starts }, async ({ ws, api, until }) => {
    // A new dev workspace starts with its triggers paused.
    await api.patch(ws, { triggersPaused: false });
    const publish = (payload: object) =>
      answer(api.post(`${ws}/events`, { name: "orders/placed", payload }));
    const heard = await publish({ n: 7 });
    expect(heard.says.started, JSON.stringify(heard)).toBe(2);
    const all = (body: Any) => body.items.length > 0 && body.items.every(ended);
    return {
      heard,
      passedOver: await publish({ n: 1 }),
      wrong: await publish({}),
      runs: await until(`${ws}/runs`, all),
      flowRuns: await until(`${ws}/flow-runs`, all),
      triggers: await answer(api.get(`${ws}/triggers`)),
    };
  });
});

// ------------------------------------------------------------- Pages, folders and a code model

const page = (path: string, title: string, text: string): Made => ({
  ...{ kind: "doc", path, body: { source: `---\ntitle: ${title}\n---\n\n${text}\n` } },
});

test("pages that an app serves, folders, and what has only settings", async () => {
  const resources: Made[] = [
    page("guide/index", "Guide", "# Hello\n\nSee [more](more)."),
    page("guide/more", "More", "Text."),
    { kind: "folder", path: "guide/folder", title: "The guide", body: { order: ["more"] } },
    { kind: "app", path: "handbook", body: { title: "Handbook", docs: "guide" } },
    { kind: "folder", path: "limits/folder", title: "Limits", body: { description: "Numbers" } },
    { kind: "variable", path: "limits/most", title: "Most", body: { default: "1\n2\n" } },
    { kind: "connection", path: "crm", title: "CRM", body: { connector: "http" } },
    { kind: "connection_group", path: "shops", body: { connector: "http" } },
    { kind: "role", path: "roles/desk", body: { name: "desk", permissions: ["data:read"] } },
  ];
  await both.sameBothWays({ resources }, async ({ ws, api }) => ({
    docs: await answer(api.get(`${ws}/docs`)),
    apps: await answer(api.get(`${ws}/apps`)),
    all: await answer(api.get(`${ws}/resources?limit=100`)),
  }));
});

const ROWS_CODE = `import { z } from "@volvel/sdk";
export const output = z.object({ code: z.string(), n: z.number().int().nullable() });
export default async function* () {
  yield { code: "a", n: 1 };
  yield { code: "b", n: null };
}
`;

test("a model in code, whose columns are read from the code", async () => {
  const source = { language: "typescript", code: ROWS_CODE };
  const body = { language: "typescript", writeMode: "merge", mergeKey: ["code"], source };
  const resources: Made[] = [{ kind: "model", path: "made/rows", body }];
  await both.sameBothWays({ resources }, async ({ ws, api, until }) => {
    const started = await api.post(`${ws}/models/run`, { model: "made/rows" });
    expect(started.status, JSON.stringify(started.body)).toBe(201);
    const run = await until(`${ws}/pipeline-runs/${started.body.pipelineRun.id}`, ended);
    expect(run.pipelineRun.status, JSON.stringify(run)).toBe("succeeded");
    return { run, rows: await answer(api.get(`${ws}/rows/made/rows?sort=code`)) };
  });
});

// ------------------------------------------------------------- Resources that are then changed

const settings = (path: string, body: Record<string, unknown>, title?: string): Made => ({
  ...{ kind: "variable", path, body },
  ...(title === undefined ? {} : { title }),
});

test("resources that are edited, removed and added", async () => {
  const people: Made = {
    kind: "table",
    path: "people",
    title: "People",
    body: {
      columns: {
        name: { type: "text", required: true },
        level: { type: "enum", values: ["low", "high"] },
        born: { type: "date" },
      },
      policy: { type: "open" },
    },
  };
  await both.sameBothWays(
    {
      resources: [
        people,
        settings("limits/most", { default: "10" }, "The most"),
        settings("limits/least", { default: "1", description: "At least." }),
        settings("limits/old", { default: "x" }),
        settings("limits/same", { default: "same" }, "The same"),
      ],
      later: {
        resources: [
          {
            ...people,
            body: {
              columns: {
                full_name: { type: "text", required: true, renamedFrom: "name" },
                level: { type: "enum", values: ["low", { value: "top", renamedFrom: "high" }] },
                city: { type: "text", default: "Austin" },
              },
              display: "full_name",
            },
          },
          settings("limits/most", { default: "20" }),
          settings("limits/least", { default: "1" }, "Lowest"),
          settings("limits/new", { default: "" }),
          settings("limits/same", { default: "same" }, "The same"),
        ],
      },
    },
    async ({ ws, api }) => ({
      added: await answer(api.post(`${ws}/rows/people`, { full_name: "Ada", level: "top" })),
      table: await answer(api.get(`${ws}/tables/people`)),
      all: await answer(api.get(`${ws}/resources?limit=50`)),
    }),
  );
});

// Skipped until #1592: `volvel deploy` refuses a file that says `key:`, as if its old path were
// deleted.
test.skip("a resource that is renamed", async () => {
  await both.sameBothWays(
    {
      resources: [settings("limits/least", { default: "1" }, "Least"), invoices],
      later: {
        resources: [
          { ...settings("limits/lowest", { default: "1" }, "Least"), was: "limits/least" },
          { ...invoices, path: "bills", was: "invoices" },
        ],
      },
    },
    async ({ ws, api }) => ({
      oldPath: await answer(api.get(`${ws}/resources/limits/least`)),
      newPath: await answer(api.get(`${ws}/resources/limits/lowest`)),
      rows: await answer(api.post(`${ws}/rows/invoices`, INVOICES[0])),
      table: await answer(api.get(`${ws}/tables/bills`)),
    }),
  );
});
