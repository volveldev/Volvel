import { signInAs } from "./as.ts";
import { type Browser, expect, type Page, test } from "./test.ts";
import { expectNoAxeViolations, pinTheme } from "./visual.ts";

/**
 * A pipeline's page (#676, decision 0028): its models in run order between what they read and
 * what reads them, the panel of the one chosen, what each choice of Run will do, and the list a
 * phone opens on.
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

const model = (sql: string, extra: Record<string, unknown> = {}) => ({
  kind: "model",
  schemaVersion: 1,
  create: true,
  body: { sql, ...extra },
});

let link: string;

/** A workspace with a table, two folders of models, and a model only a draft makes. */
test.beforeAll(async ({ browser }) => {
  test.setTimeout(180_000);
  const page = await (await browser.newContext()).newPage();
  await signInAs(page, "operator");
  const tenant = await call(page, "POST", "/tenants", {
    slug: `pipeline-page-${stamp}`,
    name: "Pipeline page",
    addCreator: true,
  });
  const dev = await call(page, "POST", `/tenants/${tenant.id}/workspaces`, {
    slug: "dev",
    name: "Dev",
    type: "dev",
    // A dev workspace starts with its triggers paused: its models would all say Paused.
    triggersPaused: false,
  });
  const W = `/tenants/${tenant.id}/workspaces/${dev.id}`;
  link = `/t/${tenant.id}/workspaces/${dev.id}`;
  await call(page, "PUT", `${W}/drafts/orders`, {
    kind: "table",
    schemaVersion: 1,
    create: true,
    body: {
      description: "",
      columns: { region: { type: "text" }, total: { type: "integer" } },
      policy: { type: "open" },
    },
  });
  await call(page, "POST", `${W}/changes/deploy`, {});
  await call(
    page,
    "PUT",
    `${W}/drafts/sales/daily_revenue`,
    model("select region, sum(total) as total\nfrom orders\ngroup by region\n", {
      triggers: [{ type: "inputs" }],
      tests: [{ type: "not_null", column: "region" }],
    }),
  );
  await call(
    page,
    "PUT",
    `${W}/drafts/reports/revenue_by_region`,
    model('select region, total\nfrom "sales/daily_revenue"\n'),
  );
  await call(page, "POST", `${W}/changes/deploy`, {});
  await call(
    page,
    "PUT",
    `${W}/drafts/reports/weekly_digest`,
    model('select region from "reports/revenue_by_region"\n'),
  );
  await page.context().close();
});

async function open(
  browser: Browser,
  width: number,
  theme: "light" | "dark",
  query = "",
  pipeline = "sales",
) {
  const phone = width === 390;
  const page = await (
    await browser.newContext({
      viewport: { width, height: phone ? 844 : 900 },
      ...(phone ? { hasTouch: true, isMobile: true } : {}),
    })
  ).newPage();
  await signInAs(page, "operator");
  await pinTheme(page, theme);
  await page.goto(`${link}/pipelines/p/${pipeline}${query}`);
  await expect(page.locator("h1", { hasText: pipeline })).toBeVisible();
  return page;
}

/** How far the page scrolls sideways. */
const sideways = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

const card = (page: Page, path: string) => page.locator(`[data-model-card="${path}"]`);
const cardButton = (page: Page, path: string) => card(page, path).locator("[data-card-button]");

test("its models are columns in run order, between the table they read and the model of another pipeline that reads them @pipelines", async ({
  browser,
}) => {
  const page = await open(browser, 1440, "light");
  await expect(page.getByRole("heading", { name: "Models, in run order" })).toBeVisible();
  const daily = card(page, "sales/daily_revenue");
  await expect(daily).toContainText("When orders changes");
  await expect(daily).toContainText("Rebuilds the whole table");
  await expect(daily).toContainText("Never built");
  // What it reads and what reads it from outside are dashed cards beside it; no folder is a card.
  await expect(page.locator("[data-outside]").filter({ hasText: "orders" })).toBeVisible();
  await expect(
    page.locator("[data-outside]").filter({ hasText: "reports/revenue_by_region" }),
  ).toBeVisible();
  // A dev workspace draws its drafts: the model only a draft makes is on its own pipeline's page.
  await page.goto(`${link}/pipelines/p/reports`);
  await expect(card(page, "reports/weekly_digest")).toContainText("Draft, never deployed");
  await expect(page.getByRole("list", { name: "Legend" })).toContainText("Draft");
  expect(await sideways(page)).toBeLessThanOrEqual(0);
  await expectNoAxeViolations(page, "a pipeline's page with its drafts");
  await page.context().close();
});

