import { signInAs } from "./as.ts";
import { fernhillTenant } from "./fernhill.ts";
import { expect, type Page, test } from "./test.ts";

/**
 * JSON landed as it comes, then flattened (#518). Fernhill's supplies pipeline
 * (`examples/fernhill/platform/supplies/`): a code model, `supplies/vetsupply_orders`, pages the
 * VetSupply stand-in's `GET /vetsupply/orders` on a worker and lands each order whole in a `json`
 * column (`output: raw({ key: "order_id", from: "id" })`), merged on `order_id`; a SQL model,
 * `supplies/order_lines`, flattens each order's lines with `jsonb_to_recordset` into typed columns.
 *
 * Maya runs it in the sandbox twice: the second run merges, so each order is still one row. Its
 * run page says what the code gave and logged, and the flattened table's lines are the orders'.
 */

const TENANT = fernhillTenant();
const SANDBOX = process.env.E2E_FERNHILL_SANDBOX ?? "sandbox";
const OWNER = "maya.brooks@fernhill.example";
const RAW = "supplies/vetsupply_orders";
const LINES = "supplies/order_lines";
/** The stand-in's history: the same 180 orders on every start, then those placed since. */
const HISTORY = 180;

// biome-ignore lint/suspicious/noExplicitAny: answers are inspected freely
type Any = any;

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

/** Every row of a table, without what the platform gives each row. */
async function rowsOf(table: string): Promise<Record<string, Any>[]> {
  const rows: Record<string, Any>[] = [];
  let cursor: string | undefined;
  do {
    const found = await call(
      page,
      "GET",
      `${W}/rows/${table}?limit=500${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
    );
    for (const { id: _id, created_at: _c, updated_at: _u, ...rest } of found.items) rows.push(rest);
    cursor = found.nextCursor ?? undefined;
  } while (cursor);
  return rows;
}

/** Runs the code model and what reads it, and waits for the run to end: its id and each model run. */
async function runToEnd() {
  const { pipelineRun } = await call(page, "POST", `${W}/models/run`, {
    model: RAW,
    downstream: true,
  });
  for (let tries = 0; tries < 360; tries += 1) {
    const found = await call(page, "GET", `${W}/pipeline-runs/${pipelineRun.id}`);
    if (found.pipelineRun.finishedAt) {
      return {
        id: pipelineRun.id as string,
        runs: Object.fromEntries(
          (found.modelRuns as Any[]).map((one) => [one.path, one]),
        ) as Record<string, Any>,
      };
    }
    await page.waitForTimeout(250);
  }
  throw new Error(`The pipeline run ${pipelineRun.id} did not end in 90 seconds.`);
}

test.beforeAll(async ({ browser }) => {
  test.setTimeout(120_000);
  page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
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
  await page?.context().close();
});

test("a code model lands VetSupply's orders as they come, a merge keeps one row per order, and a SQL model flattens their lines @pipelines @fernhill", async () => {
  test.setTimeout(240_000);
  // The raw table: the key the code names, the order whole, and when it came.
  const columns = async (table: string) =>
    ((await call(page, "GET", `${W}/tables/${table}`)).columns as Any[])
      .filter((one) => one.status === "active")
      .map((one) => `${one.name}:${one.type}`);
  expect(await columns(RAW)).toEqual(["order_id:text", "payload:json", "received_at:timestamp"]);
  expect(await columns(LINES)).toEqual([
    "order_id:text",
    "clinic:text",
    "status:text",
    "placed_at:timestamp",
    "eta:date",
    "sku:text",
    "quantity:integer",
    "unit_price_cents:integer",
    "line_cents:integer",
  ]);

  const first = await runToEnd();
  expect(first.runs[RAW]?.status, JSON.stringify(first.runs[RAW]?.error)).toBe("succeeded");
  expect(first.runs[LINES]?.status, JSON.stringify(first.runs[LINES]?.error)).toBe("succeeded");
  const orders = await rowsOf(RAW);
  expect(orders.length).toBeGreaterThanOrEqual(HISTORY);
  expect(new Set(orders.map((one) => one.order_id)).size).toBe(orders.length);
  expect(first.runs[RAW].rows.given).toBe(orders.length);

  // Run again: the same orders merge on `order_id`, so none is added twice.
  const second = await runToEnd();
  expect(second.runs[RAW]?.status).toBe("succeeded");
  const again = await rowsOf(RAW);
  expect(again.length).toBe(orders.length);
  expect(second.runs[RAW].rows.inserted).toBe(0);

  // Each order's lines, flattened and typed, are the lines its document holds.
  const lines = await rowsOf(LINES);
  const expected = again.reduce((sum, one) => sum + (one.payload.lines?.length ?? 0), 0);
  expect(lines.length).toBe(expected);
  const order = again.find((one) => one.order_id === "VSD-800000");
  expect(order, "the stand-in's first order").toBeTruthy();
  const flattened = lines.filter((one) => one.order_id === "VSD-800000");
  expect(flattened.map((one) => [one.sku, one.quantity, one.unit_price_cents]).sort()).toEqual(
    ((order?.payload.lines ?? []) as Any[])
      .map((one) => [one.sku, one.quantity, one.unit_price_cents])
      .sort(),
  );
  for (const line of flattened) {
    expect(line.line_cents).toBe(line.quantity * line.unit_price_cents);
    expect(["northside", "riverside", "hilltop"]).toContain(line.clinic);
  }

  // The run page: what the code gave and logged, and the merge counted as changes.
  await page.goto(`${L}/pipeline-runs/${second.id}/models/${second.runs[RAW].id}`);
  const model = page.getByRole("region", { name: new RegExp(RAW) });
  await expect(model.getByText("Its code gave")).toBeVisible();
  await expect(model).toContainText(`0 new, ${again.length.toLocaleString("en-US")} changed`);
  await expect(model.getByText("What its code logged")).toBeVisible();
  await expect(model.getByText("VetSupply's orders read")).toBeVisible();

  // The flattened table's page lists its typed lines, and says the model builds it.
  await page.goto(`${L}/tables/${LINES}`);
  await expect(page.getByRole("heading", { level: 1, name: LINES })).toBeVisible();
  // A replace writes its rows again in any order: the count and the typed columns, not one row.
  await expect(
    page.getByText(`rows on this page, of ${lines.length.toLocaleString("en-US")}`),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "About line_cents" })).toBeVisible();
  await expect(page.getByText("Change the model, not the rows.").first()).toBeVisible();
});
