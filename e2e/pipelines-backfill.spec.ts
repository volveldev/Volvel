import { signInAs } from "./as.ts";
import { expect, type Page, test } from "./test.ts";
import { expectNoAxeViolations } from "./visual.ts";

/**
 * The backfill dialog (#530, decision 0019 §6): from the pipeline graph's Run section, a person
 * backfills a month of an incremental model by week, with what reads it. The dialog opens on its
 * first day, says what the backfill would run before it starts, refuses a range past the limit
 * with the limit named, and closes with Escape back to its button. The model editor and the
 * derived table's page open the same sheet. Started, the run's page counts the slices and its
 * Slices view draws them (#529); a slice whose test fails stops the slices after it, and a retry
 * of what did not succeed runs only those. The table's page on a phone offers no backfill, and says so.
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

test("a month backfilled by week says what it will run, follows its slices, and retries the ones that did not succeed @pipelines", async () => {
  test.setTimeout(180_000);
  await page.goto(`${link}/pipelines/p/sales?view=list&model=sales/daily`);
  // Backfill… is a choice of the model's Run ▾ on its pipeline's page (#676).
  const opener = page.getByRole("button", { name: "Run sales/daily" });
  await opener.click();
  await page.getByRole("menuitem", { name: /Backfill…/ }).click();
  const sheet = page.getByRole("dialog", { name: "Backfill sales/daily" });
  // The focus starts on its first day; Escape closes it, back to its button (POLISH-007).
  await expect(sheet.getByLabel("From")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  await expect(opener).toBeFocused();
  await page.keyboard.press("Enter");
  await page.getByRole("menuitem", { name: /Backfill…/ }).click();
  await expect(sheet.getByLabel("From")).toBeFocused();

  // Past the limit, refused there with the limit named.
  await sheet.getByLabel("From").fill("2020-01-01");
  await sheet.getByLabel("To, included").fill(february(28));
  await sheet.getByLabel("To, included").press("Tab");
  await expect(sheet).toContainText("more than the 366 one backfill may have");
  await expect(sheet.getByRole("button", { name: "Backfill", exact: true })).toBeDisabled();

  // February by week, with what reads it: what it will run, said first.
  await sheet.getByLabel("From").fill(february(1));
  await sheet.getByLabel("From").press("Tab");
  await sheet.getByLabel("Slice").selectOption("week");
  await sheet.getByLabel("With what reads it").check();
  // 1 February 2026 is a Sunday: its week is cut to it, then four weeks from Monday.
  // In the words the assistant's card says (#531).
  await expect(sheet).toContainText(
    "Backfill the model sales/daily from 2026-02-01 to 2026-02-28: 5 slices of a week, each a run of its own, oldest first, that writes the rows of its days again. Then sales/summary runs once, after the last slice. 6 model runs in all.",
  );
  await expect(sheet).toContainText("This backfill changes 2 tables");
  await expect(sheet).toContainText("Each slice replaces the rows whose day is in its days");
  await expectNoAxeViolations(page, "the backfill dialog");

  await sheet.getByRole("button", { name: "Backfill 5 slices" }).click();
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
  const grid = page.getByRole("grid", { name: "The slices of this backfill, by model" });
  await expect(grid.getByRole("gridcell", { name: /^sales\/daily, / })).toHaveCount(5);
  await expect(grid.getByRole("gridcell", { name: /^sales\/daily, .*Tests failing$/ })).toHaveCount(
    1,
  );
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
  test(`at ${width} px, in dark, the run page's progress runs off nowhere${width === 390 ? ", and its pipeline's page offers Run" : ""} @pipelines`, async ({
    browser,
  }) => {
    const context = await browser.newContext({
      viewport: { width, height: 900 },
      colorScheme: "dark",
    });
    const narrow = await context.newPage();
    await signInAs(narrow, "operator");
    const runs = await call(narrow, "GET", `${W}/pipeline-runs?model=sales/daily`);
    const backfill = runs.items.find((one: { range: unknown }) => one.range);
    await narrow.goto(`${link}/pipeline-runs/${backfill.id}`);
    const progress = narrow.getByRole("region", { name: /^Backfill, 1 to 28 February 2026/ });
    await expect(progress).toBeVisible();
    const over = await narrow.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(over).toBeLessThanOrEqual(0);
    if (width === 390) {
      // A pipeline's page offers Run ▾ at every width: each choice says what it will do before
      // it is pressed, so a phone can read it too (#676).
      await narrow.goto(`${link}/pipelines/p/sales?view=list&model=sales/daily`);
      await expect(narrow.getByRole("button", { name: "Run sales/daily" })).toBeVisible();
    }
    // The model editor and the derived table's page: the same sheet from a tablet up. On a phone
    // the table's page says where it is started; the editor's header keeps its name, its status
    // and Run (#679), so it is not offered there.
    for (const address of [`${link}/pipelines/edit/sales/daily`, `${link}/tables/sales/daily`]) {
      await narrow.goto(address);
      if (width === 390) {
        if (address.includes("/tables/")) {
          await expect(
            narrow.getByText("A backfill is started from a wider screen."),
          ).toBeVisible();
        } else {
          await expect(narrow.getByRole("button", { name: "Run sales/daily" })).toBeVisible();
        }
        await expect(narrow.getByRole("button", { name: "Backfill…" })).toHaveCount(0);
      } else {
        await narrow.getByRole("button", { name: "Backfill…" }).click();
        const sheet = narrow.getByRole("dialog", { name: "Backfill sales/daily" });
        await expect(sheet.locator("[data-backfill-summary]")).toContainText(
          "Backfill the model sales/daily",
        );
        await narrow.keyboard.press("Escape");
        await expect(narrow.getByRole("button", { name: "Backfill…" })).toBeFocused();
      }
    }
    await context.close();
  });
}
