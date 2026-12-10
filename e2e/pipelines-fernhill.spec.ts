import { signInAs } from "./as.ts";
import { fernhillRows, fernhillTenant } from "./fernhill.ts";
import { checksPass, doneWith, modelSheet, modelTab } from "./model-editor.ts";
import { expect, type Page, test } from "./test.ts";

/**
 * The release's "done when" (#412, #410): Fernhill's revenue pipeline, written once in the
 * repository (`examples/fernhill/platform/revenue/`, deployed and run by the seed) and once in the
 * console here, by Maya in the sandbox, in a folder of this run's own, gives the same tables: the
 * same columns and the same rows. Then a clinic the daily model's test does not accept is given an
 * invoice, both pipelines run, and in both the test fails, the daily table keeps the rows it had,
 * and the summary that reads it is blocked and keeps its rows too.
 *
 * The console's pipeline is made as a person makes one: New model on Build › Pipelines, the SQL
 * typed into the editor, the write mode, its key and the tests chosen in the drawer, saved, then
 * deployed and run with what reads it from the graph. The repository's is read back from the
 * workspace, as it was deployed from the files.
 */

const TENANT = fernhillTenant();
const SANDBOX = process.env.E2E_FERNHILL_SANDBOX ?? "sandbox";
const OWNER = "maya.brooks@fernhill.example";
const stamp = Date.now().toString(36);
/** The console's pipeline: a folder of this run's own, so a run again never meets the last. */
const FOLDER = `e2e_${stamp}`;
const REPO = "revenue";
const DAILY = "daily_by_clinic";
const SUMMARY = "clinic_summary";
const CLINIC = `e2e-${stamp}`;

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

test.describe.configure({ mode: "serial" });

let page: Page;
let W: string;
let L: string;
/** What the failing test's step added, taken away again at the end. */
const added: { clinic?: string; invoice?: string } = {};

type Row = Record<string, unknown>;

