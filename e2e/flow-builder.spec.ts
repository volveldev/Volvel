import { signInAs } from "./as.ts";
import { fernhillTenant } from "./fernhill.ts";
import { type Browser, expect, type Page, test } from "./test.ts";
import { expectNoAxeViolations } from "./visual.ts";

/**
 * The flow builder on a phone and by keyboard (issue #159), on a copy of Fernhill's
 * `inventory/reorder` in its sandbox, at 1440 px in light and at 390 px in dark: a step chosen
 * and changed by keyboard alone and saved with Mod+S; two steps connected with C and a step added
 * on a connection's +; the direction switched and the flow tidied, kept through a reload; at 390 px
 * the step's settings are a sheet that leaves the step in sight and closes; a test run approved as
 * the owner, with what a step got and gave; and axe in light and dark at both widths.
 *
 * Each test works on a copy of the flow of its own, removed at the end, so the flow the other
 * Fernhill specs run is never changed.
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

type Size = { width: number; theme: "light" | "dark" };
const SIZES: Size[] = [
  { width: 1440, theme: "light" },
  { width: 390, theme: "dark" },
];

/** Signs in as the owner on a page of that size and theme, with a copy of the flow of its own. */
async function open(browser: Browser, size: Size, name: string, step?: string) {
  const page = await (
    await browser.newContext({
      viewport: { width: size.width, height: size.width < 640 ? 844 : 900 },
      colorScheme: size.theme,
    })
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
  const path = `inventory/reorder-${name}-${size.width}-${stamp}`;
  const { body } = await call(page, "GET", `${W}/resources/inventory/reorder`);
  await call(page, "PUT", `${W}/drafts/${path}`, {
    kind: "flow",
    schemaVersion: 1,
    create: true,
    body: { ...body, direction: "vertical" },
  });
  made.push({ W, path });
  await page.goto(`${L}/flows/edit/${path}${step ? `?step=${step}` : ""}`);
  await card(page, "quote").waitFor();
  return { page, errors, W, L, path };
}

const card = (page: Page, id: string) => page.locator(`.react-flow__node[data-id="${id}"]`);
/** What the canvas last said to a screen reader. */
const said = (page: Page) => page.locator('p.sr-only[role="status"]');
/** The header's actions that fold into ⋯ on a phone, reached either way. */
async function headerAction(page: Page, name: string) {
  const action = page.getByRole("button", { name, exact: true });
  const more = page.getByRole("button", { name: /^More: this flow/ });
  if (!(await action.isVisible()) && (await more.isVisible())) await more.click();
  return action;
}
const noSidewaysScroll = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);

test.afterAll(async ({ browser }) => {
  const page = await (await browser.newContext()).newPage();
  await signInAs(page, OWNER);
  for (const { W, path } of made) {
    await call(page, "DELETE", `${W}/drafts/${path}`).catch(() => {});
  }
});

