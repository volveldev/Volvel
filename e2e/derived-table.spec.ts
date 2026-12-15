import { signInAs } from "./as.ts";
import { expect, type Page, test } from "./test.ts";
import { expectNoAxeViolations, pinTheme } from "./visual.ts";

/**
 * A derived table's page (#408): Data › Tables lists it with the Derived tag; its page says its
 * status and when its rows last changed, the model that built it and where that is kept, and
 * what reads it; its rows are read-only; its schema lists what reads it; its history and its
 * tests say honestly that the model has never run. A long path is never cut at a tablet's or a
 * phone's width (found walking #399).
 */

const stamp = Date.now().toString(36);
const LONG = "inventory/reorder_suggestions_by_warehouse_and_supplier_weekly";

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

let setup: Page;
let link: string;

test.beforeAll(async ({ browser }) => {
  test.setTimeout(120_000);
  setup = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  await signInAs(setup, "operator");
  const tenant = await call(setup, "POST", "/tenants", {
    slug: `derived-${stamp}`,
    name: "Derived",
    addCreator: true,
  });
  const dev = await call(setup, "POST", `/tenants/${tenant.id}/workspaces`, {
    slug: "dev",
    name: "Dev",
    type: "dev",
  });
  const W = `/tenants/${tenant.id}/workspaces/${dev.id}`;
  link = `/t/${tenant.id}/workspaces/${dev.id}`;
  await call(setup, "PUT", `${W}/drafts/shop/stock`, {
    kind: "table",
    schemaVersion: 1,
    body: { columns: { warehouse: { type: "text" }, units: { type: "integer" } } },
    create: true,
  });
  await call(setup, "PUT", `${W}/drafts/${LONG}`, {
    kind: "model",
    schemaVersion: 1,
    body: {
      sql: 'select warehouse, sum(units) as units\nfrom "shop/stock"\ngroup by warehouse\n',
      writeMode: "merge",
      mergeKey: ["warehouse"],
      tests: [
        { type: "not_null", column: "warehouse" },
        { type: "unique", columns: ["warehouse"] },
      ],
    },
    create: true,
  });
  // A second model reads the first: the table's page lists it as a reader.
  await call(setup, "PUT", `${W}/drafts/inventory/low`, {
    kind: "model",
    schemaVersion: 1,
    body: { sql: `select warehouse from "${LONG}" where units < 10\n` },
    create: true,
  });
  await call(setup, "POST", `${W}/changes/deploy`, {});
});

test.afterAll(async () => {
  await setup.context().close();
});

async function open(page: Page, view = "") {
  await page.goto(`${link}/tables/${LONG}${view ? `?view=${view}` : ""}`);
  await expect(page.getByRole("heading", { level: 1, name: LONG })).toBeVisible();
}

test("Data › Tables lists a derived table with its tag, and its page says what built it, what reads it, and that it was never built @pipelines", async ({
  browser,
}) => {
  const page = await (
    await browser.newContext({ viewport: { width: 1440, height: 900 } })
  ).newPage();
  await signInAs(page, "operator");
  await page.goto(`${link}/tables`);
  // In its folder, the table shows its own name, the whole path in its title (#855).
  const own = LONG.split("/").at(-1) as string;
  const row = page.getByRole("row").filter({ hasText: own });
  await expect(row.getByText("Derived", { exact: true })).toBeVisible();
  await expect(row.getByRole("link", { name: own })).toHaveAttribute("title", LONG);
  await row.getByRole("link", { name: own }).click();

  await expect(page.getByRole("heading", { level: 1, name: LONG })).toBeVisible();
  const facts = page.getByRole("region", { name: "About this derived table" });
  await expect(facts).toContainText("Never built");
  await expect(facts).toContainText("Readers see an empty table");
  await expect(facts.getByRole("link", { name: LONG })).toHaveAttribute(
    "href",
    `${link}/pipelines/edit/${LONG}`,
  );
  await expect(facts).toContainText("In the console");
  await expect(facts).toContainText("1 model");
  await expect(facts.getByRole("link", { name: "inventory/low" })).toBeVisible();

  // The rows are the model's: nothing here adds or changes one.
  await expect(page.getByText("Change the model, not the rows.").first()).toBeVisible();
  await expect(page.getByRole("button", { name: /add row/i })).toHaveCount(0);

  await page.getByRole("button", { name: "Schema" }).click();
  await expect(page.getByRole("heading", { name: "What reads it" })).toBeVisible();
  await expect(page.getByRole("list", { name: `What uses ${LONG}` })).toContainText(
    "inventory/low",
  );

  await page.getByRole("button", { name: "History" }).click();
  await expect(page.getByText("Never built", { exact: true }).last()).toBeVisible();
  await expect(page.getByText(/so nothing has written this table/)).toBeVisible();
  // The tab is in the address: a reload comes back to it.
  await page.reload();
  await expect(page.getByRole("button", { name: "History" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );

  await page.getByRole("button", { name: "Tests" }).click();
  const tests = page.getByRole("list", { name: "Tests" });
  await expect(tests.getByRole("listitem")).toHaveCount(2);
  await expect(tests).toContainText("warehouse is never empty");
  await expect(tests.getByText("Not run yet")).toHaveCount(2);
  await expectNoAxeViolations(page, "a derived table's page");
  await page.context().close();
});

for (const [width, height] of [
  [768, 1024],
  [390, 844],
] as const) {
  test(`at ${width} px, in dark, a long path is never cut and the tabs are reached by keyboard @pipelines`, async ({
    browser,
  }) => {
    const page = await (await browser.newContext({ viewport: { width, height } })).newPage();
    await signInAs(page, "operator");
    await pinTheme(page, "dark");
    await open(page);
    // The heading and the model's path both end inside the window: they break, not run off.
    const heading = page.getByRole("heading", { level: 1, name: LONG });
    const built = page.getByRole("link", { name: LONG }).first();
    for (const shown of [heading, built]) {
      const box = await shown.boundingBox();
      expect(box).not.toBeNull();
      expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(width);
      expect(
        await shown.evaluate((element) => element.scrollWidth - element.clientWidth),
      ).toBeLessThanOrEqual(1);
    }
    const history = page.getByRole("button", { name: "History" });
    await history.focus();
    await page.keyboard.press("Enter");
    await expect(history).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByText(/so nothing has written this table/)).toBeVisible();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      ),
    ).toBeLessThanOrEqual(0);
    await page.context().close();
  });
}
