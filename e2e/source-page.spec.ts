import { createRequire } from "node:module";
import { signInAs } from "./as.ts";
import { expect, type Page, test } from "./test.ts";
import { expectNoAxeViolations } from "./visual.ts";

// The `pg` of the database package: a source is a table in somebody else's database.
// biome-ignore lint/suspicious/noExplicitAny: a client used for a few statements
const pg: any = createRequire(new URL("../packages/db/package.json", import.meta.url).pathname)(
  "pg",
);

/**
 * A data source's page (#599): a column an extract copies is retyped in the source, a worker
 * reads the table again, and before any run the change is said on the source's page (at the top
 * and on its table, with its history), on its pipeline's page and in the editor of the model
 * downstream it breaks, in the same words.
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

test("a change in a source that breaks a model is shown on the source's page, its pipeline's page and the model's editor before the next run (#599) @sources @pipelines", async ({
  browser,
}) => {
  test.setTimeout(300_000);
  test.skip(
    !process.env.E2E_SOURCE_URL,
    "A data source is somebody else's database: set E2E_SOURCE_URL to a Postgres to read.",
  );
  const url = new URL(process.env.E2E_SOURCE_URL as string);
  const table = `e2e_fees_${stamp}`;
  const page = await (
    await browser.newContext({ viewport: { width: 1440, height: 900 } })
  ).newPage();
  await signInAs(page, "operator");
  const tenant = await call(page, "POST", "/tenants", {
    slug: `sources-${stamp}`,
    name: "Sources",
    addCreator: true,
  });
  const dev = await call(page, "POST", `/tenants/${tenant.id}/workspaces`, {
    slug: "dev",
    name: "Dev",
    type: "dev",
  });
  const W = `/tenants/${tenant.id}/workspaces/${dev.id}`;
  const link = `/t/${tenant.id}/workspaces/${dev.id}`;
  const client = new pg.Client({ connectionString: process.env.E2E_SOURCE_URL });
  await client.connect();
  try {
    await client.query(
      `create table ${table} (visit_no integer primary key, fee numeric(8,2) not null)`,
    );
    await client.query(`insert into ${table} values (1, 12.50), (2, 30)`);
    await call(page, "PUT", `${W}/drafts/billing`, {
      kind: "data_source",
      schemaVersion: 1,
      create: true,
      body: { connector: "postgres" },
    });
    await call(page, "POST", `${W}/changes/deploy`, { paths: ["billing"] });
    await call(page, "PUT", `${W}/data-source-bindings/billing`, {
      config: {
        host: url.hostname,
        port: Number(url.port || 5432),
        database: url.pathname.slice(1),
        user: decodeURIComponent(url.username),
      },
      password: decodeURIComponent(url.password),
    });
    // An extract of the table, and a model downstream that compares its fee with a number.
    await call(page, "PUT", `${W}/drafts/fees/copy`, {
      kind: "model",
      schemaVersion: 1,
      create: true,
      body: {
        extract: { source: "billing", table, columns: ["visit_no", "fee"] },
        writeMode: "replace",
      },
    });
    await call(page, "PUT", `${W}/drafts/fees/dear`, {
      kind: "model",
      schemaVersion: 1,
      create: true,
      body: { sql: 'select visit_no from "fees/copy" where fee > 20\n', writeMode: "replace" },
    });
    await call(page, "POST", `${W}/changes/deploy`, {});

    // The fee becomes text in the source, and a worker reads the table again.
    await client.query(`alter table ${table} alter column fee type text using fee::text`);
    await expect
      .poll(
        async () => {
          await call(page, "POST", `${W}/data-source-reads/billing`, { table }).catch(() => null);
          return (await call(page, "GET", `${W}/data-source-schemas/billing`)).findings.length;
        },
        { timeout: 120_000, intervals: [5_000] },
      )
      .toBeGreaterThan(0);

    // The source's page says it at the top, with the extract and the model it breaks to open.
    await page.goto(`${link}/sources/billing`);
    const top = page.getByRole("region", { name: "Changes that break an extract" });
    await expect(top.locator('[data-finding="extract"]')).toContainText("it breaks fees/copy");
    await expect(top.getByRole("link", { name: "Open fees/dear" })).toBeVisible();
    // On its table, and in its schema and history.
    const tables = page.getByRole("navigation", { name: "Tables of this source" });
    await tables.getByRole("button", { name: new RegExp(`\\b${table}\\b`) }).click();
    await expect(tables.getByText("A change breaks an extract")).toBeVisible();
    await page.getByRole("button", { name: "Schema and history" }).click();
    await expect(page).toHaveURL(/view=schema/);
    const history = page.getByRole("region", { name: `History of ${table}` });
    await expect(history.locator('[data-weight="breaks"]').first()).toBeVisible();
    await expectNoAxeViolations(page, "a source's schema with a change that breaks an extract");
    // Survives a reload.
    await page.reload();
    await expect(page.getByRole("region", { name: `History of ${table}` })).toBeVisible();
    // Its extracts, with what is downstream.
    await page.getByRole("button", { name: /^Extracts/ }).click();
    await expect(
      page.getByRole("region", { name: `Extracts of ${table}` }).getByText("A change breaks it"),
    ).toBeVisible();

    // Its pipeline's page and the model's editor say the same.
    await page.goto(`${link}/pipelines/p/fees?view=list`);
    await expect(page.getByText(/it breaks fees\/copy/).first()).toBeVisible();
    await page.goto(`${link}/pipelines/edit/fees/dear`);
    await expect(page.locator('[data-finding="breaks"]')).toBeVisible({ timeout: 30_000 });
  } finally {
    await client.query(`drop table if exists ${table}`);
    await client.end();
    await page.context().close();
  }
});
