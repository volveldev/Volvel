// @vitest-environment happy-dom
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  EMPTY_WORDS,
  type FiguresAnswer,
  figuresWidgets,
  specsFor,
  summaryOf,
} from "./screens/Figures.tsx";
import { InstanceHealth } from "./screens/InstanceHealth.tsx";
import { TenantOverview } from "./screens/TenantOverview.tsx";
import { show } from "./testing.tsx";

let answers: Record<string, (url: URL) => [number, unknown]>;
let asked: URL[];

const answer = (url: URL): FiguresAnswer => {
  const every = (url.searchParams.get("every") ?? "hour") as FiguresAnswer["every"];
  const by = url.searchParams.get("by");
  const values: Record<string, number | null> = {
    "runs.ended": 10,
    "runs.failed_share": 0.2,
    "queue_wait.avg_ms": 1500,
    "queue_wait.ms.max": 9000,
    "wait.count": 3,
    "refused.count": 1,
    "requests.count": 40,
  };
  return {
    from: url.searchParams.get("from") ?? "",
    to: url.searchParams.get("to") ?? "",
    every,
    items: [
      {
        at: url.searchParams.get("from") ?? "",
        ...(by === "tenant" ? { tenant: { id: "t1", slug: "acme", name: "Acme" } } : {}),
        values,
      },
    ],
  };
};

