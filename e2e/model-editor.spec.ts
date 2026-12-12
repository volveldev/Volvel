import { createRequire } from "node:module";
import { signInAs } from "./as.ts";
import {
  addTest,
  checksPass,
  copyTable,
  createAndOpen,
  doneWith,
  inNewPipeline,
  inPipeline,
  modelSheet,
  modelTab,
  newModelDialog,
  pickUpdates,
  saveModel,
  segment,
  setKey,
} from "./model-editor.ts";
import { CODE_EDITOR, expect, type Page, test } from "./test.ts";
import { expectNoAxeViolations, pinTheme } from "./visual.ts";

// The `pg` of the database package: an extract's source is a table in somebody else's database.
// biome-ignore lint/suspicious/noExplicitAny: a client used for a few statements
const pg: any = createRequire(new URL("../packages/db/package.json", import.meta.url).pathname)(
  "pg",
);

/**
 * The model editor (#403): a model made from a table's page starts as a draft that passes the
 * checks; a table that is not there is marked on its line with the name to use instead; the
 * preview runs the SELECT on a sample and lists the columns the derived table will have; the
 * settings each part of the rail opens are saved with the SQL as one draft, and the File view
 * shows the file as it is committed (#679). At a phone's width nothing runs off the side.
 */

const stamp = Date.now().toString(36);

