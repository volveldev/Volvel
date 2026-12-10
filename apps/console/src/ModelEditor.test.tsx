// @vitest-environment happy-dom
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { applyInEditor, type DraftProposal, openEditorFor } from "./kit/proposals.tsx";
import { forgetPreferences } from "./prefs.ts";
import { ModelEditor } from "./screens/ModelEditor.tsx";
import { answer, show } from "./testing.tsx";

const root = "/tenants/t1/workspaces/w1";
const api = `/api/v1${root}`;
const link = "/t/t1/workspaces/w1";

// biome-ignore lint/suspicious/noExplicitAny: a request body, read by key
type Call = { method: string; url: string; body: { [key: string]: any } | undefined };
let calls: Call[];
let maySql: boolean;
let resource: Record<string, unknown> | undefined;
let draft: Record<string, unknown> | undefined;
let check: Record<string, unknown>;
let previewAnswer: Record<string, unknown>;
let sourceRead: Record<string, unknown>;
let extractPreview: Record<string, unknown>;

const baseCheck = () => ({
  problems: [],
  inputs: [],
  columns: ["day", "total"],
  preview: { timeoutSeconds: 10, mostRows: 1000 },
});

beforeEach(() => {
  calls = [];
  maySql = true;
  resource = {
    kind: "model",
    key: "k1",
    path: "sales/daily",
    title: null,
    ownership: "ui",
    body: { sql: "select day, total from orders" },
  };
  draft = undefined;
  check = baseCheck();
  previewAnswer = {
    columns: [
      { name: "day", type: "text" },
      { name: "total", type: "number" },
    ],
    rows: [
      ["mon", 1],
      ["tue", 2],
      ["wed", 3],
    ],
    truncated: false,
    tables: ["orders"],
    tookMs: 12,
    timeoutSeconds: 10,
    keyRepeats: null,
  };
  sourceRead = {
    bound: true,
    pool: null,
    schema: "public",
    describedAt: new Date().toISOString(),
    items: [
      {
        name: "visit",
        key: "id",
        describedAt: new Date().toISOString(),
        columns: [
          { name: "id", sourceType: "int4", type: "integer", zone: false, nullable: false },
          { name: "pet", sourceType: "text", type: "text", zone: false, nullable: true },
          {
            name: "seen_at",
            sourceType: "timestamp",
            type: "timestamp",
            zone: true,
            nullable: true,
          },
          { name: "photo", sourceType: "bytea", type: null, zone: false, nullable: true },
        ],
      },
    ],
    gone: [],
    reading: null,
  };
  extractPreview = {
    status: "succeeded",
    columns: [
      { name: "visit_id", source: "id", type: "integer" },
      { name: "pet", source: "pet", type: "text" },
    ],
    rows: [["1", "Biscuit"]],
    error: null,
    noWorker: false,
    readAt: new Date().toISOString(),
  };
  history.replaceState(null, "", "/");
  // Wide, as at 1440: the rail is a column of its own, and the header has every button (#679).
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: /min-width/.test(query),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  vi.stubGlobal("fetch", async (address: string, init: RequestInit = {}) => {
    if (address.includes("/presence/"))
      return Response.json({ people: [], heartbeatMs: 10_000, expiryMs: 30_000 });
    const method = init.method ?? "GET";
    const body = init.body ? JSON.parse(init.body as string) : undefined;
    const path = address.split("?")[0] as string;
    calls.push({ method, url: path, body });
    const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
    const none = () => json({ title: "Not Found", status: 404, detail: "none" }, 404);
    if (path === `${api}/queries/schema`) {
      return json({
        tables: [
          {
            name: "orders",
            inSql: true,
            display: null,
            columns: [
              { name: "id", type: "uuid", references: null },
              { name: "created_at", type: "timestamp", references: null },
              { name: "updated_at", type: "timestamp", references: null },
              { name: "day", type: "text", references: null },
              { name: "total", type: "number", references: null },
            ],
          },
        ],
        functions: [],
        maySql,
        maySave: true,
      });
    }
    if (path === `${api}/models/graph`) {
      return json({
        models: [{ path: "sales/daily", folder: "sales", writeMode: "replace", inputs: [] }],
        edges: [],
        order: [],
      });
    }
    if (path === `${api}/data-source-bindings`) {
      return json({
        items: [
          { path: "old-records", description: "", defined: true, bound: true, health: null },
          { path: "erp", description: "", defined: true, bound: false, health: null },
        ],
      });
    }
    if (path === `${api}/data-source-reads/old-records`) return json(sourceRead);
    if (path === `${api}/extract-previews` && method === "POST")
      return json({ taskId: "task1" }, 202);
    if (path === `${api}/extract-previews/task1`) return json(extractPreview);
    if (path === `${api}/models/check`) return json(check);
    if (path === `${api}/models/preview`) return json(previewAnswer);
    if (path === `${api}/references`) return json({ items: [] });
    if (path === `${api}/models/status`)
      return json({ runsAtOnce: 4, pausedFolders: [], models: [] });
    if (path === `${api}/alert-settings`) return json({ default: {} });
    if (path === `${api}/models/next-runs`) return json({ nextRuns: [] });
    if (path.startsWith(`${api}/drafts/`)) {
      if (method === "PUT") return json({ revision: 5, body: body?.body });
      return draft ? json(draft) : none();
    }
    if (path.startsWith(`${api}/resources/`)) return resource ? json(resource) : none();
    return json({ items: [] });
  });
});
afterEach(() => {
  cleanup();
  // The first preview of a model asks; each test starts as someone who has not previewed it.
  forgetPreferences();
  vi.unstubAllGlobals();
});

