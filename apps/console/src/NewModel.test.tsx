// @vitest-environment happy-dom
import {
  act,
  cleanup,
  configure,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { NewModelHost, SaveAsModelDialog } from "./pipelines/NewModel.tsx";
import { closeNewModel, openNewModel } from "./pipelines/newModel.ts";
import { useNavigationGuard } from "./router.tsx";
import { show } from "./testing.tsx";

configure({ asyncUtilTimeout: 5_000 });

const root = "/tenants/t1/workspaces/w1";
const api = `/api/v1${root}`;
const link = "/t/t1/workspaces/w1";

// biome-ignore lint/suspicious/noExplicitAny: a request body, read by key
type Call = { method: string; url: string; body: any };
let calls: Call[];
let allowed: string[] | undefined;
let bindings: Record<string, unknown>[];
let reads: Record<string, unknown>;
let checkInputs: { name: string; kind: string; line: number; column: number }[];
let refuse: { status: number; body: Record<string, unknown> } | undefined;

const column = (name: string, type = "text", nullable = false) => ({
  name,
  sourceType: type,
  type,
  zone: false,
  nullable,
});

beforeEach(() => {
  calls = [];
  allowed = undefined;
  refuse = undefined;
  checkInputs = [];
  bindings = [
    { path: "erp", description: "", defined: true, bound: false, declaredConnector: "mysql" },
    {
      path: "old-records",
      description: "",
      defined: true,
      bound: true,
      connector: "postgres",
      readBy: { pool: null, by: "default" },
    },
  ];
  reads = {
    bound: true,
    pool: null,
    schema: "public",
    describedAt: new Date().toISOString(),
    gone: [],
    reading: null,
    items: [
      {
        name: "visit",
        key: "visit_no",
        describedAt: new Date().toISOString(),
        columns: [column("visit_no", "integer"), column("updated_at", "timestamp")],
        rows: { estimate: 3207, exact: false },
        changes: { column: "updated_at", type: "timestamptz" },
        suggestion: {
          copy: "changed",
          by: "updated_at",
          key: ["visit_no"],
          reason:
            "Rows whose updated_at is newer than the last copy, matched on visit_no. The first run copies everything.",
        },
      },
      {
        name: "client",
        key: "client_no",
        describedAt: new Date().toISOString(),
        columns: [column("client_no", "integer"), column("name")],
        rows: { estimate: 1120, exact: false },
        changes: null,
        suggestion: {
          copy: "whole",
          reason: "No column says when a row changed, so each run copies the whole table.",
        },
      },
      {
        name: "pet",
        key: null,
        describedAt: new Date().toISOString(),
        columns: [column("name")],
        rows: null,
        changes: null,
        suggestion: { copy: "whole", reason: "No key." },
      },
    ],
  };
  history.replaceState(null, "", "/");
  vi.stubGlobal("fetch", async (address: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    const body = init.body ? JSON.parse(init.body as string) : undefined;
    const path = address.split("?")[0] as string;
    calls.push({ method, url: path, body });
    const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
    if (path.endsWith("/allowed")) return json(allowed ? { allowed } : {});
    if (path === `${api}/models/graph`) {
      return json({
        models: [
          {
            path: "vetbase/visits",
            folder: "vetbase",
            inputs: [],
            source: { path: "old-records", table: "visit" },
          },
          { path: "vetbase/daily_visits", folder: "vetbase", inputs: [] },
          { path: "revenue/daily", folder: "revenue", inputs: [] },
        ],
        pipelines: [{ path: "lab", description: null, file: true, keptIn: "console", draft: true }],
      });
    }
    if (path === `${api}/data-source-bindings`) return json({ items: bindings });
    if (path === `${api}/data-source-reads/old-records`) return json(reads);
    if (path === `${api}/models/check`)
      return json({ problems: [], inputs: checkInputs, columns: null, preview: {} });
    if (path.startsWith(`${api}/drafts/`) && method === "PUT") {
      if (refuse) return json(refuse.body, refuse.status);
      return json({ revision: 1, body: body?.body });
    }
    return json({ items: [] });
  });
});
afterEach(() => {
  act(() => closeNewModel());
  cleanup();
  vi.unstubAllGlobals();
});

const puts = () => calls.filter((call) => call.method === "PUT");
const opened = async (start: Parameters<typeof openNewModel>[0]) => {
  show(<NewModelHost root={root} link={link} editable />);
  act(() => openNewModel(start));
  return screen.findByRole("dialog");
};

test("a SQL model from a pipeline's + Model is named under it and made as replace, with no reads", async () => {
  const dialog = await opened({ pipeline: "vetbase" });
  expect(within(dialog).getByRole("heading", { name: "New model in vetbase" })).toBeTruthy();
  const cards = within(dialog).getAllByRole("radio");
  expect(cards.map((one) => one.textContent)).toEqual([
    "SQLA SELECT over this workspace's tables.",
    "CodeTypeScript that yields rows.",
    "Copy a tableFrom a data source, so SQL can join it.",
  ]);
  // Focus starts on the chosen card.
  await waitFor(() => expect(document.activeElement?.getAttribute("data-kind")).toBe("sql"));
  expect(within(dialog).getByText("vetbase/")).toBeTruthy();
  fireEvent.change(within(dialog).getByLabelText("Name"), {
    target: { value: "weekly_visits" },
  });
  expect(dialog.textContent).toContain("Builds the table vetbase/weekly_visits.");
  // The words of the dialog have no folder, no Reads and no Write mode (F1, F7).
  expect(dialog.textContent).not.toMatch(/folder|Reads|Write mode/);
  fireEvent.click(within(dialog).getByRole("button", { name: "Create draft and open" }));
  await waitFor(() => expect(puts()).toHaveLength(1));
  expect(puts()[0]?.url).toBe(`${api}/drafts/vetbase/weekly_visits`);
  expect(puts()[0]?.body.create).toBe(true);
  expect(puts()[0]?.body.body).toEqual({ sql: "select * from " });
  await waitFor(() =>
    expect(location.pathname).toBe(`${link}/pipelines/edit/vetbase/weekly_visits`),
  );
});

test("a taken name is refused on the field, with the name to try", async () => {
  const dialog = await opened({ pipeline: "vetbase" });
  fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "visits" } });
  expect(await within(dialog).findByText("vetbase/visits is taken. Try visits_2.")).toBeTruthy();
  fireEvent.click(within(dialog).getByRole("button", { name: "Create draft and open" }));
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(puts()).toHaveLength(0);
});

