import { type ChildProcess, spawn } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { signInAs } from "./as.ts";
import { expect, type Page, test } from "./test.ts";

// The `pg` of the database package: the source is a table in somebody else's database.
// biome-ignore lint/suspicious/noExplicitAny: a client used for a few statements
const pg: any = createRequire(new URL("../packages/db/package.json", import.meta.url).pathname)(
  "pg",
);

/**
 * A data source only workers reach (#594, decision 0024): bound as reached by workers of a pool of
 * its own, with a standalone worker of that pool started here. Its page browses the rows a worker
 * reads, read-only; a widget lists them; with the worker gone, the page says no worker of the pool
 * is online at once, naming the pool, and offers nothing that cannot work.
 */

const stamp = Date.now().toString(36);
const POOL = `clinic-${stamp}`;
const SOURCE = "clinic-records";
const TABLE = `e2e_wk_${stamp}`;
const WORKER_BIN = fileURLToPath(new URL("../packages/worker/dist/bin.js", import.meta.url));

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

test("a source only workers reach is browsed through its pool's worker, read-only, and says when none is online @sources", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(240_000);
  test.skip(
    !process.env.E2E_SOURCE_URL,
    "A data source is somebody else's database: set E2E_SOURCE_URL to a Postgres to read.",
  );
  const url = new URL(process.env.E2E_SOURCE_URL as string);
  const client = new pg.Client({ connectionString: process.env.E2E_SOURCE_URL });
  await client.connect();
  let worker: ChildProcess | undefined;
  const page = await (
    await browser.newContext({ viewport: { width: 1440, height: 900 } })
  ).newPage();
  try {
    await client.query(
      `create table ${TABLE} (id integer primary key, pet text not null, seen_at timestamptz)`,
    );
    await client.query(
      `insert into ${TABLE} values (1, 'Biscuit', '2026-03-05T08:30:00Z'), (2, 'Mango', '2026-03-06T09:00:00Z')`,
    );
    await signInAs(page, "operator");
    const tenant = await call(page, "POST", "/tenants", {
      slug: `clinic-${stamp}`,
      name: "Clinic",
      addCreator: true,
    });
    const dev = await call(page, "POST", `/tenants/${tenant.id}/workspaces`, {
      slug: "dev",
      name: "Dev",
      type: "dev",
    });
    const W = `/tenants/${tenant.id}/workspaces/${dev.id}`;
    const L = `/t/${tenant.id}/workspaces/${dev.id}`;
    await call(page, "PUT", `${W}/drafts/${SOURCE}`, {
      kind: "data_source",
      schemaVersion: 1,
      create: true,
      body: { connector: "postgres" },
    });
    await call(page, "POST", `${W}/changes/deploy`, { paths: [SOURCE] });
    const credential = await call(page, "POST", `/tenants/${tenant.id}/worker-credentials`, {
      name: "clinic",
      pool: POOL,
    });
    worker = spawn(process.execPath, [WORKER_BIN, "--url", baseURL as string], {
      env: { PATH: process.env.PATH ?? "", VOLVEL_WORKER_TOKEN: credential.token },
      stdio: "ignore",
    });
    await call(page, "PUT", `${W}/data-source-bindings/${SOURCE}`, {
      config: {
        host: url.hostname,
        port: Number(url.port || 5432),
        database: url.pathname.slice(1),
        user: decodeURIComponent(url.username),
      },
      password: decodeURIComponent(url.password),
      reach: "workers",
      pool: POOL,
    });

    // Its tables are what the worker read; its rows, what it reads as they are asked for.
    await page.goto(`${L}/sources/${SOURCE}?item=${TABLE}`);
    const rows = page.getByRole("grid", { name: `Rows of ${TABLE}` });
    await expect(rows.getByText("Biscuit")).toBeVisible({ timeout: 90_000 });
    await expect(rows.getByText("Mango")).toBeVisible();
    // Read-only, said once, and nothing offers to write.
    await expect(page.getByText("Reached only through a worker: read-only.")).toHaveCount(1);
    await expect(page.getByRole("button", { name: "Add row" })).toHaveCount(0);

    // A widget lists them through the same reads.
    const board = await call(page, "POST", `${W}/dashboards`, { title: "Clinic" });
    await call(page, "PUT", `${W}/dashboards/${board.id}`, {
      body: {
        widgets: [
          {
            id: "w",
            type: "core/table",
            at: { x: 0, y: 0, w: 12, h: 6 },
            data: {
              rows: {
                source: {
                  visual: {
                    table: `${SOURCE}/${TABLE}`,
                    columns: ["pet"],
                    sort: [{ by: "seen_at", descending: true }],
                  },
                },
              },
            },
          },
        ],
      },
    });
    await page.goto(`${L}/dashboards/${board.id}`);
    await expect(page.getByText("Mango")).toBeVisible({ timeout: 60_000 });

    // The worker gone, and its credential with it: no worker of the pool is online.
    worker.kill();
    worker = undefined;
    await call(page, "DELETE", `/tenants/${tenant.id}/worker-credentials/${credential.id}`);
    // Another read than those shared a moment ago, so it is asked anew.
    await page.goto(`${L}/sources/${SOURCE}?item=${TABLE}&sort=-pet`);
    // Said once, by the waiting piece, for the table list and the rows together (#600).
    const failed = page.getByRole("status").filter({ hasText: "No worker of" });
    await expect(failed).toContainText(`No worker of the "${POOL}" pool is online`, {
      timeout: 15_000,
    });
    await expect(page.locator('[data-worker-wait="no_worker"]')).toHaveCount(1);
    await expect(failed.getByRole("button", { name: "Try again" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Add row" })).toHaveCount(0);
  } finally {
    worker?.kill();
    await page.context().close();
    await client.query(`drop table if exists ${TABLE}`);
    await client.end();
  }
});

test("bound to a pool with no worker, the page, a widget and the Workers page say so; a worker started, the rows come @sources @operate", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(240_000);
  test.skip(
    !process.env.E2E_SOURCE_URL,
    "A data source is somebody else's database: set E2E_SOURCE_URL to a Postgres to read.",
  );
  const url = new URL(process.env.E2E_SOURCE_URL as string);
  const pool = `ward-${stamp}`;
  const table = `e2e_wl_${stamp}`;
  const client = new pg.Client({ connectionString: process.env.E2E_SOURCE_URL });
  await client.connect();
  let worker: ChildProcess | undefined;
  const page = await (
    await browser.newContext({ viewport: { width: 1440, height: 900 } })
  ).newPage();
  try {
    await client.query(`create table ${table} (id integer primary key, pet text not null)`);
    await client.query(`insert into ${table} values (1, 'Pepper')`);
    await signInAs(page, "operator");
    const tenant = await call(page, "POST", "/tenants", {
      slug: `ward-${stamp}`,
      name: "Ward",
      addCreator: true,
    });
    const dev = await call(page, "POST", `/tenants/${tenant.id}/workspaces`, {
      slug: "dev",
      name: "Dev",
      type: "dev",
    });
    const W = `/tenants/${tenant.id}/workspaces/${dev.id}`;
    const L = `/t/${tenant.id}/workspaces/${dev.id}`;
    await call(page, "PUT", `${W}/drafts/${SOURCE}`, {
      kind: "data_source",
      schemaVersion: 1,
      create: true,
      body: { connector: "postgres" },
    });
    await call(page, "POST", `${W}/changes/deploy`, { paths: [SOURCE] });
    // Bound to a pool no worker has ever served.
    await call(page, "PUT", `${W}/data-source-bindings/${SOURCE}`, {
      config: {
        host: url.hostname,
        port: Number(url.port || 5432),
        database: url.pathname.slice(1),
        user: decodeURIComponent(url.username),
      },
      password: decodeURIComponent(url.password),
      reach: "workers",
      pool,
    });

    // The list says which pool reads it, and that none of its workers has connected.
    await page.goto(`${L}/sources`);
    await expect(page.locator('[data-read-by="offline"]').first()).toContainText(
      `Read by workers of the "${pool}" pool · no worker has ever connected`,
    );
    // The page says it once, for the tables and the rows, and leads to the pool.
    await page.goto(`${L}/sources/${SOURCE}`);
    const said = page.locator('[data-worker-wait="no_worker"]');
    await expect(said).toHaveCount(1, { timeout: 15_000 });
    await expect(said).toContainText(`No worker of the "${pool}" pool is online`);
    await said.getByRole("link", { name: `the "${pool}" pool on Workers` }).click();
    // The Workers page, on the pool: it reads the source, and is marked as waited on.
    await expect(page).toHaveURL(new RegExp(`/workers\\?pool=${pool}$`));
    const row = page.getByRole("row").filter({ hasText: pool });
    await expect(row.getByRole("link", { name: SOURCE })).toBeVisible();
    await expect(row).toContainText("only through it");
    await expect(row).toContainText("No worker online");

    // A widget fed by it says the same words in its failed state.
    const board = await call(page, "POST", `${W}/dashboards`, { title: "Ward" });
    await call(page, "PUT", `${W}/dashboards/${board.id}`, {
      body: {
        widgets: [
          {
            id: "w",
            type: "core/table",
            at: { x: 0, y: 0, w: 12, h: 6 },
            data: {
              rows: { source: { visual: { table: `${SOURCE}/${table}`, columns: ["pet"] } } },
            },
          },
        ],
      },
    });
    await page.goto(`${L}/dashboards/${board.id}`);
    await expect(page.getByText(`No worker of the "${pool}" pool is online`)).toBeVisible({
      timeout: 15_000,
    });

    // A worker of the pool started: the rows come, and the page says one is online.
    const credential = await call(page, "POST", `/tenants/${tenant.id}/worker-credentials`, {
      name: "ward",
      pool,
    });
    worker = spawn(process.execPath, [WORKER_BIN, "--url", baseURL as string], {
      env: { PATH: process.env.PATH ?? "", VOLVEL_WORKER_TOKEN: credential.token },
      stdio: "ignore",
    });
    await expect
      .poll(
        async () =>
          (await call(page, "GET", `${W}/data-source-bindings`)).items.find(
            (one: { path: string }) => one.path === SOURCE,
          )?.workers?.online,
        { timeout: 60_000 },
      )
      .toBe(true);
    await page.goto(`${L}/sources/${SOURCE}`);
    await page.getByRole("button", { name: /Read the tables/ }).click();
    await page.goto(`${L}/sources/${SOURCE}?item=${table}`);
    await expect(
      page.getByRole("grid", { name: `Rows of ${table}` }).getByText("Pepper"),
    ).toBeVisible({ timeout: 90_000 });
    await expect(page.locator('[data-read-by="online"]')).toContainText("1 online");
    await expect(page.locator('[data-worker-wait="no_worker"]')).toHaveCount(0);
  } finally {
    worker?.kill();
    await page.context().close();
    await client.query(`drop table if exists ${table}`);
    await client.end();
  }
});
