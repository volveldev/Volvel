// @vitest-environment happy-dom
import {
  act,
  cleanup,
  configure,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { parseValue } from "@volvel/ui";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { invalidatePrefix } from "./api.ts";
import {
  APPLIED_LABEL,
  applyInEditor,
  type DraftProposal,
  openEditorFor,
} from "./kit/proposals.tsx";
import { resetPreferences } from "./prefs.ts";
import { navigate } from "./router.tsx";
import {
  bodyToRestore,
  moveColumn,
  nextSort,
  pickerFilter,
  Sources,
  SourceView,
  sourceTableNote,
  Tables,
  TableView,
  toFilter,
  viewsOf,
} from "./screens/Data.tsx";
import { answer, show } from "./testing.tsx";

// The whole suite runs in parallel with tests that use a database, so waits are generous.
configure({ asyncUtilTimeout: 5000 });

const root = "/tenants/t1/workspaces/w1";
let calls: { method: string; url: string; body: unknown }[];
let routes: Record<
  string,
  (
    body: unknown,
    url: URL,
  ) => [number, unknown, HeadersInit?] | Promise<[number, unknown, HeadersInit?]>
>;

const orders = (managedIn: string) => ({
  name: "orders",
  status: "active",
  managedIn,
  policy: { type: "owner", column: "owner_id" },
  rowCount: 2,
  stored: { schema: "ws_abc", table: "orders" },
  columns: [
    {
      name: "number",
      type: "text",
      required: true,
      unique: true,
      default: null,
      references: null,
      status: "active",
      held: null,
    },
    {
      name: "total",
      type: "number",
      required: false,
      unique: false,
      default: 0,
      references: null,
      status: "active",
      held: null,
    },
    {
      name: "owner_id",
      type: "uuid",
      required: false,
      unique: false,
      default: null,
      references: null,
      status: "active",
      held: null,
    },
    {
      name: "notes",
      type: "text",
      required: false,
      unique: false,
      default: null,
      references: null,
      status: "retired",
      held: 2,
    },
  ],
});
const rows = [
  {
    id: "r1",
    number: "A-1",
    total: 10,
    owner_id: null,
    created_at: "2026-11-01T10:00:00.000Z",
    updated_at: "2026-11-01T10:00:00.000Z",
  },
  {
    id: "r2",
    number: "A-2",
    total: 250,
    owner_id: null,
    created_at: "2026-11-02T10:00:00.000Z",
    updated_at: "2026-11-02T10:00:00.000Z",
  },
];

beforeEach(() => {
  calls = [];
  routes = {
    [`GET /api/v1${root}/tables/orders`]: () => [200, orders("code")],
    [`GET /api/v1${root}/rows/orders`]: () => [200, { items: rows, nextCursor: "NTA" }],
  };
  vi.stubGlobal("fetch", async (address: string, init: RequestInit = {}) => {
    // Who else is in a draft (#276) is not a write of it: answered, and not counted.
    if (address.includes("/presence/"))
      return Response.json({ people: [], heartbeatMs: 10_000, expiryMs: 30_000 });
    const url = new URL(address, "http://console.test");
    const method = init.method ?? "GET";
    const body = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
    calls.push({ method, url: `${url.pathname}${url.search}`, body });
    const handler = routes[`${method} ${url.pathname}`];
    const [status, answer, headers = {}] = handler
      ? await handler(body, url)
      : [404, { status: 404, detail: `No mock for ${method} ${url.pathname}` }];
    return new Response(answer === null ? "" : JSON.stringify(answer), { status, headers });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const asked = (index: number) => new URL(calls[index]?.url ?? "", "http://x").searchParams;
const lastRows = () =>
  asked(calls.findLastIndex((call) => call.method === "GET" && call.url.includes("/rows/orders")));

/** The values a change of a row sends (`POST …/row-changes/…`), beside what each was before. */
const valuesOf = (body: unknown) => (body as { values: Record<string, unknown> }).values;
/** The changes of rows that were sent, in order. */
const changes = () =>
  calls
    .filter((call) => /\/(source-)?row-changes\//.test(call.url))
    .map((call) => call.body as { values: object; from: object });
const patched = () => changes().map((change) => change.values);

test("a table's rows are browsed with sorting, filters and paging", async () => {
  show(<TableView root={root} name="orders" link="/t/t1/workspaces/w1" />);
  await screen.findByText("A-1");
  expect(
    screen.getByText(/2 rows\. Each person sees their own rows \(owner_id\)\. Managed as code\./),
  ).toBeTruthy();
  expect(screen.getByText(/^2 rows on this page/)).toBeTruthy();

  fireEvent.click(screen.getByRole("columnheader", { name: /^total/ }));
  await waitFor(() => expect(lastRows().get("sort")).toBe("total"));
  fireEvent.click(screen.getByRole("columnheader", { name: /^total/ }));
  await waitFor(() => expect(lastRows().get("sort")).toBe("-total"));

  fireEvent.change(screen.getByLabelText("Filter by total"), { target: { value: "> 100" } });
  fireEvent.change(screen.getByLabelText("Filter by number"), { target: { value: "A-" } });
  await waitFor(() =>
    expect(JSON.parse(lastRows().get("filter") ?? "null")).toEqual({
      and: [
        { column: "number", op: "contains", value: "A-" },
        { column: "total", op: "gt", value: 100 },
      ],
    }),
  );

  fireEvent.click(screen.getByRole("button", { name: "Next" }));
  await waitFor(() => expect(lastRows().get("cursor")).toBe("NTA"));
  await waitFor(() => expect(screen.getByRole("button", { name: "Previous" })).toBeTruthy());
  fireEvent.click(screen.getByRole("button", { name: "Previous" }));
  await waitFor(() => expect(lastRows().get("cursor")).toBeNull());

  // A filter that is not the column's type is explained and sends nothing wrong.
  fireEvent.change(screen.getByLabelText("Filter by total"), { target: { value: "lots" } });
  expect((await screen.findByRole("alert")).textContent).toBe("total: Enter a number.");
});

test("a value is changed in place, and a row is added and deleted", async () => {
  routes[`POST /api/v1${root}/row-changes/r1/orders`] = (body) => [
    200,
    { ...rows[0], ...valuesOf(body) },
  ];
  routes[`POST /api/v1${root}/rows/orders`] = (body) =>
    (body as { number?: string }).number
      ? [201, { items: [{ id: "r3", ...(body as object) }] }]
      : [
          400,
          {
            status: 400,
            detail: "The row is not valid.",
            errors: [{ path: "/number", message: "is required" }],
          },
        ];
  routes[`POST /api/v1${root}/row-deletions/orders`] = () => [
    200,
    { deleted: ["r2"], missing: [] },
  ];
  show(<TableView root={root} name="orders" link="/t/t1/workspaces/w1" />);

  // Each element that appears after an action is waited for: under a loaded machine the
  // screen may not have caught up by the next line.
  // A cell is changed where it is: double-clicked here, or Enter or F2 from the keyboard.
  fireEvent.doubleClick(await screen.findByText("10"));
  const editing = await screen.findByLabelText("total");
  fireEvent.input(editing, { target: { value: "15" } });
  fireEvent.focusOut(editing);
  await screen.findByText("15");
  await waitFor(() => expect(patched()[0]).toEqual({ total: 15 }));
  // The platform's own columns cannot be edited.
  expect(screen.getByText("r1").closest("button")).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Add row" }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.input(await screen.findByLabelText("total", { selector: "input[name=total]" }), {
    target: { value: "7" },
  });
  fireEvent.submit(dialog.querySelector("form") as HTMLFormElement);
  expect(await screen.findByText("number needs a value.")).toBeTruthy();
  fireEvent.input(screen.getByLabelText("number", { selector: "input[name=number]" }), {
    target: { value: "A-3" },
  });
  fireEvent.submit(dialog.querySelector("form") as HTMLFormElement);
  await waitFor(() =>
    expect(calls.filter((call) => call.method === "POST").at(-1)?.body).toEqual({
      number: "A-3",
      total: 7,
    }),
  );
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  // Rows are checked, then deleted together.
  fireEvent.click(await screen.findByLabelText("Select row r2"));
  fireEvent.click(
    within(screen.getByRole("toolbar", { name: "What to do with the selected rows" })).getByRole(
      "button",
      { name: "Delete the row" },
    ),
  );
  await answer("Delete the row");
  await waitFor(() =>
    expect(
      calls.find((call) => call.method === "POST" && call.url.endsWith("/row-deletions/orders"))
        ?.body,
    ).toEqual({ ids: ["r2"] }),
  );
});

test("a table from the repository is read-only in its definition, and shows what retired columns hold", async () => {
  routes[`POST /api/v1${root}/table-purges`] = () => [200, { dropped: "orders.notes" }];
  show(<TableView root={root} name="orders" link="/t/t1/workspaces/w1" />);
  fireEvent.click(await screen.findByRole("button", { name: "Definition" }));
  expect(screen.getByText(/^Read-only\. The repository owns this table/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Add column" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Retire" })).toBeNull();
  expect(screen.getByText("2 values")).toBeTruthy();
  expect(screen.getByText("ws_abc.orders")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Delete for good" }));
  // Nothing is destroyed until its name is typed.
  await answer("Delete for good", "notes");
  await waitFor(() =>
    expect(calls.find((call) => call.method === "POST")?.body).toEqual({
      table: "orders",
      column: "notes",
    }),
  );
});

test("a table made in the console is changed by saving its definition", async () => {
  const body = {
    columns: {
      number: { type: "text", required: true, unique: true },
      total: { type: "number", default: 0 },
      owner_id: { type: "uuid" },
    },
    policy: { type: "owner", column: "owner_id" },
  };
  routes[`GET /api/v1${root}/tables/orders`] = () => [200, orders("ui")];
  routes[`GET /api/v1${root}/resources/orders`] = () => [200, { body }];
  routes[`PUT /api/v1${root}/drafts/orders`] = () => [200, {}];
  show(<TableView root={root} name="orders" link="/t/t1/workspaces/w1" />);
  fireEvent.click(await screen.findByRole("button", { name: "Definition" }));
  const saved = () =>
    calls.filter((call) => call.method === "PUT").at(-1)?.body as {
      ownership: string;
      body: typeof body & { columns: Record<string, unknown> };
    };

  fireEvent.click(screen.getAllByRole("button", { name: "Rename" })[1] as HTMLElement);
  await answer("Rename", "amount");
  await waitFor(() =>
    expect(saved()?.body.columns).toEqual({
      number: body.columns.number,
      owner_id: body.columns.owner_id,
      amount: { type: "number", default: 0, renamedFrom: "total" },
    }),
  );
  expect(saved()).toMatchObject({ kind: "table", schemaVersion: 1 });

  fireEvent.click(screen.getAllByRole("button", { name: "Retire" })[1] as HTMLElement);
  await answer("Retire");
  await waitFor(() => expect(Object.keys(saved().body.columns)).toEqual(["number", "owner_id"]));

  fireEvent.click(screen.getByRole("button", { name: "Restore" }));
  await waitFor(() => expect(saved().body.columns.notes).toEqual({ type: "text" }));

  fireEvent.click(screen.getByRole("button", { name: "Add column" }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.input(screen.getByLabelText("Name"), { target: { value: "paid" } });
  fireEvent.change(screen.getByLabelText("It holds"), { target: { value: "boolean" } });
  // A yes/no column is given its value by a choice, not by typing a word.
  fireEvent.change(screen.getByLabelText("Value when none is given"), {
    target: { value: "false" },
  });
  fireEvent.change(screen.getByLabelText("Must every row's value be different?"), {
    target: { value: "yes" },
  });
  fireEvent.submit(dialog.querySelector("form") as HTMLFormElement);
  await waitFor(() =>
    expect(saved().body.columns.paid).toEqual({ type: "boolean", default: false, unique: true }),
  );
  // It says what was made, not only that something was.
  expect(await screen.findByText("The column paid is added in a draft.")).toBeTruthy();
});

test("a refused save of an enum's values or a reference's rule keeps its dialog open, with what was typed", async () => {
  const table = orders("ui");
  const columns = table.columns as Record<string, unknown>[];
  columns.push(
    {
      name: "state",
      type: "enum",
      values: [{ value: "open" }, { value: "closed" }],
      required: false,
      unique: false,
      default: null,
      references: null,
      status: "active",
      held: null,
    },
    {
      name: "customer",
      type: "uuid",
      required: false,
      unique: false,
      default: null,
      references: "customers",
      status: "active",
      held: null,
    },
  );
  routes[`GET /api/v1${root}/tables/orders`] = () => [200, table];
  routes[`GET /api/v1${root}/resources/orders`] = () => [
    200,
    {
      body: {
        columns: {
          state: { type: "enum", values: ["open", "closed"] },
          customer: { type: "uuid", references: "customers" },
        },
      },
    },
  ];
  routes[`PUT /api/v1${root}/drafts/orders`] = () => [
    400,
    { status: 400, code: "invalid", detail: "A row rule needs the value open." },
  ];
  show(<TableView root={root} name="orders" link="/t/t1/workspaces/w1" />);
  fireEvent.click(await screen.findByRole("button", { name: "Definition" }));

  fireEvent.click(await screen.findByRole("button", { name: "Values" }));
  let dialog = await screen.findByRole("dialog");
  const first = within(dialog).getAllByLabelText("Value")[0] as HTMLInputElement;
  fireEvent.input(first, { target: { value: "opened" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
  expect(await within(dialog).findByText(/A row rule needs the value open\./)).toBeTruthy();
  expect(screen.getByRole("dialog")).toBe(dialog);
  expect((within(dialog).getAllByLabelText("Value")[0] as HTMLInputElement).value).toBe("opened");
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  // It was said in the dialog, and is not said again over the columns.
  expect(screen.queryByText(/A row rule needs the value open\./)).toBeNull();

  fireEvent.click(await screen.findByRole("button", { name: "On delete" }));
  dialog = await screen.findByRole("dialog");
  fireEvent.change(within(dialog).getByLabelText(/What happens to the row/), {
    target: { value: "cascade" },
  });
  fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
  expect(await within(dialog).findByText(/A row rule needs the value open\./)).toBeTruthy();
  expect(
    (within(dialog).getByLabelText(/What happens to the row/) as HTMLSelectElement).value,
  ).toBe("cascade");

  // Saved, it closes.
  routes[`PUT /api/v1${root}/drafts/orders`] = () => [200, {}];
  fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

/** A source of two tables, `customers` and `orders`, each with a key and one column. */
const twoTables = () => {
  routes[`GET /api/v1${root}/data-source-tables/erp`] = () => [
    200,
    {
      items: ["customers", "orders"].map((name) => ({
        name,
        key: "id",
        columns: [{ name: "id", type: "integer", required: true, writable: true }],
      })),
    },
  ];
  for (const name of ["customers", "orders"]) {
    routes[`GET /api/v1${root}/source-rows/${name}/erp`] = () => [
      200,
      { items: [], nextCursor: null },
    ];
  }
};

const finding = {
  id: "f1",
  extract: "erp/orders",
  source: "erp",
  table: "orders",
  foundAt: "2026-12-07T10:00:00.000Z",
  changes: [
    {
      column: "total",
      change: "retyped",
      from: "numeric",
      to: "text",
      weight: "breaks",
      said: "erp.orders.total changed from numeric to text.",
    },
  ],
  breaks: [{ model: "sales/daily", error: "operator does not exist: text > integer" }],
  unchecked: [],
  words: {
    headline: "erp changed on 7 December, and it breaks erp/orders.",
    changes: ["erp.orders.total changed from numeric to text."],
    consequence: "The extract's next run will fail.",
    action: "Change the models, then deploy again.",
    text: "erp changed on 7 December, and it breaks erp/orders. erp.orders.total changed from numeric to text. The extract's next run will fail. Change the models, then deploy again.",
  },
};

test("a source's page lists the extracts that copy its tables, the open table's first, with their last copy and what is downstream (#599)", async () => {
  twoTables();
  routes[`GET /api/v1${root}/models/graph`] = () => [
    200,
    {
      models: [
        { path: "erp/customers", source: { path: "erp", table: "customers" }, inputs: [] },
        { path: "erp/orders", source: { path: "erp", table: "orders" }, inputs: [] },
        {
          path: "sales/daily",
          inputs: [{ name: "erp/orders", line: 1, column: 1, kind: "model" }],
        },
        {
          path: "sales/weekly",
          inputs: [{ name: "sales/daily", line: 1, column: 1, kind: "model" }],
        },
      ],
      edges: [
        { from: "erp/orders", to: "sales/daily" },
        { from: "sales/daily", to: "sales/weekly" },
      ],
      order: [],
    },
  ];
  routes[`GET /api/v1${root}/resources`] = () => [
    200,
    {
      items: [
        {
          path: "erp/orders",
          ownership: "code",
          body: { triggers: [{ type: "schedule", cron: "0 6 * * *" }] },
        },
      ],
    },
  ];
  const last = (path: string, status: string, extra = {}) => ({
    path,
    folder: "erp",
    current: null,
    last: {
      id: `mr-${path}`,
      pipelineRunId: `pr-${path}`,
      status,
      startedAt: "2026-12-07T09:00:00.000Z",
      finishedAt: "2026-12-07T09:01:00.000Z",
      error: status === "failed" ? { code: "x", message: "The worker could not reach erp." } : null,
      rows: status === "failed" ? null : { inserted: 12, updated: 3, deleted: 0 },
      ...extra,
    },
    lastSucceededAt: null,
    inputsChanged: false,
    stale: false,
    paused: false,
    pausedBy: null,
    nextRunAt: null,
  });
  routes[`GET /api/v1${root}/models/status`] = () => [
    200,
    {
      runsAtOnce: 2,
      pausedFolders: [],
      models: [
        last("erp/orders", "succeeded", {
          window: { by: "changed_at", from: null, to: null, watermark: null },
          snapshot: {
            source: "erp",
            table: "orders",
            at: "2026-12-07 09:00:00+00",
            rows: 15,
            isolation: "read committed",
          },
        }),
        last("erp/customers", "failed"),
      ],
    },
  ];
  history.replaceState(null, "", "/?item=orders&view=extracts");
  show(<SourceView root={root} path="erp" link="/t/t1/workspaces/w1" />);
  const mine = await screen.findByRole("region", { name: "Extracts of orders" });
  const orders = within(mine).getByRole("listitem");
  expect(within(orders).getByRole("link", { name: "erp/orders" }).getAttribute("href")).toBe(
    "/t/t1/workspaces/w1/pipelines/edit/erp/orders",
  );
  expect(within(orders).getByText(/On schedule/)).toBeTruthy();
  expect(within(orders).getByText("15 rows read, 12 new and 3 changed")).toBeTruthy();
  expect(within(orders).getByText(/Row by row \(read committed\)/)).toBeTruthy();
  expect(within(orders).getByRole("link", { name: "Open the run" }).getAttribute("href")).toBe(
    "/t/t1/workspaces/w1/pipeline-runs/pr-erp/orders/models/mr-erp/orders",
  );
  // Both models downstream are counted, and the count opens its pipeline's page with it chosen, its panel saying what reads it (POLISH-006).
  const downstream = within(orders).getByRole("link", { name: "2 models read it" });
  expect(downstream.getAttribute("href")).toBe(
    "/t/t1/workspaces/w1/pipelines/p/erp?model=erp%2Forders",
  );
  // The other table's extract is below, with why its last copy failed.
  const others = screen.getByRole("region", { name: "Extracts of its other tables" });
  expect(within(others).getByText("The worker could not reach erp.")).toBeTruthy();
  expect(within(others).getByText("No model reads its table yet")).toBeTruthy();
  // The band says the source's last copy: the newest of them.
  const about = screen.getByRole("region", { name: "About this source" });
  expect(within(about).getByText(/by erp\/(orders|customers)/)).toBeTruthy();
  history.replaceState(null, "", "/");
});

test("a source no extract copies says so and offers to make one, with the source chosen (#527, #599)", async () => {
  twoTables();
  routes[`GET /api/v1${root}/models/graph`] = () => [200, { models: [], edges: [], order: [] }];
  history.replaceState(null, "", "/?view=extracts");
  show(<SourceView root={root} path="erp" link="/t/t1/workspaces/w1" />);
  expect(await screen.findByText("No extract copies it")).toBeTruthy();
  const about = screen.getByRole("region", { name: "About this source" });
  expect(within(about).getByRole("link", { name: "Create an extract" }).getAttribute("href")).toBe(
    "/t/t1/workspaces/w1/pipelines/new?language=extract&source=erp",
  );
  history.replaceState(null, "", "/");
});

test("a change that breaks an extract is said at the top of the source's page, on its table, and in its schema with its history (#599)", async () => {
  twoTables();
  routes[`GET /api/v1${root}/data-source-schemas/erp`] = () => [
    200,
    {
      source: "erp",
      bound: true,
      readEveryHours: 6,
      findings: [finding],
      tables: [
        {
          name: "orders",
          gone: false,
          readAt: new Date().toISOString(),
          here: true,
          key: "id",
          columns: [
            { name: "id", sourceType: "integer", type: "integer", nullable: false },
            { name: "total", sourceType: "text", type: "text", nullable: true },
          ],
          copiedBy: ["erp/orders"],
          versions: [
            {
              id: "v2",
              firstSeenAt: "2026-12-07T10:00:00.000Z",
              lastSeenAt: "2026-12-07T10:00:00.000Z",
              asked: "person",
              gone: false,
              changes: finding.changes,
            },
            {
              id: "v1",
              firstSeenAt: "2026-12-01T10:00:00.000Z",
              lastSeenAt: "2026-12-06T10:00:00.000Z",
              asked: "deploy",
              gone: false,
              changes: [{ change: "first read", weight: "none", said: "First read." }],
            },
          ],
          moreVersions: true,
        },
      ],
    },
  ];
  history.replaceState(null, "", "/?item=customers");
  show(<SourceView root={root} path="erp" link="/t/t1/workspaces/w1" />);
  // At the top, in the server's words, with the table to open and what it breaks.
  const top = await screen.findByRole("region", { name: "Changes that break an extract" });
  expect(within(top).getAllByText(/it breaks erp\/orders/).length).toBeGreaterThan(0);
  expect(within(top).getByRole("link", { name: "Open erp.orders" }).getAttribute("href")).toBe(
    "/t/t1/workspaces/w1/sources/erp?item=orders",
  );
  expect(within(top).getByRole("link", { name: "Open sales/daily" })).toBeTruthy();
  // On the table, in the list.
  expect(
    within(screen.getByRole("navigation", { name: "Tables of this source" })).getByText(
      "A change breaks an extract",
    ),
  ).toBeTruthy();

  // Its schema, its columns and its history, newest first, older on asking.
  fireEvent.click(screen.getByRole("button", { name: /^orders\b/ }));
  fireEvent.click(await screen.findByRole("button", { name: "Schema and history" }));
  const columns = await screen.findByRole("region", { name: "Columns of orders" });
  expect(columns.querySelector('[data-column="total"]')?.textContent).toContain(
    "text becomes text, may be empty",
  );
  const past = screen.getByRole("region", { name: "History of orders" });
  const versions = within(past)
    .getAllByRole("listitem")
    .filter((one) => one.dataset.version);
  expect(versions.map((one) => one.dataset.version)).toEqual(["v2", "v1"]);
  expect(within(past).getByText(/found by a person/)).toBeTruthy();
  routes[`GET /api/v1${root}/data-source-schemas/erp`] = (_body, url) =>
    url.searchParams.get("before") === "v1"
      ? [
          200,
          {
            source: "erp",
            bound: true,
            readEveryHours: 6,
            findings: [],
            tables: [
              {
                name: "orders",
                gone: false,
                readAt: "2026-12-07T10:00:00.000Z",
                here: true,
                key: "id",
                columns: [],
                copiedBy: [],
                versions: [
                  {
                    id: "v0",
                    firstSeenAt: "2026-11-20T10:00:00.000Z",
                    lastSeenAt: "2026-11-21T10:00:00.000Z",
                    asked: "schedule",
                    gone: false,
                    changes: [],
                  },
                ],
                moreVersions: false,
              },
            ],
          },
        ]
      : [404, {}];
  fireEvent.click(within(past).getByRole("button", { name: "Show older changes" }));
  await within(past).findByText(/found by the schedule/);
  // The open table's warning is said on it, without a link back to itself.
  expect(screen.getAllByText(/it breaks erp\/orders/).length).toBeGreaterThan(0);
  // A table can be read again, alone.
  routes[`POST /api/v1${root}/data-source-reads/erp`] = () => [202, { taskId: "task-1" }];
  fireEvent.click(screen.getByRole("button", { name: /^Read again\b.*orders/ }));
  await waitFor(() =>
    expect(calls.find((call) => call.method === "POST")?.body).toEqual({ table: "orders" }),
  );
  history.replaceState(null, "", "/");
});

test("the Data sources list names each source's database and marks one a change breaks (#599)", async () => {
  routes[`GET /api/v1${root}/data-source-bindings`] = () => [
    200,
    {
      items: [
        {
          path: "erp",
          description: "",
          defined: true,
          bound: true,
          connector: "postgres",
          config: { host: "erp.internal", database: "erp", user: "reader" },
          hasPassword: true,
        },
      ],
    },
  ];
  routes[`GET /api/v1${root}/data-source-schemas`] = () => [
    200,
    { items: [{ path: "erp", bound: true, tables: 3, readAt: null, findings: 2 }] },
  ];
  show(<Sources root={root} link="/t/t1/workspaces/w1" />);
  const mark = await screen.findByRole("link", { name: "2 changes break extracts" });
  expect(mark.getAttribute("href")).toBe("/t/t1/workspaces/w1/sources/erp");
  expect(screen.getAllByText("PostgreSQL").length).toBeGreaterThan(0);
});

test("an external source's tables are browsed, and one without a key cannot be changed", async () => {
  routes[`GET /api/v1${root}/data-source-tables/erp`] = () => [
    200,
    {
      items: [
        {
          name: "customers",
          key: "id",
          columns: [
            { name: "id", type: "integer", required: true, writable: true },
            { name: "name", type: "text", required: true, writable: true },
          ],
        },
        {
          name: "log",
          key: null,
          columns: [{ name: "message", type: "text", required: false, writable: true }],
        },
      ],
    },
  ];
  routes[`GET /api/v1${root}/source-rows/customers/erp`] = () => [
    200,
    { items: [{ id: 1, name: "Ada" }], nextCursor: null },
  ];
  routes[`GET /api/v1${root}/source-rows/log/erp`] = () => [
    200,
    { items: [{ message: "hello" }], nextCursor: null },
  ];
  routes[`POST /api/v1${root}/source-row-changes/customers/1/erp`] = (body) => [
    200,
    { id: 1, ...valuesOf(body) },
  ];
  show(<SourceView root={root} path="erp" link="/t/t1/workspaces/w1" />);
  fireEvent.doubleClick(await screen.findByText("Ada"));
  fireEvent.input(await screen.findByLabelText("name"), { target: { value: "Ada L." } });
  fireEvent.focusOut(screen.getByLabelText("name"));
  await screen.findByText("Ada L.");

  fireEvent.click(screen.getByRole("button", { name: /^log\b/ }));
  await screen.findByText("hello");
  expect(screen.getByText(/no primary key/)).toBeTruthy();
  expect(screen.getByText("hello").closest("button")).toBeNull();
  expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();
  // What the note says can be done is offered (DAT-23).
  expect(screen.getByText(/rows can be added but not changed or deleted/)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Add row" })).toBeTruthy();
});

test("#540: a source's table its user may only read offers no Add row, change or delete, and says why", async () => {
  routes[`GET /api/v1${root}/data-source-tables/erp`] = () => [
    200,
    {
      items: [
        {
          name: "visit",
          key: "visit_no",
          writes: { insert: false, update: false, delete: false },
          readOnly: "The data source's user may only read: its sessions are read-only.",
          columns: [
            { name: "visit_no", type: "integer", required: true, writable: true },
            { name: "reason", type: "text", required: true, writable: true },
          ],
        },
        {
          name: "audit",
          key: "id",
          writes: { insert: true, update: false, delete: false },
          columns: [{ name: "id", type: "integer", required: true, writable: true }],
        },
      ],
    },
  ];
  routes[`GET /api/v1${root}/source-rows/visit/erp`] = () => [
    200,
    { items: [{ visit_no: 7, reason: "VACC" }], nextCursor: null },
  ];
  routes[`GET /api/v1${root}/source-rows/audit/erp`] = () => [
    200,
    { items: [{ id: 1 }], nextCursor: null },
  ];
  show(<SourceView root={root} path="erp" link="/t/t1/workspaces/w1" />);
  fireEvent.doubleClick(await screen.findByText("VACC"));
  expect(screen.queryByLabelText("reason")).toBeNull();
  expect(
    screen.getByText(
      "The data source's user may only read: its sessions are read-only. Its rows are shown here, not changed.",
    ),
  ).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Add row" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Delete row" })).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: /^audit\b/ }));
  await screen.findByText("The data source's user may only add rows of this table.");
  expect(screen.getByRole("button", { name: "Add row" })).toBeTruthy();
});

test("#540: what a source's table says follows what its user may do", () => {
  const table = (writes: { insert: boolean; update: boolean; delete: boolean }, key = "id") => ({
    name: "t",
    key,
    writes,
    columns: [],
  });
  const all = { insert: true, update: true, delete: true };
  expect(sourceTableNote(table(all))).toBeUndefined();
  expect(sourceTableNote({ name: "t", key: "id", columns: [] })).toBeUndefined();
  expect(sourceTableNote(table(all, null as unknown as string))).toMatch(/no primary key/);
  expect(sourceTableNote(table({ insert: true, update: true, delete: false }))).toBe(
    "The data source's user may only add and change rows of this table.",
  );
  expect(sourceTableNote(table({ insert: false, update: true, delete: true }))).toBe(
    "The data source's user may only change and delete rows of this table.",
  );
  expect(sourceTableNote(table({ insert: false, update: false, delete: false }))).toBe(
    "The data source's user may only read this table. Its rows are shown here, not changed.",
  );
});

test("DAT-23, DAT-21: a table with no key is added to, and a table's name with a space is encoded in its address", async () => {
  routes[`GET /api/v1${root}/data-source-tables/erp`] = () => [
    200,
    {
      items: [
        {
          name: "order items",
          key: null,
          columns: [{ name: "what", type: "text", required: false, writable: true }],
        },
      ],
    },
  ];
  routes[`GET /api/v1${root}/source-rows/order%20items/erp`] = () => [
    200,
    { items: [{ what: "pen" }], nextCursor: null },
  ];
  routes[`POST /api/v1${root}/source-rows/order%20items/erp`] = (body) => [201, { items: [body] }];
  show(<SourceView root={root} path="erp" link="/t/t1/workspaces/w1" />);
  await screen.findByText("pen");
  fireEvent.click(screen.getByRole("button", { name: "Add row" }));
  fireEvent.input(await screen.findByLabelText("what"), { target: { value: "ink" } });
  fireEvent.click(screen.getAllByRole("button", { name: "Add row" }).at(-1) as HTMLElement);
  await waitFor(() => expect(calls.some((call) => call.method === "POST")).toBe(true));
});

test("a source's column the database fills in is not asked for when a row is added (P31)", async () => {
  routes[`GET /api/v1${root}/data-source-tables/erp`] = () => [
    200,
    {
      items: [
        {
          name: "customers",
          key: "id",
          columns: [
            { name: "id", type: "integer", required: true, hasDefault: true, writable: true },
            { name: "name", type: "text", required: true, hasDefault: false, writable: true },
          ],
        },
      ],
    },
  ];
  routes[`GET /api/v1${root}/source-rows/customers/erp`] = () => [
    200,
    { items: [{ id: 1, name: "Ada" }], nextCursor: null },
  ];
  routes[`POST /api/v1${root}/source-rows/customers/erp`] = (body) => [201, body];
  show(<SourceView root={root} path="erp" link="/t/t1/workspaces/w1" />);
  await screen.findByText("Ada");
  fireEvent.click(screen.getByRole("button", { name: "Add row" }));
  fireEvent.input(await screen.findByLabelText("name"), { target: { value: "Bo" } });
  fireEvent.click(screen.getAllByRole("button", { name: "Add row" }).at(-1) as HTMLElement);
  await waitFor(() => expect(calls.some((call) => call.method === "POST")).toBe(true));
  expect(screen.queryByText("id needs a value.")).toBeNull();
  expect(calls.find((call) => call.method === "POST")?.body).toEqual({ name: "Bo" });
});

test("a SQL Server source is read only, and says when its copies may not be one moment (#591)", async () => {
  localStorage.clear();
  resetPreferences();
  const note =
    "This database does not allow snapshot reads, so a copy may mix rows changed during it. Ask its administrator to allow them: ALTER DATABASE [ledger] SET ALLOW_SNAPSHOT_ISOLATION ON.";
  routes[`GET /api/v1${root}/data-source-tables/erp`] = () => [
    200,
    {
      note,
      items: [
        {
          name: "visit",
          key: "id",
          writes: { insert: false, update: false, delete: false },
          readOnly: "Volvel reads SQL Server sources and does not write to them.",
          columns: [{ name: "id", type: "integer", required: true, writable: false }],
        },
      ],
    },
  ];
  routes[`GET /api/v1${root}/source-rows/visit/erp`] = () => [
    200,
    { items: [{ id: 41 }], nextCursor: null },
  ];
  show(<SourceView root={root} path="erp" link="/t/t1/workspaces/w1" />);
  await screen.findByText("41");
  expect(
    screen.getByText(
      "Volvel reads SQL Server sources and does not write to them. Its rows are shown here, not changed.",
    ),
  ).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Add row" })).toBeNull();
  // How its copies are read is said with the extracts it is about, not above the rows (#599).
  expect(screen.queryByText(note)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /^Extracts/ }));
  expect(await screen.findByText(note)).toBeTruthy();
});

test("the Data sources screens use the product's words, not the platform (P31)", async () => {
  // A description read in an earlier test is folded behind help: start as a first visit.
  localStorage.clear();
  resetPreferences();
  routes[`GET /api/v1${root}/data-source-tables/erp`] = () => [200, { items: [] }];
  routes[`GET /api/v1${root}/data-source-bindings`] = () => [200, { items: [] }];
  show(<SourceView root={root} path="erp" link="/t/t1/workspaces/w1" />);
  await screen.findByText(/An external database/);
  expect(document.body.textContent).not.toMatch(/the platform/i);
  cleanup();
  show(<Sources root={root} link="/t/t1/workspaces/w1" />);
  await waitFor(() => expect(document.body.textContent).toContain("outside Volvel"));
  expect(document.body.textContent).not.toMatch(/the platform/i);
});

test("a source no online worker of its pool reads says so, in the control plane's words (#588)", async () => {
  const words =
    'No worker of the pool "clinic" reads SQL Server sources. Upgrade the worker to 0.12 or later.';
  routes[`GET /api/v1${root}/data-source-tables/erp`] = () => [200, { items: [] }];
  routes[`GET /api/v1${root}/data-source-bindings`] = () => [200, { items: [] }];
  routes[`GET /api/v1${root}/data-source-reads/erp`] = () => [
    200,
    { bound: true, pool: "clinic", noReader: words, items: [], gone: [], reading: null },
  ];
  show(<SourceView root={root} path="erp" link="/t/t1/workspaces/w1" />);
  expect(await screen.findByText(words)).toBeTruthy();
  expect(screen.getByRole("link", { name: "workers" }).getAttribute("href")).toBe("/t/t1/workers");
  delete routes[`GET /api/v1${root}/data-source-reads/erp`];
});

test("filter text becomes a filter of the column's type", () => {
  expect(toFilter("text", " ada ")).toEqual({ op: "contains", value: "ada" });
  expect(toFilter("text", "!~ ada")).toEqual({ op: "not_contains", value: "ada" });
  expect(() => toFilter("integer", "!~5")).toThrow(/Only text/);
  expect(toFilter("integer", ">= 5")).toEqual({ op: "gte", value: 5 });
  expect(toFilter("boolean", "yes")).toEqual({ op: "eq", value: true });
  expect(toFilter("date", "< 2026-01-01")).toEqual({ op: "lt", value: "2026-01-01" });
  expect(toFilter("number", "empty")).toEqual({ op: "is_null", value: true });
  expect(toFilter("number", "  ")).toBeNull();
  expect(() => toFilter("integer", "many")).toThrow("Enter a number.");
  // An enum is found by its value or by the label its cells show, in any case.
  const statuses = [
    { value: "checked_in", label: "Checked in" },
    { value: "done", label: "Done" },
  ];
  expect(toFilter("enum", "Checked in", statuses)).toEqual({ op: "eq", value: "checked_in" });
  expect(toFilter("enum", "checked_in", statuses)).toEqual({ op: "eq", value: "checked_in" });
  expect(toFilter("enum", "done | checked IN", statuses)).toEqual({
    op: "in",
    value: ["done", "checked_in"],
  });
  expect(toFilter("enum", "!Done", statuses)).toEqual({ op: "ne", value: "done" });
  expect(toFilter("enum", "other", statuses)).toEqual({ op: "eq", value: "other" });
});

test("a row of another table is found by its name or key, and still by its ID (#291)", () => {
  const id = "0f6b6d2e-4a8e-4d0c-9a51-0c5e8f1d2a3b";
  expect(toFilter("reference", "river")).toEqual({ op: "contains", value: "river" });
  expect(toFilter("reference", id)).toEqual({ op: "eq", value: id });
  expect(toFilter("reference", "!riverside")).toEqual({ op: "ne", value: "riverside" });
  expect(toFilter("reference", "!~ side")).toEqual({ op: "not_contains", value: "side" });
  expect(toFilter("reference", "empty")).toEqual({ op: "is_null", value: true });
  expect(toFilter("reference", "north | hill")).toEqual({
    or: [
      { op: "contains", value: "north" },
      { op: "contains", value: "hill" },
    ],
  });
});

test("a data source that does not answer its test says so as a failure", async () => {
  routes[`GET /api/v1${root}/data-source-bindings`] = () => [
    200,
    {
      items: [
        {
          path: "erp",
          description: "The ERP",
          bound: true,
          config: { host: "erp.internal", database: "erp", user: "reader" },
          hasPassword: true,
          health: null,
        },
      ],
    },
  ];
  routes[`POST /api/v1${root}/data-source-checks/erp`] = () => [
    200,
    { ok: false, problem: "connection refused" },
  ];
  show(<Sources root={root} link="/t/t1/workspaces/w1" />);
  fireEvent.click(await screen.findByRole("button", { name: "Test" }));
  const said = await screen.findByText("erp: connection refused");
  expect(said.closest("[role]")?.className).toContain("bg-danger-soft");
});

test("a row's unsaved edits are not dropped by choosing another row without asking", async () => {
  show(<TableView root={root} name="orders" link="/t/t1/workspaces/w1" />);
  fireEvent.click(await screen.findByText("A-1"));
  const field = await screen.findByLabelText("number", { selector: "input[name=number]" });
  fireEvent.input(field, { target: { value: "A-1 changed" } });
  // Another row is asked about first, and Stay keeps the edit.
  fireEvent.click(screen.getByText("A-2"));
  expect(await answer("Stay")).toContain("Your changes to this row are not saved.");
  await waitFor(() => expect(screen.queryByText("Leave without saving?")).toBeNull());
  expect(
    (screen.getByLabelText("number", { selector: "input[name=number]" }) as HTMLInputElement).value,
  ).toBe("A-1 changed");
  // Leave goes on to the other row, with its own values.
  fireEvent.click(screen.getByText("A-2"));
  await answer("Leave");
  await waitFor(() =>
    expect(
      (screen.getByLabelText("number", { selector: "input[name=number]" }) as HTMLInputElement)
        .value,
    ).toBe("A-2"),
  );
  // With nothing typed, another row is chosen at once.
  fireEvent.click(screen.getByText("A-1"));
  await waitFor(() =>
    expect(
      (screen.getByLabelText("number", { selector: "input[name=number]" }) as HTMLInputElement)
        .value,
    ).toBe("A-1"),
  );
  expect(screen.queryByText("Leave without saving?")).toBeNull();
});

test("a table's Definition keeps room for a column's actions in a line, and they wrap rather than run past the card (r-build)", async () => {
  const body = {
    columns: { number: { type: "text" }, total: { type: "number" } },
    policy: { type: "owner", column: "owner_id" },
  };
  routes[`GET /api/v1${root}/tables/orders`] = () => [200, orders("ui")];
  routes[`GET /api/v1${root}/resources/orders`] = () => [
    200,
    { kind: "table", schemaVersion: 1, key: "k1", title: null, body },
  ];
  routes[`GET /api/v1${root}/drafts/orders`] = () => [404, { status: 404, detail: "none" }];
  show(<TableView root={root} name="orders" link="/t/t1/workspaces/w1" />);
  fireEvent.click(await screen.findByRole("button", { name: "Definition" }));
  const describe = (await screen.findAllByRole("button", { name: "Describe" }))[0] as HTMLElement;
  const buttons = describe.parentElement as HTMLElement;
  expect(buttons.className).toContain("flex-wrap");
  const cell = describe.closest("td") as HTMLElement;
  const index = [...(cell.parentElement as HTMLElement).children].indexOf(cell);
  const header = (describe.closest("table") as HTMLElement).querySelectorAll("thead th")[index];
  // Room for the five in a line at 1440; narrower, they wrap inside it.
  expect(header?.className).toContain("w-[42%]");
});

test("a table made in the console is renamed and described where it is edited", async () => {
  const body = {
    description: "What customers bought.",
    columns: { number: { type: "text" }, total: { type: "number" }, owner_id: { type: "uuid" } },
    policy: { type: "owner", column: "owner_id" },
  };
  routes[`GET /api/v1${root}/tables/orders`] = () => [200, orders("ui")];
  routes[`GET /api/v1${root}/resources/orders`] = () => [
    200,
    { kind: "table", schemaVersion: 1, key: "k1", title: null, body },
  ];
  routes[`GET /api/v1${root}/drafts/orders`] = () => [404, { status: 404, detail: "none" }];
  routes[`PUT /api/v1${root}/drafts/orders`] = () => [200, { revision: 1 }];
  show(<TableView root={root} name="orders" link="/t/t1/workspaces/w1" />);
  fireEvent.click(await screen.findByRole("button", { name: "Definition" }));

  fireEvent.click(await screen.findByRole("button", { name: "Describe the table" }));
  await answer("Save", "Orders from the shop.");
  const lastPut = () =>
    calls.filter((call) => call.method === "PUT").at(-1)?.body as
      | { body: { description?: string } }
      | undefined;
  await waitFor(() => expect(lastPut()?.body.description).toBe("Orders from the shop."));

  fireEvent.click(screen.getByRole("button", { name: "Rename table" }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.input(await within(dialog).findByLabelText("Path"), { target: { value: "purchases" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Save as a draft" }));
  await waitFor(() =>
    expect(
      calls
        .filter((call) => call.method === "PUT" && call.url === `/api/v1${root}/drafts/orders`)
        .at(-1)?.body,
    ).toMatchObject({
      kind: "table",
      path: "purchases",
    }),
  );
});

test("a change to a table's definition is taken back and made again, a rename included", async () => {
  const start = {
    columns: { number: { type: "text" }, total: { type: "number" }, owner_id: { type: "uuid" } },
    policy: { type: "owner", column: "owner_id" },
  };
  let stored: Record<string, unknown> = structuredClone(start);
  routes[`GET /api/v1${root}/tables/orders`] = () => [200, orders("ui")];
  routes[`GET /api/v1${root}/resources/orders`] = () => [200, { body: stored }];
  routes[`PUT /api/v1${root}/drafts/orders`] = (sent) => {
    stored = (sent as { body: Record<string, unknown> }).body;
    return [200, {}];
  };
  show(<TableView root={root} name="orders" link="/t/t1/workspaces/w1" />);
  fireEvent.click(await screen.findByRole("button", { name: "Definition" }));
  const undo = () => screen.getByRole("button", { name: /^Undo/ }) as HTMLButtonElement;
  const redo = () => screen.getByRole("button", { name: /^Redo/ }) as HTMLButtonElement;
  expect(undo().disabled).toBe(true);

  fireEvent.click(screen.getAllByRole("button", { name: "Rename" })[1] as HTMLElement);
  await answer("Rename", "amount");
  await waitFor(() => expect(undo().disabled).toBe(false));
  expect(undo().getAttribute("aria-label")).toBe("Undo renaming total to amount");
  expect(Object.keys((stored as typeof start).columns)).toContain("amount");

  fireEvent.click(undo());
  await waitFor(() => expect(Object.keys((stored as typeof start).columns)).toContain("total"));
  // It goes back to the column's old name, and says the one it has now so its data comes along.
  expect((stored as { columns: Record<string, unknown> }).columns.total).toEqual({
    type: "number",
    renamedFrom: "amount",
  });
  expect(undo().disabled).toBe(true);

  fireEvent.click(redo());
  await waitFor(() => expect(Object.keys((stored as typeof start).columns)).toContain("amount"));
});

test("a connected data source is changed from what it is, and the stored password stays", async () => {
  routes[`GET /api/v1${root}/data-source-bindings`] = () => [
    200,
    {
      items: [
        {
          path: "erp",
          description: "The ERP",
          bound: true,
          config: { host: "erp.internal", port: 5433, database: "erp", user: "reader", ssl: true },
          hasPassword: true,
          credentialSetAt: "2026-12-01T09:00:00.000Z",
          credentialSetBy: "maya@fernhill.example",
          health: null,
        },
      ],
    },
  ];
  routes[`PUT /api/v1${root}/data-source-bindings/erp`] = () => [200, {}];
  show(<Sources root={root} link="/t/t1/workspaces/w1" />);
  // What it keeps sealed, named for its sign-in, never shown.
  expect(await screen.findByText("Password stored")).toBeTruthy();
  fireEvent.click(await screen.findByRole("button", { name: "Change" }));
  const dialog = await screen.findByRole("dialog");
  const host = within(dialog).getByLabelText("Host") as HTMLInputElement;
  expect(host.value).toBe("erp.internal");
  expect((within(dialog).getByLabelText("Port") as HTMLInputElement).value).toBe("5433");
  // The stored password is said with who set it, as every stored secret is, and never shown.
  expect(within(dialog).getByText(/by maya@fernhill\.example/)).toBeTruthy();
  expect(within(dialog).getByRole("button", { name: "Replace the password" })).toBeTruthy();
  expect(within(dialog).queryByLabelText("Password")).toBeNull();
  // The same address with no password typed keeps the stored one.
  fireEvent.input(within(dialog).getByLabelText("Schema"), { target: { value: "sales" } });
  fireEvent.submit(dialog.querySelector("form") as HTMLFormElement);
  await waitFor(() =>
    expect(calls.find((call) => call.method === "PUT")?.body).toEqual({
      config: {
        host: "erp.internal",
        port: 5433,
        database: "erp",
        user: "reader",
        schema: "sales",
        ssl: true,
      },
    }),
  );
});

test("a MySQL source is connected with MySQL's fields: no schema, a certificate check, port 3306 (#587)", async () => {
  routes[`GET /api/v1${root}/data-source-bindings`] = () => [
    200,
    {
      items: [
        {
          path: "vetsupply",
          description: "The supplier's stock",
          defined: true,
          bound: false,
          connector: null,
          declaredConnector: "mysql",
          setUpAgain: null,
          config: null,
          hasPassword: false,
          health: null,
        },
      ],
    },
  ];
  routes[`PUT /api/v1${root}/data-source-bindings/vetsupply`] = () => [204, null];
  show(<Sources root={root} link="/t/t1/workspaces/w1" />);
  // The list says which kind it is.
  expect(await screen.findByText("MySQL")).toBeTruthy();
  fireEvent.click(await screen.findByRole("button", { name: "Connect vetsupply" }));
  const dialog = await screen.findByRole("dialog");
  expect(within(dialog).queryByLabelText("Schema")).toBeNull();
  expect(within(dialog).queryByLabelText("Encrypt the connection")).toBeNull();
  expect((within(dialog).getByLabelText("Port") as HTMLInputElement).placeholder).toBe("3306");
  fireEvent.input(within(dialog).getByLabelText("Host"), { target: { value: "db.vet" } });
  fireEvent.input(within(dialog).getByLabelText("Database"), { target: { value: "stock" } });
  fireEvent.input(within(dialog).getByLabelText("User"), { target: { value: "reader" } });
  fireEvent.change(within(dialog).getByLabelText("Check the server's certificate"), {
    target: { value: "encrypt" },
  });
  fireEvent.submit(dialog.querySelector("form") as HTMLFormElement);
  await waitFor(() =>
    expect(calls.find((call) => call.method === "PUT")?.body).toEqual({
      connector: "mysql",
      config: { host: "db.vet", port: 3306, database: "stock", user: "reader", tls: "encrypt" },
    }),
  );
});

test("a source set up for another kind of database than it is now declared as is set up again (#587)", async () => {
  routes[`GET /api/v1${root}/data-source-bindings`] = () => [
    200,
    {
      items: [
        {
          path: "ledger",
          description: "",
          defined: true,
          bound: true,
          connector: "postgres",
          declaredConnector: "sqlserver",
          setUpAgain:
            'The data source "ledger" was set up here for PostgreSQL, and is now declared as a SQL Server database. Set it up again under Data sources: nothing is sent to it until then.',
          config: { host: "ledger.internal", port: 5432, database: "ledger", user: "reader" },
          hasPassword: true,
          health: null,
        },
      ],
    },
  ];
  routes[`PUT /api/v1${root}/data-source-bindings/ledger`] = () => [204, null];
  show(<Sources root={root} link="/t/t1/workspaces/w1" />);
  // Where it points says why it is not used; the list names the kind it is now.
  expect(await screen.findByText(/Set up for PostgreSQL, now declared as SQL Server/)).toBeTruthy();
  expect(screen.getByText("SQL Server")).toBeTruthy();
  fireEvent.click(await screen.findByRole("button", { name: "Set up ledger again" }));
  const dialog = await screen.findByRole("dialog");
  // What carries over does; the port is the new kind's, and the password is asked for again.
  expect((within(dialog).getByLabelText("Host") as HTMLInputElement).value).toBe("ledger.internal");
  expect((within(dialog).getByLabelText("SQL login") as HTMLInputElement).value).toBe("reader");
  expect((within(dialog).getByLabelText("Port") as HTMLInputElement).value).toBe("");
  fireEvent.submit(dialog.querySelector("form") as HTMLFormElement);
  expect((await within(dialog).findByRole("alert")).textContent).toMatch(
    /given for another kind of database/,
  );
  fireEvent.input(within(dialog).getByLabelText("Password"), { target: { value: "s3cret" } });
  fireEvent.submit(dialog.querySelector("form") as HTMLFormElement);
  await waitFor(() =>
    expect(calls.find((call) => call.method === "PUT")?.body).toEqual({
      connector: "sqlserver",
      config: {
        host: "ledger.internal",
        port: 1433,
        database: "ledger",
        signIn: { kind: "sql-login", user: "reader" },
        tls: "verify",
      },
      password: "s3cret",
    }),
  );
});

test("a SQL Server signed in to with Entra ID names its app, and Change keeps its sign-in (decision 0025)", async () => {
  const signIn = {
    kind: "entra-secret",
    tenantId: "72f988bf-86f1-41af-91ab-2d7cd011db47",
    clientId: "0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0",
  };
  routes[`GET /api/v1${root}/data-source-bindings`] = () => [
    200,
    {
      items: [
        {
          path: "ledger",
          description: "",
          defined: true,
          bound: true,
          connector: "sqlserver",
          declaredConnector: "sqlserver",
          config: {
            host: "contoso.database.windows.net",
            port: 1433,
            database: "sales",
            tls: "verify",
            signIn,
          },
          hasPassword: true,
          health: null,
        },
      ],
    },
  ];
  routes[`PUT /api/v1${root}/data-source-bindings/ledger`] = () => [204, null];
  show(<Sources root={root} link="/t/t1/workspaces/w1" />);
  expect(
    await screen.findByText("sales on contoso.database.windows.net, as a Microsoft Entra app"),
  ).toBeTruthy();
  // Its ID on a line of its own: a GUID in the sentence would make the row tall.
  expect(screen.getByText("App 0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0")).toBeTruthy();
  fireEvent.click(await screen.findByRole("button", { name: "Change" }));
  const dialog = await screen.findByRole("dialog");
  // No SQL login to type; its one secret is the app's client secret.
  expect(within(dialog).queryByLabelText("SQL login")).toBeNull();
  expect(within(dialog).getByRole("button", { name: "Replace the client secret" })).toBeTruthy();
  expect(screen.getByText("Client secret stored")).toBeTruthy();
  fireEvent.input(within(dialog).getByLabelText("Database"), { target: { value: "sales2" } });
  fireEvent.submit(dialog.querySelector("form") as HTMLFormElement);
  await waitFor(() =>
    expect(calls.find((call) => call.method === "PUT")?.body).toEqual({
      connector: "sqlserver",
      config: {
        host: "contoso.database.windows.net",
        port: 1433,
        database: "sales2",
        signIn,
        tls: "verify",
      },
    }),
  );
});

/** An unbound SQL Server source, declared here: what #598's Connect tests start from. */
const unboundSqlServer = () => {
  routes[`GET /api/v1${root}/data-source-bindings`] = () => [
    200,
    {
      items: [
        {
          path: "ledger",
          description: "",
          defined: true,
          bound: false,
          connector: null,
          declaredConnector: "sqlserver",
          setUpAgain: null,
          config: null,
          hasPassword: false,
          health: null,
        },
      ],
    },
  ];
  routes[`PUT /api/v1${root}/data-source-bindings/ledger`] = () => [204, null];
};

const GUID_TENANT = "72f988bf-86f1-41af-91ab-2d7cd011db47";
const GUID_APP = "0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0";

test("a SQL Server's Connect asks how it signs in, with each way's own fields, and says it is read-only (#598)", async () => {
  unboundSqlServer();
  show(<Sources root={root} link="/t/t1/workspaces/w1" />);
  fireEvent.click(await screen.findByRole("button", { name: "Connect ledger" }));
  const dialog = await screen.findByRole("dialog");
  // Said before anything is typed, in the words a refused write uses.
  expect(
    within(dialog).getByText(/Volvel reads SQL Server sources and does not write to them\./),
  ).toBeTruthy();
  const signIn = within(dialog).getByLabelText("Sign in with") as HTMLSelectElement;
  // The worker's Azure identity only while only workers reach it (decision 0024, 0025).
  const offered = () =>
    [...(within(dialog).getByLabelText("Sign in with") as HTMLSelectElement).options].map(
      (one) => one.value,
    );
  expect(offered()).toEqual(["sql-login", "entra-secret", "entra-certificate"]);
  expect(within(dialog).getByLabelText("SQL login")).toBeTruthy();
  expect(within(dialog).getByLabelText("Password")).toBeTruthy();
  fireEvent.change(signIn, { target: { value: "entra-secret" } });
  // The choice keeps the focus where it is: the field is the same element.
  expect(within(dialog).getByLabelText("Sign in with")).toBe(signIn);
  expect(within(dialog).queryByLabelText("SQL login")).toBeNull();
  expect(within(dialog).queryByLabelText("Password")).toBeNull();
  expect(within(dialog).getByLabelText("Directory (tenant) ID")).toBeTruthy();
  expect(within(dialog).getByLabelText("Application (client) ID")).toBeTruthy();
  expect(within(dialog).getByLabelText("Client secret")).toBeTruthy();
  fireEvent.change(signIn, { target: { value: "entra-certificate" } });
  expect(within(dialog).queryByLabelText("Client secret")).toBeNull();
  expect(within(dialog).getByLabelText("Certificate")).toBeTruthy();
  fireEvent.change(within(dialog).getByLabelText("Reached by"), { target: { value: "workers" } });
  expect(offered()).toContain("azure-identity");
  fireEvent.change(within(dialog).getByLabelText("Sign in with"), {
    target: { value: "azure-identity" },
  });
  expect(within(dialog).queryByLabelText("Directory (tenant) ID")).toBeNull();
  expect(within(dialog).queryByLabelText("Certificate")).toBeNull();
  expect(within(dialog).getByLabelText("Identity's client ID")).toBeTruthy();
  fireEvent.input(within(dialog).getByLabelText("Host"), { target: { value: "sql.internal" } });
  fireEvent.input(within(dialog).getByLabelText("Database"), { target: { value: "sales" } });
  fireEvent.submit(dialog.querySelector("form") as HTMLFormElement);
  await waitFor(() =>
    expect(calls.find((call) => call.method === "PUT")?.body).toEqual({
      connector: "sqlserver",
      config: {
        host: "sql.internal",
        port: 1433,
        database: "sales",
        signIn: { kind: "azure-identity" },
        tls: "verify",
      },
      reach: "workers",
    }),
  );
});

test("an Entra service principal's IDs are checked at their fields, and its client secret is asked for (#598)", async () => {
  unboundSqlServer();
  show(<Sources root={root} link="/t/t1/workspaces/w1" />);
  fireEvent.click(await screen.findByRole("button", { name: "Connect ledger" }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.change(within(dialog).getByLabelText("Sign in with"), {
    target: { value: "entra-secret" },
  });
  fireEvent.input(within(dialog).getByLabelText("Host"), {
    target: { value: "contoso.database.windows.net" },
  });
  fireEvent.input(within(dialog).getByLabelText("Database"), { target: { value: "sales" } });
  fireEvent.input(within(dialog).getByLabelText("Directory (tenant) ID"), {
    target: { value: "contoso" },
  });
  fireEvent.input(within(dialog).getByLabelText("Application (client) ID"), {
    target: { value: "my-app" },
  });
  fireEvent.submit(dialog.querySelector("form") as HTMLFormElement);
  // No secret yet: asked for at its field, and nothing is sent.
  expect(await within(dialog).findByText(/Type one of the app's client secrets/)).toBeTruthy();
  fireEvent.input(within(dialog).getByLabelText("Client secret"), { target: { value: "s3cret" } });
  fireEvent.submit(dialog.querySelector("form") as HTMLFormElement);
  expect(
    await within(dialog).findByText(/Not a GUID\. Copy the Application \(client\) ID/),
  ).toBeTruthy();
  expect(within(dialog).getByText(/Not a GUID or a domain\./)).toBeTruthy();
  expect(calls.find((call) => call.method === "PUT")).toBeUndefined();
  // What was typed stays (POLISH-012).
  expect((within(dialog).getByLabelText("Host") as HTMLInputElement).value).toBe(
    "contoso.database.windows.net",
  );
  fireEvent.input(within(dialog).getByLabelText("Directory (tenant) ID"), {
    target: { value: "contoso.onmicrosoft.com" },
  });
  fireEvent.input(within(dialog).getByLabelText("Application (client) ID"), {
    target: { value: GUID_APP },
  });
  fireEvent.submit(dialog.querySelector("form") as HTMLFormElement);
  await waitFor(() =>
    expect(calls.find((call) => call.method === "PUT")?.body).toEqual({
      connector: "sqlserver",
      config: {
        host: "contoso.database.windows.net",
        port: 1433,
        database: "sales",
        signIn: { kind: "entra-secret", tenantId: "contoso.onmicrosoft.com", clientId: GUID_APP },
        tls: "verify",
      },
      password: "s3cret",
    }),
  );
});

test("a SQL Server's certificate is read from its file, line breaks kept, and sent as its secret (#598)", async () => {
  unboundSqlServer();
  show(<Sources root={root} link="/t/t1/workspaces/w1" />);
  fireEvent.click(await screen.findByRole("button", { name: "Connect ledger" }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.change(within(dialog).getByLabelText("Sign in with"), {
    target: { value: "entra-certificate" },
  });
  fireEvent.input(within(dialog).getByLabelText("Host"), { target: { value: "sql.example" } });
  fireEvent.input(within(dialog).getByLabelText("Database"), { target: { value: "sales" } });
  fireEvent.input(within(dialog).getByLabelText("Directory (tenant) ID"), {
    target: { value: GUID_TENANT },
  });
  fireEvent.input(within(dialog).getByLabelText("Application (client) ID"), {
    target: { value: GUID_APP },
  });
  const pem =
    "-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n-----BEGIN PRIVATE KEY-----\nMIIE\n-----END PRIVATE KEY-----\n";
  fireEvent.change(within(dialog).getByLabelText("Certificate"), {
    target: { files: [new File([pem], "app.pem", { type: "application/x-pem-file" })] },
  });
  expect(await within(dialog).findByText(/app\.pem is read/)).toBeTruthy();
  fireEvent.submit(dialog.querySelector("form") as HTMLFormElement);
  await waitFor(() =>
    expect(calls.find((call) => call.method === "PUT")?.body).toEqual({
      connector: "sqlserver",
      config: {
        host: "sql.example",
        port: 1433,
        database: "sales",
        signIn: { kind: "entra-certificate", tenantId: GUID_TENANT, clientId: GUID_APP },
        tls: "verify",
      },
      password: pem,
    }),
  );
});

test("a change of how a SQL Server signs in says, before it is saved, that the stored password goes (#598)", async () => {
  routes[`GET /api/v1${root}/data-source-bindings`] = () => [
    200,
    {
      items: [
        {
          path: "ledger",
          description: "",
          defined: true,
          bound: true,
          connector: "sqlserver",
          declaredConnector: "sqlserver",
          config: {
            host: "sql.internal",
            port: 1433,
            database: "sales",
            tls: "verify",
            signIn: { kind: "sql-login", user: "reader" },
          },
          hasPassword: true,
          health: null,
        },
      ],
    },
  ];
  routes[`PUT /api/v1${root}/data-source-bindings/ledger`] = () => [204, null];
  show(<Sources root={root} link="/t/t1/workspaces/w1" />);
  fireEvent.click(await screen.findByRole("button", { name: "Change" }));
  const dialog = await screen.findByRole("dialog");
  expect(within(dialog).queryByText(/will not be sent there/)).toBeNull();
  fireEvent.change(within(dialog).getByLabelText("Check the server's certificate"), {
    target: { value: "encrypt" },
  });
  expect(
    within(dialog).getByText(
      "The certificate check changed, so the stored password will not be sent there. Type the password again.",
    ),
  ).toBeTruthy();
  fireEvent.change(within(dialog).getByLabelText("Check the server's certificate"), {
    target: { value: "verify" },
  });
  fireEvent.change(within(dialog).getByLabelText("Sign in with"), {
    target: { value: "entra-secret" },
  });
  expect(
    within(dialog).getByText(
      "How it signs in changed, so the stored password will not be sent there. Type the client secret.",
    ),
  ).toBeTruthy();
  // A password is removed only from a way of signing in that takes one.
  expect(within(dialog).queryByLabelText("Remove the stored password")).toBeNull();
});
test("a data source's stored password is removed from its Change form: password null (DAT-MP5)", async () => {
  routes[`GET /api/v1${root}/data-source-bindings`] = () => [
    200,
    {
      items: [
        {
          path: "erp",
          description: "The ERP",
          bound: true,
          config: { host: "erp.internal", port: 5433, database: "erp", user: "reader", ssl: true },
          hasPassword: true,
          health: null,
        },
      ],
    },
  ];
  routes[`PUT /api/v1${root}/data-source-bindings/erp`] = () => [200, {}];
  show(<Sources root={root} link="/t/t1/workspaces/w1" />);
  fireEvent.click(await screen.findByRole("button", { name: "Change" }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.click(within(dialog).getByLabelText("Remove the stored password"));
  fireEvent.submit(dialog.querySelector("form") as HTMLFormElement);
  await waitFor(() =>
    expect(
      ((calls.find((call) => call.method === "PUT")?.body ?? {}) as { password?: null }).password,
    ).toBe(null),
  );
});

test("WLK-07: another host asks for the password again instead of dropping it in silence", async () => {
  routes[`GET /api/v1${root}/data-source-bindings`] = () => [
    200,
    {
      items: [
        {
          path: "erp",
          description: "The ERP",
          bound: true,
          config: { host: "erp.internal", port: 5433, database: "erp", user: "reader", ssl: true },
          hasPassword: true,
          health: null,
        },
      ],
    },
  ];
  routes[`PUT /api/v1${root}/data-source-bindings/erp`] = () => [200, {}];
  show(<Sources root={root} link="/t/t1/workspaces/w1" />);
  fireEvent.click(await screen.findByRole("button", { name: "Change" }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.input(within(dialog).getByLabelText("Host"), { target: { value: "erp2.internal" } });
  fireEvent.submit(dialog.querySelector("form") as HTMLFormElement);
  expect((await within(dialog).findByRole("alert")).textContent).toMatch(/Type the password again/);
  expect(calls.find((call) => call.method === "PUT")).toBeUndefined();
  fireEvent.input(within(dialog).getByLabelText("Password"), { target: { value: "s3cret" } });
  fireEvent.submit(dialog.querySelector("form") as HTMLFormElement);
  await waitFor(() =>
    expect(
      ((calls.find((call) => call.method === "PUT")?.body ?? {}) as { password?: string }).password,
    ).toBe("s3cret"),
  );
});

/** An orders table with a reference to customers and a file, and its first row open in the inspector. */
function openOrderWithCustomerAndFile(
  row: Record<string, unknown>,
  customers: object = { display: "name" },
) {
  const table = orders("ui");
  const extra = (name: string, type: string, references: string | null) => ({
    name,
    type,
    required: false,
    unique: false,
    default: null,
    references,
    status: "active",
    held: null,
  });
  (table.columns as unknown[]).push(
    extra("customer", "reference", "customers"),
    extra("attachment", "file", null),
  );
  routes[`GET /api/v1${root}/tables/orders`] = () => [200, table];
  routes[`GET /api/v1${root}/tables/customers`] = () => [200, customers];
  routes[`GET /api/v1${root}/rows/orders`] = () => [
    200,
    { items: [{ ...rows[0], customer: null, attachment: null, ...row }], nextCursor: null },
  ];
  history.replaceState(history.state, "", "?row=r1");
  show(<TableView root={root} name="orders" link="/t/t1/workspaces/w1" />);
}

test("a reference is found by typing: the server is asked for the rows whose name has what was typed", async () => {
  const everyone = Array.from({ length: 50 }, (_, n) => ({ id: `c${n}`, name: `Customer ${n}` }));
  routes[`GET /api/v1${root}/rows/customers`] = (_body, url) => {
    const filter = url.searchParams.get("filter");
    return filter
      ? [200, { items: [{ id: "c900", name: "Zelda Corp" }], nextCursor: null }]
      : [200, { items: everyone, nextCursor: "NTA" }];
  };
  openOrderWithCustomerAndFile({});
  const box = await screen.findByRole("combobox");
  // The first 50 are asked for, and there are more.
  await screen.findByText(/Type to find more/);
  const first = calls.find((call) => call.url.includes("/rows/customers"));
  expect(new URL(first?.url ?? "", "http://x").searchParams.get("limit")).toBe("50");

  fireEvent.click(box);
  fireEvent.keyDown(box, { key: "ArrowDown" });
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "Zel" } });
  await waitFor(() => {
    const found = calls.filter(
      (call) => call.url.includes("/rows/customers") && call.url.includes("filter="),
    );
    expect(found.length).toBeGreaterThan(0);
    const sent = new URL(found.at(-1)?.url ?? "", "http://x").searchParams;
    expect(JSON.parse(sent.get("filter") ?? "null")).toEqual({
      column: "name",
      op: "contains",
      value: "Zel",
    });
  });
  fireEvent.click(await screen.findByRole("option", { name: "Zelda Corp" }));
  fireEvent.click(await screen.findByRole("button", { name: "Save row" }));
  await waitFor(() => expect(patched()[0]).toEqual({ customer: "c900" }));
});

test("a row's reference past the first 50 shows by name, and one hidden by row rules in words (#300)", async () => {
  const everyone = Array.from({ length: 50 }, (_, n) => ({ id: `c${n}`, name: `Customer ${n}` }));
  routes[`GET /api/v1${root}/rows/customers`] = () => [200, { items: everyone, nextCursor: "NTA" }];
  routes[`GET /api/v1${root}/row/c77/customers`] = () => [200, { id: "c77", name: "Late Corp" }];
  routes[`GET /api/v1${root}/row/c88/customers`] = () => [
    404,
    { status: 404, detail: "Not found" },
  ];
  openOrderWithCustomerAndFile({ customer: "c77" });
  const box = (await screen.findByRole("combobox")) as HTMLInputElement;
  await waitFor(() => expect(box.value).toBe("Late Corp"));
  cleanup();
  openOrderWithCustomerAndFile({ customer: "c88" });
  const hidden = (await screen.findByRole("combobox")) as HTMLInputElement;
  await waitFor(() => expect(hidden.value).toBe("A row you can't see"));
});

test("a file in the inspector is replaced and removed after asking, and the old one is said to stay in history", async () => {
  routes[`POST /api/v1${root}/files`] = () => [201, { id: "f2", name: "new.txt" }];
  routes[`POST /api/v1${root}/row-changes/r1/orders`] = (body) => [
    200,
    { ...rows[0], ...valuesOf(body) },
  ];
  openOrderWithCustomerAndFile({ attachment: "f1" });
  const input = (await screen.findByLabelText("New file for attachment")) as HTMLInputElement;
  const file = new File(["hello"], "new.txt", { type: "text/plain" });
  fireEvent.change(input, { target: { files: [file] } });
  const said = await answer("Replace");
  expect(said).toMatch(/old file stays in this row's history/);
  await waitFor(() => {
    expect(
      calls.some((call) => call.method === "POST" && call.url.includes("/files?name=new.txt")),
    ).toBe(true);
    expect(patched()[0]).toEqual({ attachment: "f2" });
  });

  fireEvent.click(await screen.findByRole("button", { name: "Remove" }));
  expect(await answer("Remove")).toMatch(/old file stays in this row's history/);
  await waitFor(() =>
    expect(patched().at(-1)).toEqual({
      attachment: null,
    }),
  );
});

test("a removal that is not confirmed changes nothing", async () => {
  openOrderWithCustomerAndFile({ attachment: "f1" });
  fireEvent.click(await screen.findByRole("button", { name: "Remove" }));
  await answer("Cancel");
  await waitFor(() => expect(screen.queryByText(/Remove the file from/)).toBeNull());
  expect(patched().length > 0).toBe(false);
});

test("TAB-10: rows checked on one page are not checked, or deleted, on another", async () => {
  show(<TableView root={root} name="orders" link="/t/t1/workspaces/w1" />);
  fireEvent.click(await screen.findByLabelText("Select row r1"));
  expect(screen.getByRole("toolbar", { name: "What to do with the selected rows" })).toBeTruthy();
  // Some rows checked: the heading's box is mixed (#752).
  const some = screen.getByLabelText("Select every row on this page") as HTMLInputElement;
  expect(some.indeterminate).toBe(true);
  expect(some.getAttribute("aria-checked")).toBe("mixed");
  fireEvent.click(screen.getByRole("button", { name: "Next" }));
  await waitFor(() => expect(lastRows().get("cursor")).toBe("NTA"));
  await waitFor(() =>
    expect(screen.queryByRole("toolbar", { name: "What to do with the selected rows" })).toBeNull(),
  );
  // The heading's box follows the rows that are shown.
  const all = screen.getByLabelText("Select every row on this page") as HTMLInputElement;
  expect(all.checked).toBe(false);
  fireEvent.click(all);
  expect((screen.getByLabelText("Select every row on this page") as HTMLInputElement).checked).toBe(
    true,
  );
  // Another filter leaves none of them checked either.
  fireEvent.change(screen.getByLabelText("Filter by number"), { target: { value: "A-1" } });
  await waitFor(() => expect(lastRows().get("filter")).toBeTruthy());
  await waitFor(() =>
    expect(screen.queryByRole("toolbar", { name: "What to do with the selected rows" })).toBeNull(),
  );
});

test("TAB-06: a column is not renamed, added or brought back over one that has the name", async () => {
  const body = {
    columns: {
      number: { type: "text" },
      total: { type: "number" },
      notes: { type: "text" },
    },
  };
  routes[`GET /api/v1${root}/tables/orders`] = () => [200, orders("ui")];
  routes[`GET /api/v1${root}/resources/orders`] = () => [200, { body, version: 3 }];
  routes[`PUT /api/v1${root}/drafts/orders`] = () => [200, { version: 4 }];
  show(<TableView root={root} name="orders" link="/t/t1/workspaces/w1" />);
  fireEvent.click(await screen.findByRole("button", { name: "Definition" }));
  const puts = () => calls.filter((call) => call.method === "PUT");

  // Rename: said on the field, and nothing is sent.
  fireEvent.click(screen.getAllByRole("button", { name: "Rename" })[1] as HTMLElement);
  await answer("Rename", "number");
  expect(await screen.findByText(/already a column called "number"/)).toBeTruthy();
  expect(puts()).toHaveLength(0);
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

  // Bring back: a live column has the name of the retired one.
  fireEvent.click(await screen.findByRole("button", { name: "Restore" }));
  expect(await screen.findByText(/already a column called "notes"/)).toBeTruthy();
  expect(puts()).toHaveLength(0);
});

test("TAB-12: a save names the draft it read, and an undo after someone else's save is refused", async () => {
  const deployed = {
    columns: { number: { type: "text" }, total: { type: "number" }, owner_id: { type: "uuid" } },
  };
  let draft: { body: Record<string, unknown>; revision: number } | undefined;
  routes[`GET /api/v1${root}/tables/orders`] = () => [200, orders("ui")];
  routes[`GET /api/v1${root}/resources/orders`] = () => [200, { body: deployed }];
  routes[`GET /api/v1${root}/drafts`] = () => [
    200,
    {
      items: draft
        ? [
            {
              path: "orders",
              kind: "table",
              deleted: false,
              revision: draft.revision,
              change: "update",
            },
          ]
        : [],
    },
  ];
  routes[`GET /api/v1${root}/drafts/orders`] = () =>
    draft
      ? [
          200,
          {
            path: "orders",
            kind: "table",
            schemaVersion: 1,
            deleted: false,
            change: "update",
            ...draft,
          },
        ]
      : [404, { status: 404, detail: "No draft" }];
  routes[`PUT /api/v1${root}/drafts/orders`] = (sent) => {
    const asked = sent as { body: Record<string, unknown>; revision?: number };
    if (asked.revision !== draft?.revision)
      return [
        409,
        {
          status: 409,
          code: "draft_changed",
          detail:
            "Someone else saved this draft after you opened it. Reload it, then make your change again.",
        },
      ];
    draft = { body: asked.body, revision: (draft?.revision ?? 0) + 1 };
    return [200, { path: "orders", kind: "table", ...draft }];
  };
  show(<TableView root={root} name="orders" link="/t/t1/workspaces/w1" />);
  fireEvent.click(await screen.findByRole("button", { name: "Definition" }));
  fireEvent.click(screen.getAllByRole("button", { name: "Rename" })[1] as HTMLElement);
  await answer("Rename", "amount");
  await waitFor(() =>
    expect(screen.getByRole("button", { name: /^Undo/ }).hasAttribute("disabled")).toBe(false),
  );
  // The first draft over what is deployed names no revision; the live table is not written.
  const puts = calls.filter((call) => call.method === "PUT");
  expect(puts[0]?.url).toBe(`/api/v1${root}/drafts/orders`);
  expect(puts[0]?.body).not.toHaveProperty("revision");
  expect(calls.some((call) => call.method === "PUT" && call.url.includes("/resources/"))).toBe(
    false,
  );
  // Someone else saves the draft in between.
  draft = { body: { ...(draft?.body ?? {}), description: "Theirs" }, revision: 2 };
  fireEvent.click(screen.getByRole("button", { name: /^Undo/ }));
  // The page is read again, so it already shows their change: it is not told to reload.
  expect(await screen.findByText(/Someone else changed orders after you opened it/)).toBeTruthy();
  expect(screen.queryByText(/Reload it/)).toBeNull();
  expect(Object.keys((draft?.body.columns ?? {}) as object)).toContain("amount");
  expect(draft?.body.description).toBe("Theirs");
  await waitFor(() =>
    expect(screen.getByRole("button", { name: /^Undo/ }).hasAttribute("disabled")).toBe(true),
  );
});

test("TAB-11: undoing a renamed choice puts the old spelling back on the rows that hold the new one", () => {
  const before = { columns: { status: { type: "enum", values: ["open", "closed"] } } };
  const now = {
    columns: {
      status: { type: "enum", values: [{ value: "todo", renamedFrom: "open" }, "closed"] },
    },
  };
  expect(bodyToRestore(before, now).columns.status?.values).toEqual([
    { value: "open", renamedFrom: "todo" },
    "closed",
  ]);
});

test("TAB-05: Create table asks for a new table, so a name in use is refused and not replaced", async () => {
  routes[`GET /api/v1${root}/tables`] = () => [200, { items: [] }];
  routes[`PUT /api/v1${root}/drafts/codes`] = () => [
    409,
    { status: 409, code: "path_taken", detail: 'Something is already at "codes".' },
  ];
  show(<Tables root={root} link="/t/t1/workspaces/w1" />);
  fireEvent.click(
    (await screen.findAllByRole("button", { name: "Create table" }))[0] as HTMLElement,
  );
  const dialog = await screen.findByRole("dialog");
  fireEvent.input(within(dialog).getByLabelText("Name"), { target: { value: "codes" } });
  fireEvent.input(within(dialog).getByLabelText("First column"), { target: { value: "title" } });
  fireEvent.submit(dialog.querySelector("form") as HTMLFormElement);
  expect(await screen.findByText(/already at "codes"/)).toBeTruthy();
  expect(calls.find((call) => call.method === "PUT")?.body).toMatchObject({ create: true });
});

test("D41: a new data source starts with the connection encrypted", async () => {
  routes[`GET /api/v1${root}/data-source-bindings`] = () => [
    200,
    { items: [{ path: "erp", description: "", bound: false, config: null, hasPassword: false }] },
  ];
  show(<Sources root={root} link="/t/t1/workspaces/w1" />);
  fireEvent.click(await screen.findByRole("button", { name: "Connect database" }));
  const dialog = await screen.findByRole("dialog");
  expect((within(dialog).getByLabelText("Encrypt the connection") as HTMLSelectElement).value).toBe(
    "yes",
  );
});
const settle = (ms: number) => new Promise((done) => setTimeout(done, ms));

test("TAB-13: a saved view's filter stays, in the address and in the boxes, past the pause after it is chosen", async () => {
  show(<TableView root={root} name="orders" link="/t/t1/workspaces/w1" />);
  await screen.findByText("A-1");
  // A view is applied: the address is changed from outside the boxes.
  navigate(
    `/t/t1/workspaces/w1/tables/orders?filter=${encodeURIComponent(JSON.stringify({ number: "A-" }))}`,
  );
  await waitFor(() =>
    expect(JSON.parse(lastRows().get("filter") ?? "null")).toEqual({
      and: [{ column: "number", op: "contains", value: "A-" }],
    }),
  );
  // Longer than the pause a typed box waits: the old, empty boxes must not write themselves back.
  await settle(700);
  expect(new URLSearchParams(location.search).get("filter")).toBe('{"number":"A-"}');
  expect((screen.getByLabelText("Filter by number") as HTMLInputElement).value).toBe("A-");
  expect(JSON.parse(lastRows().get("filter") ?? "null")).toMatchObject({
    and: [{ column: "number" }],
  });
});

test("TAB-20: a filter that cannot be read asks for nothing and exports nothing, and its message goes with its text", async () => {
  show(<TableView root={root} name="orders" link="/t/t1/workspaces/w1" />);
  await screen.findByText("A-1");
  fireEvent.change(screen.getByLabelText("Filter by total"), { target: { value: "abc" } });
  expect((await screen.findByRole("alert")).textContent).toBe("total: Enter a number.");
  expect(screen.getByLabelText("Filter by total").getAttribute("aria-invalid")).toBe("true");
  const asks = calls.filter((call) => call.url.includes("/rows/orders")).length;
  await settle(500);
  // No rows are shown as though they were filtered, no request is made, and CSV is off.
  expect(calls.filter((call) => call.url.includes("/rows/orders")).length).toBe(asks);
  expect(screen.queryByText("A-1")).toBeNull();
  const csv = screen.getByRole("button", { name: /CSV/ });
  expect(csv.hasAttribute("disabled")).toBe(true);
  expect(screen.queryByRole("link", { name: /CSV/ })).toBeNull();
  // Put right, the message goes and the rows come back filtered.
  fireEvent.change(screen.getByLabelText("Filter by total"), { target: { value: "5" } });
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  await waitFor(() =>
    expect(JSON.parse(lastRows().get("filter") ?? "null")).toEqual({
      and: [{ column: "total", op: "eq", value: 5 }],
    }),
  );
  expect(screen.getByRole("link", { name: /CSV/ })).toBeTruthy();
});

test("TAB-18: Create table sends the values of a list it makes, and says why when it is refused", async () => {
  routes[`GET /api/v1${root}/tables`] = () => [200, { items: [] }];
  routes[`PUT /api/v1${root}/drafts/states`] = () => [
    400,
    {
      status: 400,
      detail: "The table's definition is not valid.",
      errors: [{ path: "/body/columns/state/values", message: "needs at least one value" }],
    },
  ];
  show(<Tables root={root} link="/t/t1/workspaces/w1" />);
  fireEvent.click(
    (await screen.findAllByRole("button", { name: "Create table" }))[0] as HTMLElement,
  );
  const dialog = await screen.findByRole("dialog");
  fireEvent.input(within(dialog).getByLabelText("Name"), { target: { value: "states" } });
  fireEvent.input(within(dialog).getByLabelText("First column"), { target: { value: "state" } });
  fireEvent.change(within(dialog).getByLabelText("It holds"), { target: { value: "enum" } });
  const values = await within(dialog).findByLabelText("Values");
  fireEvent.input(values, { target: { value: "new, paid" } });
  fireEvent.submit(dialog.querySelector("form") as HTMLFormElement);
  expect(await within(dialog).findByText(/needs at least one value/)).toBeTruthy();
  expect(calls.find((call) => call.method === "PUT")?.body).toMatchObject({
    body: { columns: { state: { type: "enum", values: ["new", "paid"] } } },
  });
});

test("TAB-19: a column is moved or retired everywhere the definition names it", () => {
  const body = () => ({
    columns: { a: { type: "text" }, b: { type: "text" }, who: { type: "uuid" } },
    display: "a",
    indexes: [["a"], ["a", "b"], ["b"]],
    policy: {
      type: "rules",
      rules: [{ allow: "read", when: { column: "who", is: "principal" } }],
    },
  });
  const renamed = body();
  moveColumn(renamed as never, "a", "z");
  expect(Object.keys(renamed.columns)).toEqual(["b", "who", "z"]);
  expect((renamed.columns as Record<string, object>).z).toMatchObject({ renamedFrom: "a" });
  expect(renamed.display).toBe("z");
  expect(renamed.indexes).toEqual([["z"], ["z", "b"], ["b"]]);
  const retired = body();
  moveColumn(retired as never, "a");
  expect(retired.display).toBeUndefined();
  expect(retired.indexes).toEqual([["b"], ["b"]]);
  expect(Object.keys(retired.columns)).toEqual(["b", "who"]);
  // A rule that needs the column names itself.
  expect(() => moveColumn(body() as never, "who")).toThrow(/rule 1 of who sees rows/);
  const followed = body();
  moveColumn(followed as never, "who", "owner");
  expect(followed.policy.rules[0]?.when).toMatchObject({ column: "owner" });
});

test("TAB-21: a row picker searches by what the display column is, and a failed search keeps the picker", () => {
  expect(pickerFilter("name", "text", "ab")).toEqual({
    column: "name",
    op: "contains",
    value: "ab",
  });
  expect(pickerFilter("code", "integer", "12")).toEqual({ column: "code", op: "eq", value: 12 });
  expect(pickerFilter("code", "integer", "x")).toBeNull();
  expect(pickerFilter("meta", "json", "x")).toBeNull();
  expect(pickerFilter(undefined, "text", "x")).toBeNull();
  expect(pickerFilter("name", "text", "  ")).toBeNull();
});

test("TAB-21: typing in the picker of a column named by a number keeps the picker", async () => {
  routes[`GET /api/v1${root}/rows/customers`] = (_body, url) =>
    url.searchParams.get("filter")?.includes('"contains"')
      ? [400, { status: 400, detail: "contains works on text columns" }]
      : [200, { items: [{ id: "c1", code: 7 }], nextCursor: "NTA" }];
  openOrderWithCustomerAndFile(
    {},
    { display: "code", columns: [{ name: "code", type: "integer", status: "active" }] },
  );
  const box = await screen.findByRole("combobox");
  await screen.findByText(/Type to find more/);
  fireEvent.click(box);
  fireEvent.keyDown(box, { key: "ArrowDown" });
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "12" } });
  await settle(600);
  const filters = calls
    .filter((call) => call.url.includes("/rows/customers"))
    .map((call) => new URL(call.url, "http://x").searchParams.get("filter"));
  expect(filters.some((one) => one?.includes('"contains"'))).toBe(false);
  expect(filters).toContain(JSON.stringify({ column: "code", op: "eq", value: 12 }));
  // Still a picker, not a box for the row's ID.
  expect(screen.queryByText(/The ID of a row/)).toBeNull();
  expect(screen.getByRole("combobox")).toBeTruthy();
});

test("TAB-38: saved views belong to the table, not to how its name is spelled", () => {
  const at = (name: string) => `/tenants/t1/workspaces/w1/rows/${name}`;
  expect(viewsOf(at("crm/orders"), "0192aaaa-bbbb-7ccc-8ddd-111111111111")?.list).not.toBe(
    viewsOf(at("crm-orders"), "0192aaaa-bbbb-7ccc-8ddd-222222222222")?.list,
  );
  // Renamed, the table keeps its views.
  expect(viewsOf(at("old"), "0192aaaa-bbbb-7ccc-8ddd-111111111111")?.list).toBe(
    viewsOf(at("new"), "0192aaaa-bbbb-7ccc-8ddd-111111111111")?.list,
  );
  expect(viewsOf(at("x"), "0192aaaa-bbbb-7ccc-8ddd-111111111111")?.list).toMatch(
    /^[a-z][a-z0-9-]{0,39}$/,
  );
});

test("TAB-28: a time is shown, typed and read in the reader's zone, with UTC on hover, and one that does not exist is refused", async () => {
  expect(parseValue("timestamp", "2026-06-01T12:00:00Z")).toBe("2026-06-01T12:00:00.000Z");
  expect(parseValue("timestamp", "2026-06-01 09:00")).toBe(
    new Date(2026, 5, 1, 9, 0).toISOString(),
  );
  expect(parseValue("timestamp", "2026-06-01T09:00")).toBe(
    new Date(2026, 5, 1, 9, 0).toISOString(),
  );
  expect(() => parseValue("timestamp", "2026-02-31 10:00")).toThrow(/exists/);
  expect(() => parseValue("timestamp", "1")).toThrow(/exists/);
  expect(() => parseValue("date", "2026-02-31")).toThrow(/exists/);
  expect(parseValue("date", "2026-02-28")).toBe("2026-02-28");
  show(<TableView root={root} name="orders" link="/t/t1/workspaces/w1" />);
  await screen.findByText("A-1");
  expect(await screen.findAllByTitle("2026-11-01T10:00:00.000Z (UTC)")).not.toHaveLength(0);
});

test("a data source's row says which scripts use it (REL-MP7)", async () => {
  routes[`GET /api/v1${root}/data-source-bindings`] = () => [
    200,
    {
      items: [
        {
          path: "erp",
          description: "",
          bound: true,
          config: { host: "erp.internal", port: 5433, database: "erp", user: "reader", ssl: true },
          hasPassword: true,
          health: null,
        },
      ],
    },
  ];
  routes[`GET /api/v1${root}/references`] = () => [
    200,
    {
      items: [
        {
          target: { kind: "data_source", name: "erp" },
          by: { kind: "script", path: "orders/sync" },
          how: "reads and writes it",
        },
      ],
    },
  ];
  show(<Sources root={root} link="/t/t1/workspaces/w1" />);
  expect(await screen.findByRole("link", { name: "orders/sync" })).toBeTruthy();
});

const bound = {
  path: "erp",
  description: "The ERP",
  bound: true,
  config: { host: "erp.internal", port: 5433, database: "erp", user: "reader", ssl: true },
  hasPassword: true,
  health: null,
};

test("cfg2: the page of a data source has Test, Change and Unbind, as its list row has", async () => {
  routes[`GET /api/v1${root}/data-source-tables/erp`] = () => [
    200,
    { items: [{ name: "customers", key: "id", columns: [{ name: "id", type: "integer" }] }] },
  ];
  routes[`GET /api/v1${root}/source-rows/customers/erp`] = () => [
    200,
    { items: [], nextCursor: null },
  ];
  routes[`GET /api/v1${root}/data-source-bindings`] = () => [200, { items: [bound] }];
  routes[`DELETE /api/v1${root}/data-source-bindings/erp`] = () => [204, null];
  show(<SourceView root={root} path="erp" link="/t/t1/workspaces/w1" />);
  expect(await screen.findByRole("button", { name: "Test" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Change" }));
  const dialog = await screen.findByRole("dialog");
  expect((within(dialog).getByLabelText("Host") as HTMLInputElement).value).toBe("erp.internal");
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  fireEvent.click(screen.getByRole("button", { name: "Remove from here" }));
  await answer("Remove from here");
  await waitFor(() => expect(calls.some((call) => call.method === "DELETE")).toBe(true));
});

test("WLK-09d: the buttons of a source's row wrap on a phone instead of widening the page", async () => {
  routes[`GET /api/v1${root}/data-source-bindings`] = () => [200, { items: [bound] }];
  show(<Sources root={root} link="/t/t1/workspaces/w1" />);
  // Remove from here is in the row's ⋯ (#860); Test and Change are in its strip, which wraps.
  const test = await screen.findByRole("button", { name: "Test" });
  expect(test.parentElement?.className).toMatch(/flex-wrap/);
  // Round 5: no stacking or right alignment of its own; the list's column says where they sit.
  expect(test.parentElement?.className).not.toMatch(/max-sm:/);
});

test("#855: Tables shows a table's own name in its folder, who sees its rows in a word, and its chips narrow the list", async () => {
  const item = (name: string, extra: Record<string, unknown> = {}) => ({
    id: name,
    name,
    status: "active",
    managedIn: "code",
    description: `About ${name}`,
    columnCount: 2,
    rowCount: 5,
    policy: { type: "open" },
    ...extra,
  });
  routes[`GET /api/v1${root}/tables`] = () => [
    200,
    {
      items: [
        item("practice/clinic_hours", { builtBy: "practice/hours" }),
        item("appointments", { policy: { type: "rules", rules: [{}] } }),
        item("notes"),
      ],
    },
  ];
  show(<Tables root={root} link="/t/t1/workspaces/w1" />);
  const own = await screen.findByRole("link", { name: "clinic_hours" });
  expect(own.getAttribute("title")).toBe("practice/clinic_hours");
  expect(screen.getByText("1 rule")).toBeTruthy();
  expect(screen.getAllByText("Everyone")).toHaveLength(2);
  fireEvent.click(screen.getByRole("radio", { name: /Derived/ }));
  await waitFor(() => expect(screen.queryByRole("link", { name: "notes" })).toBeNull());
  expect(screen.getByRole("link", { name: "clinic_hours" })).toBeTruthy();
  fireEvent.click(screen.getByRole("radio", { name: /With rules/ }));
  expect(await screen.findByRole("link", { name: "appointments" })).toBeTruthy();
  expect(screen.queryByRole("link", { name: "clinic_hours" })).toBeNull();
  history.replaceState(null, "", "/");
});

test("WLK-09b: a retired table keeps its pill whole and says where it was managed", async () => {
  const item = (name: string, status: string, id?: string, managedIn = "code") => ({
    ...(id ? { id } : {}),
    name,
    status,
    managedIn,
    description: "",
    columnCount: 1,
    rowCount: 3,
    policy: { type: "open" },
  });
  routes[`GET /api/v1${root}/tables`] = () => [
    200,
    {
      items: [
        item("notes", "retired", "id-1", "ui"),
        item("notes", "retired", "id-2"),
        item("orders", "active"),
      ],
    },
  ];
  show(<Tables root={root} link="/t/t1/workspaces/w1" />);
  // Two retired tables of one name are two rows, each opened by its own ID.
  const links = (await screen.findAllByRole("link", { name: "notes" })).map((one) =>
    one.getAttribute("href"),
  );
  expect(links).toEqual([
    "/t/t1/workspaces/w1/tables/notes?id=id-1",
    "/t/t1/workspaces/w1/tables/notes?id=id-2",
  ]);
  const pill = (await screen.findAllByText("Retired"))[0] as HTMLElement;
  expect(pill.closest("span.shrink-0")).toBeTruthy();
  // Each says where it is managed, or where it was, in its inspector (#855).
  cleanup();
  history.replaceState(null, "", "/?item=notes%3Aretired%3Aid-1");
  show(<Tables root={root} link="/t/t1/workspaces/w1" />);
  const inspector = await screen.findByRole("dialog");
  expect(within(inspector).getByText("Managed in")).toBeTruthy();
  expect(within(inspector).getByText("Files")).toBeTruthy();
  expect(within(inspector).getByRole("button", { name: "Open table" })).toBeTruthy();
  cleanup();
  history.replaceState(null, "", "/?id=id-2");
  routes[`GET /api/v1${root}/tables/orders`] = () => [
    200,
    { ...orders("code"), status: "retired" },
  ];
  show(<TableView root={root} name="orders" link="/t/t1/workspaces/w1" />);
  await screen.findByText(/This table is retired/);
  expect(screen.queryByText(/\sManaged as/)).toBeNull();
  // A retired table that was made in the console can be brought back; one from the repository cannot.
  expect(screen.queryByRole("button", { name: /Restore/ })).toBeNull();
  // Opened with its ID, the page asks for that table.
  expect(calls.some((call) => call.url.endsWith("/tables/orders?id=id-2"))).toBe(true);
  history.replaceState(null, "", "/");
});

/** A table made in the console, whose stored definition is read and saved as the screen changes it. */
function editable(extra: Record<string, object> = {}, columns: object[] = []) {
  const body = {
    columns: {
      number: { type: "text", required: true, unique: true },
      total: { type: "number", default: 0 },
      owner_id: { type: "uuid" },
      ...extra,
    },
    policy: { type: "owner", column: "owner_id" },
  };
  const table = orders("ui");
  (table.columns as object[]).push(...columns);
  routes[`GET /api/v1${root}/tables/orders`] = () => [200, table];
  routes[`GET /api/v1${root}/resources/orders`] = () => [200, { body, version: 3 }];
  routes[`PUT /api/v1${root}/drafts/orders`] = () => [200, { version: 4 }];
  return () =>
    calls.filter((call) => call.method === "PUT" && call.url.endsWith("/drafts/orders")).at(-1)
      ?.body as {
      body: { columns: Record<string, Record<string, unknown>>; indexes?: string[][] };
    };
}
const column = (name: string, type: string, more: object = {}) => ({
  name,
  type,
  required: false,
  unique: false,
  default: null,
  references: null,
  status: "active",
  held: null,
  ...more,
});

test("TAB-P1 and TAB-P2: a column's required, no-two-alike and default are changed from its row, and a refusal names the values", async () => {
  const saved = editable();
  show(<TableView root={root} name="orders" link="/t/t1/workspaces/w1" />);
  fireEvent.click(await screen.findByRole("button", { name: "Definition" }));
  // The number column was required and unique: both are taken off, and a default is given.
  fireEvent.click(screen.getAllByRole("button", { name: "Rules" })[0] as HTMLElement);
  let dialog = await screen.findByRole("dialog");
  fireEvent.change(within(dialog).getByLabelText("Must every row have one?"), {
    target: { value: "no" },
  });
  fireEvent.change(within(dialog).getByLabelText("Must every row's value be different?"), {
    target: { value: "no" },
  });
  fireEvent.input(within(dialog).getByLabelText("Value when none is given"), {
    target: { value: "none yet" },
  });
  fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
  await waitFor(() =>
    expect(saved().body.columns.number).toEqual({ type: "text", default: "none yet" }),
  );
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  // Unique on a column whose rows share values is refused, and the refusal is read in the dialog.
  routes[`PUT /api/v1${root}/drafts/orders`] = () => [
    409,
    {
      status: 409,
      code: "conflict",
      detail:
        'The table "orders" cannot be changed: column "total" is now unique, and some rows share a value: "0" is in 3 rows. Make the values distinct first.',
    },
  ];
  fireEvent.click(screen.getAllByRole("button", { name: "Rules" })[1] as HTMLElement);
  dialog = await screen.findByRole("dialog");
  // The default is shown in the control that fits its type, with what it is now.
  expect(
    (within(dialog).getByLabelText("Value when none is given") as HTMLInputElement).value,
  ).toBe("0");
  fireEvent.change(within(dialog).getByLabelText("Must every row's value be different?"), {
    target: { value: "yes" },
  });
  fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
  expect(await within(dialog).findByText(/"0" is in 3 rows/)).toBeTruthy();
  expect(screen.getByRole("dialog")).toBe(dialog);
  expect(
    (within(dialog).getByLabelText("Must every row's value be different?") as HTMLSelectElement)
      .value,
  ).toBe("yes");
});

test("a default nobody changed stays as it is when another rule of its column is saved", async () => {
  // A moment with parts of a second, a number of more digits than the browser holds, and text the
  // definition writes with a list's own spaces: none of them is in its field as it is stored.
  const held = {
    seen_at: { type: "timestamp", default: "2026-06-01T12:00:15.250Z" },
    meter: { type: "number", default: "1234567890.12345678901" },
  };
  const saved = editable(held, [
    column("seen_at", "timestamp", { default: held.seen_at.default }),
    column("meter", "number", { default: held.meter.default }),
  ]);
  show(<TableView root={root} name="orders" link="/t/t1/workspaces/w1" />);
  fireEvent.click(await screen.findByRole("button", { name: "Definition" }));
  for (const [name, body] of Object.entries(held)) {
    const row = (await screen.findAllByRole("row")).find((one) =>
      one.textContent?.startsWith(name),
    ) as HTMLElement;
    fireEvent.click(within(row).getByRole("button", { name: "Rules" }));
    const dialog = await screen.findByRole("dialog", { name: `Rules for ${name}` });
    const field = within(dialog).getByLabelText("Value when none is given");
    fireEvent.focus(field);
    fireEvent.blur(field);
    fireEvent.change(within(dialog).getByLabelText("Must every row have one?"), {
      target: { value: "yes" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(saved()?.body.columns[name]).toEqual({ ...body, required: true }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  }
});

test("TAB-P2: a default is given in the column's own control, and one that does not read is said at the field", async () => {
  const saved = editable(
    {
      state: { type: "enum", values: ["open", "closed"] },
      paid: { type: "boolean" },
    },
    [
      column("state", "enum", {
        values: [{ value: "open" }, { value: "closed", label: "Closed" }],
      }),
      column("paid", "boolean"),
    ],
  );
  show(<TableView root={root} name="orders" link="/t/t1/workspaces/w1" />);
  fireEvent.click(await screen.findByRole("button", { name: "Definition" }));
  const rulesOf = (name: string) => {
    const at = ["number", "total", "owner_id", "state", "paid"].indexOf(name);
    fireEvent.click(screen.getAllByRole("button", { name: "Rules" })[at] as HTMLElement);
  };
  rulesOf("state");
  let dialog = await screen.findByRole("dialog");
  const choice = within(dialog).getByLabelText("Value when none is given") as HTMLSelectElement;
  expect(choice.tagName).toBe("SELECT");
  expect([...choice.options].map((one) => one.textContent)).toEqual(["None", "open", "Closed"]);
  fireEvent.change(choice, { target: { value: "closed" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
  await waitFor(() => expect(saved().body.columns.state?.default).toBe("closed"));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  rulesOf("paid");
  dialog = await screen.findByRole("dialog");
  fireEvent.change(within(dialog).getByLabelText("Value when none is given"), {
    target: { value: "true" },
  });
  fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
  await waitFor(() => expect(saved().body.columns.paid?.default).toBe(true));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  // A number that is not one is said under its field, and nothing is saved.
  const puts = calls.filter((call) => call.method === "PUT").length;
  rulesOf("total");
  dialog = await screen.findByRole("dialog");
  fireEvent.input(within(dialog).getByLabelText("Value when none is given"), {
    target: { value: "lots" },
  });
  fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
  expect(await within(dialog).findByText("Enter a number.")).toBeTruthy();
  expect(calls.filter((call) => call.method === "PUT").length).toBe(puts);
});

test("TAB-P3: a column's type is changed to what keeps its values, and a reference is pointed at another table", async () => {
  const saved = editable({ customer: { type: "reference", references: "customers" } }, [
    column("customer", "reference", { references: "customers", onDelete: "restrict" }),
  ]);
  routes[`GET /api/v1${root}/tables`] = () => [
    200,
    {
      items: [
        { name: "orders", status: "active" },
        { name: "customers", status: "active" },
        { name: "clients", status: "active" },
        { name: "old", status: "retired" },
      ],
    },
  ];
  show(<TableView root={root} name="orders" link="/t/t1/workspaces/w1" />);
  fireEvent.click(await screen.findByRole("button", { name: "Definition" }));
  // Number can become text, and keeps its default as text. A text column can become a list only.
  expect(screen.getAllByRole("button", { name: "Change type" }).length).toBe(3);
  fireEvent.click(screen.getAllByRole("button", { name: "Change type" })[1] as HTMLElement);
  let dialog = await screen.findByRole("dialog");
  const kinds = within(dialog).getByLabelText("It holds") as HTMLSelectElement;
  expect([...kinds.options].map((one) => one.value)).toEqual(["number", "text"]);
  fireEvent.change(kinds, { target: { value: "text" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
  await waitFor(() => expect(saved().body.columns.total).toEqual({ type: "text", default: "0" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  // A reference's table is changed, among the active tables.
  fireEvent.click(await screen.findByRole("button", { name: "Change table" }));
  dialog = await screen.findByRole("dialog");
  const box = within(dialog).getByRole("combobox");
  fireEvent.click(box);
  fireEvent.keyDown(box, { key: "ArrowDown" });
  await screen.findByRole("option", { name: "customers" });
  expect(screen.queryByRole("option", { name: "old" })).toBeNull();
  fireEvent.click(await screen.findByRole("option", { name: "clients" }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
  await waitFor(() => expect(saved().body.columns.customer?.references).toBe("clients"));
});

test("TAB-P4: a table's indexes are listed, added with the platform's own columns, and removed", async () => {
  const saved = editable();
  const table = orders("ui") as ReturnType<typeof orders> & { indexes?: string[][] };
  table.indexes = [["total"]];
  routes[`GET /api/v1${root}/tables/orders`] = () => [200, table];
  routes[`GET /api/v1${root}/resources/orders`] = () => [
    200,
    {
      body: {
        columns: {
          number: { type: "text" },
          total: { type: "number" },
          owner_id: { type: "uuid" },
        },
        indexes: [["total"]],
      },
      version: 3,
    },
  ];
  show(<TableView root={root} name="orders" link="/t/t1/workspaces/w1" />);
  fireEvent.click(await screen.findByRole("button", { name: "Definition" }));
  const list = await screen.findByRole("table", { name: "Indexes" });
  expect(within(list).getByText("total")).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Add an index" }));
  const dialog = await screen.findByRole("dialog");
  const box = within(dialog).getByRole("combobox");
  fireEvent.click(box);
  fireEvent.keyDown(box, { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("option", { name: "owner_id" }));
  fireEvent.click(await screen.findByRole("option", { name: "created_at" }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Add index" }));
  await waitFor(() =>
    expect(saved().body.indexes).toEqual([["total"], ["owner_id", "created_at"]]),
  );

  fireEvent.click(await screen.findByRole("button", { name: "Remove the index on total" }));
  await waitFor(() => expect(calls.filter((call) => call.method === "PUT").length).toBe(2));
  await waitFor(() => expect(saved().body.indexes).toBeUndefined());
});

test("TAB-P4: a read stopped for taking too long links to the indexes of a table made in the console, and only there", async () => {
  routes[`GET /api/v1${root}/tables/orders`] = () => [200, orders("ui")];
  routes[`GET /api/v1${root}/rows/orders`] = () => [
    422,
    {
      status: 422,
      code: "too_slow",
      detail:
        "This took longer than 8 seconds and was stopped. Narrow the filter, or add an index.",
    },
  ];
  const view = show(<TableView root={root} name="orders" link="/t/t1/workspaces/w1" />);
  const link = await screen.findByRole("link", { name: "Add an index" });
  expect(link.getAttribute("href")).toContain("/tables/orders?view=definition&at=indexes");
  view.unmount();
  // A table from the repository is changed there, not here.
  routes[`GET /api/v1${root}/tables/orders`] = () => [200, orders("code")];
  show(<TableView root={root} name="orders" link="/t/t1/workspaces/w1" />);
  await screen.findByText(/took longer than 8 seconds/);
  expect(screen.queryByRole("link", { name: "Add an index" })).toBeNull();
});

test("TAB-P6: a retired table of the console is brought back from its own screen, with the definition it had", async () => {
  const retired = { ...orders("ui"), status: "retired", display: "number" };
  routes[`GET /api/v1${root}/tables/orders`] = () => [200, retired];
  routes[`PUT /api/v1${root}/drafts/orders`] = () => [200, { version: 1 }];
  show(<TableView root={root} name="orders" link="/t/t1/workspaces/w1" />);
  expect(await screen.findByText(/This table is retired/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Restore" }));
  await waitFor(() =>
    expect(calls.find((call) => call.method === "PUT")?.body).toEqual({
      kind: "table",
      schemaVersion: 1,
      body: {
        columns: {
          number: { type: "text", required: true, unique: true },
          total: { type: "number", default: 0 },
          owner_id: { type: "uuid" },
        },
        policy: { type: "owner", column: "owner_id" },
        display: "number",
      },
    }),
  );
  // A draft, deployed as any other change.
  expect(calls.find((call) => call.method === "PUT")?.url).toBe(`/api/v1${root}/drafts/orders`);
  expect(
    await screen.findByText(
      "A draft restores orders, with its rows. Deploy it to use the table again.",
    ),
  ).toBeTruthy();
});

test("TAB-P6: a retired table of the repository says a deploy brings it back, and has no button", async () => {
  routes[`GET /api/v1${root}/tables/orders`] = () => [
    200,
    { ...orders("code"), status: "retired" },
  ];
  show(<TableView root={root} name="orders" link="/t/t1/workspaces/w1" />);
  expect(
    await screen.findByText(/Deploying a definition with this name brings it back/),
  ).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Restore" })).toBeNull();
});

test("TAB-P7: a table's rules are seen as a group, of end users or of members, with the total that group would see", async () => {
  editable();
  routes["GET /api/v1/tenants/t1/end-users"] = () => [200, { items: [] }];
  routes["GET /api/v1/tenants/t1/end-user-groups"] = () => [
    200,
    { items: [{ id: "g-end", name: "Customers" }] },
  ];
  routes["GET /api/v1/tenants/t1/groups"] = () => [
    200,
    { items: [{ id: "g-mem", name: "Billing" }] },
  ];
  routes[`GET /api/v1${root}/aggregate/orders`] = () => [
    200,
    { items: [{ values: { count: 7 } }] },
  ];
  show(<TableView root={root} name="orders" link="/t/t1/workspaces/w1" />);
  fireEvent.click(await screen.findByRole("button", { name: "Definition" }));
  const box = await screen.findByRole("combobox", { name: "See it as" });
  fireEvent.click(box);
  fireEvent.keyDown(box, { key: "ArrowDown" });
  expect(await screen.findByRole("option", { name: /Billing/ })).toBeTruthy();
  fireEvent.click(await screen.findByRole("option", { name: /Customers/ }));
  await waitFor(() =>
    expect(
      calls.some(
        (call) =>
          call.url.startsWith(`/api/v1${root}/rows/orders`) && call.url.includes("asGroup=g-end"),
      ),
    ).toBe(true),
  );
  expect(await screen.findByText("Someone in this group would see 7 rows in all.")).toBeTruthy();
  expect(calls.some((call) => call.url === `/api/v1${root}/aggregate/orders?asGroup=g-end`)).toBe(
    true,
  );
});

test("TAB-P5: Create table takes a description, several columns, a reference, and who sees rows", async () => {
  routes[`GET /api/v1${root}/tables`] = () => [
    200,
    {
      items: [
        {
          name: "customers",
          description: "",
          status: "active",
          managedIn: "ui",
          columnCount: 1,
          rowCount: 0,
          policy: { type: "open" },
        },
      ],
    },
  ];
  routes[`PUT /api/v1${root}/drafts/visits`] = () => [201, {}];
  show(<Tables root={root} link="/t/t1/workspaces/w1" />);
  fireEvent.click(
    (await screen.findAllByRole("button", { name: "Create table" }))[0] as HTMLElement,
  );
  const dialog = await screen.findByRole("dialog");
  fireEvent.input(within(dialog).getByLabelText("Name"), { target: { value: "visits" } });
  fireEvent.input(within(dialog).getByLabelText("What it holds"), {
    target: { value: "  Who came in.  " },
  });
  // The first column points to another table, chosen from the tables there are.
  fireEvent.input(within(dialog).getByLabelText("First column"), { target: { value: "customer" } });
  fireEvent.change(within(dialog).getByLabelText("It holds"), { target: { value: "reference" } });
  const box = await within(dialog).findByRole("combobox", { name: "Which table" });
  fireEvent.click(box);
  fireEvent.keyDown(box, { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("option", { name: "customers" }));
  // More columns, each with its own kind.
  fireEvent.click(within(dialog).getByRole("button", { name: "Add another column" }));
  fireEvent.input(within(dialog).getByLabelText("Column 2"), { target: { value: "state" } });
  fireEvent.change(within(dialog).getByLabelText("Column 2 holds"), { target: { value: "enum" } });
  fireEvent.input(within(dialog).getByLabelText("Column 2 values"), {
    target: { value: "new, done" },
  });
  fireEvent.click(within(dialog).getByRole("button", { name: "Add another column" }));
  fireEvent.input(within(dialog).getByLabelText("Column 3"), { target: { value: "minutes" } });
  fireEvent.change(within(dialog).getByLabelText("Column 3 holds"), {
    target: { value: "integer" },
  });
  fireEvent.change(within(dialog).getByLabelText("Who sees rows"), { target: { value: "owner" } });
  fireEvent.submit(dialog.querySelector("form") as HTMLFormElement);
  await waitFor(() =>
    expect(calls.find((call) => call.method === "PUT")?.body).toEqual({
      kind: "table",
      schemaVersion: 1,
      create: true,
      body: {
        description: "Who came in.",
        columns: {
          customer: { type: "reference", references: "customers" },
          state: { type: "enum", values: ["new", "done"] },
          minutes: { type: "integer" },
          owner_id: { type: "uuid" },
        },
        policy: { type: "owner", column: "owner_id" },
      },
    }),
  );
});

test("TAB-P5: Create table says which column is wrong, and sends nothing, when two have one name or a reference has no table", async () => {
  routes[`GET /api/v1${root}/tables`] = () => [200, { items: [] }];
  show(<Tables root={root} link="/t/t1/workspaces/w1" />);
  fireEvent.click(
    (await screen.findAllByRole("button", { name: "Create table" }))[0] as HTMLElement,
  );
  const dialog = await screen.findByRole("dialog");
  fireEvent.input(within(dialog).getByLabelText("Name"), { target: { value: "visits" } });
  fireEvent.input(within(dialog).getByLabelText("First column"), { target: { value: "title" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Add another column" }));
  fireEvent.input(within(dialog).getByLabelText("Column 2"), { target: { value: "title" } });
  fireEvent.submit(dialog.querySelector("form") as HTMLFormElement);
  expect(await within(dialog).findByText(/There is already a column called "title"/)).toBeTruthy();
  fireEvent.input(within(dialog).getByLabelText("Column 2"), { target: { value: "other" } });
  fireEvent.change(within(dialog).getByLabelText("Column 2 holds"), {
    target: { value: "reference" },
  });
  fireEvent.submit(dialog.querySelector("form") as HTMLFormElement);
  expect(await within(dialog).findByText(/Choose the table that "other" points to/)).toBeTruthy();
  expect(calls.some((call) => call.method === "PUT")).toBe(false);
});

test("TAB-P8: a filter box says not, any of, not empty and a range, and the boxes may be any-of or all-of", async () => {
  expect(toFilter("number", "!empty")).toEqual({ op: "is_null", value: false });
  expect(toFilter("text", "!ada")).toEqual({ op: "ne", value: "ada" });
  expect(toFilter("integer", "10..20")).toEqual({
    and: [
      { op: "gte", value: 10 },
      { op: "lte", value: 20 },
    ],
  });
  expect(toFilter("integer", "..20")).toEqual({ op: "lte", value: 20 });
  expect(toFilter("date", "2026-01-01..")).toEqual({ op: "gte", value: "2026-01-01" });
  expect(toFilter("enum", "new | paid")).toEqual({ op: "in", value: ["new", "paid"] });
  expect(toFilter("text", "ada | bob")).toEqual({
    or: [
      { op: "contains", value: "ada" },
      { op: "contains", value: "bob" },
    ],
  });
  expect(() => toFilter("enum_list", "!a")).toThrow(/cannot be searched with not/);

  show(<TableView root={root} name="orders" link="/t/t1/workspaces/w1" />);
  await screen.findByText("A-1");
  fireEvent.change(screen.getByLabelText("Filter by total"), { target: { value: "5..300" } });
  await waitFor(() =>
    expect(JSON.parse(lastRows().get("filter") ?? "null")).toEqual({
      and: [
        {
          and: [
            { column: "total", op: "gte", value: 5 },
            { column: "total", op: "lte", value: 300 },
          ],
        },
      ],
    }),
  );
  // Two boxes: rows may match either, when that is asked for, and it is in the address.
  fireEvent.change(screen.getByLabelText("Filter by number"), { target: { value: "A-1 | A-2" } });
  const match = await screen.findByLabelText("Rows must match");
  fireEvent.change(match, { target: { value: "any" } });
  await waitFor(() =>
    expect(JSON.parse(lastRows().get("filter") ?? "null")).toEqual({
      or: [
        {
          or: [
            { column: "number", op: "contains", value: "A-1" },
            { column: "number", op: "contains", value: "A-2" },
          ],
        },
        {
          and: [
            { column: "total", op: "gte", value: 5 },
            { column: "total", op: "lte", value: 300 },
          ],
        },
      ],
    }),
  );
  expect(new URLSearchParams(location.search).get("match")).toBe("any");
  navigate("/t/t1/workspaces/w1/tables/orders");
});

test("TAB-P9: Shift on a heading sorts by several columns, in the address and in the request", async () => {
  expect(nextSort([], "total", false)).toBe("total");
  expect(nextSort([{ column: "total", descending: false }], "total", false)).toBe("-total");
  expect(nextSort([{ column: "total", descending: true }], "total", false)).toBeUndefined();
  expect(nextSort([{ column: "total", descending: false }], "number", true)).toBe("total,number");
  expect(
    nextSort(
      [
        { column: "total", descending: false },
        { column: "number", descending: false },
      ],
      "number",
      true,
    ),
  ).toBe("total,-number");
  expect(
    nextSort(
      [
        { column: "total", descending: false },
        { column: "number", descending: true },
      ],
      "number",
      true,
    ),
  ).toBe("total");
  navigate("/t/t1/workspaces/w1/tables/orders");
  show(<TableView root={root} name="orders" link="/t/t1/workspaces/w1" />);
  await screen.findByText("A-1");
  fireEvent.click(screen.getByRole("columnheader", { name: /^total/ }));
  await waitFor(() => expect(lastRows().get("sort")).toBe("total"));
  fireEvent.click(screen.getByRole("columnheader", { name: /^number/ }), { shiftKey: true });
  await waitFor(() => expect(lastRows().get("sort")).toBe("total,number"));
  expect(new URLSearchParams(location.search).get("sort")).toBe("total,number");
  expect(screen.getByRole("columnheader", { name: /^number/ }).getAttribute("aria-sort")).toBe(
    "ascending",
  );
  // CSV is asked for with the same order.
  expect(screen.getByRole("link", { name: /CSV/ }).getAttribute("href")).toContain(
    "sort=total%2Cnumber",
  );
});

/** A table with a choice, a list, a reference, a day and a yes/no column, none of them filled in. */
function openEmptyCells() {
  const table = orders("ui");
  const more = (name: string, type: string, extra: object = {}) => ({
    name,
    type,
    required: false,
    unique: false,
    default: null,
    references: null,
    status: "active",
    held: null,
    ...extra,
  });
  (table.columns as unknown[]).push(
    more("state", "enum", { values: [{ value: "open" }, { value: "closed", label: "Closed" }] }),
    more("tags", "enum_list", { values: [{ value: "rush" }, { value: "gift" }] }),
    more("customer", "reference", { references: "customers" }),
    more("due", "date"),
    more("paid", "boolean"),
  );
  routes[`GET /api/v1${root}/tables/orders`] = () => [200, table];
  routes[`GET /api/v1${root}/tables/customers`] = () => [200, { display: "name" }];
  routes[`GET /api/v1${root}/rows/customers`] = () => [
    200,
    { items: [{ id: "c1", name: "Zelda Corp" }], nextCursor: null },
  ];
  const empty = { state: null, tags: null, customer: null, due: null, paid: null };
  routes[`GET /api/v1${root}/rows/orders`] = () => [
    200,
    { items: [{ ...rows[0], ...empty }], nextCursor: null },
  ];
  routes[`POST /api/v1${root}/row-changes/r1/orders`] = (body) => [
    200,
    { ...rows[0], ...empty, ...valuesOf(body) },
  ];
  show(<TableView root={root} name="orders" link="/t/t1/workspaces/w1" />);
}
/** The cell of a column in the first row. */
async function firstRowCell(name: string) {
  const grid = await screen.findByRole("grid");
  await screen.findByText("A-1");
  const heads = within(grid).getAllByRole("columnheader");
  const at = heads.findIndex((head) => head.textContent?.startsWith(name));
  return grid.querySelector(`[data-cell="1:${at}"]`) as HTMLElement;
}

test("a long number in a json value is sent back as the database has it, not rounded", async () => {
  const id = "1234567890123456789";
  const table = orders("ui");
  (table.columns as unknown[]).push(column("extra", "json"));
  routes[`GET /api/v1${root}/tables/orders`] = () => [200, table];
  routes[`GET /api/v1${root}/rows/orders`] = () => [
    200,
    {
      items: [{ ...rows[0], extra: { id: Number(id) } }],
      nextCursor: null,
      roundedNumbers: [{ row: 0, column: "extra", numbers: [{ path: "/id", number: id }] }],
    },
  ];
  const answers = globalThis.fetch;
  const bodies: string[] = [];
  vi.stubGlobal("fetch", async (address: string, init?: RequestInit) => {
    if (address.includes("/row-changes/")) {
      bodies.push(String(init?.body));
      return Response.json({ ...rows[0], extra: { id: "new" } });
    }
    return answers(address, init);
  });
  show(<TableView root={root} name="orders" link="/t/t1/workspaces/w1" />);
  fireEvent.click(await screen.findByText("A-1"));
  const field = (await screen.findByRole("textbox", { name: "extra" })) as HTMLTextAreaElement;
  expect(field.value).toContain(id);
  fireEvent.change(field, { target: { value: '{"id":"new"}' } });
  fireEvent.click(screen.getByRole("button", { name: "Save row" }));
  await waitFor(() => expect(bodies).toHaveLength(1));
  expect(bodies[0]?.replace(/\s/g, "")).toBe(
    `{"values":{"extra":{"id":"new"}},"from":{"extra":{"id":${id}}}}`,
  );
});

test("a moment nobody changed is not saved, from its cell or from the row's form", async () => {
  const table = orders("ui");
  (table.columns as unknown[]).push(column("seen_at", "timestamp"));
  const at = "2026-06-01T12:00:15.250Z";
  routes[`GET /api/v1${root}/tables/orders`] = () => [200, table];
  routes[`GET /api/v1${root}/rows/orders`] = () => [
    200,
    { items: [{ ...rows[0], seen_at: at }], nextCursor: null },
  ];
  routes[`POST /api/v1${root}/row-changes/r1/orders`] = (body) => [
    200,
    { ...rows[0], seen_at: at, ...(body as { values: object }).values },
  ];
  show(<TableView root={root} name="orders" link="/t/t1/workspaces/w1" />);
  // The cell's dialog, saved as it opened.
  fireEvent.doubleClick(await firstRowCell("seen_at"));
  const dialog = await screen.findByRole("dialog", { name: "Change seen_at" });
  fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(patched()).toEqual([]);

  // The row's form: another time is typed and typed back, and another field is changed.
  fireEvent.click(await screen.findByText("A-1"));
  const field = (await screen.findByLabelText("seen_at")) as HTMLInputElement;
  const shown = field.value;
  fireEvent.change(field, { target: { value: "2026-06-02T08:00" } });
  fireEvent.blur(field);
  fireEvent.change(field, { target: { value: shown } });
  fireEvent.blur(field);
  fireEvent.input(screen.getByLabelText("number", { selector: "input[name=number]" }), {
    target: { value: "A-9" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save row" }));
  await waitFor(() => expect(patched()).toEqual([{ number: "A-9" }]));
});
test("TAB-P11 and TAB-31: an empty choice, list, reference or day opens its own control, and a yes/no goes round to empty", async () => {
  openEmptyCells();
  // A choice: a select of what it offers, and picking one saves it.
  fireEvent.doubleClick(await firstRowCell("state"));
  const choice = (await screen.findByLabelText("state")) as HTMLSelectElement;
  expect(choice.tagName).toBe("SELECT");
  expect([...choice.options].map((one) => one.textContent)).toEqual(["No value", "open", "Closed"]);
  fireEvent.change(choice, { target: { value: "closed" } });
  await waitFor(() => expect(patched()).toEqual([{ state: "closed" }]));
  await waitFor(() => expect(screen.queryByLabelText("state")).toBeNull());

  // A list, by Enter from the keyboard: the values to tick, in a dialog that Escape leaves.
  const tags = await firstRowCell("tags");
  fireEvent.focus(tags);
  fireEvent.keyDown(tags, { key: "Enter" });
  let dialog = await screen.findByRole("dialog", { name: "Change tags" });
  const box = within(dialog).getByRole("combobox");
  fireEvent.click(box);
  fireEvent.keyDown(box, { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("option", { name: "gift" }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
  await waitFor(() => expect(patched().at(-1)).toEqual({ tags: ["gift"] }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  // A reference: the row is picked by its name, and the ID is never typed.
  fireEvent.doubleClick(await firstRowCell("customer"));
  dialog = await screen.findByRole("dialog", { name: "Change customer" });
  const picker = within(dialog).getByRole("combobox");
  fireEvent.click(picker);
  fireEvent.keyDown(picker, { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("option", { name: "Zelda Corp" }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
  await waitFor(() => expect(patched().at(-1)).toEqual({ customer: "c1" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  // A day: a date field, and Cancel leaves the cell as it was.
  fireEvent.doubleClick(await firstRowCell("due"));
  dialog = await screen.findByRole("dialog", { name: "Change due" });
  expect(within(dialog).getByLabelText("due")).toBeTruthy();
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(patched().length).toBe(3);

  // A yes/no that may be empty goes round: yes, no, empty again.
  const paid = await firstRowCell("paid");
  fireEvent.focus(paid);
  fireEvent.keyDown(paid, { key: "Enter" });
  await waitFor(() => expect(patched().at(-1)).toEqual({ paid: true }));
  await screen.findByText("Yes");
  fireEvent.keyDown(paid, { key: "Enter" });
  await waitFor(() => expect(patched().at(-1)).toEqual({ paid: false }));
  await screen.findByText("No");
  fireEvent.keyDown(paid, { key: "Enter" });
  await waitFor(() => expect(patched().at(-1)).toEqual({ paid: null }));
});
test("a choice cell is saved when it is confirmed, not at each arrow key, and Escape puts it back (#1087)", async () => {
  openEmptyCells();
  const open = async () => {
    const cell = await firstRowCell("state");
    fireEvent.focus(cell);
    fireEvent.keyDown(cell, { key: "Enter" });
    return (await screen.findByLabelText("state")) as HTMLSelectElement;
  };
  // An arrow key in a closed select changes its value at once, as a browser does.
  const arrow = (select: HTMLSelectElement, to: string) => {
    fireEvent.keyDown(select, { key: "ArrowDown" });
    fireEvent.change(select, { target: { value: to } });
  };
  let select = await open();
  arrow(select, "open");
  arrow(select, "closed");
  expect(patched()).toEqual([]);
  fireEvent.keyDown(select, { key: "Escape" });
  await waitFor(() => expect(screen.queryByLabelText("state")).toBeNull());
  expect(patched()).toEqual([]);

  select = await open();
  arrow(select, "open");
  arrow(select, "closed");
  fireEvent.keyDown(select, { key: "Enter" });
  await waitFor(() => expect(patched()).toEqual([{ state: "closed" }]));
  await waitFor(() => expect(screen.queryByLabelText("state")).toBeNull());

  // Leaving the cell saves it too, as leaving a text does.
  select = await open();
  arrow(select, "open");
  fireEvent.blur(select);
  await waitFor(() => expect(patched()).toEqual([{ state: "closed" }, { state: "open" }]));
});

test("a choice cell that nobody changed does not undo another person's change (#1087)", async () => {
  openEmptyCells();
  let state = "open";
  routes[`GET /api/v1${root}/rows/orders`] = () => [
    200,
    { items: [{ ...rows[0], state }], nextCursor: null },
  ];
  await act(async () => invalidatePrefix(""));
  await screen.findByText("open");
  fireEvent.doubleClick(await firstRowCell("state"));
  const select = (await screen.findByLabelText("state")) as HTMLSelectElement;
  expect(select.value).toBe("open");
  // The second person's "closed" arrives with the next read, while the cell is open.
  state = "closed";
  const before = calls.length;
  await act(async () => invalidatePrefix(""));
  await waitFor(() => expect(calls.length).toBeGreaterThan(before));
  await act(async () => {});
  fireEvent.blur(select);
  await screen.findByText("Closed");
  expect(patched()).toEqual([]);
});

test("Enter and Escape in the open list of a choice cell are the list's, as Firefox sends them", async () => {
  openEmptyCells();
  fireEvent.doubleClick(await firstRowCell("state"));
  const select = (await screen.findByLabelText("state")) as HTMLSelectElement;
  let open = true;
  const matches = select.matches.bind(select) as (selector: string) => boolean;
  vi.spyOn(select, "matches").mockImplementation((selector) =>
    selector === ":open" ? open : matches(selector),
  );
  fireEvent.keyDown(select, { key: "Escape" });
  expect(screen.queryByLabelText("state")).toBe(select);
  fireEvent.keyDown(select, { key: "Enter" });
  expect(screen.queryByLabelText("state")).toBe(select);
  // The list closes with the choice, and the next Enter saves it.
  open = false;
  fireEvent.change(select, { target: { value: "closed" } });
  expect(patched()).toEqual([]);
  fireEvent.keyDown(select, { key: "Enter" });
  await waitFor(() => expect(patched()).toEqual([{ state: "closed" }]));
});

test("two rows saved at the same time both show what was saved", async () => {
  const waiting: (() => void)[] = [];
  routes[`GET /api/v1${root}/tables/orders`] = () => [200, orders("ui")];
  let reads = 0;
  const first = routes[`GET /api/v1${root}/rows/orders`] as NonNullable<(typeof routes)[string]>;
  // Only the first read is answered: what the cells show then is what the saves gave.
  routes[`GET /api/v1${root}/rows/orders`] = (body, url) =>
    reads++ === 0 ? first(body, url) : new Promise(() => {});
  for (const row of rows)
    routes[`POST /api/v1${root}/row-changes/${row.id}/orders`] = async (body) => {
      await new Promise<void>((done) => waiting.push(done));
      return [200, { ...row, ...valuesOf(body) }];
    };
  show(<TableView root={root} name="orders" link="/t/t1/workspaces/w1" />);
  for (const [was, now] of [
    ["A-1", "B-1"],
    ["A-2", "B-2"],
  ] as const) {
    fireEvent.doubleClick(await screen.findByText(was));
    const box = await screen.findByLabelText("number", { selector: "td textarea" });
    fireEvent.change(box, { target: { value: now } });
    fireEvent.blur(box);
  }
  await waitFor(() => expect(waiting).toHaveLength(2));
  await act(async () => {
    for (const go of waiting) go();
  });
  expect(await screen.findByText("B-2")).toBeTruthy();
  expect(await screen.findByText("B-1")).toBeTruthy();
});

test("the open row chosen again keeps what is typed in it, and still asks before it closes", async () => {
  routes[`GET /api/v1${root}/tables/orders`] = () => [200, orders("ui")];
  navigate("/t/t1/workspaces/w1/tables/orders");
  show(<TableView root={root} name="orders" link="/t/t1/workspaces/w1" />);
  const cell = await screen.findByText("A-1");
  fireEvent.click(cell);
  const field = await screen.findByLabelText("number", { selector: "input[name=number]" });
  fireEvent.input(field, { target: { value: "A-1 changed" } });
  fireEvent.click(cell);
  const buttons = screen.getAllByRole("button", { name: "Close" });
  fireEvent.click(buttons[buttons.length - 1] as HTMLElement);
  expect(await answer("Leave")).toContain("Your changes to this row are not saved.");
  navigate("/t/t1/workspaces/w1/tables/orders");
});

test("a text changed in the row's inspector keeps its kind of line break (#1088)", async () => {
  const held = { ...rows[0], number: "Line one\r\nLine two" };
  routes[`GET /api/v1${root}/tables/orders`] = () => [200, orders("ui")];
  routes[`GET /api/v1${root}/rows/orders`] = () => [200, { items: [held], nextCursor: null }];
  routes[`POST /api/v1${root}/row-changes/r1/orders`] = (body) => [
    200,
    { ...held, ...valuesOf(body) },
  ];
  navigate("/t/t1/workspaces/w1/tables/orders?row=r1");
  show(<TableView root={root} name="orders" link="/t/t1/workspaces/w1" />);
  const field = await screen.findByLabelText("number", { selector: "textarea" });
  fireEvent.input(field, { target: { value: "Line one\nLine two!" } });
  fireEvent.click(screen.getByRole("button", { name: "Save row" }));
  await waitFor(() => expect(patched()).toEqual([{ number: "Line one\r\nLine two!" }]));
  navigate("/t/t1/workspaces/w1/tables/orders");
});

test("what is typed in a row while it is saved stays in its field, unsaved (#1095)", async () => {
  let answer: (() => void) | undefined;
  const before = globalThis.fetch;
  routes[`POST /api/v1${root}/row-changes/r1/orders`] = (body) => [
    200,
    { ...rows[0], customer: null, attachment: null, ...valuesOf(body) },
  ];
  openOrderWithCustomerAndFile({});
  const field = async (name: string) =>
    (await screen.findByLabelText(name, {
      selector: `input[name=${name}]`,
    })) as HTMLInputElement;
  const number = await field("number");
  const total = await field("total");
  vi.stubGlobal("fetch", async (address: string, init: RequestInit = {}) => {
    if (address.includes("/row-changes/"))
      await new Promise<void>((done) => {
        answer = done;
      });
    return before(address, init);
  });
  fireEvent.input(number, { target: { value: "A-2" } });
  fireEvent.click(screen.getByRole("button", { name: "Save row" }));
  await waitFor(() => expect(answer).toBeDefined());
  fireEvent.input(total, { target: { value: "77" } });
  await act(async () => answer?.());
  expect(await screen.findByText("Row saved.")).toBeTruthy();
  expect(patched()).toEqual([{ number: "A-2" }]);
  expect((await field("total")).value).toBe("77");
  await waitFor(() =>
    expect((screen.getByRole("button", { name: "Save row" }) as HTMLButtonElement).disabled).toBe(
      false,
    ),
  );
});

test("QSD-MP1: the list of data sources offers a new declaration and an edit of each declared one", async () => {
  routes[`GET /api/v1${root}/data-source-bindings`] = () => [
    200,
    {
      items: [
        { path: "erp", description: "The ERP", defined: true, bound: false, hasPassword: false },
        { path: "legacy", description: "", defined: false, bound: true, hasPassword: false },
      ],
    },
  ];
  show(<Sources root={root} link="/t/t1/workspaces/w1" />);
  await screen.findByText("erp");
  fireEvent.click(screen.getByRole("button", { name: "Declare source" }));
  expect(location.pathname).toBe("/t/t1/workspaces/w1/resources/new/data_source");
  const edit = screen.getByRole("link", { name: "Edit erp" });
  expect(edit.getAttribute("href")).toBe("/t/t1/workspaces/w1/resources/edit/data_source/erp");
  // A binding that nothing declares has no declaration to edit.
  expect(screen.queryByRole("link", { name: "Edit legacy" })).toBeNull();
});

test("QSD-MP11: a source that is declared and not connected has its own Connect, with its name in", async () => {
  routes[`GET /api/v1${root}/data-source-bindings`] = () => [
    200,
    {
      items: [
        { path: "erp", description: "The ERP", defined: true, bound: false, hasPassword: false },
      ],
    },
  ];
  routes[`PUT /api/v1${root}/data-source-bindings/erp`] = () => [200, {}];
  show(<Sources root={root} link="/t/t1/workspaces/w1" />);
  fireEvent.click(await screen.findByRole("button", { name: "Connect erp" }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.input(within(dialog).getByLabelText("Host"), { target: { value: "erp.internal" } });
  fireEvent.input(within(dialog).getByLabelText("Database"), { target: { value: "erp" } });
  fireEvent.input(within(dialog).getByLabelText("User"), { target: { value: "reader" } });
  fireEvent.submit(dialog.querySelector("form") as HTMLFormElement);
  await waitFor(() =>
    expect(calls.find((call) => call.method === "PUT")?.body).toMatchObject({
      config: { host: "erp.internal", database: "erp", user: "reader" },
    }),
  );
});

test("w-data 7: a text default is shown as a number's is, and 'optional' is said once on a field", async () => {
  editable({}, [
    column("status", "text", { default: "open" }),
    column("qty", "number", { default: 5 }),
  ]);
  show(<TableView root={root} name="orders" link="/t/t1/workspaces/w1" />);
  fireEvent.click(await screen.findByRole("button", { name: "Definition" }));
  await screen.findByText("open");
  expect(screen.queryByText('"open"')).toBeNull();
  expect(screen.getByText("5")).toBeTruthy();
  fireEvent.click(screen.getAllByRole("button", { name: "Rules" })[0] as HTMLElement);
  const dialog = await screen.findByRole("dialog");
  within(dialog).getByLabelText("Value when none is given");
  expect(within(dialog).queryByText("Optional.")).toBeNull();
});

test("w-limits 2: the add-row dialog marks a required column required, and an optional one optional", async () => {
  show(<TableView root={root} name="orders" link="/t/t1/workspaces/w1" />);
  await screen.findByText("A-1");
  fireEvent.click(screen.getByRole("button", { name: "Add row" }));
  const dialog = await screen.findByRole("dialog");
  const mark = (name: string) =>
    (within(dialog).getByLabelText(name, { selector: `input[name=${name}]` }) as HTMLElement)
      .closest("[class*=flex-col]")
      ?.querySelector("label")?.parentElement?.textContent;
  expect(mark("number")).toContain("*");
  expect(mark("number")).not.toContain("optional");
  expect(mark("total")).toContain("optional");
});

test("w-limits 2: a required yes/no column and a required reference are marked and refused when empty", async () => {
  routes[`GET /api/v1${root}/tables/orders`] = () => [
    200,
    {
      ...orders("code"),
      columns: [
        ...orders("code").columns,
        {
          name: "paid",
          type: "boolean",
          required: true,
          unique: false,
          default: null,
          references: null,
          status: "active",
          held: null,
        },
        {
          name: "shop",
          type: "reference",
          required: true,
          unique: false,
          default: null,
          references: "shops",
          status: "active",
          held: null,
        },
      ],
    },
  ];
  routes[`GET /api/v1${root}/rows/shops`] = () => [200, { items: [], nextCursor: null }];
  show(<TableView root={root} name="orders" link="/t/t1/workspaces/w1" />);
  await screen.findByText("A-1");
  fireEvent.click(screen.getByRole("button", { name: "Add row" }));
  const dialog = await screen.findByRole("dialog");
  const paid = within(dialog).getByLabelText("paid") as HTMLElement;
  expect(paid.closest("[class*=flex-col]")?.textContent).toContain("*");
  const shop = await within(dialog).findByLabelText("shop");
  expect(shop.closest("[class*=flex-col]")?.textContent).toContain("*");
  fireEvent.submit(dialog.querySelector("form") as HTMLFormElement);
  expect(await within(dialog).findByText("paid needs a value.")).toBeTruthy();
  expect(await within(dialog).findByText("shop needs a value.")).toBeTruthy();
});

test("TAB-36: the names of referenced rows are asked for the columns shown, and a reference box finds a row by its name (#291)", async () => {
  const reference = (name: string) => ({
    name,
    type: "reference",
    required: false,
    unique: false,
    default: null,
    references: "customers",
    status: "active",
    held: null,
    writable: true,
  });
  const names = ["a1", "a2", "a3", "a4", "a5", "a6", "a7"];
  routes[`GET /api/v1${root}/tables/orders`] = () => [
    200,
    {
      ...orders("ui"),
      columns: [{ ...orders("ui").columns[0] }, ...names.map(reference)],
    },
  ];
  navigate("/t/t1/workspaces/w1/tables/orders?cols=number&cols=a7&cols=a6");
  show(<TableView root={root} name="orders" link="/t/t1/workspaces/w1" />);
  await screen.findByText("A-1");
  await waitFor(() => expect(lastRows().get("expand")).toBe("a7,a6"));
  // The box lists the rows it points to by their names, with nothing typed, and is opened by keyboard.
  routes[`GET /api/v1${root}/column-values`] = (_body, url) => [
    200,
    url.searchParams.has("search")
      ? { values: [{ value: "acme", label: "Acme Ltd", count: 4 }], distinct: 1, rows: 9, empty: 0 }
      : {
          values: [
            { value: "acme", label: "Acme Ltd", count: 4 },
            { value: "globex", label: "Globex", count: 2 },
          ],
          distinct: 2,
          rows: 9,
          empty: 3,
        },
  ];
  const box = screen.getByLabelText("Filter by a7");
  expect(calls.some((call) => call.url.includes("column-values"))).toBe(false);
  fireEvent.keyDown(box, { key: "ArrowDown" });
  await waitFor(() =>
    expect(screen.getAllByRole("option").map((one) => one.textContent)).toEqual([
      "Acme Ltdacme4 rows",
      "Globexglobex2 rows",
    ]),
  );
  expect(calls.some((call) => call.url.includes("column=a7"))).toBe(true);
  // A name typed is looked for in the rows it points to: no notice, and the rows are asked for.
  fireEvent.change(box, { target: { value: "Acme" } });
  await waitFor(() =>
    expect(JSON.parse(lastRows().get("filter") ?? "null")).toEqual({
      and: [{ column: "a7", op: "contains", value: "Acme" }],
    }),
  );
  expect(screen.queryByRole("alert")).toBeNull();
  // Taking a value by keyboard puts in its key, after a `!` typed before it.
  fireEvent.change(box, { target: { value: "!glo" } });
  await waitFor(() => expect(screen.getAllByRole("option")).toHaveLength(1));
  fireEvent.keyDown(box, { key: "ArrowDown" });
  fireEvent.keyDown(box, { key: "Enter" });
  await waitFor(() =>
    expect(JSON.parse(lastRows().get("filter") ?? "null")).toEqual({
      and: [{ column: "a7", op: "ne", value: "globex" }],
    }),
  );
  navigate("/t/t1/workspaces/w1/tables/orders");
});

test("a row read by its ID shows a long number in JSON, and saves another field without it", async () => {
  const table = orders("console");
  (table.columns as unknown[]).push({ ...table.columns[0], name: "details", type: "json" });
  routes[`GET /api/v1${root}/tables/orders`] = () => [200, table];
  routes[`GET /api/v1${root}/row/r9/orders`] = () => [
    200,
    { ...rows[0], id: "r9", number: "Z-9", details: { id: Number("1234567890123456789") } },
    { "volvel-rounded": "/details/id=1234567890123456789" },
  ];
  navigate("/t/t1/workspaces/w1/tables/orders?row=r9");
  show(<TableView root={root} name="orders" link="/t/t1/workspaces/w1" />);
  const json = (await screen.findByLabelText("details")) as HTMLTextAreaElement;
  expect(json.value).toContain("1234567890123456789");
  const before = json.value;
  fireEvent.change(json, { target: { value: "{}" } });
  fireEvent.change(json, { target: { value: before } });
  fireEvent.change(screen.getByLabelText("number"), { target: { value: "Z-10" } });
  routes[`POST /api/v1${root}/row-changes/r9/orders`] = () => [200, { ...rows[0], id: "r9" }];
  fireEvent.click(screen.getByRole("button", { name: "Save row" }));
  await waitFor(() => expect(patched()).toEqual([{ number: "Z-10" }]));
});

test("TAB-34: Previous survives a reload, and a link to a row opens it when its page is not shown", async () => {
  // The address of page 2 says where Previous goes, so a reload keeps it.
  navigate("/t/t1/workspaces/w1/tables/orders?page=NTA&back=-");
  show(<TableView root={root} name="orders" link="/t/t1/workspaces/w1" />);
  await screen.findByText("A-1");
  const previous = screen.getByRole("button", { name: "Previous" }) as HTMLButtonElement;
  expect(previous.disabled).toBe(false);
  fireEvent.click(previous);
  await waitFor(() => expect(lastRows().get("cursor")).toBeNull());
  expect(location.search).not.toContain("back=");
  cleanup();

  // A row that is not on the page shown is read by its ID.
  routes[`GET /api/v1${root}/row/r9/orders`] = () => [200, { ...rows[0], id: "r9", number: "Z-9" }];
  navigate("/t/t1/workspaces/w1/tables/orders?row=r9");
  show(<TableView root={root} name="orders" link="/t/t1/workspaces/w1" />);
  expect(await screen.findByLabelText("number")).toBeTruthy();
  expect((screen.getByLabelText("number") as HTMLInputElement).value).toBe("Z-9");
  cleanup();

  // One that is gone says so.
  routes[`GET /api/v1${root}/row/r8/orders`] = () => [
    404,
    { status: 404, detail: "The row was not found." },
  ];
  navigate("/t/t1/workspaces/w1/tables/orders?row=r8");
  show(<TableView root={root} name="orders" link="/t/t1/workspaces/w1" />);
  expect(await screen.findByText(/That row is gone/)).toBeTruthy();
  navigate("/t/t1/workspaces/w1/tables/orders");
});

test("TAB-37: a refused row save names the field, and a refused Add row keeps the file it uploaded", async () => {
  const refused = {
    status: 400,
    detail: "The row is not valid.",
    errors: [{ path: "/number", message: "is already used" }],
  };
  routes[`POST /api/v1${root}/row-changes/r1/orders`] = () => [400, refused];
  openOrderWithCustomerAndFile({});
  const number = await screen.findByLabelText("number", { selector: "input[name=number]" });
  fireEvent.input(number, { target: { value: "A-2" } });
  fireEvent.click(await screen.findByRole("button", { name: "Save row" }));
  // The message is under the field, not only in a toast.
  await waitFor(() =>
    expect(number.closest("div")?.textContent ?? "").toMatch(
      /number is already used|is already used/,
    ),
  );
  cleanup();
  history.replaceState(history.state, "", location.pathname);

  // Add row: the file is uploaded once, whatever the number of tries.
  const files: string[] = [];
  routes[`POST /api/v1${root}/files`] = () => {
    files.push("up");
    return [201, { id: "f1", name: "a.txt" }];
  };
  routes[`POST /api/v1${root}/rows/orders`] = () => [400, refused];
  openOrderWithCustomerAndFile({});
  history.replaceState(history.state, "", location.pathname);
  fireEvent.click(await screen.findByRole("button", { name: "Add row" }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.input(screen.getByLabelText("number", { selector: "input[name=number]" }), {
    target: { value: "A-9" },
  });
  const input = dialog.querySelector("input[type=file]") as HTMLInputElement;
  fireEvent.change(input, { target: { files: [new File(["x"], "a.txt")] } });
  fireEvent.submit(dialog.querySelector("form") as HTMLFormElement);
  await screen.findByText("The row is not valid.");
  fireEvent.submit(dialog.querySelector("form") as HTMLFormElement);
  await waitFor(() =>
    expect(
      calls.filter((call) => call.method === "POST" && call.url.endsWith("/rows/orders")),
    ).toHaveLength(2),
  );
  expect(files).toHaveLength(1);
});

test("item 28: a retired table with one row says '1 row is kept', not '1 rows'", async () => {
  routes[`GET /api/v1${root}/tables/orders`] = () => [
    200,
    { ...orders("code"), status: "retired", rowCount: 1 },
  ];
  show(<TableView root={root} name="orders" link="/t/t1/workspaces/w1" />);
  const notice = await screen.findByText(/This table is retired/);
  expect(notice.textContent).toContain("its 1 row is kept");
  expect(document.body.textContent).not.toContain("1 rows");
});

test("item 27: the row editor marks a required column required, and says 'optional' only of an optional one", async () => {
  history.replaceState(history.state, "", "?row=r1");
  show(<TableView root={root} name="orders" link="/t/t1/workspaces/w1" />);
  const required = await screen.findByLabelText("number", { selector: "input[name=number]" });
  const optional = await screen.findByLabelText("total", { selector: "input[name=total]" });
  const mark = (input: HTMLElement) =>
    input.closest("[class*=flex-col]")?.querySelector("label")?.parentElement?.textContent;
  expect(mark(required)).not.toContain("optional");
  expect(mark(optional)).toContain("optional");
});

test("item 29: Add row's file column is the inspector's button and name, not the browser's bare control", async () => {
  openOrderWithCustomerAndFile({});
  history.replaceState(history.state, "", location.pathname);
  fireEvent.click(await screen.findByRole("button", { name: "Add row" }));
  const dialog = await screen.findByRole("dialog");
  const input = dialog.querySelector("input[type=file]") as HTMLInputElement;
  expect(input.hidden).toBe(true);
  within(dialog).getByText("No file chosen");
  fireEvent.change(input, { target: { files: [new File(["x"], "a.txt")] } });
  await within(dialog).findByText("a.txt");
  fireEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
  within(dialog).getByText("No file chosen");
});

test("Phase 30 walk-fix F: a refusal with a code shown in Create table's dialog offers what the code means", async () => {
  routes[`GET /api/v1${root}/tables`] = () => [200, { items: [] }];
  routes[`PUT /api/v1${root}/drafts/codes`] = () => [
    409,
    { status: 409, code: "path_taken", detail: 'Something is already at "codes".' },
  ];
  show(<Tables root={root} link="/t/t1/workspaces/w1" />);
  fireEvent.click(
    (await screen.findAllByRole("button", { name: "Create table" }))[0] as HTMLElement,
  );
  const dialog = await screen.findByRole("dialog");
  fireEvent.input(within(dialog).getByLabelText("Name"), { target: { value: "codes" } });
  fireEvent.input(within(dialog).getByLabelText("First column"), { target: { value: "title" } });
  fireEvent.submit(dialog.querySelector("form") as HTMLFormElement);
  await within(dialog).findByText(/already at "codes"/);
  expect(within(dialog).getByRole("button", { name: "What does this mean?" })).toBeTruthy();
});

test("Phase 30 walk-fix F: a refusal with a code shown in Add row's sheet offers what the code means", async () => {
  routes[`POST /api/v1${root}/rows/orders`] = () => [
    409,
    { status: 409, code: "draft_changed", detail: "Someone else saved this since you opened it." },
  ];
  show(<TableView root={root} name="orders" link="/t/t1/workspaces/w1" />);
  fireEvent.click(await screen.findByRole("button", { name: "Add row" }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.input(screen.getByLabelText("number", { selector: "input[name=number]" }), {
    target: { value: "A-9" },
  });
  fireEvent.submit(dialog.querySelector("form") as HTMLFormElement);
  await within(dialog).findByText("Someone else saved this since you opened it.");
  expect(within(dialog).getByRole("button", { name: "What does this mean?" })).toBeTruthy();
});

test("m1fix: a file field with no file offers choosing one, and adding it asks nothing about a history", async () => {
  routes[`POST /api/v1${root}/files`] = () => [201, { id: "f2", name: "new.txt" }];
  routes[`POST /api/v1${root}/row-changes/r1/orders`] = (body) => [
    200,
    { ...rows[0], ...valuesOf(body) },
  ];
  openOrderWithCustomerAndFile({});
  await screen.findByLabelText("New file for attachment");
  expect(screen.queryByRole("button", { name: "Replace" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Remove" })).toBeNull();
  expect(screen.getByRole("button", { name: "Select a file" })).toBeTruthy();
  const input = screen.getByLabelText("New file for attachment") as HTMLInputElement;
  fireEvent.change(input, { target: { files: [new File(["hi"], "new.txt")] } });
  await waitFor(() => expect(patched()[0]).toEqual({ attachment: "f2" }));
  expect(screen.queryByText(/old file stays/)).toBeNull();
});

test("m1fix: Who sees rows says it is saved in rules mode as in owner mode, when the server answers with the keys in its own order", async () => {
  const saved = editable();
  const table = orders("ui");
  (table as { policy: unknown }).policy = { type: "open" };
  routes[`GET /api/v1${root}/tables/orders`] = () => [200, table];
  routes[`PUT /api/v1${root}/drafts/orders`] = (body) => {
    const policy = (body as { body: { policy: { rules?: { allow: string; when: object }[] } } })
      .body.policy;
    // The store keeps an object's keys in an order of its own: `when` comes before `allow`.
    table.policy = {
      type: "rules",
      rules: (policy.rules ?? []).map((rule) => ({ when: rule.when, allow: rule.allow })),
    } as never;
    return [200, { version: 4 }];
  };
  show(<TableView root={root} name="orders" link="/t/t1/workspaces/w1" />);
  fireEvent.click(await screen.findByRole("button", { name: "Definition" }));
  fireEvent.click(await screen.findByRole("radio", { name: /Rules decide/ }));
  fireEvent.click(screen.getByRole("button", { name: "Rule" }));
  fireEvent.click(screen.getByRole("button", { name: "Save who sees rows" }));
  await waitFor(() => expect(saved().body).toBeTruthy());
  expect(await screen.findByText("Saved. It applies from the next request.")).toBeTruthy();
  // It stays, after the screen has read the table again.
  await new Promise((done) => setTimeout(done, 300));
  expect(screen.getByText("Saved. It applies from the next request.")).toBeTruthy();
}, 15000);

test("m1fix: a table's description past 500 characters is refused at the field, in Create table and when it is edited, and is never cut", async () => {
  const long = "x".repeat(501);
  // Create table.
  routes[`GET /api/v1${root}/tables`] = () => [200, { items: [] }];
  routes[`PUT /api/v1${root}/drafts/visits`] = () => [201, {}];
  show(<Tables root={root} link="/t/t1/workspaces/w1" />);
  fireEvent.click(
    (await screen.findAllByRole("button", { name: "Create table" }))[0] as HTMLElement,
  );
  const dialog = await screen.findByRole("dialog");
  fireEvent.input(within(dialog).getByLabelText("Name"), { target: { value: "visits" } });
  fireEvent.input(within(dialog).getByLabelText("What it holds"), { target: { value: long } });
  fireEvent.input(within(dialog).getByLabelText("First column"), { target: { value: "title" } });
  fireEvent.submit(dialog.querySelector("form") as HTMLFormElement);
  expect(await within(dialog).findByText("Use at most 500 characters. This is 501.")).toBeTruthy();
  expect(calls.some((call) => call.method === "PUT")).toBe(false);
  cleanup();

  // Editing it from Definition.
  const saved = editable();
  show(<TableView root={root} name="orders" link="/t/t1/workspaces/w1" />);
  fireEvent.click(await screen.findByRole("button", { name: "Definition" }));
  fireEvent.click(await screen.findByRole("button", { name: "Describe the table" }));
  const asked = await screen.findByRole("dialog");
  fireEvent.change(within(asked).getByRole("textbox"), { target: { value: long } });
  expect(await within(asked).findByText("Use at most 500 characters. This is 501.")).toBeTruthy();
  expect((within(asked).getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(
    true,
  );
  expect(saved()).toBeUndefined();
}, 20000);

test("round 5: on a phone a source's buttons sit under its name, from the left, in the column that has the room, and wrap there", async () => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  routes[`GET /api/v1${root}/data-source-bindings`] = () => [
    200,
    {
      items: [
        {
          path: "erp",
          description: "The ERP",
          bound: true,
          defined: true,
          config: { host: "erp.internal", database: "erp", user: "reader" },
          hasPassword: true,
          health: null,
        },
      ],
    },
  ];
  show(<Sources root={root} link="/t/t1/workspaces/w1" />);
  const test = await screen.findByRole("button", { name: "Test" });
  // In the first cell, where the name is, not in a column of their own past the edge.
  const cell = test.closest("td") as HTMLElement;
  expect(cell.parentElement?.firstElementChild).toBe(cell);
  const actions = test.closest("[data-row-actions]") as HTMLElement;
  expect(actions.className).toContain("flex-wrap");
  expect(actions.className).toContain("justify-start");
  expect(actions.className).not.toContain("justify-end");
  // That column keeps room for the widest button (14rem), and the table has no column of actions.
  expect(screen.getByRole("columnheader", { name: "Source" }).className).toContain("w-[14rem]");
  expect(screen.queryByRole("columnheader", { name: "Actions" })).toBeNull();
});

test("p31 fc: a source page whose read answers only 'Internal Server Error' while it encrypts says the server may not support encryption", async () => {
  routes[`GET /api/v1${root}/data-source-tables/erp`] = () => [
    500,
    { status: 500, title: "Internal Server Error" },
  ];
  routes[`GET /api/v1${root}/data-source-bindings`] = () => [
    200,
    {
      items: [
        {
          path: "erp",
          bound: true,
          config: { host: "h", database: "d", user: "u", ssl: true },
          hasPassword: true,
          health: null,
        },
      ],
    },
  ];
  show(<SourceView root={root} path="erp" link="/t/t1/workspaces/w1" />);
  await screen.findByText(/does not support encrypted connections|may not support encrypted/);
  expect(document.body.textContent).not.toContain("Internal Server Error");
});

test("a table in code is taken over in the console, after saying what that means, and then edited", async () => {
  const body = { columns: { number: { type: "text", required: true } } };
  // Taken over by a draft: the table stays the repository's until the draft is deployed, and is
  // edited here as that draft.
  let drafted = false;
  routes[`GET /api/v1${root}/tables/orders`] = () => [200, orders("code")];
  routes[`GET /api/v1${root}`] = () => [200, { id: "w1", type: "dev" }];
  routes[`GET /api/v1${root}/resources/orders`] = () => [200, { body }];
  routes[`GET /api/v1${root}/drafts`] = () => [
    200,
    {
      items: drafted
        ? [{ path: "orders", kind: "table", deleted: false, revision: 1, change: "take_over" }]
        : [],
    },
  ];
  routes[`GET /api/v1${root}/drafts/orders`] = () =>
    drafted
      ? [
          200,
          { path: "orders", kind: "table", schemaVersion: 1, deleted: false, revision: 1, body },
        ]
      : [404, { status: 404, detail: "none" }];
  routes[`PUT /api/v1${root}/drafts/orders`] = () => {
    drafted = true;
    return [200, { path: "orders", revision: 1 }];
  };
  show(<TableView root={root} name="orders" link="/t/t1/workspaces/w1" />);
  fireEvent.click(await screen.findByRole("button", { name: "Definition" }));
  expect(screen.queryByRole("button", { name: "Add column" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Take over…" }));
  const dialog = await screen.findByRole("dialog");
  expect(dialog.textContent).toContain("the console owns it");
  expect(dialog.textContent).toContain("Remove its definition from the code");
  expect(dialog.textContent).toContain("volvel pull");
  expect(dialog.textContent).toContain('ctx.table("orders")');
  // Nothing is saved until it is confirmed.
  expect(calls.some((call) => call.method === "PUT")).toBe(false);
  fireEvent.click(within(dialog).getByRole("button", { name: "Take over" }));
  await waitFor(() =>
    expect(calls.find((call) => call.method === "PUT")?.body).toEqual({
      kind: "table",
      schemaVersion: 1,
      body,
    }),
  );
  expect(await screen.findByRole("button", { name: "Add column" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Take over…" })).toBeNull();
});

test("a table in code cannot be taken over in a production workspace", async () => {
  routes[`GET /api/v1${root}`] = () => [200, { id: "w1", type: "production" }];
  show(<TableView root={root} name="orders" link="/t/t1/workspaces/w1" />);
  fireEvent.click(await screen.findByRole("button", { name: "Definition" }));
  await screen.findByText("Read-only. The repository owns this table; change it there.");
  expect(screen.queryByRole("button", { name: "Take over…" })).toBeNull();
});

test("a table's description that names a column between backticks shows it as code, in the list", async () => {
  routes[`GET /api/v1${root}/tables`] = () => [
    200,
    {
      items: [
        {
          name: "clients",
          status: "active",
          managedIn: "ui",
          description: "Pet owners. `code` is what their account holds.",
          columnCount: 1,
          rowCount: 3,
          policy: { type: "open" },
        },
      ],
    },
  ];
  show(<Tables root={root} link="/t/t1/workspaces/w1" />);
  await screen.findByRole("link", { name: "clients" });
  expect(await screen.findByText("code", { selector: "code" })).toBeTruthy();
  expect(document.body.textContent).not.toContain("`");
});

test("#272: a table with a draft says so, what it changes and what deploying hides, and shows the draft's definition", async () => {
  routes[`GET /api/v1${root}/tables/orders`] = () => [200, orders("ui")];
  routes[`GET /api/v1${root}/drafts`] = () => [
    200,
    {
      items: [
        {
          path: "orders",
          kind: "table",
          deleted: false,
          revision: 2,
          change: "update",
          about: ["Adds the column shelf.", "Retires the column total; its data is kept."],
        },
      ],
    },
  ];
  routes[`GET /api/v1${root}/drafts/orders`] = () => [
    200,
    {
      path: "orders",
      kind: "table",
      schemaVersion: 1,
      deleted: false,
      revision: 2,
      body: {
        columns: { number: { type: "text" }, owner_id: { type: "uuid" }, shelf: { type: "text" } },
        policy: { type: "owner", column: "owner_id" },
      },
    },
  ];
  routes[`GET /api/v1${root}/changes/preview`] = () => [
    200,
    {
      possible: true,
      refusal: null,
      summary: {
        cautions: [
          { path: "orders", message: "The column total of orders holds a value in 2 rows." },
        ],
      },
    },
  ];
  show(<TableView root={root} name="orders" link="/t/t1/workspaces/w1" />);
  // Over the rows it is one line, which opens the definition, where the draft is shown whole.
  const line = await screen.findByRole("region", { name: "Draft of this table" });
  expect(within(line).getByText("Draft waiting")).toBeTruthy();
  expect(within(line).queryByRole("button", { name: "Deploy" })).toBeNull();
  fireEvent.click(within(line).getByRole("button", { name: "Review the draft" }));
  const notice = await screen.findByRole("region", { name: "Draft of this table" });
  expect(await within(notice).findByText("Adds the column shelf.")).toBeTruthy();
  expect(within(notice).getByText("Adds the column shelf.")).toBeTruthy();
  expect(await within(notice).findByText(/holds a value in 2 rows/)).toBeTruthy();
  expect(within(notice).getByRole("button", { name: "Delete draft" })).toBeTruthy();
  expect(
    calls.some((call) => call.url.startsWith(`/api/v1${root}/changes/preview?paths=orders`)),
  ).toBe(true);
  // The definition is the draft's.
  expect((await screen.findAllByText("shelf")).length).toBeGreaterThan(0);
});

test("#272: a table only a draft makes shows its definition, and no rows", async () => {
  routes[`GET /api/v1${root}/tables/visits`] = () => [404, { status: 404, detail: "none" }];
  routes[`GET /api/v1${root}/drafts`] = () => [
    200,
    { items: [{ path: "visits", kind: "table", deleted: false, revision: 1, change: "create" }] },
  ];
  routes[`GET /api/v1${root}/drafts/visits`] = () => [
    200,
    {
      path: "visits",
      kind: "table",
      schemaVersion: 1,
      deleted: false,
      revision: 1,
      body: { description: "Who came in", columns: { pet: { type: "text" } } },
    },
  ];
  routes[`GET /api/v1${root}/changes/preview`] = () => [
    200,
    { possible: false, refusal: { detail: "Not yet.", errors: [] }, summary: null },
  ];
  show(<TableView root={root} name="visits" link="/t/t1/workspaces/w1" />);
  const notice = await screen.findByRole("region", { name: "Draft of this table" });
  expect(within(notice).getByText("Draft, never deployed")).toBeTruthy();
  expect(await within(notice).findByText(/It cannot be deployed yet\./)).toBeTruthy();
  expect((await screen.findAllByText("pet")).length).toBeGreaterThan(0);
  expect(screen.queryByRole("button", { name: "Rows" })).toBeNull();
  expect(screen.queryByText("Where it is stored")).toBeNull();
  expect(calls.some((call) => call.url.includes("/rows/visits"))).toBe(false);
});

test("#269: a proposal for an open table is applied as one saved step to undo, and refused when the part changed", async () => {
  const body = {
    columns: {
      number: { type: "text", required: true, unique: true },
      total: { type: "number", default: 0 },
      owner_id: { type: "uuid" },
    },
    policy: { type: "owner", column: "owner_id" },
  };
  const proposal = (before: unknown): DraftProposal => ({
    kind: "table",
    path: "orders",
    file: "orders.table.yaml",
    before: "",
    after: "",
    beforeLabel: "Deployed",
    afterLabel: "The assistant's draft",
    base: { revision: null, create: false },
    parts: ["columns/total"],
    body: {
      before: { columns: { total: before } },
      after: { columns: { total: { type: "number", default: 5 } } },
    },
    link: "",
  });
  routes[`GET /api/v1${root}/tables/orders`] = () => [200, orders("ui")];
  routes[`GET /api/v1${root}/resources/orders`] = () => [200, { body }];
  routes[`PUT /api/v1${root}/drafts/orders`] = () => [200, { revision: 2 }];
  show(<TableView root={root} name="orders" link="/t/t1/workspaces/w1" />);
  fireEvent.click(await screen.findByRole("button", { name: "Definition" }));
  await waitFor(() => expect(openEditorFor("table", "orders")).toBe(true));
  // Its draft base is read before a proposal can be checked against it.
  await waitFor(() =>
    expect(calls.some((call) => call.url.endsWith("/resources/orders"))).toBe(true),
  );
  await new Promise((resolve) => setTimeout(resolve, 50));

  let result: unknown;
  await act(async () => {
    result = await applyInEditor(proposal({ type: "number", default: 1 }));
  });
  expect(result).toMatchObject({ applied: false, reason: "changed" });
  expect(calls.some((call) => call.method === "PUT")).toBe(false);

  await act(async () => {
    result = await applyInEditor(proposal({ type: "number", default: 0 }));
  });
  expect(result).toEqual({ applied: true });
  const put = calls.filter((call) => call.method === "PUT").at(-1)?.body as {
    body: { columns: Record<string, unknown> };
  };
  expect(put.body.columns.total).toEqual({ type: "number", default: 5 });
  expect(put.body.columns.number).toEqual(body.columns.number);
  await waitFor(() =>
    expect(screen.getByRole("button", { name: `Undo ${APPLIED_LABEL}` })).toBeTruthy(),
  );
});

test("#269: a table the console may not change refuses a proposal as read-only", async () => {
  show(<TableView root={root} name="orders" link="/t/t1/workspaces/w1" />);
  fireEvent.click(await screen.findByRole("button", { name: "Definition" }));
  await waitFor(() => expect(openEditorFor("table", "orders")).toBe(true));
  let result: unknown;
  await act(async () => {
    result = await applyInEditor({
      kind: "table",
      path: "orders",
      parts: ["description"],
      body: { before: null, after: { description: "x" } },
    } as unknown as DraftProposal);
  });
  expect(result).toMatchObject({ applied: false, reason: "read_only" });
});

test("New model reading this is offered only with resource:write (#494)", async () => {
  routes[`GET /api/v1${root}/allowed`] = () => [200, { allowed: [] }];
  show(<TableView root={root} name="orders" link="/t/t1/workspaces/w1" />);
  await screen.findByText("A-1");
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(screen.queryByRole("button", { name: "New model reading this" })).toBeNull();
  cleanup();
  routes[`GET /api/v1${root}/allowed`] = () => [200, { allowed: ["resource:write"] }];
  show(<TableView root={root} name="orders" link="/t/t1/workspaces/w1" />);
  expect(await screen.findByRole("button", { name: "New model reading this" })).toBeTruthy();
});

const clinic = {
  path: "erp",
  description: "The clinic's records",
  defined: true,
  bound: true,
  connector: "postgres",
  declaredConnector: "postgres",
  config: { host: "10.0.0.5", port: 5432, database: "clinic", user: "reader" },
  hasPassword: true,
  reach: "workers",
  pool: "clinic",
  readBy: { pool: "clinic", by: "binding" },
  workers: { online: false, lastSeenAt: null },
  health: {
    ok: false,
    state: "failing",
    problem: "It refused the login.",
    latencyMs: null,
    checkedAt: "2026-12-01T10:00:00.000Z",
  },
};

test("a source only workers reach says so, and is not checked, not failing, while none is online (#593)", async () => {
  routes[`GET /api/v1${root}/data-source-bindings`] = () => [200, { items: [clinic] }];
  show(<Sources root={root} link="/t/t1/workspaces/w1" />);
  // Which pool reads it, linked to the pool on the Workers page, and that none is online (#600).
  const pool = await screen.findByRole("link", { name: 'the "clinic" pool' });
  expect(pool.getAttribute("href")).toBe("/t/t1/workers?pool=clinic");
  const readBy = pool.closest("[data-read-by]") as HTMLElement;
  expect(readBy.dataset.readBy).toBe("offline");
  expect(readBy.textContent).toBe(
    'Read by workers of the "clinic" pool · no worker has ever connected',
  );
  expect(screen.getByText("Not checked")).toBeTruthy();
  expect(screen.getByText('No worker of the "clinic" pool has ever connected.')).toBeTruthy();
  // What the check before found is said beside it.
  expect(screen.getByText("Failing before: It refused the login.")).toBeTruthy();
  expect(screen.queryByText("Failed")).toBeNull();
});

test("Change sends who reaches a source only when that changes, and says what happens next (#593)", async () => {
  routes[`GET /api/v1${root}/data-source-bindings`] = () => [
    200,
    { items: [{ ...clinic, reach: "instance", pool: null, workers: null, health: null }] },
  ];
  routes[`PUT /api/v1${root}/data-source-bindings/erp`] = () => [204, null];
  show(<Sources root={root} link="/t/t1/workspaces/w1" />);
  fireEvent.click(await screen.findByRole("button", { name: "Change" }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.change(within(dialog).getByLabelText("Reached by"), {
    target: { value: "workers" },
  });
  fireEvent.input(within(dialog).getByLabelText("Worker pool"), { target: { value: "clinic" } });
  fireEvent.submit(dialog.querySelector("form") as HTMLFormElement);
  await waitFor(() =>
    expect(calls.find((call) => call.method === "PUT")?.body).toMatchObject({
      reach: "workers",
      pool: "clinic",
    }),
  );
  expect(
    await screen.findByText(
      /From now on Volvel does not connect to it: a worker of the "clinic" pool/,
    ),
  ).toBeTruthy();
});

/** The routes of the clinic's source page, as a worker last read its tables. */
function clinicPage() {
  routes[`GET /api/v1${root}/data-source-bindings`] = () => [200, { items: [clinic] }];
  routes[`GET /api/v1${root}/data-source-tables/erp`] = () => [
    200,
    {
      reach: "workers",
      pool: "clinic",
      describedAt: new Date(Date.now() - 5 * 60_000).toISOString(),
      items: [
        {
          name: "visits",
          key: "id",
          writes: { insert: false, update: false, delete: false },
          readOnly: "Reached only through a worker: read-only.",
          columns: [
            { name: "id", type: "integer", required: true, hasDefault: false, writable: false },
            { name: "note", type: "text", required: false, hasDefault: false, writable: false },
          ],
        },
      ],
    },
  ];
  routes[`GET /api/v1${root}/data-source-reads/erp`] = () => [
    200,
    {
      bound: true,
      pool: "clinic",
      schema: "public",
      describedAt: null,
      items: [],
      gone: [],
      reading: null,
    },
  ];
}

test("a source only workers reach browses its rows as a worker reads them, read-only, said once (#594)", async () => {
  clinicPage();
  routes[`GET /api/v1${root}/source-rows/visits/erp`] = () => [
    200,
    { items: [{ id: 1, note: "Booster due" }], nextCursor: null },
  ];
  show(<SourceView root={root} path="erp" link="/t/t1/workspaces/w1" />);
  expect(await screen.findByText(/Tables as a worker of the "clinic" pool read them/)).toBeTruthy();
  expect(screen.getByRole("button", { name: /Read the tables again/ })).toBeTruthy();
  expect(await screen.findByText("Booster due")).toBeTruthy();
  expect(screen.getByRole("grid", { name: "Rows of visits" })).toBeTruthy();
  // Why nothing can be added, changed or deleted is said once, and nothing offers to.
  expect(screen.getAllByText("Reached only through a worker: read-only.")).toHaveLength(1);
  expect(screen.queryByRole("button", { name: /Add row/ })).toBeNull();
  expect(screen.queryByRole("button", { name: /Keys/ })).toBeNull();
});

test("with no worker of the pool online, the page says so once, for the tables and the rows (#594, #600)", async () => {
  clinicPage();
  const words =
    'No worker of the "clinic" pool is online to read "erp" (none has ever connected). Start one, then try again.';
  routes[`GET /api/v1${root}/source-rows/visits/erp`] = () => [
    503,
    { status: 503, code: "no_worker", detail: words },
  ];
  // The read of its tables the rebind queued failed for want of a worker too.
  routes[`GET /api/v1${root}/data-source-reads/erp`] = () => [
    200,
    {
      bound: true,
      pool: "clinic",
      schema: "public",
      describedAt: null,
      items: [],
      gone: [],
      reading: {
        taskId: "k1",
        status: "failed",
        error:
          'No worker of the "clinic" pool answered in 30 seconds to read the data source "erp". Start a worker for it, then try again.',
        noWorker: true,
      },
    },
  ];
  show(<SourceView root={root} path="erp" link="/t/t1/workspaces/w1" />);
  await screen.findByRole("grid", { name: "Rows of visits" });
  await waitFor(() =>
    expect(calls.some((call) => call.url.includes("/source-rows/visits/erp"))).toBe(true),
  );
  await new Promise((resolve) => setTimeout(resolve, 50));
  // Said once: the pool's presence, with what is still shown and its age, and the way to the pool.
  const said = document.querySelectorAll('[data-worker-wait="no_worker"]');
  expect(said).toHaveLength(1);
  const notice = said[0] as HTMLElement;
  expect(notice.textContent).toContain(
    'No worker of the "clinic" pool is online (none has ever connected).',
  );
  expect(notice.textContent).toContain("Shown meanwhile: the tables as a worker read them");
  expect(
    within(notice).getByRole("link", { name: 'the "clinic" pool on Workers' }).getAttribute("href"),
  ).toBe("/t/t1/workers?pool=clinic");
  // Try again asks each of them again: the rows and the tables' read.
  const before = calls.length;
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await waitFor(() => {
    const again = calls.slice(before).map((call) => call.url);
    expect(again.some((url) => url.includes("/source-rows/visits/erp"))).toBe(true);
    expect(again.some((url) => url.endsWith("/data-source-bindings"))).toBe(true);
  });
  expect(screen.queryByRole("button", { name: /Add row/ })).toBeNull();
});

test("a worker online that does not answer in time: the rows say it in the server's words (#600)", async () => {
  clinicPage();
  routes[`GET /api/v1${root}/data-source-bindings`] = () => [
    200,
    {
      items: [
        { ...clinic, workers: { online: true, lastSeenAt: new Date().toISOString(), count: 1 } },
      ],
    },
  ];
  const words =
    'No worker of the "clinic" pool answered in 30 seconds to read the data source "erp". Start a worker for it, then try again.';
  routes[`GET /api/v1${root}/source-rows/visits/erp`] = () => [
    503,
    { status: 503, code: "no_worker", detail: words },
  ];
  show(<SourceView root={root} path="erp" link="/t/t1/workspaces/w1" />);
  expect(await screen.findByText(words, { exact: false })).toBeTruthy();
  expect(document.querySelectorAll('[data-worker-wait="no_worker"]')).toHaveLength(1);
  // The page says who reads it, and that one is online.
  expect(document.querySelector('[data-read-by="online"]')?.textContent).toBe(
    'Read by workers of the "clinic" pool · 1 online',
  );
});

test("a page of rows waited for past a second says who is asked, then shows the rows (#600)", async () => {
  clinicPage();
  routes[`GET /api/v1${root}/data-source-bindings`] = () => [
    200,
    {
      items: [
        { ...clinic, workers: { online: true, lastSeenAt: new Date().toISOString(), count: 1 } },
      ],
    },
  ];
  routes[`GET /api/v1${root}/source-rows/visits/erp`] = () =>
    new Promise((resolve) =>
      setTimeout(
        () => resolve([200, { items: [{ id: 1, note: "Booster due" }], nextCursor: null }]),
        1600,
      ),
    );
  show(<SourceView root={root} path="erp" link="/t/t1/workspaces/w1" />);
  await screen.findByRole("grid", { name: "Rows of visits" });
  expect(screen.queryByText('Asking a worker of the "clinic" pool…')).toBeNull();
  expect(
    (await screen.findAllByText('Asking a worker of the "clinic" pool…')).length,
  ).toBeGreaterThan(0);
  expect(await screen.findByText("Booster due")).toBeTruthy();
  expect(screen.queryByText('Asking a worker of the "clinic" pool…')).toBeNull();
});

test("a worker that could not reach the source says the source's words, and that it was the pool's worker (#600)", async () => {
  clinicPage();
  routes[`GET /api/v1${root}/data-source-bindings`] = () => [
    200,
    {
      items: [
        { ...clinic, workers: { online: true, lastSeenAt: new Date().toISOString(), count: 1 } },
      ],
    },
  ];
  routes[`GET /api/v1${root}/source-rows/visits/erp`] = () => [
    502,
    {
      status: 502,
      code: "source_refused",
      detail: 'The data source "erp" could not be reached: connection refused.',
    },
  ];
  show(<SourceView root={root} path="erp" link="/t/t1/workspaces/w1" />);
  const failed = await screen.findByRole("alert");
  expect(
    within(failed).getByText('A worker of the "clinic" pool tried to read erp, and could not'),
  ).toBeTruthy();
  expect(within(failed).getByText(/connection refused/)).toBeTruthy();
  expect(within(failed).getByRole("button", { name: "Try again" })).toBeTruthy();
});

test("a column gone since the tables were read offers to read them again (#594)", async () => {
  clinicPage();
  routes[`GET /api/v1${root}/source-rows/visits/erp`] = () => [
    409,
    {
      status: 409,
      code: "source_changed",
      detail:
        'A table or a column of "erp" is gone or changed since a worker last read its tables. Read the tables again, then try again.',
    },
  ];
  show(<SourceView root={root} path="erp" link="/t/t1/workspaces/w1" />);
  const failed = await screen.findByRole("alert");
  expect(within(failed).getByRole("button", { name: /Read the tables again/ })).toBeTruthy();
});

test("#854: a folder of derived tables shows its title, because the screen asks for the folders of models too", async () => {
  routes[`GET /api/v1${root}/tables`] = () => [
    200,
    {
      items: [
        {
          name: "revenue/monthly",
          status: "active",
          managedIn: "code",
          description: "Revenue by month.",
          columnCount: 2,
          rowCount: 12,
          policy: { type: "open" },
          builtBy: "revenue/monthly",
        },
      ],
    },
  ];
  // The server answers a folder for the kinds asked: a folder of models only when `model` is one.
  routes[`GET /api/v1${root}/folders`] = (_body, url) => [
    200,
    {
      items: (url.searchParams.get("kind") ?? "").split(",").includes("model")
        ? [
            {
              path: "revenue",
              name: "revenue",
              parent: "",
              title: "Revenue",
              description: null,
              icon: null,
              order: null,
              key: "k1",
              keptIn: "repository",
              draft: false,
              kinds: { model: { here: 1, total: 1, draftsHere: 0, draftsTotal: 0 } },
            },
          ]
        : [],
    },
  ];
  show(<Tables root={root} link="/t/t1/workspaces/w1" />);
  await screen.findByText("Revenue");
  expect(calls.some((one) => one.url.startsWith(`/api/v1${root}/folders?kind=table,model`))).toBe(
    true,
  );
});

test("#856: the inspector of a row that left the page shown closes, and asks first when it has edits", async () => {
  const later = { ...rows[0], id: "r3", number: "B-3" };
  routes[`GET /api/v1${root}/rows/orders`] = (_body, url) =>
    url.searchParams.get("cursor")
      ? [200, { items: [later], nextCursor: null }]
      : [200, { items: rows, nextCursor: "NTA" }];
  routes[`GET /api/v1${root}/row/r1/orders`] = () => [200, rows[0]];
  // A wide screen: the inspector is beside the grid, so Next stays in reach.
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("min-width"),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  navigate("/t/t1/workspaces/w1/tables/orders");
  show(<TableView root={root} name="orders" link="/t/t1/workspaces/w1" />);
  const value = () =>
    (
      screen.queryByLabelText("number", {
        selector: "input[name=number]",
      }) as HTMLInputElement | null
    )?.value;
  fireEvent.click(await screen.findByText("A-1"));
  await waitFor(() => expect(value()).toBe("A-1"));
  fireEvent.input(screen.getByLabelText("number", { selector: "input[name=number]" }), {
    target: { value: "A-1 changed" },
  });
  // On the next page, the row chosen is read by its ID, and stays shown with what was typed.
  fireEvent.click(screen.getByRole("button", { name: "Next" }));
  await screen.findByText("B-3");
  await waitFor(() =>
    expect(calls.some((call) => call.url === `/api/v1${root}/row/r1/orders`)).toBe(true),
  );
  expect(value()).toBe("A-1 changed");
  // The edit is asked about before closing: Stay keeps it open.
  const close = () => {
    const buttons = screen.getAllByRole("button", { name: "Close" });
    fireEvent.click(buttons[buttons.length - 1] as HTMLElement);
  };
  close();
  expect(await answer("Stay")).toContain("Your changes to this row are not saved.");
  await waitFor(() => expect(screen.queryByText("Leave without saving?")).toBeNull());
  expect(value()).toBe("A-1 changed");
  // Leave closes it, and the address loses the row.
  close();
  await answer("Leave");
  await waitFor(() => expect(value()).toBeUndefined());
  expect(new URLSearchParams(location.search).get("row")).toBeNull();
  navigate("/t/t1/workspaces/w1/tables/orders");
});

describe("two people who change the same value of a row (#1189)", () => {
  /** The table with a server that holds one row and compares, as the control plane does. */
  function twoPeople(start: Record<string, unknown> = {}) {
    openEmptyCells();
    const row: Record<string, unknown> = {
      ...rows[0],
      state: "open",
      tags: null,
      customer: null,
      due: null,
      paid: null,
      ...start,
    };
    routes[`GET /api/v1${root}/rows/orders`] = () => [
      200,
      { items: [{ ...row }], nextCursor: null },
    ];
    routes[`GET /api/v1${root}/row/r1/orders`] = () => [200, { ...row }];
    routes[`POST /api/v1${root}/row-changes/r1/orders`] = (body) => {
      const { values, from } = body as { values: typeof row; from: typeof row };
      const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
      const changed = Object.keys(values).filter(
        (name) => !same(row[name], from[name]) && !same(row[name], values[name]),
      );
      if (changed.length > 0)
        return [
          409,
          {
            status: 409,
            code: "row_changed",
            detail: "Someone else changed it. Nothing was saved.",
            errors: changed.map((name) => ({
              path: `/${name}`,
              message: "someone else changed this value",
            })),
          },
        ];
      Object.assign(row, values);
      return [200, { ...row }];
    };
    return row;
  }
  const question = (title: string) => screen.findByRole("dialog", { name: title });
  const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
  const openNumber = async () => {
    fireEvent.doubleClick(await firstRowCell("number"));
    return (await screen.findByLabelText("number", { selector: "td textarea" })) as HTMLElement;
  };
  const typeNumber = async (value: string) => {
    const box = await openNumber();
    fireEvent.change(box, { target: { value } });
    return box;
  };

  test("a cell asks which value to keep, and saves mine from the value that was shown", async () => {
    const row = twoPeople();
    const box = await typeNumber("mine");
    row.number = "theirs";
    fireEvent.blur(box);
    const asked = await question("Someone else changed number too");
    expect(asked.textContent).toContain("Their valuetheirsYour valuemine");
    expect(row.number).toBe("theirs");
    press("Save mine");
    await waitFor(() => expect(row.number).toBe("mine"));
    expect(changes()).toEqual([
      { values: { number: "mine" }, from: { number: "A-1" } },
      { values: { number: "mine" }, from: { number: "theirs" } },
    ]);
    expect(await screen.findByText("mine")).toBeTruthy();
  });

  test("a cell keeps theirs, and shows it", async () => {
    const row = twoPeople();
    const box = await typeNumber("mine");
    row.number = "theirs";
    fireEvent.blur(box);
    await question("Someone else changed number too");
    press("Keep theirs");
    expect(await screen.findByText("theirs")).toBeTruthy();
    expect(changes()).toHaveLength(1);
    expect(screen.queryByLabelText("number", { selector: "td textarea" })).toBeNull();
  });

  test("a question closed without an answer saves nothing, and what was typed stays", async () => {
    const row = twoPeople();
    const box = await typeNumber("mine");
    row.number = "theirs";
    fireEvent.blur(box);
    fireEvent.keyDown(await question("Someone else changed number too"), { key: "Escape" });
    await screen.findByText("Someone else changed it. Nothing was saved.");
    const still = screen.getByLabelText("number", { selector: "td textarea" });
    expect((still as HTMLTextAreaElement).value).toBe("mine");
    // The keyboard goes on in the cell.
    await waitFor(() => expect(document.activeElement).toBe(still));
    expect(row.number).toBe("theirs");
  });

  test("a row read again while someone types does not hide that it changed", async () => {
    const row = twoPeople();
    const box = await typeNumber("mine");
    row.number = "theirs";
    const before = calls.length;
    await act(async () => invalidatePrefix(""));
    await waitFor(() => expect(calls.length).toBeGreaterThan(before));
    await act(async () => {});
    fireEvent.blur(box);
    await question("Someone else changed number too");
    expect(row.number).toBe("theirs");
  });

  test("a third change, made while the question is open, is asked about too", async () => {
    const row = twoPeople();
    const box = await typeNumber("mine");
    row.number = "theirs";
    fireEvent.blur(box);
    await question("Someone else changed number too");
    row.number = "a third";
    press("Save mine");
    await waitFor(async () =>
      expect((await question("Someone else changed number too")).textContent).toContain("a third"),
    );
    expect(row.number).toBe("a third");
  });

  test("keeping theirs shows what a third person saved while the question was open", async () => {
    const row = twoPeople();
    const box = await typeNumber("mine");
    row.number = "theirs";
    fireEvent.blur(box);
    await question("Someone else changed number too");
    row.number = "a third";
    // The list of rows is read again meanwhile, and has it already.
    await readAgain();
    press("Keep theirs");
    await waitFor(() => expect(screen.queryByText("Your value")).toBeNull());
    expect(await screen.findByText("a third")).toBeTruthy();
    expect(screen.queryByText("theirs")).toBeNull();
    expect(row.number).toBe("a third");
  });

  test("a choice and a reference are asked about by their names", async () => {
    const row = twoPeople();
    fireEvent.doubleClick(await firstRowCell("state"));
    const select = await screen.findByLabelText("state");
    row.state = null;
    fireEvent.change(select, { target: { value: "closed" } });
    expect((await question("Someone else changed state too")).textContent).toContain(
      "Their valueEmptyYour valueClosed",
    );
    press("Keep theirs");
    await waitFor(() => expect(screen.queryByText("Your value")).toBeNull());

    routes[`GET /api/v1${root}/row/c1/customers`] = () => [200, { id: "c1", name: "Zelda Corp" }];
    routes[`GET /api/v1${root}/row/c2/customers`] = () => [200, { id: "c2", name: "Ganon Ltd" }];
    fireEvent.doubleClick(await firstRowCell("customer"));
    const dialog = await screen.findByRole("dialog", { name: "Change customer" });
    const picker = within(dialog).getByRole("combobox");
    fireEvent.click(picker);
    fireEvent.keyDown(picker, { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("option", { name: "Zelda Corp" }));
    row.customer = "c2";
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    const asked = await question("Someone else changed customer too");
    await waitFor(() =>
      expect(asked.textContent).toContain("Their valueGanon LtdYour valueZelda Corp"),
    );
  });

  test("the inspector saves the other fields with both answers", async () => {
    const row = twoPeople();
    navigate("/t/t1/workspaces/w1/tables/orders?row=r1");
    const field = (name: string) =>
      screen.findByLabelText(name, { selector: `input[name=${name}]` });
    fireEvent.input(await field("number"), { target: { value: "mine" } });
    fireEvent.input(await field("total"), { target: { value: "77" } });
    row.number = "theirs";
    press("Save row");
    const asked = await question("Someone else changed number too");
    expect(asked.textContent).toContain("Your other changes are saved with both answers.");
    expect(row.total).toBe(10);
    press("Keep theirs");
    await waitFor(() => expect(row).toMatchObject({ number: "theirs", total: 77 }));
    await waitFor(async () =>
      expect(((await field("number")) as HTMLInputElement).value).toBe("theirs"),
    );
    navigate("/t/t1/workspaces/w1/tables/orders");
  });

  test("the inspector compares with the value the field began from, not the one read since", async () => {
    const row = twoPeople();
    navigate("/t/t1/workspaces/w1/tables/orders?row=r1");
    const field = (name: string) =>
      screen.findByLabelText(name, { selector: `input[name=${name}]` });
    fireEvent.input(await field("number"), { target: { value: "mine" } });
    row.number = "theirs";
    const before = calls.length;
    await act(async () => invalidatePrefix(""));
    await waitFor(() => expect(calls.length).toBeGreaterThan(before));
    await act(async () => {});
    press("Save row");
    await question("Someone else changed number too");
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByText("Your value")).toBeNull());
    expect(((await field("number")) as HTMLInputElement).value).toBe("mine");
    expect(row.number).toBe("theirs");
    expect(screen.queryByText("Row saved.")).toBeNull();
    navigate("/t/t1/workspaces/w1/tables/orders");
  });
});

/** A table sorted by number, down, whose rows the test changes while a cell is open. */
function openSorted() {
  const table = {
    items: [
      { ...rows[0], number: "Z-9" },
      { ...rows[1], number: "M-5" },
    ] as object[],
  };
  routes[`GET /api/v1${root}/tables/orders`] = () => [200, orders("ui")];
  routes[`GET /api/v1${root}/rows/orders`] = () => [200, { items: table.items, nextCursor: null }];
  show(<TableView root={root} name="orders" link="/t/t1/workspaces/w1" />);
  return table;
}
const inCell = { selector: "td textarea" };
const typeInCell = async (was: string, now: string) => {
  fireEvent.doubleClick(await screen.findByText(was));
  const box = (await screen.findByLabelText("number", inCell)) as HTMLTextAreaElement;
  fireEvent.change(box, { target: { value: now } });
  return box;
};
const readAgain = async () => {
  await act(async () => invalidatePrefix(""));
  await act(() => new Promise((done) => setTimeout(done, 50)));
};

test("the open cell stays with its row when the rows change places", async () => {
  const table = openSorted();
  for (const id of ["r1", "r2"])
    routes[`POST /api/v1${root}/row-changes/${id}/orders`] = (body) => {
      const held = table.items.find((one) => (one as { id: string }).id === id) as object;
      return [200, Object.assign(held, valuesOf(body))];
    };
  const box = await typeInCell("M-5", "M-5 half");
  // The other row is saved with a value that puts it last.
  const [first, second] = table.items as [object, object];
  table.items = [second, { ...first, number: "A-0" }];
  await readAgain();
  await screen.findByText("A-0");
  expect(screen.getAllByLabelText("number", inCell)).toEqual([box]);
  expect(box.closest("tr")?.getAttribute("aria-rowindex")).toBe("3");
  fireEvent.change(box, { target: { value: "M-5 half, typed on" } });
  fireEvent.blur(box);
  await waitFor(() => expect(patched()).toEqual([{ number: "M-5 half, typed on" }]));
  expect(calls.find((call) => call.url.includes("/row-changes/"))?.url).toContain("/r2/");
  // The focus goes to the cell where it is now.
  await waitFor(() => expect(document.activeElement?.textContent).toBe("M-5 half, typed on"));
  expect(document.activeElement?.getAttribute("data-cell")).toMatch(/^1:/);
});

test("a cell whose row leaves the list says what was not saved, and the keys work on", async () => {
  const table = openSorted();
  await typeInCell("M-5", "typed and not saved");
  table.items = table.items.slice(0, 1);
  await readAgain();
  expect(
    await screen.findByText(
      "Your change to number was not saved, because its row is not in this list any more. You entered: typed and not saved",
    ),
  ).toBeTruthy();
  expect(screen.getByRole("button", { name: "Copy what I entered" })).toBeTruthy();
  expect(patched()).toEqual([]);
  // The grid does not wait for the cell that is gone.
  await waitFor(() => expect(document.activeElement?.getAttribute("data-cell")).toMatch(/^1:/));
  fireEvent.keyDown(document.activeElement as Element, { key: "Enter" });
  expect(((await screen.findByLabelText("number", inCell)) as HTMLTextAreaElement).value).toBe(
    "Z-9",
  );
});

test("a long text that was not saved comes back whole where the browser gives no clipboard", async () => {
  const table = openSorted();
  const long = `${"many words ".repeat(20)}and the end`;
  await typeInCell("M-5", long);
  table.items = table.items.slice(0, 1);
  await readAgain();
  expect(screen.queryByText(/and the end/)).toBeNull();
  vi.spyOn(navigator.clipboard, "writeText").mockRejectedValueOnce(new Error("no"));
  fireEvent.click(await screen.findByRole("button", { name: "Copy what I entered" }));
  expect(await screen.findByText(/^Your change to number.*and the end$/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Copy what I entered" })).toBeNull();
});

test("a cell that was only opened says nothing when its row leaves the list", async () => {
  const table = openSorted();
  fireEvent.doubleClick(await screen.findByText("M-5"));
  await screen.findByLabelText("number", inCell);
  table.items = table.items.slice(0, 1);
  await readAgain();
  expect(screen.queryByText(/was not saved/)).toBeNull();
});

test.each([
  [200, 0],
  [404, 1],
])(
  "a row that leaves the list while its cell is saved: answered %i, it is said %i times",
  async (status, times) => {
    const table = openSorted();
    let go: () => void = () => {};
    routes[`POST /api/v1${root}/row-changes/r2/orders`] = async (body) => {
      await new Promise<void>((done) => {
        go = done;
      });
      return status === 200
        ? [200, { ...rows[1], ...valuesOf(body) }]
        : [404, { status: 404, detail: "The row was not found." }];
    };
    fireEvent.blur(await typeInCell("M-5", "on its way"));
    await waitFor(() => expect(patched()).toHaveLength(1));
    table.items = table.items.slice(0, 1);
    await readAgain();
    expect(screen.queryByText(/was not saved/)).toBeNull();
    await act(async () => go());
    await act(() => new Promise((done) => setTimeout(done, 50)));
    expect(screen.queryAllByText(/You entered: on its way/)).toHaveLength(times);
  },
);

test("a choice that was not saved is said by its name when its row leaves the list", async () => {
  openEmptyCells();
  fireEvent.doubleClick(await firstRowCell("state"));
  const select = (await screen.findByLabelText("state")) as HTMLSelectElement;
  fireEvent.keyDown(select, { key: "ArrowDown" });
  fireEvent.change(select, { target: { value: "closed" } });
  routes[`GET /api/v1${root}/rows/orders`] = () => [200, { items: [], nextCursor: null }];
  await readAgain();
  expect(await screen.findByText(/^Your change to state was not saved.*Closed$/)).toBeTruthy();
});

/** Everything that was written to a row, in any way. */
const written = () =>
  calls.filter((call) => call.method !== "GET" && /\/rows?(-changes)?\//.test(call.url));

test.each([
  ["tags", ["rush"], ["gift"]],
  ["due", "2026-01-01", "2026-02-02"],
  ["customer", "c1", "c2"],
])(
  "the dialog of %s saved as it was opened leaves another person's change alone (#1189)",
  async (name, was, theirs) => {
    openEmptyCells();
    let value: unknown = was;
    routes[`GET /api/v1${root}/rows/orders`] = () => [
      200,
      {
        items: [{ ...rows[0], tags: null, due: null, customer: null, [name]: value }],
        nextCursor: null,
      },
    ];
    await readAgain();
    await waitFor(async () => expect((await firstRowCell(name)).textContent).not.toBe("empty"));
    fireEvent.doubleClick(await firstRowCell(name));
    const dialog = await screen.findByRole("dialog", { name: `Change ${name}` });
    value = theirs;
    await readAgain();
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(written()).toEqual([]);
  },
);

test("a field of the row put back as it was is not saved, and shows what the row holds now (#1189)", async () => {
  const table = openSorted();
  table.items = [{ ...rows[0], number: "A-1" }];
  navigate("/t/t1/workspaces/w1/tables/orders?row=r1");
  await readAgain();
  const field = (await screen.findByLabelText("number", {
    selector: "input[name=number]",
  })) as HTMLInputElement;
  fireEvent.input(field, { target: { value: "A-1x" } });
  table.items = [{ ...rows[0], number: "THEIRS" }];
  await readAgain();
  expect(field.value).toBe("A-1x");
  fireEvent.input(field, { target: { value: "A-1" } });
  // Nothing jumps under the person's hands: the field changes when they leave it.
  expect(field.value).toBe("A-1");
  const save = screen.getByRole("button", { name: "Save row" }) as HTMLButtonElement;
  expect(save.disabled).toBe(true);
  fireEvent.submit(field.closest("form") as HTMLFormElement);
  fireEvent.blur(field);
  await waitFor(() => expect(field.value).toBe("THEIRS"));
  expect(written()).toEqual([]);
  navigate("/t/t1/workspaces/w1/tables/orders");
});

test.each([
  ["a 500", () => [500, { status: 500, detail: "The server failed." }]],
  [
    "no network",
    () => {
      throw new TypeError("Failed to fetch");
    },
  ],
])("a choice whose save fails says so in the cell: %s", async (_name, answered) => {
  openEmptyCells();
  routes[`POST /api/v1${root}/row-changes/r1/orders`] = answered as never;
  fireEvent.doubleClick(await firstRowCell("state"));
  const select = (await screen.findByLabelText("state")) as HTMLSelectElement;
  fireEvent.change(select, { target: { value: "closed" } });
  const alert = await within(select.closest("td") as HTMLElement).findByRole("alert");
  expect(alert.textContent).toMatch(/The server failed|Failed to fetch|could not be reached/i);
  expect(patched()).toHaveLength(1);
});

test("a later page whose rows are gone says so, not that the table has no rows", async () => {
  routes[`GET /api/v1${root}/rows/orders`] = (_body, url) => [
    200,
    url?.searchParams.has("cursor") ? { items: [] } : { items: rows, nextCursor: "NTA" },
  ];
  show(<TableView root={root} name="orders" link="/t/t1/workspaces/w1" />);
  await screen.findByText("A-1");
  fireEvent.click(screen.getByRole("button", { name: "Next" }));
  await screen.findByText("This page has no rows.");
  expect(screen.queryByText("This table has no rows yet.")).toBeNull();
});