// biome-ignore lint/suspicious/noExplicitAny: answers are inspected freely
const call = (page: Page, method: string, path: string, body?: unknown): Promise<any> =>
  page.evaluate(
    async ([method, path, body]) => {
      const response = await fetch(`/api/v1${path}`, {
        method: method as string,
        headers: body ? { "content-type": "application/json" } : {},
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      const text = await response.text();
      if (response.status >= 300) throw new Error(`${method} ${path}: ${response.status} ${text}`);
      return text ? JSON.parse(text) : null;
    },
    [method, path, body] as const,
  );

let page: Page;
let W: string;
let link: string;

test.beforeAll(async ({ browser }) => {
  test.setTimeout(120_000);
  page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  await signInAs(page, "operator");
  const tenant = await call(page, "POST", "/tenants", {
    slug: `models-${stamp}`,
    name: "Models",
    addCreator: true,
  });
  const dev = await call(page, "POST", `/tenants/${tenant.id}/workspaces`, {
    slug: "dev",
    name: "Dev",
    type: "dev",
  });
  W = `/tenants/${tenant.id}/workspaces/${dev.id}`;
  link = `/t/${tenant.id}/workspaces/${dev.id}`;
  await call(page, "PUT", `${W}/drafts/shop/orders`, {
    kind: "table",
    schemaVersion: 1,
    body: { columns: { day: { type: "date" }, amount: { type: "number" } } },
    create: true,
  });
  // A name the SQL editor offers that a word typed before it loosely matches (#633).
  await call(page, "PUT", `${W}/drafts/visit_requests`, {
    kind: "table",
    schemaVersion: 1,
    body: { columns: { note: { type: "text" } } },
    create: true,
  });
  await call(page, "POST", `${W}/changes/deploy`, {});
  for (const [day, amount] of [
    ["2026-12-01", 10],
    ["2026-12-01", 5],
    ["2026-12-02", 7],
  ]) {
    await call(page, "POST", `${W}/rows/shop/orders`, { day, amount });
  }
  // A model of its own for the narrow widths, which do not wait on the tests that make one.
  await call(page, "PUT", `${W}/drafts/sales/weekly_totals_for_each_shop_and_each_kind_of_order`, {
    kind: "model",
    schemaVersion: 1,
    body: {
      sql: 'select day, sum(amount) as total\nfrom "shop/orders"\ngroup by day\n',
      writeMode: "merge",
      mergeKey: ["day"],
      tests: [{ type: "not_null", column: "day" }],
      triggers: [{ type: "schedule", cron: "0 6 * * 1" }, { type: "inputs" }],
    },
    create: true,
  });
});

test.afterAll(async () => {
  await page.context().close();
});

/** Puts text in the SQL editor in place of what is there, as typing would. */
async function typeSql(text: string) {
  const editor = page.getByRole("code").or(page.locator(".monaco-editor")).first();
  await editor.click();
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.press("Delete");
  await page.keyboard.insertText(text);
}

test("a model made from a table passes the checks, a table that is not there is marked with the name to use, and the preview shows its rows and columns @pipelines", async () => {
  await page.goto(`${link}/tables/shop/orders`);
  await page.getByRole("button", { name: "New model reading this" }).click();
  // New model is a dialog over the table's page (#678): SQL, from the table's columns.
  const dialog = page.getByRole("dialog", { name: /^New model/ });
  await expect(dialog.getByRole("radio", { name: /^SQL/ })).toHaveAttribute("aria-checked", "true");
  await expect(dialog).toContainText("a select of shop/orders's columns");
  // The workspace's pipelines are offered; sales has a model already.
  await inPipeline(page, dialog, "sales");
  await dialog.getByLabel("Name").fill("daily");
  await createAndOpen(page, dialog, "sales/daily");

  await expect(page.getByText("Draft, never deployed")).toBeVisible();
  await expect(checksPass(page)).toBeVisible();
  const reads = page.getByRole("list", { name: "Tables it reads" });
  await expect(reads.getByRole("link", { name: "shop/orders" })).toBeVisible();

  await typeSql('select day, sum(amount) as total\nfrom "shop/order"\ngroup by day');
  await expect(page.getByText("1 problem", { exact: true })).toBeVisible();
  await expect(reads.getByRole("button", { name: /shop\/order: not a table/ })).toBeVisible();
  await page.getByRole("button", { name: "Use shop/orders" }).click();
  await expect(checksPass(page)).toBeVisible();

  await page.getByRole("button", { name: "Preview" }).click();
  // How many rows, and how long, are said on the Preview tab.
  await expect(page.getByRole("tab", { name: /^Preview\W+2 rows/ })).toBeVisible();
  await expect(
    page.getByRole("region", { name: "Preview" }).getByText("Read shop/orders."),
  ).toBeVisible();
  await expect(page.getByText(/A preview stops after \d+ seconds/)).toBeVisible();
  // The columns its table will have are in the Columns tab under the SQL.
  const columns = await modelTab(page, "Columns");
  await expect(columns.getByRole("table", { name: "Its columns" })).toContainText("total");
  await expectNoAxeViolations(page, "the model editor");
});

test("the rail's settings and the SQL are saved as one draft, which a reload and the File view show @pipelines", async () => {
  await page.goto(`${link}/pipelines/edit/sales/daily`);
  await expect(checksPass(page)).toBeVisible();
  const updates = await modelSheet(page, "how it updates");
  await pickUpdates(updates, "Update rows by key");
  await expect(updates.getByText("Writes writeMode · mergeKey", { exact: false })).toBeVisible();
  await doneWith(updates);
  await expect(page.getByText("Updates rows by day", { exact: false }).first()).toBeVisible();
  // A test is picked from + Test, and its column from the columns that fit (#683).
  await addTest(page, "Not empty", (form) => form.getByLabel("Column").selectOption("day"));
  // Saved on its own; by keyboard, at once, as every editor saves.
  await saveModel(page, "sales/daily");

  const saved = await call(page, "GET", `${W}/drafts/sales/daily`);
  expect(saved.body.writeMode).toBe("merge");
  expect(saved.body.mergeKey).toEqual(["day"]);
  expect(saved.body.tests).toEqual([{ type: "not_null", column: "day" }]);
  expect(saved.body.sql).toContain('"shop/orders"');

  await page.reload();
  await expect(page.getByText("Updates rows by day", { exact: false }).first()).toBeVisible();
  await page.getByText("File", { exact: true }).click();
  await expect(page).toHaveURL(/view=file/);
  await expect(page.getByText("platform/sales/daily.model.yaml")).toBeVisible();
  await expect(page.locator(".monaco-editor").last()).toContainText("sql: |");
});

test("How it updates writes each of its five options to the file, and the rail reads each back (#680, #686) @pipelines", async () => {
  await page.goto(`${link}/pipelines/edit/sales/daily`);
  await expect(checksPass(page)).toBeVisible();
  const draft = async () => (await call(page, "GET", `${W}/drafts/sales/daily`)).body;
  const choices = [
    {
      choice: "Rebuild the whole table",
      rail: "Rebuilds the whole table.",
      file: (body: Record<string, unknown>) => {
        expect(body.writeMode ?? "replace").toBe("replace");
        expect(body.incremental).toBeUndefined();
      },
    },
    {
      choice: "Add new rows",
      rail: "Adds rows.",
      file: (body: Record<string, unknown>) => expect(body.writeMode).toBe("append"),
    },
    {
      choice: "Rewrite recent days",
      rail: "Rewrites the last",
      file: (body: Record<string, unknown>) => {
        expect(body.writeMode ?? "replace").toBe("replace");
        expect(body.incremental).toMatchObject({ by: "day" });
      },
    },
    {
      choice: "Keep every version",
      rail: "Keeps every version by",
      file: (body: Record<string, unknown>) => {
        expect(body.writeMode).toBe("history");
        expect(body.mergeKey).toEqual(["day"]);
      },
    },
    {
      choice: "Update rows by key",
      rail: "Updates rows by",
      file: (body: Record<string, unknown>) => {
        expect(body.writeMode).toBe("merge");
        expect(body.mergeKey).toEqual(["day"]);
        expect(body.incremental).toBeUndefined();
      },
    },
  ] as const;
  for (const one of choices) {
    const updates = await modelSheet(page, "how it updates");
    await pickUpdates(updates, one.choice);
    if (one.choice === "Keep every version" || one.choice === "Update rows by key")
      await setKey(updates, ["day"]);
    // Rewrite recent days' By is kept, and offered as "Only rows newer than…": every row, here.
    if (one.choice === "Update rows by key") await segment(updates, "Each run reads", "Every row");
    // The footer names the keys the popover writes (decision 5 of #687).
    await expect(updates.getByText(/^Writes writeMode · mergeKey/)).toBeVisible();
    await doneWith(updates);
    await expect(
      page.getByRole("region", { name: "How it updates" }).getByText(one.rail, { exact: false }),
    ).toBeVisible();
    await saveModel(page, "sales/daily");
    one.file(await draft());
  }
});

test("a code model made in the console previews on a worker with nothing written, deploys, runs, and a failing run keeps its rows @pipelines", async () => {
  test.setTimeout(240_000);
  const dialog = await newModelDialog(page, `${link}/pipelines/new?language=typescript`);
  await expect(dialog.getByRole("radio", { name: /^Code/ })).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await inNewPipeline(page, dialog, "feeds");
  await dialog.getByLabel("Name").fill("hello");
  await createAndOpen(page, dialog, "feeds/hello");

  await expect(page.locator(CODE_EDITOR).first()).toContainText("export const output");
  // The output's columns come from the code, read by a worker.
  const columns = (await modelTab(page, "Columns")).getByRole("table", { name: "Its columns" });
  await expect(columns).toContainText("day", { timeout: 60_000 });
  await expect(columns).toContainText("note");

  // The first preview asks, in the words beside the button.
  await modelTab(page, "Preview");
  await page.getByRole("button", { name: "Preview", exact: true }).click();
  const asked = page.getByRole("dialog");
  await expect(asked).toContainText("Its calls to outside services are really made");
  await asked.getByRole("button", { name: "Preview" }).click();
  const preview = page.getByRole("region", { name: "Preview", exact: true });
  await expect(preview.getByText(/^1 row\./)).toBeVisible({ timeout: 90_000 });
  await expect(preview.getByText("Hello from code")).toBeVisible();
  // Nothing was written: the model has no table until it is deployed and run.
  const before = await page.evaluate(
    async (path) => (await fetch(`/api/v1${path}/tables/feeds/hello`)).status,
    W,
  );
  expect(before).toBe(404);
  await expectNoAxeViolations(page, "the code model editor");

  // Deployed and run, its rows are written.
  await call(page, "POST", `${W}/changes/deploy`, { paths: ["feeds/hello"] });
  const ran = await call(page, "POST", `${W}/models/run`, { model: "feeds/hello" });
  await expect
    .poll(
      async () =>
        (await call(page, "GET", `${W}/pipeline-runs/${ran.pipelineRun.id}`)).pipelineRun.status,
      { timeout: 90_000 },
    )
    .toBe("succeeded");
  const rows = await call(page, "GET", `${W}/rows/feeds/hello`);
  expect(rows.items).toHaveLength(1);

  // Code that throws fails the run, and the table keeps the rows it had.
  const draft = await call(page, "GET", `${W}/drafts/feeds/hello`).catch(() => undefined);
  const deployed = await call(page, "GET", `${W}/resources/feeds/hello`);
  const body = (draft?.body ?? deployed.body) as { source: { code: string } };
  await call(page, "PUT", `${W}/drafts/feeds/hello`, {
    kind: "model",
    schemaVersion: 1,
    body: {
      ...body,
      source: {
        language: "typescript",
        code: body.source.code.replace(
          "export default async function* (ctx: ScriptContext) {",
          'export default async function* (ctx: ScriptContext) {\n  throw new Error("the feed is down");',
        ),
      },
    },
    ...(draft ? { revision: draft.revision } : { first: true }),
  });
  await call(page, "POST", `${W}/changes/deploy`, { paths: ["feeds/hello"] });
  const failing = await call(page, "POST", `${W}/models/run`, { model: "feeds/hello" });
  await expect
    .poll(
      async () =>
        (await call(page, "GET", `${W}/pipeline-runs/${failing.pipelineRun.id}`)).pipelineRun
          .status,
      { timeout: 90_000 },
    )
    .toBe("failed");
  expect((await call(page, "GET", `${W}/rows/feeds/hello`)).items).toHaveLength(1);
  await page.goto(`${link}/pipeline-runs/${failing.pipelineRun.id}`);
  await expect(page.getByText(/the feed is down/).first()).toBeVisible();
});

test("an extract made in the console picks a source's table, previews a few rows through a worker, deploys and copies them (#527) @pipelines", async () => {
  test.setTimeout(240_000);
  test.skip(
    !process.env.E2E_SOURCE_URL,
    "A data source is somebody else's database: set E2E_SOURCE_URL to a Postgres to read.",
  );
  const url = new URL(process.env.E2E_SOURCE_URL as string);
  const table = `e2e_visit_${stamp}`;
  const client = new pg.Client({ connectionString: process.env.E2E_SOURCE_URL });
  await client.connect();
  try {
    await client.query(
      `create table ${table} (id integer primary key, pet text not null, fee numeric(8,2), seen_at timestamptz)`,
    );
    await client.query(
      `insert into ${table} values (1, 'Biscuit', 12.50, '2026-03-05T08:30:00Z'), (2, 'Mango', 30, '2026-03-06T09:00:00Z')`,
    );
    await call(page, "PUT", `${W}/drafts/old-records`, {
      kind: "data_source",
      schemaVersion: 1,
      create: true,
      body: { connector: "postgres" },
    });
    await call(page, "POST", `${W}/changes/deploy`, { paths: ["old-records"] });
    await call(page, "PUT", `${W}/data-source-bindings/old-records`, {
      config: {
        host: url.hostname,
        port: Number(url.port || 5432),
        database: url.pathname.slice(1),
        user: decodeURIComponent(url.username),
      },
      password: decodeURIComponent(url.password),
    });

    // From the source's page, which links to New model with the source chosen (POLISH-006).
    const dialog = await newModelDialog(
      page,
      `${link}/pipelines/new?language=extract&source=old-records`,
    );
    await expect(dialog.getByRole("radio", { name: /^Copy a table/ })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    // The tables come from a worker: read them if no worker has yet.
    await copyTable(dialog, "old-records", table);
    // It has a key and no column that says when a row changed: each run copies the whole table.
    await expect(dialog.getByLabel("The whole table")).toBeChecked();
    await expect(dialog.getByLabel("Only changed rows")).toBeDisabled();
    await inNewPipeline(page, dialog, "old");
    await dialog.getByLabel("Name").fill("visits");
    await createAndOpen(page, dialog, "old/visits");

    const columns = page.getByRole("region", { name: "Its columns from the source" });
    await expect(columns.getByLabel("Name of id in the table")).toHaveValue(`${table}_id`);

    await modelTab(page, "Preview");
    await page.getByRole("button", { name: "Preview", exact: true }).click();
    const preview = page.getByRole("region", { name: "Preview", exact: true });
    await expect(preview.getByText("Biscuit")).toBeVisible({ timeout: 90_000 });
    await expect(preview.getByText("12.50")).toBeVisible();
    // Nothing was written.
    const before = await page.evaluate(
      async (path) => (await fetch(`/api/v1${path}/tables/old/visits`)).status,
      W,
    );
    expect(before).toBe(404);
    await expectNoAxeViolations(page, "the extract editor");

    await call(page, "POST", `${W}/changes/deploy`, { paths: ["old/visits"] });
    const ran = await call(page, "POST", `${W}/models/run`, { model: "old/visits" });
    await expect
      .poll(
        async () =>
          (await call(page, "GET", `${W}/pipeline-runs/${ran.pipelineRun.id}`)).pipelineRun.status,
        { timeout: 90_000 },
      )
      .toBe("succeeded");
    expect((await call(page, "GET", `${W}/rows/old/visits`)).items).toHaveLength(2);

    // Its pipeline's page draws the source's table before the extract, under From (#676).
    await page.goto(`${link}/pipelines/p/old?view=graph`);
    await expect(page.locator("[data-outside]").filter({ hasText: "old-records" })).toBeVisible();
  } finally {
    await client.query(`drop table if exists ${table}`);
    await client.end();
  }
});

test("in the SQL editor, Enter after a finished word is a new line; Tab, or a choice made with the arrows, takes a completion (#633) @pipelines", async () => {
  await call(page, "PUT", `${W}/drafts/sales/arrivals`, {
    kind: "model",
    schemaVersion: 1,
    body: { sql: "select 1 as one\n", writeMode: "replace" },
    create: true,
  });
  await page.goto(`${link}/pipelines/edit/sales/arrivals`);
  const editor = page.locator(CODE_EDITOR).first();
  await expect(editor).toContainText("select 1 as one");
  const lines = () =>
    editor.locator(".view-line").evaluateAll((all) =>
      all
        .map((one) => ({
          top: Number.parseFloat((one as HTMLElement).style.top),
          text: one.textContent ?? "",
        }))
        .sort((a, b) => a.top - b.top)
        .map((one) => one.text.replace(/\u00a0/g, " ").trimEnd()),
    );
  await editor.click();
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.press("Delete");
  const offers = page.locator(".suggest-widget.visible");

  // `visits` loosely matches `visit_requests`: the list opens, nothing in it is chosen, and
  // Enter ends the line with the word as it was typed.
  await page.keyboard.type("select * from visits", { delay: 20 });
  await expect(offers).toContainText("visit_requests");
  await expect(offers.locator(".monaco-list-row.focused")).toHaveCount(0);
  await page.keyboard.press("Enter");
  await expect(offers).toBeHidden();
  await expect.poll(lines).toEqual(["select * from visits", ""]);

  // Tab takes the first offer.
  await page.keyboard.type("union all select * from visit_r", { delay: 20 });
  await expect(offers).toContainText("visit_requests");
  await page.keyboard.press("Tab");
  await expect
    .poll(lines)
    .toEqual(["select * from visits", "union all select * from visit_requests"]);

  // Chosen with the arrows, Enter takes it.
  await page.keyboard.press("Enter");
  await page.keyboard.type("union all select * from visit_r", { delay: 20 });
  await expect(offers).toContainText("visit_requests");
  await page.keyboard.press("ArrowDown");
  await expect(offers.locator(".monaco-list-row.focused")).toHaveCount(1);
  await page.keyboard.press("Enter");
  await expect
    .poll(lines)
    .toEqual([
      "select * from visits",
      "union all select * from visit_requests",
      "union all select * from visit_requests",
    ]);
});

for (const [width, height] of [
  [768, 1024],
  [390, 844],
] as const) {
  test(`at ${width} px, in dark, the editor and its settings fit the width @pipelines`, async ({
    browser,
  }) => {
    const narrow = await (await browser.newContext({ viewport: { width, height } })).newPage();
    await signInAs(narrow, "operator");
    await pinTheme(narrow, "dark");
    await narrow.goto(
      `${link}/pipelines/edit/sales/weekly_totals_for_each_shop_and_each_kind_of_order`,
    );
    await expect(checksPass(narrow)).toBeVisible();
    // Narrower than the rail's column, its settings are a tab under the SQL (#679).
    const settings = await modelTab(narrow, "Settings");
    await expect(settings.getByRole("region", { name: "How it updates" })).toBeVisible();
    const sideways = await narrow.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(sideways).toBeLessThanOrEqual(0);
    await narrow.context().close();
  });
}

test("a query is saved as a model from Queries' Save, in the pipeline picked, and the query stays as it was (#678) @pipelines", async () => {
  await page.goto(`${link}/queries`);
  await typeSql('select day, sum(amount) as total\nfrom "shop/orders"\ngroup by day');
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByRole("menuitem", { name: /^Save as a model…/ }).click();
  const dialog = page.getByRole("dialog", { name: "Save as a model" });
  await expect(dialog).toContainText('from "shop/orders"');
  // It reads no model's table, so no pipeline is guessed: one is picked.
  await expect(dialog.getByLabel("Pipeline")).toHaveValue("");
  await dialog.getByLabel("Pipeline").selectOption("sales");
  await dialog.getByLabel("Name").fill("from_a_query");
  await expect(dialog).toContainText("The query stays as it is.");
  await dialog.getByRole("button", { name: "Create draft and open" }).click();
  await expect(page).toHaveURL(/\/pipelines\/edit\/sales\/from_a_query$/);
  await expect(checksPass(page)).toBeVisible();
  const made = await call(page, "GET", `${W}/drafts/sales/from_a_query`);
  expect(made.body.sql).toContain('from "shop/orders"');
  expect(made.body.writeMode).toBeUndefined();
  expect(made.body.reads).toBeUndefined();
  // No query was saved by it.
  expect((await call(page, "GET", `${W}/queries`)).items).toHaveLength(0);
});
