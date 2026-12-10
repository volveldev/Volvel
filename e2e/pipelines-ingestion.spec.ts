import { signInAs } from "./as.ts";
import { fernhillTenant } from "./fernhill.ts";
import { checksPass, doneWith, modelSheet, modelTab } from "./model-editor.ts";
import { expect, type Locator, type Page, test } from "./test.ts";

/**
 * The 0.11 release's "done when" (#413, #532): Fernhill's ingestion pipeline, written once in the
 * repository (`examples/fernhill/platform/vetbase/`, `supplies/` and `practice/clinic_hours`,
 * deployed and run by the seed) and once in the console here, by Maya in the sandbox, in a folder
 * of this run's own, gives the same tables. It is:
 *
 * - an extract of the old records' `visit` table, read on a worker, its local times named
 *   (`vetbase/visits`);
 * - a model of it counted by day, read incrementally and partitioned by month
 *   (`vetbase/daily_visits`), backfilled over a range;
 * - a code model landing VetSupply's orders as JSON (`supplies/vetsupply_orders`), flattened in
 *   SQL (`supplies/order_lines`);
 * - a history of the clinics' opening hours (`practice/clinic_hours`).
 *
 * Then a test each of the extract, the code model and the history does not pass fails their runs,
 * and each table keeps the rows it had.
 *
 * Where the old records are not set up, the sandbox has `vetbase/` without its tables (#574), and
 * the spec walks the rest.
 */

const TENANT = fernhillTenant();
const SANDBOX = process.env.E2E_FERNHILL_SANDBOX ?? "sandbox";
const OWNER = "maya.brooks@fernhill.example";
const stamp = Date.now().toString(36);
/** The console's pipeline: a folder of this run's own, so a run again never meets the last. */
const FOLDER = `e2e_ingest_${stamp}`;
/** The repository's model, and the console's of the same name. */
const MODELS = {
  visits: "vetbase/visits",
  daily: "vetbase/daily_visits",
  orders: "supplies/vetsupply_orders",
  lines: "supplies/order_lines",
  hours: "practice/clinic_hours",
} as const;
type Name = keyof typeof MODELS;
const mine = (name: Name) => `${FOLDER}/${MODELS[name].split("/")[1]}`;
/** The VetSupply stand-in's history: the same 180 orders on every start, VSD-800000 on. */
const IN_HISTORY = (orderId: unknown) => String(orderId) < "VSD-800180";

// biome-ignore lint/suspicious/noExplicitAny: answers are inspected freely
type Any = any;
type Row = Record<string, unknown>;

const call = (page: Page, method: string, path: string, body?: unknown): Promise<Any> =>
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
/** Whether `vetbase/` can run: only where the old records are set up in the sandbox (#574). */
let vetbase = false;
/** The models this run made, removed at the end. */
const made: string[] = [];