test("from the top, the pipeline must be picked: a pipeline, the top level, or a new one", async () => {
  const dialog = await opened({});
  expect(within(dialog).getByRole("heading", { name: "New model" })).toBeTruthy();
  fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "totals" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Create draft and open" }));
  expect(await within(dialog).findByText("Select a pipeline, or Not in a pipeline.")).toBeTruthy();
  expect(puts()).toHaveLength(0);
  fireEvent.click(within(dialog).getByRole("button", { name: "Select a pipeline" }));
  const menu = await screen.findByRole("menu");
  expect(
    within(menu)
      .getAllByRole("menuitem")
      .map((one) => one.textContent),
  ).toEqual(["lab", "revenue", "vetbase", "Not in a pipeline", "New pipeline…"]);
  fireEvent.click(within(menu).getByRole("menuitem", { name: "New pipeline…" }));
  fireEvent.change(await within(dialog).findByLabelText("New pipeline"), {
    target: { value: "lab" },
  });
  expect(
    within(dialog).getByText("There is a pipeline lab already. Choose it instead."),
  ).toBeTruthy();
  fireEvent.change(within(dialog).getByLabelText("New pipeline"), { target: { value: "sales" } });
  expect(within(dialog).getByRole("heading", { name: "New model in sales" })).toBeTruthy();
  fireEvent.click(within(dialog).getByRole("button", { name: "Create draft and open" }));
  await waitFor(() => expect(puts()).toHaveLength(1));
  expect(puts()[0]?.url).toBe(`${api}/drafts/sales/totals`);
});

test("the top level is offered, and a model there has no pipeline in its path (#687 item 9)", async () => {
  const dialog = await opened({ pipeline: "" });
  expect(within(dialog).getByText("Not in a pipeline")).toBeTruthy();
  fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "totals" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Create draft and open" }));
  await waitFor(() => expect(puts()).toHaveLength(1));
  expect(puts()[0]?.url).toBe(`${api}/drafts/totals`);
});

