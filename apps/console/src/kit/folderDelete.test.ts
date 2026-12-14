import { expect, test } from "vitest";
import {
  type DeployedRow,
  type DraftListed,
  deletedFolderOf,
  goingKinds,
  groupFolderDeletes,
  planFolderDelete,
} from "./folderDelete.ts";
import { byKindOrder, kindCounts, kindGroupTitle, kindNouns } from "./folderKinds.ts";

const deployed = (kind: string, path: string, more: Partial<DeployedRow> = {}): DeployedRow => ({
  kind,
  path,
  key: path,
  title: null,
  ownership: "ui",
  ...more,
});
const draft = (
  kind: string,
  path: string,
  change: DraftListed["change"],
  more: Partial<DraftListed> = {},
): DraftListed => ({
  kind,
  path,
  key: path,
  deleted: change === "delete",
  revision: 3,
  change,
  ...more,
});

test("every resource in the folder, at any depth, gets a draft that deletes it", () => {
  const plan = planFolderDelete(
    "inventory",
    [
      deployed("flow", "inventory/reorder"),
      deployed("event", "inventory/orders/placed"),
      deployed("folder", "inventory/folder"),
      deployed("table", "inventory"),
      deployed("flow", "inventory-other/x"),
      deployed("script", "core/table-read", { ownership: "code" }),
    ],
    [],
  );
  expect(plan.changes).toEqual([
    { path: "inventory/reorder", kind: "flow", deleted: true },
    { path: "inventory/orders/placed", kind: "event", deleted: true },
    { path: "inventory/folder", kind: "folder", deleted: true },
  ]);
  // The table at the folder's own path is beside it, and stays.
  expect(plan.beside).toEqual([{ kind: "table", path: "inventory" }]);
  expect(goingKinds(plan.goes)).toEqual({ flow: 1, event: 1 });
});

test("drafts: a new one is deleted, an update is deleted over, a rename in is undone first", () => {
  const plan = planFolderDelete(
    "inventory",
    [
      deployed("flow", "inventory/reorder"),
      deployed("script", "inventory/quote"),
      deployed("script", "elsewhere/check", { key: "elsewhere/check" }),
      deployed("script", "inventory/old-name", { key: "inventory/old-name" }),
      deployed("variable", "inventory/limit"),
      deployed("event", "inventory/out", { key: "inventory/out" }),
    ],
    [
      draft("flow", "inventory/new-flow", "create"),
      draft("script", "inventory/quote", "update", { revision: 7 }),
      draft("script", "inventory/check", "rename", {
        key: "elsewhere/check",
        renamedFrom: "elsewhere/check",
      }),
      draft("script", "inventory/new-name", "rename", {
        key: "inventory/old-name",
        renamedFrom: "inventory/old-name",
        revision: 2,
      }),
      draft("variable", "inventory/limit", "delete"),
      draft("event", "outside/out", "rename", { key: "inventory/out" }),
    ],
  );
  expect(plan.changes).toEqual([
    // The drafts that are all there is at their path, first.
    { path: "inventory/new-flow", kind: "flow", deleted: true, revision: 3 },
    { path: "inventory/check", kind: "script", deleted: true, revision: 3 },
    { path: "inventory/new-name", kind: "script", deleted: true, revision: 2 },
    // Then what is deployed: over its draft, or with none.
    { path: "inventory/reorder", kind: "flow", deleted: true },
    { path: "inventory/quote", kind: "script", deleted: true, revision: 7 },
    { path: "inventory/old-name", kind: "script", deleted: true },
  ]);
  const going = plan.goes.map((one) => [one.path, one.draftOnly]);
  expect(going).toContainEqual(["inventory/new-flow", true]);
  // Already deleted by a draft: it goes, and nothing more is saved for it.
  expect(going).toContainEqual(["inventory/limit", false]);
  // Renamed out of the folder by a draft: it is no longer in it.
  expect(going.map(([path]) => path)).not.toContain("inventory/out");
  // Renamed into it: its draft is deleted, and it keeps its path outside.
  expect(going.map(([path]) => path)).not.toContain("elsewhere/check");
});

test("what the repository's code defines stays, and is named", () => {
  const plan = planFolderDelete(
    "inventory",
    [deployed("script", "inventory/check", { ownership: "code" }), deployed("flow", "inventory/r")],
    [],
  );
  expect(plan.stays).toEqual([{ kind: "script", path: "inventory/check", title: null }]);
  expect(plan.changes.map((one) => one.path)).toEqual(["inventory/r"]);
});

test("the deploy review groups the deletions of a folder the drafts empty", () => {
  const gone = (folder: string) => folder === "inventory" || folder === "inventory/orders";
  expect(deletedFolderOf("inventory/orders/place", gone)).toBe("inventory");
  expect(deletedFolderOf("billing/send", gone)).toBeUndefined();
  const rows = [
    { path: "inventory/reorder", change: "delete" },
    { path: "inventory/orders/place", change: "delete" },
    { path: "billing/send", change: "delete" },
    { path: "inventory/other", change: "update" },
  ];
  const { deletes, rest } = groupFolderDeletes(
    rows,
    (row) => (row.change === "delete" ? row.path : undefined),
    gone,
  );
  expect(deletes).toEqual([{ folder: "inventory", rows: [rows[0], rows[1]] }]);
  expect(rest).toEqual([rows[2], rows[3]]);
  // One deletion alone stays on its own line.
  expect(groupFolderDeletes(rows.slice(0, 1), (row) => row.path, gone).deletes).toEqual([]);
});

test("kinds are counted and grouped in the order of the navigation", () => {
  expect(kindCounts({ event: 1, script: 6, flow: 2, table: 0 })).toBe(
    "2 flows, 6 scripts, 1 event",
  );
  expect(["variable", "table", "flow", "zebra", "event"].sort(byKindOrder)).toEqual([
    "flow",
    "event",
    "table",
    "variable",
    "zebra",
  ]);
  expect(kindNouns("query")).toEqual(["query", "queries"]);
  expect(kindNouns("some_thing")).toEqual(["some thing", "some things"]);
  expect(kindGroupTitle("data_source")).toBe("Data sources");
});
