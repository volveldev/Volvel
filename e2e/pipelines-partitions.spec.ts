import { signInAs } from "./as.ts";
import { checksPass, modelSheet, pickUpdates, saveModel, segment } from "./model-editor.ts";
import { expect, type Page, test } from "./test.ts";
import { expectNoAxeViolations } from "./visual.ts";

/**
 * The partition grid (#529, decision 0021): a model partitioned by day is backfilled over three
 * days, one of which fails its tests. The run's page shows its slices as a grid of models by
 * partitions, and the table's page its partitions; from the failed cell, after its data is put
 * right, it is backfilled again in the backfill sheet with that day picked (#685), and its cell
 * says it succeeded. The model's settings offer its partitions and what it keeps.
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

/** Waits for a pipeline run to end, and says how. */
async function ended(id: string) {
  let status = "";
  await expect
    .poll(
      async () => {
        status = (await call(page, "GET", `${W}/pipeline-runs/${id}`)).pipelineRun.status;
        return ["succeeded", "failed", "cancelled"].includes(status);
      },
      { timeout: 90_000 },
    )
    .toBe(true);
  return status;
}

test.beforeAll(async ({ browser }) => {
  test.setTimeout(180_000);
  page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  await signInAs(page, "operator");
  const tenant = await call(page, "POST", "/tenants", {
    slug: `partitions-${stamp}`,
    name: "Partitions",
    addCreator: true,
  });
  const dev = await call(page, "POST", `/tenants/${tenant.id}/workspaces`, {
    slug: "dev",
    name: "Dev",
    type: "dev",
  });
  W = `/tenants/${tenant.id}/workspaces/${dev.id}`;
  link = `/t/${tenant.id}/workspaces/${dev.id}`;
  await call(page, "PUT", `${W}/drafts/shop/sales`, {
    kind: "table",
    schemaVersion: 1,
    body: { columns: { day: { type: "date" }, amount: { type: "integer" } } },
    create: true,
  });
  await call(page, "PUT", `${W}/drafts/sales/daily`, {
    kind: "model",
    schemaVersion: 1,
    body: {
      sql: 'select day, sum(amount) as total\nfrom "shop/sales"\ngroup by day\n',
      writeMode: "replace",
      incremental: { by: "day" },
      partition: "day",
      tests: [{ type: "not_null", column: "total" }],
    },
    create: true,
  });
  await call(page, "POST", `${W}/changes/deploy`, {});
  // The 2nd has only a sale with no amount: its total is empty, and its test fails.
  await call(page, "POST", `${W}/rows/shop/sales`, {
    rows: [
      { day: "2026-11-01", amount: 10 },
      { day: "2026-11-02", amount: null },
      { day: "2026-11-03", amount: 30 },
    ],
  });
});

test.afterAll(async () => {
  await page.context().close();
});