test("Code makes TypeScript that declares its output and yields a row; without code:write it is grayed, with why", async () => {
  const dialog = await opened({ pipeline: "vetbase" });
  const sql = within(dialog).getByRole("radio", { name: /^SQL/ });
  // The arrow keys move between the cards, and Enter chooses one and goes on to the name.
  fireEvent.keyDown(sql, { key: "ArrowRight" });
  const code = within(dialog).getByRole("radio", { name: /^Code/ });
  expect(code.getAttribute("aria-checked")).toBe("true");
  expect(document.activeElement).toBe(code);
  fireEvent.keyDown(code, { key: "Enter" });
  await waitFor(() => expect(document.activeElement).toBe(within(dialog).getByLabelText("Name")));
  fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "feed" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Create draft and open" }));
  await waitFor(() => expect(puts()).toHaveLength(1));
  const body = puts()[0]?.body.body;
  expect(body).toMatchObject({ language: "typescript" });
  expect(body.reads).toBeUndefined();
  expect(body.source.code).toContain("export default async function* (ctx: ScriptContext)");
  cleanup();
  act(() => closeNewModel());

  allowed = ["resource:write"];
  const refused = await opened({ pipeline: "vetbase" });
  const grayed = await within(refused).findByRole("radio", { name: /^Code/ });
  await waitFor(() => expect((grayed as HTMLButtonElement).disabled).toBe(true));
  expect(grayed.textContent).toContain("code:write");
});

test("Copy a table lists the source's tables by name with their rows, and preselects the copy mode with its reason", async () => {
  const dialog = await opened({ pipeline: "vetbase", kind: "copy" });
  const tables = await within(dialog).findByRole("radiogroup", { name: "Tables of old-records" });
  // The source used last in this pipeline, said with what it is and who reads it.
  expect(dialog.textContent).toContain("old-records· PostgreSQL, read by the tenant's worker");
  const rows = within(tables).getAllByRole("radio");
  expect(rows.map((one) => one.getAttribute("data-table"))).toEqual(["client", "pet", "visit"]);
  expect(rows[2]?.textContent).toContain("About 3,207 rows");
  expect(rows[2]?.textContent).toContain("key visit_no · has updated_at");
  expect(rows[1]?.textContent).toContain("Rows not counted yet");

  fireEvent.click(rows[2] as HTMLElement);
  expect((within(dialog).getByLabelText("Name") as HTMLInputElement).value).toBe("visit");
  expect((within(dialog).getByLabelText("Only changed rows") as HTMLInputElement).checked).toBe(
    true,
  );
  expect(dialog.textContent).toContain("Rows whose updated_at is newer than the last copy");
  expect(dialog.textContent).toContain("Writes extract · writeMode · mergeKey · incremental");

  fireEvent.click(rows[0] as HTMLElement);
  expect((within(dialog).getByLabelText("The whole table") as HTMLInputElement).checked).toBe(true);
  // Only changed rows cannot be chosen for a table with no change column, and says why (F12).
  expect((within(dialog).getByLabelText("Only changed rows") as HTMLInputElement).disabled).toBe(
    true,
  );
  expect(dialog.textContent).toContain("No column says when a row changed");
  expect(dialog.textContent).toContain("Writes extract · writeMode");
  expect((within(dialog).getByLabelText("Name") as HTMLInputElement).value).toBe("client");

  fireEvent.click(rows[2] as HTMLElement);
  // The name follows the table until one is typed.
  expect((within(dialog).getByLabelText("Name") as HTMLInputElement).value).toBe("visit");
  fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "visit_copy" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Create draft and open" }));
  await waitFor(() => expect(puts()).toHaveLength(1));
  expect(puts()[0]?.body.body).toEqual({
    extract: { source: "old-records", table: "visit", rename: { updated_at: "changed_at" } },
    writeMode: "merge",
    mergeKey: ["visit_no"],
    incremental: { by: "changed_at" },
  });
});

test("Copy a table with no source set up says so in one line, with the way to set one up", async () => {
  bindings = [{ path: "erp", description: "", defined: true, bound: false }];
  const dialog = await opened({ pipeline: "vetbase", kind: "copy" });
  expect(
    await within(dialog).findByText(/No data source is set up in this workspace/),
  ).toBeTruthy();
  expect(within(dialog).getByRole("link", { name: "Set one up on Data sources" })).toBeTruthy();
});

test("a source never read offers Read the tables", async () => {
  reads = { ...reads, items: [], describedAt: null };
  const dialog = await opened({ pipeline: "vetbase", kind: "copy" });
  expect(
    await within(dialog).findByText("No worker has read the tables of old-records yet."),
  ).toBeTruthy();
  expect(within(dialog).getByRole("button", { name: /Read the tables/ })).toBeTruthy();
});

