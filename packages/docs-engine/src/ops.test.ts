import { describe, expect, test } from "vitest";
import {
  type Change,
  type DocTree,
  inverseOf,
  nameProblem,
  orderOf,
  type PageSource,
  planDelete,
  planDuplicate,
  planMove,
  planNewFolder,
  planNewPage,
  planRename,
  relativeHref,
  slugOf,
} from "./ops.js";
import { frontmatterOf } from "./page.js";
import type { FolderInfo } from "./schema.js";
import { buildSearchIndex, loadSearchIndex } from "./search.js";
import { glossaryOf } from "./set.js";
import { buildApp, checkWorkspaceDocs } from "./workspace.js";

const md = (frontmatter: string, body = "") => `---\n${frontmatter}\n---\n\n${body}`;

const handbook: PageSource[] = [
  { path: "handbook/index", source: md("title: Shop handbook") },
  {
    path: "handbook/support/index",
    source: md("title: Customer support\npages:\n  - refunds\n  - returns"),
  },
  {
    path: "handbook/support/refunds",
    source: md(
      "title: Refund an order",
      "See [returns](returns) and [the till](../ops/till.md#count).\n",
    ),
  },
  {
    path: "handbook/support/returns",
    source: md("title: Returns", "Back to [refunds](refunds).\n"),
  },
  { path: "handbook/support/disputes/chargebacks", source: md("title: Chargebacks") },
  { path: "handbook/ops/till", source: md("title: The till", "## Count\n\nCount it.\n") },
  { path: "handbook/questions", source: md("title: Questions") },
];

const changes = (plan: ReturnType<typeof planMove>): Change[] => {
  if ("problem" in plan) throw new Error(plan.problem);
  return plan.changes;
};

/** The pages once a plan is made. */
function apply(pages: readonly PageSource[], planned: readonly Change[]): PageSource[] {
  const out = new Map(pages.map((page) => [page.path, page.source]));
  for (const change of planned.filter((one) => one.kind !== "folder")) {
    if (change.deleted) {
      out.delete(change.path);
      continue;
    }
    if (change.to !== undefined) out.delete(change.path);
    out.set(change.to ?? change.path, change.source as string);
  }
  return [...out].map(([path, source]) => ({ path, source }));
}

const sourceAt = (pages: readonly PageSource[], path: string) =>
  pages.find((page) => page.path === path)?.source;

/** Pages and the files of their folders. */
type Tree = { pages: readonly PageSource[]; folders: ReadonlyMap<string, FolderInfo> };

/** The pages and the folder files once a plan is made. */
function applyTree(tree: DocTree, planned: readonly Change[]): Tree {
  const folders = new Map(tree.folders ?? []);
  const folderOf = (file: string) => file.slice(0, -"/folder".length);
  for (const change of planned.filter((one) => one.kind === "folder")) {
    if (change.deleted) {
      folders.delete(folderOf(change.path));
      continue;
    }
    if (change.to !== undefined) folders.delete(folderOf(change.path));
    folders.set(folderOf(change.to ?? change.path), change.folder as FolderInfo);
  }
  return { pages: apply(tree.pages, planned), folders };
}

/** The same handbook, as it is from 0.13: each folder's title and order are in its file. */
const filed: Tree = {
  pages: handbook.map((page) =>
    page.path === "handbook/support/index" ? { ...page, source: "Help with orders.\n" } : page,
  ),
  folders: new Map<string, FolderInfo>([
    ["handbook/support", { title: "Customer support", order: ["refunds", "returns"] }],
  ]),
};

/** What a deploy says of a tree's pages and folder files, served by one app. */
const deployed = (tree: Tree) =>
  checkWorkspaceDocs([
    ...tree.pages.map((page) => ({ kind: "doc", path: page.path, body: { source: page.source } })),
    ...[...tree.folders].map(([folder, info]) => ({
      kind: "folder",
      path: `${folder}/folder`,
      title: info.title,
      body: { ...(info.order ? { order: info.order } : {}) },
    })),
    { kind: "app", path: "handbook-app", body: { docs: "handbook" } },
  ]);