for (const size of SIZES) {
  const at = `at ${size.width} px in ${size.theme}`;

  test(`a step is chosen and changed by keyboard alone, saved with Mod+S, and kept through a reload, ${at} @builder`, async ({
    browser,
  }) => {
    const { page, errors } = await open(browser, size, "keys");
    // Into the canvas, and along the flow to quote: the first arrow goes to where the flow starts.
    await page.getByRole("application", { name: "The flow" }).focus();
    await page.keyboard.press("ArrowDown");
    await expect(card(page, "low")).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect(card(page, "by_hand")).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(card(page, "quote")).toBeFocused();
    // The focus ring is drawn, in the theme's focus colour.
    const ring = await card(page, "quote").evaluate(
      (one) => getComputedStyle(one.firstElementChild as Element).outlineStyle,
    );
    expect(ring).toBe("solid");
    // Enter opens its drawer at the pencil of its name; Escape comes back to the step.
    await page.keyboard.press("Enter");
    const drawer = page.getByRole("complementary", { name: "The chosen step" });
    const pencil = drawer.getByRole("button", { name: "Rename quote" });
    await expect(pencil).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(card(page, "quote")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(pencil).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(drawer.getByRole("textbox", { name: "Step name" })).toBeFocused();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type("price");
    await page.keyboard.press("Enter");
    await expect(card(page, "price")).toHaveCount(1);
    await page.keyboard.press("ControlOrMeta+s");
    await expect(page.getByText(/^Draft saved/)).toBeVisible();
    await page.reload();
    await expect(card(page, "price")).toHaveCount(1);
    await expect(card(page, "quote")).toHaveCount(0);
    expect(page.url()).toContain("step=price");
    expect(await noSidewaysScroll(page)).toBe(true);
    expect(errors).toEqual([]);
  });

  test(`two steps are connected with C, and a step is added on a connection's +, ${at} @builder`, async ({
    browser,
  }) => {
    const { page, errors } = await open(browser, size, "connect");
    const edges = page.locator(".react-flow__edge");
    const before = await edges.count();
    // From refused, by next, to place: C, Enter takes next, the arrows choose place, Enter connects.
    await card(page, "refused").focus();
    await page.keyboard.press("c");
    await expect(said(page)).toContainText("Connecting");
    if ((await said(page).textContent())?.startsWith("Connecting from")) {
      await page.keyboard.press("Enter");
    }
    for (let tries = 0; tries < 8; tries += 1) {
      if ((await said(page).textContent())?.includes(" to place,")) break;
      await page.keyboard.press("ArrowDown");
    }
    await page.keyboard.press("Enter");
    await expect(said(page)).toHaveText("Connected refused to place.");
    await expect(edges).toHaveCount(before + 1);
    await expect(card(page, "refused")).toBeFocused();

    // A connection's + by keyboard: Enter opens the picker for that connection.
    const plus = page.getByRole("button", { name: "Add a step between quote and route" });
    await plus.focus();
    await page.keyboard.press("Enter");
    const picker = page.getByRole("complementary", { name: "Steps to add" });
    await expect(picker).toContainText("Goes between quote and route");
    await page.keyboard.type("set values");
    await page.keyboard.press("Enter");
    await expect(edges).toHaveCount(before + 2);
    await page.keyboard.press("ControlOrMeta+s");
    // A reload before the save answers cancels it, and the draft reads as it was.
    await expect(page.getByText(/^Draft saved/)).toBeVisible();
    await page.reload();
    await expect(edges).toHaveCount(before + 2);
    expect(errors).toEqual([]);
  });

  test(`the direction is switched and the flow tidied, and a reload reads the same direction, ${at} @builder`, async ({
    browser,
  }) => {
    const { page, errors } = await open(browser, size, "direction");
    // Choosing the direction tidies the flow for it (#217): no "Tidy up" after it.
    await (await headerAction(page, "Left to right")).click();
    await page.keyboard.press("Escape");
    await page.keyboard.press("ControlOrMeta+s");
    await expect(page.getByText(/^Draft saved/)).toBeVisible();
    await page.reload();
    await card(page, "quote").waitFor();
    await expect(await headerAction(page, "Left to right")).toHaveAttribute("aria-pressed", "true");
    // Left to right, quote is to the left of route.
    const quote = await card(page, "quote").boundingBox();
    const route = await card(page, "route").boundingBox();
    expect((quote?.x ?? 0) < (route?.x ?? 0)).toBe(true);
    expect(errors).toEqual([]);
  });

  test(`a test run shows each step's state, is approved as the owner, and says what a step got and gave, ${at} @builder`, async ({
    browser,
  }) => {
    const { page, errors, W, path } = await open(browser, size, "run");
    const rows = (await call(page, "GET", `${W}/rows/inventory?limit=100`)).items as {
      id: string;
      sku: string;
      item: string;
    }[];
    const line = rows.find((row) => row.sku === "MED-AMOX") ?? rows[0];
    const sample = `Builder sample ${size.width} ${stamp}`;
    await call(page, "POST", `${W}/flow-samples`, {
      flow: path,
      start: "low",
      name: sample,
      input: {
        line: line?.id,
        clinic: "northside",
        sku: line?.sku,
        item: line?.item,
        on_hand: 3,
        quantity: 24,
      },
    });
    await page.getByRole("button", { name: "Test", exact: true }).click();
    const panel = page.getByRole("region", { name: "The test run" });
    await panel.getByLabel("Start from").selectOption({ label: "low (event)" });
    await panel.getByLabel("Use a sample").selectOption({ label: sample });
    await panel.getByRole("button", { name: /Run a test|Run again/ }).click();
    const banner = page.getByRole("region", { name: "Test run status" });
    await expect(banner).toContainText("waiting at approve", { timeout: 60_000 });
    await expect(card(page, "quote")).toContainText("Succeeded");
    await expect(card(page, "quote")).toHaveAttribute("aria-label", /^quote, script, .*succeeded/i);
    await banner.getByRole("button", { name: "Approve as me" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: "Approve as me" }).click();
    await expect(banner).toContainText("The test run succeeded", { timeout: 60_000 });
    // On a phone the test run is in the sheet: it is put away to reach the step under it.
    if (size.width < 640) await page.getByRole("button", { name: "Close the settings" }).click();
    await card(page, "quote").click();
    const aside = page.getByRole("complementary", { name: "The chosen step" });
    await expect(aside.getByRole("region", { name: "It got" })).toContainText("sku");
    await expect(aside.getByRole("region", { name: "It gave" })).toContainText("needs_approval");
    await page.reload();
    await expect(banner).toContainText("The test run succeeded", { timeout: 30_000 });
    await expect(page.getByRole("region", { name: "It got" })).toContainText("sku");
    expect(errors).toEqual([]);
  });
}

test("at 390 px a chosen step's settings are a sheet that leaves the step in sight, and closes to give the canvas back @builder", async ({
  browser,
}) => {
  const { page, errors } = await open(browser, { width: 390, theme: "light" }, "sheet");
  // Closed, the sheet is inert and out of the accessibility tree: it is found by its own mark.
  const sheet = page.locator("section[data-sheet]");
  await expect(sheet).toHaveAttribute("data-sheet", "closed");
  await card(page, "route").click();
  await expect(sheet).toHaveAttribute("data-sheet", "half");
  // The step stays ringed and above the sheet.
  await page.waitForTimeout(400);
  const step = await card(page, "route").boundingBox();
  const top = await sheet.boundingBox();
  expect((step?.y ?? 0) + (step?.height ?? 0)).toBeLessThanOrEqual(top?.y ?? 0);
  await expect(card(page, "route")).toHaveClass(/selected/);
  expect(await noSidewaysScroll(page)).toBe(true);
  // A step's card and the sheet's buttons are touch targets.
  expect(step?.height ?? 0).toBeGreaterThanOrEqual(44);
  for (const name of ["Close the settings", "Make the settings taller"]) {
    const box = await sheet.getByRole("button", { name }).boundingBox();
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
  }
  // A reload with the sheet open opens it again on the same step.
  await page.reload();
  await expect(sheet).toHaveAttribute("data-sheet", "half");
  // Taller, then closed by Escape: the focus goes back to the step, and the canvas has the screen.
  await sheet.getByRole("button", { name: "Make the settings taller" }).click();
  await expect(sheet).toHaveAttribute("data-sheet", "full");
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveAttribute("data-sheet", "closed");
  await expect(card(page, "route")).toBeFocused();
  // A field focused in the sheet is not under the on-screen keyboard: the viewport shrinks as one opens.
  await card(page, "quote").click();
  await expect(sheet).toHaveAttribute("data-sheet", "half");
  await sheet.getByRole("button", { name: "Rename quote" }).click();
  await sheet.getByLabel("Step name").focus();
  await page.setViewportSize({ width: 390, height: 500 });
  await page.waitForTimeout(300);
  const field = await sheet.getByLabel("Step name").boundingBox();
  expect((field?.y ?? 0) + (field?.height ?? 0)).toBeLessThanOrEqual(500);
  expect(errors).toEqual([]);
});

test("the builder has no accessibility violations, at 1440 and 390 px, in light and dark @builder", async ({
  browser,
}) => {
  for (const width of [1440, 390]) {
    for (const theme of ["light", "dark"] as const) {
      const { page } = await open(browser, { width, theme }, `axe-${theme}`, "route");
      await expectNoAxeViolations(page, `the flow builder at ${width} px in ${theme}`);
      await page.context().close();
    }
  }
});
