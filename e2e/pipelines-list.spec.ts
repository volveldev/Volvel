import { signInAs } from "./as.ts";
import { type Browser, expect, type Page, test } from "./test.ts";
import { expectNoAxeViolations } from "./visual.ts";

/**
 * Build › Pipelines (#405, #675): one row per pipeline, its models opened in place under it, on a
 * workspace of its own with two pipelines deployed and a draft that adds, changes and removes
 * models. A dev workspace starts paused, and no model has run.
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

test("each pipeline is one row with what starts it, its runs and where it lives; its chevron opens its models in place @pipelines", async ({
  browser,
}) => {
  const page = await signedIn(browser, 1440, 900);
  await page.goto(made.list);
  const reporting = page.getByRole("link", { name: "reporting", exact: true });
  await expect(reporting).toHaveAttribute("href", `${made.list}/p/reporting`);
  await expect(
    page.getByRole("list", { name: "Pipelines" }).getByText("3 models", { exact: true }),
  ).toBeVisible();
  // A dev workspace starts paused: its models with a schedule say so, and run next by no clock.
  await expect(page.getByText("Paused").first()).toBeVisible();
  // Each model was made and deployed in the console, so it is kept there (#485).
  await expect(page.getByText("In the console").first()).toBeAttached();
  await expect(page.getByText("In the repository")).toHaveCount(0);
  await expect(page.getByRole("radio", { name: /Has drafts/ })).toContainText("2");
  await expectNoAxeViolations(page, "the Pipelines list");

  // Opening a pipeline moves only the rows below it: the long folder's comes before reporting.
  const above = page.getByRole("link", {
    name: "a_very_long_folder_name_for_the_reconciliation_of_outstanding_orders",
    exact: true,
  });
  const [aboveAt, rowAt] = [await above.boundingBox(), await reporting.boundingBox()];
  const long = page.getByRole("button", { name: /^Show the models of a_very_long_folder/ });
  await long.click();
  await expect
    .poll(async () => (await reporting.boundingBox())?.y)
    .toBeGreaterThan((rowAt?.y ?? 0) + 30);
  expect((await above.boundingBox())?.y).toBe(aboveAt?.y);
  await page.getByRole("button", { name: /^Hide the models of a_very_long_folder/ }).click();
  await expect.poll(async () => (await reporting.boundingBox())?.y).toBe(rowAt?.y);
  await page.getByRole("button", { name: "Show the models of reporting" }).click();
  const models = page.getByRole("list", { name: "The models of reporting" });
  await expect(models.getByRole("listitem")).toHaveCount(3);
  await expect(models.getByRole("link", { name: "reporting/by_week" })).toHaveAttribute(
    "href",
    `${made.list}/edit/reporting/by_week`,
  );
  await expect(models.getByText("Draft, never deployed")).toBeVisible();
  await expect(models.getByText("Every day at 06:00")).toBeVisible();
  // The open pipelines are in the address, so a reload keeps them open.
  await expect(page).toHaveURL(/[?&]open=reporting/);
  await page.reload();
  await expect(page.getByRole("list", { name: "The models of reporting" })).toBeVisible();
  // Open goes to the pipeline, and Back returns to the list as it was.
  await page
    .getByRole("listitem")
    .filter({ has: reporting })
    .getByRole("button", { name: "Open", exact: true })
    .first()
    .click();
  await expect(page).toHaveURL(/\/pipelines\/p\/reporting$/);
  await expect(page.getByRole("heading", { name: "reporting", exact: true })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole("list", { name: "The models of reporting" })).toBeVisible();
  // A search for a model opens the pipeline it is in, with the model marked.
  await page.goto(`${made.list}?q=by_week`);
  const found = page.getByRole("list", { name: "The models of reporting" });
  await expect(found.locator("[data-marked]")).toContainText("reporting/by_week");
  await page.context().close();
});

test("New pipeline saves a draft of its pipeline.yaml, and opens it in place to add its first model @pipelines", async ({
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
  const models = page.getByRole("list", { name: "The models of billing" });
  await expect(models.getByText("Add its first model.")).toBeVisible();
  await expect(page.getByText("Invoices per clinic")).toBeVisible();
  // New model opens over the list, in billing (#678).
  const before = page.url();
  await models.getByRole("button", { name: "New model in billing" }).click();
  await expect(page.getByRole("dialog", { name: "New model in billing" })).toBeVisible();
  expect(page.url()).toBe(before);
  await page.keyboard.press("Escape");
  const W = made.list.replace(/^\/t\//, "/tenants/").replace(/\/pipelines$/, "");
  await call(page, "DELETE", `${W}/drafts/billing`);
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
    await page.evaluate(() => localStorage.setItem("vx-theme", "dark"));
    await page.goto(made.list);
    await expect(
      page.getByRole("list", { name: "Pipelines" }).getByText("3 models", { exact: true }),
    ).toBeVisible();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
    ).toBeLessThanOrEqual(0);
    // The pipeline whose only model a draft removes says so once it is opened, by Enter, and
    // closes by Space.
    const chevron = page.getByRole("button", { name: /the models of a_very_long_folder/ });
    await chevron.focus();
    await page.keyboard.press("Enter");
    await expect(chevron).toHaveAttribute("aria-expanded", "true");
    const models = page.getByRole("list", { name: /The models of a_very_long_folder/ });
    await expect(models.getByText("Removing")).toBeVisible();
    // Next run and where it lives are on the row, never only in a hidden column.
    await expect(page.getByText("Only by hand").first()).toBeVisible();
    await expect(page.getByText("Console", { exact: true }).first()).toBeVisible();
    await page.keyboard.press("Space");
    await expect(chevron).toHaveAttribute("aria-expanded", "false");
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