describe("names", () => {
  test("a name is made from a title", () => {
    expect(slugOf("Customer Support!")).toBe("customer-support");
    expect(slugOf("  Café — après  ")).toBe("cafe-apres");
  });

  test("a name that is not written as one says how to fix it", () => {
    expect(nameProblem("customer-support")).toBeUndefined();
    expect(nameProblem("Customer Support")).toBe(
      "Use lowercase letters, numbers, - and _. Use customer-support",
    );
  });

  test("a link between two pages is written from the first", () => {
    expect(relativeHref("a/b/c", "a/d")).toBe("../d");
    expect(relativeHref("a/b/c", "a/b/index")).toBe(".");
    expect(relativeHref("a/c", "a/b/d")).toBe("b/d");
  });
});

describe("order", () => {
  test("what a folder lists comes first, and the rest by title", () => {
    expect(orderOf(handbook, "handbook/support")).toEqual(["refunds", "returns", "disputes"]);
    expect(orderOf(handbook, "handbook")).toEqual(["support", "ops", "questions"]);
  });

  test("a folder's file orders it, and the names it leaves out come after by title", () => {
    expect(orderOf(filed, "handbook/support")).toEqual(["refunds", "returns", "disputes"]);
  });

  test("a page put before another writes its folder's file", () => {
    const planned = changes(
      planMove(filed, "handbook/support/disputes", {
        folder: "handbook/support",
        before: "refunds",
      }),
    );
    expect(planned).toEqual([
      {
        path: "handbook/support/folder",
        kind: "folder",
        folder: { title: "Customer support", order: ["disputes", "refunds", "returns"] },
      },
    ]);
  });

  test("a change to the order of a folder whose own page still says pages: moves it into the folder's file, in one batch", () => {
    const planned = changes(
      planMove(handbook, "handbook/support/disputes", {
        folder: "handbook/support",
        before: "refunds",
      }),
    );
    expect(planned.map((one) => one.path)).toEqual([
      "handbook/support/folder",
      "handbook/support/index",
    ]);
    expect(planned[0]).toEqual({
      path: "handbook/support/folder",
      kind: "folder",
      created: true,
      folder: { title: "Customer support", order: ["disputes", "refunds", "returns"] },
    });
    // The page keeps nothing the folder's file says now: it takes its title from it.
    expect(planned[1]?.source).toBe("");
    expect(deployed(applyTree({ pages: handbook }, planned))).toEqual([]);
  });

  test("a folder with no file is given one to hold its order", () => {
    const planned = changes(
      planMove(handbook, "handbook/questions", { folder: "handbook/ops", after: "till" }),
    );
    expect(planned.find((one) => one.path === "handbook/ops/index")).toBeUndefined();
    expect(planned.find((one) => one.path === "handbook/ops/folder")).toEqual({
      path: "handbook/ops/folder",
      kind: "folder",
      created: true,
      folder: { order: ["till", "questions"] },
    });
  });

  test("top-level folders are listed by name", () => {
    expect(planMove(handbook, "handbook", { folder: "", before: "x" })).toHaveProperty("problem");
  });
});

