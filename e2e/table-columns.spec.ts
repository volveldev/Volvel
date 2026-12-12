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
