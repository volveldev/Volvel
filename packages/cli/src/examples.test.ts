import { fileURLToPath } from "node:url";
import { checkTenantResources, type TenantResource } from "@volvel/manifest";
import { describe, expect, test } from "vitest";
import { readAccess } from "./access.js";
import { buildRepository } from "./build.js";

/**
 * The sample tenants build, and each brings up its own access: whatever its
 * bindings and its flows name by key is a file in its `tenant/` folder. They
 * are what a new developer copies from, so they are built here with the rest.
 */

const example = (name: string) =>
  fileURLToPath(new URL(`../../../examples/${name}`, import.meta.url));

/** Every group or service account a bundle's bindings name by key. */
function namedByKey(manifests: { kind: string; body: Record<string, unknown> }[]) {
  const named: string[] = [];
  for (const manifest of manifests) {
    if (manifest.kind === "binding") {
      const principal = manifest.body.principal as { type?: string; key?: string };
      if (principal.key) named.push(`${principal.type} ${principal.key}`);
    }
    if (manifest.kind === "flow") {
      const nodes = (manifest.body.nodes ?? {}) as Record<
        string,
        { approvers?: { groups?: string[] } }
      >;
      for (const node of Object.values(nodes)) {
        for (const group of node.approvers?.groups ?? []) named.push(`group ${group}`);
      }
    }
  }
  return [...new Set(named)].sort();
}
const has = (resources: TenantResource[]) =>
  resources.map((one) => `${one.kind} ${one.key}`).sort();

test("higher-ed-devices keeps what has no code as files, beside the logic its code defines", async () => {
  const built = await buildRepository({ directory: example("higher-ed-devices") });
  const filed = built.bundle.manifests.filter((manifest) => manifest.ownership === "ui");
  // What the console edits is a file from the start, so editing it there is an edit and
  // never a takeover from the code.
  expect(filed.map((manifest) => `${manifest.kind} ${manifest.path}`).sort()).toEqual([
    "app borrow",
    "app desk",
    "dashboard reports/lending",
    "interface screens/borrow",
    "interface screens/desk",
    "query reports/loans-by-month",
    "schedule loans/overdue-each-morning",
    "theme theme",
    "variable loans/days",
  ]);
  expect(
    built.bundle.manifests
      .filter((manifest) => manifest.ownership === "code")
      .map((manifest) => manifest.kind)
      .filter((kind) => ["app", "interface", "theme", "variable", "schedule"].includes(kind)),
  ).toEqual([]);
  // The script that reads the variable names it by its path, and the build finds it.
  const checkOut = built.bundle.manifests.find((manifest) => manifest.path === "loans/check-out");
  expect(checkOut?.body.uses).toMatchObject({ variables: ["loans/days"] });
}, 120_000);

describe.each(["higher-ed-devices", "fernhill"])("the %s example", (name) => {
  test("builds, with nothing defined and left unexported", async () => {
    const built = await buildRepository({ directory: example(name) });
    expect(built.bundle.manifests.length).toBeGreaterThan(10);
    if (name === "fernhill") {
      // Its handbook's pages each say their title (format 4), and its reorder flow leaves its approval by outcomes (format 5).
      // An instance old enough not to know that format knows no pages either.
      expect(built.bundle.formatVersion).toBe(5);
      expect(
        built.bundle.manifests.filter((manifest) => manifest.kind === "doc").map((doc) => doc.path),
      ).toEqual([
        "handbook/front-desk/booking",
        "handbook/front-desk/checking-in/arrivals",
        "handbook/front-desk/checking-in/index",
        "handbook/front-desk/checking-in/late-arrivals",
        "handbook/front-desk/index",
        "handbook/front-desk/invoices",
        "handbook/index",
      ]);
      // It uses the four types where they are natural, and says nothing the docs check would warn of.
      expect(built.warnings).toEqual([]);
      const source = (path: string) => {
        const body = built.bundle.manifests.find((one) => one.path === path)?.body as
          | { source?: string }
          | undefined;
        return String(body?.source);
      };
      expect(source("handbook/front-desk/index")).toContain("type: how-to");
      expect(source("handbook/front-desk/invoices")).toContain("type: explanation");
      expect(source("handbook/front-desk/checking-in/late-arrivals")).toContain("type: reference");
    } else {
      // It says no key, title or tool name; its review flow leaves its approval by outcomes, which is format 5.
      expect(built.bundle.formatVersion).toBe(5);
    }
  }, 120_000);

  test("names its groups and service accounts by key, and defines each of them in tenant/", async () => {
    const built = await buildRepository({ directory: example(name) });
    const access = await readAccess(example(name));
    expect(checkTenantResources(access)).toEqual([]);
    const named = namedByKey(built.bundle.manifests);
    expect(named.length).toBeGreaterThan(0);
    expect(has(access)).toEqual(expect.arrayContaining(named));
    // And none of its bindings still goes by what a group is called.
    expect(
      built.bundle.manifests.filter(
        (manifest) =>
          manifest.kind === "binding" &&
          (manifest.body.principal as { name?: string }).name !== undefined,
      ),
    ).toEqual([]);
  }, 120_000);
});