/** Every row of a table, without what the platform gives each row, in one order. */
async function rowsOf(table: string, without: string[] = []): Promise<Row[]> {
  const rows: Row[] = [];
  let cursor: string | undefined;
  do {
    const found = await call(
      page,
      "GET",
      `${W}/rows/${table}?limit=500${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
    );
    for (const row of found.items as Row[]) {
      const kept = { ...row };
      for (const name of ["id", "created_at", "updated_at", ...without]) delete kept[name];
      rows.push(kept);
    }
    cursor = found.nextCursor ?? undefined;
  } while (cursor);
  return rows.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
}

/** A table's columns as its page lists them: name and type, in order. */
async function columnsOf(table: string) {
  const found = await call(page, "GET", `${W}/tables/${table}`);
  return (found.columns as { name: string; type: string; status: string }[])
    .filter((one) => one.status === "active")
    .map((one) => `${one.name}:${one.type}`);
}

/** Runs a model (and, asked, what reads it) and waits for the run to end: each path's status. */
async function runToEnd(model: string, ask: Row = {}) {
  const { pipelineRun } = await call(page, "POST", `${W}/models/run`, { model, ...ask });
  for (let tries = 0; tries < 720; tries += 1) {
    const found = await call(page, "GET", `${W}/pipeline-runs/${pipelineRun.id}`);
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
  throw new Error(`The pipeline run of ${model} did not end in three minutes.`);
}

/** Puts text in the first editor in place of what is there, as pasting it would. */
async function paste(text: string) {
  const editor = page.locator(".monaco-editor").first();
  await editor.click();
  await page.keyboard.press("ControlOrMeta+A");
  await page.evaluate((text) => navigator.clipboard.writeText(text), text);
  await page.keyboard.press("ControlOrMeta+V");
}

/** Chooses one more value in a field of several (the key, the columns a history tracks). */
async function pick(within: Locator, label: string, value: string) {
  const field = within.getByLabel(label, { exact: true });
  await field.click();
  await page.getByRole("option", { name: value, exact: true }).click();
  await page.keyboard.press("Escape");
}

/** Takes away the key's chips, which a merge or a history starts with. */
async function clearKey(drawer: Locator) {
  const chips = drawer.getByRole("button", { name: /^Remove (?!test|schedule)\w+$/ });
  while ((await chips.count()) > 0) await chips.first().click();
}

const repository = async (name: Name) =>
  (await call(page, "GET", `${W}/resources/${MODELS[name]}`)).body as Row;

/** The console's draft of a model, with `extra` set: what the console saved, completed. */
async function complete(path: string, extra: Row) {
  const draft = await call(page, "GET", `${W}/drafts/${path}`);
  await call(page, "PUT", `${W}/drafts/${path}`, {
    kind: "model",
    schemaVersion: 1,
    body: { ...draft.body, ...extra },
    revision: draft.revision,
  });
}

/** New model on Build › Pipelines, in this run's folder: made, and its editor open. */
async function newModel(name: Name, options: { language?: string; reads?: string } = {}) {
  const path = mine(name);
  const first = made.length === 0;
  const query = new URLSearchParams({
    ...(first ? {} : { folder: FOLDER }),
    ...(options.language ? { language: options.language } : {}),
  });
  await page.goto(`${L}/pipelines/new${query.size ? `?${query}` : ""}`);
  await expect(page.getByRole("heading", { name: "New model" })).toBeVisible();
  if (first) {
    await page.getByLabel("Pipeline", { exact: true }).selectOption("+new");
    await page.getByLabel("Folder", { exact: true }).fill(FOLDER);
  } else {
    await expect(page.getByLabel("Pipeline", { exact: true })).toHaveValue(FOLDER);
  }
  await page.getByLabel("Name").fill(path.split("/")[1] as string);
  if (options.reads) await page.getByLabel("Reads").selectOption(options.reads);
  await page.getByRole("button", { name: "Make the model" }).click();
  await expect(page).toHaveURL(new RegExp(`/pipelines/edit/${path}$`));
  made.push(path);
}

/** How the model updates: its part of the rail, opened in its sheet (#679). */
const updates = () => modelSheet(page, "how it updates");

async function save(path: string) {
  await page.keyboard.press("ControlOrMeta+S");
  await expect(page.getByText(`${path} is saved as a draft.`)).toBeVisible();
}

/** What a model is, for comparing the console's with the repository's. */
const shape = (body: Row) => ({
  sql: typeof body.sql === "string" ? body.sql.trim() : undefined,
  code: (body.source as { code?: string } | undefined)?.code?.trim(),
  extract: body.extract,
  writeMode: body.writeMode ?? "replace",
  mergeKey: body.mergeKey ?? null,
  history: body.history ?? null,
  // A lookback left out is a day: the console leaves the default out, a file may say it.
  incremental: body.incremental ? { lookback: "1 day", ...(body.incremental as Row) } : null,
  partition: body.partition ?? null,
  tests: body.tests ?? [],
});

/** The repository's SQL, reading this run's folder in place of the repository's. */
const ours = (sql: string) =>
  Object.keys(MODELS).reduce(
    (text, name) => text.replaceAll(`"${MODELS[name as Name]}"`, `"${mine(name as Name)}"`),
    sql,
  );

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
  const graph = await call(page, "GET", `${W}/models/graph`);
  vetbase =
    graph.models.find((one: { path: string }) => one.path === MODELS.visits)?.source?.setUp ===
    true;
});

test.afterAll(async () => {
  test.setTimeout(120_000);
  if (!page) return;
  // The console's pipeline is removed: its tables are retired with their rows, as a removed
  // model's are. A model never deployed (a run that stopped early) has only its draft to drop.
  const deployed: string[] = [];
  for (const path of made) {
    await call(page, "DELETE", `${W}/drafts/${path}`).catch(() => undefined);
    const there = await call(page, "GET", `${W}/resources/${path}`).then(
      () => true,
      () => false,
    );
    if (!there) continue;
    deployed.push(path);
    await call(page, "PUT", `${W}/drafts/${path}`, {
      kind: "model",
      schemaVersion: 1,
      body: {},
      deleted: true,
    }).catch(() => undefined);
  }
  if (deployed.length > 0) {
    await call(page, "POST", `${W}/changes/deploy`, { paths: deployed }).catch(() => undefined);
  }
  await page.context().close();
});

test("Fernhill's ingestion pipeline written in the console gives the same tables as the one in the repository @pipelines @fernhill", async () => {
  test.setTimeout(600_000);

  // The history of the clinics' hours: Keep each version, keyed on the clinic, opening a version
  // when the hours change.
  const hours = await repository("hours");
  await newModel("hours", { reads: "clinics" });
  await paste(String(hours.sql));
  await expect(checksPass(page)).toBeVisible();
  let drawer = await updates();
  await drawer.getByLabel("Write mode").selectOption("history");
  await clearKey(drawer);
  await pick(drawer, "Key", "clinic");
  for (const column of (hours.history as { track: string[] }).track) {
    await pick(drawer, "Opens a version when these change", column);
  }
  await doneWith(drawer);
  await save(mine("hours"));
  await complete(mine("hours"), { tests: hours.tests });

  // The code model: VetSupply's orders landed whole, merged on the order's ID.
  const orders = await repository("orders");
  await newModel("orders", { language: "typescript" });
  await paste(String((orders.source as { code: string }).code));
  // The output's columns come from the saved code, read by a worker.
  await save(mine("orders"));
  const columns = await modelTab(page, "Columns");
  await expect(columns.getByRole("list", { name: "Its columns" })).toContainText("payload", {
    timeout: 90_000,
  });
  drawer = await updates();
  await drawer.getByLabel("Write mode").selectOption("merge");
  await clearKey(drawer);
  await pick(drawer, "Key", "order_id");
  await doneWith(drawer);
  await save(mine("orders"));
  await complete(mine("orders"), { uses: orders.uses, tests: orders.tests });

  // Its lines, flattened in SQL from the code model's table.
  const lines = await repository("lines");
  await call(page, "POST", `${W}/changes/deploy`, { paths: [mine("orders")] });
  expect(await runToEnd(mine("orders"))).toEqual({ [mine("orders")]: "succeeded" });
  await newModel("lines");
  await paste(ours(String(lines.sql)));
  const reads = page.getByRole("list", { name: "Tables it reads" });
  await expect(reads.getByRole("link", { name: mine("orders") })).toBeVisible();
  await expect(checksPass(page)).toBeVisible();
  await save(mine("lines"));
  await complete(mine("lines"), { tests: lines.tests });

  const pairs: Name[] = ["hours", "orders", "lines"];
  if (vetbase) {
    // The extract: VetBase's visits, from New model › Extract from a data source, merged on
    // VetBase's own key, its local times read as Pacific, reading only the rows changed since.
    const visits = await repository("visits");
    await page.goto(`${L}/pipelines/new?language=extract&source=old-records&folder=${FOLDER}`);
    await expect(page.getByRole("radio", { name: "Extract from a data source" })).toBeChecked();
    // The tables come from a worker: read them if no worker has yet.
    const tables = page.getByRole("navigation", { name: "Tables of old-records" });
    if (!(await tables.isVisible())) {
      await page.getByRole("button", { name: /^Read the tables/ }).click();
    }
    await tables.getByRole("button", { name: /\bvisit\b/ }).click({ timeout: 90_000 });
    await expect(page.getByLabel("Pipeline", { exact: true })).toHaveValue(FOLDER);
    await page.getByLabel("Name").fill("visits");
    await page.getByLabel("Write mode").selectOption("merge");
    await page.getByRole("button", { name: "Make the model" }).click();
    await expect(page).toHaveURL(new RegExp(`/pipelines/edit/${mine("visits")}$`));
    made.push(mine("visits"));
    const copied = page.getByRole("region", { name: "Its columns from the source" });
    // Volvel adds an updated_at of its own: the source's starts as changed_at.
    await expect(copied.getByLabel("Name of updated_at in the table")).toHaveValue("changed_at");
    for (const column of ["seen_at", "updated_at"]) {
      await copied.getByLabel(`Time zone of ${column}`).fill("America/Los_Angeles");
    }
    drawer = await updates();
    await drawer.getByLabel("Each run reads").selectOption("new");
    await drawer.getByLabel("By", { exact: true }).selectOption("changed_at");
    await doneWith(drawer);
    await save(mine("visits"));
    await complete(mine("visits"), { tests: visits.tests });
    await call(page, "POST", `${W}/changes/deploy`, { paths: [mine("visits")] });
    expect(await runToEnd(mine("visits"))).toEqual({ [mine("visits")]: "succeeded" });

    // Its count by day: read only new rows, by day, looking back two days.
    const daily = await repository("daily");
    await newModel("daily");
    await paste(ours(String(daily.sql)));
    await expect(reads.getByRole("link", { name: mine("visits") })).toBeVisible();
    await expect(checksPass(page)).toBeVisible();
    drawer = await updates();
    await drawer.getByLabel("Each run reads").selectOption("new");
    await drawer.getByLabel("By", { exact: true }).selectOption("day");
    await drawer.getByLabel("Looking back", { exact: true }).fill("2");
    // Partitioned by month: each run rewrites whole months.
    await drawer.getByLabel("Partitions", { exact: true }).selectOption("month");
    await doneWith(drawer);
    await save(mine("daily"));
    await complete(mine("daily"), {
      rules: daily.rules,
      tests: daily.tests,
    });
    pairs.push("visits", "daily");
  }

  // What the console saved is what the repository's files say, but for the folder.
  for (const name of pairs) {
    const drafted = await call(page, "GET", `${W}/drafts/${mine(name)}`).catch(() => undefined);
    const body = (drafted ?? (await call(page, "GET", `${W}/resources/${mine(name)}`))).body;
    const theirs = shape(await repository(name));
    expect(shape(body), name).toEqual({ ...theirs, sql: theirs.sql && ours(theirs.sql) });
  }

  const drafted: string[] = [];
  for (const name of pairs) {
    const draft = await call(page, "GET", `${W}/drafts/${mine(name)}`).catch(() => undefined);
    if (draft) drafted.push(mine(name));
  }
  await call(page, "POST", `${W}/changes/deploy`, {
    paths: drafted,
    message: "Fernhill's ingestion pipeline, written in the console",
  });

  // Both are run, the repository's again too, so both read the sources as they are now.
  for (const at of [(name: Name) => MODELS[name], mine]) {
    if (vetbase) {
      expect(await runToEnd(at("visits"), { downstream: true })).toEqual({
        [at("visits")]: "succeeded",
        [at("daily")]: "succeeded",
      });
    }
    expect(await runToEnd(at("orders"), { downstream: true })).toEqual({
      [at("orders")]: "succeeded",
      [at("lines")]: "succeeded",
    });
    expect(await runToEnd(at("hours"))).toEqual({ [at("hours")]: "succeeded" });
  }

  // The same tables: the same columns, and the same rows. The orders are those of the stand-in's
  // history, which every start gives the same; when a row was read, and when a version began, are
  // the run's own.
  const without: Partial<Record<Name, string[]>> = {
    orders: ["received_at"],
    hours: ["valid_from", "valid_to"],
  };
  const kept = (name: Name, rows: Row[]) =>
    name === "orders" || name === "lines"
      ? rows.filter((row) => IN_HISTORY(row.order_id))
      : name === "hours"
        ? rows.filter((row) => row.is_current === true)
        : rows;
  for (const name of pairs) {
    expect(await columnsOf(mine(name)), name).toEqual(await columnsOf(MODELS[name]));
    const console_ = kept(name, await rowsOf(mine(name), without[name]));
    expect(console_.length, name).toBeGreaterThan(0);
    expect(console_, name).toEqual(kept(name, await rowsOf(MODELS[name], without[name])));
  }
});

test("a backfill of a range rewrites its months in both pipelines, and they stay the same @pipelines @fernhill", async () => {
  test.skip(!vetbase, "The old records are not set up, so Fernhill's vetbase pipeline cannot run.");
  test.setTimeout(300_000);
  const range = { from: "2023-03-01", to: "2023-04-30" };
  for (const path of [MODELS.daily, mine("daily")]) {
    // A partitioned model is backfilled a partition at a time: another slice is refused.
    const refused = await page.evaluate(
      async ([path, body]) => {
        const response = await fetch(`/api/v1${path}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        });
        return { status: response.status, text: await response.text() };
      },
      [`${W}/models/run`, { model: path, range, slice: "week" }] as const,
    );
    expect(refused.status).toBeGreaterThanOrEqual(400);
    expect(refused.text).toContain("is partitioned by month");

    expect(await runToEnd(path, { range, slice: "month" })).toEqual({
      [path]: "succeeded",
    });
    const partitions = await call(
      page,
      "GET",
      `${W}/models/${path}/partitions?from=${range.from}&to=${range.to}`,
    );
    const states = JSON.stringify(partitions);
    expect(states).toContain("succeeded");
    expect(states).not.toContain("failed");
  }
  expect(await rowsOf(mine("daily"))).toEqual(await rowsOf(MODELS.daily));

  // The table's Partitions tab says so: March and April, each Succeeded.
  await page.goto(`${L}/tables/${mine("daily")}?view=partitions`);
  // It opens on the last two years; 2023 is a page older.
  await page.getByRole("button", { name: /^Older: January 2023 to/ }).click();
  const grid = page.getByRole("grid", { name: `Partitions of ${mine("daily")}` });
  for (const month of ["March 2023", "April 2023"]) {
    await expect(grid.getByLabel(new RegExp(`, ${month}, Succeeded$`))).toBeVisible();
  }
});

