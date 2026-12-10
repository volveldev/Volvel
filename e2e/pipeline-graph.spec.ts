import { signInAs } from "./as.ts";
import { type Browser, expect, type Page, test } from "./test.ts";
import { expectNoAxeViolations } from "./visual.ts";

/**
 * The pipeline graph (#404, decision 0015): each model and the table it builds as one card on
 * the flow canvas, the tables it reads, the drafts drawn dashed with a legend, the drawer of what
 * is chosen, what a run would change, and the list view a phone shows.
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
    slug: `pipeline-graph-${stamp}`,
    name: "Pipeline graph",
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
  // A phone is touched (#506).
  const phone = width === 390;
  const page = await (
    await browser.newContext({
      viewport: { width, height: phone ? 844 : 900 },
      ...(phone ? { hasTouch: true, isMobile: true } : {}),
    })
  ).newPage();
  await signInAs(page, "operator");
  await page.evaluate((choice) => localStorage.setItem("vx-theme", choice), theme);
  await page.goto(`${link}/pipelines/p/${pipeline}${query}`);
  await expect(page.locator("h1", { hasText: pipeline })).toBeVisible();
  return page;
}

/** How far the page scrolls sideways. */
const sideways = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test("each model is one card with its table below, tables it reads are plain cards, and a draft's connection is dashed with a legend @pipelines", async ({
  browser,
}) => {
  const page = await open(browser, 1440, "light");
  const graph = page.getByTestId("pipeline-graph");
  const daily = graph.locator('.react-flow__node[data-id="sales/daily_revenue"]');
  await expect(daily).toBeVisible();
  await expect(daily).toHaveAttribute("aria-label", /sales\/daily_revenue, model, Never built/);
  await expect(daily).toContainText("When its inputs change");
  await expect(daily).toContainText("Replaces all rows");
  await expect(daily).toContainText("1 test");
  await expect(graph.locator('.react-flow__node[data-id="orders"]')).toContainText("Table");
  // Only this pipeline is drawn, with what it reads and what reads it: no pipeline is a node.
  await expect(
    graph.locator('.react-flow__node[data-id="reports/revenue_by_region"]'),
  ).toBeVisible();
  await expect(page.locator("main").getByText(/folder/i)).toHaveCount(0);
  // Deployed, there is nothing in a draft to draw; the draft's model is on its own pipeline's page.
  await page.goto(`${link}/pipelines/p/reports`);
  await expect(
    graph.locator('.react-flow__node[data-id="reports/revenue_by_region"]'),
  ).toBeVisible();
  await expect(graph.locator('.react-flow__node[data-id="reports/weekly_digest"]')).toHaveCount(0);
  await page.getByRole("radio", { name: "With drafts" }).click();
  await expect(page).toHaveURL(/show=drafts/);
  const digest = graph.locator('.react-flow__node[data-id="reports/weekly_digest"]');
  // Drawn, whether or not the fit has brought it into view yet.
  await expect(digest).toHaveCount(1);
  await expect(digest).toHaveAttribute("aria-label", /only in a draft/);
  await expect(graph.locator('.react-flow__edge-path[style*="dasharray"]')).toHaveCount(1);
  const legend = page.getByRole("list", { name: "Legend" });
  await expect(legend).toContainText("Only in a draft");
  expect(await sideways(page)).toBeLessThanOrEqual(0);
  await expectNoAxeViolations(page, "the pipeline graph with its drafts");
  await page.context().close();
});

test("choosing a card opens its drawer, a reload keeps it, and a run says first what it changes @pipelines", async ({
  browser,
}) => {
  const page = await open(browser, 1440, "dark");
  await page
    .getByTestId("pipeline-graph")
    .locator('.react-flow__node[data-id="sales/daily_revenue"]')
    .click();
  const drawer = page.getByRole("complementary", { name: "The model chosen" });
  await expect(drawer.getByText("Never built")).toBeVisible();
  await expect(drawer.getByRole("button", { name: /Open editor/ })).toBeVisible();
  await expect(page).toHaveURL(/model=sales%2Fdaily_revenue/);
  await page.reload();
  await expect(drawer.getByRole("button", { name: /Open editor/ })).toBeVisible();
  await drawer.getByRole("button", { name: "Run with what reads it…" }).click();
  const sheet = page.getByRole("dialog", { name: "Run with what reads it" });
  await expect(sheet.getByRole("region", { name: "What this changes" })).toContainText(
    "This run and the models after it change 2 tables",
  );
  await expectNoAxeViolations(page, "what a run of a model and what reads it changes");
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  await page.context().close();
});

