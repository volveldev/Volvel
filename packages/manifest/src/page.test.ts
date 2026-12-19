import { defineWidget, type WidgetDefinition, WidgetRegistry } from "@volvel/widgets";
import { approvals, coreRegistry } from "@volvel/widgets-core";
import { describe, expect, it } from "vitest";
import { missingGroups } from "./groups.js";
import { registerPlatformKinds } from "./kinds.js";
import {
  checkDashboard,
  checkInterface,
  flowsWithoutApprovals,
  type InterfaceBody,
  newWidget,
  type PageWidget,
  widgetFlows,
} from "./page.js";
import { KindRegistry } from "./registry.js";
import type { TableBody } from "./table.js";

const invoices: TableBody = {
  columns: {
    total: { type: "integer" },
    issued: { type: "date" },
    status: { type: "enum", values: ["paid", "unpaid"] },
    clinic: { type: "text" },
  },
} as unknown as TableBody;
const tableOf = (path: string) => (path === "invoices" ? invoices : undefined);

const chart: PageWidget = {
  id: "by-week",
  type: "core/chart",
  title: "Invoiced by week",
  at: { x: 0, y: 0, w: 8, h: 5 },
  data: {
    rows: {
      source: {
        visual: {
          table: "invoices",
          measures: [{ fn: "sum", column: "total", as: "total" }],
          groupBy: [{ column: "issued", bucket: "week" }],
        },
      },
      filters: [{ filter: "issued", column: "issued" }],
    },
  },
  config: { mark: "line", format: { style: "currency", minorUnits: true } },
};

const body = (widgets: PageWidget[]): InterfaceBody => ({
  title: "Clinic performance",
  pages: [
    {
      id: "money",
      title: "Money",
      // The page's filter is declared by a Search and filter widget, after the others.
      widgets: [
        ...widgets,
        {
          id: "filters",
          type: "core/filter",
          at: { x: 0, y: 30, w: 12, h: 2 },
          config: { filters: [{ name: "issued", type: "date_range", default: "last_30_days" }] },
        },
      ],
    },
  ],
});

const messages = (widgets: PageWidget[]) =>
  checkInterface(body(widgets), tableOf).map((issue) => `${issue.path} ${issue.message}`);

describe("pages", () => {
  it("passes the schema and the checks for a chart of the sum of Total by week", () => {
    const kinds = new KindRegistry();
    registerPlatformKinds(kinds);
    const result = kinds.validateManifest({
      kind: "interface",
      schemaVersion: 2,
      path: "screens/performance",
      workspace: "sandbox",
      ownership: "code",
      body: body([chart]),
    });
    expect(result.ok).toBe(true);
    expect(messages([chart])).toEqual([]);
  });

  it("holds who may edit a record in place, and a group named there that is gone is found (WID-19)", () => {
    const detail: PageWidget = {
      id: "info",
      type: "core/detail",
      at: { x: 0, y: 0, w: 6, h: 6 },
      data: { record: { source: { record: "this" } } },
      config: { edit: true, editBy: { groups: ["groups/billing"] } },
    };
    const record = (widget: PageWidget): InterfaceBody => ({
      title: "Invoices",
      pages: [
        {
          id: "inv",
          title: "Invoice",
          kind: "record",
          record: { table: "invoices" },
          widgets: [widget],
        },
      ],
    });
    const kinds = new KindRegistry();
    registerPlatformKinds(kinds);
    const result = kinds.validateManifest({
      kind: "interface",
      schemaVersion: 2,
      path: "screens/invoices",
      workspace: "sandbox",
      ownership: "code",
      body: record(detail),
    });
    expect(result.ok, JSON.stringify(result)).toBe(true);
    expect(checkInterface(record(detail), tableOf)).toEqual([]);
    expect(missingGroups(record(detail), ["groups/billing"])).toEqual([]);
    expect(missingGroups(record(detail), ["groups/sales"])).toEqual([
      expect.objectContaining({ at: "config/editBy" }),
    ]);
  });

  it("refuses a type no pack declares, and draws nothing else of it", () => {
    expect(messages([{ ...chart, type: "core/gauge" }])).toEqual([
      '/body/pages/0/widgets/0/type there is no widget called "core/gauge"',
    ]);
  });

  it("checks config against the definition", () => {
    expect(messages([{ ...chart, config: { mark: "donut" } }])[0]).toMatch(/\/config\/mark/);
  });

  it("refuses SQL on an app's page, and allows it on a dashboard", () => {
    const sql: PageWidget = { ...chart, data: { rows: { source: { sql: "select 1 as n" } } } };
    expect(messages([sql])).toEqual([
      "/body/pages/0/widgets/0/data/rows/source SQL is written on dashboards, not on an app's page",
    ]);
    expect(checkDashboard({ widgets: [sql] }, tableOf)).toEqual([]);
  });

  it("counts values and breakdowns as the definition says", () => {
    const stat: PageWidget = {
      id: "unpaid",
      type: "core/stat",
      at: { x: 0, y: 0, w: 3, h: 3 },
      data: {
        value: {
          source: {
            visual: {
              table: "invoices",
              measures: [
                { fn: "sum", column: "total", as: "a" },
                { fn: "count", as: "b" },
              ],
            },
          },
        },
      },
    };
    expect(messages([stat])).toEqual([
      "/body/pages/0/widgets/0/data/value/source/visual/measures works out one value",
    ]);
  });

  it("names a column the table doesn't have, and a filter the page doesn't have", () => {
    const wrong: PageWidget = {
      ...chart,
      data: {
        rows: {
          source: {
            visual: {
              table: "invoices",
              measures: [{ fn: "sum", column: "totl", as: "t" }],
              groupBy: [{ column: "issued" }],
            },
          },
          filters: [{ filter: "clinic", column: "clinic" }],
        },
      },
    };
    expect(messages([wrong])).toEqual([
      '/body/pages/0/widgets/0/data/rows/source/visual/measures/0/column there is no column "totl" in the table "invoices"',
      '/body/pages/0/widgets/0/data/rows/filters/0/filter the page has no filter "clinic"',
    ]);
  });

  it("asks for a widget's data, and keeps it within its smallest size", () => {
    const { data: _data, ...bare } = chart;
    expect(messages([{ ...bare, at: { x: 0, y: 0, w: 2, h: 2 } }])).toEqual([
      "/body/pages/0/widgets/0/at Chart is at least 3 wide and 4 high",
      "/body/pages/0/widgets/0/data/rows Chart needs a source to show",
    ]);
  });

  it("knows a pack's widget only when it is in the registry it is checked against", () => {
    const goal = defineWidget({
      type: "trial/goal",
      version: "0.1.0",
      title: "Goal",
      description: "Progress toward a target",
      category: "understand",
      icon: "target",
      surfaces: ["app", "dashboard"],
      data: {},
      config: { type: "object", properties: {}, additionalProperties: false },
      events: {},
      layout: { min: { w: 2, h: 2 }, default: { w: 3, h: 3 } },
    });
    const widget: PageWidget = { id: "goal", type: "trial/goal", at: { x: 0, y: 0, w: 3, h: 3 } };
    expect(messages([widget])).toHaveLength(1);
    const registry = coreRegistry().add(goal);
    expect(checkInterface(body([widget]), tableOf, registry)).toEqual([]);
    expect(new WidgetRegistry([goal]).list("dashboard").map((d) => d.type)).toEqual(["trial/goal"]);
  });

  it("places a new widget at its default size below the others", () => {
    const definition = coreRegistry().get("core/stat");
    expect(definition && newWidget(definition, "s", [chart])).toEqual({
      id: "s",
      type: "core/stat",
      title: "Stat",
      at: { x: 0, y: 5, w: 3, h: 3 },
    });
  });
});

