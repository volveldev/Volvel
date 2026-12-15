import { signInAs } from "./as.ts";
import { type Browser, expect, type Page, test } from "./test.ts";
import { expectNoAxeViolations, pinTheme } from "./visual.ts";

/**
 * Build › Pipelines (#405, #675, #872): the shared folder list, each pipeline a folder row that
 * opens in place to its models, on a workspace of its own with two pipelines deployed and a draft
 * that adds, changes and removes models. A dev workspace starts paused, and no model has run.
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

const model = (body: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  kind: "model",
  schemaVersion: 1,
  body,
  ...extra,
});

let made: { tenant: string; slug: string; list: string };

test.describe.configure({ mode: "serial" });

async function signedIn(browser: Browser, width: number, height: number) {
  const page = await (await browser.newContext({ viewport: { width, height } })).newPage();
  await signInAs(page, "operator");
  return page;
}

test("a workspace is given a table and two pipelines, one drafted on @pipelines", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const page = await signedIn(browser, 1440, 900);
  const slug = `pipes-${stamp}`;
  const tenant = await call(page, "POST", "/tenants", { slug, name: "Pipes", addCreator: true });
  const dev = await call(page, "POST", `/tenants/${tenant.id}/workspaces`, {
    slug: "dev",
    name: "Dev",
    type: "dev",
  });
  const W = `/tenants/${tenant.id}/workspaces/${dev.id}`;
  await call(page, "PUT", `${W}/drafts/orders`, {
    kind: "table",
    schemaVersion: 1,
    body: { columns: { clinic: { type: "text" }, total: { type: "number" } } },
    create: true,
  });
  await call(page, "POST", `${W}/changes/deploy`, {});
  const models: Record<string, Record<string, unknown>> = {
    "reporting/daily_revenue": {
      description: "Revenue per clinic per day.",
      sql: "select clinic, sum(total) as revenue from orders group by clinic\n",
      triggers: [{ type: "schedule", cron: "0 6 * * *" }, { type: "inputs" }],
    },
    "reporting/revenue_summary": {
      sql: 'select clinic, revenue from "reporting/daily_revenue"\n',
    },
    "a_very_long_folder_name_for_the_reconciliation_of_outstanding_orders/by_clinic": {
      sql: "select clinic, count(*) as open from orders group by clinic\n",
    },
  };
  for (const [path, body] of Object.entries(models)) {
    await call(page, "PUT", `${W}/drafts/${path}`, model(body, { create: true }));
  }
  await call(page, "POST", `${W}/changes/deploy`, {});
  // A draft adds a model to reporting, and another removes the long folder's only model.
  await call(
    page,
    "PUT",
    `${W}/drafts/reporting/by_week`,
    model({ sql: "select clinic from orders\n" }, { create: true }),
  );
  const gone = await call(
    page,
    "GET",
    `${W}/resources/a_very_long_folder_name_for_the_reconciliation_of_outstanding_orders/by_clinic`,
  );
  await call(
    page,
    "PUT",
    `${W}/drafts/a_very_long_folder_name_for_the_reconciliation_of_outstanding_orders/by_clinic`,
    model(gone.body, { deleted: true, create: false }),
  );
  made = { tenant: tenant.id, slug, list: `/t/${tenant.id}/workspaces/${dev.id}/pipelines` };
  await page.context().close();
});

/** A pipeline's folder row: its own button, which opens and closes it in place. */
const pipeline = (page: Page, name: string | RegExp) =>
  page
    .getByRole("treegrid", { name: "Pipelines" })
    .getByRole("button", { name: typeof name === "string" ? `${name}, folder` : name });

