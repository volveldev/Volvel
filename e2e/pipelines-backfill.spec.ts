import { signInAs } from "./as.ts";
import { expect, type Page, test } from "./test.ts";
import { expectNoAxeViolations } from "./visual.ts";

/**
 * The backfill sheet (#530, #685, decision 0019 §6): from the model editor, a person picks a month
 * of an incremental model's days from its calendar, by a click and a Shift-click, cuts it by week,
 * with what reads it, and reads the numbered plan before it starts. The sheet opens with the focus
 * in its calendar and closes with Escape back to its button. The derived table's page opens the
 * same sheet. Started, the run's page counts the slices and its Slices view draws them (#529); a
 * slice whose test fails stops the slices after it, and a retry of what did not succeed runs only
 * those. On a phone the sheet is the screen.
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
/** The row of 10 February, whose amount is empty until the retry. */
let tenth: string;

const february = (day: number) => `2026-02-${String(day).padStart(2, "0")}`;

test.beforeAll(async ({ browser }) => {
  test.setTimeout(120_000);
  page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  await signInAs(page, "operator");
  const tenant = await call(page, "POST", "/tenants", {
    slug: `backfill-${stamp}`,
    name: "Backfill",
    addCreator: true,
  });
  const dev = await call(page, "POST", `/tenants/${tenant.id}/workspaces`, {
    slug: "dev",
    name: "Dev",
    type: "dev",
  });
  W = `/tenants/${tenant.id}/workspaces/${dev.id}`;
  link = `/t/${tenant.id}/workspaces/${dev.id}`;
  await call(page, "PUT", `${W}/drafts/shop/orders`, {
    kind: "table",
    schemaVersion: 1,
    body: {
      columns: { code: { type: "text" }, day: { type: "date" }, amount: { type: "integer" } },
    },
    create: true,
  });
  // Daily totals, read by day: a slice replaces its own days. A day with no amount fails its test.
  await call(page, "PUT", `${W}/drafts/sales/daily`, {
    kind: "model",
    schemaVersion: 1,
    body: {
      sql: 'select day, sum(amount) as total\nfrom "shop/orders"\ngroup by day\n',
      incremental: { by: "day" },
      tests: [{ type: "not_null", column: "total" }],
    },
    create: true,
  });
  // Not incremental: it runs once, after the last slice.
  await call(page, "PUT", `${W}/drafts/sales/summary`, {
    kind: "model",
    schemaVersion: 1,
    body: { sql: 'select sum(total) as total\nfrom "sales/daily"\n' },
    create: true,
  });
  await call(page, "POST", `${W}/changes/deploy`, {});
  const made = await call(page, "POST", `${W}/rows/shop/orders`, {
    rows: Array.from({ length: 28 }, (_, at) => ({
      code: `o${at + 1}`,
      day: february(at + 1),
      amount: at + 1 === 10 ? null : 1,
    })),
  });
  tenth = made.items.find((one: { code: string }) => one.code === "o10").id;
});

test.afterAll(async () => {
  await page.context().close();
});

/** Previous presses from this month to February 2026, the month the orders are in. */
const backToFebruary = () => {
  const now = new Date();
  return (now.getUTCFullYear() - 2026) * 12 + now.getUTCMonth() - 1;
};