describe("a tenant's widget on a page (phase 34)", () => {
  const gauge = (version: string, properties: Record<string, unknown> = {}) =>
    defineWidget({
      type: "x/gauge",
      version,
      title: "Gauge",
      description: "A needle",
      category: "understand",
      icon: "gauge",
      surfaces: ["app", "dashboard"],
      data: {},
      config: {
        type: "object",
        properties: {
          level: { type: "number", "x-volvel": { tab: "display", control: "number" } },
          ...properties,
        },
        additionalProperties: false,
      },
      events: {},
      layout: { min: { w: 2, h: 2 }, default: { w: 3, h: 3 } },
    } as never);
  const registry = coreRegistry().withDeployed([
    {
      type: "x/gauge",
      current: "1.1.0",
      versions: [
        { version: "1.0.0", definition: gauge("1.0.0") },
        { version: "1.1.0", definition: gauge("1.1.0") },
      ],
    },
  ]);
  const placed = (extra: Partial<PageWidget> = {}): PageWidget => ({
    id: "g",
    type: "x/gauge",
    version: "1.0.0",
    at: { x: 0, y: 0, w: 3, h: 3 },
    ...extra,
  });
  const issues = (widget: PageWidget, using: WidgetRegistry = registry) =>
    checkInterface(body([widget]), tableOf, using).map((one) => one.message);

  it("is accepted at a deployed version, and drawn from that version's definition", () => {
    expect(issues(placed())).toEqual([]);
    expect(issues(placed({ version: "1.1.0" }))).toEqual([]);
  });

  it("is refused when the workspace has not deployed it, or not that version", () => {
    expect(issues(placed(), coreRegistry())).toEqual(['there is no widget called "x/gauge"']);
    expect(issues(placed({ version: "2.0.0" }))).toEqual([
      'version 2.0.0 of "x/gauge" is not deployed (deployed: 1.0.0, 1.1.0)',
    ]);
    const { version: _, ...unpinned } = placed();
    expect(issues(unpinned)).toEqual([
      '"x/gauge" is a tenant widget: say the version it was made with (deployed: 1.0.0, 1.1.0)',
    ]);
  });

  it("checks the configuration against the version it names", () => {
    const withNew = registry.withDeployed([]);
    expect(issues(placed({ config: { level: "high" } }))[0]).toMatch(/number/);
    expect(withNew.get("x/gauge", "1.0.0")?.version).toBe("1.0.0");
  });

  it("is placed with the version it was added at", () => {
    expect(newWidget(registry.get("x/gauge") as WidgetDefinition, "g", [])).toMatchObject({
      type: "x/gauge",
      version: "1.1.0",
    });
    expect(
      newWidget(coreRegistry().get("core/stat") as WidgetDefinition, "s", []).version,
    ).toBeUndefined();
  });
});

