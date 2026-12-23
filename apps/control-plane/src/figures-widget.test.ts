import { type Bundle, type BundleManifest, bundleDigest } from "@volvel/manifest";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { Figures } from "./kernel/figures.js";
import { type Client, startTestApp, type TestApp } from "./testing.js";

/**
 * A dashboard's widget reads the tenant's figures (#30) as a data source: for a member who holds
 * `figures:read`, over the page's range of dates or the last day, and refused for one who does not.
 */
// biome-ignore lint/suspicious/noExplicitAny: test responses are inspected freely
type Any = any;

let t: TestApp;
let tenant: string;
let workspace: string;
let other: string;
let admin: Client;
let viewer: Client;

const at = { x: 0, y: 0, w: 6, h: 5 };
const figures = (more: object) => ({
  id: "hourly",
  type: "core/chart",
  at,
  data: {
    rows: {
      source: { figures: { names: ["runs.started", "runs.failed"], ...more } },
      filters: [{ filter: "when", column: "at" }],
    },
  },
  config: { mark: "line" },
});
/** One figure over the whole span, as a stat reads it. */
const total = {
  id: "runs",
  type: "core/stat",
  at,
  data: {
    value: {
      source: { figures: { names: ["runs.started"], every: "all" } },
      filters: [{ filter: "when", column: "at" }],
    },
  },
};
const filterWidget = {
  id: "filters",
  type: "core/filter",
  at: { x: 0, y: 6, w: 12, h: 2 },
  config: { filters: [{ name: "when", type: "date_range" }] },
};
const manifest = (path: string, widgets: object[]): BundleManifest =>
  ({
    kind: "dashboard",
    path,
    schemaVersion: 3,
    ownership: "code",
    body: { title: "Figures", widgets },
  }) as BundleManifest;

const read = (who: Client, widget: string, query = "") =>
  who.get(
    `/tenants/${tenant}/workspaces/${workspace}/widget-data?of=dashboard&path=boards/figures&widget=${widget}${query}`,
  );

async function person(email: string, roleName: string) {
  const made = await t.admin.post(`/tenants/${tenant}/members`, {
    email,
    name: email,
    password: "a-long-password-1",
  });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  const role = await t.db
    .selectFrom("role")
    .select("id")
    .where("builtin", "=", true)
    .where("name", "=", roleName)
    .executeTakeFirstOrThrow();
  await t.admin.post(`/tenants/${tenant}/bindings`, {
    principalType: "member",
    principalId: made.body.id,
    roleId: role.id,
  });
  return t.signIn(email, "a-long-password-1");
}

beforeAll(async () => {
  t = await startTestApp();
  tenant = (await t.admin.post("/tenants", { slug: "figwidget", name: "Fig" })).body.id;
  const role = await t.db
    .selectFrom("role")
    .select("id")
    .where("builtin", "=", true)
    .where("name", "=", "tenant_admin")
    .executeTakeFirstOrThrow();
  await t.admin.post(`/tenants/${tenant}/access-grants`, { reason: "Setup", roleId: role.id });
  workspace = (
    await t.admin.post(`/tenants/${tenant}/workspaces`, {
      slug: "main",
      name: "Main",
      type: "production",
    })
  ).body.id;
  other = (
    await t.admin.post(`/tenants/${tenant}/workspaces`, {
      slug: "other",
      name: "Other",
      type: "production",
    })
  ).body.id;
  const unsigned = {
    formatVersion: 1 as const,
    sdkVersion: "0.2.0",
    core: { min: "0.0.0", below: "99.0.0" },
    manifests: [
      manifest("boards/figures", [
        total,
        figures({}),
        { ...figures({ scope: "tenant", by: "workspace", every: "day" }), id: "by_workspace" },
        { ...figures({ every: "day" }), id: "daily" },
        filterWidget,
      ]),
    ],
    code: "export {};",
  };
  const bundle: Bundle = { ...unsigned, digest: bundleDigest(unsigned) };
  const base = `/tenants/${tenant}/workspaces/${workspace}`;
  const uploaded = await t.admin.post(`${base}/bundles`, bundle);
  expect(uploaded.status, JSON.stringify(uploaded.body)).toBeLessThan(300);
  const deployed = await t.admin.post(`${base}/deployments`, { bundleId: uploaded.body.id });
  expect(deployed.status, JSON.stringify(deployed.body)).toBe(201);

  const counted = new Figures(t.db);
  const now = Date.now();
  counted.add(tenant, workspace, "runs.started", 4, now);
  counted.add(tenant, workspace, "runs.failed", 1, now);
  counted.add(tenant, other, "runs.started", 10, now);
  counted.add(tenant, workspace, "runs.started", 99, now - 3 * 86_400_000);
  // The evening of 8 March in Boise, the day its clocks go forward; the 9th in UTC.
  counted.add(tenant, workspace, "runs.started", 7, Date.parse("2026-03-09T03:00:00Z"));
  await counted.flush();

  admin = await person("figwidget-admin@example.com", "tenant_admin");
  viewer = await person("figwidget-viewer@example.com", "app_maintainer");
});
afterAll(async () => {
  await t?.stop();
});

