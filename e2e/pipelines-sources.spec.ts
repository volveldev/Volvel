import {
  createTestMssql,
  createTestMysql,
  type TestSourceDatabase,
} from "../packages/db/src/testing-sources.ts";
import { signInAs } from "./as.ts";
import { fernhillTenant } from "./fernhill.ts";
import { checksPass, doneWith, modelSheet } from "./model-editor.ts";
import { expect, type Locator, type Page, test } from "./test.ts";

/**
 * The 0.12 release's "done when" (#414, #602): Fernhill's pipeline over the two kinds of database
 * 0.12 adds, written once in the repository (`examples/fernhill/platform/vetsupply/` and `lab/`,
 * deployed and run by the seed) and once in the console here, by Maya in the sandbox, in a folder
 * of this run's own, gives the same tables. It is:
 *
 * - two extracts of VetSupply's MySQL catalog, which Volvel reaches itself, each read
 *   incrementally by the time a row changed, its times without a zone named (`vetsupply/products`,
 *   `vetsupply/prices`), and a SQL model setting each clinic's stock beside them
 *   (`vetsupply/stock_prices`);
 * - an extract of Riverside's lab results on SQL Server, which only the clinic's worker reaches,
 *   run by the seed from the image volvel/worker (`lab/results`), and a SQL model setting each
 *   result beside its pet (`lab/pet_results`), with a backfill of last month through that worker.
 *
 * Then a column an extract copies is dropped, on a MySQL and on a SQL Server read through the
 * clinic's worker, and before any run the change is said on the source's page, the graph and the
 * extract's editor; the run then fails.
 *
 * Where a source is not set up (no MySQL, SQL Server or Docker where the seed ran), its pipeline
 * was left out of the deploy, and its part here is skipped.
 */