beforeEach(() => {
  asked = [];
  answers = {
    "/api/v1/instance/figures": (url) => [200, answer(url)],
    "/api/v1/instance/health": () => [404, { title: "Not found" }],
    "/api/v1/instance/master-key": () => [
      200,
      {
        masterKey: "aaaa",
        secondaryKey: null,
        current: {},
        secondary: {},
        unopened: [],
        secondaryRemovable: false,
      },
    ],
    "/api/v1/instance/settings": () => [404, { title: "Not found" }],
    "/api/v1/instance": () => [200, { coreVersion: "1", migrationLevel: 1 }],
    "/api/v1/readyz": () => [
      200,
      { status: "ready", checks: { database: { ok: true }, objectStore: { ok: true } } },
    ],
  };
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: true,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  vi.stubGlobal("fetch", async (address: string) => {
    const url = new URL(String(address), "http://x");
    if (url.pathname.endsWith("/figures")) asked.push(url);
    const [status, body] = (answers[url.pathname]?.(url) ?? [200, { items: [] }]) as [
      number,
      unknown,
    ];
    return new Response(JSON.stringify(body), { status });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test("an answer is mapped to what the widgets read, with units in the labels", () => {
  const summary = summaryOf(
    {
      from: "2026-11-27T00:00:00.000Z",
      to: "2026-11-27T03:00:00.000Z",
      every: "hour",
      items: [{ at: "2026-11-27T01:00:00.000Z", values: { "queue_wait.avg_ms": 2000 } }],
    },
    ["queue_wait.avg_ms"],
  );
  expect(summary.shape).toBe("summary");
  expect(summary.breakdowns).toEqual(["at"]);
  expect(summary.columns.find((one) => one.name === "queue_wait_avg_ms")?.label).toBe(
    "Average wait (s)",
  );
  // Every hour of the span is there, a quiet one with nothing to average.
  expect(summary.rows).toHaveLength(3);
  expect(summary.rows[0]?.queue_wait_avg_ms).toBeNull();
});

test("the dashboard's widgets each have something to read", () => {
  const ids = figuresWidgets("tenant", "this instance").map((one) => one.id);
  expect(ids.sort()).toEqual(Object.keys(specsFor("tenant")).sort());
});

test("the instance's figures: the period is in the address, and every widget asks for it", async () => {
  show(<InstanceHealth />);
  expect(await screen.findByRole("region", { name: "Figures" })).toBeTruthy();
  await waitFor(() => expect(asked.length).toBeGreaterThan(1));
  // A day, by the hour; and the tenants side by side.
  expect(asked.some((url) => url.searchParams.get("every") === "hour")).toBe(true);
  expect(asked.some((url) => url.searchParams.get("by") === "tenant")).toBe(true);
  const span = (url: URL) =>
    Date.parse(url.searchParams.get("to") as string) -
    Date.parse(url.searchParams.get("from") as string);
  expect(span(asked[0] as URL)).toBe(86_400_000);

  asked.length = 0;
  fireEvent.click(screen.getByLabelText("30 days"));
  expect(location.search).toContain("figures=30d");
  await waitFor(() => expect(asked.length).toBeGreaterThan(1));
  expect(span(asked[0] as URL)).toBe(30 * 86_400_000);
  expect(asked.some((url) => url.searchParams.get("every") === "day")).toBe(true);
  // The tenants' table names each tenant, with its figures: not an empty cell where a number is.
  const acme = await screen.findByText("Acme");
  const row = acme.closest("tr") ?? acme.closest("[role=row]");
  expect(row, "Acme's row").toBeTruthy();
  const cells = (row as HTMLElement).textContent ?? "";
  expect(cells).toContain("10");
  expect(cells).toContain("20.0%");
  expect(cells).toContain("1.5");
});

test("a period read from the address is the one chosen after a reload", async () => {
  history.replaceState(history.state, "", "/?figures=7d");
  show(<InstanceHealth />);
  await waitFor(() => expect(asked.length).toBeGreaterThan(0));
  expect((screen.getByLabelText("7 days") as HTMLInputElement).checked).toBe(true);
  expect(
    Date.parse(asked[0]?.searchParams.get("to") as string) -
      Date.parse(asked[0]?.searchParams.get("from") as string),
  ).toBe(7 * 86_400_000);
});

test("nothing counted says so, in words, and says when figures are counted", async () => {
  answers["/api/v1/instance/figures"] = (url) => [200, { ...answer(url), items: [] }];
  show(<InstanceHealth />);
  expect(await screen.findByText(EMPTY_WORDS)).toBeTruthy();
});

test("a figures read that fails is an error with a way to ask again", async () => {
  answers["/api/v1/instance/figures"] = () => [500, { title: "Broken" }];
  show(<InstanceHealth />);
  expect(await screen.findByRole("button", { name: /Try again/ })).toBeTruthy();
});

test("a refused read says who to ask", async () => {
  answers["/api/v1/instance/figures"] = () => [403, { title: "Forbidden" }];
  show(<InstanceHealth />);
  expect(await screen.findByText(/Figures are not open to you here/)).toBeTruthy();
});

test("the status and what is wrong are shown when the instance says them", async () => {
  answers["/api/v1/instance/health"] = () => [
    200,
    { status: "failing", reasons: ["No worker has answered for 10 minutes."] },
  ];
  show(<InstanceHealth />);
  expect(await screen.findByText("Failing")).toBeTruthy();
  expect(screen.getByText("No worker has answered for 10 minutes.")).toBeTruthy();
});

const base = "/tenants/t1";
const tenantRoutes = (permissions: string[]) => {
  answers[`/api/v1${base}`] = () => [200, { name: "Acme", slug: "acme" }];
  answers["/api/v1/me"] = () => [
    200,
    { principal: { type: "member", id: "m1" }, tenants: [], instancePermissions: [] },
  ];
  answers[`/api/v1${base}/access/member/m1`] = () => [
    200,
    {
      permissions: permissions.map((permission) => ({ permission, sources: ["s"] })),
      sources: [{ id: "s", scope: { type: "tenant" } }],
    },
  ];
  answers[`/api/v1${base}/figures`] = (url) => [200, answer(url)];
  answers[`/api/v1${base}/health`] = () => [200, { status: "ok", reasons: [] }];
};

test("a tenant's overview shows the figures to a member who may read them", async () => {
  tenantRoutes(["figures:read"]);
  show(<TenantOverview base={base} tenantId="t1" />);
  expect(await screen.findByRole("region", { name: "Figures" })).toBeTruthy();
  expect(await screen.findByText("Healthy")).toBeTruthy();
  await waitFor(() =>
    expect(asked.some((url) => url.searchParams.get("by") === "workspace")).toBe(true),
  );
});

test("a member without figures:read is not shown the section, nor does it ask", async () => {
  tenantRoutes(["workspace:read", "tenant:read"]);
  show(<TenantOverview base={base} tenantId="t1" />);
  expect(await screen.findByRole("heading", { name: "Acme" })).toBeTruthy();
  await new Promise((done) => setTimeout(done, 50));
  expect(screen.queryByRole("region", { name: "Figures" })).toBeNull();
  expect(asked).toHaveLength(0);
});