const puts = () => calls.filter((call) => call.method === "PUT");
/** A change is saved on its own, a moment after the last (#679): no Save to press. */
const saved = (n: number) => waitFor(() => expect(puts()).toHaveLength(n), { timeout: 4000 });
/**
 * Opens a part of the rail's settings (#679): "when it runs" in its sheet, "how it updates" in its
 * popover, titled "How each run updates its table" (#680).
 */
const change = async (part: string) => {
  fireEvent.click(await screen.findByRole("button", { name: `Change ${part}` }));
  return screen.findByRole("dialog", {
    name: part === "how it updates" ? /how each run updates its table/i : new RegExp(part, "i"),
  });
};
const open = (path: string | null = "sales/daily", editable = true) =>
  show(<ModelEditor root={root} link={link} path={path ?? undefined} editable={editable} />);

test("a deployed model shows its path, the check's answer and a chip for each table it reads", async () => {
  check = {
    ...baseCheck(),
    inputs: [
      { name: "orders", line: 1, column: 25, kind: "table" },
      { name: "ordrs", line: 2, column: 1, kind: "unknown" },
    ],
  };
  open();
  expect(await screen.findByRole("heading", { name: "sales/daily" })).toBeTruthy();
  expect(await screen.findByText("Checks pass")).toBeTruthy();
  const reads = await screen.findByRole("list", { name: "Tables it reads" });
  const chip = within(reads).getByText("orders").closest("a");
  expect(chip?.getAttribute("href")).toBe(`${link}/tables/orders`);
  const unknown = within(reads).getByRole("button", { name: /ordrs: not a table/ });
  expect(unknown.textContent).toContain("not found");
});

test("a change in a data source that breaks the model is said, with the way to the source's table (#597)", async () => {
  check = {
    ...baseCheck(),
    finding: {
      id: "f1",
      source: "old-records",
      table: "visit",
      extract: "vetbase/visits",
      is: "breaks",
      headline: "old-records changed on 7 December at 14:20 UTC, and it breaks vetbase/visits.",
      text: "A change in old-records breaks this model: `function sum(text) does not exist`",
    },
  };
  open();
  const said = await screen.findByText(/A change in old-records breaks this model:/);
  // Names in backticks are drawn as code, never as backticks.
  expect(said.textContent).toBe(
    "A change in old-records breaks this model: function sum(text) does not exist",
  );
  expect(said.querySelector("code")?.textContent).toBe("function sum(text) does not exist");
  const to = screen.getByRole("link", { name: "Open old-records.visit" });
  expect(to.getAttribute("href")).toBe(`${link}/sources/old-records?item=visit`);
});

test("an extract, which has no SQL, opens in the editor instead of failing (#527)", async () => {
  resource = {
    ...resource,
    path: "old_records_reader",
    body: {
      extract: { source: "old-records", table: "visit" },
      writeMode: "merge",
      mergeKey: ["visit_no"],
    },
  };
  open("old_records_reader");
  expect(await screen.findByRole("heading", { name: "old_records_reader" })).toBeTruthy();
  expect(screen.queryByText("This page could not be shown.")).toBeNull();
});

test("only a SQL model is offered partitions: an incremental extract has no Partitions field (decision 0021)", async () => {
  resource = {
    ...resource,
    path: "old/visits",
    body: {
      extract: { source: "old-records", table: "visit" },
      writeMode: "merge",
      mergeKey: ["id"],
      incremental: { by: "changed_at" },
    },
  };
  open("old/visits");
  const sheet = await change("how it updates");
  expect(
    ((await within(sheet).findByRole("radio", { name: /Update rows by key/ })) as HTMLInputElement)
      .checked,
  ).toBe(true);
  expect(within(sheet).queryByRole("group", { name: "Store by" })).toBeNull();
  cleanup();
  resource = {
    ...resource,
    path: "sales/daily",
    body: { sql: "select day from orders", incremental: { by: "day" } },
  };
  open();
  const popover = await change("how it updates");
  expect(
    (
      (await within(popover).findByRole("radio", {
        name: /Rewrite recent days/,
      })) as HTMLInputElement
    ).checked,
  ).toBe(true);
  expect(within(popover).getByRole("group", { name: "Store by" })).toBeTruthy();
});

