// @vitest-environment happy-dom
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { show } from "../testing.tsx";
import { FolderTable, folderNodes, useFolders } from "./FolderTable.tsx";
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
let workspaceType = "production";
beforeEach(() => {
  asked = [];
  workspaceType = "production";
  history.replaceState(null, "", "/");
  vi.stubGlobal("fetch", async (address: string) => {
    asked.push(address);
    const [path, query = ""] = address.split("?");
    if (path === `${api}/folders`) {
      const items = [
        folder("inventory", "Inventory", { order: ["orders"] }),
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
  const facts = orders.closest("td")?.querySelector("[data-folder-facts]") as HTMLElement;
  expect(facts.textContent).toContain("inventory/orders");
  expect(facts.querySelector(".font-mono")).not.toBeNull();
  // The ⋯ of a folder: Open folder, then New … here.
  fireEvent.click(screen.getByRole("button", { name: "Actions for the folder inventory" }));
  const menu = await screen.findByRole("menu");
  expect(
    within(menu)
      .getAllByRole("menuitem")
      .map((item) => item.textContent),
  ).toEqual(["Open folder", "New script here"]);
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

test("a tree's folder (Saved queries) draws its icon by the same rule (#826)", () => {
  const node = (path: string, icon: string | null) => ({
    path,
    name: path,
    title: path,
    icon,
    description: null,
    draft: false,
    folders: [],
    items: [],
    count: 0,
  });
  const nodes = folderNodes<Row>(
    { folders: [node("billing", "credit-card"), node("stock", null)], top: [] },
    (row) => ({ id: row.path, label: row.path }),
    ["query", "queries"],
  );
  const drawn = nodes.map((one) => {
    show(<span data-testid={one.id}>{one.icon}</span>);
    return screen.getByTestId(one.id).querySelector("svg")?.getAttribute("data-icon");
  });
  expect(drawn).toEqual(["credit-card", "folder"]);
});

test("a folder closed is kept in the address, so a reload keeps the tree as it was", async () => {
  show(<Harness />);
  const inventory = await screen.findByRole("button", { name: "Inventory, folder, 3 scripts" });
  expect(inventory.getAttribute("aria-expanded")).toBe("true");
  fireEvent.click(inventory);
  await waitFor(() => expect(location.search).toBe("?closed=inventory"));
  expect(screen.queryByText("inventory/low")).toBeNull();
  // A reload: the same address draws the same tree.
  cleanup();
  show(<Harness />);
  const again = await screen.findByRole("button", { name: "Inventory, folder, 3 scripts" });
  expect(again.getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByText("inventory/low")).toBeNull();
  expect(screen.getByText("billing/send")).toBeTruthy();
});

test("?folder= opens the tree at a folder, as a breadcrumb leads here, and marks it (#767)", async () => {
  // Inventory and its Orders are closed; a crumb asks for Orders.
  history.replaceState(null, "", "/?closed=inventory,inventory/orders&folder=inventory/orders");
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
  history.replaceState(null, "", "/?closed=inventory");
  const { rerender } = show(<Harness />);
  await screen.findByRole("button", { name: "Inventory, folder, 3 scripts" });
  expect(screen.queryByText("inventory/low")).toBeNull();
  rerender(<Harness rows={[{ path: "inventory/low" }]} narrowed />);
  expect(await screen.findByText("inventory/low")).toBeTruthy();
  expect(lines()).toEqual(["[Inventory, folder, 3 scripts]", "inventory/lowNothing outside"]);
  rerender(<Harness />);
  await waitFor(() => expect(screen.queryByText("inventory/low")).toBeNull());
  expect(location.search).toBe("?closed=inventory");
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

test("in a dev workspace a folder's ⋯ has the folder actions every folder has (#766)", async () => {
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
      "New script here",
      "Edit details…",
      "Edit icon…",
      "Move…",
      "Rename…",
      "Delete folder and everything in it…",
    ]),
  );
});
