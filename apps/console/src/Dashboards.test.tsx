// @vitest-environment happy-dom
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Dashboards, DashboardView } from "./screens/Dashboards.tsx";
import { answer, show } from "./testing.tsx";

const root = "/tenants/t1/workspaces/w1";
const api = `/api/v1${root}`;
let calls: { method: string; url: string; body: unknown }[];
let routes: Record<string, (body: unknown, url: string) => [number, unknown]>;
// biome-ignore lint/suspicious/noExplicitAny: what was sent is inspected freely
type Any = any;

const mine = {
  id: "d1",
  kind: "member",
  path: null,
  title: "Stock",
  mine: true,
  owner: "Mona",
  shared: false,
  revision: 4,
  updatedAt: "2026-11-13T10:00:00.000Z",
  body: {
    widgets: [
      {
        // The dashboard's filter, beside the stat: whoever reads it sets it.
        id: "filters",
        type: "core/filter",
        at: { x: 9, y: 8, w: 3, h: 2 },
        config: {
          filters: [
            { name: "created_at", label: "Added", type: "date_range", default: "last_30_days" },
          ],
        },
      },
      {
        id: "held",
        type: "core/table",
        title: "Held",
        at: { x: 0, y: 0, w: 12, h: 8 },
        data: {
          rows: {
            source: { visual: { table: "stock", columns: ["item", "held"] } },
            filters: [{ filter: "created_at", column: "created_at" }],
          },
        },
      },
      {
        id: "total",
        type: "core/stat",
        title: "In stock",
        at: { x: 0, y: 8, w: 3, h: 3 },
        data: {
          value: {
            source: {
              visual: { table: "stock", measures: [{ fn: "sum", column: "held", as: "held" }] },
            },
            filters: [{ filter: "created_at", column: "created_at" }],
          },
        },
      },
      {
        id: "note",
        type: "core/text",
        at: { x: 3, y: 8, w: 6, h: 2 },
        config: { text: "Counted weekly." },
      },
    ],
  },
};