test("a test an extract, a code model or a history does not pass fails its run, and its table keeps the rows it had @pipelines @fernhill", async () => {
  test.setTimeout(420_000);
  // A value list of one of the table's values: a row the run writes with another breaks it.
  const failing: [Name, string][] = [
    ["orders", "order_id"],
    ["hours", "clinic"],
    ...(vetbase ? ([["visits", "status"]] as [Name, string][]) : []),
  ];
  for (const [name, column] of failing) {
    const path = mine(name);
    const before = await rowsOf(path);
    const one = before[0]?.[column];
    expect(one, `${path} has rows`).toBeDefined();
    const deployed = (await call(page, "GET", `${W}/resources/${path}`)).body;
    await call(page, "PUT", `${W}/drafts/${path}`, {
      kind: "model",
      schemaVersion: 1,
      body: {
        ...deployed,
        tests: [
          ...(deployed.tests ?? []),
          { type: "accepted_values", column, values: [String(one)] },
        ],
      },
      first: true,
    });
    await call(page, "POST", `${W}/changes/deploy`, { paths: [path] });
    // A history tests the versions its run opens: another clinic's Saturday hours change, so that
    // a run opens a version for it, which the test does not accept.
    let undo: (() => Promise<unknown>) | undefined;
    if (name === "hours") {
      const clinics = (await call(page, "GET", `${W}/rows/clinics?limit=50`)).items as Row[];
      const other = clinics.find((row) => row.code !== one) as Row;
      const was = other.saturday_closes ?? null;
      await call(page, "PATCH", `${W}/row/${other.id}/clinics`, {
        saturday_closes: was === "11:00" ? "11:30" : "11:00",
      });
      undo = () => call(page, "PATCH", `${W}/row/${other.id}/clinics`, { saturday_closes: was });
    }
    try {
      // The extract reads only new rows: a full refresh has it meet every value again. The code
      // model reads every order at each run, and writes each again.
      const ask = name === "visits" ? { full: true } : {};
      expect(await runToEnd(path, ask), path).toEqual({ [path]: "tests_failed" });
      expect(await rowsOf(path), path).toEqual(before);
    } finally {
      await undo?.();
    }
  }

  // The history's table says its tests are failing.
  await page.goto(`${L}/tables/${mine("hours")}?view=tests`);
  await expect(page.getByText("Tests failing").first()).toBeVisible();
});