const TENANT = fernhillTenant();
const SANDBOX = process.env.E2E_FERNHILL_SANDBOX ?? "sandbox";
const OWNER = "maya.brooks@fernhill.example";
const stamp = Date.now().toString(36);
/** The console's pipeline: a folder of this run's own, so a run again never meets the last. */
const FOLDER = `e2e_sources_${stamp}`;
const MODELS = {
  prices: "vetsupply/prices",
  products: "vetsupply/products",
  stock: "vetsupply/stock_prices",
  results: "lab/results",
  pets: "lab/pet_results",
} as const;
type Name = keyof typeof MODELS;
const mine = (name: Name) => `${FOLDER}/${MODELS[name].split("/")[1]}`;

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
/** Which of the two sources the seed set up in the sandbox. */
const setUp = { vetsupply: false, lab: false };
/** The models this run made, removed at the end. */
const made: string[] = [];
/** The data sources this run declared and bound, removed at the end. */
const declared: string[] = [];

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
    for (const row of found.items as Row[]) {
      const kept = { ...row };
      for (const name of ["id", "created_at", "updated_at"]) delete kept[name];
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

async function save(path: string) {
  await page.keyboard.press("ControlOrMeta+S");
  await expect(page.getByText(`${path} is saved as a draft.`)).toBeVisible();
}

/** The folder is made by the first model of this run; the others find it chosen. */
async function chooseFolder() {
  const pipeline = page.getByLabel("Pipeline", { exact: true });
  if (made.length === 0) {
    await pipeline.selectOption("+new");
    await page.getByLabel("Folder", { exact: true }).fill(FOLDER);
  } else {
    await expect(pipeline).toHaveValue(FOLDER);
  }
}

/**
 * New model › Extract from a data source, as a person makes one: the source's table chosen from
 * what a worker read, merged on the table's key, every time without a zone named, and each run
 * reading only the rows changed since the last.
 */
async function newExtract(name: Name, source: string, table: string, zones: string[]) {
  const path = mine(name);
  await page.goto(
    `${L}/pipelines/new?language=extract&source=${source}${made.length ? `&folder=${FOLDER}` : ""}`,
  );
  await expect(page.getByRole("radio", { name: "Extract from a data source" })).toBeChecked();
  const tables = page.getByRole("navigation", { name: `Tables of ${source}` });
  if (!(await tables.isVisible())) {
    await page.getByRole("button", { name: /^Read the tables/ }).click();
  }
  await tables
    .getByRole("button", { name: new RegExp(`\\b${table}\\b`) })
    .click({ timeout: 90_000 });
  await chooseFolder();
  await page.getByLabel("Name").fill(path.split("/")[1] as string);
  await page.getByRole("combobox", { name: "How it updates" }).selectOption("merge");
  await page.getByRole("button", { name: "Make the model" }).click();
  await expect(page).toHaveURL(new RegExp(`/pipelines/edit/${path}$`));
  made.push(path);
  const copied = page.getByRole("region", { name: "Its columns from the source" });
  // Volvel adds an updated_at of its own: the source's starts as changed_at.
  await expect(copied.getByLabel("Name of updated_at in the table")).toHaveValue("changed_at");
  for (const column of zones) {
    await copied
      .getByLabel(`Time zone of ${column}`)
      .fill(source === "vetsupply" ? "America/Chicago" : "America/Los_Angeles");
  }
  const updates = await modelSheet(page, "how it updates");
  await updates.getByRole("radio", { name: "Only rows newer than…" }).check();
  await updates.getByLabel("By", { exact: true }).selectOption("changed_at");
  await doneWith(updates);
  await save(path);
}

/** New model on Build › Pipelines, in this run's folder: made, its SQL pasted and checked. */
async function newSqlModel(name: Name, sql: string, reads: string[]) {
  const path = mine(name);
  await page.goto(`${L}/pipelines/new?folder=${FOLDER}`);
  await expect(page.getByRole("heading", { name: "New model" })).toBeVisible();
  await chooseFolder();
  await page.getByLabel("Name").fill(path.split("/")[1] as string);
  await page.getByRole("button", { name: "Make the model" }).click();
  await expect(page).toHaveURL(new RegExp(`/pipelines/edit/${path}$`));
  made.push(path);
  await paste(sql);
  const list = page.getByRole("list", { name: "Tables it reads" });
  for (const table of reads) await expect(list.getByRole("link", { name: table })).toBeVisible();
  await expect(checksPass(page)).toBeVisible();
  await save(path);
}

/** What a model is, for comparing the console's with the repository's. */
const shape = (body: Row) => ({
  sql: typeof body.sql === "string" ? body.sql.trim() : undefined,
  extract: body.extract,
  writeMode: body.writeMode ?? "replace",
  mergeKey: body.mergeKey ?? null,
  // A lookback left out is a day: the console leaves the default out, a file may say it.
  incremental: body.incremental ? { lookback: "1 day", ...(body.incremental as Row) } : null,
  rules: body.rules ?? null,
  tests: body.tests ?? [],
});

/** The repository's SQL, reading this run's folder in place of the repository's. */
const ours = (sql: string) =>
  Object.keys(MODELS).reduce(
    (text, name) => text.replaceAll(`"${MODELS[name as Name]}"`, `"${mine(name as Name)}"`),
    sql,
  );

/** The first day and the last of the month before today's, in UTC. */
function lastMonth() {
  const now = new Date();
  const from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
  const to = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1) - 86_400_000);
  return { from: from.toISOString().slice(0, 10), to: to.toISOString().slice(0, 10) };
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
  const graph = await call(page, "GET", `${W}/models/graph`);
  const there = (path: string) =>
    graph.models.find((one: { path: string }) => one.path === path)?.source?.setUp === true;
  setUp.vetsupply = there(MODELS.products);
  setUp.lab = there(MODELS.results);
});

/**
 * Removes models this run made, deployed or not: a model never deployed (a run that stopped early)
 * has only its draft to drop. A broken pipeline is removed as soon as its test is done, so that the
 * next deploy is not refused for it.
 */