describe("moving", () => {
  test("a page moved keeps its links, and links to it follow", () => {
    const planned = changes(
      planMove(handbook, "handbook/support/refunds", { folder: "handbook/support/disputes" }),
    );
    const after = apply(handbook, planned);
    // Its own links are written from where it now is.
    expect(sourceAt(after, "handbook/support/disputes/refunds")).toContain(
      "See [returns](../returns) and [the till](../../ops/till.md#count).",
    );
    // A link to it from the page it was beside follows it.
    expect(sourceAt(after, "handbook/support/returns")).toContain("[refunds](disputes/refunds)");
    // The folder it left no longer lists it.
    const tree = applyTree({ pages: handbook }, planned);
    expect(tree.folders.get("handbook/support")?.order).toEqual(["returns"]);
    // And it all still deploys.
    expect(deployed(tree)).toEqual([]);
  });

  test("a folder moves with its file, and the files of the folders in it", () => {
    const tree: Tree = {
      pages: filed.pages,
      folders: new Map([
        ...filed.folders,
        ["handbook/support/disputes", { title: "Disputes" }],
        ["handbook/ops", { title: "Operations", order: ["till"] }],
      ]),
    };
    const planned = changes(planMove(tree, "handbook/support", { folder: "handbook/ops" }));
    expect(planned.filter((one) => one.kind === "folder")).toEqual(
      [
        {
          path: "handbook/ops/folder",
          kind: "folder",
          folder: { title: "Operations", order: ["till"] },
        },
        {
          path: "handbook/support/disputes/folder",
          to: "handbook/ops/support/disputes/folder",
          kind: "folder",
          folder: { title: "Disputes" },
        },
        {
          path: "handbook/support/folder",
          to: "handbook/ops/support/folder",
          kind: "folder",
          folder: { title: "Customer support", order: ["refunds", "returns"] },
        },
      ].filter((one) => one.to !== undefined),
    );
    const after = applyTree(tree, planned);
    expect(after.folders.get("handbook/ops/support")?.title).toBe("Customer support");
    expect(deployed(after)).toEqual([]);
  });

  test("a folder moves with everything in it", () => {
    const planned = changes(planMove(handbook, "handbook/support", { folder: "handbook/ops" }));
    const after = apply(handbook, planned);
    expect(
      after
        .map((page) => page.path)
        .filter((path) => path.startsWith("handbook/ops/support"))
        .sort(),
    ).toEqual([
      "handbook/ops/support/disputes/chargebacks",
      "handbook/ops/support/index",
      "handbook/ops/support/refunds",
      "handbook/ops/support/returns",
    ]);
    expect(sourceAt(after, "handbook/ops/support/refunds")).toContain(
      "[the till](../till.md#count)",
    );
  });

  test("a folder cannot go inside itself, and a name cannot be taken twice", () => {
    expect(planMove(handbook, "handbook/support", { folder: "handbook/support/disputes" })).toEqual(
      {
        problem: "A folder cannot go inside itself.",
      },
    );
    expect(
      planMove(
        [...handbook, { path: "handbook/ops/questions", source: md("title: Q") }],
        "handbook/questions",
        { folder: "handbook/ops" },
      ),
    ).toHaveProperty("problem");
  });
});

