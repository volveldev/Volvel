import { signInAs } from "./as.ts";
import { fernhillRows, fernhillTenant } from "./fernhill.ts";
import {
  addTest,
  checksPass,
  createAndOpen,
  doneWith,
  inNewPipeline,
  modelSheet,
  modelTab,
  newModelDialog,
  pickUpdates,
  segment,
  setKey,
} from "./model-editor.ts";
import { CODE_EDITOR, expect, type Page, test } from "./test.ts";

/**
 * The release's "done when" (#412, #410): Fernhill's revenue pipeline, written once in the
 * repository (`examples/fernhill/platform/revenue/`, deployed and run by the seed) and once in the
 * console here, by Maya in the sandbox, in a folder of this run's own, gives the same tables: the
 * same columns and the same rows. Then a clinic the daily model's test does not accept is given an
 * invoice, both pipelines run, and in both the test fails, the daily table keeps the rows it had,
 * and the summary that reads it is blocked and keeps its rows too.
 *
 * The console's pipeline is made as a person makes one: New model on Build › Pipelines, the SQL
 * typed into the editor, what it holds under its name, how it updates and when it runs in their
 * popovers, its columns, tests and who sees its rows on their tabs, and the pipeline's
 * description on its page; saved, then deployed and run with what reads it from the pipeline's
 * page. Every key the console wrote is the repository's, and so is its folder.yaml (#686, #760). Then
 * each is checked as a person on its Access tab. The repository's is read back from the
 * workspace, as it was deployed from the files.
 */

const TENANT = fernhillTenant();
const SANDBOX = process.env.E2E_FERNHILL_SANDBOX ?? "sandbox";
const OWNER = "maya.brooks@fernhill.example";
const stamp = Date.now().toString(36);
/** The console's pipeline: one of this run's own, so a run again never meets the last. */
const FOLDER = `e2e_${stamp}`;
const REPO = "revenue";
const DAILY = "daily_by_clinic";
const SUMMARY = "clinic_summary";
const CLINIC = `e2e-${stamp}`;
/**
 * The repository's revenue has a sub-pipeline too (#768): `forecast/next_month` reads the daily
 * figures, and the parent's `outlook` reads it back. The console's pipeline has the two models only.
 */
const READERS: Record<string, string[]> = {
  [REPO]: [SUMMARY, "forecast/next_month", "outlook"],
};
/** The models a run of a pipeline's daily model and what reads it runs. */
const readersOf = (folder: string) => READERS[folder] ?? [SUMMARY];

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
  const editor = page.locator(CODE_EDITOR).first();
  await editor.click();
  await page.keyboard.press("ControlOrMeta+A");
  await page.evaluate((text) => navigator.clipboard.writeText(text), text);
  await page.keyboard.press("ControlOrMeta+V");
}

/** Puts text in a code field in place of what is there, as pasting it would. */
async function pasteInto(field: ReturnType<Page["locator"]>, text: string) {
  await field.focus();
  await page.keyboard.press("ControlOrMeta+A");
  await page.evaluate((text) => navigator.clipboard.writeText(text), text);
  await page.keyboard.press("ControlOrMeta+V");
}

/** Says what the model's table holds, under its name. */
async function describeModel(text: string) {
  await page
    .getByRole("button", { name: "What this table holds: Say what this table holds" })
    .click();
  const field = page.getByRole("textbox", { name: "What this table holds" });
  await field.fill(text);
  await field.press("Enter");
  await expect(
    page.getByRole("button", { name: /^What this table holds: .+ Change it$/ }),
  ).toBeVisible();
}

/** Adds a schedule in When it runs, as its cron line and its time zone. */
async function addSchedule(when: ReturnType<Page["locator"]>, cron: string, zone: string) {
  await when.getByRole("button", { name: "Schedule", exact: true }).click();
  const schedule = when
    .getByRole("listitem")
    .filter({ has: page.getByRole("group", { name: "Every" }) });
  await segment(schedule, "Every", "Cron");
  await schedule.getByRole("textbox", { name: "Cron line" }).fill(cron);
  const field = schedule.getByRole("combobox", { name: "Time zone" });
  // Each zone is offered with its name: "Pacific · America/Los_Angeles".
  await field.fill(zone);
  await page.getByRole("option", { name: new RegExp(`${zone}$`) }).click();
  await expect(field).toHaveValue(new RegExp(`${zone}$`));
  // Closed, it reads as its sentence.
  await schedule.getByRole("button", { expanded: true }).first().click();
}

