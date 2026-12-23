// @vitest-environment happy-dom
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Workers } from "./screens/Execution.tsx";

const opened = vi.hoisted(() => vi.fn());
vi.mock("./help/store.ts", async (original) => ({
  ...(await original<typeof import("./help/store.ts")>()),
  openHelp: opened,
}));

import { answer, show } from "./testing.tsx";

const base = "/tenants/t1";
let routes: Record<string, (body: unknown) => unknown>;
let calls: { method: string; url: string; body: unknown }[];

beforeEach(() => {
  calls = [];
  routes = {};
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: true,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  vi.stubGlobal("fetch", async (address: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    const body = init.body ? JSON.parse(init.body as string) : undefined;
    calls.push({ method, url: address, body });
    const path = address.replace("/api/v1", "").split("?")[0] as string;
    const answer = routes[`${method} ${path}`];
    const value = answer ? answer(body) : method === "GET" ? { items: [] } : {};
    return new Response(JSON.stringify(value), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test("Workers says what the instance does from the state, not from the switch alone (GOV-23)", async () => {
  let state = "unavailable";
  let on = true;
  routes[`GET ${base}`] = () => ({ name: "Acme", slug: "acme", managedWorkers: on });
  routes[`PATCH ${base}`] = (body) => {
    on = (body as { managedWorkers: boolean }).managedWorkers;
    state = on ? "host" : "off";
    return {};
  };
  routes[`GET ${base}/managed-workers`] = () => ({ state });
  show(<Workers base={base} />);
  // The tenant allows it and the instance starts none for anyone: not "the instance starts workers".
  await screen.findByText(/starts no workers for any tenant/);
  expect(screen.queryByText(/The instance starts workers for the default pool/)).toBeNull();
  const reads = () => calls.filter((call) => call.url.endsWith("/managed-workers")).length;
  const before = reads();
  // Where the instance does start them, it says so, and turning the switch asks the state again.
  state = "host";
  fireEvent.click(screen.getByRole("button", { name: "Run only on our own workers" }));
  await answer("Stop");
  await screen.findByRole("button", { name: "Let the instance run workers" });
  await waitFor(() => expect(reads()).toBeGreaterThan(before));
  expect(screen.getByText("The instance starts no workers for this tenant.")).toBeTruthy();
});

test("where the instance would start workers and refuses, the line does not say it starts them (GOV-23)", async () => {
  routes[`GET ${base}`] = () => ({ name: "Acme", slug: "acme", managedWorkers: true });
  routes[`GET ${base}/managed-workers`] = () => ({ state: "refused" });
  show(<Workers base={base} />);
  await screen.findByText(/This tenant's code runs on standalone workers only/);
  expect(screen.queryByText(/The instance starts workers for the default pool/)).toBeNull();
  expect(screen.getByText(/would start workers for this tenant, and does not/)).toBeTruthy();
});

test("where the instance starts workers, the line says so (GOV-23)", async () => {
  routes[`GET ${base}`] = () => ({ name: "Acme", slug: "acme", managedWorkers: true });
  routes[`GET ${base}/managed-workers`] = () => ({ state: "host" });
  show(<Workers base={base} />);
  await screen.findByText("The instance starts workers for the default pool when there is work.");
});

test("turning the instance's workers off says what waits, and asks first (GOV-35)", async () => {
  routes[`GET ${base}`] = () => ({ name: "Acme", slug: "acme", managedWorkers: true });
  routes[`GET ${base}/managed-workers`] = () => ({ state: "host" });
  routes[`GET ${base}/worker-pools`] = () => ({
    items: [
      {
        id: null,
        name: null,
        description: "",
        credentials: 0,
        online: 0,
        lastSeenAt: null,
        workspaces: [],
        managed: true,
      },
    ],
  });
  routes[`PATCH ${base}`] = () => ({});
  show(<Workers base={base} />);
  fireEvent.click(await screen.findByRole("button", { name: "Run only on our own workers" }));
  const dialog = await screen.findByRole("dialog");
  expect(dialog.textContent).toContain("Stop the instance starting workers?");
  expect(dialog.textContent).toContain("No credential serves the default pool");
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(calls.filter((call) => call.method === "PATCH")).toHaveLength(0);
  fireEvent.click(screen.getByRole("button", { name: "Run only on our own workers" }));
  fireEvent.click(
    await within(await screen.findByRole("dialog")).findByRole("button", { name: "Stop" }),
  );
  await waitFor(() =>
    expect(calls.filter((call) => call.method === "PATCH")[0]?.body).toEqual({
      managedWorkers: false,
    }),
  );
});

test("the worker command hands the credential on standard input, never on the command line (GOV-36)", async () => {
  routes[`GET ${base}`] = () => ({ name: "Acme", slug: "acme", managedWorkers: false });
  routes[`GET ${base}/managed-workers`] = () => ({ state: "off" });
  routes[`POST ${base}/worker-credentials`] = () => ({
    id: "c1",
    name: "lan-1",
    prefix: "vwk_abc",
    token: "vwk_abcdef0123456789",
  });
  show(<Workers base={base} />);
  fireEvent.click(await screen.findByRole("button", { name: /Create credential/ }));
  fireEvent.change(await screen.findByLabelText("Name"), { target: { value: "lan-1" } });
  fireEvent.submit(screen.getByLabelText("Name").closest("form") as HTMLFormElement);
  const command = await screen.findByText(
    /vwk_abcdef0123456789.*volvel\/worker|volvel\/worker.*vwk_abcdef0123456789/,
  );
  expect(command.textContent).toContain("--token-stdin");
  expect(command.textContent).not.toMatch(/--token\s/);
  expect(command.textContent).toContain("vwk_abcdef0123456789");
  expect(screen.getByText(/Copy the credential of the default pool now/)).toBeTruthy();
});

test("a member who may not change workers is told so, and nothing offers to (GOV-37)", async () => {
  routes["GET /me"] = () => ({
    principal: { type: "member", id: "m1", name: "Rae", email: null },
    instancePermissions: [],
    tenants: [],
  });
  routes[`GET ${base}/access/member/m1`] = () => ({
    principal: {},
    sources: [],
    permissions: [{ permission: "worker:read" }],
  });
  routes[`GET ${base}`] = () => ({ name: "Acme", slug: "acme", managedWorkers: true });
  routes[`GET ${base}/managed-workers`] = () => ({ state: "host" });
  show(<Workers base={base} />);
  await screen.findByText(/You can see this tenant's workers, not change them|not change it/);
  const button = await screen.findByRole("button", { name: "Run only on our own workers" });
  expect((button.closest("fieldset") as HTMLFieldSetElement).disabled).toBe(true);
});

test("a worker credential can be for one workspace, and the list says which (GOV-P7)", async () => {
  routes[`GET ${base}`] = () => ({ name: "Acme", slug: "acme", managedWorkers: false });
  routes[`GET ${base}/managed-workers`] = () => ({ state: "off" });
  routes[`GET ${base}/workspaces`] = () => ({
    items: [
      { id: "w1", name: "Main" },
      { id: "w2", name: "Dev" },
    ],
  });
  routes[`GET ${base}/worker-credentials`] = () => ({
    items: [
      {
        id: "c1",
        name: "Warehouse",
        prefix: "vxw_aaaa",
        workspaceId: "w2",
        pool: null,
        revokedAt: null,
        createdAt: "2026-11-01T00:00:00.000Z",
      },
      {
        id: "c2",
        name: "Anywhere",
        prefix: "vxw_bbbb",
        workspaceId: null,
        pool: null,
        revokedAt: null,
        createdAt: "2026-11-01T00:00:00.000Z",
      },
    ],
  });
  routes[`POST ${base}/worker-credentials`] = () => ({ id: "c3", token: "vxw_secret" });
  show(<Workers base={base} />);
  await screen.findByText("Warehouse");
  expect(await screen.findByText("Dev")).toBeTruthy();
  expect(screen.getByText("Every workspace of the tenant")).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Create credential" }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.input(within(dialog).getByLabelText("Name"), { target: { value: "Branch office" } });
  await within(dialog).findByRole("option", { name: "Main" });
  fireEvent.change(within(dialog).getByLabelText("Runs code of"), { target: { value: "w1" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Create credential" }));
  await waitFor(() => expect(calls.some((call) => call.method === "POST")).toBe(true));
  expect(calls.find((call) => call.method === "POST")?.body).toEqual({
    name: "Branch office",
    workspaceId: "w1",
  });
});

test("p31 fc: a refused tenant's notice opens the page of the documentation that covers it, not 'the self-hosting guide'", async () => {
  routes[`GET ${base}`] = () => ({ name: "Acme", slug: "acme", managedWorkers: true });
  routes[`GET ${base}/managed-workers`] = () => ({ state: "refused" });
  show(<Workers base={base} />);
  await screen.findByText(/This tenant's code runs on standalone workers only/);
  expect(document.body.textContent).not.toContain("self-hosting guide");
  fireEvent.click(
    screen.getByRole("button", { name: "How managed workers are run and kept apart" }),
  );
  expect(opened).toHaveBeenCalledWith(
    "self-host/explanation/running/managed-workers-and-isolation",
  );
});

test("each pool lists the data sources it reads, a pool they wait on with no worker is marked, and a source's link opens on its pool (#600)", async () => {
  routes[`GET ${base}`] = () => ({ name: "Acme", slug: "acme", managedWorkers: false });
  routes[`GET ${base}/managed-workers`] = () => ({ state: "off" });
  const source = (path: string, reach: "instance" | "workers", workspace = "Main") => ({
    workspaceId: workspace === "Main" ? "w1" : "w2",
    workspace,
    path,
    reach,
  });
  routes[`GET ${base}/worker-pools`] = () => ({
    items: [
      {
        id: null,
        name: null,
        description: "",
        credentials: 0,
        online: 0,
        lastSeenAt: null,
        workspaces: [],
        managed: false,
        sources: [],
      },
      {
        id: "p1",
        name: "clinic",
        description: "Inside the clinic",
        credentials: 1,
        online: 0,
        lastSeenAt: null,
        workspaces: [],
        managed: false,
        sources: [
          source("old-records", "workers"),
          source("lab-results", "instance"),
          source("pharmacy", "workers", "Branch"),
          source("billing", "workers"),
        ],
      },
    ],
  });
  const task = (kind: string, waiting: number) => ({
    workspaceId: "w1",
    kind,
    pool: "clinic",
    connector: "postgres",
    waiting,
    noReader: null,
  });
  routes[`GET ${base}/queue`] = () => ({
    items: [],
    tasks: [task("describe-source", 1), task("read-source", 2)],
  });
  history.replaceState(null, "", "/t/t1/workers?pool=clinic");
  try {
    show(<Workers base={base} />);
    const link = await screen.findByRole("link", { name: "old-records" });
    expect(link.getAttribute("href")).toBe("/t/t1/workspaces/w1/sources/old-records");
    // Sources of two workspaces say which each is in; those only it reaches say so.
    expect(link.parentElement?.textContent).toBe("old-recordsin Mainonly through it");
    // Folded past three, opened on asking.
    expect(screen.queryByRole("link", { name: "billing" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "and 1 more" }));
    expect(await screen.findByRole("link", { name: "billing" })).toBeTruthy();
    // The pool the link asked for is the one picked out.
    const row = link.closest("tr") as HTMLElement;
    expect(row.className).toContain("bg-selected");
    // With sources to read and no worker online, it is marked, as a pool with scripts is.
    expect(within(row).getByText("No worker online").className).toContain("attention");
    // The default pool, with nothing waiting on it, is not, and reads none.
    expect(screen.getByText("None")).toBeTruthy();
    // The tasks waiting, by kind, reads of data sources first.
    expect((await screen.findByText(/tasks for Volvel waiting too/)).textContent).toBe(
      "3 tasks for Volvel waiting too: 2 reads of data sources, 1 read of a data source's tables.",
    );
  } finally {
    history.replaceState(null, "", "/");
  }
});