describe("renaming", () => {
  test("a page's title and name change together, and its folder's list follows", () => {
    const planned = changes(
      planRename(handbook, "handbook/support/refunds", {
        title: "Refund or exchange an order",
        name: "refund-or-exchange",
      }),
    );
    const after = apply(handbook, planned);
    expect(
      frontmatterOf(sourceAt(after, "handbook/support/refund-or-exchange") as string)?.title,
    ).toBe("Refund or exchange an order");
    expect(applyTree({ pages: handbook }, planned).folders.get("handbook/support")?.order).toEqual([
      "refund-or-exchange",
      "returns",
    ]);
    expect(sourceAt(after, "handbook/support/returns")).toContain("[refunds](refund-or-exchange)");
  });

  test("a folder's title is its file's, which is made when it has none", () => {
    const planned = changes(
      planRename(handbook, "handbook/support/disputes", { title: "Disputes", name: "claims" }),
    );
    expect(planned).toEqual([
      {
        path: "handbook/support/claims/folder",
        kind: "folder",
        folder: { title: "Disputes" },
        created: true,
      },
      {
        path: "handbook/support/disputes/chargebacks",
        to: "handbook/support/claims/chargebacks",
        source: md("title: Chargebacks"),
      },
    ]);
  });

  test("renaming a folder writes its file's title, and its own page that said the old one takes the new", () => {
    const planned = changes(planRename(handbook, "handbook/support", { title: "Help desk" }));
    const after = applyTree({ pages: handbook }, planned);
    expect(after.folders.get("handbook/support")).toEqual({
      title: "Help desk",
      order: ["refunds", "returns"],
    });
    expect(sourceAt(after.pages, "handbook/support/index")).toBe("");
    // A page that gives its own heading keeps it.
    const own: PageSource[] = handbook.map((page) =>
      page.path === "handbook/support/index"
        ? { ...page, source: md("title: Welcome to support") }
        : page,
    );
    const kept = applyTree(
      { pages: own, folders: filed.folders },
      changes(
        planRename({ pages: own, folders: filed.folders }, "handbook/support", {
          title: "Help desk",
        }),
      ),
    );
    expect(frontmatterOf(sourceAt(kept.pages, "handbook/support/index") as string)?.title).toBe(
      "Welcome to support",
    );
    expect(kept.folders.get("handbook/support")?.title).toBe("Help desk");
  });

  test("a folder or a page cannot be named folder: that is a folder file's name", () => {
    expect(planRename(handbook, "handbook/ops", { name: "folder" })).toHaveProperty("problem");
    expect(
      planNewPage(handbook, "handbook/ops", { title: "Folder", name: "folder" }),
    ).toHaveProperty("problem");
  });

  test("index makes a page its folder's own, and a folder has one", () => {
    expect(planRename(handbook, "handbook/support/refunds", { name: "index" })).toEqual({
      problem: "This folder already has its own page. A folder can have one.",
    });
    expect(planRename(handbook, "handbook/support/refunds", { name: "Refunds" })).toHaveProperty(
      "problem",
    );
  });
});

describe("making, copying and removing", () => {
  test("a new folder is its file, with its title, and its own page, with nothing written in it", () => {
    expect(
      changes(planNewFolder(handbook, "handbook/support", { title: "Disputes", name: "x" })),
    ).toEqual([
      {
        path: "handbook/support/x/folder",
        kind: "folder",
        folder: { title: "Disputes" },
        created: true,
      },
      { path: "handbook/support/x/index", source: "", created: true },
    ]);
    expect(
      planNewFolder(handbook, "handbook", { title: "Support", name: "support" }),
    ).toHaveProperty("problem");
  });

  test("a new page goes in a folder", () => {
    expect(
      changes(planNewPage(handbook, "handbook/ops", { title: "Closing", name: "closing" })),
    ).toEqual([
      { path: "handbook/ops/closing", source: "---\ntitle: Closing\n---\n", created: true },
    ]);
    expect(planNewPage(handbook, "", { title: "Loose", name: "loose" })).toHaveProperty("problem");
  });

  test("a page left to its folder's type starts from that type's template and says no type", () => {
    const typed: PageSource[] = [
      { path: "handbook/index", source: md("title: Handbook") },
      { path: "handbook/guides/index", source: md("title: Guides\ntype: how-to") },
    ];
    const [one] = changes(planNewPage(typed, "handbook/guides", { title: "Close", name: "close" }));
    expect(one?.source).toContain("## Before you start");
    expect(one?.source).toContain("## The result");
    expect(one?.source).not.toContain("## Goal");
    expect(frontmatterOf(one?.source as string)).toEqual({ title: "Close" });
    // A folder with no type leaves the page as it was: a title and nothing under it.
    expect(
      changes(planNewPage(typed, "handbook", { title: "Plain", name: "plain" }))[0]?.source,
    ).toBe("---\ntitle: Plain\n---\n");
  });

  test("a folder removed takes everything in it and leaves its folder's list", () => {
    const planned = changes(planDelete(handbook, "handbook/support"));
    expect(planned.every((one) => one.deleted)).toBe(true);
    expect(planned).toHaveLength(4);
    // Its file goes with it.
    expect(changes(planDelete(filed, "handbook/support"))).toContainEqual({
      path: "handbook/support/folder",
      kind: "folder",
      deleted: true,
    });
  });

  test("a folder's copy takes its file, with a title that says it is a copy", () => {
    const planned = changes(planDuplicate(filed, "handbook/support"));
    expect(planned.find((one) => one.kind === "folder")).toEqual({
      path: "handbook/support-copy/folder",
      kind: "folder",
      folder: { title: "Customer support (copy)", order: ["refunds", "returns"] },
      created: true,
    });
    expect(planned.find((one) => one.path === "handbook/support-copy/index")?.source).toBe(
      "Help with orders.\n",
    );
  });

  test("a copy takes no topic or terms, and is named beside its original", () => {
    const pages = [
      ...handbook,
      {
        path: "handbook/ops/open",
        source: md(
          "title: Opening\ntopic: opening\nterms:\n  - id: till\n    term: Till\n    short: The cash drawer.",
        ),
      },
    ];
    const planned = changes(planDuplicate(pages, "handbook/ops/open"));
    expect(planned).toHaveLength(1);
    expect(planned[0]?.path).toBe("handbook/ops/open-copy");
    expect(frontmatterOf(planned[0]?.source as string)).toEqual({ title: "Opening (copy)" });
  });
});