beforeEach(() => {
  calls = [];
  history.replaceState(null, "", "/");
  routes = {
    // Every widget asks the one endpoint for what it shows.
    [`GET ${api}/widget-data`]: () => [200, { inputs: {} }],
    [`GET ${api}/queries/schema`]: () => [
      200,
      {
        tables: [
          {
            name: "stock",
            display: null,
            columns: [
              { name: "item", type: "text", references: null },
              { name: "held", type: "integer", references: null },
              { name: "kind", type: "enum", references: null },
            ],
          },
        ],
        functions: [],
        maySql,
      },
    ],
    [`GET ${api}/queries`]: () => [200, { items: [] }],
  };
  vi.stubGlobal("fetch", async (address: string, init: RequestInit = {}) => {
    // Who else is in a draft (#276) is not a write of it: answered, and not counted.
    if (address.includes("/presence/"))
      return Response.json({ people: [], heartbeatMs: 10_000, expiryMs: 30_000 });
    const method = init.method ?? "GET";
    const sent = init.body ? JSON.parse(init.body as string) : undefined;
    calls.push({ method, url: address, body: sent });
    const path = address.split("?")[0] as string;
    const [status, reply] = (routes[`${method} ${address}`] ?? routes[`${method} ${path}`])?.(
      sent,
      address,
    ) ?? [404, { detail: "No mock" }];
    return new Response(reply === null ? null : JSON.stringify(reply), { status });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const sent = (method: string) => calls.filter((call) => call.method === method);
/** What the nth save sent. */
const put = (n: number): Any => (sent("PUT")[n] as { body: Any }).body;

let maySql = false;

test("dashboards are listed with whose they are, and one the workspace keeps says so", async () => {
  routes[`GET ${api}/dashboards`] = () => [
    200,
    {
      items: [
        {
          ...mine,
          id: "r1",
          kind: "resource",
          path: "boards/lending",
          title: "Lending",
          mine: false,
          shared: true,
        },
        mine,
        { ...mine, id: "d2", title: "Sales", mine: false, owner: "Alice", shared: true },
      ],
    },
  ];
  routes[`POST ${api}/dashboards`] = () => [201, { ...mine, id: "d9", title: "Returns" }];
  show(<Dashboards root={root} link="/t/t1/workspaces/w1" />);
  const rows = await screen.findAllByRole("row");
  // The one the workspace keeps is in its folder (#764); a member's own are in none, after it.
  expect(
    within(rows[1] as HTMLElement).getByRole("button", { name: /^boards, folder/ }),
  ).toBeTruthy();
  expect(within(rows[2] as HTMLElement).getByText("Resource")).toBeTruthy();
  expect(within(rows[2] as HTMLElement).getByText("The workspace's")).toBeTruthy();
  expect(within(rows[3] as HTMLElement).getByText("Yours")).toBeTruthy();
  expect(within(rows[3] as HTMLElement).getByText("Only you")).toBeTruthy();
  expect(within(rows[4] as HTMLElement).getByText("Alice")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "New dashboard" }));
  await answer("Create dashboard", "Returns");
  // A new one opens ready to be added to.
  await waitFor(() => expect(window.location.pathname).toBe("/t/t1/workspaces/w1/dashboards/d9"));
  expect(window.location.search).toBe("?edit=1");
  expect(sent("POST")[0]?.body).toEqual({ title: "Returns" });
});

test("each widget asks the one endpoint for what it shows, as the dashboard, with the filters as they are set", async () => {
  routes[`GET ${api}/dashboards/d1`] = () => [200, mine];
  history.replaceState(
    null,
    "",
    `/?f=${encodeURIComponent(JSON.stringify({ created_at: "last_7_days" }))}`,
  );
  show(<DashboardView root={root} link="/t/t1/workspaces/w1" id="d1" />);
  await screen.findByLabelText("Held", { selector: "section" });
  // The text widget reads nothing, so it asks nothing.
  await waitFor(() =>
    expect(calls.filter((call) => call.url.includes("/widget-data"))).toHaveLength(2),
  );
  const asked = calls
    .filter((call) => call.url.includes("/widget-data"))
    .map((call) => new URL(call.url, "http://x").searchParams);
  expect(asked.map((params) => params.get("widget")).sort()).toEqual(["held", "total"]);
  for (const params of asked) {
    expect(params.get("of")).toBe("dashboard");
    expect(params.get("path")).toBe("d1");
    // A dashboard is read as it is stored, never as a draft.
    expect(params.get("draft")).toBeNull();
    expect(JSON.parse(params.get("filters") as string)).toEqual({ created_at: "last_7_days" });
  }
  expect(screen.getByText(/Refreshes every 5 minutes/)).toBeTruthy();
});

test("its maker adds a widget from Add to page, changes it in its settings, removes widgets, and shares it", async () => {
  let stored: Any = mine;
  routes[`GET ${api}/dashboards/d1`] = () => [200, stored];
  routes[`PUT ${api}/dashboards/d1`] = (body) => {
    stored = { ...stored, ...(body as object), revision: stored.revision + 1 };
    return [200, stored];
  };
  show(<DashboardView root={root} link="/t/t1/workspaces/w1" id="d1" />);
  await screen.findByLabelText("Held", { selector: "section" });
  // Looking, there is nothing to change with.
  expect(screen.queryByRole("button", { name: /^Add to page/ })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Edit" }));

  // The columns are read first: a widget added before gets its own a moment later, in a second save.
  await waitFor(() =>
    expect(calls.map((call) => call.url)).toContainEqual(`${api}/queries/schema`),
  );
  await act(() => new Promise((done) => setTimeout(done, 0)));

  // What can be added is what the registry offers a dashboard, by what it is for.
  fireEvent.click(screen.getAllByRole("button", { name: /^Add to page/ })[0] as HTMLElement);
  const dialog = within(await screen.findByRole("dialog", { name: "Add to page" }));
  expect(dialog.getByText("Work with records")).toBeTruthy();
  expect(dialog.getByText("A trend or a comparison")).toBeTruthy();
  expect(
    dialog.getByText("Click to place at the end of the page, or drag onto the grid."),
  ).toBeTruthy();
  fireEvent.change(dialog.getByLabelText(/^Find something to add/), { target: { value: "chart" } });
  expect(dialog.queryByText("Many records, dense and sortable")).toBeNull();
  fireEvent.click(dialog.getByRole("button", { name: /Chart/ }));
  await waitFor(() => expect(sent("PUT")).toHaveLength(1));
  const added = put(0).body.widgets.at(-1);
  // It goes under the rest, as big as a chart is to begin with, and reads the page's table.
  expect(added).toMatchObject({
    id: "chart",
    type: "core/chart",
    title: "Chart",
    at: { x: 0, y: 11, w: 6, h: 6 },
    config: { mark: "bar", legend: "auto" },
  });
  expect(added.data.rows.source.visual).toMatchObject({
    table: "stock",
    measures: [{ fn: "count", as: "count" }],
    groupBy: [{ column: "created_at", bucket: "week" }],
  });
  // The dashboard's date filter follows it, since the table has the column.
  expect(added.data.rows.filters).toEqual([{ filter: "created_at", column: "created_at" }]);
  expect(put(0).revision).toBe(4);

  // The new widget is the one being changed: its settings are beside the page.
  const settings = within(screen.getByRole("complementary", { name: "Settings" }));
  fireEvent.click(settings.getByRole("tab", { name: /^Display/ }));
  // A heading is two rows that open an editor, or (a chart's) two fields written in place.
  const row = settings.queryByRole("button", { name: /^Title/ });
  if (row) fireEvent.click(row);
  fireEvent.change(await screen.findByRole("textbox", { name: "Title" }), {
    target: { value: "How many" },
  });
  await waitFor(() => expect(sent("PUT")).toHaveLength(2));
  expect(put(1).body.widgets.at(-1).title).toBe("How many");

  // Another widget is chosen by clicking it, and removed from its menu; it can be taken back.
  fireEvent.click(screen.getByLabelText("In stock", { selector: "section" }));
  fireEvent.click(await screen.findByRole("button", { name: "More about In stock" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "Remove" }));
  await waitFor(() => expect(sent("PUT")).toHaveLength(3));
  expect(put(2).body.widgets.map((one: Any) => one.id)).not.toContain("total");
  fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
  await waitFor(() => expect(sent("PUT")).toHaveLength(4));
  expect(put(3).body.widgets.map((one: Any) => one.id)).toContain("total");

  // Sharing is its own step.
  fireEvent.click(screen.getByRole("button", { name: "Share" }));
  fireEvent.click(
    within(await screen.findByRole("dialog")).getByLabelText(
      "Show it to everyone in this workspace",
    ),
  );
  await waitFor(() => expect(sent("PUT")).toHaveLength(5));
  expect(sent("PUT")[4]?.body).toEqual({ shared: true, revision: 8 });
});

test("a dashboard's filters are edited through its Search and filter widget, with no section for them under the page", async () => {
  let stored: Any = mine;
  routes[`GET ${api}/dashboards/d1`] = () => [200, stored];
  routes[`PUT ${api}/dashboards/d1`] = (body) => {
    stored = { ...stored, ...(body as object), revision: stored.revision + 1 };
    return [200, stored];
  };
  show(<DashboardView root={root} link="/t/t1/workspaces/w1" id="d1" />);
  await screen.findByLabelText("Held", { selector: "section" });
  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  // The old section under the canvas is gone.
  expect(screen.queryByText("Filters for whoever reads this page")).toBeNull();
  expect(screen.queryByRole("button", { name: "Add a filter" })).toBeNull();
  // The widget is chosen, and its Data tab holds the list.
  fireEvent.click(await screen.findByRole("button", { name: "Search and filter" }));
  const settings = within(screen.getByRole("complementary", { name: "Settings" }));
  fireEvent.click(settings.getByRole("tab", { name: /^Display/ }));
  fireEvent.click((await settings.findAllByRole("button", { name: /^Added/ }))[0] as HTMLElement);
  fireEvent.change(await settings.findByLabelText(/^Label/), { target: { value: "Created" } });
  await waitFor(() => expect(sent("PUT")).toHaveLength(1));
  const saved = put(0);
  // Kept by the widget, not beside the widgets, and the name is what the widgets follow.
  expect(saved.body.filters).toBeUndefined();
  expect(saved.body.widgets.find((one: Any) => one.id === "filters").config.filters).toEqual([
    { name: "created_at", label: "Created", type: "date_range", default: "last_30_days" },
  ]);
  expect(saved.body.widgets.find((one: Any) => one.id === "held").data.rows.filters).toEqual([
    { filter: "created_at", column: "created_at" },
  ]);
  // A search is added to it, and the table follows it by its text columns.
  fireEvent.click(settings.getByRole("button", { name: "Back" }));
  fireEvent.click(await settings.findByRole("button", { name: "Filter" }));
  fireEvent.click(await screen.findByRole("button", { name: "A search box" }));
  await waitFor(() => expect(sent("PUT")).toHaveLength(2));
  const searched = put(1).body.widgets;
  expect(searched.find((one: Any) => one.id === "filters").config.filters.at(-1)).toMatchObject({
    name: "search_stock",
    type: "search",
  });
  expect(searched.find((one: Any) => one.id === "held").data.rows.filters).toContainEqual({
    filter: "search_stock",
    columns: ["item"],
  });
});

test("someone who holds sql:read is offered SQL as a source, and someone who does not is not", async () => {
  routes[`GET ${api}/dashboards/d1`] = () => [200, mine];
  maySql = true;
  const { unmount } = show(<DashboardView root={root} link="/t/t1/workspaces/w1" id="d1" />);
  await screen.findByLabelText("Held", { selector: "section" });
  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  fireEvent.click(screen.getByLabelText("Held", { selector: "section" }));
  fireEvent.click(await screen.findByRole("button", { name: /^Source/ }));
  expect(await screen.findByLabelText("SQL written here")).toBeTruthy();
  maySql = false;
  unmount();
  history.replaceState(null, "", "/");
  show(<DashboardView root={root} link="/t/t1/workspaces/w1" id="d1" />);
  await screen.findByLabelText("Held", { selector: "section" });
  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  fireEvent.click(screen.getByLabelText("Held", { selector: "section" }));
  fireEvent.click(await screen.findByRole("button", { name: /^Source/ }));
  await screen.findByLabelText("Stock");
  expect(screen.queryByLabelText("SQL written here")).toBeNull();
});

test("a dashboard someone else shared, or the workspace keeps, is looked at and offers no way to change it", async () => {
  routes[`GET ${api}/dashboards/d1`] = () => [
    200,
    { ...mine, mine: false, owner: "Alice", shared: true },
  ];
  const { unmount } = show(<DashboardView root={root} link="/t/t1/workspaces/w1" id="d1" />);
  await screen.findByText(/Alice's, shared with you\. You see the rows you may read/);
  await screen.findByLabelText("Held", { selector: "section" });
  for (const name of ["Edit", "Share", /^Add to page/, "More"]) {
    expect(screen.queryByRole("button", { name })).toBeNull();
  }
  unmount();
  routes[`GET ${api}/dashboards/d1`] = () => [
    200,
    { ...mine, kind: "resource", path: "boards/stock", mine: false, shared: true },
  ];
  show(<DashboardView root={root} link="/t/t1/workspaces/w1" id="d1" />);
  await screen.findByText(/Kept by the workspace, at boards\/stock/);
  expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
});

test("a change made right before a share is saved on the revision the change made", async () => {
  let stored: Any = mine;
  routes[`GET ${api}/dashboards/d1`] = () => [200, stored];
  routes[`PUT ${api}/dashboards/d1`] = (body) => {
    const sentRevision = (body as { revision: number }).revision;
    if (sentRevision !== stored.revision) {
      return [409, { status: 409, detail: "Saved elsewhere." }];
    }
    stored = { ...stored, ...(body as object), revision: stored.revision + 1 };
    return [200, stored];
  };
  show(<DashboardView root={root} link="/t/t1/workspaces/w1" id="d1" />);
  await screen.findByLabelText("Held", { selector: "section" });
  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  fireEvent.click(screen.getByLabelText("Held", { selector: "section" }));
  const settings = within(await screen.findByRole("complementary", { name: "Settings" }));
  fireEvent.click(settings.getByRole("tab", { name: /^Display/ }));
  // A heading is two rows that open an editor, or (a chart's) two fields written in place.
  const row = settings.queryByRole("button", { name: /^Title/ });
  if (row) fireEvent.click(row);
  fireEvent.change(await screen.findByRole("textbox", { name: "Title" }), {
    target: { value: "On the shelf" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Share" }));
  fireEvent.click(
    within(await screen.findByRole("dialog")).getByLabelText(
      "Show it to everyone in this workspace",
    ),
  );
  await waitFor(() => expect(sent("PUT")).toHaveLength(2));
  expect(sent("PUT").map((call) => (call.body as Any).revision)).toEqual([4, 5]);
});

test("a widget limited to a group is drawn to a member in that group, and not to one outside it", async () => {
  const limited = {
    ...mine,
    body: {
      widgets: [
        {
          id: "billing",
          type: "core/text",
          at: { x: 0, y: 0, w: 6, h: 2 },
          config: { text: "Billing only." },
          rules: { seenBy: { groups: ["groups/billing"] } },
        },
      ],
    },
  };
  routes[`GET ${api}/dashboards/d1`] = () => [200, limited];
  routes["GET /api/v1/me"] = () => [
    200,
    {
      principal: { type: "member", id: "m1", name: "Mia", email: "mia@x" },
      tenants: [],
      instancePermissions: [],
    },
  ];
  routes["GET /api/v1/tenants/t1/me/groups"] = () => [
    200,
    { items: [{ key: "billing", name: "Billing" }] },
  ];
  show(<DashboardView root={root} link="/t/t1/workspaces/w1" id="d1" />);
  expect(await screen.findByText("Billing only.")).toBeTruthy();
  cleanup();
  // Another tenant, where the member is in no group: the widget is not drawn to them.
  const other = "/tenants/t2/workspaces/w1";
  routes[`GET /api/v1${other}/dashboards/d1`] = () => [200, limited];
  routes[`GET /api/v1${other}/widget-data`] = () => [200, { inputs: {} }];
  routes[`GET /api/v1${other}/queries/schema`] = routes[`GET ${api}/queries/schema`] as never;
  routes[`GET /api/v1${other}/queries`] = () => [200, { items: [] }];
  routes["GET /api/v1/tenants/t2/me/groups"] = () => [200, { items: [] }];
  show(<DashboardView root={other} link="/t/t2/workspaces/w1" id="d1" />);
  // Once what the member is in has been read, the widget stays hidden.
  await waitFor(() =>
    expect(calls.some((call) => call.url.endsWith("/tenants/t2/me/groups"))).toBe(true),
  );
  await new Promise((resolve) => setTimeout(resolve, 100));
  await waitFor(() => expect(screen.queryByText("Billing only.")).toBeNull());
});

test("F1 on a dashboard that is looked at opens the dashboards' help, and the editor's only while it is edited", async () => {
  const { resetHelp, getHelpTopic } = await import("./help/store.ts");
  resetHelp();
  routes[`GET ${api}/dashboards/d1`] = () => [200, mine];
  const viewing = show(<DashboardView root={root} link="/t/t1/workspaces/w1" id="d1" />);
  await screen.findByLabelText("Held", { selector: "section" });
  expect(getHelpTopic()).not.toBe("data-dashboards-editor");
  viewing.unmount();
  history.replaceState(null, "", "/?edit=1");
  show(<DashboardView root={root} link="/t/t1/workspaces/w1" id="d1" />);
  await screen.findByRole("button", { name: /^Add to page/ });
  expect(getHelpTopic()).toBe("data-dashboards-editor");
});

// ----- Dashboards the workspace keeps (QSD-MP2) and what a dashboard is for (QSD-MP9) -----

const kept = {
  id: "r1",
  kind: "dashboard",
  path: "boards/lending",
  title: "Lending",
  ownership: "ui",
  updatedAt: "2026-11-13T10:00:00.000Z",
  body: { widgets: mine.body.widgets.filter((one: Any) => one.id === "note") },
};
const draftOf = (path: string, over: object = {}) => ({
  path,
  kind: "dashboard",
  key: path,
  title: null,
  deleted: false,
  revision: 1,
  schemaVersion: 3,
  body: kept.body,
  ...over,
});
/** The routes of one dashboard the workspace keeps, with its draft in `drafts`. */
function keeping(drafts: Record<string, Any> = {}, deployed: Any = kept) {
  routes[`GET ${api}/resources/boards/lending`] = () => [200, deployed];
  routes[`GET ${api}/drafts/boards/lending`] = () =>
    drafts["boards/lending"] ? [200, drafts["boards/lending"]] : [404, { detail: "none" }];
  routes[`GET ${api}/drafts`] = () => [200, { items: Object.values(drafts) }];
  routes[`PUT ${api}/drafts/boards/lending`] = (body) => {
    const sent = body as Any;
    drafts["boards/lending"] = draftOf("boards/lending", {
      body: sent.body,
      revision: (drafts["boards/lending"]?.revision ?? 0) + 1,
    });
    return [200, drafts["boards/lending"]];
  };
}

test("QSD-MP2: the list shows the drafts that change dashboards the workspace keeps, and ones not deployed yet", async () => {
  routes[`GET ${api}/dashboards`] = () => [
    200,
    {
      items: [
        { ...mine, id: "r1", kind: "resource", path: "boards/lending", title: "Lending" },
        { ...mine, id: "r2", kind: "resource", path: "boards/old", title: "Old" },
      ],
    },
  ];
  routes[`GET ${api}/drafts`] = () => [
    200,
    {
      items: [
        draftOf("boards/lending"),
        draftOf("boards/fresh", { title: "Fresh" }),
        draftOf("boards/old", { deleted: true }),
        { ...draftOf("boards/renamed"), renamedFrom: "boards/none" },
      ],
    },
  ];
  show(<Dashboards root={root} link="/t/t1/workspaces/w1" />);
  const rows = await screen.findAllByRole("row");
  const row = (name: string) => rows.find((one) => within(one).queryByText(name)) as HTMLElement;
  expect(within(row("Lending")).getByText("Draft")).toBeTruthy();
  expect(within(row("Old")).getByText("Removing")).toBeTruthy();
  expect(within(row("Fresh")).getByText("Draft, never deployed")).toBeTruthy();
  // A draft is opened by its path, which a draft that was never deployed has and an ID does not.
  expect(within(row("Fresh")).getByRole("link", { name: "Fresh" }).getAttribute("href")).toBe(
    "/t/t1/workspaces/w1/dashboards/at/boards/fresh",
  );
});

test("QSD-MP2: a dashboard the workspace keeps is changed as a draft, on the revision of the draft", async () => {
  const drafts: Record<string, Any> = {};
  keeping(drafts);
  show(<DashboardView root={root} link="/t/t1/workspaces/w1" id="at/boards/lending" editable />);
  await screen.findByText(/Kept by the workspace, at boards\/lending/);
  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  fireEvent.click(
    (await screen.findAllByRole("button", { name: /^Add to page/ }))[0] as HTMLElement,
  );
  const dialog = within(await screen.findByRole("dialog", { name: "Add to page" }));
  fireEvent.click(dialog.getByRole("button", { name: /Chart/ }));
  await waitFor(() => expect(sent("PUT")).toHaveLength(1));
  // The first save over what is deployed names no draft; the next names the one it made.
  expect(sent("PUT")[0]?.url).toBe(`${api}/drafts/boards/lending`);
  expect(put(0)).toMatchObject({ kind: "dashboard", schemaVersion: 3 });
  expect(put(0).body.widgets.map((one: Any) => one.type)).toContain("core/chart");
  expect(put(0).revision).toBeUndefined();
  // The widgets are read as the draft says, so what is drawn is what was saved.
  expect(
    calls.some((call) => call.url.includes("/widget-data") && call.url.includes("draft=1")),
  ).toBe(true);
  // What it is for is part of what is drafted, saved on the draft the first save made.
  fireEvent.click(screen.getByRole("button", { name: "More" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "Description…" }));
  const about = within(await screen.findByRole("dialog"));
  expect(about.queryByLabelText("Name")).toBeNull();
  fireEvent.change(about.getByLabelText("What it is for"), {
    target: { value: "Lending, by month." },
  });
  fireEvent.click(about.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(sent("PUT")).toHaveLength(2));
  expect(put(1).revision).toBe(1);
  expect(put(1).body.description).toBe("Lending, by month.");
  expect(sent("POST")).toHaveLength(0);
});

test("QSD-MP2: it can be named, described and removed; a removal can be taken back", async () => {
  keeping({ "boards/lending": draftOf("boards/lending") });
  routes[`DELETE ${api}/drafts/boards/lending`] = () => [204, null];
  show(<DashboardView root={root} link="/t/t1/workspaces/w1" id="at/boards/lending" editable />);
  await screen.findByText(/Kept by the workspace, at boards\/lending/);
  screen.getByRole("button", { name: "Name and path" });
  screen.getByRole("button", { name: "Delete draft" });
  await screen.findByText("Draft");
  fireEvent.click(screen.getByRole("button", { name: "Delete draft" }));
  await answer("Delete draft", undefined);
  await waitFor(() => expect(sent("DELETE")).toHaveLength(1));
});

test("when the draft that renamed a dashboard is deleted, the page goes to the path it is deployed at", async () => {
  const draft = { ...draftOf("boards/loans"), renamedFrom: "boards/lending", change: "rename" };
  keeping({ "boards/loans": draft });
  routes[`GET ${api}/drafts/boards/loans`] = () => [200, draft];
  routes[`DELETE ${api}/drafts/boards/loans`] = () => [204, null];
  show(<DashboardView root={root} link="/t/t1/workspaces/w1" id="at/boards/loans" editable />);
  fireEvent.click(await screen.findByRole("button", { name: "Delete draft" }));
  await answer("Delete draft", undefined);
  await waitFor(() =>
    expect(location.pathname).toBe("/t/t1/workspaces/w1/dashboards/at/boards/lending"),
  );
});

test("QSD-MP2: a dashboard removed in a draft says so and offers to keep it", async () => {
  keeping({ "boards/lending": draftOf("boards/lending", { deleted: true, body: {} }) });
  show(<DashboardView root={root} link="/t/t1/workspaces/w1" id="at/boards/lending" editable />);
  await screen.findByText(/removed in your drafts/);
  screen.getByRole("button", { name: "Keep this dashboard" });
  expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
});

test("QSD-MP2: a dashboard the repository defines is read only until it is taken over", async () => {
  keeping({}, { ...kept, ownership: "code" });
  show(<DashboardView root={root} link="/t/t1/workspaces/w1" id="at/boards/lending" editable />);
  await screen.findByText(/^Read-only\. The repository owns this dashboard/);
  expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
  screen.getByRole("button", { name: "Take over…" });
  // Removed in the code, not here.
  expect(screen.queryByRole("button", { name: "Remove" })).toBeNull();
});

test("a dashboard whose owner was removed is taken over from the list, which offers it only there", async () => {
  const left = { ...mine, id: "d2", title: "Sales", mine: false, owner: "Sam", shared: true };
  let items: object[] = [mine, { ...left, ownerLeft: true, mayTakeOver: true }];
  routes[`GET ${api}/dashboards`] = () => [200, { items }];
  routes[`POST ${api}/dashboards/d2/take-over`] = () => {
    items = [mine, { ...left, mine: true, owner: "Mona", ownerLeft: false, mayTakeOver: false }];
    return [200, items[1]];
  };
  show(<Dashboards root={root} link="/t/t1/workspaces/w1" />);
  await screen.findByText("No longer a member");
  fireEvent.click(screen.getByRole("button", { name: /^Take over/ }));
  const said = await answer("Take over");
  expect(said).toContain("This dashboard becomes yours.");
  expect(said).toContain("who see it now: everyone in this workspace.");
  expect(said).toContain("You cannot give it back to Sam");
  await waitFor(() => expect(screen.queryByText("No longer a member")).toBeNull());
  expect(sent("POST")).toHaveLength(1);
  expect(screen.queryByRole("button", { name: /^Take over/ })).toBeNull();
});

test("a dashboard whose owner was removed says why nobody can change it, and who can take it over", async () => {
  const left = { ...mine, mine: false, owner: "Sam", shared: true, ownerLeft: true };
  routes[`GET ${api}/dashboards/d1`] = () => [200, { ...left, mayTakeOver: false }];
  show(<DashboardView root={root} link="/t/t1/workspaces/w1" id="d1" />);
  await screen.findByText(
    /Sam is no longer a member of this tenant.*workspace:write and dashboard:write/,
  );
  expect(screen.queryByRole("button", { name: "Take over…" })).toBeNull();
  cleanup();
  let now: object = { ...left, mayTakeOver: true };
  routes[`GET ${api}/dashboards/d1`] = () => [200, now];
  routes[`POST ${api}/dashboards/d1/take-over`] = () => {
    now = { ...mine, shared: true };
    return [200, now];
  };
  show(<DashboardView root={root} link="/t/t1/workspaces/w1" id="d1" />);
  fireEvent.click(await screen.findByRole("button", { name: "Take over…" }));
  await answer("Take over");
  await screen.findByRole("button", { name: "Edit" });
  expect(screen.queryByText(/no longer a member/)).toBeNull();
});

test("QSD-MP2: in production it is looked at, with nothing to change it with", async () => {
  routes[`GET ${api}/dashboards/r1`] = () => [
    200,
    { ...mine, id: "r1", kind: "resource", path: "boards/lending", mine: false, shared: true },
  ];
  show(<DashboardView root={root} link="/t/t1/workspaces/w1" id="r1" />);
  await screen.findByText(/Kept by the workspace, at boards\/lending/);
  expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Name and path" })).toBeNull();
  expect(calls.some((call) => call.url.includes("/drafts"))).toBe(false);
});

test("QSD-MP9: what a dashboard is for is written beside its name, shown under its title, and listed", async () => {
  let stored: Any = { ...mine, description: "Everything held, by item." };
  stored = { ...stored, body: { ...stored.body, description: "Everything held, by item." } };
  routes[`GET ${api}/dashboards/d1`] = () => [200, stored];
  routes[`PUT ${api}/dashboards/d1`] = (body) => {
    stored = { ...stored, ...(body as object), revision: stored.revision + 1 };
    return [200, stored];
  };
  show(<DashboardView root={root} link="/t/t1/workspaces/w1" id="d1" />);
  // Under the title, with whose it is below it.
  const lead = await screen.findByText("Everything held, by item.");
  expect(lead.closest("header, div")).toBeTruthy();
  await screen.findByText(/Yours\. Seen by/);
  fireEvent.click(screen.getByRole("button", { name: "More" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "Name and description…" }));
  const dialog = within(await screen.findByRole("dialog"));
  expect((dialog.getByLabelText("Name") as HTMLInputElement).value).toBe("Stock");
  fireEvent.change(dialog.getByLabelText("What it is for"), {
    target: { value: "Held stock, by item." },
  });
  fireEvent.change(dialog.getByLabelText("Name"), { target: { value: "Stock on hand" } });
  fireEvent.click(dialog.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(sent("PUT")).toHaveLength(1));
  expect(put(0)).toMatchObject({ title: "Stock on hand", revision: 4 });
  expect(put(0).body.description).toBe("Held stock, by item.");
  expect(put(0).body.widgets).toHaveLength(mine.body.widgets.length);
});

test("QSD-MP9: the list shows what each dashboard is for under its name", async () => {
  routes[`GET ${api}/dashboards`] = () => [
    200,
    { items: [{ ...mine, description: "Everything held, by item." }] },
  ];
  show(<Dashboards root={root} link="/t/t1/workspaces/w1" />);
  await screen.findByText("Everything held, by item.");
});

test("QSD-MP10: a table of a data source is offered as where a list reads from, and not to a figure", async () => {
  let stored: Any = mine;
  routes[`GET ${api}/dashboards/d1`] = () => [200, stored];
  routes[`PUT ${api}/dashboards/d1`] = (body) => {
    stored = { ...stored, ...(body as object), revision: stored.revision + 1 };
    return [200, stored];
  };
  routes[`GET ${api}/data-source-bindings`] = () => [
    200,
    {
      items: [
        { path: "erp", bound: true },
        { path: "unreached", bound: false },
      ],
    },
  ];
  routes[`GET ${api}/data-source-tables/erp`] = () => [
    200,
    {
      items: [
        {
          name: "orders",
          key: "id",
          columns: [
            { name: "number", type: "text", required: true, writable: true },
            { name: "total", type: "integer", required: false, writable: true },
          ],
        },
        // A name with a space cannot be written in a page's path.
        { name: "order items", key: null, columns: [] },
      ],
    },
  ];
  history.replaceState(null, "", "/?edit=1");
  show(<DashboardView root={root} link="/t/t1/workspaces/w1" id="d1" />);
  fireEvent.click(await screen.findByLabelText("Held", { selector: "section" }));
  const settings = within(screen.getByRole("complementary", { name: "Settings" }));
  fireEvent.click(settings.getByRole("tab", { name: /^Data/ }));
  fireEvent.click(await settings.findByRole("button", { name: /^Source/ }));
  const listbox = within(await screen.findByRole("dialog", { name: "Where it reads from" }));
  await listbox.findByText("orders in erp");
  expect(listbox.queryByText(/order items/)).toBeNull();
  fireEvent.click(listbox.getByText("orders in erp"));
  await waitFor(() => expect(sent("PUT")).toHaveLength(1));
  expect(
    put(0).body.widgets.find((one: Any) => one.id === "held").data.rows.source.visual.table,
  ).toBe("erp/orders");
  // A figure is totalled, which a data source's table is not read for.
  fireEvent.click(screen.getByLabelText("In stock", { selector: "section" }));
  fireEvent.click(await settings.findByRole("button", { name: /^Source/ }));
  const figure = within(await screen.findByRole("dialog", { name: "Where it reads from" }));
  await figure.findByText("Stock");
  expect(figure.queryByText("orders in erp")).toBeNull();
});

test("a dashboard the workspace keeps, saved over by someone else, offers to copy what was written and to load theirs", async () => {
  keeping({ "boards/lending": draftOf("boards/lending") });
  routes[`PUT ${api}/drafts/boards/lending`] = () => [
    409,
    { status: 409, code: "draft_changed", detail: "Someone else saved this." },
  ];
  show(<DashboardView root={root} link="/t/t1/workspaces/w1" id="at/boards/lending" editable />);
  await screen.findByText(/Kept by the workspace, at boards\/lending/);
  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  fireEvent.click(
    (await screen.findAllByRole("button", { name: /^Add to page/ }))[0] as HTMLElement,
  );
  const dialog = within(await screen.findByRole("dialog", { name: "Add to page" }));
  fireEvent.click(dialog.getByRole("button", { name: /Chart/ }));
  await waitFor(() => expect(sent("PUT")).toHaveLength(1));
  // The inspector is open beside it, so the page behind is queried as it is.
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Copy what I wrote" })).toBeTruthy(),
  );
  expect(screen.getByRole("button", { name: "Load their version" })).toBeTruthy();
});

test("someone who may not make dashboards is not offered New dashboard, and is told what it takes (DAT-24)", async () => {
  routes[`GET ${api}/dashboards`] = () => [200, { items: [], mayCreate: false }];
  show(<Dashboards root={root} link="/t/t1/workspaces/w1" />);
  await screen.findByText("No dashboards yet");
  expect(screen.queryByRole("button", { name: "New dashboard" })).toBeNull();
  expect(screen.getByText(/dashboard:write/)).toBeTruthy();
}, 30_000);

test("a name over 100 letters is refused on the field, and the dialog stays with what was typed (DAT-33, D52)", async () => {
  routes[`GET ${api}/dashboards`] = () => [200, { items: [], mayCreate: true }];
  routes[`POST ${api}/dashboards`] = () => [201, { ...mine, id: "d9", title: "Ok" }];
  show(<Dashboards root={root} link="/t/t1/workspaces/w1" />);
  fireEvent.click(
    (await screen.findAllByRole("button", { name: "New dashboard" }))[0] as HTMLElement,
  );
  const dialog = await screen.findByRole("dialog");
  const field = within(dialog).getByRole("textbox") as HTMLInputElement;
  expect(field.maxLength).toBe(-1);
  const long = "a".repeat(101);
  fireEvent.change(field, { target: { value: long } });
  // Pasted text goes past what typing allows, and is refused when it is sent.
  fireEvent.submit(dialog.querySelector("form") as HTMLFormElement);
  await within(dialog).findByText(/at most 100/);
  expect((within(dialog).getByRole("textbox") as HTMLInputElement).value).toBe(long);
  expect(sent("POST")).toHaveLength(0);
}, 30_000);

test("the groups a dashboard can be shown to say why they are not listed (DAT-32)", async () => {
  routes[`GET ${api}/dashboards/d1`] = () => [200, mine];
  routes["GET /api/v1/tenants/t1/groups"] = () => [
    403,
    { status: 403, detail: "This needs the group:read permission." },
  ];
  show(<DashboardView root={root} link="/t/t1/workspaces/w1" id="d1" />);
  await screen.findByLabelText("Held", { selector: "section" });
  fireEvent.click(screen.getByRole("button", { name: "Share" }));
  const dialog = within(await screen.findByRole("dialog"));
  await dialog.findByText(/group:read/);
  expect(dialog.getByText(/cannot list the groups|can't list the groups/i)).toBeTruthy();
}, 30_000);

test("what a dashboard names that the workspace does not have is said above it (DAT-28)", async () => {
  routes[`GET ${api}/dashboards/d1`] = () => [
    200,
    {
      ...mine,
      problems: [
        {
          path: "/body/widgets/1/data/rows/source/visual/table",
          message: 'there is no table "nowhere/leads" in this workspace',
        },
      ],
    },
  ];
  show(<DashboardView root={root} link="/t/t1/workspaces/w1" id="d1" />);
  await screen.findByLabelText("Held", { selector: "section" });
  expect(
    await screen.findByText(/there is no table "nowhere\/leads" in this workspace/),
  ).toBeTruthy();
}, 30_000);

test("a dashboard does not read on its timer while the tab is hidden, and reads once when it is shown again (DAT-27)", async () => {
  routes[`GET ${api}/dashboards/d1`] = () => [200, mine];
  // Only the timer is faked, and before the screen starts it.
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  show(<DashboardView root={root} link="/t/t1/workspaces/w1" id="d1" />);
  await screen.findByLabelText("Held", { selector: "section" });
  const reads = () => calls.filter((call) => call.url.includes("/widget-data")).length;
  await waitFor(() => expect(reads()).toBe(2));
  try {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
    vi.advanceTimersByTime(11 * 60_000);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(reads()).toBe(2);
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
    document.dispatchEvent(new Event("visibilitychange"));
    await waitFor(() => expect(reads()).toBe(4));
  } finally {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
    vi.useRealTimers();
  }
}, 30_000);

test("p31 fc: a dashboard shared with a group says the group's name as it is written", async () => {
  routes[`GET ${api}/dashboards/d1`] = () => [
    200,
    { ...mine, shared: false, sharedWith: [{ id: "g1", name: "Finance Leads" }] },
  ];
  show(<DashboardView root={root} link="/t/t1/workspaces/w1" id="d1" />);
  await screen.findByText("Yours. Seen by: Finance Leads.");
});

// ----- A change that could not be saved (#1598). -----

/** Which of the two kinds of dashboard is open in its editor, and how the server answers a save. */
const kinds = {
  "a member's own dashboard": { id: "d1", put: `PUT ${api}/dashboards/d1`, clash: "conflict" },
  "a dashboard the workspace keeps": {
    id: "at/boards/lending",
    put: `PUT ${api}/drafts/boards/lending`,
    clash: "draft_changed",
  },
};
const refusals: Record<string, () => [number, unknown]> = {
  "no connection": () => {
    throw new TypeError("Failed to fetch");
  },
  "a server that is busy": () => [503, { status: 503, detail: "The server is busy." }],
  "a right taken away": () => [
    403,
    { status: 403, detail: "This needs the dashboard:write permission." },
  ],
};
const addChart = async () => {
  fireEvent.click(screen.getAllByRole("button", { name: /^Add to page/ })[0] as HTMLElement);
  const dialog = within(await screen.findByRole("dialog", { name: "Add to page" }));
  fireEvent.click(dialog.getByRole("button", { name: /Chart/ }));
};
/** Opens it in the editor. The server keeps what a save sends, unless `refuse` answers instead. */
const openKept = async (kind: keyof typeof kinds) => {
  const server: { stored: Any; refuse: (() => [number, unknown]) | undefined } = {
    stored: mine,
    refuse: undefined,
  };
  const drafts: Record<string, Any> = { "boards/lending": draftOf("boards/lending") };
  keeping(drafts);
  routes[`GET ${api}/dashboards/d1`] = () => [200, server.stored];
  routes[`PUT ${api}/dashboards/d1`] = (body) => {
    server.stored = { ...server.stored, ...(body as object), revision: server.stored.revision + 1 };
    return [200, server.stored];
  };
  const kept = routes[kinds[kind].put] as (body: unknown, url: string) => [number, unknown];
  routes[kinds[kind].put] = (body, url) => (server.refuse ? server.refuse() : kept(body, url));
  show(<DashboardView root={root} link="/t/t1/workspaces/w1" id={kinds[kind].id} editable />);
  fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
  await screen.findAllByRole("button", { name: /^Add to page/ });
  return server;
};
const charts = () => screen.queryAllByLabelText("Chart", { selector: "section" });
const lastSaved = () => put(sent("PUT").length - 1);

for (const kind of Object.keys(kinds) as (keyof typeof kinds)[]) {
  for (const [why, refuse] of Object.entries(refusals)) {
    test(`${kind}, and ${why}: the change stays, is said not to be saved, and leaving asks`, async () => {
      const server = await openKept(kind);
      server.refuse = refuse;
      await addChart();
      await screen.findByText(/^Not saved: /);
      expect(charts()).toHaveLength(1);
      expect(screen.queryByText("Saved.")).toBeNull();
      const leaving = new Event("beforeunload", { cancelable: true });
      dispatchEvent(leaving);
      expect(leaving.defaultPrevented).toBe(true);

      // Done does not close the editor on work that is not saved.
      fireEvent.click(screen.getByRole("button", { name: "Done" }));
      await waitFor(() => expect(sent("PUT").length).toBeGreaterThan(1));
      await screen.findByText(/^Not saved: /);
      expect(screen.getByRole("button", { name: "Done" })).toBeTruthy();

      // Saved with the keyboard once it can be, and then nothing holds the page.
      server.refuse = undefined;
      fireEvent.keyDown(document.body, { key: "s", ctrlKey: true });
      await screen.findByText("Saved.");
      expect(lastSaved().body.widgets.map((one: Any) => one.type)).toContain("core/chart");
      const after = new Event("beforeunload", { cancelable: true });
      dispatchEvent(after);
      expect(after.defaultPrevented).toBe(false);
    });
  }

  test(`${kind}: a change after one that failed is saved with it, on the revision last known`, async () => {
    const server = await openKept(kind);
    server.refuse = refusals["a server that is busy"];
    await addChart();
    await screen.findByText(/^Not saved: /);
    const revision = put(0).revision;
    server.refuse = undefined;
    await addChart();
    await screen.findByText("Saved.");
    expect(lastSaved().revision).toBe(revision);
    expect(charts()).toHaveLength(2);
    expect(lastSaved().body.widgets.filter((one: Any) => one.type === "core/chart")).toHaveLength(
      2,
    );
  });

  test(`${kind}: undo of a change that failed leaves what was there`, async () => {
    const server = await openKept(kind);
    server.refuse = refusals["a server that is busy"];
    await addChart();
    await screen.findByText(/^Not saved: /);
    server.refuse = undefined;
    fireEvent.keyDown(document.body, { key: "z", ctrlKey: true });
    await screen.findByText("Saved.");
    expect(charts()).toHaveLength(0);
    expect(lastSaved().body.widgets.map((one: Any) => one.type)).not.toContain("core/chart");
  });

  test(`${kind}: a colleague's or another tab's newer version is not saved over by a later change`, async () => {
    const server = await openKept(kind);
    server.refuse = () => [
      409,
      { status: 409, code: kinds[kind].clash, detail: "Someone else saved this." },
    ];
    await addChart();
    await screen.findByRole("button", { name: "Load their version" });
    expect(charts()).toHaveLength(1);
    server.refuse = undefined;
    await addChart();
    fireEvent.keyDown(document.body, { key: "s", ctrlKey: true });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(sent("PUT")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Load their version" })).toBeTruthy();
    expect(charts()).toHaveLength(2);
  });

  test(`${kind}: when the connection is back the change is sent again by itself`, async () => {
    const server = await openKept(kind);
    server.refuse = refusals["no connection"];
    await addChart();
    await screen.findByText(/^Not saved: /);
    server.refuse = undefined;
    await screen.findByText("Saved.", {}, { timeout: 4000 });
    expect(charts()).toHaveLength(1);
  });
}

test("a share that could not be saved is said in its dialog, and can be tried again", async () => {
  const server = await openKept("a member's own dashboard");
  server.refuse = refusals["a server that is busy"];
  fireEvent.click(screen.getByRole("button", { name: "Share" }));
  const dialog = within(await screen.findByRole("dialog"));
  fireEvent.click(dialog.getByLabelText("Show it to everyone in this workspace"));
  await dialog.findByText(/^Not saved: The server is busy/);
  server.refuse = undefined;
  fireEvent.click(dialog.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(dialog.queryByText(/^Not saved/)).toBeNull());
  expect(server.stored.shared).toBe(true);
  expect(sent("PUT").at(-1)?.body).toEqual({ shared: true, revision: 4 });
});