describe("a page being made", () => {
  it("keeps a widget still waiting for its source, which a deploy refuses", () => {
    const waiting: PageWidget = { id: "w", type: "core/stat", at: { x: 0, y: 0, w: 3, h: 3 } };
    expect(checkDashboard({ widgets: [waiting] }, tableOf)).toEqual([
      { path: "/body/widgets/0/data/value", message: "Stat needs a source to show" },
    ]);
    expect(
      checkDashboard({ widgets: [waiting] }, tableOf, undefined, { incomplete: true }),
    ).toEqual([]);
  });
});

describe("records and actions (phase 26)", () => {
  const rows: PageWidget = {
    id: "invoices",
    type: "core/table",
    at: { x: 0, y: 0, w: 12, h: 8 },
    data: { rows: { source: { visual: { table: "invoices" } } } },
  };
  const detailPage = {
    id: "invoice",
    title: "Invoice",
    kind: "sheet" as const,
    record: { table: "invoices" },
    widgets: [
      {
        id: "detail",
        type: "core/detail",
        at: { x: 0, y: 0, w: 12, h: 8 },
        data: { record: { source: { record: "this" as const } } },
      },
      {
        id: "paid",
        type: "core/button",
        at: { x: 0, y: 8, w: 3, h: 1 },
        config: { label: "Mark paid" },
        on: {
          click: {
            when: [{ field: "status", test: "is" as const, value: "unpaid" }],
            confirm: { title: "Mark it paid?" },
            steps: [
              {
                do: "update" as const,
                record: "this" as const,
                set: { status: { value: "paid" } },
              },
              { do: "close" as const },
            ],
          },
        },
      },
    ],
  };
  const app = (money: PageWidget[]): InterfaceBody => ({
    title: "Clinic",
    pages: [{ id: "money", title: "Money", widgets: money }, detailPage],
  });
  const said = (body: InterfaceBody) =>
    checkInterface(body, tableOf).map((one) => `${one.path} ${one.message}`);

  it("lets a row click open a side sheet on the row, which reads and changes that record", () => {
    const open = {
      ...rows,
      on: {
        rowClick: { steps: [{ do: "open" as const, page: "invoice", record: "event" as const }] },
      },
    };
    expect(said(app([open]))).toEqual([]);
  });

  it("says what is wrong: a sheet opened on no record, a record a page has none of, an event a widget lacks", () => {
    const wrong: PageWidget = {
      ...rows,
      on: {
        rowClick: { steps: [{ do: "open", page: "invoice" }] },
        hover: { steps: [{ do: "message", text: "hi" }] },
      },
    };
    const button: PageWidget = {
      id: "b",
      type: "core/button",
      at: { x: 0, y: 8, w: 3, h: 1 },
      config: { label: "Pay" },
      on: {
        click: { steps: [{ do: "update", record: "this", set: { status: { value: "paid" } } }] },
      },
    };
    expect(said(app([wrong, button]))).toEqual([
      '/body/pages/0/widgets/0/on/rowClick/steps/0/record "Invoice" opens on a record: say which',
      '/body/pages/0/widgets/0/on/hover Table has no event "hover"',
      "/body/pages/0/widgets/1/on/click/steps/0/record this page opens on no record",
    ]);
  });

  it("checks a row action's shape and fields, and refuses a change on a dashboard", () => {
    const act: PageWidget = {
      ...rows,
      config: {
        rowActions: [
          {
            id: "pay",
            label: "Mark paid",
            action: {
              steps: [{ do: "update", record: "event", set: { stats: { value: "paid" } } }],
            },
          },
        ],
      },
    };
    expect(said(app([act]))).toEqual([]);
    const board = checkDashboard(
      { widgets: [{ ...rows, on: { rowClick: { steps: [{ do: "delete", record: "event" }] } } }] },
      tableOf,
    );
    expect(board.map((one) => one.message)).toEqual([
      "a dashboard only reads: it can narrow, say, or show the rows behind a number",
    ]);
  });

  it("narrowing the page needs an event that gives a group", () => {
    const narrowing = {
      steps: [{ do: "narrow" as const, filter: "f", from: "clinic" }],
    };
    const board = checkDashboard({ widgets: [{ ...rows, on: { rowClick: narrowing } }] }, tableOf);
    expect(board.map((one) => one.message)).toContain(
      "narrows the page by what was clicked, and this event clicks no group (a point or a cell does)",
    );
  });

  it("the rows behind a figure are asked for only of a widget that reads a table", () => {
    const behind = { on: { pointClick: { steps: [{ do: "rows" as const }] } } };
    const over = (source: object): PageWidget => ({
      ...chart,
      ...behind,
      data: { rows: { source } } as never,
    });
    const said2 = (widget: PageWidget) =>
      checkDashboard({ widgets: [widget] }, tableOf).map((one) => one.message);
    const table = { visual: { table: "invoices", groupBy: [{ column: "status" }] } };
    expect(said2(over(table)).filter((one) => /rows behind/.test(one))).toEqual([]);
    for (const source of [{ query: "reports/open" }, { sql: "select 1" }]) {
      expect(said2(over(source)).join("|")).toContain(
        "this widget reads a saved query or SQL: only a table has rows behind it",
      );
    }
  });

  it("a record page says the table of its record", () => {
    const body = app([rows]);
    const { record: _record, ...nameless } = detailPage;
    expect(
      said({ ...body, pages: [body.pages[0] as never, { ...nameless, widgets: [] }] }),
    ).toEqual(["/body/pages/1/record a record page or a side sheet says the table of its record"]);
  });
});

