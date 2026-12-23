// @vitest-environment happy-dom
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { isEditedKind, objectHref } from "./kit/objects.tsx";
import { ReferenceList } from "./kit/references.tsx";
import {
  ConnectionPage,
  EventPage,
  ScriptPage,
  SecretPage,
  TriggersOf,
  VariablePage,
} from "./screens/ObjectPages.tsx";
import { show } from "./testing.tsx";

const root = "/tenants/t1/workspaces/w1";
const link = "/t/t1/workspaces/w1";
let routes: Record<string, () => [number, unknown]>;
/** What was sent with a method other than GET: "PUT /path" and its body. */
let sent: { call: string; body: unknown }[];

beforeEach(() => {
  routes = {};
  sent = [];
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: true,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  vi.stubGlobal("fetch", async (address: string, init?: RequestInit) => {
    const url = new URL(address, "http://console.test");
    const path = url.pathname.replace("/api/v1", "");
    const method = init?.method ?? "GET";
    if (method !== "GET") {
      const call = `${method} ${path}`;
      sent.push({ call, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      const [status, body] = routes[call] ? routes[call]() : [404, { status: 404 }];
      return new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      });
    }
    const answer = routes[`${path}${url.search}`] ?? routes[path];
    const [status, body] = answer ? answer() : [404, { status: 404, detail: "Not found" }];
    return new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const uses = [
  {
    target: { kind: "connection", name: "erp" },
    by: { kind: "script", path: "orders/sync" },
    how: "calls it",
  },
  {
    target: { kind: "connection", name: "erp" },
    by: { kind: "flow", path: "orders/reorder" },
    how: "gives it to orders/sync in step a",
    draft: true,
  },
];

test("every kind of thing has a home to link to", () => {
  expect(objectHref(link, "connection", "erp")).toBe(`${link}/connections/erp`);
  expect(objectHref(link, "variable", "config/size")).toBe(`${link}/variables/config/size`);
  expect(objectHref(link, "secret", "TOKEN")).toBe(`${link}/secrets/TOKEN`);
  expect(objectHref(link, "event", "order/placed")).toBe(`${link}/events/order/placed`);
  expect(objectHref(link, "script", "orders/sync")).toBe(`${link}/scripts/orders/sync`);
  expect(objectHref(link, "flow", "orders/reorder")).toBe(`${link}/flows/orders/reorder`);
  expect(objectHref(link, "schedule", "nightly")).toBe(`${link}/triggers?trigger=nightly`);
  expect(objectHref(link, "table", "orders")).toBe(`${link}/tables/orders`);
  expect(objectHref(link, "dashboard", "ops/daily")).toBe(`${link}/dashboards/at/ops/daily`);
  expect(objectHref(link, "connection_group", "crm/accounts")).toBe(`${link}/connections`);
  expect(objectHref(link, "workspace", "settings")).toBe(`${link}/alerts`);
});

test("no kind is sent to an editor that does not exist for it (REL-07)", () => {
  const kinds = [
    "role",
    "connector",
    "connection",
    "connection_group",
    "variable",
    "table",
    "query",
    "data_source",
    "event",
    "script",
    "trigger_source",
    "schedule",
    "trigger",
    "flow",
    "theme",
    "interface",
    "dashboard",
    "doc",
    "app",
    "binding",
  ];
  for (const kind of kinds) {
    const to = objectHref(link, kind, "a/b");
    if (!isEditedKind(kind)) expect(to, kind).not.toContain("/resources/edit/");
  }
  expect(objectHref(link, "query", "sales/by-day")).toBe(`${link}/queries?query=sales%2Fby-day`);
  expect(objectHref(link, "data_source", "erp/db")).toBe(`${link}/sources/erp/db`);
  expect(objectHref(link, "doc", "guide/intro")).toBe(`${link}/docs/guide/intro`);
  expect(objectHref(link, "theme", "theme")).toBe(`${link}/resources`);
  expect(objectHref(link, "variable", "a/b")).toBe(`${link}/variables/a/b`);
  // A group's members are set on the Connections screen, where its groups are (CFG-10).
  expect(objectHref(link, "connection_group", "a/b")).toBe(`${link}/connections`);
});

test("what uses a thing is a list of links, drafts marked, and a failed read says so", async () => {
  routes[`${root}/references`] = () => [200, { items: uses }];
  show(<ReferenceList root={root} link={link} kind="connection" name="erp" />);
  const list = await screen.findByRole("list", { name: "What uses erp" });
  expect(within(list).getByRole("link", { name: "orders/sync" }).getAttribute("href")).toBe(
    `${link}/scripts/orders/sync`,
  );
  expect(within(list).getByText("in a draft")).toBeTruthy();
  cleanup();
  routes[`${root}/references`] = () => [500, { status: 500, detail: "The database is busy." }];
  show(<ReferenceList root={root} link={link} kind="connection" name="erp" />);
  expect(await screen.findByText(/What uses it could not be read/)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
});

test("a connection has a page with where it points and what uses it", async () => {
  routes[`${root}/connection-bindings/erp`] = () => [
    200,
    {
      path: "erp",
      connector: "http",
      description: "The ERP",
      defined: true,
      bound: true,
      config: { baseUrl: "https://erp.example" },
      hasCredential: true,
      updatedAt: "2026-11-16T10:00:00.000Z",
      health: null,
    },
  ];
  routes[`${root}/references`] = () => [200, { items: uses }];
  history.replaceState(null, "", `${link}/connections/erp?tab=used-by`);
  show(<ConnectionPage root={root} link={link} path="erp" />);
  expect(await screen.findByRole("heading", { level: 1, name: "erp" })).toBeTruthy();
  expect(screen.getByText("Set up here")).toBeTruthy();
  // Opened on the tab its address names.
  expect(await screen.findByRole("list", { name: "What uses erp" })).toBeTruthy();
  fireEvent.click(screen.getByRole("tab", { name: "Where it points" }));
  await waitFor(() => expect(new URLSearchParams(location.search).get("tab")).toBe("settings"));
  history.replaceState(null, "", "/");
});

test("a variable, a secret, an event and a script each have a page; an unknown one says so", async () => {
  routes[`${root}/variable-values/config/size`] = () => [
    200,
    { path: "config/size", description: "", default: "5", value: null },
  ];
  routes[`${root}/secrets`] = () => [
    200,
    { items: [{ name: "TOKEN", updatedAt: "2026-11-16T10:00:00.000Z" }] },
  ];
  routes[`${root}/resources/order/placed`] = () => [
    200,
    {
      kind: "event",
      path: "order/placed",
      ownership: "ui",
      version: 2,
      body: { description: "An order came in" },
    },
  ];
  routes[`${root}/scripts`] = () => [
    200,
    {
      items: [{ path: "orders/sync", description: "Syncs orders", ownership: "ui", lastRun: null }],
    },
  ];
  routes[`${root}/references`] = () => [200, { items: [] }];

  show(<VariablePage root={root} link={link} path="config/size" />);
  expect(await screen.findByText("The default: 5")).toBeTruthy();
  cleanup();
  show(<SecretPage root={root} link={link} name="TOKEN" />);
  expect(await screen.findByRole("heading", { level: 1, name: "TOKEN" })).toBeTruthy();
  cleanup();
  show(<EventPage root={root} link={link} path="order/placed" />);
  expect(await screen.findByText("An order came in")).toBeTruthy();
  cleanup();
  show(<ScriptPage root={root} link={link} path="orders/sync" />);
  expect(await screen.findByRole("button", { name: "Open the code" })).toBeTruthy();
  expect(screen.getByRole("tab", { name: "Triggers" })).toBeTruthy();
  cleanup();
  show(<SecretPage root={root} link={link} name="MISSING" />);
  expect(await screen.findByRole("link", { name: "Go to the secrets" })).toBeTruthy();
});

test("a trigger inside a flow links to Triggers by its path and node, so it opens chosen there", async () => {
  routes[`/tenants/t1/workspaces/w1/triggers`] = () => [
    200,
    {
      items: [
        {
          path: "intake/route",
          node: "nightly",
          type: "schedule",
          script: "intake/route",
          targetKind: "flow",
          enabled: true,
          cron: "0 2 * * *",
          timezone: null,
          nextFireAt: null,
          paused: null,
        },
        {
          path: "reminders/hourly",
          node: "",
          type: "schedule",
          script: "intake/route",
          targetKind: "flow",
          enabled: true,
          cron: "0 * * * *",
          timezone: null,
          nextFireAt: null,
          paused: null,
        },
      ],
    },
  ];
  show(<TriggersOf root={root} link={link} kind="flow" path="intake/route" />);
  const grid = await screen.findByRole("grid", { name: "Triggers of intake/route" });
  expect(within(grid).getByRole("link", { name: "intake/route" }).getAttribute("href")).toBe(
    `${link}/triggers?trigger=intake%2Froute%23nightly`,
  );
  // A trigger of its own, with no node, is linked by its path alone.
  expect(within(grid).getByRole("link", { name: "reminders/hourly" }).getAttribute("href")).toBe(
    `${link}/triggers?trigger=reminders%2Fhourly`,
  );
});

test("a bound connection's page has Unbind, which asks naming what uses it, then shows it not set up (CFG-MP1)", async () => {
  let bound = true;
  const calls: string[] = [];
  vi.stubGlobal("fetch", async (address: string, init: RequestInit = {}) => {
    const url = new URL(address, "http://console.test");
    const path = url.pathname.replace("/api/v1", "");
    calls.push(`${init.method ?? "GET"} ${path}`);
    if (init.method === "DELETE") {
      bound = false;
      return new Response(null, { status: 204 });
    }
    const body = path.endsWith("/references")
      ? { items: uses }
      : {
          path: "erp",
          connector: "http",
          description: "",
          defined: true,
          bound,
          config: bound ? { baseUrl: "https://erp.example" } : null,
          hasCredential: bound,
          health: null,
        };
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
  history.replaceState(null, "", `${link}/connections/erp`);
  show(<ConnectionPage root={root} link={link} path="erp" />);
  fireEvent.click(await screen.findByRole("button", { name: "Remove from here" }));
  const dialog = await screen.findByRole("dialog");
  expect(dialog.textContent).toMatch(/Used by 2: orders\/sync and orders\/reorder/);
  fireEvent.click(within(dialog).getByRole("button", { name: "Remove from here" }));
  await screen.findByText("Not set up here");
  expect(calls).toContain(`DELETE ${root}/connection-bindings/erp`);
  expect(screen.queryByRole("button", { name: "Remove from here" })).toBeNull();
  history.replaceState(null, "", "/");
});

test("a script's page shows the settings it runs with, as the editor sets them (SCR-08)", async () => {
  routes[`${root}/scripts`] = () => [
    200,
    { items: [{ path: "orders/sync", description: "", ownership: "ui", lastRun: null }] },
  ];
  routes[`${root}/references`] = () => [200, { items: [] }];
  routes[`${root}/resources/orders/sync`] = () => [
    200,
    {
      kind: "script",
      path: "orders/sync",
      ownership: "ui",
      version: 3,
      body: {
        timeoutSeconds: 90,
        memoryMb: 512,
        concurrency: { key: "/customer", limit: 2 },
        worker: "heavy",
        onFailure: { notify: "ops" },
        retries: { limit: 3, delaySeconds: 10, backoff: true },
        uses: {
          connections: ["erp"],
          secrets: [],
          variables: [],
          tables: ["orders"],
          sources: ["warehouse"],
          events: ["order/synced"],
          connectionGroups: ["crm/accounts"],
        },
      },
    },
  ];
  show(<ScriptPage root={root} link={link} path="orders/sync" />);
  fireEvent.click(await screen.findByRole("tab", { name: "Settings" }));
  // The same six sections as the editor's Settings tab, each a sentence (POLISH-013).
  const panel = await screen.findByRole("region", { name: "How it runs" });
  expect(panel.textContent).toContain(
    "Gives up after 90 s, then tried again 3 times, 10 s apart and longer each time",
  );
  expect(panel.textContent).toContain("The heavy pool · up to 512 MB · 2 at a time");
  const reach = screen.getByRole("region", { name: "What it can reach" }).textContent;
  for (const name of ["orders", "erp", "warehouse", "order/synced", "crm/accounts"])
    expect(reach).toContain(name);
  expect(screen.getByRole("region", { name: "If it fails" }).textContent).toContain("ops");
  expect(
    screen.getAllByRole("heading", { level: 3 }).map((heading) => heading.textContent),
  ).toEqual([
    "What it does",
    "Input",
    "What it can reach",
    "How it runs",
    "If it fails",
    "In flows",
  ]);
});

test("w-builder 7: a script that is never tried again says so, not '0 times, waiting longer each time'", async () => {
  routes[`${root}/scripts`] = () => [
    200,
    { items: [{ path: "orders/once", description: "", ownership: "ui", lastRun: null }] },
  ];
  routes[`${root}/references`] = () => [200, { items: [] }];
  routes[`${root}/resources/orders/once`] = () => [
    200,
    {
      kind: "script",
      path: "orders/once",
      ownership: "ui",
      version: 1,
      body: { retries: { limit: 0, delaySeconds: 30, backoff: true } },
    },
  ];
  show(<ScriptPage root={root} link={link} path="orders/once" />);
  fireEvent.click(await screen.findByRole("tab", { name: "Settings" }));
  const runs = await screen.findByRole("region", { name: "How it runs" });
  expect(runs.textContent).toContain("and is not tried again");
  expect(runs.textContent).not.toContain("longer each time");
});

test("MP-1: a script's settings are changed on its page, and saved as a draft", async () => {
  routes[`${root}/scripts`] = () => [
    200,
    { items: [{ path: "orders/sync", description: "", ownership: "ui", lastRun: null }] },
  ];
  routes[`${root}/references`] = () => [200, { items: [] }];
  routes[`${root}/resources/orders/sync`] = () => [
    200,
    {
      kind: "script",
      path: "orders/sync",
      ownership: "ui",
      version: 3,
      body: { timeoutSeconds: 90, memoryMb: 512, source: { language: "typescript", code: "x" } },
    },
  ];
  routes[`PUT ${root}/drafts/orders/sync`] = () => [200, { revision: 1, body: {} }];
  show(<ScriptPage root={root} link={link} path="orders/sync" />);
  fireEvent.click(await screen.findByRole("tab", { name: "Settings" }));
  fireEvent.click(await screen.findByRole("button", { name: "Change how it runs" }));
  const memory = (await screen.findByLabelText(/^Memory/)) as HTMLInputElement;
  expect(memory.value).toBe("512");
  fireEvent.change(memory, { target: { value: "1024" } });
  // Saved to the draft a moment after the change, as in the editor.
  await screen.findByText(/Saved to the draft\. It runs this way once it is deployed\./);
  const put = sent.find((one) => one.call === `PUT ${root}/drafts/orders/sync`);
  expect(put?.body).toMatchObject({
    kind: "script",
    body: { timeoutSeconds: 90, memoryMb: 1024, source: { code: "x" } },
  });
  // The first draft over what is deployed names no revision.
  expect(put?.body).not.toHaveProperty("revision");
});

test("MP-1: in production, or for a script a repository holds, the settings are read only", async () => {
  routes[`${root}/scripts`] = () => [
    200,
    { items: [{ path: "orders/sync", description: "", ownership: "ui", lastRun: null }] },
  ];
  routes[`${root}/references`] = () => [200, { items: [] }];
  routes[`${root}/resources/orders/sync`] = () => [
    200,
    { kind: "script", path: "orders/sync", ownership: "ui", version: 3, body: {} },
  ];
  show(<ScriptPage root={root} link={link} path="orders/sync" production />);
  fireEvent.click(await screen.findByRole("tab", { name: "Settings" }));
  await screen.findByText(/reach production by promotion/);
  expect(screen.queryByRole("button", { name: /^Change / })).toBeNull();
});

test("a script the repository holds offers no way to change its settings (P31)", async () => {
  routes[`${root}/scripts`] = () => [
    200,
    { items: [{ path: "orders/sync", description: "", ownership: "code", lastRun: null }] },
  ];
  routes[`${root}/references`] = () => [200, { items: [] }];
  routes[`${root}/resources/orders/sync`] = () => [
    200,
    { kind: "script", path: "orders/sync", ownership: "code", version: 3, body: {} },
  ];
  show(<ScriptPage root={root} link={link} path="orders/sync" />);
  fireEvent.click(await screen.findByRole("tab", { name: "Settings" }));
  await screen.findByText(/repository/);
  expect(screen.queryByRole("button", { name: /^Change / })).toBeNull();
});

const scriptList = (path: string, extra = {}) => {
  routes[`${root}/scripts`] = () => [
    200,
    { items: [{ path, description: "", ownership: "ui", lastRun: null, ...extra }] },
  ];
  routes[`${root}/references`] = () => [200, { items: [] }];
};

test("R-last: a script that has only a draft shows the draft's settings, and says it is a draft", async () => {
  scriptList("orders/new", { draft: "new" });
  routes[`${root}/drafts`] = () => [200, { items: [{ path: "orders/new" }] }];
  routes[`${root}/drafts/orders/new`] = () => [
    200,
    {
      path: "orders/new",
      kind: "script",
      schemaVersion: 1,
      revision: 2,
      deleted: false,
      body: { timeoutSeconds: 45, source: { language: "typescript", code: "x" } },
    },
  ];
  show(<ScriptPage root={root} link={link} path="orders/new" />);
  fireEvent.click(await screen.findByRole("tab", { name: "Settings" }));
  await screen.findByText(/^Gives up after 45 s/);
  expect(screen.queryByText(/Could not load the settings/)).toBeNull();
  expect(screen.getByText(/only a draft and is not deployed yet/)).toBeTruthy();
});

test("R-last: a script with a draft over a deployed version reads the draft and says so, also after a reload", async () => {
  scriptList("orders/sync");
  routes[`${root}/resources/orders/sync`] = () => [
    200,
    {
      kind: "script",
      path: "orders/sync",
      ownership: "ui",
      version: 3,
      body: { timeoutSeconds: 90 },
    },
  ];
  routes[`${root}/drafts`] = () => [200, { items: [{ path: "orders/sync" }] }];
  routes[`${root}/drafts/orders/sync`] = () => [
    200,
    {
      path: "orders/sync",
      kind: "script",
      schemaVersion: 1,
      revision: 1,
      deleted: false,
      body: { timeoutSeconds: 120 },
    },
  ];
  show(<ScriptPage root={root} link={link} path="orders/sync" />);
  fireEvent.click(await screen.findByRole("tab", { name: "Settings" }));
  await screen.findByText(/^Gives up after 120 s/);
  expect(screen.queryByText(/^Gives up after 90 s/)).toBeNull();
  expect(screen.getByText(/This script has a draft\. These are the draft's settings/)).toBeTruthy();
});

test("R-last: a script with neither a deployed version nor a draft still says it could not be loaded", async () => {
  scriptList("orders/none");
  show(<ScriptPage root={root} link={link} path="orders/none" />);
  fireEvent.click(await screen.findByRole("tab", { name: "Settings" }));
  await screen.findByText(/Could not load the settings/);
});
