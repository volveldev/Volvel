// @vitest-environment happy-dom
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { useCurrent } from "./kit/current.ts";
import {
  FolderPage,
  itemGroups,
  newFolderProblem,
  newKinds,
  shownItems,
} from "./screens/FolderPage.tsx";
import { show } from "./testing.tsx";

/*
 * The folder page (#766, decision 0031 §10): All resources, made folder-first. Its states, the
 * order of what it shows, its actions and its addresses.
 */

const root = "/tenants/t1/workspaces/w1";
const api = `/api/v1${root}`;
const link = "/t/t1/workspaces/w1";

const count = (here: number, total = here) => ({
  here,
  total,
  draftsHere: 0,
  draftsTotal: 0,
});

const folder = (path: string, title: string | null, more: object = {}) => ({
  path,
  name: path.slice(path.lastIndexOf("/") + 1),
  parent: path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "",
  title,
  description: null,
  icon: null,
  order: null,
  key: title ? `${path}/folder` : null,
  keptIn: title ? "repository" : null,
  draft: false,
  kinds: {},
  ...more,
});

const item = (kind: string, path: string, more: object = {}) => ({
  kind,
  path,
  key: path,
  title: null,
  ownership: "ui",
  draft: null,
  ...more,
});

const INVENTORY = folder("inventory", "Inventory", {
  description: "Stock levels at each clinic, and the orders that refill them.",
  icon: "package",
  kinds: { flow: count(1), script: count(2, 3), event: count(1) },
});
const ORDERS = folder("inventory/orders", "Orders", { kinds: { script: count(1) } });

let asked: { method: string; path: string; query: string; body: unknown }[] = [];
let answers: Record<string, () => Response> = {};

const answer = (path: string, query: string): Response => {
  const exact = answers[`${path}?${query}`] ?? answers[path];
  if (exact) return exact();
  if (path === `${api}/folders`) {
    return Response.json({ items: [INVENTORY, ORDERS], top: { kinds: {} } });
  }
  if (path === `${api}/folders/`) {
    return Response.json({
      ...folder("", null),
      name: "",
      kinds: { flow: count(0, 1), script: count(0, 3), event: count(0, 1), table: count(1) },
      parents: [],
      folders: [INVENTORY],
      items: [item("table", "inventory")],
    });
  }
  if (path === `${api}/folders/inventory`) {
    const drafts = query.includes("drafts=true");
    const deep = query.includes("deep=true");
    return Response.json({
      ...INVENTORY,
      parents: [],
      folders: [ORDERS],
      items: [
        item("script", "inventory/check", { ownership: "code" }),
        item("flow", "inventory/reorder"),
        item("event", "inventory/low", drafts ? {} : {}),
        ...(drafts ? [item("script", "inventory/quote", { draft: "create" })] : []),
        // As deployed, a draft deletes it; with drafts, it is gone.
        ...(drafts ? [] : [item("script", "inventory/use", { draft: "delete" })]),
        ...(deep ? [item("script", "inventory/orders/place")] : []),
      ],
    });
  }
  if (path === `${api}/resources`) {
    return Response.json({
      items: [
        {
          id: "r1",
          kind: "flow",
          path: "inventory/reorder",
          key: "inventory/reorder",
          title: null,
          ownership: "ui",
          definedIn: null,
          version: 4,
          updatedAt: "2026-12-01T10:00:00Z",
        },
      ],
    });
  }
  if (path === `${api}/drafts`) return Response.json({ items: [] });
  return Response.json({ items: [] });
};

