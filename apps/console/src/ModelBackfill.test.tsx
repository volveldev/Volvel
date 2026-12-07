// @vitest-environment happy-dom
import { cleanup, configure, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { BackfillButton, useModelBackfill, usePartitionRuns } from "./pipelines/ModelBackfill.tsx";
import { show } from "./testing.tsx";

configure({ asyncUtilTimeout: 15_000 });

const root = "/tenants/t1/workspaces/w1";
const api = `/api/v1${root}`;
const link = "/t/t1/workspaces/w1";

const GRAPH = {
  models: [
    {
      path: "sales/daily",
      folder: "sales",
      writeMode: "replace",
      inputs: [{ name: "orders", line: 1, column: 15, kind: "table" }],
    },
  ],
  edges: [],
  order: ["sales/daily"],
};

let wide = true;
let incremental = true;
let checks: unknown[] = [];

beforeEach(() => {
  wide = true;
  incremental = true;
  checks = [];
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: wide && query.includes("min-width"),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  vi.stubGlobal("fetch", async (address: string, init?: RequestInit) => {
    const [path] = address.split("?");
    if ((init?.method ?? "GET") !== "GET") {
      const asked = JSON.parse(init?.body as string);
      checks.push(asked);
      return new Response(
        JSON.stringify({
          plan: {
            range: { ...asked.range, slice: "day" },
            slices: 3,
            most: 366,
            modelRuns: 3,
            words: "Backfill the model `sales/daily`.",
            models: [{ path: "sales/daily", slices: 3, paused: false, last: null }],
          },
        }),
        { status: 200 },
      );
    }
    const body =
      path === `${api}/models/graph`
        ? GRAPH
        : path === `${api}/resources`
          ? {
              items: [
                {
                  path: "sales/daily",
                  ownership: "ui",
                  body: incremental ? { incremental: { by: "day" } } : {},
                },
              ],
            }
          : path === `${api}/models/status`
            ? { runsAtOnce: 4, pausedFolders: [], models: [] }
            : { items: [] };
    return new Response(JSON.stringify(body), { status: 200 });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test("the model editor's and a derived table's Backfill… open the graph's sheet over what is deployed (#530)", async () => {
  show(<BackfillButton root={root} link={link} path="sales/daily" />);
  fireEvent.click(await screen.findByRole("button", { name: "Backfill…" }));
  const sheet = await screen.findByRole("dialog", { name: "Backfill sales/daily" });
  await waitFor(() => expect(document.activeElement).toBe(within(sheet).getByLabelText("From")));
  // The same check as the graph's: what is deployed, never a draft.
  await waitFor(() => expect(checks).toHaveLength(1));
  expect(checks[0]).toMatchObject({ model: "sales/daily", check: true });
});

test("a model that does not read only new rows offers no backfill", async () => {
  incremental = false;
  const { container } = show(<BackfillButton root={root} link={link} path="sales/daily" />);
  await waitFor(() => expect(checks).toHaveLength(0));
  await new Promise((done) => setTimeout(done, 50));
  expect(screen.queryByRole("button", { name: "Backfill…" })).toBeNull();
  expect(container.textContent).toBe("");
});

test("on a phone it says where a backfill is started", async () => {
  wide = false;
  show(<BackfillButton root={root} link={link} path="sales/daily" />);
  expect(await screen.findByText("A backfill is started from a wider screen.")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Backfill…" })).toBeNull();
});

function FromGrid() {
  const backfill = useModelBackfill(root, link, "sales/daily");
  return (
    <>
      <button
        type="button"
        onClick={() => backfill.open({ from: "2026-02-01", to: "2026-02-03", downstream: true })}
      >
        Run these days
      </button>
      {backfill.sheet}
    </>
  );
}

test("the partition grid opens it on the days chosen, with what reads it when asked", async () => {
  show(<FromGrid />);
  await waitFor(() => expect(checks).toHaveLength(0));
  // The pipeline loads before the sheet can open on it.
  await new Promise((done) => setTimeout(done, 50));
  fireEvent.click(screen.getByRole("button", { name: "Run these days" }));
  const sheet = await screen.findByRole("dialog", { name: "Backfill sales/daily" });
  expect(within(sheet).getByLabelText("From")).toBeTruthy();
  await waitFor(() =>
    expect(checks.at(-1)).toMatchObject({
      range: { from: "2026-02-01", to: "2026-02-03" },
      downstream: true,
    }),
  );
});

function Grid() {
  const runs = usePartitionRuns(root, link, "sales/daily");
  const ask = (partitions: number) => ({
    model: "sales/daily",
    from: "2026-02-01",
    to: partitions === 1 ? "2026-02-01" : "2026-02-03",
    grain: "day" as const,
    partitions,
    words: partitions === 1 ? "1 February 2026" : "3 partitions, 1 to 3 February 2026",
    downstream: false,
  });
  return (
    <>
      <button type="button" onClick={() => runs.onRun(ask(3))}>
        Run these 3 partitions…
      </button>
      <button type="button" onClick={() => runs.onRun(ask(1))}>
        Run it…
      </button>
      {runs.sheets}
    </>
  );
}

test("a range of the grid's cells is a backfill in its sheet; one cell is run again with the grid's own", async () => {
  show(<Grid />);
  await new Promise((done) => setTimeout(done, 50));
  fireEvent.click(screen.getByRole("button", { name: "Run these 3 partitions…" }));
  expect(await screen.findByRole("dialog", { name: "Backfill sales/daily" })).toBeTruthy();
  await waitFor(() =>
    expect(checks.at(-1)).toMatchObject({ range: { from: "2026-02-01", to: "2026-02-03" } }),
  );
  cleanup();
  show(<Grid />);
  fireEvent.click(screen.getByRole("button", { name: "Run it…" }));
  expect(await screen.findByRole("dialog", { name: "Run these partitions" })).toBeTruthy();
});