it("a form's submit takes what is typed into its fields, by column, and nothing else", () => {
  const form = (columns: string[], asked: string): PageWidget => ({
    id: "new",
    type: "core/form",
    at: { x: 0, y: 0, w: 6, h: 8 },
    data: { record: { source: { visual: { table: "invoices" } } } },
    config: {
      mode: "create",
      fields: columns.map((column) => ({ column })),
      submit: { steps: [{ do: "create", table: "invoices", set: { [asked]: { asked } } }] },
    },
  });
  const said = (widget: PageWidget) =>
    checkInterface(body([widget]), tableOf).map((one) => `${one.path} ${one.message}`);
  expect(said(form(["total"], "total"))).toEqual([]);
  expect(said(form(["total"], "status"))).toEqual([
    `/body/pages/0/widgets/0/config/submit/steps/0/set/status asks for "status", which the confirmation doesn't`,
  ]);
});

it("refuses a form whose submit saves nothing it asks for", () => {
  const pretend: PageWidget = {
    id: "f",
    type: "core/form",
    at: { x: 0, y: 0, w: 6, h: 8 },
    data: { record: { source: { visual: { table: "invoices" } } } },
    config: { mode: "create", fields: [{ column: "total" }], submit: { steps: [{ do: "close" }] } },
  };
  expect(checkInterface(body([pretend]), tableOf).map((one) => one.message)).toContain(
    "saves nothing that is typed: add a step that makes or changes the record",
  );
});

describe("composition (phase 27)", () => {
  const page = (widgets: PageWidget[]): InterfaceBody => ({
    title: "Clinic performance",
    pages: [{ id: "stock", title: "Stock", widgets }],
  });
  const said = (widgets: PageWidget[]) =>
    checkInterface(page(widgets), tableOf).map((issue) => `${issue.path} ${issue.message}`);
  const table = (id: string, more: Partial<PageWidget> = {}): PageWidget => ({
    id,
    type: "core/table",
    at: { x: 0, y: 0, w: 6, h: 4 },
    data: { rows: { source: { visual: { table: "invoices" } } } },
    ...more,
  });
  const section: PageWidget = {
    id: "orders",
    type: "core/section",
    at: { x: 0, y: 2, w: 12, h: 6 },
  };
  const tabs: PageWidget = {
    id: "views",
    type: "core/tabs",
    at: { x: 0, y: 8, w: 12, h: 6 },
    config: {
      tabs: [
        { id: "open", title: "Open" },
        { id: "paid", title: "Paid" },
      ],
    },
  };
  const filters = (declared: object[], id = "filters"): PageWidget => ({
    id,
    type: "core/filter",
    at: { x: 0, y: 0, w: 12, h: 2 },
    config: { filters: declared },
  });

  it("a widget is placed in a Section or on a tab of Tabs, one level deep", () => {
    expect(
      said([
        section,
        tabs,
        table("a", { in: { widget: "orders" } }),
        table("b", { in: { widget: "views", tab: "paid" } }),
      ]),
    ).toEqual([]);
    expect(said([table("a", { in: { widget: "nowhere" } })])).toEqual([
      '/body/pages/0/widgets/0/in/widget there is no widget "nowhere" on the page',
    ]);
    expect(said([table("x"), table("a", { in: { widget: "x" } })])).toEqual([
      '/body/pages/0/widgets/1/in/widget "x" holds no widgets: only a Section or Tabs do',
    ]);
    expect(said([tabs, table("a", { in: { widget: "views" } })])).toEqual([
      '/body/pages/0/widgets/1/in says which tab of "views" it is on',
    ]);
    expect(said([tabs, table("a", { in: { widget: "views", tab: "late" } })])).toEqual([
      '/body/pages/0/widgets/1/in/tab "views" has no tab "late"',
    ]);
    expect(said([section, table("a", { in: { widget: "orders", tab: "open" } })])).toEqual([
      '/body/pages/0/widgets/1/in/tab "orders" has no tabs',
    ]);
    expect(said([section, { ...tabs, in: { widget: "orders" } }])).toEqual([
      "/body/pages/0/widgets/1/in a Section or Tabs is never placed in another",
    ]);
    expect(
      said([
        section,
        { ...tabs, in: { widget: "orders" } },
        table("a", { in: { widget: "views", tab: "open" } }),
      ]),
    ).toContain(
      "/body/pages/0/widgets/2/in a container's widgets are one level deep: it is in another",
    );
  });

  it("the page's filters are those its Search and filter widgets declare, each once", () => {
    const bound = table("a", {
      data: {
        rows: {
          source: { visual: { table: "invoices" } },
          filters: [
            { filter: "clinic", column: "clinic" },
            { filter: "q", columns: ["status", "clinic"] },
          ],
        },
      },
    });
    const clinic = { name: "clinic", label: "Clinic", type: "choice", choices: ["northside"] };
    const search = { name: "q", label: "Search invoices", type: "search" };
    expect(said([filters([clinic, search]), bound])).toEqual([]);
    // Two widgets may declare filters; a name is declared once.
    expect(said([filters([clinic]), filters([search], "more"), bound])).toEqual([]);
    expect(said([filters([clinic]), filters([clinic, search], "more"), bound])).toEqual([
      '/body/pages/0/widgets/1/config/filters/0/name the page has another filter "clinic"',
    ]);
    // Without the widget, the binding names a filter that isn't there.
    expect(said([bound])).toContain(
      '/body/pages/0/widgets/0/data/rows/filters/0/filter the page has no filter "clinic"',
    );
    // A filter has a filter's shape.
    expect(said([filters([{ name: "clinic", type: "colour" }])]).join("\n")).toContain(
      "/body/pages/0/widgets/0/config/filters/0/type",
    );
  });

  it("a search looks in the columns it names; only a search names several", () => {
    const binding = (one: object) =>
      table("a", {
        data: { rows: { source: { visual: { table: "invoices" } }, filters: [one as never] } },
      });
    const declared = filters([
      { name: "q", type: "search" },
      { name: "clinic", type: "text" },
    ]);
    expect(said([declared, binding({ filter: "q", columns: ["status"] })])).toEqual([]);
    expect(said([declared, binding({ filter: "q", column: "status" })])).toEqual([]);
    expect(said([declared, binding({ filter: "q" })])).toEqual([
      "/body/pages/0/widgets/1/data/rows/filters/0 says which columns the search looks in",
    ]);
    expect(said([declared, binding({ filter: "q", columns: ["colour"] })]).join("\n")).toContain(
      "colour",
    );
    expect(said([declared, binding({ filter: "clinic", columns: ["clinic"] })])).toEqual([
      "/body/pages/0/widgets/1/data/rows/filters/0/columns only a search looks in several columns",
    ]);
  });

  it("dashboards hold Section, Tabs and Search and filter, and no Action group", () => {
    const group: PageWidget = {
      id: "acts",
      type: "core/actions",
      at: { x: 0, y: 0, w: 6, h: 1 },
      config: {
        actions: [{ id: "a", label: "Go", action: { steps: [{ do: "message", text: "Gone" }] } }],
      },
    };
    const issues = checkDashboard(
      { widgets: [section, tabs, filters([{ name: "q", type: "search" }]), group] },
      tableOf,
    ).map((issue) => `${issue.path} ${issue.message}`);
    expect(issues).toEqual(["/body/widgets/3/type Action group can't be used on a dashboard"]);
  });
});