async function removeModels(paths: string[]) {
  const deployed: string[] = [];
  for (const path of paths) {
    const at = made.indexOf(path);
    if (at >= 0) made.splice(at, 1);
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
}

test.afterAll(async () => {
  test.setTimeout(120_000);
  if (!page) return;
  // The console's pipeline is removed: its tables are retired with their rows, as a removed
  // model's are.
  await removeModels([...made]);
  // The sources declared for the change: unbound, then removed.
  for (const path of declared) {
    await call(page, "DELETE", `${W}/data-source-bindings/${path}`).catch(() => undefined);
    await call(page, "PUT", `${W}/drafts/${path}`, {
      kind: "data_source",
      schemaVersion: 1,
      body: {},
      deleted: true,
    }).catch(() => undefined);
  }
  if (declared.length > 0) {
    await call(page, "POST", `${W}/changes/deploy`, { paths: declared }).catch(() => undefined);
  }
  await page.context().close();
});

test("Fernhill's MySQL and SQL Server pipeline written in the console gives the same tables as the one in the repository @sources @pipelines @fernhill", async () => {
  test.skip(
    !setUp.vetsupply && !setUp.lab,
    "Neither vetsupply nor lab is set up in the sandbox: the seed found no MySQL, SQL Server or Docker.",
  );
  test.setTimeout(600_000);
  const pairs: Name[] = [];

  if (setUp.vetsupply) {
    // VetSupply's prices and catalog, from its MySQL, which Volvel reaches itself.
    for (const [name, table, zones] of [
      ["prices", "price_change", ["effective_at", "updated_at"]],
      ["products", "product", ["updated_at"]],
    ] as [Name, string, string[]][]) {
      const theirs = await repository(name);
      await newExtract(name, "vetsupply", table, zones);
      await complete(mine(name), { tests: theirs.tests });
      await call(page, "POST", `${W}/changes/deploy`, { paths: [mine(name)] });
      expect(await runToEnd(mine(name)), name).toEqual({ [mine(name)]: "succeeded" });
      pairs.push(name);
    }
    // Each clinic's stock beside the catalog, reading both by their paths.
    const stock = await repository("stock");
    await newSqlModel("stock", ours(String(stock.sql)), [
      "inventory",
      mine("products"),
      mine("prices"),
    ]);
    await complete(mine("stock"), { rules: stock.rules, tests: stock.tests });
    pairs.push("stock");
  }

  if (setUp.lab) {
    // The lab's results, from the SQL Server only the clinic's worker reaches: its tables, as
    // that worker read them.
    const results = await repository("results");
    await newExtract("results", "lab", "result", ["taken_at", "updated_at"]);
    await complete(mine("results"), { tests: results.tests });
    await call(page, "POST", `${W}/changes/deploy`, { paths: [mine("results")] });
    expect(await runToEnd(mine("results"))).toEqual({ [mine("results")]: "succeeded" });
    const pets = await repository("pets");
    await newSqlModel("pets", ours(String(pets.sql)), [mine("results"), "pets", "clinics"]);
    await complete(mine("pets"), { rules: pets.rules, tests: pets.tests });
    pairs.push("results", "pets");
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
    message: "Fernhill's MySQL and SQL Server pipeline, written in the console",
  });

  // Both are run, the repository's again too, so both read the sources as they are now.
  for (const at of [(name: Name) => MODELS[name], mine]) {
    if (setUp.vetsupply) {
      expect(Object.values(await runToEnd(at("prices")))).toEqual(
        expect.arrayContaining(["succeeded"]),
      );
      expect(await runToEnd(at("products"), { downstream: true })).toEqual({
        [at("products")]: "succeeded",
        [at("stock")]: "succeeded",
      });
    }
    if (setUp.lab) {
      expect(await runToEnd(at("results"), { downstream: true })).toEqual({
        [at("results")]: "succeeded",
        [at("pets")]: "succeeded",
      });
    }
  }

  // The same tables: the same columns, and the same rows. When Volvel wrote a row is its own.
  for (const name of pairs) {
    expect(await columnsOf(mine(name)), name).toEqual(await columnsOf(MODELS[name]));
    const console_ = await rowsOf(mine(name));
    expect(console_.length, name).toBeGreaterThan(0);
    expect(console_, name).toEqual(await rowsOf(MODELS[name]));
  }

  // The lab's results are read by the clinic's worker, the run says so, and the source is only
  // read: its page names the pool.
  if (setUp.lab) {
    await page.goto(`${L}/sources/lab`);
    await expect(page.getByText("riverside-clinic").first()).toBeVisible();
    await expect(
      page.getByText(/^Reached only through a worker: read-only\./).first(),
    ).toBeVisible();
  }
});

