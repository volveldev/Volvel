import { signInAs } from "./as.ts";
import { type Browser, expect, type Page, test } from "./test.ts";
import { expectNoAxeViolations } from "./visual.ts";

/**
 * Workspace lineage (#677, decision 0028): every pipeline as a lane in a fixed place, the tables
 * they read beside them, a closed lane listing its models as chips, and a lane that grows from
 * its own top while the lanes below slide. The old addresses of the workspace graph redirect.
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

const model = (sql: string) => ({
  kind: "model",
  schemaVersion: 1,
  create: true,
  body: { sql, triggers: [{ type: "inputs" }] },
});

let link: string;
let tenant: { id: string; slug: string };

/** A workspace with two tables and three pipelines, one of two models. */
test.beforeAll(async ({ browser }) => {
  test.setTimeout(180_000);
  const page = await (await browser.newContext()).newPage();
  await signInAs(page, "operator");
  tenant = await call(page, "POST", "/tenants", {
    slug: `lineage-${stamp}`,
    name: "Lineage",
    addCreator: true,
  });
  const dev = await call(page, "POST", `/tenants/${tenant.id}/workspaces`, {
    slug: "dev",
    name: "Dev",
    type: "dev",
    triggersPaused: false,
  });
  const W = `/tenants/${tenant.id}/workspaces/${dev.id}`;
  link = `/t/${tenant.id}/workspaces/${dev.id}`;
  for (const name of ["clinics", "invoices"]) {
    await call(page, "PUT", `${W}/drafts/${name}`, {
      kind: "table",
      schemaVersion: 1,
      create: true,
      body: {
        description: "",
        columns: { clinic: { type: "text" }, total: { type: "integer" } },
        policy: { type: "open" },
      },
    });
  }
  await call(page, "POST", `${W}/changes/deploy`, {});
  await call(page, "PUT", `${W}/drafts/practice/hours`, model("select clinic\nfrom clinics\n"));
  await call(
    page,
    "PUT",
    `${W}/drafts/revenue/days`,
    model(
      "select i.clinic, sum(i.total) as total\nfrom invoices i\njoin clinics c on c.clinic = i.clinic\ngroup by i.clinic\n",
    ),
  );
  await call(
    page,
    "PUT",
    `${W}/drafts/revenue/months`,
    model('select clinic, total\nfrom "revenue/days"\n'),
  );
  await call(page, "PUT", `${W}/drafts/supplies/stock`, model("select clinic\nfrom clinics\n"));
  await call(page, "POST", `${W}/changes/deploy`, {});
  await page.context().close();
});

async function open(browser: Browser, width: number, theme: "light" | "dark", query = "") {
  const phone = width === 390;
  const page = await (
    await browser.newContext({
      viewport: { width, height: phone ? 844 : 900 },
      ...(phone ? { hasTouch: true, isMobile: true } : {}),
      ...(theme === "dark" ? { colorScheme: "dark" as const } : {}),
    })
  ).newPage();
  await signInAs(page, "operator");
  await page.evaluate((choice) => localStorage.setItem("vx-theme", choice), theme);
  await page.goto(`${link}/pipelines${query}`);
  return page;
}

/** A segment of `List | Lineage`: its label, which a press reaches, not its hidden radio. */
const view = (page: Page, name: "List" | "Lineage") =>
  page.getByRole("group", { name: "View" }).getByText(name, { exact: true });

/** Where a lane's top is on the page. */
const topOf = (page: Page, lane: string) =>
  page.locator(`[data-lane="${lane}"]`).evaluate((node) => node.getBoundingClientRect().top);

