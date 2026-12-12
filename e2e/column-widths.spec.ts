import { pageAs } from "./as.ts";
import { fernhillTenant } from "./fernhill.ts";
import { expect, type Page, test } from "./test.ts";

/**
 * A console table's columns are resized, and keep their widths for the person (#735): on
 * Members, by keyboard, through a reload, and back to the default with Reset widths. A widened
 * column scrolls the table sideways in its panel, never the page.
 */
const TENANT = fernhillTenant();

const widthOf = (page: Page, name: string) =>
  page
    .getByRole("columnheader", { name: new RegExp(`^${name}`) })
    .first()
    .evaluate((cell) => Math.round(cell.getBoundingClientRect().width));
const pageOverflows = (page: Page) =>
  page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
  );

test("@access @fernhill a console table's column is resized by keyboard, kept through a reload, and reset", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const page = await pageAs(browser, "maya", { viewport: { width: 1440, height: 900 } });
  const tenants = await (await page.context().request.get("/api/v1/tenants")).json();
  const tenant = (tenants.items ?? tenants).find((one: { slug: string }) => one.slug === TENANT);
  await page.goto(`/t/${tenant.id}/members`);
  const handle = page.getByRole("separator", { name: "Width of Email" });
  await expect(handle).toBeVisible({ timeout: 30_000 });
  // A copy walked before may have kept a width: start from the default.
  const reset = page.getByRole("button", { name: "Reset widths" });
  if (await reset.isVisible()) await reset.click();
  await expect(reset).toHaveCount(0);
  const from = await widthOf(page, "Email");

  // Shift and Right widens it 64 px at a time; the handle says its width.
  await handle.focus();
  const kept = page.waitForResponse(
    (response) =>
      response.url().includes("/me/preferences/columns") && response.request().method() === "PUT",
  );
  for (let i = 0; i < 12; i++) await page.keyboard.press("Shift+ArrowRight");
  await expect.poll(() => widthOf(page, "Email")).toBeGreaterThan(from + 600);
  expect(Number(await handle.getAttribute("aria-valuenow"))).toBeGreaterThan(from + 600);
  expect(await pageOverflows(page)).toBe(false);
  expect((await kept).status()).toBe(204);

  // A reload keeps it.
  const widened = await widthOf(page, "Email");
  await page.reload();
  await expect(handle).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => widthOf(page, "Email")).toBe(widened);

  // Reset widths goes back to the default.
  await reset.click();
  await expect(reset).toHaveCount(0);
  await expect.poll(() => widthOf(page, "Email")).toBeLessThan(widened);

  // On a phone's width there is no handle.
  await page.setViewportSize({ width: 390, height: 800 });
  await expect(handle).toBeHidden();
  expect(await pageOverflows(page)).toBe(false);
  await page.context().close();
});