test("a backfill of last month reads the lab through the clinic's worker, and both pipelines stay the same @sources @pipelines @fernhill", async () => {
  test.skip(
    !setUp.lab,
    "lab is not set up in the sandbox: the seed found no SQL Server or Docker.",
  );
  test.skip(!made.includes(mine("pets")), "The console's lab pipeline was not made.");
  test.setTimeout(300_000);
  const range = lastMonth();
  for (const path of [MODELS.results, mine("results")]) {
    const pets = path === MODELS.results ? MODELS.pets : mine("pets");
    expect(await runToEnd(path, { range, slice: "month", downstream: true })).toEqual({
      [path]: "succeeded",
      [pets]: "succeeded",
    });
    const runs = await call(page, "GET", `${W}/pipeline-runs?limit=1`);
    expect(runs.items[0].range).toEqual({ ...range, slice: "month" });
  }
  expect(await rowsOf(mine("pets"))).toEqual(await rowsOf(MODELS.pets));
  // The run log says it is a backfill of that month.
  await page.goto(`${L}/pipeline-runs`);
  await expect(page.getByText(/^Backfill, /).first()).toBeVisible();
});

/** A throwaway database's address, its user and password, and SQL to run there as its admin. */
interface Copy {
  db: TestSourceDatabase;
  path: string;
  extract: string;
  downstream: string;
}

/**
 * Declares a source of `connector` at `path`, binds it to `db` as its read-only user (through the
 * clinic's worker for `workers`), and deploys an extract of `table` and a model downstream that
 * reads the column `column` the test then drops. The source is read once, and the pipeline run.
 */
async function sourceWithPipeline(
  db: TestSourceDatabase,
  connector: "mysql" | "sqlserver",
  table: string,
  column: string,
  workers?: { host: string; port: number; pool: string },
): Promise<Copy> {
  const path = `e2e-${connector}-${stamp}`;
  await call(page, "PUT", `${W}/drafts/${path}`, {
    kind: "data_source",
    schemaVersion: 1,
    create: true,
    body: { connector },
  });
  await call(page, "POST", `${W}/changes/deploy`, { paths: [path] });
  declared.push(path);
  await call(page, "PUT", `${W}/data-source-bindings/${path}`, {
    connector,
    config:
      connector === "mysql"
        ? {
            host: db.host,
            port: db.port,
            database: db.database,
            user: db.readUser,
            tls: "encrypt",
          }
        : {
            host: workers?.host ?? db.host,
            port: workers?.port ?? db.port,
            database: db.database,
            signIn: { kind: "sql-login", user: db.readUser },
            tls: "encrypt",
          },
    password: db.readPassword,
    ...(workers ? { reach: "workers", pool: workers.pool } : {}),
  });
  // The tables, as a worker reads them: for a source only workers reach, the clinic's.
  await expect
    .poll(
      async () => {
        const read = await call(page, "GET", `${W}/data-source-reads/${path}`).catch(() => null);
        if (read?.items?.some((one: { name: string }) => one.name === table)) return true;
        await call(page, "POST", `${W}/data-source-reads/${path}`, {}).catch(() => null);
        return false;
      },
      { timeout: 120_000, intervals: [3_000] },
    )
    .toBe(true);
  const extract = `${FOLDER}/${connector}_copy`;
  const downstream = `${FOLDER}/${connector}_dear`;
  await call(page, "PUT", `${W}/drafts/${extract}`, {
    kind: "model",
    schemaVersion: 1,
    create: true,
    body: { extract: { source: path, table }, writeMode: "replace" },
  });
  await call(page, "PUT", `${W}/drafts/${downstream}`, {
    kind: "model",
    schemaVersion: 1,
    create: true,
    body: { sql: `select item_no from "${extract}" where ${column} > 20\n`, writeMode: "replace" },
  });
  made.push(extract, downstream);
  await call(page, "POST", `${W}/changes/deploy`, { paths: [extract, downstream] });
  expect(await runToEnd(extract, { downstream: true })).toEqual({
    [extract]: "succeeded",
    [downstream]: "succeeded",
  });
  return { db, path, extract, downstream };
}