beforeEach(() => {
  asked = [];
  answers = {};
  history.replaceState(null, "", "/");
  vi.stubGlobal("fetch", async (address: string, init?: RequestInit) => {
    const [path = "", query = ""] = address.split("?");
    asked.push({
      method: init?.method ?? "GET",
      path,
      query,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    if ((init?.method ?? "GET") !== "GET") return Response.json({});
    return answer(path, query);
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test("the top of the workspace shows its folders, with what each holds, then what is in no folder", async () => {
  show(<FolderPage root={root} link={link} path="" editable />);
  expect(await screen.findByRole("heading", { level: 1, name: "All resources" })).toBeTruthy();
  const inventory = await screen.findByRole("link", { name: "Inventory" });
  expect(inventory.getAttribute("href")).toBe(`${link}/resources/f/inventory`);
  // What a folder holds, at any depth, in the order of the navigation.
  expect(screen.getByText("1 flow, 3 scripts, 1 event")).toBeTruthy();
  // The table beside the folder is at the top.
  expect(screen.getByRole("heading", { name: /Tables/ })).toBeTruthy();
  expect(asked.some((one) => one.path === `${api}/folders/` && one.query === "drafts=true")).toBe(
    true,
  );
});

test("a folder shows its title, path, description and file, its sub-folders, then its items by kind", async () => {
  show(<FolderPage root={root} link={link} path="inventory" editable />);
  expect(await screen.findByRole("heading", { level: 1, name: "Inventory" })).toBeTruthy();
  expect(
    screen.getByText("Stock levels at each clinic, and the orders that refill them."),
  ).toBeTruthy();
  expect(screen.getByText("Its folder.yaml is kept in the repository.")).toBeTruthy();
  expect(await screen.findByRole("link", { name: "Orders" })).toBeTruthy();
  // One group for each kind, in the order of the navigation: Flows, Scripts, then Events.
  const headings = screen
    .getAllByRole("heading", { level: 2 })
    .map((one) => one.textContent?.replace(/\d+$/, ""));
  expect(headings).toEqual(["Folders", "Flows", "Scripts", "Events"]);
  // Each item's version and where it is defined, from the list of resources.
  expect(await screen.findByText("4")).toBeTruthy();
});

test("a draft's item is marked, and one a draft deletes stays, marked as removing", async () => {
  show(<FolderPage root={root} link={link} path="inventory" editable />);
  const scripts = (await screen.findByRole("heading", { name: /^Scripts/ })).closest("section");
  if (!scripts) throw new Error("no group of scripts");
  await waitFor(() => expect(within(scripts).getByText("inventory/use")).toBeTruthy());
  expect(within(scripts).getByText("Removing")).toBeTruthy();
  expect(within(scripts).getByText("Draft, never deployed")).toBeTruthy();
});

test("a folder that is not there is a 404 that names it", async () => {
  answers[`${api}/folders/nowhere`] = () =>
    Response.json({ detail: "The folder nowhere was not found." }, { status: 404 });
  show(<FolderPage root={root} link={link} path="nowhere" editable />);
  expect(await screen.findByText("There is no folder nowhere")).toBeTruthy();
  expect(screen.getByRole("link", { name: "Open All resources" }).getAttribute("href")).toBe(
    `${link}/resources`,
  );
});

test("a failure says what could not be loaded, with Try again", async () => {
  answers[`${api}/folders/inventory`] = () =>
    Response.json({ detail: "The database is not answering." }, { status: 500 });
  show(<FolderPage root={root} link={link} path="inventory" editable />);
  expect(await screen.findByText(/Could not load the folder inventory/)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
});

test("an empty draft folder says to add something before it is deployed", async () => {
  answers[`${api}/folders/inventory/new`] = () =>
    Response.json({
      ...folder("inventory/new", "New things", { empty: true, draft: true }),
      parents: [{ path: "inventory", title: "Inventory" }],
      folders: [],
      items: [],
    });
  show(<FolderPage root={root} link={link} path="inventory/new" editable />);
  expect(await screen.findByText("Nothing is in this folder")).toBeTruthy();
  expect(screen.getByText("Empty. Add something to it before you deploy it.")).toBeTruthy();
  expect(screen.getAllByText("Draft, never deployed").length).toBeGreaterThan(0);
});

test("a workspace with no resources says so", async () => {
  answers[`${api}/folders/`] = () =>
    Response.json({ ...folder("", null), name: "", parents: [], folders: [], items: [] });
  show(<FolderPage root={root} link={link} path="" editable={false} />);
  expect(await screen.findByText("No resources yet")).toBeTruthy();
});

test("an old address of a moved folder leads to the new one, keeping the search", async () => {
  history.replaceState(null, "", `${link}/resources/f/stock-old?kind=script`);
  answers[`${api}/folders/stock-old`] = () =>
    Response.json({ ...INVENTORY, parents: [], folders: [], items: [] });
  show(<FolderPage root={root} link={link} path="stock-old" editable={false} />);
  await waitFor(() =>
    expect(`${location.pathname}${location.search}`).toBe(
      `${link}/resources/f/inventory?kind=script`,
    ),
  );
});

test("the kind filter is kept in the address, and narrows the groups and the sub-folders", async () => {
  history.replaceState(null, "", "/?kind=event");
  show(<FolderPage root={root} link={link} path="inventory" editable />);
  expect(await screen.findByRole("heading", { name: /^Events/ })).toBeTruthy();
  expect(screen.queryByRole("heading", { name: /^Scripts/ })).toBeNull();
  // Orders holds no event: it is not shown.
  expect(screen.queryByRole("link", { name: "Orders" })).toBeNull();
});

test("a search looks under the folder at any depth, and is kept in the address", async () => {
  history.replaceState(null, "", "/?q=place");
  show(<FolderPage root={root} link={link} path="inventory" editable />);
  expect(await screen.findByText("inventory/orders/place")).toBeTruthy();
  expect(screen.queryByText("inventory/reorder")).toBeNull();
  expect(asked.some((one) => one.query.includes("deep=true"))).toBe(true);
});

test("New offers Folder first, then the kinds the console makes, each started in the folder", async () => {
  show(<FolderPage root={root} link={link} path="inventory" editable />);
  fireEvent.click(await screen.findByRole("button", { name: "New" }));
  const items = (await screen.findAllByRole("menuitem")).map((one) => one.textContent);
  expect(items.slice(0, 4)).toEqual(["Folder", "Flow", "Script", "Page"]);
  expect(newKinds(link, "handbook").find((one) => one.label === "Page")?.href).toBe(
    `${link}/docs/new?in=handbook`,
  );
  expect(newKinds(link, "inventory")[0]?.href).toBe(`${link}/flows/new?in=inventory`);
  expect(newKinds(link, "")[0]?.href).toBe(`${link}/flows/new`);
});

test("New folder asks for a name and a title, and saves a draft folder file", async () => {
  show(<FolderPage root={root} link={link} path="inventory" editable />);
  fireEvent.click(await screen.findByRole("button", { name: "New" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "Folder" }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.change(within(dialog).getByLabelText(/Name/), { target: { value: "orders" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Create folder" }));
  expect(await within(dialog).findByText("There is a folder orders here already.")).toBeTruthy();
  fireEvent.change(within(dialog).getByLabelText(/Name/), { target: { value: "suppliers" } });
  fireEvent.change(within(dialog).getByLabelText(/Title/), { target: { value: "Suppliers" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Create folder" }));
  await waitFor(() =>
    expect(asked.find((one) => one.method === "PUT")).toMatchObject({
      path: `${api}/drafts/inventory/suppliers/folder`,
      body: { kind: "folder", schemaVersion: 1, body: {}, title: "Suppliers", create: true },
    }),
  );
});

test("a folder's ⋯ has five actions at most, and Delete folder last says what goes with it (#859)", async () => {
  show(<FolderPage root={root} link={link} path="inventory" editable />);
  fireEvent.click(await screen.findByRole("button", { name: "Actions for the folder inventory" }));
  const items = (await screen.findAllByRole("menuitem")).map((one) => one.textContent);
  expect(items).toEqual([
    "Edit folder…Title, description, icon, order",
    "Move or rename…inventory",
    "Delete folder…1 flow, 3 scripts, 1 event",
  ]);
});

test("in production nothing is made or changed here", async () => {
  show(<FolderPage root={root} link={link} path="inventory" editable={false} />);
  expect(await screen.findByRole("heading", { level: 1, name: "Inventory" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "New" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Actions for the folder inventory" })).toBeNull();
});

test("the rules: names, the groups' order, and what a draft deletes", () => {
  expect(newFolderProblem("", [])).toBe("Write a name.");
  expect(newFolderProblem("Stock", [])).toMatch(/lowercase/);
  expect(newFolderProblem("folder", [])).toMatch(/own file/);
  expect(newFolderProblem("stock", ["stock"])).toMatch(/already/);
  expect(newFolderProblem("stock", [])).toBeUndefined();
  const groups = itemGroups([
    item("variable", "a/v") as never,
    item("table", "a/t") as never,
    item("flow", "a/f") as never,
    item("strange", "a/s") as never,
  ]).map(([kind]) => kind);
  expect(groups).toEqual(["flow", "table", "variable", "strange"]);
  const now = [item("flow", "a/f")] as never[];
  const deployed = [item("flow", "a/f"), item("script", "a/gone", { draft: "delete" })] as never[];
  expect(shownItems(now, deployed).map((one) => (one as { path: string }).path)).toEqual([
    "a/f",
    "a/gone",
  ]);
});

test("a sub-folder or an item that a draft deletes or moves stays, marked as the deploy review says it", async () => {
  const STOCK = folder("inventory/stock", "Stock", { kinds: { script: count(2) } });
  const OLD = folder("inventory/old", null, { kinds: { flow: count(1) } });
  answers[`${api}/folders/inventory?drafts=true`] = () =>
    Response.json({
      ...INVENTORY,
      parents: [],
      folders: [ORDERS],
      items: [item("flow", "inventory/reorder")],
    });
  answers[`${api}/folders/inventory?`] = () =>
    Response.json({
      ...INVENTORY,
      parents: [],
      folders: [ORDERS, STOCK, OLD],
      items: [
        item("flow", "inventory/reorder"),
        item("event", "inventory/low", { draft: "rename" }),
      ],
    });
  answers[`${api}/drafts`] = () =>
    Response.json({
      items: [
        // inventory/stock moves to supplies/stock: two renames of one move.
        {
          kind: "script",
          path: "supplies/stock/a",
          key: "inventory/stock/a",
          deleted: false,
          revision: 1,
          change: "rename",
          renamedFrom: "inventory/stock/a",
        },
        {
          kind: "script",
          path: "supplies/stock/b",
          key: "inventory/stock/b",
          deleted: false,
          revision: 1,
          change: "rename",
          renamedFrom: "inventory/stock/b",
        },
        {
          kind: "flow",
          path: "inventory/old/x",
          key: "inventory/old/x",
          deleted: true,
          revision: 1,
          change: "delete",
        },
        {
          kind: "event",
          path: "alerts/low",
          key: "inventory/low",
          deleted: false,
          revision: 1,
          change: "rename",
          renamedFrom: "inventory/low",
        },
      ],
    });
  show(<FolderPage root={root} link={link} path="inventory" editable />);
  const folders = (await screen.findByRole("heading", { name: /^Folders/ })).closest("section");
  if (!folders) throw new Error("no folders");
  await waitFor(() => expect(folders.textContent).toContain("Moving to supplies/stock"));
  expect(within(folders).getByRole("link", { name: "Stock" }).getAttribute("href")).toBe(
    `${link}/resources/f/supplies/stock`,
  );
  // The deleted one has no page in the drafts' view: its name is crossed out, with no link.
  expect(within(folders).getByText("Removing")).toBeTruthy();
  expect(within(folders).queryByRole("link", { name: "old" })).toBeNull();
  expect(within(folders).getByText("old").className).toContain("line-through");
  // No folder actions on what the drafts take away: its drafts are changed on Deploy.
  expect(
    within(folders).queryByRole("button", { name: "Actions for the folder inventory/stock" }),
  ).toBeNull();
  // An item that a draft renames out of the folder: marked with its new path, linked there.
  const events = (await screen.findByRole("heading", { name: /^Events/ })).closest("section");
  if (!events) throw new Error("no events");
  expect(events.textContent).toContain("Moving to alerts/low");
});

test("the palette can pin the folder that is open (#767)", async () => {
  let pinned: unknown;
  function Probe() {
    pinned = useCurrent()?.pin;
    return null;
  }
  show(
    <>
      <FolderPage root={root} link={link} path="inventory" editable />
      <Probe />
    </>,
  );
  await screen.findByRole("heading", { level: 1, name: "Inventory" });
  await waitFor(() =>
    expect(pinned).toMatchObject({
      kind: "folder",
      ref: "inventory",
      workspaceId: "w1",
      title: "Inventory",
    }),
  );
});