describe("undoing", () => {
  test("the inverse of a plan puts every folder file back too", () => {
    const planned = changes(
      planMove(filed, "handbook/support/disputes", {
        folder: "handbook/support",
        before: "refunds",
      }),
    );
    const after = applyTree(filed, planned);
    const back = applyTree(after, inverseOf(filed, planned));
    expect(back.folders).toEqual(filed.folders);
    const made = changes(planNewFolder(filed, "handbook", { title: "New", name: "new" }));
    const undone = applyTree(applyTree(filed, made), inverseOf(filed, made));
    expect(undone.folders).toEqual(filed.folders);
    expect(undone.pages.map((one) => one.path).sort()).toEqual(
      filed.pages.map((one) => one.path).sort(),
    );
  });

  test("the inverse of a plan puts every page back", () => {
    const planned = changes(planMove(handbook, "handbook/support", { folder: "handbook/ops" }));
    const after = apply(handbook, planned);
    const back = apply(after, inverseOf(handbook, planned));
    expect(back.sort((a, b) => a.path.localeCompare(b.path))).toEqual(
      [...handbook].sort((a, b) => a.path.localeCompare(b.path)),
    );
  });
});

describe("sites", () => {
  const doc = (path: string, updated?: string) => ({
    kind: "doc",
    path,
    body: { source: md("title: Page") },
    ...(updated ? { updated } : {}),
  });

  test("a docs app serves a top-level folder, and no other", () => {
    expect(
      checkWorkspaceDocs([doc("a/b/page"), { kind: "app", path: "site", body: { docs: "a/b" } }]),
    ).toEqual([
      'site (app): serves "a/b", which is inside another folder. A docs app serves a top-level folder: move its pages to a folder of their own, or serve "a".',
    ]);
    expect(
      checkWorkspaceDocs([doc("a/b/page"), { kind: "app", path: "site", body: { docs: "a" } }]),
    ).toEqual([]);
  });

  test("a served page knows when it last changed", () => {
    const built = buildApp({ path: "site", title: "Site", docs: "a" }, [
      doc("a/page", "2026-11-19T10:00:00.000Z"),
      doc("a/other"),
    ]);
    expect(built.set.pages.get("page")?.updated).toBe("2026-11-19T10:00:00.000Z");
    expect(built.set.pages.get("other")?.updated).toBeUndefined();
  });
});