test("an extract is edited as its source, its table and its columns, and previews through a worker (#527)", async () => {
  resource = {
    ...resource,
    path: "old/visits",
    body: {
      extract: { source: "old-records", table: "visit", rename: { id: "visit_id" } },
      writeMode: "merge",
      mergeKey: ["visit_id"],
      incremental: { by: "seen_at" },
    },
  };
  check = {
    ...baseCheck(),
    columns: ["visit_id", "pet", "seen_at"],
    extract: {
      describedAt: new Date().toISOString(),
      columns: [
        { name: "visit_id", source: "id", type: "integer", sourceType: "int4" },
        { name: "pet", source: "pet", type: "text", sourceType: "text" },
        { name: "seen_at", source: "seen_at", type: "timestamp", sourceType: "timestamp" },
      ],
      lines: ["`photo` is bytea, which a table's column cannot hold: it is left out."],
    },
  };
  open("old/visits");
  expect(await screen.findByRole("heading", { name: "old/visits" })).toBeTruthy();
  // No SQL: its source and table, from what a worker read.
  expect(screen.getByRole("radio", { name: "Extract" })).toBeTruthy();
  expect(((await screen.findByLabelText("Data source")) as HTMLSelectElement).value).toBe(
    "old-records",
  );
  const tables = await screen.findByRole("navigation", { name: "Tables of old-records" });
  expect(within(tables).getByRole("button", { name: /visit/ }).getAttribute("aria-current")).toBe(
    "true",
  );
  const columns = await screen.findByRole("region", { name: "Its columns from the source" });
  expect(
    (within(columns).getByLabelText("Name of id in the table") as HTMLInputElement).value,
  ).toBe("visit_id");
  expect(within(columns).getByText(/which a table cannot hold: left out/)).toBeTruthy();
  expect(within(columns).getByLabelText("Time zone of seen_at")).toBeTruthy();
  // The drawer reads the source's table, and says what it copies, and what deletes do.
  const reads = await screen.findByRole("list", { name: "Tables it reads" });
  expect(
    within(reads)
      .getByText(/old-records\.visit/)
      .closest("a")
      ?.getAttribute("href"),
  ).toBe(`${link}/sources/old-records?item=visit`);
  const sheet = await change("how it updates");
  expect(
    within(sheet).getByText(
      "A row deleted at the source is not seen by a copy of only new rows: it stays here until a full refresh reads the whole table.",
    ),
  ).toBeTruthy();
  fireEvent.click(within(sheet).getByRole("button", { name: "Done" }));
  // Unchecking a column lists those it still copies, and is saved on its own.
  fireEvent.click(within(columns).getByLabelText("pet"));
  await saved(1);
  expect(puts()[0]?.body?.body).toMatchObject({
    extract: {
      source: "old-records",
      table: "visit",
      columns: ["id", "seen_at"],
      rename: { id: "visit_id" },
    },
  });
  expect(puts()[0]?.body?.body?.sql).toBeUndefined();
  // The preview asks a worker, and shows what it read.
  fireEvent.click(screen.getByRole("button", { name: "Preview" }));
  const preview = await screen.findByRole("region", { name: "Preview" });
  expect(await within(preview).findByText("Biscuit")).toBeTruthy();
  expect(calls.find((call) => call.url === `${api}/extract-previews`)?.body).toEqual({
    extract: {
      source: "old-records",
      table: "visit",
      columns: ["id", "seen_at"],
      rename: { id: "visit_id" },
    },
  });
});

test("a MySQL datetime and a SQL Server datetime2 are offered a time zone, a MySQL timestamp is not (#602)", async () => {
  resource = {
    ...resource,
    path: "lab/results",
    body: { extract: { source: "old-records", table: "visit" }, writeMode: "replace" },
  };
  sourceRead = {
    ...sourceRead,
    items: [
      {
        name: "visit",
        key: "id",
        describedAt: new Date().toISOString(),
        columns: [
          { name: "id", sourceType: "int", type: "integer", zone: false, nullable: false },
          // MySQL's: a datetime has no zone; a timestamp is kept in UTC, and read as a moment.
          {
            name: "placed_at",
            sourceType: "datetime",
            type: "timestamp",
            zone: true,
            nullable: true,
          },
          {
            name: "stamped_at",
            sourceType: "timestamp",
            type: "timestamp",
            zone: false,
            nullable: true,
          },
          // SQL Server's.
          {
            name: "taken_at",
            sourceType: "datetime2(0)",
            type: "timestamp",
            zone: true,
            nullable: true,
          },
        ],
      },
    ],
  };
  open("lab/results");
  const columns = await screen.findByRole("region", { name: "Its columns from the source" });
  expect(within(columns).getByLabelText("Time zone of placed_at")).toBeTruthy();
  expect(within(columns).getByLabelText("Time zone of taken_at")).toBeTruthy();
  expect(within(columns).queryByLabelText("Time zone of stamped_at")).toBeNull();
  expect(within(columns).queryByLabelText("Time zone of id")).toBeNull();
});