test("each pipeline is a lane with its models as chips; a lane opens in place, by keyboard, and only the lanes below move @pipelines", async ({
  browser,
}) => {
  const page = await open(browser, 1440, "light", "?view=lineage");
  const revenue = page.getByRole("region", { name: "Pipeline revenue" });
  await expect(revenue).toBeVisible();
  await expect(page.locator("[data-lane]")).toHaveCount(3);
  await expect(page.locator("[data-lineage-facts]")).toContainText("3 pipelines");
  await expect(page.locator("[data-lineage-facts]")).toContainText("4 models");
  await expect(revenue.getByRole("link", { name: /revenue\/days/ })).toBeVisible();
  await expect(revenue.getByRole("link", { name: "Open pipeline" })).toHaveAttribute(
    "href",
    `${link}/pipelines/p/revenue`,
  );
  // The tables are cards beside the lanes, each with a line into each lane that reads it.
  await expect(page.locator('[data-feed="clinics"]')).toContainText("Table");
  await expect(page.locator("[data-lineage] svg.absolute path")).toHaveCount(4);
  await expect(page.locator("main").getByText(/folder/i)).toHaveCount(0);
  await expectNoAxeViolations(page, "lineage, every lane closed");

  // Opening revenue by keyboard: it keeps its place, the lane above stays, the one below slides.
  const revenueTop = await topOf(page, "revenue");
  const practiceTop = await topOf(page, "practice");
  const suppliesTop = await topOf(page, "supplies");
  await revenue.getByRole("button", { expanded: false }).focus();
  await page.keyboard.press("Enter");
  await expect(revenue.getByRole("button", { expanded: true })).toBeFocused();
  await expect(page).toHaveURL(/open=revenue/);
  const cards = revenue.locator("[data-model-card]");
  await expect(cards).toHaveCount(2);
  await expect(cards.nth(0)).toContainText("revenue/days");
  await expect(cards.nth(1)).toContainText("After revenue/days");
  await page.waitForTimeout(300);
  expect(await topOf(page, "revenue")).toBeCloseTo(revenueTop, 0);
  expect(await topOf(page, "practice")).toBeCloseTo(practiceTop, 0);
  expect(await topOf(page, "supplies")).toBeGreaterThan(suppliesTop + 20);
  await expectNoAxeViolations(page, "lineage, a lane open");

  // A reload and a shared link keep the open lane; Space closes it.
  await page.reload();
  await expect(revenue.locator("[data-model-card]")).toHaveCount(2);
  await revenue.getByRole("button", { expanded: true }).focus();
  await page.keyboard.press("Space");
  await expect(revenue.locator("[data-model-card]")).toHaveCount(0);

  // A chip opens its model on its pipeline's page.
  await revenue.getByRole("link", { name: /revenue\/months/ }).click();
  await expect(page).toHaveURL(/\/pipelines\/p\/revenue\?model=revenue%2Fmonths$/);
  await page.goBack();
  await expect(page).toHaveURL(/view=lineage/);
  await page.context().close();
});

test("the view is kept for the tenant, and every old address of the workspace graph has a place @pipelines", async ({
  browser,
}) => {
  const page = await open(browser, 1440, "dark");
  await view(page, "Lineage").click();
  await expect(page).toHaveURL(/view=lineage/);
  await expect(page.locator("[data-lane]")).toHaveCount(3);
  // A bare address opens the view chosen last in this tenant.
  await page.goto(`${link}/pipelines`);
  await expect(page.locator("[data-lane]")).toHaveCount(3);
  await view(page, "List").click();
  await expect(page).toHaveURL(/view=list/);

  await page.goto(`${link}/pipelines/graph?view=list&model=revenue/months`);
  await expect(page).toHaveURL(/\/pipelines\/p\/revenue\?model=revenue%2Fmonths$/);
  await expect(page.getByRole("complementary", { name: "The model chosen" })).toBeVisible();
  await page.goto(`${link}/pipelines/graph?folder=supplies`);
  await expect(page).toHaveURL(/\/pipelines\/p\/supplies$/);
  await page.goto(`${link}/pipelines/graph?view=list`);
  await expect(page).toHaveURL(/\/pipelines\?view=list$/);
  await page.goto(`${link}/pipelines/graph`);
  await expect(page).toHaveURL(/\/pipelines\?view=lineage$/);
  await page.context().close();
});

for (const width of [768, 390] as const) {
  test(`at ${width} px, in dark, lineage fits the screen @pipelines`, async ({ browser }) => {
    const page = await open(browser, width, "dark", "?view=lineage");
    if (width === 390) {
      // Lineage is wider than a phone: the list is shown, and lineage offered.
      await expect(page.getByText("Lineage is wider than this screen")).toBeVisible();
      await page.getByRole("button", { name: "Show lineage" }).click();
    }
    await expect(page.getByRole("region", { name: "Pipeline revenue" })).toBeVisible();
    // The tables are a row of chips above the lanes, and each lane says what it reads.
    await expect(page.getByRole("region", { name: "Tables and sources" })).toBeVisible();
    await expect(page.getByRole("region", { name: "Pipeline revenue" })).toContainText("Reads");
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
    ).toBeLessThanOrEqual(0);
    await page.context().close();
  });
}

test("the workspace is removed @pipelines", async ({ browser }) => {
  const page = await (await browser.newContext()).newPage();
  await signInAs(page, "operator");
  await call(page, "POST", `/tenants/${tenant.id}/deletion`, { confirm: tenant.slug }).catch(
    () => {},
  );
  await page.context().close();
});