test("choosing a card opens its panel, a reload keeps it, and Run says what each choice will do @pipelines", async ({
  browser,
}) => {
  const page = await open(browser, 1440, "dark");
  await cardButton(page, "sales/daily_revenue").click();
  const panel = page.locator('[data-model-panel="sales/daily_revenue"]');
  await expect(panel.getByText("Never built")).toBeVisible();
  await expect(page).toHaveURL(/model=sales%2Fdaily_revenue/);
  await page.reload();
  await expect(panel.getByText("How it works")).toBeVisible();
  await page.getByRole("button", { name: "Run sales/daily_revenue" }).click();
  // Each choice is checked when the menu opens: what it will do is under its name.
  await expect(page.getByRole("menuitem", { name: /Run it and what reads it/ })).toContainText(
    "reports/revenue_by_region",
  );
  await page.getByRole("menuitem", { name: /Run it and what reads it/ }).click();
  const dialog = page.getByRole("dialog", { name: "Run it and what reads it" });
  await expect(dialog.getByRole("list", { name: "What it runs, in order" })).toContainText(
    "reports/revenue_by_region",
  );
  await expectNoAxeViolations(page, "what a run of a model and what reads it does");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await page.context().close();
});

test("by keyboard, the arrows move between the cards, Enter opens one and Esc gives the card its focus back; the list says the same in run order @pipelines", async ({
  browser,
}) => {
  const page = await open(browser, 768, "light", "", "reports");
  await cardButton(page, "reports/revenue_by_region").focus();
  await page.keyboard.press("ArrowDown");
  await expect(cardButton(page, "reports/weekly_digest")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/model=reports%2Fweekly_digest/);
  // The panel, a sheet at this width, opens on its title.
  await expect(
    page.getByRole("dialog").getByRole("heading", { name: "reports/weekly_digest" }),
  ).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page).not.toHaveURL(/model=/);
  await expect(cardButton(page, "reports/weekly_digest")).toBeFocused();
  await page.getByRole("group", { name: "View" }).getByText("List", { exact: true }).click();
  await expect(page).toHaveURL(/view=list/);
  const rows = page.getByLabel("Models, in run order").locator("tbody tr");
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText("reports/revenue_by_region");
  await expect(rows.nth(1)).toContainText("reports/weekly_digest");
  await page.context().close();
});

test("on a phone, in dark, the models are a list, a tapped row's panel is a sheet, and Run is offered @pipelines", async ({
  browser,
}) => {
  const page = await open(browser, 390, "dark");
  await expect(page.getByRole("radio", { name: "List" })).toBeChecked();
  const rows = page.getByLabel("Models, in run order").locator("tbody tr");
  await expect(rows).toHaveCount(1);
  await rows.first().tap();
  await expect(page).toHaveURL(/model=sales%2Fdaily_revenue/);
  const sheet = page.getByRole("dialog");
  await expect(sheet.getByRole("heading", { name: "sales/daily_revenue" })).toBeVisible();
  await expect(sheet.getByRole("button", { name: "Run sales/daily_revenue" })).toBeVisible();
  expect(await sideways(page)).toBeLessThanOrEqual(0);
  await expectNoAxeViolations(page, "a pipeline's page on a phone, a model chosen");
  await page.reload();
  await expect(sheet.getByRole("heading", { name: "sales/daily_revenue" })).toBeVisible();
  // The graph is a press away.
  await page.keyboard.press("Escape");
  await page.getByRole("group", { name: "View" }).getByText("Graph", { exact: true }).tap();
  await expect(cardButton(page, "sales/daily_revenue")).toBeVisible();
  expect(await sideways(page)).toBeLessThanOrEqual(0);
  await page.context().close();
});

// Last: it builds the tables the tests above see as never built.
test("a run of the pipeline starts, says so, and its models are built @pipelines", async ({
  browser,
}) => {
  const page = await open(browser, 1440, "light");
  await page.getByRole("button", { name: "Run the pipeline sales" }).click();
  const item = page.getByRole("menuitem", { name: /Run the pipeline/ });
  await expect(item).toContainText("sales/daily_revenue");
  await item.click();
  const dialog = page.getByRole("dialog", { name: "Run the pipeline" });
  await dialog.getByRole("button", { name: /^Run/ }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText(/Started a run of/)).toBeVisible();
  await expect(page.getByRole("link", { name: "Open the run" })).toHaveAttribute(
    "href",
    /\/pipeline-runs\/[0-9a-f-]{36}$/,
  );
  // The runner builds it, and the card says so without a reload.
  await expect(card(page, "sales/daily_revenue")).not.toContainText(/Never built|Queued|Running/, {
    timeout: 30_000,
  });
  // Its Runs tab lists the run, named by the pipeline, not by its first model (#812).
  await page.getByRole("tab", { name: /Runs/ }).click();
  const run = page.locator('[data-table="runs"] a[href*="/pipeline-runs/"]').first();
  await expect(run).toContainText("sales");
  await expect(run).not.toContainText("sales/daily_revenue");
  await page.context().close();
});
