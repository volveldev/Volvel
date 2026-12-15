import { describe, expect, test } from "vitest";
import {
  countWords,
  type FolderInfo,
  folderFacts,
  folderLabel,
  folderTree,
  folderWords,
  movedOrder,
  NO_FOLDERS,
  phonePath,
  startPathIn,
  treeRows,
} from "./folderTree.ts";

const info = (path: string, more: Partial<FolderInfo> = {}): FolderInfo => ({
  path,
  name: path.slice(path.lastIndexOf("/") + 1),
  parent: path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "",
  title: null,
  description: null,
  icon: null,
  order: null,
  key: null,
  keptIn: null,
  draft: false,
  kinds: {},
  ...more,
});

const rows = (...paths: string[]) => paths.map((path) => ({ path }));
const pathOf = (row: { path: string }) => row.path;
const shape = (tree: ReturnType<typeof folderTree<{ path: string }>>) =>
  treeRows(tree, () => true).map((row) =>
    row.type === "folder"
      ? `${"  ".repeat(row.depth)}[${row.node.title}] ${row.node.count}`
      : `${"  ".repeat(row.depth)}${row.row.path}`,
  );

describe("the folders of a kind's screen (#764)", () => {
  test("only the folders that hold the screen's items show, at any depth; the top comes last", () => {
    const tree = folderTree(
      rows("reorder", "inventory/low", "inventory/check", "billing/invoices/send"),
      pathOf,
      // The server knows folders of other kinds too: a folder with none of the screen's is left out.
      folderFacts(
        [info("inventory"), info("billing"), info("billing/invoices"), info("people")],
        [],
      ),
    );
    expect(shape(tree)).toEqual([
      "[billing] 1",
      "  [invoices] 1",
      "    billing/invoices/send",
      "[inventory] 2",
      "  inventory/low",
      "  inventory/check",
      "reorder",
    ]);
  });

  test("folders follow their parent's order:, then their titles; items their folder's order:", () => {
    const facts = folderFacts(
      [
        info("inventory", { title: "Stock", order: ["check", "zeta"] }),
        info("inventory/zeta", { title: "Zeta" }),
        info("inventory/alpha", { title: "Alpha" }),
        info("billing", { title: "Money" }),
        info("care", { title: "Animal care" }),
      ],
      undefined,
    );
    const tree = folderTree(
      rows(
        "inventory/low",
        "inventory/check",
        "inventory/zeta/a",
        "inventory/alpha/b",
        "billing/x",
        "care/y",
      ),
      pathOf,
      facts,
    );
    expect(shape(tree)).toEqual([
      "[Animal care] 1",
      "  care/y",
      "[Money] 1",
      "  billing/x",
      "[Stock] 4",
      // `order:` puts zeta first, before Alpha by title.
      "  [Zeta] 1",
      "    inventory/zeta/a",
      "  [Alpha] 1",
      "    inventory/alpha/b",
      // `check` is in `order:`; `low` keeps the screen's order after it.
      "  inventory/check",
      "  inventory/low",
    ]);
  });

  test("a column's sort keeps its order inside each folder", () => {
    const facts = folderFacts([info("inventory", { order: ["check"] })], undefined);
    const tree = folderTree(rows("inventory/low", "inventory/check"), pathOf, facts, {
      sorted: true,
    });
    expect(shape(tree)).toEqual(["[inventory] 2", "  inventory/low", "  inventory/check"]);
  });

  test("A–Z sorts each folder by name, folders first, by title, and the top too (#858)", () => {
    const facts = folderFacts(
      [
        info("stock", { title: "Zebra", order: ["reorder", "audit"] }),
        info("billing", { title: "Accounts", order: ["send"] }),
        info("stock/orders", { title: "Orders" }),
        info("stock/alerts", { title: "Alerts" }),
      ],
      undefined,
    );
    const shown = rows(
      "stock/reorder",
      "stock/audit",
      "stock/orders/place",
      "stock/alerts/low",
      "billing/send",
      "billing/chase",
      "top-b",
      "top-a",
    );
    expect(shape(folderTree(shown, pathOf, facts, { order: "az" }))).toEqual([
      "[Accounts] 2",
      "  billing/chase",
      "  billing/send",
      "[Zebra] 4",
      "  [Alerts] 1",
      "    stock/alerts/low",
      "  [Orders] 1",
      "    stock/orders/place",
      "  stock/audit",
      "  stock/reorder",
      "top-a",
      "top-b",
    ]);
    // Your order keeps the folders' `order:` and the screen's order at the top.
    expect(shape(folderTree(shown, pathOf, facts, { order: "yours" }))).toEqual([
      "[Accounts] 2",
      "  billing/send",
      "  billing/chase",
      "[Zebra] 4",
      "  [Alerts] 1",
      "    stock/alerts/low",
      "  [Orders] 1",
      "    stock/orders/place",
      "  stock/reorder",
      "  stock/audit",
      "top-b",
      "top-a",
    ]);
  });

  test("a folder holds every item it has, at any depth, for its summary (#858)", () => {
    const tree = folderTree(rows("a/one"), pathOf, NO_FOLDERS, {
      all: rows("a/one", "a/two", "a/b/three"),
    });
    expect(tree.folders[0]?.under.map(pathOf)).toEqual(["a/one", "a/two", "a/b/three"]);
  });

  test("a name moved in a list takes the places the list's names had in order:, others stay (#858)", () => {
    // The folder's order names a flow (`sync`) the Scripts list does not show.
    expect(movedOrder(["sync", "low", "check"], ["low", "check"], "low", 1)).toEqual([
      "sync",
      "check",
      "low",
    ]);
    // Names the order leaves out come after it, as shown, and are written once moved.
    expect(movedOrder(["orders"], ["low", "check"], "low", 1)).toEqual(["orders", "check", "low"]);
    expect(movedOrder(null, ["a", "b", "c"], "c", 0)).toEqual(["c", "a", "b"]);
    // A move nowhere changes nothing.
    expect(movedOrder(["a", "b"], ["a", "b"], "a", 0)).toEqual(["a", "b"]);
  });

  test("a folder without a title is named by the last part of its path", () => {
    const tree = folderTree(rows("a/deep/one"), pathOf, NO_FOLDERS);
    expect(shape(tree)).toEqual(["[a] 1", "  [deep] 1", "    a/deep/one"]);
  });

  test("a search shows what it finds, in its folders, and each folder still counts all it holds", () => {
    const all = rows("inventory/low", "inventory/check", "billing/send");
    const tree = folderTree([all[0] as { path: string }], pathOf, NO_FOLDERS, { all });
    expect(shape(tree)).toEqual(["[inventory] 2", "  inventory/low"]);
  });

  test("a search finds an item by the title of a folder it is in", () => {
    const facts = folderFacts([info("inventory", { title: "Stock" }), info("inventory/sub")], []);
    expect(folderWords("inventory/sub/one", facts)).toBe("Stock");
    expect(folderWords("top", facts)).toBe("");
  });

  test("a closed folder hides what it holds; a folder only a draft holds is marked", () => {
    const facts = folderFacts([info("inventory"), info("fresh")], [info("inventory")]);
    const tree = folderTree(rows("inventory/low", "fresh/one"), pathOf, facts);
    const shown = treeRows(tree, (path) => path !== "inventory");
    expect(
      shown.map((row) => (row.type === "folder" ? `[${row.node.path}]` : row.row.path)),
    ).toEqual(["[fresh]", "fresh/one", "[inventory]"]);
    const fresh = shown[0];
    expect(fresh?.type === "folder" && fresh.node.draft).toBe(true);
    const inventory = shown[2];
    expect(inventory?.type === "folder" && inventory.node.draft).toBe(false);
  });

  test("on a phone a deep folder's path is its last part after …", () => {
    expect(phonePath("a/b", 1)).toBe("a/b");
    expect(phonePath("a/b/c", 2)).toBe("a/b/c");
    expect(phonePath("a/b/c/d", 3)).toBe("…/d");
  });

  test("a screen reader hears the folder's title, that it is a folder, and its count", () => {
    expect(folderLabel({ title: "Inventory", count: 6, draft: false }, ["script", "scripts"])).toBe(
      "Inventory, folder, 6 scripts",
    );
    expect(countWords(1, ["script", "scripts"])).toBe("1 script");
  });

  test("New … here starts the path at the folder, and refuses what is not a path", () => {
    expect(startPathIn("?in=inventory")).toBe("inventory/");
    expect(startPathIn("?in=a%2Fb")).toBe("a/b/");
    expect(startPathIn("?in=..%2Fx")).toBe("");
    expect(startPathIn("")).toBe("");
  });
});