test("by keyboard, a card takes the focus and Enter opens it; the list view says the same in run order @pipelines", async ({
  browser,
}) => {
  const page = await open(browser, 768, "light");
  const card = page
    .getByTestId("pipeline-graph")
    .locator('.react-flow__node[data-id="sales/daily_revenue"]');
  await expect(card).toBeVisible();
  // Tab goes through the cards in run order, left to right, whatever order they were drawn in
  // (#491). No pipeline is a node, so nothing comes between them.
  const order = await page
    .getByTestId("pipeline-graph")
    .locator(".react-flow__node")
    .evaluateAll((nodes) =>
      nodes
        .filter((node) => node.getAttribute("tabindex") === "0")
        .map((node) => node.getAttribute("data-id")),
    );
  expect(order).toEqual(["orders", "sales/daily_revenue", "reports/revenue_by_region"]);
  await page.getByTestId("pipeline-graph").locator('.react-flow__node[data-id="orders"]').focus();
  await page.keyboard.press("Tab");
  await expect(card).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/model=sales%2Fdaily_revenue/);
  // The drawer, a sheet at this width, opens on its title, not on the select inside it.
  await expect(
    page.getByRole("dialog").getByRole("heading", { name: "sales/daily_revenue" }),
  ).toBeFocused();
  await page.keyboard.press("Escape");
  await page.getByRole("radio", { name: "List" }).click();
  const list = page.getByLabel("Models in run order");
  const rows = list.locator("tbody tr");
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText("sales/daily_revenue");
  await expect(rows.nth(1)).toContainText("reports/revenue_by_region");
  await page.context().close();
});

test("on a phone, in dark, the graph is touched: a tapped card's details are a sheet over it, status only, kept by a reload @pipelines", async ({
  browser,
}) => {
  const page = await open(browser, 390, "dark");
  // The graph first, as a flow's page shows its graph on a phone (#506), the list beside it.
  await expect(page.getByRole("radio", { name: "Graph" })).toBeChecked();
  const graph = page.getByTestId("pipeline-graph");
  const card = graph.locator('.react-flow__node[data-id="sales/daily_revenue"]');
  await expect(card).toBeVisible();
  // The fit keeps cards readable: a graph wider than the phone opens on its first column.
  await expect(graph.locator('.react-flow__node[data-id="orders"]')).toBeInViewport();
  await card.tap();
  await expect(page).toHaveURL(/model=sales%2Fdaily_revenue/);
  // A sheet over the graph's foot, not a dialog over the screen: the graph above stays in use.
  const sheet = page.getByRole("region", { name: "The model chosen" });
  await expect(sheet.getByRole("heading", { name: "sales/daily_revenue" })).toBeVisible();
  // As in the flow builder, the card tapped keeps the focus, and the controls stay above the sheet.
  await expect(card).toBeFocused();
  await expect(sheet.getByText("It has not run yet. Readers see an empty table.")).toBeVisible();
  await expect(sheet.getByText(/On a phone the graph shows status only/)).toBeVisible();
  await expect(sheet.getByRole("button", { name: /^Run/ })).toHaveCount(0);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(await sideways(page)).toBeLessThanOrEqual(0);
  await expectNoAxeViolations(page, "the pipeline graph on a phone, a card chosen");
  // Escape on the card puts the sheet away, as in the flow builder, and the card keeps the focus.
  await page.keyboard.press("Escape");
  await expect(page).not.toHaveURL(/model=/);
  await expect(card).toBeFocused();
  await card.tap();
  await page.reload();
  await expect(sheet.getByRole("heading", { name: "sales/daily_revenue" })).toBeVisible();
  // The zoom controls stay above the sheet: fit to the screen, as every read-only canvas does.
  await page.getByRole("button", { name: "Fit View" }).tap();
  await expect(card).toBeInViewport();
  await sheet.getByRole("button", { name: "Close the details" }).tap();
  await expect(page).not.toHaveURL(/model=/);
  await expect(card).toBeFocused();
  // The legend and the filter for what needs attention are on the phone too.
  await expect(page.getByRole("list", { name: "Legend" })).toBeVisible();
  await expect(page.getByRole("radio", { name: /Only failing or stale/ })).toBeVisible();
  await page.getByRole("radio", { name: "List" }).tap();
  await expect(page).toHaveURL(/view=list/);
  const list = page.getByLabel("Models in run order");
  await expect(list.getByText("Never built")).toHaveCount(2);
  expect(await sideways(page)).toBeLessThanOrEqual(0);
  await page.context().close();
});

// Last: it builds the tables the tests above see as never built.
test("a run with what reads it starts, says so, and the models are built @pipelines", async ({
  browser,
}) => {
  const page = await open(browser, 1440, "light");
  await page
    .getByTestId("pipeline-graph")
    .locator('.react-flow__node[data-id="sales/daily_revenue"]')
    .click();
  const drawer = page.getByRole("complementary", { name: "The model chosen" });
  await drawer.getByRole("button", { name: "Run with what reads it…" }).click();
  const sheet = page.getByRole("dialog", { name: "Run with what reads it" });
  await sheet.getByRole("button", { name: /Run 2 models/ }).click();
  await expect(sheet).toBeHidden();
  await expect(page.getByText("Started a run of 2 models.")).toBeVisible();
  await expect(page.getByRole("link", { name: "Open the run" })).toHaveAttribute(
    "href",
    /\/pipeline-runs\/[0-9a-f-]{36}$/,
  );
  // The runner builds both, in order, and the cards say so without a reload.
  const graph = page.getByTestId("pipeline-graph");
  for (const path of ["sales/daily_revenue", "reports/revenue_by_region"]) {
    await expect(graph.locator(`.react-flow__node[data-id="${path}"]`)).not.toHaveAttribute(
      "aria-label",
      /Never built|Queued|Running/,
      { timeout: 30_000 },
    );
  }
  await page.context().close();
});
