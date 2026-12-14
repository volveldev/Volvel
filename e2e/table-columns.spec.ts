import { asPerson } from "./as.ts";
import { fernhillTenant } from "./fernhill.ts";
import { expect, type Page, test } from "./test.ts";

/**
 * A table's readers filter it by a column and put its columns in another order (#731), on a
 * Fernhill app page: Clinic performance's invoices, which come a page at a time, so the filter
 * runs on the server. The filter is in the page's address; the order is kept for the person, so
 * a reload keeps both, and Reset columns goes back to the author's order.
 */
const TENANT = fernhillTenant();

const headings = (page: Page) =>
  page
    .getByRole("region", { name: "Invoices", exact: true })
    .locator("thead th[data-column-head]")
    .evaluateAll((cells) => cells.map((cell) => cell.getAttribute("data-column-head")));

test("@builder @fernhill a reader filters a table by a column and rearranges its columns, and both last a reload", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const page = await (
    await asPerson(browser, "maya", { viewport: { width: 1440, height: 900 } })
  ).newPage();
  await page.goto(`/apps/${TENANT}/clinics/performance/`);
  const invoices = page.getByRole("region", { name: "Invoices", exact: true });
  await expect(invoices.getByRole("columnheader", { name: /Client/ })).toBeVisible({
    timeout: 30_000,
  });
  // A copy walked before may have kept an order: start from the author's.
  const author = ["number", "clinic", "client", "total", "status", "issued_on"];
  if ((await headings(page)).join() !== author.join()) {
    await invoices.getByRole("button", { name: "Client column" }).click();
    await page.getByRole("menuitem", { name: "Reset columns" }).click();
  }
  await expect.poll(() => headings(page)).toEqual(author);

  // Filter Client by "eva": the field opens under its heading, and what is set shows above.
  await invoices.getByRole("button", { name: "Filter by Client" }).click();
  await page.getByLabel("Client contains").fill("eva");
  await expect(invoices.getByText("Client contains “eva”")).toBeVisible({ timeout: 15_000 });
  await page.keyboard.press("Escape");
  await expect(invoices.getByRole("button", { name: "Filter by Client, set" })).toBeVisible();
  const clients = invoices.locator("tbody tr td:nth-child(4)");
  await expect.poll(async () => (await clients.allTextContents()).length).toBeGreaterThan(0);
  for (const name of await clients.allTextContents()) expect(name.toLowerCase()).toContain("eva");
  expect(new URL(page.url()).searchParams.get("cf.list")).toContain('"eva"');

  // Move Client one place left by the keyboard: it says where it went.
  const kept = page.waitForResponse(
    (response) =>
      response.url().includes("/session/preferences/") && response.request().method() === "PUT",
  );
  await invoices.getByRole("button", { name: "Client", exact: true }).focus();
  await page.keyboard.press("Alt+ArrowLeft");
  await expect(page.getByText("Client moved to column 2 of 6")).toBeAttached();
  await expect
    .poll(() => headings(page))
    .toEqual(["number", "client", "clinic", "total", "status", "issued_on"]);
  expect((await kept).status()).toBe(204);

  // A reload keeps both: the filter in the address, the order for the person.
  await page.reload();
  await expect(invoices.getByText("Client contains “eva”")).toBeVisible({ timeout: 30_000 });
  await expect
    .poll(() => headings(page))
    .toEqual(["number", "client", "clinic", "total", "status", "issued_on"]);

  // Reset columns goes back to the author's order; Clear takes the filter off.
  await invoices.getByRole("button", { name: "Client column" }).click();
  await page.getByRole("menuitem", { name: "Reset columns" }).click();
  await expect.poll(() => headings(page)).toEqual(author);
  await invoices.getByRole("button", { name: "Clear: Client contains “eva”" }).click();
  await expect(invoices.getByText("Client contains “eva”")).toHaveCount(0);
  expect(new URL(page.url()).searchParams.get("cf.list")).toBeNull();
  await page.context().close();
});

/**
 * A heading's filter and ⋯ take room of their own, after its ⓘ (#789): at a tablet's width, where the
 * invoices' columns are narrow, no control is drawn over a heading's name, sort mark or ⓘ, nothing
 * moves when they show, and a column on the right (Total) has them on its start side. The keyboard
 * goes from the name to the ⓘ, the filter and the ⋯.
 */
test("@builder @fernhill a heading's filter and ⋯ never cover its name or its ⓘ", async ({
  browser,
}) => {
  test.setTimeout(90_000);
  const page = await (
    await asPerson(browser, "maya", { viewport: { width: 768, height: 900 } })
  ).newPage();
  await page.goto(`/apps/${TENANT}/clinics/performance/`);
  const invoices = page.getByRole("region", { name: "Invoices", exact: true });
  await expect(invoices.getByRole("columnheader", { name: /Client/ })).toBeVisible({
    timeout: 30_000,
  });
  const boxesOf = (column: string) =>
    invoices.locator(`thead th[data-column-head="${column}"]`).evaluate((th) => {
      // Measured from the heading's corner, so a scroll does not count as a move.
      const at = th.getBoundingClientRect();
      const box = (element: Element | null) => {
        if (!element) return null;
        const { left, right, top, bottom } = element.getBoundingClientRect();
        return {
          left: left - at.left,
          right: right - at.left,
          top: top - at.top,
          bottom: bottom - at.top,
        };
      };
      return {
        head: box(th),
        name: box(th.querySelector("button[title^='Sort by']")),
        about: box(th.querySelector("[aria-label^='About']")),
        filter: box(th.querySelector("[data-filter-control]")),
        more: box(th.querySelector("button[aria-label$=' column']")),
      };
    });
  type Box = { left: number; right: number; top: number; bottom: number };
  const overlap = (a: Box | null, b: Box | null) =>
    a !== null &&
    b !== null &&
    Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5 &&
    Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5;

  // Client has an ⓘ and a filter; Total too, and its numbers are on the right.
  for (const column of ["client", "total"]) {
    const head = invoices.locator(`thead th[data-column-head="${column}"]`);
    await head.scrollIntoViewIfNeeded();
    const resting = await boxesOf(column);
    await head.hover();
    await expect(head.locator("[data-filter-control]")).toHaveCSS("opacity", "1");
    const shown = await boxesOf(column);
    expect(shown.about, `${column} has an ⓘ`).not.toBeNull();
    for (const control of [shown.filter, shown.more]) {
      expect(overlap(control, shown.about), `${column}: a control over the ⓘ`).toBe(false);
      expect(overlap(control, shown.name), `${column}: a control over the name`).toBe(false);
    }
    // Showing the controls moves nothing.
    expect(shown.head).toEqual(resting.head);
    expect(shown.about).toEqual(resting.about);
    if (column === "total") {
      // On the right, the controls come first and the ⓘ ends the heading.
      expect(shown.more?.right ?? 0).toBeLessThanOrEqual(shown.name?.left ?? 0);
    } else {
      expect(shown.filter?.left ?? 0).toBeGreaterThanOrEqual(shown.about?.right ?? 0);
    }
  }

  // By keyboard: the name (it sorts), its ⓘ, its filter, then its ⋯ menu.
  await invoices.getByRole("button", { name: "Total", exact: true }).focus();
  const order: (string | null)[] = [];
  for (let step = 0; step < 3; step += 1) {
    await page.keyboard.press("Tab");
    order.push(
      await page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? null),
    );
  }
  expect(order).toEqual(["About Total", "Filter by Total", "Total column"]);
  await page.context().close();
});
