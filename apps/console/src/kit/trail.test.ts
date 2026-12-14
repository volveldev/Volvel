import { expect, test } from "vitest";
import { type FolderInfo, folderFacts } from "./folderTree.ts";
import { folderCrumbHref, folderCrumbs, foldTrail, objectLabel, placeAt } from "./trail.ts";

const ws = "/t/t1/workspaces/w1";
const folder = (path: string, title: string | null): FolderInfo => ({
  path,
  name: path.slice(path.lastIndexOf("/") + 1),
  parent: path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "",
  title,
  description: null,
  icon: null,
  order: null,
  key: title ? `${path}/folder` : null,
  keptIn: null,
  draft: false,
  kinds: {},
});
// Fernhill's handbook, as its folder.yaml files title it.
const facts = folderFacts(
  [
    folder("handbook", "Fernhill handbook"),
    folder("handbook/front-desk", "Front desk"),
    folder("handbook/front-desk/checking-in", "Checking in"),
    folder("inventory", "Inventory"),
    folder("revenue", null),
  ],
  undefined,
);

test("what an address opens, for the trail: a folder's page, a pipeline's, or an item's", () => {
  expect(placeAt(`${ws}/resources/f/inventory`)).toEqual({ path: "inventory", folder: true });
  expect(placeAt(`${ws}/pipelines/p/revenue/forecast`)).toEqual({
    path: "revenue/forecast",
    folder: true,
  });
  expect(placeAt(`${ws}/pipelines/edit/revenue/daily`)).toEqual({
    path: "revenue/daily",
    folder: false,
  });
  expect(placeAt(`${ws}/flows/edit/inventory/reorder`)).toEqual({
    path: "inventory/reorder",
    folder: false,
  });
  expect(placeAt(`${ws}/docs/handbook/front-desk/checking-in/arrivals`)).toEqual({
    path: "handbook/front-desk/checking-in/arrivals",
    folder: false,
  });
  expect(placeAt(`${ws}/resources/edit/schedule/inventory/nightly`)).toEqual({
    path: "inventory/nightly",
    folder: false,
  });
  expect(placeAt(`${ws}/dashboards/at/ops/stock`)).toEqual({ path: "ops/stock", folder: false });
  expect(placeAt(`${ws}/queries`, "reports/fees")).toEqual({ path: "reports/fees", folder: false });
  // Documentation opened at a folder shows that folder's page: the trail is the folder's.
  expect(placeAt(`${ws}/docs`, null, "handbook/front-desk")).toEqual({
    path: "handbook/front-desk",
    folder: true,
  });
  expect(placeAt(`${ws}/flows`, null, "inventory")).toBeUndefined();
  // A list, a run and a page outside a workspace are in no folder.
  expect(placeAt(`${ws}/flows`)).toBeUndefined();
  expect(placeAt(`${ws}/runs/r1`)).toBeUndefined();
  expect(placeAt("/t/t1/members")).toBeUndefined();
});

test("each folder above is a crumb, by its title, with its path", () => {
  const place = { path: "handbook/front-desk/checking-in/arrivals", folder: false };
  const crumbs = folderCrumbs(place, facts, (one) => folderCrumbHref(ws, "docs", one));
  expect(crumbs).toEqual([
    { label: "Fernhill handbook", path: "handbook", href: `${ws}/docs?folder=handbook` },
    {
      label: "Front desk",
      path: "handbook/front-desk",
      href: `${ws}/docs?folder=handbook%2Ffront-desk`,
    },
    {
      label: "Checking in",
      path: "handbook/front-desk/checking-in",
      href: `${ws}/docs?folder=handbook%2Ffront-desk%2Fchecking-in`,
    },
  ]);
  // A folder with no title is named by the last part of its path.
  expect(
    folderCrumbs({ path: "revenue/forecast", folder: true }, facts, (one) => one).map(
      (one) => one.label,
    ),
  ).toEqual(["revenue"]);
  // Before the titles are read, the names stand in.
  expect(
    folderCrumbs(
      { path: "inventory/reorder", folder: false },
      folderFacts(undefined, undefined),
      (one) => one,
    ),
  ).toEqual([{ label: "inventory", path: "inventory", href: "inventory" }]);
});

test("a folder's crumb leads to its page, a pipeline's, or the screen's tree opened at it", () => {
  expect(folderCrumbHref(ws, "resources", "inventory")).toBe(`${ws}/resources/f/inventory`);
  expect(folderCrumbHref(ws, "flows", "inventory")).toBe(`${ws}/flows?folder=inventory`);
  expect(folderCrumbHref(ws, "scripts", "agent/tools")).toBe(`${ws}/scripts?folder=agent%2Ftools`);
  expect(folderCrumbHref(ws, "pipelines", "revenue")).toBe(`${ws}/pipelines/p/revenue`);
  // Documentation's tree of pages is opened at the folder too.
  expect(folderCrumbHref(ws, "docs", "handbook")).toBe(`${ws}/docs?folder=handbook`);
});

test("the open object is named by the page, else by its folder's title or its last part", () => {
  const flow = { path: "inventory/reorder", folder: false };
  expect(objectLabel(flow, undefined, facts)).toBe("reorder");
  expect(objectLabel(flow, "inventory/reorder", facts)).toBe("reorder");
  expect(objectLabel(flow, "Reorder stock", facts)).toBe("Reorder stock");
  expect(objectLabel({ path: "inventory", folder: true }, "inventory", facts)).toBe("Inventory");
});

test("a long trail keeps the first crumb and the last two, and folds the rest", () => {
  expect(foldTrail(["Flows", "Inventory", "reorder"])).toEqual({
    kept: ["Flows", "Inventory", "reorder"],
    folded: [],
    at: -1,
  });
  expect(foldTrail(["Docs", "Handbook", "Front desk", "Checking in", "arrivals"])).toEqual({
    kept: ["Docs", "Checking in", "arrivals"],
    folded: ["Handbook", "Front desk"],
    at: 1,
  });
  expect(foldTrail(["Docs", "Handbook", "Front desk", "arrivals"]).folded).toEqual(["Handbook"]);
});
