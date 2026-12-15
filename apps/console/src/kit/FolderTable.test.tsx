// @vitest-environment happy-dom
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { show } from "../testing.tsx";
import { FolderTable, useFolders } from "./FolderTable.tsx";
import { foldersAbove } from "./folderTree.ts";

const root = "/tenants/t1/workspaces/w1";
const api = `/api/v1${root}`;
const link = "/t/t1/workspaces/w1";

interface Row {
  path: string;
}
const all: Row[] = [
  { path: "inventory/low" },
  { path: "inventory/check" },
  { path: "inventory/orders/place" },
  { path: "billing/send" },
  { path: "reorder" },
];

const folder = (path: string, title: string | null, more: object = {}) => ({
  path,
  name: path.slice(path.lastIndexOf("/") + 1),
  parent: path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "",
  title,
  description: null,
  icon: null,
  order: null,
  key: null,
  keptIn: null,
  draft: false,
  kinds: {},
  ...more,
});

let asked: string[] = [];
let put: { address: string; body: unknown }[] = [];
let workspaceType = "production";
beforeEach(() => {
  asked = [];
  put = [];
  workspaceType = "production";
  history.replaceState(null, "", "/");
  sessionStorage.clear();
  localStorage.clear();
  vi.stubGlobal("fetch", async (address: string, init?: RequestInit) => {
    asked.push(address);
    if (init?.method === "PUT") {
      put.push({ address, body: JSON.parse(String(init.body)) });
      return Response.json({ revision: 1 });
    }
    const [path, query = ""] = address.split("?");
    // No draft of a folder's file yet.
    if (path?.startsWith(`${api}/drafts/`)) {
      return Response.json({ error: { message: "No draft" } }, { status: 404 });
    }
    if (path === `${api}/folders`) {
      // A draft of inventory's folder.yaml saved here is read back.
      const saved = put.find((one) => one.address.endsWith("/drafts/inventory/folder"))?.body as
        | { body: { order: string[] } }
        | undefined;
      const items = [
        folder("inventory", "Inventory", { order: saved?.body.order ?? ["orders"] }),
        folder("inventory/orders", "Orders"),
        // A site's icon that a page cannot draw (#826).
        folder("billing", "Billing", { icon: "credit-card" }),
      ];
      // Without drafts, billing is not there yet: only a draft holds it.
      return Response.json({
        items: query.includes("drafts=true")
          ? items
          : items.filter((one) => one.path !== "billing"),
        top: { kinds: {} },
      });
    }
    // The workspace: production unless a test says it is a dev one.
    if (path === api) return Response.json({ type: workspaceType });
    return Response.json({ items: [] });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function Harness({ rows = all, narrowed = false }: { rows?: Row[]; narrowed?: boolean }) {
  const folders = useFolders(root, "script", true);
  return (
    <FolderTable<Row>
      folders={{
        folders,
        pathOf: (row) => row.path,
        all,
        noun: ["script", "scripts"],
        summary: (under) => (under.some((row) => row.path.endsWith("low")) ? "1 low" : undefined),
        link,
        newHere: { label: "New script here", start: () => undefined },
      }}
      narrowed={narrowed}
      label="Scripts"
      rowKey={(row) => row.path}
      rows={rows}
      empty={{ title: "No scripts yet" }}
      columns={[
        { header: "Script", cell: (row) => <span>{row.path}</span> },
        { header: "Uses", cell: () => "Nothing outside" },
      ]}
    />
  );
}

/** Folders closed in an earlier visit of this tab: kept by the list's place and name. */
const closeFirst = (...paths: string[]) =>
  sessionStorage.setItem(`vx-folders:/:Scripts`, JSON.stringify(paths));

const lines = () =>
  screen
    .getAllByRole("row")
    .slice(1)
    .map((row) => {
      const button = row.querySelector<HTMLElement>("[data-folder]");
      return button ? `[${button.getAttribute("aria-label")}]` : (row.textContent ?? "");
    });

test("the screen asks for its kind's folders, with drafts and without (#761)", async () => {
  show(<Harness />);
  await screen.findByRole("button", { name: "Inventory, folder, 3 scripts" });
  expect(asked).toContain(`${api}/folders?kind=script&drafts=true`);
  expect(asked).toContain(`${api}/folders?kind=script`);
});

test("folders are rows that open in place, with their titles, paths and counts, the top last", async () => {
  show(<Harness />);
  await screen.findByRole("button", { name: "Billing, folder, 1 script, draft" });
  await screen.findByRole("button", { name: "Inventory, folder, 3 scripts" });
  expect(lines()).toEqual([
    "[Billing, folder, 1 script, draft]",
    "billing/sendNothing outside",
    "[Inventory, folder, 3 scripts]",
    "[Orders, folder, 1 script]",
    "inventory/orders/placeNothing outside",
    "inventory/lowNothing outside",
    "inventory/checkNothing outside",
    "reorderNothing outside",
  ]);
  // The path beside the title, in the code face; on a phone a deep one is its last part.
  // Beside the button, not in it: the button's name starts with all the words it shows.
  const orders = screen.getByRole("button", { name: /^Orders, folder/ });
  expect(orders.textContent).toBe("Orders");
  const cell = orders.closest("td") as HTMLElement;
  const path = cell.querySelector("[data-folder-path]") as HTMLElement;
  expect(path.textContent).toContain("inventory/orders");
  expect(path.className).toContain("font-mono");
  // What it holds is said in the first data column, with the screen's own words (#858).
  const summary = (name: RegExp) =>
    screen.getByRole("button", { name }).closest("tr")?.querySelector("[data-folder-summary]")
      ?.textContent;
  expect(summary(/^Inventory, folder/)).toBe("3 scripts · 1 low");
  expect(summary(/^Orders, folder/)).toBe("1 script");
  // The ⋯ of a folder: Open folder, then New … in it (#859).
  fireEvent.click(screen.getByRole("button", { name: "Actions for the folder inventory" }));
  const menu = await screen.findByRole("menu");
  expect(
    within(menu)
      .getAllByRole("menuitem")
      .map((item) => item.textContent),
  ).toEqual(["Open folder", "New script in Inventory"]);
});

test("a folder's row draws its icon by the folder page's rule, a site's icon too (#826)", async () => {
  show(<Harness />);
  const icon = (name: RegExp) =>
    screen.getByRole("button", { name }).querySelector("svg[data-icon]")?.getAttribute("data-icon");
  await screen.findByRole("button", { name: /^Billing, folder/ });
  expect(icon(/^Billing, folder/)).toBe("credit-card");
  // With no icon of its own, a folder, open while it is.
  const inventory = screen.getByRole("button", { name: /^Inventory, folder/ });
  expect(icon(/^Inventory, folder/)).toBe("folder-open");
  fireEvent.click(inventory);
  await waitFor(() => expect(icon(/^Inventory, folder/)).toBe("folder"));
});

test("the folders closed are kept for the session, so a reload keeps the tree as it was (#858)", async () => {
  show(<Harness />);
  const inventory = await screen.findByRole("button", { name: "Inventory, folder, 3 scripts" });
  expect(inventory.getAttribute("aria-expanded")).toBe("true");
  fireEvent.click(inventory);
  await waitFor(() => expect(screen.queryByText("inventory/low")).toBeNull());
  // Kept for this tab, not in the address.
  expect(location.search).toBe("");
  expect(Object.values(sessionStorage).join()).toContain("inventory");
  // A reload: the list draws the same tree.
  cleanup();
  show(<Harness />);
  const again = await screen.findByRole("button", { name: "Inventory, folder, 3 scripts" });
  expect(again.getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByText("inventory/low")).toBeNull();
  expect(screen.getByText("billing/send")).toBeTruthy();
});

test("?folder= opens the tree at a folder, as a breadcrumb leads here, and marks it (#767)", async () => {
  // Inventory and its Orders are closed; a crumb asks for Orders.
  closeFirst("inventory", "inventory/orders");
  history.replaceState(null, "", "/?folder=inventory/orders");
  const scrolled: string[] = [];
  const scroll = vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(function (
    this: HTMLElement,
  ) {
    scrolled.push(this.dataset.folder ?? "");
  });
  show(<Harness />);
  const orders = await screen.findByRole("button", { name: "Orders, folder, 1 script" });
  await waitFor(() => expect(orders.getAttribute("aria-expanded")).toBe("true"));
  expect(
    screen
      .getByRole("button", { name: "Inventory, folder, 3 scripts" })
      .getAttribute("aria-expanded"),
  ).toBe("true");
  expect(screen.getByText("inventory/orders/place")).toBeTruthy();
  expect(orders.dataset.here).toBe("true");
  await waitFor(() => expect(scrolled).toContain("inventory/orders"));
  scroll.mockRestore();
});

test("by keyboard: Left closes a folder, Right opens it, Left on an item goes to its folder", async () => {
  show(<Harness />);
  const inventory = await screen.findByRole("button", { name: "Inventory, folder, 3 scripts" });
  inventory.focus();
  fireEvent.keyDown(inventory, { key: "ArrowLeft" });
  await waitFor(() => expect(inventory.getAttribute("aria-expanded")).toBe("false"));
  fireEvent.keyDown(inventory, { key: "ArrowRight" });
  await waitFor(() => expect(inventory.getAttribute("aria-expanded")).toBe("true"));
  // Right on an open folder steps into it: to its first sub-folder.
  fireEvent.keyDown(inventory, { key: "ArrowRight" });
  await waitFor(() =>
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Orders, folder, 1 script"),
  );
  // Left from an item's first cell goes to its folder.
  const low = screen.getByText("inventory/low").closest("td") as HTMLElement;
  low.focus();
  fireEvent.keyDown(low, { key: "ArrowLeft" });
  await waitFor(() =>
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Inventory, folder, 3 scripts"),
  );
  // Enter on a folder opens and closes it, as a click does.
  fireEvent.click(inventory);
  await waitFor(() => expect(inventory.getAttribute("aria-expanded")).toBe("false"));
});

test("a search shows what it finds in its folders, opened; clearing it returns the tree as it was", async () => {
  closeFirst("inventory");
  const { rerender } = show(<Harness />);
  await screen.findByRole("button", { name: "Inventory, folder, 3 scripts" });
  expect(screen.queryByText("inventory/low")).toBeNull();
  rerender(<Harness rows={[{ path: "inventory/low" }]} narrowed />);
  expect(await screen.findByText("inventory/low")).toBeTruthy();
  expect(lines()).toEqual(["[Inventory, folder, 3 scripts]", "inventory/lowNothing outside"]);
  rerender(<Harness />);
  await waitFor(() => expect(screen.queryByText("inventory/low")).toBeNull());
  expect(
    screen
      .getByRole("button", { name: "Inventory, folder, 3 scripts" })
      .getAttribute("aria-expanded"),
  ).toBe("false");
});

test("on a phone, rows are indented by two steps at most", async () => {
  const deep = [{ path: "a/b/c/d/e" }];
  function Deep() {
    const folders = useFolders(root, "script", false);
    return (
      <FolderTable<Row>
        folders={{ folders, pathOf: (row) => row.path, noun: ["script", "scripts"], link }}
        label="Scripts"
        rowKey={(row) => row.path}
        rows={deep}
        empty={{ title: "None" }}
        columns={[{ header: "Script", cell: (row) => row.path }]}
      />
    );
  }
  show(<Deep />);
  const d = await screen.findByRole("button", { name: "d, folder, 1 script" });
  const indent = d.closest("[data-depth]") as HTMLElement;
  expect(indent.dataset.depth).toBe("3");
  expect(indent.style.getPropertyValue("--phone-depth")).toBe("2");
  // The phone's path: its last part after "…".
  const cell = d.closest("td") as HTMLElement;
  expect(cell.textContent).toContain("…/d");
  expect(cell.textContent).toContain("a/b/c/d");
  expect(foldersAbove("a/b/c/d/e")).toHaveLength(4);
});

test("in a dev workspace a folder's ⋯ has the folder actions every folder has (#766, #859)", async () => {
  workspaceType = "dev";
  show(<Harness />);
  await screen.findByRole("button", { name: "Inventory, folder, 3 scripts" });
  fireEvent.click(screen.getByRole("button", { name: "Actions for the folder inventory" }));
  const menu = await screen.findByRole("menu");
  await waitFor(() =>
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((item) => item.textContent),
    ).toEqual([
      "Open folder",
      "New script in Inventory",
      "Edit folder…Title, description, icon, order",
      "Move or rename…inventory",
      "Delete folder…Nothing is in it",
    ]),
  );
});

test("the list is a tree for screen readers: a treegrid whose rows say their level and state (#858)", async () => {
  show(<Harness />);
  const orders = await screen.findByRole("button", { name: "Orders, folder, 1 script" });
  expect(screen.getByRole("treegrid", { name: "Scripts" })).toBeTruthy();
  const row = orders.closest("tr") as HTMLElement;
  expect(row.getAttribute("aria-level")).toBe("2");
  expect(row.getAttribute("aria-expanded")).toBe("true");
  // Orders comes first in Inventory, of three: itself, low and check.
  expect(row.getAttribute("aria-posinset")).toBe("1");
  expect(row.getAttribute("aria-setsize")).toBe("3");
  const place = screen.getByText("inventory/orders/place").closest("tr") as HTMLElement;
  expect(place.getAttribute("aria-level")).toBe("3");
  expect(place.hasAttribute("aria-expanded")).toBe(false);
  // A guide line for each folder a row is in, under that folder's chevron (F3).
  expect(place.querySelectorAll("[data-guide]")).toHaveLength(2);
  // The folder's button and its ⋯ are not Tab stops: the list keeps one (#844).
  await waitFor(() => expect(orders.tabIndex).toBe(-1));
  expect(
    screen.getByRole("button", { name: "Actions for the folder inventory/orders" }).tabIndex,
  ).toBe(-1);
});

test("one button says what it will do next: Collapse all, then Expand all (#858)", async () => {
  show(<Harness />);
  await screen.findByRole("button", { name: "Inventory, folder, 3 scripts" });
  fireEvent.click(screen.getByRole("button", { name: "Collapse all" }));
  await waitFor(() => expect(screen.queryByText("billing/send")).toBeNull());
  expect(screen.queryByText("inventory/low")).toBeNull();
  for (const name of [/^Billing, folder/, /^Inventory, folder/]) {
    expect(screen.getByRole("button", { name }).getAttribute("aria-expanded")).toBe("false");
  }
  fireEvent.click(screen.getByRole("button", { name: "Expand all" }));
  expect(await screen.findByText("inventory/orders/place")).toBeTruthy();
  expect(screen.getByText("billing/send")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Collapse all" })).toBeTruthy();
});

test("Alt and a click open or close a folder and everything inside it (#858)", async () => {
  show(<Harness />);
  const inventory = await screen.findByRole("button", { name: "Inventory, folder, 3 scripts" });
  fireEvent.click(inventory, { altKey: true });
  await waitFor(() => expect(screen.queryByText("inventory/low")).toBeNull());
  // Opened without Alt, Orders inside is still closed.
  fireEvent.click(inventory);
  await screen.findByText("inventory/low");
  const orders = screen.getByRole("button", { name: "Orders, folder, 1 script" });
  expect(orders.getAttribute("aria-expanded")).toBe("false");
  // With Alt, everything inside opens too.
  fireEvent.click(inventory);
  await waitFor(() => expect(screen.queryByText("inventory/low")).toBeNull());
  fireEvent.click(inventory, { altKey: true });
  expect(await screen.findByText("inventory/orders/place")).toBeTruthy();
});

test("a folder opening brings its rows in, 20 ms apart, and closing keeps them while it closes (#858)", async () => {
  show(<Harness />);
  const inventory = await screen.findByRole("button", { name: "Inventory, folder, 3 scripts" });
  fireEvent.click(inventory);
  // Closing: the rows stay a moment, leaving.
  await waitFor(() =>
    expect(screen.getByText("inventory/low").closest("tr")?.className).toContain("vx-fold-out"),
  );
  await waitFor(() => expect(screen.queryByText("inventory/low")).toBeNull());
  fireEvent.click(inventory);
  const low = (await screen.findByText("inventory/low")).closest("tr") as HTMLElement;
  expect(low.className).toContain("vx-fold-in");
  const staggers = [
    "[Orders, folder, 1 script]",
    "inventory/orders/place",
    "inventory/low",
    "inventory/check",
  ].map((text) =>
    (text.startsWith("[")
      ? screen.getByRole("button", { name: text.slice(1, -1) }).closest("tr")
      : screen.getByText(text).closest("tr")
    )?.style.getPropertyValue("--vx-stagger"),
  );
  expect(staggers).toEqual(["0", "1", "2", "3"]);
});

test("A–Z sorts each folder by name for this person, and writes nothing (#858)", async () => {
  workspaceType = "dev";
  show(<Harness />);
  await screen.findByRole("button", { name: "Inventory, folder, 3 scripts" });
  await waitFor(() => expect(screen.getAllByRole("button", { name: /^Reorder / }).length).toBe(5));
  fireEvent.click(screen.getByRole("radio", { name: "A–Z" }));
  await waitFor(() =>
    expect(lines()).toEqual([
      "[Billing, folder, 1 script, draft]",
      "billing/sendNothing outside",
      "[Inventory, folder, 3 scripts]",
      "[Orders, folder, 1 script]",
      "inventory/orders/placeNothing outside",
      "inventory/checkNothing outside",
      "inventory/lowNothing outside",
      "reorderNothing outside",
    ]),
  );
  // No handles while sorted, and nothing is saved: the choice is the person's own setting.
  expect(screen.queryAllByRole("button", { name: /^Reorder / })).toHaveLength(0);
  expect(put.filter((one) => one.address.includes("/drafts/"))).toEqual([]);
  expect(localStorage.getItem("vx-pref:folders.order:scripts")).toBe('"az"');
});

test("in Your order, Alt and Down move a script in its folder, saved as a draft of folder.yaml (#858)", async () => {
  workspaceType = "dev";
  show(<Harness />);
  await screen.findByRole("button", { name: "Inventory, folder, 3 scripts" });
  // A handle for each row in a folder; none at the top, which has no order.
  await waitFor(() =>
    expect(
      screen
        .getAllByRole("button", { name: /^Reorder / })
        .map((one) => one.getAttribute("aria-label")),
    ).toEqual([
      "Reorder send. Alt and the up or down arrow move it.",
      "Reorder orders. Alt and the up or down arrow move it.",
      "Reorder place. Alt and the up or down arrow move it.",
      "Reorder low. Alt and the up or down arrow move it.",
      "Reorder check. Alt and the up or down arrow move it.",
    ]),
  );
  const low = screen.getByText("inventory/low").closest("td") as HTMLElement;
  low.focus();
  fireEvent.focus(low);
  fireEvent.keyDown(low, { key: "ArrowDown", altKey: true });
  await waitFor(() =>
    expect(put).toContainEqual({
      address: `${api}/drafts/inventory/folder`,
      body: expect.objectContaining({
        kind: "folder",
        title: "Inventory",
        body: { order: ["orders", "check", "low"] },
      }),
    }),
  );
  // Shown in its new place at once.
  await waitFor(() =>
    expect(lines().slice(2, 6)).toEqual([
      "[Inventory, folder, 3 scripts]",
      "[Orders, folder, 1 script]",
      "inventory/orders/placeNothing outside",
      "inventory/checkNothing outside",
    ]),
  );
});

test("in production no row can be moved, and Shift+F10 opens a folder's menu (#858)", async () => {
  show(<Harness />);
  const inventory = await screen.findByRole("button", { name: "Inventory, folder, 3 scripts" });
  expect(screen.queryAllByRole("button", { name: /^Reorder / })).toHaveLength(0);
  fireEvent.keyDown(inventory, { key: "F10", shiftKey: true });
  expect(await screen.findByRole("menu")).toBeTruthy();
});

test("a folder that is more than a folder fills its row's columns, and an empty one is listed (#872)", async () => {
  function Cells() {
    const folders = useFolders(root, "script", true);
    return (
      <FolderTable<Row>
        folders={{
          folders,
          pathOf: (row) => row.path,
          all,
          noun: ["script", "scripts"],
          link,
          // Inventory says its own facts; the others are folders as every list has them.
          folderCell: (node, column) =>
            node.path === "inventory" ? `inventory's column ${column}` : undefined,
          shownFolders: ["empty"],
        }}
        label="Scripts"
        rowKey={(row) => row.path}
        rows={all}
        empty={{ title: "No scripts yet" }}
        columns={[
          { header: "Script", cell: (row) => <span>{row.path}</span> },
          { header: "Uses", cell: () => "Nothing outside" },
          { header: "Last run", cell: () => "Never" },
        ]}
      />
    );
  }
  show(<Cells />);
  const inventory = await screen.findByRole("button", { name: "Inventory, folder, 3 scripts" });
  const row = inventory.closest("tr") as HTMLElement;
  // Its own words in place of the summary, and in a column a folder leaves empty.
  expect(within(row).getByText("inventory's column 1")).toBeTruthy();
  expect(within(row).getByText("inventory's column 2")).toBeTruthy();
  expect(within(row).queryByText(/3 scripts$/)).toBeNull();
  // Billing keeps its summary.
  const billing = screen.getByRole("button", { name: /^Billing, folder, 1 script/ });
  expect(within(billing.closest("tr") as HTMLElement).getByText("1 script")).toBeTruthy();
  // A folder that holds none of the rows is listed when asked for.
  expect(screen.getByRole("button", { name: "empty, folder, 0 scripts" })).toBeTruthy();
});
