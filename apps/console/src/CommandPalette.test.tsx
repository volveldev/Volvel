// @vitest-environment happy-dom
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { CommandPalette, ShortcutSheet } from "./kit/CommandPalette.tsx";
import { Current } from "./kit/current.ts";
import { openShortcuts } from "./kit/keys.ts";
import { resetPreferences } from "./prefs.ts";
import { show } from "./testing.tsx";

const T = "t1";
const W = "w1";
const RUN = "01a1dd14-0000-7000-8000-000000000123";
let calls: { method: string; url: string; body: unknown }[];

let searchFails = false;

beforeEach(() => {
  calls = [];
  searchFails = false;
  localStorage.clear();
  resetPreferences();
  vi.stubGlobal("fetch", async (address: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    const body = init.body ? JSON.parse(init.body as string) : undefined;
    calls.push({ method, url: address, body });
    const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
    const url = new URL(address, "http://x");
    if (url.pathname.endsWith("/me/recent-items")) {
      return json({
        items: [
          {
            kind: "script",
            ref: "orders/sync",
            workspaceId: W,
            workspaceSlug: "dev",
            title: "orders/sync",
            visitedAt: "2026-11-14T10:00:00Z",
          },
        ],
      });
    }
    if (url.pathname.endsWith("/search")) {
      if (searchFails) {
        return new Response(
          JSON.stringify({ status: 500, detail: "Broken", requestId: "req_search_1" }),
          {
            status: 500,
            headers: { "content-type": "application/problem+json" },
          },
        );
      }
      const q = url.searchParams.get("q") ?? "";
      if (q === RUN) {
        return json({
          items: [
            {
              kind: "run",
              id: RUN,
              ref: RUN,
              workspaceId: W,
              workspaceSlug: "dev",
              title: "reminders/send",
              hint: "failed",
            },
          ],
        });
      }
      if (q === "nothing-here") return json({ items: [] });
      if (q === "inventory") {
        return json({
          items: [
            {
              kind: "folder",
              id: "f1",
              ref: "inventory",
              path: "inventory",
              workspaceId: W,
              workspaceSlug: "dev",
              title: "Inventory",
              hint: "Stock at each clinic",
            },
            {
              kind: "flow",
              id: "r3",
              ref: "inventory/reorder",
              path: "inventory/reorder",
              workspaceId: W,
              workspaceSlug: "dev",
              title: "Reorder stock",
              hint: "In Inventory",
            },
          ],
        });
      }
      if (q === "zeta") {
        const one = (kind: string, ref: string) => ({
          kind,
          id: `id-${kind}`,
          ref,
          workspaceId: W,
          workspaceSlug: "dev",
          title: ref,
          hint: null,
        });
        return json({
          items: [
            one("variable", "zeta/region"),
            one("secret", "ZETA_TOKEN"),
            one("query", "zeta/late-orders"),
            one("data_source", "zeta/warehouse"),
          ],
        });
      }
      return json({
        items: [
          {
            kind: "script",
            id: "r1",
            ref: "reminders/send",
            workspaceId: W,
            workspaceSlug: "dev",
            title: "reminders/send",
            hint: null,
          },
          {
            kind: "schedule",
            id: "r2",
            ref: "reminders/hourly",
            workspaceId: "w2",
            workspaceSlug: "main",
            title: "reminders/hourly",
            hint: null,
          },
        ],
      });
    }
    if (url.pathname.endsWith("/flows")) {
      return json({
        items: [
          { path: "orders/intake", triggers: ["manual"], version: 3 },
          { path: "orders/draft-only", triggers: ["manual"], version: null },
        ],
      });
    }
    if (url.pathname.endsWith("/scripts")) {
      return json({ items: [{ path: "agent/find-client" }, { path: "orders/sync" }] });
    }
    if (url.pathname.includes("/resources/")) {
      return json({
        body: {
          input: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
        },
      });
    }
    if (method === "POST" && url.pathname.endsWith("/runs")) return json({ id: "new-run" }, 201);
    return json({ items: [] });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  history.replaceState(null, "", "/");
});

const palette = () =>
  show(
    <CommandPalette
      open
      onClose={() => {}}
      destinations={[{ key: "secrets", label: "Secrets", to: `/t/${T}/workspaces/${W}/secrets` }]}
      tenantId={T}
      workspaceId={W}
      workspaceType="dev"
      workspaces={[
        { id: W, name: "Dev" },
        { id: "w2", name: "Main" },
      ]}
    />,
  );
const box = () => screen.getByRole("combobox");
const type = (text: string) => fireEvent.change(box(), { target: { value: text } });
const press = (key: string, more: object = {}) => fireEvent.keyDown(box(), { key, ...more });

test("recent things first, then screens and actions", async () => {
  palette();
  expect(await screen.findByText("Recent")).toBeTruthy();
  const options = screen.getAllByRole("option").map((one) => one.textContent ?? "");
  expect(options[0]).toContain("orders/sync");
  expect(options.some((one) => one.includes("Secrets"))).toBe(true);
});

test("a name finds things here before other workspaces, and opens the one chosen", async () => {
  palette();
  type("reminders");
  await screen.findByText("This workspace");
  expect(screen.getByText("Other workspaces")).toBeTruthy();
  const options = screen.getAllByRole("option").map((one) => one.textContent ?? "");
  expect(options[0]).toContain("reminders/send");
  expect(options[1]).toContain("reminders/hourly");
  press("Enter");
  // A script opens on its own page, where its runs, schedule and code are.
  expect(location.pathname).toBe(`/t/${T}/workspaces/${W}/scripts/reminders/send`);
});

test("variables, secrets, saved queries and data sources are found, named, and open their own page (SHL-13)", async () => {
  palette();
  type("zeta");
  await screen.findByText("zeta/region");
  const options = screen.getAllByRole("option").map((one) => one.textContent ?? "");
  for (const [name, label] of [
    ["zeta/region", "Variable"],
    ["ZETA_TOKEN", "Secret"],
    ["zeta/late-orders", "Query"],
    ["zeta/warehouse", "Data source"],
  ] as const) {
    expect(
      options.find((one) => one.includes(name)),
      name,
    ).toContain(label);
  }
  press("ArrowDown");
  press("ArrowDown");
  press("Enter");
  expect(`${location.pathname}${location.search}`).toBe(
    `/t/${T}/workspaces/${W}/queries?query=zeta%2Flate-orders`,
  );
});

test("a pasted run ID opens its run", async () => {
  palette();
  type(`>${RUN}`);
  await screen.findByText("Runs");
  const asked = calls.find((one) => one.url.includes("/search"));
  expect(asked?.url).toContain("only=runs");
  press("Enter");
  expect(location.pathname).toBe(`/t/${T}/workspaces/${W}/runs/${RUN}`);
});

test("/run picks a script, asks for its input, and starts it", async () => {
  palette();
  type("/run");
  await waitFor(() =>
    expect(screen.getAllByRole("option")[0]?.textContent).toContain("Run script"),
  );
  press("Enter");
  // Now choosing the script.
  await screen.findByText("agent/find-client");
  type("find");
  press("Enter");
  const name = await screen.findByLabelText("Name");
  fireEvent.input(name, { target: { value: "Fernhill" } });
  fireEvent.click(screen.getByRole("button", { name: "Run" }));
  await waitFor(() =>
    expect(calls.find((one) => one.method === "POST")).toMatchObject({
      url: `/api/v1/tenants/${T}/workspaces/${W}/runs`,
      body: { script: "agent/find-client", input: { name: "Fernhill" } },
    }),
  );
  await waitFor(() => expect(location.pathname).toBe(`/t/${T}/workspaces/${W}/runs/new-run`));
});

test("/run can start the script later and with a priority (OPS-MP8)", async () => {
  palette();
  type("/run");
  await waitFor(() =>
    expect(screen.getAllByRole("option")[0]?.textContent).toContain("Run script"),
  );
  press("Enter");
  await screen.findByText("agent/find-client");
  type("find");
  press("Enter");
  fireEvent.input(await screen.findByLabelText("Name"), { target: { value: "Fernhill" } });
  fireEvent.change(screen.getByLabelText("Start"), { target: { value: "later" } });
  const at = new Date(Date.now() + 7_200_000);
  const pad = (n: number) => String(n).padStart(2, "0");
  const field = `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}T${pad(at.getHours())}:${pad(at.getMinutes())}`;
  fireEvent.change(screen.getByLabelText("Starts at"), { target: { value: field } });
  fireEvent.change(screen.getByLabelText("Priority"), { target: { value: "-5" } });
  fireEvent.click(screen.getByRole("button", { name: "Run" }));
  await waitFor(() =>
    expect(calls.find((one) => one.method === "POST")?.body).toEqual({
      script: "agent/find-client",
      input: { name: "Fernhill" },
      startAfter: new Date(field).toISOString(),
      priority: -5,
    }),
  );
});

test("⌘↵ runs what is chosen without opening its page", async () => {
  palette();
  type("reminders");
  await screen.findByText("This workspace");
  // Written as this computer writes it: ⌘↵ on a Mac, Ctrl+Enter elsewhere.
  expect(screen.getByText(/(⌘↵|Ctrl\+Enter) Run/)).toBeTruthy();
  press("Enter", { metaKey: true });
  expect(await screen.findByLabelText("Name")).toBeTruthy();
  expect(location.pathname).toBe("/");
});

test("? opens the shortcuts, except while typing", async () => {
  show(
    <>
      <input aria-label="Somewhere to type" />
      <ShortcutSheet />
    </>,
  );
  fireEvent.keyDown(screen.getByLabelText("Somewhere to type"), { key: "?" });
  expect(screen.queryByText("Keyboard shortcuts")).toBeNull();
  fireEvent.keyDown(document.body, { key: "?" });
  expect(await screen.findByText("Keyboard shortcuts")).toBeTruthy();
  // The list's own keys are listed, now that every list moves with them.
  expect(screen.getByText("Move down or up the list")).toBeTruthy();
});

test("with a run open, its own commands come first, and one that ends something asks", async () => {
  const cancel = vi.fn();
  const rerun = vi.fn();
  show(
    <>
      <Current
        object={{
          heading: "This run",
          commands: [
            { key: "rerun", label: "Run again with the same input", run: rerun },
            { key: "cancel", label: "Cancel this run", danger: true, run: cancel },
          ],
          pin: { kind: "run", ref: RUN, id: RUN, workspaceId: W, title: "reminders/send" },
        }}
      />
      <CommandPalette open onClose={() => {}} destinations={[]} tenantId={T} workspaceId={W} />
    </>,
  );
  expect(await screen.findByText("This run")).toBeTruthy();
  const options = screen.getAllByRole("option").map((one) => one.textContent ?? "");
  expect(options[0]).toContain("Run again with the same input");
  expect(options[2]).toContain("Pin to the palette");
  // The results are grouped, each group named by its heading.
  expect(screen.getByRole("group", { name: "This run" })).toBeTruthy();
  press("Enter");
  expect(rerun).toHaveBeenCalled();
});

test("item 29: typing the name of the open page's own command finds it", async () => {
  const fire = vi.fn();
  show(
    <>
      <Current
        object={{
          heading: "This schedule",
          commands: [{ key: "fire", label: "Fire it now", run: fire }],
        }}
      />
      <CommandPalette open onClose={() => {}} destinations={[]} tenantId={T} workspaceId={W} />
    </>,
  );
  const box = await screen.findByRole("combobox");
  fireEvent.change(box, { target: { value: "fire it" } });
  const options = await screen.findAllByRole("option");
  expect(options[0]?.textContent).toContain("Fire it now");
  fireEvent.keyDown(box, { key: "Enter" });
  expect(fire).toHaveBeenCalled();
});

test("what is pinned comes before what is recent, and ⌘P pins what is chosen", async () => {
  palette();
  type("reminders");
  await screen.findByText("This workspace");
  press("p", { ctrlKey: true });
  type("");
  expect(await screen.findByText("Pinned")).toBeTruthy();
  const options = screen.getAllByRole("option").map((one) => one.textContent ?? "");
  expect(options[0]).toContain("reminders/send");
  expect(options[1]).toContain("orders/sync");
  expect(JSON.parse(localStorage.getItem(`vx-pref:palette.pins:${T}`) ?? "[]")).toEqual([
    expect.objectContaining({ kind: "script", ref: "reminders/send" }),
  ]);
});

test("a search that failed says so, with its request ID, and can be tried again", async () => {
  searchFails = true;
  palette();
  type("reminders");
  const retry = await screen.findByRole("option", { name: "Try again" });
  // Said outside the listbox, which holds options only, and shown in it with the request ID.
  const said = screen.getByRole("alert");
  expect(said.textContent).toMatch(/search failed/);
  expect(said.closest("[role=listbox]")).toBeNull();
  const group = retry.closest("[role=group]") as HTMLElement;
  expect(group.textContent).toMatch(/search failed/);
  expect(group.textContent).toContain("req_search_1");
  expect(screen.queryByText(/Nothing matches/)).toBeNull();
  // Nothing in the list takes the focus: Try again is reached from the search.
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  searchFails = false;
  fireEvent.mouseDown(retry);
  expect(await screen.findByText("This workspace")).toBeTruthy();
  expect(screen.queryByRole("option", { name: "Try again" })).toBeNull();
  expect(screen.getByRole("alert").textContent).toBe("");
});

test("a failed search's Try again is an option: the arrows reach it, Enter asks again, and the search keeps the focus", async () => {
  searchFails = true;
  palette();
  type("secrets");
  const retry = await screen.findByRole("option", { name: "Try again" });
  const field = box();
  field.focus();
  // Away from it and back, by the arrows.
  press("ArrowDown");
  expect(field.getAttribute("aria-activedescendant")).not.toBe(retry.id);
  press("ArrowUp");
  expect(field.getAttribute("aria-activedescendant")).toBe(retry.id);
  const asked = calls.filter((one) => one.url.includes("/search")).length;
  searchFails = false;
  press("Enter");
  await waitFor(() =>
    expect(calls.filter((one) => one.url.includes("/search")).length).toBe(asked + 1),
  );
  expect(await screen.findByText("This workspace")).toBeTruthy();
  expect(document.activeElement).toBe(field);
  expect(location.pathname).toBe("/");
});

test("with single keys off, the sheet marks only the shortcuts that turn off (SHL-03)", async () => {
  localStorage.setItem("vx-pref:shortcuts.single-key", "false");
  show(<ShortcutSheet />);
  // F1 opens help; the sheet itself is opened with `?`, which is off, so it is asked for.
  act(() => openShortcuts());
  await screen.findByText("Keyboard shortcuts");
  // Enter, Space and Shift+F10 still work, so they are not marked.
  expect(screen.getByText("Open the row")).toBeTruthy();
  expect(screen.getByText("Select the row (single keys off)")).toBeTruthy();
  expect(screen.getByText("The menu for a step, or for the canvas")).toBeTruthy();
  // These really are turned off.
  expect(screen.getByText("Search this list (off)")).toBeTruthy();
  expect(screen.getByText("Overview (off)")).toBeTruthy();
  localStorage.clear();
});

test("WLK-04: the shortcut sheet writes the space bar as Space, not as an empty key cap", async () => {
  show(<ShortcutSheet />);
  act(() => openShortcuts());
  await screen.findByText("Keyboard shortcuts");
  const row = screen.getByText("Select the row").previousElementSibling as HTMLElement;
  expect(Array.from(row.children).map((cap) => cap.textContent)).toEqual(["x", "Space"]);
});

test("w-builder 1: the link of every kind of Recent item opens what it names", async () => {
  const { pageOf } = await import("./kit/CommandPalette.tsx");
  const { openedAt } = await import("./recent.ts");
  const ws = `/t/${T}/workspaces/${W}`;
  const named = (kind: string, ref: string) =>
    ({ kind, id: ref, ref, workspaceId: W, workspaceSlug: "dev", title: ref, hint: null }) as never;
  // Kinds opened at an address that the shell records again when the page is open: the link must
  // be that very address, or Recent would not be recording what it links to.
  for (const [kind, ref] of [
    ["script", "orders/sync"],
    ["flow", "orders/flow"],
    ["table", "orders"],
    ["interface", "boards/main"],
    ["connection", "mail"],
    ["event", "orders/paid"],
    ["doc", "guide/start"],
    ["variable", "region"],
    ["data_source", "crm"],
    // A folder, by its own path, opens its folder page (decision 0031).
    ["folder", "inventory/stock"],
  ] as const) {
    const href = pageOf(T, named(kind, ref));
    expect(openedAt(href), kind).toEqual({ kind, ref });
  }
  // A trigger and a schedule, and a saved query, open by the address's own parameter.
  for (const kind of ["trigger", "schedule"]) {
    const href = pageOf(T, named(kind, "nightly/run"));
    expect(href).toBe(`${ws}/triggers?trigger=nightly%2Frun`);
  }
  expect(pageOf(T, named("query", "reports/fees"))).toBe(`${ws}/queries?query=reports%2Ffees`);
  // An app by its path, which the Apps page matches.
  expect(pageOf(T, named("app", "portal/orders"))).toBe(`${ws}/apps?app=portal%2Forders`);
  // A pipeline's file opens where its models are drawn, never as a run (#668).
  expect(pageOf(T, named("pipeline", "vetbase"))).toBe(`${ws}/pipelines/p/vetbase`);
  // A run, script or flow, is its own page.
  expect(pageOf(T, named("flow_run", "r2"))).toBe(`${ws}/runs/r2`);
  expect(pageOf(T, named("run", "r1"))).toBe(`${ws}/runs/r1`);
  // A pipeline run, a model's, is its own address.
  expect(pageOf(T, named("pipeline_run", "pr1"))).toBe(`${ws}/pipeline-runs/pr1`);
});

test("p31 fc: Start flow offers only a flow that has been deployed, as Run script does", async () => {
  palette();
  const box = await screen.findByRole("combobox");
  fireEvent.change(box, { target: { value: "start flow" } });
  await screen.findAllByRole("option");
  fireEvent.keyDown(box, { key: "Enter" });
  await screen.findByText("orders/intake");
  expect(screen.queryByText("orders/draft-only")).toBeNull();
});

test("a folder is found by its title, with its path beside, and opens its folder page (decision 0031)", async () => {
  palette();
  type("inventory");
  await screen.findByText("Inventory");
  const [folder, flow] = screen.getAllByRole("option");
  expect(folder?.textContent).toContain("Folder");
  // The title, then the path in the code face beside it.
  expect(folder?.querySelector("[data-path]")?.textContent).toBe("inventory");
  expect(flow?.textContent).toContain("Reorder stock");
  expect(flow?.querySelector("[data-path]")?.textContent).toBe("inventory/reorder");
  // Its folder's title first in what is said of it.
  expect(flow?.textContent).toContain("In Inventory");
  press("Enter");
  expect(location.pathname).toBe(`/t/${T}/workspaces/${W}/resources/f/inventory`);
});

test("a recent or a pinned folder keeps its title and path, and ⌘P pins a folder", async () => {
  palette();
  type("inventory");
  await screen.findByText("Inventory");
  press("p", { ctrlKey: true });
  expect(JSON.parse(localStorage.getItem(`vx-pref:palette.pins:${T}`) ?? "[]")).toEqual([
    expect.objectContaining({
      kind: "folder",
      ref: "inventory",
      title: "Inventory",
      path: "inventory",
    }),
  ]);
  type("");
  expect(await screen.findByText("Pinned")).toBeTruthy();
  const pinned = screen.getAllByRole("option")[0];
  expect(pinned?.textContent).toContain("Inventory");
  expect(pinned?.querySelector("[data-path]")?.textContent).toBe("inventory");
});

test("a search with no match says so and offers the search of All resources (POLISH-001)", async () => {
  palette();
  type("nothing-here");
  const offer = await screen.findByRole("option", { name: /Search All resources/ });
  expect(screen.getAllByText("Nothing matches “nothing-here”.").length).toBeGreaterThan(0);
  expect(offer.getAttribute("aria-selected")).toBe("true");
  press("Enter");
  expect(`${location.pathname}${location.search}`).toBe(
    `/t/${T}/workspaces/${W}/resources?q=nothing-here`,
  );
});
