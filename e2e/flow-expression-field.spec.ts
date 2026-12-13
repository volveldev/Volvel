import { signInAs } from "./as.ts";
import { fernhillTenant } from "./fernhill.ts";
import { type Browser, expect, type Page, test } from "./test.ts";

/**
 * The expression field (#220) on a copy of Fernhill's `inventory/reorder` with a For each added
 * after a step that gives a list: Pick offers the lists and greys the rest with why, choosing one
 * sets the field, "Write an expression instead" opens the large editor, the whole of it by
 * keyboard, and on a phone the picker is a sheet with rows a thumb can take. A broken expression
 * says what is wrong in plain words. Each test works on a copy of its own, removed at the end.
 */

const TENANT = fernhillTenant();
const SANDBOX = process.env.E2E_FERNHILL_SANDBOX ?? "sandbox";
const OWNER = "maya.brooks@fernhill.example";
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

const made: { W: string; path: string }[] = [];

/** A copy of the reorder flow with `stock` (it gives `lines`, a list) and a For each after it. */
async function open(browser: Browser, width: number, name: string, step: string) {
  const page = await (
    await browser.newContext({ viewport: { width, height: width < 640 ? 844 : 900 } })
  ).newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(String(error).slice(0, 300)));
  await signInAs(page, OWNER);
  const tenants = await call(page, "GET", `/tenants?search=${TENANT}&limit=200`);
  const tenant = tenants.items.find((one: { slug: string }) => one.slug === TENANT);
  test.skip(!tenant, `No tenant ${TENANT}: set up the Fernhill example first.`);
  const workspaces = (await call(page, "GET", `/tenants/${tenant.id}/workspaces`)).items;
  const sandbox = workspaces.find((one: { slug: string }) => one.slug === SANDBOX);
  test.skip(!sandbox, "Fernhill's sandbox workspace is needed.");
  const W = `/tenants/${tenant.id}/workspaces/${sandbox.id}`;
  const L = `/t/${tenant.id}/workspaces/${sandbox.id}`;
  const path = `inventory/reorder-pick-${name}-${width}-${stamp}`;
  const { body } = await call(page, "GET", `${W}/resources/inventory/reorder`);
  await call(page, "PUT", `${W}/drafts/${path}`, {
    kind: "flow",
    schemaVersion: 1,
    create: true,
    body: {
      ...body,
      nodes: {
        ...body.nodes,
        quote: { ...body.nodes.quote, inputs: { ...body.nodes.quote.inputs, sku: "trigger." } },
        stock: { type: "script", script: "agent/low-stock", inputs: {} },
        each: { type: "foreach", items: "", script: "inventory/use" },
      },
      edges: [...body.edges, { from: "quote", to: "stock" }, { from: "stock", to: "each" }],
    },
  });
  made.push({ W, path });
  await page.goto(`${L}/flows/edit/${path}?step=${step}`);
  const aside = page.getByRole("complementary", { name: "The chosen step" });
  return { page, errors, aside };
}

test.afterAll(async ({ browser }) => {
  const page = await (await browser.newContext()).newPage();
  await signInAs(page, OWNER);
  for (const { W, path } of made) {
    await call(page, "DELETE", `${W}/drafts/${path}`).catch(() => {});
  }
});

