import { signInAs } from "./as.ts";
import { type Browser, expect, type Page, test } from "./test.ts";
import { expectNoAxeViolations } from "./visual.ts";

/**
 * Build › Pipelines (#405): one row per folder of models, on a workspace of its own with two
 * pipelines deployed and a draft that adds, changes and removes models. Runs of models are not
 * recorded yet (#401), so every pipeline reads Never built and its last cascade Never.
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

test("each folder is one row with its health, what starts it and where it is kept; a row opens its models @pipelines", async ({
  browser,
}) => {
  const page = await signedIn(browser, 1440, 900);
  await page.goto(made.list);
  const reporting = page.getByRole("link", { name: "reporting", exact: true });
  await expect(reporting).toHaveAttribute("href", `${made.list}/graph?folder=reporting`);
  await expect(page.getByText("3 models · 1 in a draft")).toBeVisible();
  await expect(page.getByText("Never built").first()).toBeVisible();
  await expect(page.getByText("Schedule · every day at 06:00")).toBeVisible();
  await expect(page.getByText("Inputs changed")).toBeVisible();
  // Each model was made and deployed in the console, so it is kept there (#485).
  await expect(page.getByText("In the console").first()).toBeVisible();
  await expect(page.getByText("In the repository")).toHaveCount(0);
  await expect(page.getByRole("radio", { name: /Drafted/ })).toContainText("2");
  await expectNoAxeViolations(page, "the Pipelines list");

  await page.getByText("3 models · 1 in a draft").click();
  const models = page.getByRole("list", { name: "Its models" });
  await expect(models.getByRole("listitem")).toHaveCount(3);
  await expect(models.getByRole("link", { name: "by_week" })).toHaveAttribute(
    "href",
    `${made.list}/edit/reporting/by_week`,
  );
  await expect(models.getByText("Draft, never deployed")).toBeVisible();
  // The chosen pipeline is in the address, so a reload keeps it open.
  await page.reload();
  await expect(page.getByRole("list", { name: "Its models" })).toBeVisible();
  // Open the graph opens the workspace's graph on this folder (#404).
  await page.getByRole("button", { name: "Open the graph" }).click();
  await expect(page).toHaveURL(/\/pipelines\/graph\?folder=reporting$/);
  await expect(page.getByRole("heading", { name: "Pipeline reporting" })).toBeVisible();
  await page.context().close();
});

for (const [width, height] of [
  [768, 1024],
  [390, 844],
] as const) {
  test(`at ${width} px, in dark, the list fits, a row opens by keyboard, and a long folder fits @pipelines`, async ({
    browser,
  }) => {
    const page = await signedIn(browser, width, height);
    await page.evaluate(() => localStorage.setItem("vx-theme", "dark"));
    await page.goto(made.list);
    await expect(page.getByText("3 models · 1 in a draft")).toBeVisible();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
    ).toBeLessThanOrEqual(0);
    // The row of the folder whose only model a draft removes says so in its inspector.
    const row = page.getByRole("row").filter({ hasText: "a_very_long_folder" });
    await row.locator("td").first().focus();
    await page.keyboard.press("Enter");
    const models = page.getByRole("list", { name: "Its models" });
    await expect(models.getByText("Removing")).toBeVisible();
    await expect(page.getByRole("button", { name: "Open the graph" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(models).toBeHidden();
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