test("February picked from the calendar, by week, says what it will do, follows its slices, and retries the ones that did not succeed @pipelines", async () => {
  test.setTimeout(180_000);
  await page.goto(`${link}/pipelines/edit/sales/daily`);
  const opener = page.getByRole("button", { name: "Backfill…" });
  await opener.click();
  const sheet = page.getByRole("dialog", { name: "Backfill sales/daily" });
  const grid = sheet.getByRole("grid", { name: "The days of sales/daily" });
  // The focus starts in the calendar; Escape closes it, back to its button (POLISH-007).
  await expect(grid.locator("[data-autofocus]")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  await expect(opener).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(grid.locator("[data-autofocus]")).toBeFocused();
  await expect(sheet.getByRole("region", { name: "What it will do" })).toContainText(
    "Pick the days to rebuild.",
  );
  await expect(sheet).toContainText("Days are in UTC.");

  for (let n = backToFebruary(); n > 0; n--) {
    await sheet.getByRole("button", { name: "Previous" }).click();
  }
  await expect(sheet.getByText("February 2026", { exact: true })).toBeVisible();
  // A click, then Shift with a click: the whole month.
  await grid.getByRole("gridcell", { name: /^1 February 2026/ }).click();
  await grid.getByRole("gridcell", { name: /^28 February 2026/ }).click({ modifiers: ["Shift"] });
  await expect(sheet.getByText("28 picked")).toBeVisible();
  // Cut by week, with what reads it: nothing is widened. 1 February 2026 is a Sunday: its week
  // is cut to it, then four weeks from Monday; then the model that reads it, once.
  await sheet.getByText("A week", { exact: true }).click();
  await expect(sheet.getByRole("radio", { name: "A week" })).toBeChecked();
  await sheet.getByRole("checkbox", { name: /Rebuild what reads it, after/ }).check();
  const plan = sheet.getByRole("region", { name: "What it will do" });
  await expect(plan.getByRole("listitem")).toHaveText([
    /^11 February 2026/,
    /^22 to 8 February 2026/,
    /^39 to 15 February 2026/,
    /^416 to 22 February 2026/,
    /^523 to 28 February 2026/,
    /^6sales\/summary, once, after the last/,
  ]);
  await expect(plan).toContainText("If one fails, the next waits, and Retry starts from it.");
  await expectNoAxeViolations(page, "the backfill sheet");

  await sheet.getByRole("button", { name: "Backfill 5 weeks" }).click();
  await page.waitForURL(/\/pipeline-runs\/[0-9a-f-]{36}$/);
  const progress = page.getByRole("region", { name: "Backfill, 1 to 28 February 2026, by week" });
  await expect(progress).toBeVisible();
  // The week of the 10th fails its test: the weeks after it are not run.
  await expect(progress).toContainText("2 of 5 slices done, 1 failed, 2 not run", {
    timeout: 60_000,
  });
  // The slices are drawn once, in the Slices view: the partition grid (#529).
  await progress.getByRole("button", { name: "Show the slices" }).click();
  await expect(page).toHaveURL(/view=slices/);
  const slices = page.getByRole("grid", { name: "The slices of this backfill, by model" });
  await expect(slices.getByRole("gridcell", { name: /^sales\/daily, / })).toHaveCount(5);
  await expect(
    slices.getByRole("gridcell", { name: /^sales\/daily, .*Tests failing$/ }),
  ).toHaveCount(1);
  await expectNoAxeViolations(page, "a backfill's run page, a slice failed");
  await page.reload();
  await expect(progress).toContainText("2 of 5 slices done, 1 failed, 2 not run");

  // Mended, a retry of what did not succeed runs those slices and the model after them.
  await call(page, "PATCH", `${W}/row/${tenth}/shop/orders`, { amount: 1 });
  const first = page.url();
  await page.getByRole("button", { name: /Re-run/ }).click();
  await page
    .getByRole("menuitem", {
      name: "Retry the slices that did not succeed (3 slices and 1 model)…",
    })
    .click();
  await page.getByRole("dialog").getByRole("button", { name: "Retry" }).click();
  await page.waitForURL((url) => url.href !== first && /\/pipeline-runs\//.test(url.pathname));
  await expect(
    page.getByRole("region", { name: /^Backfill, 1 to 28 February 2026/ }),
  ).toContainText("3 of 3 slices done", { timeout: 60_000 });
  const rows = await call(page, "GET", `${W}/rows/sales/daily?limit=100`);
  expect(rows.items).toHaveLength(28);
});

for (const width of [768, 390]) {
  test(`at ${width} px, in dark, the run page's progress and the backfill sheet run off nowhere @pipelines`, async ({
    browser,
  }) => {
    const context = await browser.newContext({
      viewport: { width, height: 900 },
      colorScheme: "dark",
    });
    const narrow = await context.newPage();
    await signInAs(narrow, "operator");
    const runs = await call(narrow, "GET", `${W}/pipeline-runs?model=sales/daily&backfill=true`);
    const backfill = runs.items[0];
    await narrow.goto(`${link}/pipeline-runs/${backfill.id}`);
    const progress = narrow.getByRole("region", { name: /^Backfill, 1 to 28 February 2026/ });
    await expect(progress).toBeVisible();
    const over = () =>
      narrow.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
    expect(await over()).toBeLessThanOrEqual(0);
    // The derived table's page opens the sheet at every width: on a phone it is the screen. The
    // editor's header keeps its name, its status and Run on a phone (#679), so it is offered there
    // from a tablet up.
    for (const address of [`${link}/pipelines/edit/sales/daily`, `${link}/tables/sales/daily`]) {
      await narrow.goto(address);
      if (width === 390 && address.includes("/edit/")) {
        await expect(narrow.getByRole("button", { name: "Run sales/daily" })).toBeVisible();
        await expect(narrow.getByRole("button", { name: "Backfill…" })).toHaveCount(0);
        continue;
      }
      await narrow.getByRole("button", { name: "Backfill…" }).click();
      const sheet = narrow.getByRole("dialog", { name: "Backfill sales/daily" });
      await expect(sheet.getByRole("grid", { name: "The days of sales/daily" })).toBeVisible();
      // The last backfill is named in the foot.
      await expect(sheet).toContainText("Last backfill: February 2026");
      const box = await sheet.boundingBox();
      // Half a pixel for the browser's rounding: the sheet once measured 390.0000074 at 390.
      expect(box?.width).toBeLessThanOrEqual(width + 0.5);
      // Each cell keeps a 32 px target.
      const cell = await sheet.getByRole("gridcell", { disabled: false }).first().boundingBox();
      expect(cell?.height).toBeGreaterThanOrEqual(32);
      expect(await over()).toBeLessThanOrEqual(0);
      await narrow.keyboard.press("Escape");
      await expect(narrow.getByRole("button", { name: "Backfill…" })).toBeFocused();
    }
    await context.close();
  });
}