describe("what a form's field starts with", () => {
  const form = (initial: unknown, column = "total"): PageWidget => ({
    id: "new",
    type: "core/form",
    at: { x: 0, y: 0, w: 6, h: 8 },
    data: { record: { source: { visual: { table: "invoices" } } } },
    config: {
      mode: "create",
      fields: [{ column, initial }],
      submit: {
        steps: [{ do: "create", table: "invoices", set: { [column]: { asked: column } } }],
      },
    },
  });
  const said = (widget: PageWidget) =>
    checkInterface(body([widget]), tableOf).map((one) => `${one.path} ${one.message}`);

  it("accepts a start that fits the column", () => {
    expect(said(form({ kind: "value", value: 100 }))).toEqual([]);
  });

  it("refuses a value that does not fit", () => {
    expect(said(form({ kind: "value", value: "ten" }))).toEqual([
      expect.stringContaining("the value does not fit"),
    ]);
  });

  it("w-builder 5: a value chosen but not yet typed is no refusal, and a wrong one still is", () => {
    expect(said(form({ kind: "value" }))).toEqual([]);
    expect(said(form({ kind: "value", value: "ten" }))).toHaveLength(1);
  });

  it("refuses today on a column that is not a date, and the person on a number", () => {
    expect(said(form({ kind: "today" }))[0]).toContain('"today" starts a date or a timestamp');
    expect(said(form({ kind: "me" }))[0]).toContain(
      "the person filling it in goes in a text column",
    );
  });

  it("refuses a start the schema does not know", () => {
    expect(said(form({ kind: "tomorrow" })).length).toBeGreaterThan(0);
  });
});

