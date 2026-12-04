import { signInAs } from "./as.ts";
import { expect, type Page, test } from "./test.ts";
import { expectNoAxeViolations } from "./visual.ts";

/**
 * The deploy review for models (#407): before a model's draft is deployed, the release screen says
 * what it does to the model's derived table (new, rebuilt or carried on, its columns, a numeric
 * kept as a number), what reads it, and warns when the table's row rules are looser than an
 * input's. A model whose SQL a deploy would refuse is named in the editor's words, with a way to
 * its editor. At a phone's width nothing runs off the side.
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

test.beforeAll(async ({ browser }) => {
  test.setTimeout(120_000);
  page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  await signInAs(page, "operator");
  const tenant = await call(page, "POST", "/tenants", {
    slug: `deploy-review-${stamp}`,
    name: "Deploy review",
    addCreator: true,
  });
  const dev = await call(page, "POST", `/tenants/${tenant.id}/workspaces`, {
    slug: "dev",
    name: "Dev",
    type: "dev",
  });
  W = `/tenants/${tenant.id}/workspaces/${dev.id}`;
  link = `/t/${tenant.id}/workspaces/${dev.id}`;
  // An input whose rows each person sees only their own of.
  await call(page, "PUT", `${W}/drafts/shop/orders`, {
    kind: "table",
    schemaVersion: 1,
    body: {
      columns: { day: { type: "date" }, amount: { type: "integer" }, owner_id: { type: "uuid" } },
      policy: { type: "owner", column: "owner_id" },
    },
    create: true,
  });
  await call(page, "POST", `${W}/changes/deploy`, {});
  // A model with rules of its own left open, and a saved query that reads its table.
  await call(page, "PUT", `${W}/drafts/sales/daily_totals_for_each_shop_and_each_kind_of_order`, {
    kind: "model",
    schemaVersion: 1,
    body: { sql: 'select day, avg(amount) as mean\nfrom "shop/orders"\ngroup by day\n' },
    create: true,
  });
  await call(page, "PUT", `${W}/drafts/reports/days`, {
    kind: "query",
    schemaVersion: 1,
    body: { sql: 'select day from "sales/daily_totals_for_each_shop_and_each_kind_of_order"' },
    create: true,
  });
});

test.afterAll(async () => {
  await page.context().close();
});

test("the release screen says what a model's draft does to its table, what reads it, and that its rules are looser than its input's @pipelines", async () => {
  await page.goto(`${link}/release`);
  const review = page.getByRole("region", { name: "Models and their tables" });
  await expect(review).toBeVisible();
  await expect(review.getByText("Check before deploying")).toBeVisible();
  await expect(review).toContainText("everyone with data:read sees every row of its table");
  await expect(review).toContainText("This deploy changes 1 table");
  await expect(review).toContainText("empty until its first run");
  await expect(review).toContainText("mean is numeric in the SQL and kept as a number");
  const readers = review.getByRole("list", {
    name: "What reads sales/daily_totals_for_each_shop_and_each_kind_of_order",
  });
  await expect(readers.getByRole("link", { name: "reports/days" })).toBeVisible();
  await expectNoAxeViolations(page, "the deploy review of a model");

  // A reload lands on the same review.
  await page.reload();
  await expect(page.getByRole("region", { name: "Models and their tables" })).toBeVisible();
});

test("a model a deploy would refuse is named in the editor's words, with a way to its editor @pipelines", async () => {
  await call(page, "PUT", `${W}/drafts/sales/wrong`, {
    kind: "model",
    schemaVersion: 1,
    body: { sql: 'select day from "shop/order"\n' },
    create: true,
  });
  await page.goto(`${link}/release`);
  await expect(page.getByText("These changes cannot be deployed yet.")).toBeVisible();
  await expect(page.getByText(/shop\/orders/).first()).toBeVisible();
  await page.getByRole("link", { name: "Open the model" }).first().click();
  await expect(page).toHaveURL(/\/pipelines\/edit\/sales\/wrong$/);
  await call(page, "DELETE", `${W}/drafts/sales/wrong`);
});

for (const [width, height] of [
  [768, 1024],
  [390, 844],
] as const) {
  test(`at ${width} px, in dark, the deploy review fits the width @pipelines`, async ({
    browser,
  }) => {
    const narrow = await (await browser.newContext({ viewport: { width, height } })).newPage();
    await signInAs(narrow, "operator");
    await narrow.evaluate(() => localStorage.setItem("vx-theme", "dark"));
    await narrow.goto(`${link}/release`);
    await expect(narrow.getByRole("region", { name: "Models and their tables" })).toBeVisible();
    const sideways = await narrow.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(sideways).toBeLessThanOrEqual(0);
    await narrow.context().close();
  });
}
