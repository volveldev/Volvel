// @vitest-environment happy-dom
import { cleanup, configure, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { NO_RUNNER, PipelineGraph } from "./pipelines/PipelineGraph.tsx";
import { show } from "./testing.tsx";

configure({ asyncUtilTimeout: 15_000 });

const root = "/tenants/t1/workspaces/w1";
const api = `/api/v1${root}`;
const link = "/t/t1/workspaces/w1";

const read = (name: string, kind = "table") => ({ name, line: 1, column: 15, kind });

const DEPLOYED = {
  models: [
    { path: "sales/daily", folder: "sales", writeMode: "replace", inputs: [read("orders")] },
    {
      path: "sales/weekly",
      folder: "sales",
      writeMode: "merge",
      inputs: [read("sales/daily", "model")],
    },
  ],
  edges: [{ from: "sales/daily", to: "sales/weekly" }],
  order: ["sales/daily", "sales/weekly"],
};

const DRAFTED = {
  models: [
    { ...DEPLOYED.models[0], draft: false },
    { ...DEPLOYED.models[1], draft: false },
    {
      path: "sales/monthly",
      folder: "sales",
      writeMode: "replace",
      inputs: [read("sales/daily", "model")],
      draft: true,
    },
  ],
  edges: [
    { from: "sales/daily", to: "sales/weekly", draft: false },
    { from: "sales/daily", to: "sales/monthly", draft: true },
  ],
  order: ["sales/daily", "sales/weekly", "sales/monthly"],
};

/** Whether the window is a tablet's or wider: running is offered from there up. */
let wide = false;

beforeEach(() => {
  history.replaceState(null, "", "/");
  wide = false;
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: wide && query.includes("min-width"),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  vi.stubGlobal("fetch", async (address: string) => {
    const [path, query] = address.split("?");
    const body =
      path === `${api}/models/graph`
        ? query?.includes("drafts")
          ? DRAFTED
          : DEPLOYED
        : path === `${api}/tables`
          ? { items: [{ name: "orders", managedIn: "ui", rowCount: 1204, status: "active" }] }
          : path === `${api}/resources`
            ? {
                items: [
                  {
                    path: "sales/daily",
                    ownership: "code",
                    body: {
                      triggers: [{ type: "inputs" }],
                      tests: [{ type: "not_null", column: "day" }],
                    },
                  },
                ],
              }
            : path === `${api}/drafts/sales/monthly`
              ? { body: { triggers: [{ type: "schedule", cron: "0 6 * * *" }] } }
              : { items: [] };
    return new Response(JSON.stringify(body), { status: 200 });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test("on a phone, the graph is its list in run order, each model with its status, and no way to run", async () => {
  show(<PipelineGraph root={root} link={link} editable />);
  const list = await screen.findByLabelText("Models in run order");
  const rows = within(list).getAllByRole("row").slice(1);
  expect(rows.map((row) => row.textContent)).toEqual([
    expect.stringContaining("sales/daily"),
    expect.stringContaining("sales/weekly"),
  ]);
  // Until the runner records a run (#401), no model has been built.
  expect(within(list).getAllByText("Never built")).toHaveLength(2);
  fireEvent.click(within(list).getAllByText("sales/daily")[0] as HTMLElement);
  const drawer = await screen.findByRole("dialog");
  expect(within(drawer).getByText("In the repository")).toBeTruthy();
  expect(within(drawer).getByText("When its inputs change")).toBeTruthy();
  expect(within(drawer).getByRole("button", { name: /Open editor/ })).toBeTruthy();
  expect(within(drawer).queryByRole("button", { name: /^Run/ })).toBeNull();
});

test("with drafts, a model only a draft makes is marked, with what starts it as drafted", async () => {
  history.replaceState(null, "", "/?show=drafts");
  show(<PipelineGraph root={root} link={link} editable />);
  const list = await screen.findByLabelText("Models in run order");
  await waitFor(() => expect(within(list).getAllByRole("row")).toHaveLength(4));
  const monthly = within(list).getAllByRole("row")[3] as HTMLElement;
  expect(monthly.textContent).toContain("sales/monthly");
  expect(monthly.textContent).toContain("Draft, never deployed");
});

test("from a tablet up, running a model shows what it changes first, and says why it cannot run yet", async () => {
  wide = true;
  history.replaceState(null, "", "/?view=list&model=sales/daily");
  show(<PipelineGraph root={root} link={link} editable />);
  // Wide enough, the drawer is docked beside the list.
  const drawer = await screen.findByRole("complementary", { name: "The model chosen" });
  fireEvent.click(await within(drawer).findByRole("button", { name: "Run with what reads it…" }));
  const sheet = await screen.findByRole("dialog", { name: "Run with what reads it" });
  const impact = within(sheet).getByRole("region", { name: "What this changes" });
  expect(impact.textContent).toContain("This run and the models after it change 2 tables");
  expect(within(sheet).getAllByText(NO_RUNNER).length).toBeGreaterThan(0);
  expect(
    (within(sheet).getByRole("button", { name: /Run 2 models/ }) as HTMLButtonElement).disabled,
  ).toBe(true);
});

test("a workspace with no models says what a model is and where it is written", async () => {
  vi.stubGlobal(
    "fetch",
    async () =>
      new Response(JSON.stringify({ models: [], edges: [], order: [], items: [] }), {
        status: 200,
      }),
  );
  show(<PipelineGraph root={root} link={link} editable={false} />);
  expect(await screen.findByText("No models yet")).toBeTruthy();
  expect(screen.queryByRole("radiogroup", { name: "What the graph shows" })).toBeNull();
});