test("a backfill's failed slice is seen in the grid, opened, and run again from its cell @pipelines", async () => {
  test.setTimeout(240_000);
  const started = await call(page, "POST", `${W}/models/run`, {
    model: "sales/daily",
    range: { from: "2026-11-01", to: "2026-11-03" },
  });
  const id = started.pipelineRun.id;
  expect(await ended(id)).toBe("failed");

  // The run's page: its slices as a grid of models by partitions, newest first.
  await page.goto(`${link}/pipeline-runs/${id}?view=slices`);
  const grid = page.getByRole("grid", { name: "The slices of this backfill, by model" });
  await expect(grid).toBeVisible();
  await expect(
    grid.getByRole("gridcell", { name: "sales/daily, 1 November 2026, Succeeded" }),
  ).toBeVisible();
  const failed = grid.getByRole("gridcell", {
    name: "sales/daily, 2 November 2026, Tests failing",
  });
  await expect(failed).toBeVisible();
  await expect(
    grid.getByRole("gridcell", { name: "sales/daily, 3 November 2026, Blocked" }),
  ).toBeVisible();
  await expect(page.getByRole("list", { name: "What each cell means" })).toBeVisible();
  // Only failed, kept in the address.
  await page.getByRole("radio", { name: /Only failed/ }).click();
  await expect(page).toHaveURL(/only=failed/);
  await expect(grid.getByRole("gridcell")).toHaveCount(2);
  await page.reload();
  await expect(grid.getByRole("gridcell")).toHaveCount(2);
  await expectNoAxeViolations(page, "a backfill's slices as a grid");

  // The table's page: its partitions, a month of days at a time.
  await page.goto(`${link}/tables/sales/daily?view=partitions&through=2026-11`);
  const table = page.getByRole("grid", { name: "Partitions of sales/daily" });
  const cell = table.getByRole("gridcell", { name: "sales/daily, 2 November 2026, Tests failing" });
  await expect(cell).toBeVisible();
  await expect(
    table.getByRole("gridcell", { name: "sales/daily, 1 November 2026, Succeeded" }),
  ).toBeVisible();
  // By keyboard: the arrows move, Enter opens the cell.
  await table.getByRole("gridcell", { name: /, 1 November 2026,/ }).click();
  await page.keyboard.press("ArrowLeft");
  await expect(cell).toBeFocused();
  await page.keyboard.press("Enter");
  const details = page.getByRole("region", { name: "sales/daily, 2 November 2026" });
  await expect(details).toContainText("tests failed, so that run's rows were not kept");
  await expect(details.getByRole("link", { name: "Open its last run" })).toBeVisible();
  await expect(page).toHaveURL(/cell=2026-11-02%2Fsales%2Fdaily|cell=2026-11-02\/sales\/daily/);
  await expectNoAxeViolations(page, "a derived table's partitions");

  // Put right, it is backfilled again from its cell: the sheet opens with that day picked.
  await call(page, "POST", `${W}/rows/shop/sales`, { rows: [{ day: "2026-11-02", amount: 20 }] });
  await details.getByRole("button", { name: "Backfill it…" }).click();
  const sheet = page.getByRole("dialog", { name: "Backfill sales/daily" });
  await expect(sheet.getByRole("gridcell", { name: /^2 November 2026/ })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  const plan = sheet.getByRole("region", { name: "What it will do" });
  await expect(plan.getByRole("listitem")).toHaveCount(1);
  await expect(plan).toContainText("2 November 2026");
  await expect(sheet).toContainText("Days are in UTC.");
  await sheet.getByRole("button", { name: "Backfill 1 day" }).click();
  await page.waitForURL(/\/pipeline-runs\/[0-9a-f-]{36}$/);
  expect(await ended(page.url().split("/").pop() as string)).toBe("succeeded");
  await page.goto(`${link}/tables/sales/daily?view=partitions&through=2026-11`);
  await expect(
    page
      .getByRole("grid", { name: "Partitions of sales/daily" })
      .getByRole("gridcell", { name: "sales/daily, 2 November 2026, Succeeded" }),
  ).toBeVisible();
});

test("a phone shows each model's partitions as a list, with no run @pipelines", async () => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${link}/tables/sales/daily?view=partitions&through=2026-11`);
  const list = page.getByRole("list", { name: "Partitions of sales/daily", exact: true });
  await expect(list).toBeVisible();
  await expect(list.getByRole("listitem").filter({ hasText: /^1 November 2026/ })).toContainText(
    "Succeeded",
  );
  await expect(page.getByRole("grid")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Backfill it…" })).toHaveCount(0);
  await page.setViewportSize({ width: 1440, height: 900 });
});

test("the model's settings offer its partitions where they apply, and what it keeps @pipelines", async () => {
  await page.goto(`${link}/pipelines/edit/sales/daily`);
  await expect(checksPass(page)).toBeVisible();
  const updates = await modelSheet(page, "how it updates");
  // How it updates (#680): Rewrite recent days, stored by day, in UTC.
  await expect(updates.getByRole("radio", { name: /^Rewrite recent days/ })).toBeChecked();
  const storeBy = updates.getByRole("group", { name: "Store by" });
  await expect(storeBy.getByRole("radio", { name: "Day" })).toBeChecked();
  await expect(storeBy.getByRole("radio", { name: "Year" })).toHaveCount(0);
  await expect(updates.getByText("Partitions are days in UTC.")).toBeVisible();
  await updates.getByRole("checkbox", { name: "Delete days older than" }).check();
  await expect(updates.getByRole("spinbutton", { name: "Delete days older than" })).toHaveValue(
    "90",
  );
  await saveModel(page, "sales/daily");
  const saved = await call(page, "GET", `${W}/drafts/sales/daily`);
  expect(saved.body).toMatchObject({ partition: "day", keep: "90 days" });
  // Reading every row, it cannot be stored by date, and says why (F12).
  await pickUpdates(updates, "Update rows by key");
  await segment(updates, "Each run reads", "Every row");
  await expect(storeBy.getByRole("radio", { name: "Month" })).toBeDisabled();
  await expect(updates.getByText("Pick Rewrite recent days or a By column first.")).toBeVisible();
});