test("each pipeline is a folder row with what starts it, its runs and where it lives; it opens in place to its models @pipelines", async ({
  browser,
}) => {
  const page = await signedIn(browser, 1440, 900);
  await page.goto(made.list);
  const reporting = pipeline(page, /^reporting, folder/);
  await expect(reporting).toHaveAttribute("aria-expanded", "true");
  const row = page.getByRole("row", { name: /^reporting, folder/ });
  await expect(row.locator("[data-folder-summary]")).toContainText("3 models · 1 draft");
  // A dev workspace starts paused: its models with a schedule say so, and run next by no clock.
  await expect(page.getByText("Paused").first()).toBeVisible();
  // Each model was made and deployed in the console, so it is kept there (#485).
  await expect(page.getByText("In the console").first()).toBeAttached();
  await expect(page.getByText("In the repository")).toHaveCount(0);
  await expect(page.getByRole("radio", { name: /Has drafts/ })).toContainText("2");
  await expectNoAxeViolations(page, "the Pipelines list");

  // Its models are rows in it, each by its own name.
  const grid = page.getByRole("treegrid", { name: "Pipelines" });
  await expect(grid.getByRole("link", { name: "by_week", exact: true })).toHaveAttribute(
    "href",
    `${made.list}/edit/reporting/by_week`,
  );
  await expect(grid.getByText("Draft, never deployed")).toBeVisible();
  await expect(grid.getByText("Every day at 06:00", { exact: true })).toBeVisible();
  // Closing it hides its models, and a reload keeps it closed.
  await reporting.click();
  await expect(grid.getByRole("link", { name: "by_week", exact: true })).toBeHidden();
  await page.reload();
  await expect(pipeline(page, /^reporting, folder/)).toHaveAttribute("aria-expanded", "false");
  await page.getByRole("button", { name: "Expand all" }).click();
  await expect(grid.getByRole("link", { name: "by_week", exact: true })).toBeVisible();
  // Open goes to the pipeline, and Back returns to the list as it was.
  await row.getByRole("button", { name: "Open reporting" }).click();
  await expect(page).toHaveURL(/\/pipelines\/p\/reporting$/);
  await expect(page.getByRole("heading", { name: "reporting", exact: true })).toBeVisible();
  await page.goBack();
  await expect(grid.getByRole("link", { name: "by_week", exact: true })).toBeVisible();
  // A search for a model shows it in the pipeline it is in, and nothing else of it.
  await page.goto(`${made.list}?q=by_week`);
  await expect(grid.getByRole("link", { name: "by_week", exact: true })).toBeVisible();
  await expect(grid.getByRole("link", { name: "daily_revenue", exact: true })).toBeHidden();
  await page.context().close();
});

test("New pipeline saves a draft of its folder.yaml, and lists it to add its first model @pipelines", async ({
  browser,
}) => {
  const page = await signedIn(browser, 1440, 900);
  await page.goto(made.list);
  await page.getByRole("button", { name: "New pipeline" }).click();
  const dialog = page.getByRole("dialog", { name: "New pipeline" });
  await dialog.getByLabel("Name").fill("billing");
  await dialog.getByLabel(/What it is for/).fill("Invoices per clinic");
  await dialog.getByRole("button", { name: "Create draft and open" }).click();
  await expect(dialog).toBeHidden();
  const row = page.getByRole("row", { name: /^billing, folder/ });
  await expect(row.getByText(/^No models/)).toBeVisible();
  await expect(row.getByText("Invoices per clinic")).toBeVisible();
  // New model opens over the list, in billing (#678).
  const before = page.url();
  await row.getByRole("button", { name: "New model in billing" }).click();
  await expect(page.getByRole("dialog", { name: "New model in billing" })).toBeVisible();
  expect(page.url()).toBe(before);
  await page.keyboard.press("Escape");
  const W = made.list.replace(/^\/t\//, "/tenants/").replace(/\/pipelines$/, "");
  await call(page, "DELETE", `${W}/drafts/billing/folder`);
  await page.context().close();
});

for (const [width, height] of [
  [768, 1024],
  [390, 844],
] as const) {
  test(`at ${width} px, in dark, the list fits, a pipeline opens by keyboard, and a long name fits @pipelines`, async ({
    browser,
  }) => {
    const page = await signedIn(browser, width, height);
    await pinTheme(page, "dark");
    await page.goto(made.list);
    const long = pipeline(page, /^a_very_long_folder/);
    await expect(long).toBeVisible();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
    ).toBeLessThanOrEqual(0);
    // The pipeline whose only model a draft removes says so once it is opened. Left closes it,
    // and Right opens it again.
    await long.focus();
    await page.keyboard.press("ArrowLeft");
    await expect(long).toHaveAttribute("aria-expanded", "false");
    await page.keyboard.press("ArrowRight");
    await expect(long).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByText("Removing").first()).toBeVisible();
    // Next run and where it lives are on the row, never only in a hidden column.
    const row = page.getByRole("row", { name: /^a_very_long_folder/ });
    await expect(
      row
        .getByText(/only by hand/i)
        .locator("visible=true")
        .first(),
    ).toBeVisible();
    await expect(
      row
        .getByText(/console/i)
        .locator("visible=true")
        .first(),
    ).toBeVisible();
    await page.context().close();
  });
}

test("the workspace is removed @pipelines", async ({ browser }) => {
  const page = await signedIn(browser, 1440, 900);
  await call(page, "POST", `/tenants/${made.tenant}/deletion`, { confirm: made.slug }).catch(
    () => {},
  );
  await page.context().close();
});