describe("a dashboard reads figures", () => {
  test("this workspace's figures, over the last day when no range is set", async () => {
    const answer = await read(admin, "runs");
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    const summary = answer.body.inputs.value as Any;
    expect(summary.shape).toBe("summary");
    expect(summary.values).toEqual(["runs_started"]);
    // One figure over the whole span, days ago left out and the other workspace's too.
    expect(summary.rows).toEqual([{ runs_started: 4 }]);
  });

  test("by the hour, every hour of the span is there, a quiet one as 0", async () => {
    const summary = (await read(admin, "hourly")).body.inputs.rows as Any;
    expect(summary.breakdowns).toEqual(["at"]);
    expect(summary.rows.length).toBeGreaterThanOrEqual(24);
    const total = summary.rows.reduce((sum: number, row: Any) => sum + row.runs_started, 0);
    expect(total).toBe(4);
  });

  test("the page's range of dates is the span", async () => {
    const day = (offset: number) =>
      new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
    const filters = encodeURIComponent(JSON.stringify({ when: { from: day(-4), to: day(0) } }));
    const summary = (await read(admin, "runs", `&filters=${filters}`)).body.inputs.value as Any;
    expect(summary.rows).toEqual([{ runs_started: 103 }]);
  });

  test("a day is the reader's: its span, its periods and what is counted in each", async () => {
    const filters = encodeURIComponent(
      JSON.stringify({ when: { from: "2026-03-07", to: "2026-03-09" } }),
    );
    const daily = (await read(admin, "daily", `&zone=America/Boise&filters=${filters}`)).body.inputs
      .rows as Any;
    expect(daily.rows.map((row: Any) => [row.at, row.runs_started])).toEqual([
      ["2026-03-07T07:00:00.000Z", 0],
      ["2026-03-08T07:00:00.000Z", 7],
      ["2026-03-09T06:00:00.000Z", 0],
    ]);
    const on = async (day: string) => {
      const range = encodeURIComponent(JSON.stringify({ when: { from: day, to: day } }));
      const read_ = await read(admin, "runs", `&zone=America/Boise&filters=${range}`);
      return (read_.body.inputs.value as Any).rows;
    };
    expect(await on("2026-03-08")).toEqual([{ runs_started: 7 }]);
    expect(await on("2026-03-09")).not.toEqual([{ runs_started: 7 }]);
  });

  test("the whole tenant's, broken down by workspace", async () => {
    const summary = (await read(admin, "by_workspace")).body.inputs.rows as Any;
    expect(summary.breakdowns).toEqual(["at", "workspace"]);
    const by = Object.fromEntries(
      summary.rows
        .filter((row: Any) => row.runs_started > 0)
        .map((row: Any) => [row.workspace, row.runs_started]),
    );
    expect(by).toEqual({ main: 4, other: 10 });
  });

  test("a member without figures:read is refused, and says what is missing", async () => {
    const refused = await read(viewer, "runs");
    expect(refused.status, JSON.stringify(refused.body)).toBe(403);
    expect(JSON.stringify(refused.body)).toMatch(/figures:read/);
  });
});