/** Every row of a table, without what the platform gives each row, in one order. */
async function rowsOf(table: string): Promise<Row[]> {
  const rows: Row[] = [];
  let cursor: string | undefined;
  do {
    const found = await call(
      page,
      "GET",
      `${W}/rows/${table}?limit=500${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
    );
    for (const { id: _id, created_at: _c, updated_at: _u, ...rest } of found.items as Row[]) {
      rows.push(rest);
    }
    cursor = found.nextCursor ?? undefined;
  } while (cursor);
  const key = (row: Row) => `${row.day ?? ""}|${row.clinic}`;
  return rows.sort((a, b) => key(a).localeCompare(key(b)));
}

/** A table's columns as its page lists them: name and type, in order. */
async function columnsOf(table: string) {
  const found = await call(page, "GET", `${W}/tables/${table}`);
  return (found.columns as { name: string; type: string; status: string }[])
    .filter((one) => one.status === "active")
    .map((one) => `${one.name}:${one.type}`);
}

/** Runs a model and what reads it, as the API does, and waits for the run to end. */
async function runToEnd(model: string) {
  const { pipelineRun } = await call(page, "POST", `${W}/models/run`, { model, downstream: true });
  return waitFor(pipelineRun.id);
}

async function waitFor(id: string) {
  for (let tries = 0; tries < 240; tries += 1) {
    const found = await call(page, "GET", `${W}/pipeline-runs/${id}`);
    if (found.pipelineRun.status !== "running") {
      return Object.fromEntries(
        (found.modelRuns as { path: string; status: string }[]).map((one) => [
          one.path,
          one.status,
        ]),
      ) as Record<string, string>;
    }
    await page.waitForTimeout(250);
  }
  throw new Error(`The pipeline run ${id} did not end in a minute.`);
}

/** Puts SQL in the editor in place of what is there, as pasting it would: as it is, lines and all. */
async function pasteSql(text: string) {
  const editor = page.locator(".monaco-editor").first();
  await editor.click();
  await page.keyboard.press("ControlOrMeta+A");
  await page.evaluate((text) => navigator.clipboard.writeText(text), text);
  await page.keyboard.press("ControlOrMeta+V");
}

/** Chooses one more value in a field of several (the key, a test's columns). */
async function pick(within: ReturnType<Page["locator"]>, label: string, value: string) {
  const field = within.getByLabel(label, { exact: true });
  await field.click();
  await page.getByRole("option", { name: value, exact: true }).click();
  await page.keyboard.press("Escape");
}

test.beforeAll(async ({ browser }) => {
  test.setTimeout(120_000);
  page = await (
    await browser.newContext({
      viewport: { width: 1440, height: 900 },
      permissions: ["clipboard-read", "clipboard-write"],
    })
  ).newPage();
  await signInAs(page, OWNER);
  const tenants = await call(page, "GET", `/tenants?search=${TENANT}&limit=200`);
  const tenant = tenants.items.find((one: { slug: string }) => one.slug === TENANT);
  test.skip(!tenant, `No tenant ${TENANT}: set up the Fernhill example first.`);
  const workspaces = (await call(page, "GET", `/tenants/${tenant.id}/workspaces`)).items;
  const sandbox = workspaces.find((one: { slug: string }) => one.slug === SANDBOX);
  test.skip(!sandbox, "Fernhill's sandbox workspace is needed.");
  W = `/tenants/${tenant.id}/workspaces/${sandbox.id}`;
  L = `/t/${tenant.id}/workspaces/${sandbox.id}`;
});

test.afterAll(async () => {
  test.setTimeout(120_000);
  if (!page) return;
  // What the failing test's step added goes, and both pipelines are built again from what is left,
  // so the next spec on this Fernhill finds the revenue tables fresh.
  if (added.invoice) await call(page, "DELETE", `${W}/row/${added.invoice}/invoices`);
  if (added.clinic) await call(page, "DELETE", `${W}/row/${added.clinic}/clinics`);
  if (added.clinic) await runToEnd(`${REPO}/${DAILY}`).catch(() => undefined);
  // The console's pipeline is removed: its tables are retired with their rows, as a removed
  // model's are.
  const paths = [`${FOLDER}/${SUMMARY}`, `${FOLDER}/${DAILY}`];
  for (const path of paths) {
    await call(page, "DELETE", `${W}/drafts/${path}`).catch(() => undefined);
    await call(page, "PUT", `${W}/drafts/${path}`, {
      kind: "model",
      schemaVersion: 1,
      body: {},
      deleted: true,
    }).catch(() => undefined);
  }
  await call(page, "POST", `${W}/changes/deploy`, { paths }).catch(() => undefined);
  await page.context().close();
});

test("Fernhill's revenue pipeline written in the console gives the same tables as the one in the repository @pipelines @fernhill", async () => {
  test.setTimeout(240_000);
  const daily = (await call(page, "GET", `${W}/resources/${REPO}/${DAILY}`)).body;
  const summary = (await call(page, "GET", `${W}/resources/${REPO}/${SUMMARY}`)).body;

  // The daily model, from Build › Pipelines.
  await page.goto(`${L}/pipelines`);
  await page
    .getByRole("link", { name: "New model" })
    .or(page.getByRole("button", { name: "New model" }))
    .first()
    .click();
  await expect(page.getByRole("heading", { name: "New model" })).toBeVisible();
  await page.getByLabel("Pipeline", { exact: true }).selectOption("+new");
  await page.getByLabel("Folder", { exact: true }).fill(FOLDER);
  await page.getByLabel("Name").fill(DAILY);
  await page.getByLabel("Reads").selectOption("invoices");
  await page.getByRole("button", { name: "Make the model" }).click();
  await expect(page).toHaveURL(new RegExp(`/pipelines/edit/${FOLDER}/${DAILY}$`));

  await pasteSql(daily.sql);
  const reads = page.getByRole("list", { name: "Tables it reads" });
  await expect(reads.getByRole("link", { name: "clinics" })).toBeVisible();
  await expect(checksPass(page)).toBeVisible();
  const updates = await modelSheet(page, "how it updates");
  await updates.getByLabel("Write mode").selectOption("merge");
  // A merge is offered a column as its key: the key is chosen, day and clinic.
  const chips = updates.getByRole("button", { name: /^Remove (?!test|schedule)\w+$/ });
  while ((await chips.count()) > 0) await chips.first().click();
  await pick(updates, "Key", "day");
  await pick(updates, "Key", "clinic");
  await doneWith(updates);
  // Its tests are a tab under the SQL (#679).
  const drawer = await modelTab(page, "Tests");
  for (const _ of daily.tests) await drawer.getByRole("button", { name: "Add a test" }).click();
  const tests = drawer.getByRole("group");
  await tests.nth(0).getByLabel("Test").selectOption("not_null");
  await tests.nth(0).getByLabel("Column").selectOption("day");
  await tests.nth(1).getByLabel("Test").selectOption("unique");
  await pick(tests.nth(1), "Columns", "clinic");
  await tests.nth(2).getByLabel("Test").selectOption("accepted_values");
  await tests.nth(2).getByLabel("Column").selectOption("clinic");
  await tests.nth(2).getByLabel("Values").fill("northside, riverside, hilltop");
  await page.keyboard.press("ControlOrMeta+S");
  await expect(page.getByText(`${FOLDER}/${DAILY} is saved as a draft.`)).toBeVisible();

  // The summary, in the same pipeline, reading the daily model's table by its path.
  await page.goto(`${L}/pipelines/new?folder=${FOLDER}`);
  await expect(page.getByLabel("Pipeline", { exact: true })).toHaveValue(FOLDER);
  await page.getByLabel("Name").fill(SUMMARY);
  await page.getByRole("button", { name: "Make the model" }).click();
  await expect(page).toHaveURL(new RegExp(`/pipelines/edit/${FOLDER}/${SUMMARY}$`));
  await pasteSql(summary.sql.replace(`"${REPO}/${DAILY}"`, `"${FOLDER}/${DAILY}"`));
  // The check has caught up with the SQL once it lists the table it reads.
  await expect(reads.getByRole("link", { name: `${FOLDER}/${DAILY}` })).toBeVisible();
  await expect(checksPass(page)).toBeVisible();
  await modelTab(page, "Tests");
  for (const _ of summary.tests) await drawer.getByRole("button", { name: "Add a test" }).click();
  await tests.nth(0).getByLabel("Column").selectOption("clinic");
  await tests.nth(1).getByLabel("Test").selectOption("unique");
  // A unique test starts on the column the test had: clinic, the summary's first.
  await expect(tests.nth(1).getByRole("button", { name: "Remove clinic" })).toBeVisible();
  await page.keyboard.press("ControlOrMeta+S");
  await expect(page.getByText(`${FOLDER}/${SUMMARY} is saved as a draft.`)).toBeVisible();

  // What the console saved is what the repository's files say, but for the folder.
  const drafted = {
    daily: (await call(page, "GET", `${W}/drafts/${FOLDER}/${DAILY}`)).body,
    summary: (await call(page, "GET", `${W}/drafts/${FOLDER}/${SUMMARY}`)).body,
  };
  const same = (body: Row) => ({
    sql: String(body.sql).trim(),
    writeMode: body.writeMode ?? "replace",
    mergeKey: body.mergeKey ?? null,
    tests: body.tests,
  });
  expect(same(drafted.daily)).toEqual(same(daily));
  expect(same(drafted.summary)).toEqual({
    ...same(summary),
    sql: same(summary).sql.replace(`"${REPO}/${DAILY}"`, `"${FOLDER}/${DAILY}"`),
  });

  await call(page, "POST", `${W}/changes/deploy`, {
    paths: [`${FOLDER}/${DAILY}`, `${FOLDER}/${SUMMARY}`],
    message: "The revenue pipeline, written in the console",
  });

  // Both are run with what reads them from the graph, the repository's again too, so both read
  // the invoices as they are now.
  for (const folder of [FOLDER, REPO]) {
    await page.goto(`${L}/pipelines/p/${folder}`);
    await page
      .getByTestId("pipeline-graph")
      .locator(`.react-flow__node[data-id="${folder}/${DAILY}"]`)
      .click();
    const chosen = page.getByRole("complementary", { name: "The model chosen" });
    await chosen.getByRole("button", { name: "Run with what reads it…" }).click();
    const sheet = page.getByRole("dialog", { name: "Run with what reads it" });
    await sheet.getByRole("button", { name: /Run 2 models/ }).click();
    await expect(page.getByText("Started a run of 2 models.")).toBeVisible();
    const href = await page.getByRole("link", { name: "Open the run" }).getAttribute("href");
    const id = /pipeline-runs\/([0-9a-f-]{36})$/.exec(href ?? "")?.[1];
    expect(id, "the run's address").toBeTruthy();
    expect(await waitFor(id as string)).toEqual({
      [`${folder}/${DAILY}`]: "succeeded",
      [`${folder}/${SUMMARY}`]: "succeeded",
    });
    // The cards say so without a reload: built, and with rows. The repository's daily model
    // has a schedule, which the sandbox's paused triggers hold, so it says Paused, not Fresh.
    const graph = page.getByTestId("pipeline-graph");
    for (const model of [DAILY, SUMMARY]) {
      await expect(
        graph.locator(`.react-flow__node[data-id="${folder}/${model}"]`),
      ).toHaveAttribute("aria-label", /, (Fresh|Paused), \d[\d,]* rows?$/, { timeout: 30_000 });
    }
  }

  // The same tables: the same columns, and the same rows.
  for (const model of [DAILY, SUMMARY]) {
    expect(await columnsOf(`${FOLDER}/${model}`)).toEqual(await columnsOf(`${REPO}/${model}`));
    const mine = await rowsOf(`${FOLDER}/${model}`);
    expect(mine.length).toBeGreaterThan(0);
    expect(mine).toEqual(await rowsOf(`${REPO}/${model}`));
  }
});

test("a failing test keeps the previous rows, in the repository's pipeline and the console's alike @pipelines @fernhill", async () => {
  test.setTimeout(180_000);
  const before: Record<string, Row[]> = {};
  for (const folder of [REPO, FOLDER]) {
    for (const model of [DAILY, SUMMARY]) {
      before[`${folder}/${model}`] = await rowsOf(`${folder}/${model}`);
    }
  }

  // A fourth clinic, which the daily model's accepted_values test does not list, bills a visit.
  const { client } = await fernhillRows((path) => call(page, "GET", path), W);
  const owner = client("C-1001");
  added.clinic = (
    await call(page, "POST", `${W}/rows/clinics`, {
      code: CLINIC,
      name: `Eastside ${stamp}`,
      phone: "503-555-0199",
      address: "1 Test Street, Portland",
    })
  ).items[0].id;
  added.invoice = (
    await call(page, "POST", `${W}/rows/invoices`, {
      number: `INV-E2E-${stamp}`,
      client: owner.id,
      clinic: added.clinic,
      total: 4200,
      issued_on: "2026-01-05",
    })
  ).items[0].id;

  for (const folder of [REPO, FOLDER]) {
    expect(await runToEnd(`${folder}/${DAILY}`)).toEqual({
      [`${folder}/${DAILY}`]: "tests_failed",
      [`${folder}/${SUMMARY}`]: "blocked",
    });
    for (const model of [DAILY, SUMMARY]) {
      expect(await rowsOf(`${folder}/${model}`)).toEqual(before[`${folder}/${model}`]);
    }
  }

  // The console says so, for both: on the graph, and on the daily table's Tests tab with the row
  // that broke the test.
  for (const folder of [REPO, FOLDER]) {
    await page.goto(`${L}/pipelines/p/${folder}`);
    const graph = page.getByTestId("pipeline-graph");
    await expect(graph.locator(`.react-flow__node[data-id="${folder}/${DAILY}"]`)).toHaveAttribute(
      "aria-label",
      /Tests failing/,
    );
    await expect(
      graph.locator(`.react-flow__node[data-id="${folder}/${SUMMARY}"]`),
    ).toHaveAttribute("aria-label", /Blocked/);
    await page.goto(`${L}/tables/${folder}/${DAILY}?view=tests`);
    await expect(page.getByText("Tests failing").first()).toBeVisible();
    await expect(page.getByText(CLINIC).first()).toBeVisible();
  }
});

test("Fernhill's derived tables refuse a row from a person, and say what builds them @pipelines @fernhill", async () => {
  const refused = await page.evaluate(async (path) => {
    const response = await fetch(`/api/v1${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ clinic: "northside", day: "2026-01-05", invoices: 1 }),
    });
    return { status: response.status, body: await response.json() };
  }, `${W}/rows/${REPO}/${DAILY}`);
  expect(refused.status).toBe(409);
  expect(refused.body.code).toBe("derived_table");
  expect(refused.body.detail).toContain(`${REPO}/${DAILY}`);

  await page.goto(`${L}/tables/${REPO}/${SUMMARY}`);
  await expect(page.getByRole("heading", { level: 1, name: `${REPO}/${SUMMARY}` })).toBeVisible();
  const facts = page.getByRole("region", { name: "About this derived table" });
  await expect(facts).toContainText("In the repository");
  await expect(facts.getByRole("link", { name: `${REPO}/${SUMMARY}` })).toBeVisible();
  await expect(page.getByText("Change the model, not the rows.").first()).toBeVisible();
  await expect(page.getByRole("button", { name: /add row/i })).toHaveCount(0);
});