/** Who sees its rows (#684): Rules decide, from the example "clinic is one of their groups". */
async function ruleOfGroups() {
  const access = await modelTab(page, "Access");
  await access.getByText("Rules decide", { exact: true }).click();
  await access.getByRole("button", { name: "clinic is one of their groups" }).click();
  await expect(access).toContainText("A reader sees a row when its");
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
  const paths = [`${FOLDER}/${SUMMARY}`, `${FOLDER}/${DAILY}`, `${FOLDER}/folder`];
  for (const path of paths) {
    await call(page, "DELETE", `${W}/drafts/${path}`).catch(() => undefined);
    await call(page, "PUT", `${W}/drafts/${path}`, {
      kind: path === `${FOLDER}/folder` ? "folder" : "model",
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
  // New model (#678): SQL, in a new pipeline, named; what it reads comes from the SQL.
  const dialog = page.getByRole("dialog", { name: /^New model/ });
  await expect(dialog).toBeVisible();
  await inNewPipeline(page, dialog, FOLDER);
  await dialog.getByLabel("Name").fill(DAILY);
  await createAndOpen(page, dialog, `${FOLDER}/${DAILY}`);

  await pasteSql(daily.sql);
  const reads = page.getByRole("list", { name: "Tables it reads" });
  await expect(reads.getByRole("link", { name: "clinics" })).toBeVisible();
  await expect(checksPass(page)).toBeVisible();
  // What it holds, under its name (#679).
  await describeModel(daily.description);
  const updates = await modelSheet(page, "how it updates");
  await pickUpdates(updates, "Update rows by key");
  // A merge is offered a column as its key: the key is picked from its chips, day and clinic.
  await setKey(updates, ["day", "clinic"]);
  await doneWith(updates);
  // When it runs (#681): the repository's two schedules, in Pacific time, and stale after.
  expect(daily.triggers.map((one: Row) => one.type)).toEqual(["schedule", "schedule"]);
  const when = await modelSheet(page, "when it runs");
  for (const trigger of daily.triggers as { cron: string; timezone: string }[]) {
    await addSchedule(when, trigger.cron, trigger.timezone);
  }
  expect(daily.freshness).toEqual({ withinSeconds: 7200 });
  await when.getByLabel("Stale after", { exact: true }).fill("2");
  await expect(when.getByLabel("Stale after, in")).toHaveValue("3600");
  await doneWith(when);
  // Its columns (#682): what each holds, from the Columns tab once a preview has said them, and
  // which shows a row.
  await page
    .getByRole("button", { name: /^Preview/ })
    .first()
    .click();
  // The preview's answer makes its tab wider and moves the others: a click on its way to Columns
  // would land on Preview.
  await expect(page.getByRole("tab", { name: /^Preview.* rows · / })).toBeVisible({
    timeout: 30_000,
  });
  const columns = await modelTab(page, "Columns");
  await expect(columns.getByRole("rowheader", { name: "paid_cents" })).toBeVisible({
    timeout: 30_000,
  });
  for (const [column, about] of Object.entries(
    daily.columns as Record<string, { description: string }>,
  )) {
    await columns.getByRole("button", { name: `Say what one row of it holds: ${column}` }).click();
    await columns.getByRole("textbox").fill(about.description);
    await columns.getByRole("textbox").press("Enter");
  }
  expect(daily.display).toBe("clinic");
  await columns.getByRole("radio", { name: "Show a row as clinic" }).check();
  await expect(page.getByText("4 of 5 described")).toBeVisible();
  // Its tests are a tab under the SQL (#679), each picked from + Test (#683).
  expect(daily.tests.map((one: Row) => one.type)).toEqual([
    "not_null",
    "unique",
    "accepted_values",
    "sql",
  ]);
  await addTest(page, "Not empty", (form) => form.getByLabel("Column").selectOption("day"));
  await addTest(page, "Unique", async (form) => {
    await pick(form, "Columns, taken together", "day");
    await pick(form, "Columns, taken together", "clinic");
  });
  await addTest(page, "One of", async (form) => {
    await form.getByLabel("Column").selectOption("clinic");
    await form.getByLabel("Add values").fill("northside, riverside, hilltop");
    await form.getByLabel("Add values").press("Enter");
  });
  // The SQL test is written in place and tried on the preview before it is added (#683, #669).
  const sqlTest = daily.tests[3] as { name: string; description: string; sql: string };
  await addTest(page, "SQL", async (form) => {
    await form.getByLabel("Name", { exact: true }).fill(sqlTest.name);
    await form.getByLabel("Says", { exact: true }).fill(sqlTest.description);
    await pasteInto(form.getByRole("textbox", { name: /^SQL of the test/ }), sqlTest.sql);
    await form.getByRole("button", { name: "Try it" }).click();
    await expect(form).toContainText("0 rows break it", { timeout: 30_000 });
  });
  // Who sees its rows (#684): the example rule, a clinic's group sees its clinic's rows.
  await ruleOfGroups();
  await page.keyboard.press("ControlOrMeta+S");
  await expect(page.getByText(`${FOLDER}/${DAILY} is saved as a draft.`)).toBeVisible();

  // The summary, in the same pipeline, reading the daily model's table by its path.
  const next = await newModelDialog(page, `${L}/pipelines/new?folder=${FOLDER}`);
  await expect(next.getByRole("heading", { name: `New model in ${FOLDER}` })).toBeVisible();
  await next.getByLabel("Name").fill(SUMMARY);
  await createAndOpen(page, next, `${FOLDER}/${SUMMARY}`);
  await pasteSql(summary.sql.replace(`"${REPO}/${DAILY}"`, `"${FOLDER}/${DAILY}"`));
  // The check has caught up with the SQL once it lists the table it reads.
  await expect(reads.getByRole("link", { name: `${FOLDER}/${DAILY}` })).toBeVisible();
  await expect(checksPass(page)).toBeVisible();
  await describeModel(summary.description);
  expect(summary.tests.map((one: Row) => one.type)).toEqual(["not_null", "unique"]);
  await addTest(page, "Not empty", (form) => form.getByLabel("Column").selectOption("clinic"));
  await addTest(page, "Unique", (form) => pick(form, "Columns, taken together", "clinic"));
  await ruleOfGroups();
  await page.keyboard.press("ControlOrMeta+S");
  await expect(page.getByText(`${FOLDER}/${SUMMARY} is saved as a draft.`)).toBeVisible();

  // The pipeline's description, on its page: a draft of its folder's folder.yaml (#668, #676, #760).
  const described = (await call(page, "GET", `${W}/resources/${REPO}/folder`)).body;
  await page.goto(`${L}/pipelines/p/${FOLDER}`);
  await page
    .getByRole("button", { name: "The pipeline's description: Say what this pipeline is for" })
    .click();
  const field = page.getByRole("textbox", { name: "The pipeline's description" });
  await field.fill(described.description);
  await field.press("Enter");
  await expect(
    page.getByRole("button", { name: /^The pipeline's description: Adds up each clinic's/ }),
  ).toBeVisible();

  // What the console saved is what the repository's files say, but for the pipeline's name.
  const drafted = {
    daily: (await call(page, "GET", `${W}/drafts/${FOLDER}/${DAILY}`)).body,
    summary: (await call(page, "GET", `${W}/drafts/${FOLDER}/${SUMMARY}`)).body,
    pipeline: (await call(page, "GET", `${W}/drafts/${FOLDER}/folder`)).body,
  };
  const same = (body: Row) => ({
    description: body.description,
    sql: String(body.sql).trim(),
    writeMode: body.writeMode ?? "replace",
    mergeKey: body.mergeKey ?? null,
    triggers: body.triggers ?? null,
    freshness: body.freshness ?? null,
    columns: body.columns ?? null,
    display: body.display ?? null,
    rules: body.rules ?? null,
    tests: body.tests,
  });
  expect(same(drafted.daily)).toEqual(same(daily));
  expect(same(drafted.summary)).toEqual({
    ...same(summary),
    sql: same(summary).sql.replace(`"${REPO}/${DAILY}"`, `"${FOLDER}/${DAILY}"`),
  });
  // The repository's folder file also gives the folder an icon and an order, which a description
  // written on the pipeline's page does not.
  expect(drafted.pipeline).toEqual({ description: described.description });

  await call(page, "POST", `${W}/changes/deploy`, {
    paths: [`${FOLDER}/${DAILY}`, `${FOLDER}/${SUMMARY}`, `${FOLDER}/folder`],
    message: "The revenue pipeline, written in the console",
  });

  // Both are run with what reads them from their pipeline's page, the repository's again too, so
  // both read the invoices as they are now.
  for (const folder of [FOLDER, REPO]) {
    await page.goto(`${L}/pipelines/p/${folder}?model=${encodeURIComponent(`${folder}/${DAILY}`)}`);
    await page.getByRole("button", { name: `Run ${folder}/${DAILY}` }).click();
    await page.getByRole("menuitem", { name: /Run it and what reads it/ }).click();
    const sheet = page.getByRole("dialog", { name: "Run it and what reads it" });
    const count = 1 + readersOf(folder).length;
    await sheet.getByRole("button", { name: new RegExp(`Run ${count} models`) }).click();
    await expect(page.getByText(`Started a run of ${count} models.`)).toBeVisible();
    const href = await page.getByRole("link", { name: "Open the run" }).getAttribute("href");
    const id = /pipeline-runs\/([0-9a-f-]{36})$/.exec(href ?? "")?.[1];
    expect(id, "the run's address").toBeTruthy();
    expect(await waitFor(id as string)).toEqual(
      Object.fromEntries(
        [DAILY, ...readersOf(folder)].map((model) => [`${folder}/${model}`, "succeeded"]),
      ),
    );
    // The cards say so without a reload: built, and with rows. The repository's daily model
    // has a schedule, which the sandbox's paused triggers hold, so it says Paused, not Fresh.
    for (const model of [DAILY, SUMMARY]) {
      await expect(page.locator(`[data-model-card="${folder}/${model}"]`)).toContainText(
        /(Fresh|Paused)\s*\d[\d,]* rows?/,
        { timeout: 30_000 },
      );
    }
  }

  // The same tables: the same columns, and the same rows.
  for (const model of [DAILY, SUMMARY]) {
    expect(await columnsOf(`${FOLDER}/${model}`)).toEqual(await columnsOf(`${REPO}/${model}`));
    const mine = await rowsOf(`${FOLDER}/${model}`);
    expect(mine.length).toBeGreaterThan(0);
    expect(mine).toEqual(await rowsOf(`${REPO}/${model}`));
  }

  // Who sees its rows, checked as a person (#684, #670): Jess, at Northside's front desk, sees
  // the same share of the rows in both, from the Access tab a link opens (#686).
  const seen: string[] = [];
  for (const folder of [FOLDER, REPO]) {
    await page.goto(`${L}/pipelines/edit/${folder}/${DAILY}?tab=access`);
    const access = page.getByRole("tabpanel", { name: /^Access/ });
    await access.getByRole("combobox", { name: "Check as" }).click();
    await page.getByRole("option", { name: /^Jess Morgan/ }).click();
    // "sees 1 of 3 clinics, 49 of 139 rows."
    const answer = /sees \d+ of \d+ clinics, [\d,]+ of [\d,]+ rows/;
    await expect(access).toContainText(answer, { timeout: 30_000 });
    const text = ((await access.textContent()) ?? "").replace(/\s+/g, " ");
    seen.push(answer.exec(text)?.[0] ?? "");
  }
  expect(seen[0]).toMatch(/sees 1 of 3 clinics, [1-9][\d,]* of [\d,]+ rows/);
  expect(seen[0]).toBe(seen[1]);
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
      ...Object.fromEntries(readersOf(folder).map((model) => [`${folder}/${model}`, "blocked"])),
    });
    for (const model of [DAILY, SUMMARY]) {
      expect(await rowsOf(`${folder}/${model}`)).toEqual(before[`${folder}/${model}`]);
    }
  }

  // The console says so, for both: on its pipeline's page, and on the daily table's Tests tab
  // with the row that broke the test.
  for (const folder of [REPO, FOLDER]) {
    await page.goto(`${L}/pipelines/p/${folder}`);
    await expect(page.locator(`[data-model-card="${folder}/${DAILY}"]`)).toContainText(
      "Tests failing",
    );
    await expect(page.locator(`[data-model-card="${folder}/${SUMMARY}"]`)).toContainText("Blocked");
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