test("For each's Items: Pick offers the lists, greys the rest with why, and sets the field @fernhill @builder", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const { page, errors, aside } = await open(browser, 1440, "list", "each");
  const items = aside.getByRole("button", { name: /^Items( |$)/ });
  await items.waitFor();

  // By keyboard: from the field, Tab reaches Pick next, and Enter opens the picker on its search.
  await items.focus();
  await page.keyboard.press("Tab");
  const pick = aside.getByRole("button", { name: "Select a list for Items" });
  await expect(pick).toBeFocused();
  await page.keyboard.press("Enter");
  const picker = page.getByRole("region", { name: "Items: pick a list" });
  await expect(picker.getByRole("combobox", { name: "Find a value" })).toBeFocused();

  const fits = picker.getByRole("group", { name: "Lists you can use here" });
  await expect(fits.getByRole("option").first()).toHaveAttribute("data-path", "stock.lines", {
    timeout: 15_000,
  });
  await expect(fits.getByRole("option").first()).toContainText("stock · lines");
  const others = picker.getByRole("group", { name: "Not lists" });
  // What does not fit is grayed, with its kind: the start's text fields among them.
  const item = others.getByRole("option").first();
  await expect(item).toHaveAttribute("aria-disabled", "true");
  await expect(item).toContainText(/trigger · \w+\s*text/);
  await expect(others).toContainText(/grayed because Items needs a list/);

  // Escape closes it and gives the focus back to Pick; nothing changed.
  await page.keyboard.press("Escape");
  await expect(picker).toHaveCount(0);
  await expect(pick).toBeFocused();
  await expect(items).not.toContainText("stock");

  // Open again, the arrows and Enter choose: the field reads the list's chip.
  await page.keyboard.press("Enter");
  await expect(picker.getByRole("combobox")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Enter");
  await expect(picker).toHaveCount(0);
  await expect(items).toContainText("stock · lines");
  await expect(items).toBeFocused();

  // "Write an expression instead" is the large editor, as ↗ is.
  await pick.click();
  await picker.getByRole("button", { name: "Write an expression instead" }).click();
  const large = page.getByRole("dialog", { name: "Items", exact: true });
  await expect(large.getByText("Data you can use here")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(large).toHaveCount(0);
  await aside.getByRole("button", { name: "Open editor for Items" }).click();
  await expect(page.getByRole("dialog", { name: "Items", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  expect(errors).toEqual([]);
});

test("a broken expression says what is wrong in plain words, with no fix offered @fernhill @builder", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const { page, aside } = await open(browser, 1440, "words", "quote");
  const sku = aside.getByRole("button", { name: /^sku( |$)/ });
  await sku.waitFor();
  await expect(aside.getByText('"trigger." needs a name after the dot')).toBeVisible({
    timeout: 15_000,
  });
  await expect(aside.getByText(/IDENTIFIER|EOF/)).toHaveCount(0);
  await expect(aside.getByRole("button", { name: /^Use / })).toHaveCount(0);
  // The quantity reads its sample from the saved sample, or its type before one is there.
  await expect(aside.getByRole("button", { name: /^quantity( |$)/ })).toContainText(
    /trigger · quantity\s*(= \d+|number)/,
  );
  // Typing on the chips edits in place; Escape is back on the chips.
  await sku.focus();
  await page.keyboard.press("s");
  await page.locator("[data-cel-editor] .monaco-editor.focused, textarea:focus").first().waitFor();
  await page.keyboard.press("Escape");
  if (await page.locator("[data-cel-editor]").count()) await page.keyboard.press("Escape");
  await expect(sku).toContainText("trigger · s");
});

test("on a phone the picker is a sheet from the bottom with rows a thumb can take @fernhill @builder", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const { page, aside } = await open(browser, 390, "phone", "each");
  await aside.getByRole("button", { name: "Select a list for Items" }).click();
  const picker = page.getByRole("region", { name: "Items: pick a list" });
  const first = picker.getByRole("group", { name: "Lists you can use here" }).getByRole("option");
  await first.first().waitFor({ timeout: 15_000 });
  // Once its motion is done, it sits on the bottom edge, the width of the screen.
  const viewport = page.viewportSize();
  await expect
    .poll(async () => {
      const sheet = await picker.boundingBox();
      return sheet && [Math.round(sheet.y + sheet.height), Math.round(sheet.width)];
    })
    .toEqual([viewport?.height, viewport?.width]);
  // POLISH-005: 44 px rows.
  expect((await first.first().boundingBox())?.height).toBeGreaterThanOrEqual(44);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
    ),
  ).toBe(true);
  await first.first().click();
  await expect(picker).toHaveCount(0);
  await expect(aside.getByRole("button", { name: /^Items( |$)/ })).toContainText("stock · lines");
});