describe("approvals (phase 28, decision 0007)", () => {
  const widget = (source: object, extra: Partial<PageWidget> = {}): PageWidget => ({
    id: "queue",
    type: "core/approvals",
    at: { x: 0, y: 0, w: 6, h: 9 },
    data: { requests: { source } as never },
    ...extra,
  });
  const flowOf = (path: string) =>
    path === "stock/reorder"
      ? { nodes: [{ type: "trigger" }, { type: "approval" }] }
      : path === "plain"
        ? { nodes: [{ type: "trigger" }] }
        : null;
  const issues = (widgets: PageWidget[], known = true) =>
    checkInterface(body(widgets), tableOf, undefined, known ? flowOf : undefined).map(
      (one) => `${one.path} ${one.message}`,
    );

  it("passes the schema: the widget's source is the workspace's approvals, each flow by path", () => {
    const kinds = new KindRegistry();
    registerPlatformKinds(kinds);
    const manifest = (source: object) => ({
      kind: "interface",
      schemaVersion: 2,
      path: "screens/approvals",
      workspace: "sandbox",
      ownership: "code",
      body: body([widget(source)]),
    });
    expect(kinds.validateManifest(manifest({ approvals: {} })).ok).toBe(true);
    expect(
      kinds.validateManifest(manifest({ approvals: { flows: ["stock/reorder"], whose: "all" } }))
        .ok,
    ).toBe(true);
    // Not a flow's path, not a known `whose`, nothing beside them.
    expect(kinds.validateManifest(manifest({ approvals: { flows: ["Not A Path"] } })).ok).toBe(
      false,
    );
    expect(kinds.validateManifest(manifest({ approvals: { whose: "everyone" } })).ok).toBe(false);
    expect(kinds.validateManifest(manifest({ approvals: { rows: 1 } })).ok).toBe(false);
  });

  it("accepts every flow, or the flows it names that exist", () => {
    expect(issues([widget({ approvals: {} })])).toEqual([]);
    expect(issues([widget({ approvals: { flows: ["stock/reorder"] } })])).toEqual([]);
  });

  it("refuses a flow that is not there when the flows are known, and ignores them when they are not", () => {
    expect(issues([widget({ approvals: { flows: ["stock/reorder", "gone"] } })])).toEqual([
      '/body/pages/0/widgets/0/data/requests/source/approvals/flows/1 there is no flow "gone"',
    ]);
    expect(issues([widget({ approvals: { flows: ["gone"] } })], false)).toEqual([]);
  });

  it("a flow with no approval step is not an error, and is found for the publish check to say", () => {
    const w = widget({ approvals: { flows: ["plain", "stock/reorder"] } });
    expect(issues([w])).toEqual([]);
    expect(flowsWithoutApprovals([w], flowOf)).toEqual(["plain"]);
    expect(widgetFlows([w])).toEqual(["plain", "stock/reorder"]);
  });

  it("reads approvals only: a table source is refused, and a table's widget cannot read approvals", () => {
    expect(issues([widget({ visual: { table: "invoices" } })])).toEqual([
      "/body/pages/0/widgets/0/data/requests/source Approvals reads approvals: choose which",
    ]);
    const table: PageWidget = {
      id: "t",
      type: "core/table",
      at: { x: 0, y: 0, w: 6, h: 4 },
      data: { rows: { source: { approvals: {} } as never } },
    };
    expect(issues([table])).toEqual([
      "/body/pages/0/widgets/0/data/rows/source Table can't read approvals",
    ]);
  });

  it("is for an app, not a dashboard", () => {
    expect(
      checkDashboard({ widgets: [widget({ approvals: {} })] }, tableOf).map((one) => one.message),
    ).toEqual(expect.arrayContaining(["Approvals can't be used on a dashboard"]));
  });

  it("is added reading approvals for the viewer, and its settings are checked", () => {
    const added = newWidget(approvals, "queue", []);
    expect(added.data).toEqual({ requests: { source: { approvals: { whose: "mine" } } } });
    expect(issues([{ ...added, config: { ...added.config, look: "table" } }])[0]).toMatch(
      /\/config\/look/,
    );
    expect(issues([{ ...added, config: { askWhy: "sometimes" } }])[0]).toMatch(/\/config\/askWhy/);
    expect(issues([{ ...added, config: { fields: [{ name: "total", label: "Sum" }] } }])).toEqual(
      [],
    );
  });
});

describe("figures as a source (#30)", () => {
  const at = { x: 0, y: 0, w: 6, h: 5 };
  const chartOf = (figures: object, extra: Partial<PageWidget> = {}): PageWidget => ({
    id: "runs",
    type: "core/chart",
    at,
    data: { rows: { source: { figures } as never } },
    ...extra,
  });
  const statOf = (figures: object): PageWidget => ({
    id: "total",
    type: "core/stat",
    at: { x: 0, y: 0, w: 3, h: 3 },
    data: { value: { source: { figures } as never } },
  });
  const dashboard = (widgets: PageWidget[]) =>
    checkDashboard({ widgets }, tableOf).map((one) => `${one.path} ${one.message}`);
  const kinds = new KindRegistry();
  registerPlatformKinds(kinds);
  const dashboardManifest = (widget: PageWidget) =>
    kinds.validateManifest({
      kind: "dashboard",
      schemaVersion: 3,
      path: "boards/figures",
      workspace: "sandbox",
      ownership: "code",
      body: { title: "Figures", widgets: [widget] },
    });

  it("is read by a chart, a stat, a goal and a pivot on a dashboard", () => {
    expect(dashboard([chartOf({ names: ["runs.started", "runs.failed"] })])).toEqual([]);
    expect(
      dashboard([
        chartOf({ names: ["runs.started"], every: "day", scope: "tenant", by: "workspace" }),
      ]),
    ).toEqual([]);
    expect(dashboard([statOf({ names: ["runs.failed_share"], every: "all" })])).toEqual([]);
    expect(
      dashboard([
        {
          id: "pivot",
          type: "core/pivot",
          at,
          data: {
            rows: {
              source: {
                figures: { names: ["runs.started"], scope: "tenant", by: "workspace" },
              } as never,
            },
          },
        },
      ]),
    ).toEqual([]);
  });

  it("passes the schema, with one to six names of figures and nothing besides", () => {
    const ok = (figures: object) => dashboardManifest(chartOf(figures)).ok;
    expect(ok({ names: ["runs.started"] })).toBe(true);
    expect(ok({ names: ["runs.started"], every: "5m", scope: "workspace" })).toBe(true);
    expect(ok({ names: [] })).toBe(false);
    expect(
      ok({
        names: [
          "runs.started",
          "runs.failed",
          "runs.lost",
          "runs.ms",
          "requests.count",
          "rows.returned",
          "refused.count",
        ],
      }),
    ).toBe(false);
    expect(ok({ names: ["not.a.figure"] })).toBe(false);
    expect(ok({ names: ["runs.started"], every: "week" })).toBe(false);
    expect(ok({ names: ["runs.started"], scope: "instance" })).toBe(false);
    expect(ok({ names: ["runs.started"], by: "tenant" })).toBe(false);
    expect(ok({ names: ["runs.started"], rows: 1 })).toBe(false);
  });

  it("is refused on an app's page", () => {
    expect(
      checkInterface(body([chartOf({ names: ["runs.started"] })]), tableOf).map(
        (one) => `${one.path} ${one.message}`,
      ),
    ).toEqual([
      "/body/pages/0/widgets/0/data/rows/source figures are read on a dashboard, not on an app's page",
    ]);
  });

  it("is refused for a widget that does not read figures, and one that reads another shape", () => {
    const table: PageWidget = {
      id: "t",
      type: "core/table",
      at,
      data: { rows: { source: { figures: { names: ["runs.started"] } } as never } },
    };
    expect(dashboard([table])).toEqual([
      "/body/widgets/0/data/rows/source Table can't read figures",
    ]);
  });

  it("says when the figures are not the breakdowns the widget draws", () => {
    // A stat is one number: one figure, over the whole span.
    expect(dashboard([statOf({ names: ["runs.started"] })])[0]).toMatch(/broken down 0 ways/);
    expect(
      dashboard([statOf({ names: ["runs.started", "runs.failed"], every: "all" })])[0],
    ).toMatch(/reads one figure/);
    // A chart needs a period or `by`.
    expect(dashboard([chartOf({ names: ["runs.started"], every: "all" })])[0]).toMatch(
      /broken down 1 to 2 ways/,
    );
    // `by` needs the whole tenant's.
    expect(dashboard([chartOf({ names: ["runs.started"], by: "workspace" })])[0]).toMatch(
      /scope: tenant/,
    );
  });

  it("is narrowed by a range of dates only, by the column at", () => {
    const filterWidget: PageWidget = {
      id: "filters",
      type: "core/filter",
      at: { x: 0, y: 6, w: 12, h: 2 },
      config: {
        filters: [
          { name: "when", type: "date_range" },
          { name: "team", type: "text" },
        ],
      },
    };
    const bound = (filter: object) => {
      const widget = chartOf({ names: ["runs.started"] });
      widget.data = {
        rows: { source: widget.data?.rows?.source as never, filters: [filter as never] },
      };
      return dashboard([widget, filterWidget]);
    };
    expect(bound({ filter: "when", column: "at" })).toEqual([]);
    expect(bound({ filter: "when" })).toEqual([]);
    expect(bound({ filter: "when", column: "day" })[0]).toMatch(/column "at"/);
    expect(bound({ filter: "team", column: "at" })[0]).toMatch(/range of dates only/);
    expect(bound({ filter: "nope" })[0]).toMatch(/no filter "nope"/);
  });
});