/** Drops a column the extract copies, asks for a description, and waits for the finding. */
async function dropAndDescribe(copy: Copy, sql: string, table: string) {
  await copy.db.query(sql);
  await expect
    .poll(
      async () => {
        await call(page, "POST", `${W}/data-source-reads/${copy.path}`, { table }).catch(
          () => null,
        );
        return (await call(page, "GET", `${W}/data-source-schemas/${copy.path}`)).findings.length;
      },
      { timeout: 120_000, intervals: [5_000] },
    )
    .toBeGreaterThan(0);
}

/** The change is said before any run: on the source's page, on the graph, in the editors. */
async function changeIsSaid(copy: Copy) {
  await page.goto(`${L}/sources/${copy.path}`);
  const top: Locator = page.getByRole("region", { name: "Changes that break an extract" });
  await expect(top).toContainText(`it breaks ${copy.extract}`);
  await page.goto(`${L}/pipelines/p/${FOLDER}?view=list`);
  await expect(page.getByText(`it breaks ${copy.extract}`).first()).toBeVisible();
  await page.goto(`${L}/pipelines/edit/${copy.downstream}`);
  await expect(page.locator('[data-finding="breaks"]')).toBeVisible({ timeout: 30_000 });
  // The run that reads the source as it is now fails, and the table keeps its rows.
  const before = await rowsOf(copy.extract);
  const ran = await runToEnd(copy.extract, { downstream: true });
  expect(ran[copy.extract]).not.toBe("succeeded");
  expect(await rowsOf(copy.extract)).toEqual(before);
}

test("a column a MySQL extract copies is dropped, and the change is said on the source's page, the graph and the editor before the run fails @sources @pipelines @fernhill", async () => {
  test.skip(!process.env.E2E_MYSQL_URL, "Set E2E_MYSQL_URL to a MySQL 8.4 to read.");
  test.setTimeout(420_000);
  process.env.TEST_MYSQL_URL = process.env.E2E_MYSQL_URL;
  const db = await createTestMysql();
  try {
    await db.query(
      "CREATE TABLE product (item_no INT PRIMARY KEY, name VARCHAR(80) NOT NULL, list_price DECIMAL(9,2) NOT NULL, in_stock TINYINT(1) NOT NULL); INSERT INTO product VALUES (1, 'Isoflurane 250 mL', 64.10, 1), (2, 'Propofol 20 mL', 19.75, 0);",
    );
    const copy = await sourceWithPipeline(db, "mysql", "product", "list_price");
    await dropAndDescribe(copy, "ALTER TABLE product DROP COLUMN list_price", "product");
    await changeIsSaid(copy);
  } finally {
    await removeModels([`${FOLDER}/mysql_copy`, `${FOLDER}/mysql_dear`]);
    await db.drop();
  }
});

test("a column a SQL Server extract copies through the clinic's worker is dropped, and the change is said before the run fails @sources @pipelines @fernhill", async () => {
  test.skip(!process.env.E2E_MSSQL_URL, "Set E2E_MSSQL_URL to a SQL Server 2022 to read.");
  test.skip(!setUp.lab, "lab is not set up: the clinic's worker is not running.");
  test.setTimeout(420_000);
  process.env.TEST_MSSQL_URL = process.env.E2E_MSSQL_URL;
  // The clinic's worker knows the lab's server by a name only it has: a database of this test's
  // own on the same server is reached by that name, through that worker.
  const bindings = await call(page, "GET", `${W}/data-source-bindings`);
  const lab = bindings.items.find((one: { path: string }) => one.path === "lab");
  const db = await createTestMssql();
  try {
    await db.query(
      "CREATE TABLE dbo.result (item_no int PRIMARY KEY, test_code varchar(12) NOT NULL, value decimal(9,2) NOT NULL); INSERT INTO dbo.result VALUES (1, 'ALT', 88.40), (2, 'GLU', 12.10);",
    );
    const copy = await sourceWithPipeline(db, "sqlserver", "result", "value", {
      host: lab.config.host,
      port: lab.config.port,
      pool: "riverside-clinic",
    });
    await dropAndDescribe(copy, "ALTER TABLE dbo.result DROP COLUMN value", "result");
    await changeIsSaid(copy);
  } finally {
    await removeModels([`${FOLDER}/sqlserver_copy`, `${FOLDER}/sqlserver_dear`]);
    await db.drop();
  }
});
