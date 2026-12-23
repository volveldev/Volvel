// @vitest-environment happy-dom
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { navigate } from "./router.tsx";
import { Alerts } from "./screens/Alerts.tsx";
import { QueuePanel } from "./screens/Execution.tsx";
import { answer, show } from "./testing.tsx";

const root = "/tenants/t1/workspaces/w1";
const link = "/t/t1/workspaces/w1";
let calls: { method: string; url: string; body: unknown }[];

beforeEach(() => {
  calls = [];
  vi.stubGlobal("fetch", async (address: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    const body = init.body ? JSON.parse(init.body as string) : undefined;
    calls.push({ method, url: address, body });
    const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
    const path = new URL(address, "http://x").pathname;
    if (method === "PATCH") return json({});
    if (path.endsWith("/alert-settings")) {
      return json({
        default: { notify: "chat" },
        overrides: [{ path: "orders/sync", ownership: "code", script: "orders/on-failure" }],
      });
    }
    if (path.endsWith("/alerts")) {
      return json({
        items: [
          {
            kind: "run",
            id: "r1",
            name: "orders/sync",
            at: new Date().toISOString(),
            error: "The ERP refused",
            notified: true,
            notifyError: null,
            handlerRunId: null,
            handlerError: null,
            repeats: 19,
          },
          {
            kind: "pipeline_run",
            id: "p1",
            name: "Sales (sales)",
            pipeline: "sales",
            pipelineTitle: "Sales",
            at: new Date().toISOString(),
            error: "A model failed.",
            notified: true,
            notifyError: null,
            handlerRunId: null,
            handlerError: null,
            repeats: 0,
          },
        ],
        nextBefore: null,
      });
    }
    if (path.endsWith("/scripts")) return json({ items: [{ path: "orders/on-failure" }] });
    if (path.endsWith("/connection-bindings")) {
      return json({
        items: [
          { path: "chat", connector: "http", bound: true },
          { path: "mail", connector: "smtp", bound: true },
        ],
      });
    }
    if (path.endsWith("/queue")) {
      return json({
        items: [
          {
            workspaceId: "w1",
            workspace: "main",
            pool: null,
            due: 42,
            later: 3,
            running: 4,
            oldestSeconds: 750,
          },
        ],
        tasks: [
          {
            workspaceId: "w1",
            kind: "describe",
            pool: null,
            connector: null,
            waiting: 2,
            noReader: null,
          },
          {
            workspaceId: "w1",
            kind: "extract",
            pool: "clinic",
            connector: "sqlserver",
            waiting: 1,
            noReader:
              'No worker of the pool "clinic" reads SQL Server sources. Upgrade the worker to 0.12 or later.',
          },
        ],
      });
    }
    if (path.endsWith("/workers")) {
      return json({
        items: [
          {
            id: "k1",
            credentialName: "plant",
            managed: false,
            version: "0.5.0",
            outdated: true,
            connectors: ["postgres"],
            connectorsSaid: false,
            running: [{ runId: "r9", workspaceId: "w1", script: "orders/sync", startedAt: null }],
          },
          {
            id: "k2",
            credentialName: "clinic",
            managed: false,
            version: "0.12.0",
            outdated: false,
            connectors: ["mysql", "postgres", "sqlserver"],
            connectorsSaid: true,
            running: [],
          },
        ],
      });
    }
    return json({ items: [] });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test("the default is changed and saved; overrides and recent alerts are listed", async () => {
  show(<Alerts root={root} link={link} workspaceRoot={root} editable />);
  const handler = (await screen.findByLabelText("Start a script")) as HTMLSelectElement;
  await waitFor(() => expect(handler.options.length).toBe(2));
  // Only http connections can be posted to.
  const post = screen.getByLabelText("Post to a connection") as HTMLSelectElement;
  await waitFor(() => expect(post.value).toBe("chat"));
  expect([...post.options].map((one) => one.value)).toEqual(["", "chat"]);
  fireEvent.change(handler, { target: { value: "orders/on-failure" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() =>
    expect(calls.find((one) => one.method === "PATCH")).toMatchObject({
      url: `/api/v1${root}`,
      body: { failureAlert: { script: "orders/on-failure", notify: "chat" } },
    }),
  );
  const overrides = within(screen.getByRole("region", { name: "Set by scripts" }));
  expect(overrides.getByText("starts orders/on-failure")).toBeTruthy();
  const recent = within(screen.getByRole("region", { name: "Recent alerts" }));
  expect(recent.getByText("+19 more")).toBeTruthy();
  expect(recent.getByRole("link", { name: "orders/sync" }).getAttribute("href")).toBe(
    `${link}/runs/r1`,
  );
});

test("the queue says where runs wait and for how long, and what each worker holds", async () => {
  show(<QueuePanel base="/tenants/t1" />);
  expect(await screen.findByText("Runs are waiting in main, the oldest for 12m 30s.")).toBeTruthy();
  expect(screen.getByRole("link", { name: "main" }).getAttribute("href")).toBe(
    "/t/t1/workspaces/w1/runs?status=queued",
  );
  expect(screen.getByText(/3 tasks for Volvel waiting/)).toBeTruthy();
  expect(await screen.findByText("Older version")).toBeTruthy();
  expect(screen.getByText("running orders/sync")).toBeTruthy();
  // What each worker reads, beside its version: one that says nothing reads PostgreSQL only.
  expect(screen.getByText("reads PostgreSQL only")).toBeTruthy();
  expect(screen.getByText("Older than 0.12")).toBeTruthy();
  expect(screen.getByText("reads MySQL, PostgreSQL, SQL Server")).toBeTruthy();
  // A read waiting for a worker that reads its database says which, in the control plane's words.
  expect(document.querySelector("[data-unread-tasks=sqlserver]")?.textContent).toBe(
    'A read of a SQL Server source is waiting. No worker of the pool "clinic" reads SQL Server sources. Upgrade the worker to 0.12 or later.',
  );
});

test("the queue's workers are drawn while loading, and when none is online", async () => {
  const served = globalThis.fetch;
  vi.stubGlobal("fetch", async (address: string, init?: RequestInit) =>
    address.split("?")[0]?.endsWith("/workers")
      ? new Response(JSON.stringify({ items: [] }), { status: 200 })
      : served(address, init),
  );
  show(<QueuePanel base="/tenants/t1" />);
  expect(await screen.findByText("No worker online.")).toBeTruthy();
});

test("a viewer reads the alert settings and is offered no Save or test (OPS-35)", async () => {
  const served = globalThis.fetch;
  let allowed: string[] = [];
  vi.stubGlobal("fetch", async (address: string, init?: RequestInit) =>
    address.split("?")[0]?.endsWith("/allowed")
      ? new Response(JSON.stringify({ allowed }), { status: 200 })
      : served(address, init),
  );
  show(<Alerts root={root} link={link} workspaceRoot={root} editable />);
  const post = (await screen.findByLabelText("Post to a connection")) as HTMLSelectElement;
  await waitFor(() => expect(post.value).toBe("chat"));
  await new Promise((resolve) => setTimeout(resolve, 100));
  // Greyed under the line that says what it takes: inside a fieldset that is off.
  expect((post.closest("fieldset") as HTMLFieldSetElement).disabled).toBe(true);
  expect(document.body.textContent).toContain("It needs workspace:write");
  const buttons = ["Save", "Send a test alert"].flatMap((name) =>
    screen.queryAllByRole("button", { name }),
  );
  // Save asks workspace:write, the test asks connection:write (its own route): each is off itself.
  expect(buttons.length).toBe(2);
  expect(buttons.every((one) => (one as HTMLButtonElement).disabled)).toBe(true);
  cleanup();
  allowed = ["workspace:write", "connection:write"];
  show(<Alerts root={root} link={link} workspaceRoot={root} editable />);
  expect(await screen.findByRole("button", { name: "Save" })).toBeTruthy();
  expect(await screen.findByRole("button", { name: "Send a test alert" })).toBeTruthy();
});

test("a pipeline run's alert names the pipeline by its title, with its path (#812)", async () => {
  show(<Alerts root={root} link={link} workspaceRoot={root} editable />);
  const run = await screen.findByRole("link", { name: "Sales sales" });
  expect(run.getAttribute("href")).toBe(`${link}/pipeline-runs/p1`);
});

test("leaving the alerts with a choice that is not saved asks first", async () => {
  show(<Alerts root={root} link={link} workspaceRoot={root} editable />);
  const handler = (await screen.findByLabelText("Start a script")) as HTMLSelectElement;
  await waitFor(() => expect(handler.options.length).toBe(2));
  fireEvent.change(handler, { target: { value: "orders/on-failure" } });
  await waitFor(() =>
    expect((screen.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(
      false,
    ),
  );
  void navigate("/elsewhere");
  expect(await answer("Stay")).toContain("Your changes to the alerts are not saved.");
  expect(location.pathname).not.toBe("/elsewhere");
});

test("#1179: settings that could not be read cannot be saved over: the other choice is kept", async () => {
  const served = globalThis.fetch;
  let refuse = true;
  vi.stubGlobal("fetch", async (address: string, init?: RequestInit) =>
    refuse && address.endsWith("/alert-settings")
      ? new Response(JSON.stringify({ status: 500, detail: "No answer." }), { status: 500 })
      : served(address, init),
  );
  show(<Alerts root={root} link={link} workspaceRoot={root} editable />);
  await screen.findByText(/Could not load the alert settings/);
  // The other lists were read, so all that is missing is what is stored.
  await waitFor(() =>
    expect(calls.filter((one) => /scripts|connection-bindings/.test(one.url))).toHaveLength(2),
  );
  await new Promise((resolve) => setTimeout(resolve, 50));
  const early = screen.queryByLabelText("Start a script");
  if (early) {
    fireEvent.change(early, { target: { value: "orders/on-failure" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(calls.some((one) => one.method === "PATCH")).toBe(true));
  }
  // Without the stored connection in it, a save would take it away.
  expect(calls.filter((one) => one.method === "PATCH").map((one) => one.body)).toEqual([]);
  expect(early).toBeNull();
  expect(screen.queryByRole("button", { name: "Save" })).toBeNull();

  refuse = false;
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  fireEvent.change(await screen.findByLabelText("Start a script"), {
    target: { value: "orders/on-failure" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() =>
    expect(calls.find((one) => one.method === "PATCH")?.body).toEqual({
      failureAlert: { script: "orders/on-failure", notify: "chat" },
    }),
  );
});

test("#1207: a save keeps what someone else chose meanwhile, and says so when it is the same choice", async () => {
  const served = globalThis.fetch;
  let stored: { script?: string; notify?: string } = {};
  vi.stubGlobal("fetch", async (address: string, init: RequestInit = {}) => {
    if (address.endsWith("/alert-settings"))
      return new Response(JSON.stringify({ default: stored, overrides: [] }));
    if (init.method === "PATCH") stored = JSON.parse(init.body as string).failureAlert;
    return served(address, init);
  });
  show(<Alerts root={root} link={link} workspaceRoot={root} editable />);
  const post = (await screen.findByLabelText("Post to a connection")) as HTMLSelectElement;
  await waitFor(() => expect(post.options.length).toBe(2));
  // The other person selects a script, this one a connection.
  stored = { script: "orders/on-failure" };
  fireEvent.change(post, { target: { value: "chat" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(stored).toEqual({ script: "orders/on-failure", notify: "chat" }));

  // Both change the script: nothing is saved until this person has seen the other choice.
  const handler = screen.getByLabelText("Start a script") as HTMLSelectElement;
  await waitFor(() => expect(handler.value).toBe("orders/on-failure"));
  stored = { script: "orders/other", notify: "chat" };
  fireEvent.change(handler, { target: { value: "" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await screen.findByText(/“Start a script” is now orders\/other/);
  expect(stored.script).toBe("orders/other");
  expect(handler.value).toBe("");
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(stored).toEqual({ notify: "chat" }));
});

test("#1046: with no script and no connection chosen, the page says no alert is sent", async () => {
  show(<Alerts root={root} link={link} workspaceRoot={root} editable />);
  const post = (await screen.findByLabelText("Post to a connection")) as HTMLSelectElement;
  await waitFor(() => expect(post.value).toBe("chat"));
  fireEvent.change(post, { target: { value: "" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(calls.some((one) => one.method === "PATCH")).toBe(true));
  await waitFor(() => expect(document.body.textContent).toContain("sends no alert by default now"));
});

test("#1046, #1207: None saved beside a script someone else chose does not say that no alert is sent", async () => {
  const served = globalThis.fetch;
  let stored: { script?: string; notify?: string } = { notify: "chat" };
  vi.stubGlobal("fetch", async (address: string, init: RequestInit = {}) => {
    if (address.endsWith("/alert-settings"))
      return new Response(JSON.stringify({ default: stored, overrides: [] }));
    if (init.method === "PATCH") stored = JSON.parse(init.body as string).failureAlert;
    return served(address, init);
  });
  show(<Alerts root={root} link={link} workspaceRoot={root} editable />);
  const post = (await screen.findByLabelText("Post to a connection")) as HTMLSelectElement;
  await waitFor(() => expect(post.value).toBe("chat"));
  // The other person selects a script, which this screen does not show yet.
  stored = { script: "orders/on-failure", notify: "chat" };
  fireEvent.change(post, { target: { value: "" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(stored).toEqual({ script: "orders/on-failure" }));
  await waitFor(() => expect(document.body.textContent).toContain("Alerts will go there"));
  expect(document.body.textContent).not.toContain("sends no alert by default now");
});