test("an extract's preview with no worker says so, and links to the workers (#527)", async () => {
  resource = {
    ...resource,
    path: "old/visits",
    body: { extract: { source: "old-records", table: "visit" } },
  };
  extractPreview = {
    status: "failed",
    columns: [],
    rows: null,
    error:
      'No worker of the default pool answered in 30 seconds to read the data source "old-records". Start a worker for it, then try again.',
    noWorker: true,
    readAt: null,
  };
  open("old/visits");
  // Offered once the source's tables, as a worker read them, have come.
  await waitFor(() =>
    expect((screen.getByRole("button", { name: "Preview" }) as HTMLButtonElement).disabled).toBe(
      false,
    ),
  );
  fireEvent.click(screen.getByRole("button", { name: "Preview" }));
  const preview = await screen.findByRole("region", { name: "Preview" });
  // The waiting piece's words (#600): the server's, then what to do, with the pool on Workers.
  expect(
    await within(preview).findByText(/No worker of the default pool answered in 30 seconds/),
  ).toBeTruthy();
  expect(
    within(preview).getByRole("link", { name: "the default pool on Workers" }).getAttribute("href"),
  ).toBe("/t/t1/workers?pool=default");
  expect(within(preview).getByRole("button", { name: "Try again" })).toBeTruthy();
});

test("New model › Extract picks a bound source and a table, kept in the address, and makes an extract (#527)", async () => {
  history.replaceState(null, "", "/?language=extract");
  open(null);
  expect(await screen.findByRole("radio", { name: "Extract from a data source" })).toBeTruthy();
  const source = (await screen.findByLabelText("Data source")) as HTMLSelectElement;
  // A source declared and not set up says so.
  fireEvent.change(source, { target: { value: "erp" } });
  expect(
    await screen.findByText(/erp is not set up in this workspace, so a worker has nothing to read/),
  ).toBeTruthy();
  fireEvent.change(source, { target: { value: "old-records" } });
  expect(new URLSearchParams(location.search).get("source")).toBe("old-records");
  const tables = await screen.findByRole("navigation", { name: "Tables of old-records" });
  fireEvent.click(within(tables).getByRole("button", { name: /visit/ }));
  expect(new URLSearchParams(location.search).get("table")).toBe("visit");
  expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("visit");
  fireEvent.change(screen.getByLabelText("How it updates"), { target: { value: "merge" } });
  fireEvent.click(screen.getByRole("button", { name: "Make the model" }));
  await waitFor(() => expect(puts().length).toBe(1));
  expect(puts()[0]?.body?.body).toEqual({
    extract: { source: "old-records", table: "visit", rename: { id: "visit_id" } },
    writeMode: "merge",
    mergeKey: ["visit_id"],
  });
});

test("a problem that suggests a name offers it, and Use puts it in the SQL", async () => {
  resource = { ...resource, body: { sql: "select day from ordrs" } };
  check = {
    ...baseCheck(),
    problems: [
      {
        path: "sales/daily",
        message: "no table",
        field: "/body/sql",
        sentence: 'The table "ordrs" is not there. Did you mean "orders"?',
        line: 1,
        column: 17,
      },
    ],
  };
  open();
  const list = await screen.findByRole("region", { name: "Problems" });
  expect(within(list).getByText(/Did you mean "orders"\?/)).toBeTruthy();
  expect(await screen.findByText("1 problem")).toBeTruthy();
  fireEvent.click(within(list).getByRole("button", { name: "Use orders" }));
  const box = (await screen.findByLabelText("SQL of sales/daily")) as HTMLTextAreaElement;
  await waitFor(() => expect(box.value).toBe("select day from orders"));
});

test("a model owned in code is read-only: the thin bar says so, and nothing is saved", async () => {
  resource = { ...resource, ownership: "code" };
  open();
  expect(await screen.findByText(/^Read-only\. The repository owns this model/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Deploy draft" })).toBeNull();
  expect(
    ((await screen.findByLabelText("SQL of sales/daily")) as HTMLTextAreaElement).readOnly,
  ).toBe(true);
});

test("a model last deployed from the repository says so, and is read-only until taken over (#485)", async () => {
  resource = { ...resource, keptIn: "repository" };
  open();
  expect(
    await screen.findByText(
      "Read-only. The repository owns this model; change it there, or take it over to change it here.",
    ),
  ).toBeTruthy();
  expect(screen.getByText("In the repository")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Name and path" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Take over…" }));
  // The confirm says the three things a take-over does, and only there (#679).
  const said = await answer("Take over");
  expect(said).toContain("Your changes are a draft until you deploy.");
  expect(said).toContain("Once deployed, the console owns it.");
  expect(said).toContain("Repository deploys are then refused until volvel pull");
  // Taking it over saves the draft that does it, and the bar is gone.
  await saved(1);
  await waitFor(() => expect(screen.queryByText(/^Read-only\./)).toBeNull());
});

test("a model made in the console says In the console, and is edited at once (#485)", async () => {
  resource = { ...resource, keptIn: "console" };
  open();
  expect(await screen.findByText("In the console")).toBeTruthy();
  expect(
    ((await screen.findByLabelText("SQL of sales/daily")) as HTMLTextAreaElement).readOnly,
  ).toBe(false);
  expect(screen.queryByRole("button", { name: "Take over…" })).toBeNull();
});

