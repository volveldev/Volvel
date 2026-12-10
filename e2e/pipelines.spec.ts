import { signInAs } from "./as.ts";
import { type Browser, expect, type Page, test } from "./test.ts";
import { expectNoAxeViolations } from "./visual.ts";

/**
 * The pipelines' shared pieces (#402), on the kit sheet, where every pipelines screen (#403 to
 * #408) takes them from: a model's statuses with what readers of its table see, the Derived tag
 * and its read-only sentence, the write-mode sentences, and the impact preview with its states,
 * at a desktop's width and in a sheet at a phone's.
 */

async function kit(browser: Browser, width: number, height: number, theme: "light" | "dark") {
  const page = await (await browser.newContext({ viewport: { width, height } })).newPage();
  await signInAs(page, "operator");
  await page.evaluate((choice) => localStorage.setItem("vx-theme", choice), theme);
  await page.goto("/instance/kit");
  const heading = page.getByRole("heading", { name: "Models and derived tables" });
  await heading.scrollIntoViewIfNeeded();
  await expect(heading).toBeVisible();
  return page;
}

/** How far the page, or the box given, scrolls sideways. */
const sideways = (page: Page, selector?: string) =>
  page.evaluate((selector) => {
    const box = selector ? document.querySelector(selector) : document.documentElement;
    return box ? box.scrollWidth - box.clientWidth : 0;
  }, selector);

test("each model status says what readers see, a derived table says why its rows are not changed, and the write modes read as sentences @pipelines", async ({
  browser,
}) => {
  const page = await kit(browser, 1440, 900, "light");
  const statuses = page.getByRole("list", { name: "Model statuses" });
  await expect(statuses.getByRole("listitem")).toHaveCount(10);
  for (const word of [
    "Fresh",
    "Stale",
    "Queued",
    "Running",
    "Tests failing",
    "Blocked",
    "Never built",
    "Paused",
  ]) {
    await expect(statuses.getByText(word, { exact: true }).first()).toBeVisible();
  }
  await expect(
    statuses.getByText(/its last run's tests failed, so its rows were not kept/i),
  ).toBeVisible();
  await expect(statuses.getByText(/Readers see an empty table/).first()).toBeVisible();
  await expect(page.getByText("Change the model, not the rows.", { exact: false })).toBeVisible();
  const modes = page.getByRole("list", { name: "How it updates" });
  await expect(modes).toContainText("Rebuilds the whole table. Last run: 1,204 rows.");
  await expect(modes).toContainText("Updates rows by day. Last run: 32 new, 118 changed.");
  await expect(modes).toContainText("Rewrites the last 2 days, by day, stored by month.");
  await expect(modes).toContainText("Adds rows. Last run: 40 added.");
  const impact = page.getByRole("region", { name: "What this changes" }).first();
  await expect(impact).toContainText(
    "This run and the models after it change 3 tables, about 1.2 million rows. 2 of them are rebuilt from scratch.",
  );
  await expect(impact.getByRole("list", { name: "What reads sales/daily_revenue" })).toContainText(
    "in a draft",
  );
  await expect(page.getByText("What this changes could not be worked out")).toBeVisible();
  expect(await sideways(page)).toBeLessThanOrEqual(0);
  await expectNoAxeViolations(page, "the pipelines' pieces on the kit sheet");
  await page.context().close();
});

for (const width of [768, 390]) {
  test(`at ${width} px, in dark, the impact preview opens in a sheet by keyboard, its long paths wrap, and Escape gives focus back @pipelines`, async ({
    browser,
  }) => {
    const page = await kit(browser, width, width === 390 ? 844 : 1024, "dark");
    const open = page.getByRole("button", { name: "Open in a sheet" });
    await open.focus();
    await page.keyboard.press("Enter");
    const sheet = page.getByRole("dialog", { name: "Run with what reads it" });
    await expect(sheet).toBeVisible();
    const impact = sheet.getByRole("region", { name: "What this changes" });
    await expect(
      impact.getByText("inventory/reorder_suggestions_by_warehouse_and_supplier_weekly").first(),
    ).toBeVisible();
    // A long path wraps inside the sheet: nothing in it scrolls sideways.
    const wide = await impact.evaluate((box) =>
      [...box.querySelectorAll<HTMLElement>("*")].some(
        (one) => one.getBoundingClientRect().right > box.getBoundingClientRect().right + 1,
      ),
    );
    expect(wide).toBe(false);
    expect(await sideways(page)).toBeLessThanOrEqual(0);
    await page.keyboard.press("Escape");
    await expect(sheet).toBeHidden();
    await expect(open).toBeFocused();
    // After a reload the sheet is where it was left: closed, and the pieces drawn again.
    await page.reload();
    await expect(page.getByRole("heading", { name: "Models and derived tables" })).toBeAttached();
    await page.context().close();
  });
}