describe("search as it is typed", () => {
  const built = buildApp({ path: "site", title: "Shop", docs: "shop" }, [
    {
      kind: "doc",
      path: "shop/support/refunds",
      body: {
        source: md(
          "title: Refund an order\ndescription: Full and partial refunds.",
          "Ask first.\n\n# Before you start\n\nA refund over 500 needs a second person.\n\n# Issue the refund\n\nRefund to the card it was paid with.\n",
        ),
      },
    },
    {
      kind: "doc",
      path: "shop/ops/closing",
      body: {
        source: md("title: Closing the shop", "Count the till and file the day's refund slips.\n"),
      },
    },
  ]);
  const index = loadSearchIndex(buildSearchIndex(built.set));

  test("a page is found with the places on it, the words asked for marked", () => {
    const [first, second] = index.grouped("refund");
    expect(first?.url).toBe("support/refunds");
    expect(first?.title).toEqual([{ text: "Refund", hit: true }, { text: " an order" }]);
    expect(first?.places.map((place) => [place.type, place.url])).toEqual(
      expect.arrayContaining([["heading", "support/refunds#issue-the-refund"]]),
    );
    expect(second?.url).toBe("ops/closing");
    expect(second?.places[0]?.words.some((part) => part.hit && part.text === "refund")).toBe(true);
  });

  test("a search is narrowed to one collection", () => {
    expect(index.grouped("refund", { collection: "ops" }).map((page) => page.url)).toEqual([
      "ops/closing",
    ]);
  });

  test("a page of results still lists pages once", () => {
    expect(index.search("refund").map((hit) => hit.url)).toEqual([
      "support/refunds",
      "ops/closing",
    ]);
  });
});

describe("a site that asks its readers", () => {
  const doc = { kind: "doc", path: "a/index", body: { source: md("title: A") } };
  const app = {
    kind: "app",
    path: "site",
    body: { title: "Site", docs: "a", feedback: { table: "votes" } },
  };

  test("keeps the answers in a table that is there, with what an answer is", () => {
    expect(checkWorkspaceDocs([doc, app])).toEqual([
      "site (app): keeps its readers' answers in the table votes, and there is no such table.",
    ]);
    expect(
      checkWorkspaceDocs([
        doc,
        app,
        {
          kind: "table",
          path: "votes",
          body: { columns: { page: { type: "text" }, helpful: { type: "text" } } },
        },
      ]),
    ).toEqual([
      "site (app): the table votes keeps its readers' answers, and needs a text column site_key, a text column site, a boolean column helpful, a text column version, a timestamp column at.",
    ]);
    expect(
      checkWorkspaceDocs([
        doc,
        app,
        {
          kind: "table",
          path: "votes",
          body: {
            columns: {
              site_key: { type: "text" },
              site: { type: "text" },
              page: { type: "text" },
              helpful: { type: "boolean" },
              version: { type: "text" },
              at: { type: "timestamp" },
            },
          },
        },
      ]),
    ).toEqual([]);
  });
});

describe("a glossary", () => {
  test("lists the terms of the page's collection, or of the whole site", () => {
    const term = (id: string) => `terms:\n  - id: ${id}\n    term: ${id}\n    short: ${id}.`;
    const built = buildApp({ path: "site", title: "Site", docs: "s" }, [
      { kind: "doc", path: "s/index", body: { source: md(`title: Home\n${term("home-word")}`) } },
      { kind: "doc", path: "s/a/index", body: { source: md(`title: A\n${term("a-word")}`) } },
      {
        kind: "doc",
        path: "s/a/deep/page",
        body: { source: md(`title: Deep\n${term("deep-word")}`) },
      },
      { kind: "doc", path: "s/b/page", body: { source: md(`title: B\n${term("b-word")}`) } },
    ]);
    const ids = (path: string, scope: "collection" | "site") =>
      glossaryOf(built.set, path, scope)
        .map((one) => one.id)
        .sort();
    expect(ids("a/deep/page", "collection")).toEqual(["a-word", "deep-word"]);
    expect(ids("a/index", "site")).toEqual(["a-word", "b-word", "deep-word", "home-word"]);
    expect(ids("index", "collection")).toEqual(["a-word", "b-word", "deep-word", "home-word"]);
  });
});