test("picking Update rows by key saves the draft with a key, and its footer names the keys it writes", async () => {
  open();
  await screen.findByText("Checks pass");
  const sheet = await change("how it updates");
  expect(within(sheet).getByText(/Writes writeMode · mergeKey/)).toBeTruthy();
  expect(
    within(sheet).getByText(
      "Takes effect on the next run. Old rows aren't rewritten; Backfill does that.",
    ),
  ).toBeTruthy();
  fireEvent.click(within(sheet).getByRole("radio", { name: /Update rows by key/ }));
  await waitFor(() =>
    expect(
      (within(sheet).getByRole("radio", { name: /Update rows by key/ }) as HTMLInputElement)
        .checked,
    ).toBe(true),
  );
  // The rail says it at once, in the words every screen says it (#680).
  expect(document.querySelector("[data-rail-sentence='updates']")?.textContent).toBe(
    "Updates rows by day.",
  );
  // The first column the check names is offered as the key until one is chosen.
  await saved(1);
  const put = puts()[0] as Call;
  expect(put.url).toBe(`${api}/drafts/sales/daily`);
  expect(put.body?.kind).toBe("model");
  expect(put.body?.body.writeMode).toBe("merge");
  expect(put.body?.body.mergeKey).toEqual(["day"]);
  // No draft yet: a first one over what is deployed, with no revision.
  expect(put.body?.revision).toBeUndefined();
  expect(put.body?.create).toBeUndefined();
});

test("a save over an existing draft names the draft's revision", async () => {
  draft = {
    path: "sales/daily",
    kind: "model",
    schemaVersion: 1,
    revision: 3,
    deleted: false,
    body: { sql: "select day from orders" },
  };
  open();
  await screen.findByText("Checks pass");
  const sheet = await change("how it updates");
  fireEvent.click(await within(sheet).findByRole("radio", { name: /Add new rows/ }));
  await saved(1);
  expect((puts()[0] as Call).body?.revision).toBe(3);
  expect((puts()[0] as Call).body?.body.writeMode).toBe("append");
});

test("Preview posts the SQL and shows the rows and the columns its table will have", async () => {
  open();
  await screen.findByText("Checks pass");
  fireEvent.click(screen.getByRole("button", { name: /^Preview/ }));
  expect(await screen.findByText("tue")).toBeTruthy();
  const post = calls.find((call) => call.url === `${api}/models/preview`);
  expect(post?.body).toMatchObject({ sql: "select day, total from orders", limit: 100 });
  // The columns its table will have are in the Columns tab.
  fireEvent.click(screen.getByRole("tab", { name: /^Columns/ }));
  const table = await screen.findByRole("table", { name: "Its columns" });
  expect(within(table).getByRole("rowheader", { name: "total" })).toBeTruthy();
});