test("fernhill names its folders, and its revenue pipeline has a sub-pipeline that reads across both ways", async () => {
  const built = await buildRepository({ directory: example("fernhill") });
  const { manifests } = built.bundle;
  const files = new Map(
    manifests
      .filter((manifest) => manifest.kind === "folder")
      .map((manifest) => [manifest.path.slice(0, -"/folder".length), manifest]),
  );
  // Each folder of platform/ that holds something has a title and a description (#768).
  const folders = new Set(
    manifests
      // The platform's core/ nodes are in no folder (decision 0031).
      .filter((manifest) => manifest.kind !== "folder" && !manifest.path.startsWith("core/"))
      .flatMap((manifest) => {
        const parts = manifest.path.split("/").slice(0, -1);
        return parts.map((_, at) => parts.slice(0, at + 1).join("/"));
      }),
  );
  // setup/ holds the script that seeds the demo, and x/ the tenant's widgets: no titles of their own.
  const untitled = [...folders].filter((folder) => !files.has(folder)).sort();
  expect(untitled).toEqual(["setup", "x"]);
  for (const [folder, file] of files) {
    expect(file.title, folder).toBeTruthy();
    expect((file.body as { description?: string }).description, folder).toBeTruthy();
  }
  // revenue/forecast is a folder of models in revenue's folder: a sub-pipeline. Its model reads the
  // parent's daily figures, and the parent's outlook reads it back, so a run of revenue orders them.
  const sql = (path: string) =>
    String((manifests.find((manifest) => manifest.path === path)?.body as { sql?: string })?.sql);
  expect(files.get("revenue/forecast")?.title).toBe("Forecast");
  expect(sql("revenue/forecast/next_month")).toContain('"revenue/daily_by_clinic"');
  expect(sql("revenue/outlook")).toContain('"revenue/forecast/next_month"');
}, 120_000);

test("stress builds: the tables, the flow, two schedules, a webhook, the scripts and the probes", async () => {
  const built = await buildRepository({ directory: example("stress") });
  expect(built.bundle.manifests.map((one) => `${one.kind} ${one.path}`).sort()).toEqual([
    "dashboard load/overview",
    "flow load/fan-out",
    "schedule load/fan-out-every-minute",
    "schedule load/sleep-every-minute",
    "script load/burn-cpu",
    "script load/fill-table",
    "script load/hold-memory",
    "script load/item",
    "script load/items",
    "script load/quick",
    "script load/sleep",
    "script load/write-files",
    "script probe/inside",
    "script probe/linger",
    "table load/attachments",
    "table load/records",
    "trigger load/quick-hook",
  ]);
  // A foreach runs at most 1,000 items, so the flow's schedule must not ask for more.
  const fanOut = built.bundle.manifests.find((one) => one.path === "load/fan-out-every-minute");
  expect((fanOut?.body.input as { count?: number } | undefined)?.count).toBeLessThanOrEqual(1000);
}, 120_000);