describe("the name of an app and of its interface (BLD-06, D52)", () => {
  it("is at most 100 characters in both, so one limit holds for a name typed once", () => {
    const kinds = new KindRegistry();
    registerPlatformKinds(kinds);
    const long = "x".repeat(101);
    const app = (title: string) =>
      kinds.validateManifest({
        kind: "app",
        schemaVersion: 1,
        path: "sales",
        ownership: "ui",
        body: { title, interface: "screens/sales" },
      });
    const screen = (title: string) =>
      kinds.validateManifest({
        kind: "interface",
        schemaVersion: 2,
        path: "screens/sales",
        ownership: "ui",
        body: { title, pages: [{ id: "main", title: "Main", widgets: [] }] },
      });
    expect(screen("x".repeat(100)).ok).toBe(true);
    expect(app("x".repeat(100)).ok).toBe(true);
    expect(screen(long).ok).toBe(false);
    expect(app(long).ok).toBe(false);
  });
});

describe("the columns a confirmation's words name (#280)", () => {
  const clinics = {
    columns: { code: { type: "text", unique: true }, name: { type: "text" } },
    display: "name",
  } as unknown as TableBody;
  const visits = {
    columns: {
      number: { type: "text" },
      clinic: { type: "reference", references: "clinics" },
    },
  } as unknown as TableBody;
  const tables = (path: string) =>
    path === "clinics" ? clinics : path === "visits" ? visits : undefined;
  const page = (text: string): InterfaceBody => ({
    title: "Desk",
    pages: [
      {
        id: "main",
        title: "Visits",
        widgets: [
          {
            id: "list",
            type: "core/table",
            at: { x: 0, y: 0, w: 12, h: 6 },
            data: {
              rows: {
                source: {
                  visual: {
                    table: "visits",
                    joins: ["clinic"],
                    columns: ["number", "clinic", "clinic.code"],
                  },
                },
              },
            },
            config: {
              rowActions: [
                {
                  id: "close",
                  label: "Close",
                  action: {
                    confirm: { title: "Close it?", text },
                    steps: [{ do: "message", text: "Closed." }],
                  },
                },
              ],
            },
          } as PageWidget,
        ],
      },
    ],
  });
  const said = (text: string) =>
    checkInterface(page(text), tables).map((issue) => `${issue.path} ${issue.message}`);

  it("takes a column, a reference, a column of the row it points to, and a joined column", () => {
    expect(said("Close {number} at {clinic} ({clinic.code}, {clinic_code})?")).toEqual([]);
  });

  it("refuses a column the table lacks, one the other table lacks, and a path through a column that is no reference, naming each", () => {
    const at = "/body/pages/0/widgets/0/config/rowActions/0/action/confirm/text";
    expect(said("Close {numbr} at {clinic.cod} ({number.code})?")).toEqual([
      `${at} {numbr}: there is no column "numbr" in the table "visits"`,
      `${at} {clinic.cod}: there is no column "cod" in the table "clinics"`,
      `${at} {number.code}: "number" is not a reference, so it has no row to read "code" from`,
    ]);
  });
});