test("Ctrl+Enter in the SQL previews as many rows as the limit chip says (#494, #674)", async () => {
  open();
  await screen.findByText("Checks pass");
  // The limit is a chip, the one Queries has: 100 to begin with, then 100, 1,000 or the most.
  expect(screen.queryByRole("spinbutton", { name: /Rows to preview/ })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Limit 100 rows to return" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "1,000" }));
  await screen.findByRole("button", { name: "Limit 1,000 rows to return" });
  fireEvent.keyDown(await screen.findByRole("textbox", { name: "SQL of sales/daily" }), {
    key: "Enter",
    ctrlKey: true,
  });
  expect(await screen.findByText("tue")).toBeTruthy();
  const post = calls.find((call) => call.url === `${api}/models/preview`);
  expect(post?.body).toMatchObject({ limit: 1000 });
});

test("the model editor has the table browser Queries has, and a column goes into the SQL (#674)", async () => {
  open();
  await screen.findByText("Checks pass");
  expect(screen.getByRole("searchbox", { name: "Find a table or column" })).toBeTruthy();
  expect(screen.getByText("Drag a table or column into the SQL.")).toBeTruthy();
});

test("the popover's live line says what the next run reads, and Done gives the focus back to the sentence (#680)", async () => {
  open();
  await screen.findByText("Checks pass");
  const sheet = await change("how it updates");
  expect(
    within(sheet).getByText(/The next run reads every row of its inputs and replaces every row/),
  ).toBeTruthy();
  fireEvent.click(within(sheet).getByRole("radio", { name: /Rewrite recent days/ }));
  // Never run by a column: the first run reads every row.
  expect(await within(sheet).findByText("The first run reads every row.")).toBeTruthy();
  fireEvent.click(within(sheet).getByRole("button", { name: "Done" }));
  await waitFor(() =>
    expect(document.activeElement?.getAttribute("data-rail-sentence")).toBe("updates"),
  );
});

test("a combination the five options cannot say is shown as the file has it (#680)", async () => {
  resource = {
    ...resource,
    body: {
      sql: "select day, total from orders",
      writeMode: "append",
      incremental: { by: "day" },
    },
  };
  open();
  await screen.findByText("Checks pass");
  const sheet = await change("how it updates");
  expect(await within(sheet).findByText("Set in the file")).toBeTruthy();
  expect(within(sheet).getByText(/incremental: \{ by: day \}/)).toBeTruthy();
  expect(
    within(sheet)
      .getAllByRole("radio")
      .some((one) => (one as HTMLInputElement).checked),
  ).toBe(false);
});

test("columns of SQL typed over are not offered until the check catches up (#494)", async () => {
  open();
  await screen.findByText("Checks pass");
  check = { ...baseCheck(), columns: ["region", "n"] };
  fireEvent.change(await screen.findByRole("textbox", { name: "SQL of sales/daily" }), {
    target: { value: "select region, count(*) as n from orders group by region" },
  });
  // Before the check answers, the merge key offers none of the old SQL's columns.
  const sheet = await change("how it updates");
  fireEvent.click(within(sheet).getByRole("radio", { name: /Update rows by key/ }));
  const chips = await within(sheet).findByRole("group", { name: "Key" });
  expect(within(chips).queryByRole("button", { name: "day" })).toBeNull();
});

test("a merge whose key repeats says so after a preview", async () => {
  resource = {
    ...resource,
    body: { sql: "select day, total from orders", writeMode: "merge", mergeKey: ["day"] },
  };
  previewAnswer = {
    ...previewAnswer,
    keyRepeats: { count: 2, examples: [{ values: ["mon"], rows: 3 }] },
  };
  open();
  await screen.findByText("Checks pass");
  fireEvent.click(screen.getByRole("button", { name: /Preview/ }));
  expect(await screen.findByText(/on more than one row/)).toBeTruthy();
  const post = calls.find((call) => call.url === `${api}/models/preview`);
  expect(post?.body?.mergeKey).toEqual(["day"]);
});

test("without sql:read the preview says why and cannot be pressed", async () => {
  maySql = false;
  open();
  expect(await screen.findByText(/sql:read/)).toBeTruthy();
  const button = screen.getByRole("button", { name: /Preview/ }) as HTMLButtonElement;
  expect(button.disabled).toBe(true);
  fireEvent.click(button);
  expect(calls.some((call) => call.url === `${api}/models/preview`)).toBe(false);
});

test("a path with no resource and no draft says there is no model", async () => {
  resource = undefined;
  open("sales/gone");
  expect(await screen.findByText(/There is no model at sales\/gone/)).toBeTruthy();
});

test("the New model page makes a draft that selects the table's own columns", async () => {
  open(null);
  fireEvent.change(await screen.findByLabelText("Name"), { target: { value: "totals" } });
  fireEvent.change(await screen.findByLabelText("Reads"), { target: { value: "orders" } });
  fireEvent.click(screen.getByRole("button", { name: "Make the model" }));
  await waitFor(() => expect(puts()).toHaveLength(1));
  const put = puts()[0] as Call;
  // The graph names one folder, `sales`, and the page starts in it.
  expect(put.url).toBe(`${api}/drafts/sales/totals`);
  expect(put.body?.create).toBe(true);
  const sql = put.body?.body.sql as string;
  expect(sql).toContain("day");
  expect(sql).toContain("total");
  expect(sql).toContain("orders");
  for (const platform of ["id", "created_at", "updated_at"]) {
    expect(sql).not.toMatch(new RegExp(`^\\s+${platform}\\b`, "m"));
  }
});

test("New model here, from Build › Pipelines, starts in the folder it names, or at the top for ~", async () => {
  history.replaceState(null, "", "/?folder=~");
  open(null);
  fireEvent.change(await screen.findByLabelText("Name"), { target: { value: "totals" } });
  fireEvent.change(await screen.findByLabelText("Reads"), { target: { value: "orders" } });
  fireEvent.click(screen.getByRole("button", { name: "Make the model" }));
  await waitFor(() => expect(puts()).toHaveLength(1));
  expect((puts()[0] as Call).url).toBe(`${api}/drafts/totals`);
});

test("the File view shows the file as it is committed, with its path", async () => {
  open();
  await screen.findByText("Checks pass");
  fireEvent.click(screen.getByRole("radio", { name: "File" }));
  expect(await screen.findByText("platform/sales/daily.model.yaml")).toBeTruthy();
  const file = (await screen.findByLabelText("File of sales/daily")) as HTMLTextAreaElement;
  await waitFor(() => expect(file.value).toContain("sql: |"));
});

const proposal = (
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): DraftProposal => ({
  kind: "model",
  path: "sales/daily",
  file: "sales/daily.model.yaml",
  before: "",
  after: "",
  beforeLabel: "Deployed",
  afterLabel: "The assistant's draft",
  base: { revision: null, create: false },
  parts: ["sql"],
  body: { before, after },
  link: `${link}/pipelines/edit/sales/daily`,
});

test("the assistant's change to the SQL is applied in the open editor, and kept as the draft (#409)", async () => {
  open();
  const box = (await screen.findByLabelText("SQL of sales/daily")) as HTMLTextAreaElement;
  await waitFor(() => expect(box.value).toBe("select day, total from orders"));
  await waitFor(() => expect(openEditorFor("model", "sales/daily")).toBe(true));
  let applied: unknown;
  await act(async () => {
    applied = await applyInEditor(
      proposal(
        { sql: "select day, total from orders" },
        { sql: "select day, total from orders where total > 1" },
      ),
    );
  });
  expect(applied).toEqual({ applied: true });
  await waitFor(() => expect(box.value).toBe("select day, total from orders where total > 1"));
  // Saved on its own, as typing is.
  await saved(1);
  expect((puts().at(-1) as Call).body?.body.sql).toBe(
    "select day, total from orders where total > 1",
  );
});

test("a model that changed since the assistant read it is refused, and nothing moves (#409)", async () => {
  open();
  const box = (await screen.findByLabelText("SQL of sales/daily")) as HTMLTextAreaElement;
  await waitFor(() => expect(box.value).toBe("select day, total from orders"));
  await waitFor(() => expect(openEditorFor("model", "sales/daily")).toBe(true));
  let applied: unknown;
  await act(async () => {
    applied = await applyInEditor(proposal({ sql: "select 0" }, { sql: "select 2" }));
  });
  expect(applied).toMatchObject({ applied: false, reason: "changed" });
  expect(box.value).toBe("select day, total from orders");
  expect(puts()).toEqual([]);
});

test("its status is what the runner says of it, with its last failure, its run, and Run", async () => {
  const before = globalThis.fetch;
  vi.stubGlobal("fetch", async (address: string, init?: RequestInit) => {
    if (address.split("?")[0] === `${api}/models/status`)
      return Response.json({
        runsAtOnce: 4,
        pausedFolders: [],
        models: [
          {
            path: "sales/daily",
            folder: "sales",
            current: null,
            last: {
              id: "mr1",
              pipelineRunId: "pr1",
              status: "failed",
              startedAt: null,
              finishedAt: "2026-12-04T10:00:00Z",
              error: { code: "x", message: "The table orders has no column day." },
              rows: null,
            },
            lastSucceededAt: null,
            inputsChanged: false,
            stale: false,
            freshnessSeconds: null,
            paused: false,
            pausedBy: null,
            nextRunAt: null,
            triggers: ["manual"],
          },
        ],
      });
    return before(address, init);
  });
  open();
  expect(await screen.findByText("The table orders has no column day.")).toBeTruthy();
  const rail = screen.getByRole("complementary", { name: "The model's settings" });
  expect(within(rail).getByText("Failed")).toBeTruthy();
  expect(within(rail).getByRole("link", { name: "Open the run" }).getAttribute("href")).toBe(
    `${link}/pipeline-runs/pr1`,
  );
  expect(screen.getByRole("button", { name: "Run sales/daily" })).toBeTruthy();
});

// ----- Code models (#526, decision 0017). -----

const CODE = `import { z } from "@volvel/sdk";\nexport const output = z.object({ day: z.iso.date(), note: z.string() });\nexport default async function* () {\n  yield { day: "2026-12-06", note: "hi" };\n}\n`;
const codeBody = () => ({
  language: "typescript",
  source: { language: "typescript", code: CODE },
  entry: "ui_model_sales_sdaily",
  schemaSource: "code",
  output: {
    type: "object",
    "x-order": ["day", "note"],
    properties: { day: { type: "string", format: "date" }, note: { type: "string" } },
  },
  reads: ["orders"],
});
const previewOf = (over: Record<string, unknown>) => ({
  runId: "r1",
  model: "sales/daily",
  revision: 5,
  status: "succeeded",
  rows: null,
  stopped: null,
  error: null,
  failure: null,
  logs: [],
  createdAt: "2026-12-06T10:00:00.000Z",
  startedAt: "2026-12-06T10:00:01.000Z",
  finishedAt: "2026-12-06T10:00:02.000Z",
  ...over,
});

/** Answers the preview routes as the server would, with `answered` for its run. */
function previews(answered: Record<string, unknown>) {
  const inner = fetch;
  vi.stubGlobal("fetch", async (address: string, init: RequestInit = {}) => {
    const path = address.split("?")[0] as string;
    const method = init.method ?? "GET";
    if (path === `${api}/model-previews` && method === "POST") {
      calls.push({ method, url: path, body: JSON.parse(init.body as string) });
      return Response.json({ runId: "r1", bundleId: "b1" }, { status: 201 });
    }
    if (path === `${api}/model-previews/r1`) return Response.json(previewOf(answered));
    return inner(address, init);
  });
}

test("a code model opens its code, with what it reads and runs on in its settings, and the preview's warning", async () => {
  resource = { ...resource, body: codeBody() };
  open();
  expect(await screen.findByRole("heading", { name: "sales/daily" })).toBeTruthy();
  expect(screen.getByRole("radio", { name: "Code" })).toBeTruthy();
  const box = (await screen.findByLabelText("Code of sales/daily")) as HTMLTextAreaElement;
  expect(box.value).toContain("export const output");
  expect(
    screen.getByText(
      "Preview runs your code on a worker. Its calls to outside services are really made, as in a run. Nothing is written to any table.",
    ),
  ).toBeTruthy();
  // What it runs on is its options, under When it runs.
  const sheet = await change("when it runs");
  expect(within(sheet).getByRole("region", { name: "Runs on a worker" })).toBeTruthy();
  expect(within(sheet).getByLabelText("Worker pool")).toBeTruthy();
  fireEvent.click(within(sheet).getByRole("button", { name: "Done" }));
  // Its columns are its output's, typed by the one map.
  fireEvent.click(screen.getByRole("tab", { name: /^Columns/ }));
  const columns = await screen.findByRole("table", { name: "Its columns" });
  expect(within(columns).getByText("day")).toBeTruthy();
  expect(within(columns).getByText("date")).toBeTruthy();
  // No SQL preview, and no field for SQL.
  expect(screen.queryByRole("button", { name: /rows to return$/ })).toBeNull();
  expect(screen.queryByLabelText("SQL of sales/daily")).toBeNull();
});

test("Preview asks the first time, runs the saved draft, and shows its rows in the output's columns and its log", async () => {
  resource = { ...resource, body: codeBody() };
  draft = { path: "sales/daily", revision: 5, deleted: false, body: codeBody() };
  previews({
    rows: [
      { day: "2026-12-06", note: "hi" },
      { day: "2026-12-07", note: "there" },
    ],
    stopped: "rows",
    logs: [
      {
        seq: 1,
        time: "2026-12-06T10:00:01.500Z",
        level: "info",
        message: "making rows",
        fields: {},
      },
    ],
  });
  open();
  fireEvent.click(await screen.findByRole("button", { name: /^Preview$/ }));
  const said = await answer("Preview");
  expect(said).toContain("Its calls to outside services are really made");
  await waitFor(() =>
    expect(
      calls.some((call) => call.url === `${api}/model-previews` && call.method === "POST"),
    ).toBe(true),
  );
  expect(await screen.findByText(/it stopped at 100, a preview's most/)).toBeTruthy();
  expect(screen.getByText("there")).toBeTruthy();
  expect(screen.getByText("making rows")).toBeTruthy();
  // Nothing was saved to preview it: the draft was already saved.
  expect(puts().filter((call) => call.url.includes("/drafts/"))).toHaveLength(0);
});

test("a preview that failed says how, each in its own words", async () => {
  resource = { ...resource, body: codeBody() };
  draft = { path: "sales/daily", revision: 5, deleted: false, body: codeBody() };
  previews({
    status: "failed",
    error: "boom",
    failure: {
      code: "code_failed",
      message: "The code failed: boom",
      stack: "at rows (sales/daily.model.ts:7:9)",
      location: { file: "sales/daily.model.ts", line: 7, column: 9 },
    },
  });
  open();
  fireEvent.click(await screen.findByRole("button", { name: /^Preview$/ }));
  await answer("Preview");
  expect(await screen.findByText("The code threw")).toBeTruthy();
  expect(screen.getByText("The code failed: boom")).toBeTruthy();
  expect(screen.getByText("sales/daily.model.ts:7")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Go to line 7" })).toBeTruthy();
});

test("a preview no worker took names the pool", async () => {
  const body = { ...codeBody(), worker: "clinic" };
  resource = { ...resource, body };
  draft = { path: "sales/daily", revision: 5, deleted: false, body };
  previews({
    status: "cancelled",
    failure: {
      code: "no_worker",
      message: 'No worker of the "clinic" pool is running, so the preview cannot run.',
    },
  });
  open();
  fireEvent.click(await screen.findByRole("button", { name: /^Preview$/ }));
  await answer("Preview");
  expect(
    await screen.findByText(
      'No worker of the "clinic" pool is running, so the preview cannot run.',
    ),
  ).toBeTruthy();
});

test("a code model from the repository is read-only, with no preview", async () => {
  const { source: _source, ...kept } = codeBody();
  resource = { ...resource, ownership: "code", body: kept };
  open();
  expect(await screen.findByText(/^Read-only\. The repository owns this model/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: /^Preview/ })).toBeNull();
  expect(screen.queryByRole("button", { name: "Deploy draft" })).toBeNull();
});

test("New model, written in code, makes a draft of code that declares its output and reads the table", async () => {
  open(null);
  fireEvent.click(await screen.findByRole("radio", { name: "Code" }));
  // The choice is kept in the address.
  await waitFor(() => expect(location.search).toContain("language=typescript"));
  fireEvent.change(await screen.findByLabelText("Name"), { target: { value: "feed" } });
  fireEvent.change(await screen.findByLabelText("Reads"), { target: { value: "orders" } });
  fireEvent.click(screen.getByRole("button", { name: "Make the model" }));
  await waitFor(() => expect(puts()).toHaveLength(1));
  const body = (puts()[0] as Call).body?.body;
  expect(body.sql).toBeUndefined();
  expect(body).toMatchObject({ language: "typescript", reads: ["orders"] });
  expect(body.source.code).toContain("export const output = z.object(");
  expect(body.source.code).toContain("export default async function* (ctx: ScriptContext)");
  expect(body.source.code).toContain('ctx.table("orders")');
});
