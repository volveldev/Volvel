import { pageAs } from "./as.ts";
import { fernhillTenant } from "./fernhill.ts";
import { brokenWords } from "./measure.ts";
import { expect, type Page, test } from "./test.ts";

/**
 * A console table's columns are resized, and keep their widths for the person (#735): on
 * Members, by keyboard, through a reload, and back to the default with Reset widths, which is in
 * the list's toolbar line, on the left (#787). A widened column scrolls the table sideways
 * in its panel, never the page, and moves only its own right edge (#861).
 */
const TENANT = fernhillTenant();

const widthOf = (page: Page, name: string) =>
  page
    .getByRole("columnheader", { name: new RegExp(`^${name}`) })
    .first()
    .evaluate((cell) => Math.round(cell.getBoundingClientRect().width));
const edgesOf = (page: Page, name: string) =>
  page
    .getByRole("columnheader", { name: new RegExp(`^${name}`) })
    .first()
    .evaluate((cell) => {
      const box = cell.getBoundingClientRect();
      return [Math.round(box.left), Math.round(box.right)];
    });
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
  const name = await edgesOf(page, "Name");
  const status = await widthOf(page, "Status");

  // A drag on the right edge of Email, a column in the middle, moves only that edge (#861): Name,
  // on its left, keeps its place, and Status, on its right, keeps its width.
  const grip = await handle.boundingBox();
  if (!grip) throw new Error("no handle");
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  for (let i = 1; i <= 5; i++)
    await page.mouse.move(grip.x + grip.width / 2 + i * 20, grip.y + grip.height / 2);
  await page.mouse.up();
  await expect.poll(() => widthOf(page, "Email")).toBeGreaterThanOrEqual(from + 99);
  expect(await widthOf(page, "Email")).toBeLessThanOrEqual(from + 101);
  expect(await edgesOf(page, "Name")).toEqual(name);
  expect(Math.abs((await widthOf(page, "Status")) - status)).toBeLessThanOrEqual(1);

  // Shift and Right widens it 64 px at a time; the handle says its width.
  await handle.focus();
  const kept = page.waitForResponse(
    (response) =>
      response.url().includes("/me/preferences/columns") && response.request().method() === "PUT",
  );
  for (let i = 0; i < 12; i++) await page.keyboard.press("Shift+ArrowRight");
  await expect.poll(() => widthOf(page, "Email")).toBeGreaterThan(from + 600);
  expect(await edgesOf(page, "Name")).toEqual(name);
  expect(Number(await handle.getAttribute("aria-valuenow"))).toBeGreaterThan(from + 600);
  expect(await pageOverflows(page)).toBe(false);
  expect((await kept).status()).toBe(204);

  // A reload keeps it.
  const widened = await widthOf(page, "Email");
  await page.reload();
  await expect(handle).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => widthOf(page, "Email")).toBe(widened);

  // Reset widths is in the list's toolbar line, on the left (#787): above the table's heading row,
  // its left edge at the first column's text.
  await expect(reset).toBeVisible();
  await expect(
    page.locator("[data-header-filters]").getByRole("button", { name: "Reset widths" }),
  ).toBeVisible();
  const table = page.locator('table[aria-label="Members"]');
  const at = await reset.boundingBox();
  const heading = await table.locator("thead tr").boundingBox();
  const first = await table
    .locator("thead th")
    .first()
    .evaluate((cell) => {
      const box = cell.getBoundingClientRect();
      return box.left + Number.parseFloat(getComputedStyle(cell).paddingLeft);
    });
  expect(at && heading && at.y + at.height <= heading.y).toBe(true);
  expect(Math.abs((at?.x ?? 0) - first)).toBeLessThanOrEqual(1);

  // Reset widths goes back to the default, and leaves the focus on the first column's handle; the
  // table does not move when the button goes.
  const top = (await table.boundingBox())?.y;
  await reset.focus();
  await page.keyboard.press("Enter");
  await expect(reset).toHaveCount(0);
  await expect.poll(() => widthOf(page, "Email")).toBeLessThan(widened);
  await expect(page.locator("thead [data-resize-handle]").first()).toBeFocused();
  expect((await table.boundingBox())?.y).toBe(top);

  // On a phone's width there is no handle.
  await page.setViewportSize({ width: 390, height: 800 });
  await expect(handle).toBeHidden();
  expect(await pageOverflows(page)).toBe(false);
  await page.context().close();
});

test("@access @fernhill no word in a list's cells breaks inside it, at 1440, 768 and 390 px (#876)", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const page = await pageAs(browser, "maya", { viewport: { width: 1440, height: 900 } });
  const read = async (path: string) => (await page.context().request.get(`/api/v1${path}`)).json();
  const tenants = await read("/tenants");
  const tenant = (tenants.items ?? tenants).find((one: { slug: string }) => one.slug === TENANT);
  const workspaces = await read(`/tenants/${tenant.id}/workspaces`);
  const sandbox = (workspaces.items ?? workspaces).find(
    (one: { slug: string }) => one.slug === (process.env.E2E_FERNHILL_SANDBOX ?? "sandbox"),
  );
  // Secrets has PAYFERN_SIGNING_SECRET, used by payments/payfern and set by an email; Access has
  // emails and role keys such as decides_approvals.
  const lists = [
    ["Secrets", `/t/${tenant.id}/workspaces/${sandbox.id}/secrets`, "PAYFERN_SIGNING_SECRET"],
    ["Access", `/t/${tenant.id}/access`, "decides_approvals"],
  ] as const;
  const broken: string[] = [];
  for (const width of [1440, 768, 390]) {
    await page.setViewportSize({ width, height: 900 });
    for (const [name, path, shows] of lists) {
      await page.goto(path);
      await expect(page.locator("main table tbody").getByText(shows).first()).toBeVisible({
        timeout: 30_000,
      });
      // The widths settle once the table has measured what its cells hold.
      await page.waitForTimeout(500);
      for (const word of await brokenWords(page)) broken.push(`${name} at ${width}: ${word}`);
    }
  }
  expect(broken).toEqual([]);

  // On a phone, Used by and Last set give way, and what they say is under the secret's name.
  await page.goto(lists[0][1]);
  const row = page.locator("main table tbody tr").first();
  await expect(row.getByText("PAYFERN_SIGNING_SECRET")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("columnheader", { name: "Used by" })).toBeHidden();
  await expect(page.getByRole("columnheader", { name: "Last set" })).toBeHidden();
  await expect(row.getByText(/^Last set /)).toBeVisible();
  await expect(row.getByRole("link", { name: "payments/payfern" })).toBeVisible();
  await page.context().close();
});