test("a failed create says why, on the name when the path is taken", async () => {
  refuse = {
    status: 409,
    body: { title: "Taken", status: 409, code: "path_taken", detail: "taken" },
  };
  const dialog = await opened({ pipeline: "vetbase" });
  fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "fresh" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Create draft and open" }));
  const said = await within(dialog).findByText(/Something already exists at this path/);
  expect(said.closest("div")?.querySelector("input")?.name ?? said.id).toBeTruthy();
  expect(screen.getByRole("dialog")).toBeTruthy();
});

test("Save as a model guesses the pipeline from what the SQL reads, names what it runs after, and keeps the query", async () => {
  checkInputs = [{ name: "vetbase/daily_visits", kind: "model", line: 2, column: 8 }];
  const sql = 'select clinic, sum(visits) as visits\n  from "vetbase/daily_visits"\n  group by 1';
  let closed = false;
  show(
    <SaveAsModelDialog
      open
      root={root}
      link={link}
      sql={sql}
      query="reports/weekly-visits"
      onClose={() => {
        closed = true;
      }}
    />,
  );
  const dialog = await screen.findByRole("dialog", { name: "Save as a model" });
  const pipeline = within(dialog).getByLabelText("Pipeline") as HTMLSelectElement;
  await waitFor(() => expect(pipeline.value).toBe("vetbase"));
  expect(pipeline.selectedOptions[0]?.textContent).toBe(
    "vetbase · where the table it reads is built",
  );
  expect(dialog.textContent).toContain('from "vetbase/daily_visits"');
  fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "weekly_visits" } });
  expect(dialog.textContent).toContain(
    "The query stays as it is. The model is a copy of its SQL that builds vetbase/weekly_visits and runs after vetbase/daily_visits.",
  );
  fireEvent.click(within(dialog).getByRole("button", { name: "Create draft and open" }));
  await waitFor(() => expect(puts()).toHaveLength(1));
  expect(puts()[0]?.url).toBe(`${api}/drafts/vetbase/weekly_visits`);
  expect(puts()[0]?.body.body).toEqual({ sql });
  // Nothing is written to the query.
  expect(calls.some((call) => call.method !== "GET" && call.url.includes("/queries"))).toBe(false);
  await waitFor(() => expect(closed).toBe(true));
});

test("Save as a model of a query that reads no model's table must be given a pipeline", async () => {
  checkInputs = [{ name: "clinics", kind: "table", line: 1, column: 15 }];
  show(
    <SaveAsModelDialog
      open
      root={root}
      link={link}
      sql="select * from clinics"
      query={undefined}
      onClose={() => {}}
    />,
  );
  const dialog = await screen.findByRole("dialog", { name: "Save as a model" });
  fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "clinic_list" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Create draft and open" }));
  expect(await within(dialog).findByText("Select a pipeline, or Not in a pipeline.")).toBeTruthy();
  expect(puts()).toHaveLength(0);
});

test("Save as a model opens the model of a query never saved at once, and asks about the changes of a saved one", async () => {
  // The Queries screen with SQL typed that is not saved.
  const Typed = ({ query }: { query: string | undefined }) => {
    useNavigationGuard(true, "Not saved.");
    return (
      <SaveAsModelDialog
        open
        root={root}
        link={link}
        sql="select * from clinics"
        query={query}
        onClose={() => {}}
      />
    );
  };
  checkInputs = [{ name: "clinics", kind: "table", line: 1, column: 15 }];
  for (const query of [undefined, "reports/clinics"]) {
    history.replaceState(null, "", "/queries");
    show(<Typed query={query} />);
    const dialog = await screen.findByRole("dialog", { name: "Save as a model" });
    const name = query ? "saved_one" : "new_one";
    fireEvent.change(within(dialog).getByLabelText("Pipeline"), { target: { value: "~" } });
    fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: name } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Create draft and open" }));
    if (query) {
      const question = await screen.findByRole("dialog", { name: "Leave without saving?" });
      expect(location.pathname).toBe("/queries");
      fireEvent.click(within(question).getByRole("button", { name: "Leave" }));
    }
    await waitFor(() => expect(location.pathname).toBe(`${link}/pipelines/edit/${name}`));
    cleanup();
  }
});