describe("a tenant widget's settings are checked as every other tenant schema is", () => {
  /** What "at once" is held to, as in schema-safety.test.ts: a pattern that backtracks takes seconds here. */
  const SOON_MS = 1000;
  const hint = { "x-volvel": { tab: "display", control: "text", label: "Name" } };
  // As a workspace has it stored: what was deployed is not checked again when a page uses it.
  const stored = (type: string, config: Record<string, unknown>): WidgetDefinition =>
    ({
      type,
      version: "1.0.0",
      title: "Named",
      description: "A name",
      category: "understand",
      icon: "gauge",
      surfaces: ["app", "dashboard"],
      data: {},
      config,
      events: {},
      layout: { min: { w: 2, h: 2 }, default: { w: 3, h: 3 } },
    }) as never;
  const deployed = (...definitions: WidgetDefinition[]) =>
    coreRegistry().withDeployed(
      definitions.map((definition) => ({
        type: definition.type,
        current: "1.0.0",
        versions: [{ version: "1.0.0", definition }],
      })),
    );
  const placed = (type: string, config: Record<string, unknown>): PageWidget => ({
    id: "w",
    type,
    version: "1.0.0",
    at: { x: 0, y: 0, w: 3, h: 3 },
    config,
  });
  const issues = (registry: WidgetRegistry, widget: PageWidget) =>
    checkInterface(body([widget]), tableOf, registry);

  it("a pattern that backtracks is run on RE2: a page that uses the widget is checked at once", () => {
    const named = stored("x/named", {
      type: "object",
      properties: { name: { type: "string", pattern: "^(a+)+$", ...hint } },
    });
    const started = performance.now();
    const found = issues(deployed(named), placed("x/named", { name: `${"a".repeat(27)}!` }));
    expect(performance.now() - started).toBeLessThan(SOON_MS);
    expect(found).toEqual([
      expect.objectContaining({ path: expect.stringContaining("/config/name") }),
    ]);
    expect(issues(deployed(named), placed("x/named", { name: "aaa" }))).toEqual([]);
  });

  it("settings whose schema cannot be run give a problem to show, never an error", () => {
    const ahead = stored("x/ahead", {
      type: "object",
      properties: { name: { type: "string", pattern: "^(?=a)", ...hint } },
    });
    const unique = stored("x/unique", {
      type: "object",
      properties: { names: { type: "array", uniqueItems: true, items: { type: "object" } } },
    });
    for (const [registry, widget] of [
      [deployed(ahead), placed("x/ahead", { name: "a" })],
      [deployed(unique), placed("x/unique", { names: [] })],
    ] as const) {
      const found = issues(registry, widget);
      expect(found).toHaveLength(1);
      expect(found[0]?.path).toMatch(/\/config$/);
    }
  });

  it("a deployed widget is used only as the type it was deployed as", () => {
    const moved = stored("core/moved", {
      type: "object",
      properties: { name: { type: "string", pattern: "^(a+)+$", ...hint } },
    });
    const registry = coreRegistry().withDeployed([
      { type: "x/moved", current: "1.0.0", versions: [{ version: "1.0.0", definition: moved }] },
    ]);
    const started = performance.now();
    const asCore = issues(registry, {
      ...placed("core/moved", { name: `${"a".repeat(27)}!` }),
      version: undefined,
    } as unknown as PageWidget);
    expect(performance.now() - started).toBeLessThan(SOON_MS);
    expect(asCore.map((one) => one.message)).toEqual(['there is no widget called "core/moved"']);
    expect(issues(registry, placed("x/moved", {})).map((one) => one.message)).toEqual([
      expect.stringContaining("was deployed as another widget's type"),
    ]);
  });

  it("settings are checked as a tenant's unless the definition is the platform's own", () => {
    // A definition that names a platform type is not the platform's because of its name.
    const lookalike = stored("core/lookalike", {
      type: "object",
      properties: { name: { type: "string", pattern: "^(a+)+$", ...hint } },
    });
    const { version: _, ...unversioned } = lookalike as WidgetDefinition & { version?: string };
    const registry = new WidgetRegistry([
      ...coreRegistry().list(),
      unversioned as WidgetDefinition,
    ]);
    const started = performance.now();
    const found = issues(registry, {
      // 30: the engine that backtracks is faster once warm, and still takes seconds here.
      ...placed("core/lookalike", { name: `${"a".repeat(30)}!` }),
      version: undefined,
    } as unknown as PageWidget);
    expect(performance.now() - started).toBeLessThan(SOON_MS);
    expect(found).toEqual([
      expect.objectContaining({ path: expect.stringContaining("/config/name") }),
    ]);
  });

  it("two workspaces' widgets whose settings have the same $id are each checked by their own", () => {
    const id = "https://example.com/settings.json";
    const first = stored("x/first", {
      $id: id,
      type: "object",
      properties: { name: { type: "string", ...hint } },
    });
    const second = stored("x/second", {
      $id: id,
      type: "object",
      properties: { name: { type: "number", ...hint } },
    });
    expect(issues(deployed(first), placed("x/first", { name: "a" }))).toEqual([]);
    expect(issues(deployed(second), placed("x/second", { name: 1 }))).toEqual([]);
    expect(issues(deployed(second), placed("x/second", { name: "a" }))).toEqual([
      expect.objectContaining({ path: expect.stringContaining("/config/name") }),
    ]);
  });
});
