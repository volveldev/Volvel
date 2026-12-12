import { signInAs } from "./as.ts";
import { fernhillTenant } from "./fernhill.ts";
import { type Browser, expect, type Page, test } from "./test.ts";

/**
 * The For each drawer (board 10, without its fix buttons) on a copy of Fernhill's
 * `inventory/reorder` with a For each added after a step that gives a list. With nothing to run
 * and a list not every start sends, the drawer counts two problems, says the gap in red in its
 * sentence, marks the Script box and says the rest in words, with no button. Pick on Items offers
 * the lists; the Options row opens the shared Options editor and says what changed; A flow keeps
 * Items and one Undo brings the script back. A Script step with no script says its gap the same
 * way, and both drawers say the same when the scripts could not be read, with a Try again that
 * reads them again. On a phone, the drawer is a sheet. Each test works on
 * a copy of its own, removed at the end.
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

/** A copy of the reorder flow with `stock` (it gives `lines`, a list) and `each` after it. */
async function open(
  browser: Browser,
  width: number,
  name: string,
  { step = "each", nodes = {} }: { step?: string; nodes?: Record<string, unknown> } = {},
) {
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
  const path = `inventory/reorder-each-${name}-${width}-${stamp}`;
  const { body } = await call(page, "GET", `${W}/resources/inventory/reorder`);
  await call(page, "PUT", `${W}/drafts/${path}`, {
    kind: "flow",
    schemaVersion: 1,
    create: true,
    body: {
      ...body,
      nodes: {
        ...body.nodes,
        stock: { type: "script", script: "agent/low-stock", inputs: {} },
        each: { type: "foreach", items: "trigger.items" },
        ...nodes,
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

test("For each: the gaps are said, a list is picked, and the Options are set @fernhill @builder", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const { page, errors, aside } = await open(browser, 1440, "drawer");
  const drawer = aside.locator("[data-step-drawer=foreach]");
  await drawer.waitFor();

  // Two problems: nothing to run, and a list not every start sends.
  await expect(drawer.getByRole("button", { name: /^2 problems on this step/ })).toBeVisible({
    timeout: 15_000,
  });
  await expect(drawer.locator("[data-sentence] [data-gap]")).toHaveText("no script yet");
  const runs = drawer.getByRole("group", { name: "What it runs for each item" });
  await expect(runs.getByRole("radio", { name: "A script" })).toBeChecked();
  await expect(drawer.getByPlaceholder("Choose a script")).toHaveAttribute("aria-invalid", "true");
  await expect(
    drawer.getByText("each needs a script or a flow to run for each item."),
  ).toBeVisible();
  // Problems are words: no button to fix them.
  await expect(drawer.locator("[data-problem] button")).toHaveCount(0);
  await expect(drawer.getByRole("button", { name: /^Use / })).toHaveCount(0);

  // The segmented control by keyboard: the arrows move between A script and A flow.
  await runs.getByRole("radio", { name: "A script" }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(runs.getByRole("radio", { name: "A flow" })).toBeChecked();
  await expect(drawer.getByRole("button", { name: /^Items( |$)/ })).toContainText(
    "trigger · items",
  );
  await page.keyboard.press("ControlOrMeta+z");
  await expect(runs.getByRole("radio", { name: "A script" })).toBeChecked();

  // Pick on Items offers the lists; choosing one sets it, and its problem goes.
  await drawer.getByRole("button", { name: "Choose a list for Items" }).click();
  const picker = page.getByRole("region", { name: "Items: pick a list" });
  const fits = picker.getByRole("group", { name: "Lists you can use here" });
  await expect(fits.getByRole("option").first()).toHaveAttribute("data-path", "stock.lines", {
    timeout: 15_000,
  });
  await expect(picker.getByRole("group", { name: "Not lists" })).toContainText(
    /grayed because Items needs a list/,
  );
  await fits.getByRole("option").first().click();
  await expect(drawer.getByRole("button", { name: /^Items( |$)/ })).toContainText("stock · lines");
  await expect(drawer.getByRole("button", { name: /^1 problem on this step/ })).toBeVisible();

  // The Options row says the defaults, opens the shared editor, and says what changed.
  const options = drawer.getByRole("button", { name: /^Options/ });
  await expect(options).toContainText("One at a time · stops at the first failure");
  await options.click();
  const editor = page.getByRole("dialog", { name: /Options/ });
  // The radios are drawn by their labels: a person presses the label.
  await editor.locator("label", { hasText: /^4$/ }).click();
  await expect(editor.getByRole("radio", { name: "4" })).toBeChecked();
  await editor.getByText("Skip it and keep going").click();
  await expect(editor.getByRole("radio", { name: /Skip it and keep going/ })).toBeChecked();
  await page.keyboard.press("Escape");
  await expect(editor).toHaveCount(0);
  await expect(options).toContainText("4 at once · keeps going past a failed item");
  expect(errors).toEqual([]);
});

test("the Script and For each drawers say the same when the scripts could not be read, and Try again reads them @fernhill @builder", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const { page, errors, aside } = await open(browser, 1440, "failed");
  // The workspace's scripts fail until Try again is pressed.
  let failing = true;
  await page.route(/\/api\/v1\/tenants\/[^/]+\/workspaces\/[^/]+\/scripts(\?|$)/, (route) =>
    failing
      ? route.fulfill({
          status: 500,
          contentType: "application/problem+json",
          body: JSON.stringify({ status: 500, detail: "The store is down." }),
        })
      : route.continue(),
  );
  await page.reload();
  for (const kind of ["foreach", "script"] as const) {
    if (kind === "script") {
      const url = new URL(page.url());
      url.searchParams.set("step", "stock");
      await page.goto(url.toString());
    }
    // The For each's Try again is pressed while the scripts still fail; the Script's once they read.
    const drawer = aside.locator(`[data-step-drawer=${kind}]`);
    await drawer.waitFor();
    const failed = drawer.getByText(/^The scripts could not be read\./);
    await expect(failed).toBeVisible({ timeout: 15_000 });
    await expect(drawer.getByText(/The scripts could not be read/)).toHaveCount(1);
    // Try again is reached by keyboard and pressed with Enter.
    await failed.getByRole("button", { name: "Try again" }).focus();
    if (kind === "script") failing = false;
    await page.keyboard.press("Enter");
    if (kind === "script") await expect(drawer.getByText(/could not be read/)).toHaveCount(0);
    else await expect(failed).toBeVisible();
  }
  expect(errors).toEqual([]);
});

test("a Script step with no script says the gap in red, marks its box, and says the problem once @fernhill @builder", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  // What a Script step added from the picker holds before a script is chosen.
  const { aside, errors } = await open(browser, 1440, "blank", {
    step: "stock",
    nodes: { stock: { type: "script", script: "" } },
  });
  const drawer = aside.locator("[data-step-drawer=script]");
  await drawer.waitFor();
  await expect(drawer.locator("[data-sentence]")).toContainText(/^Runs no script yet\./);
  await expect(drawer.locator("[data-sentence] [data-gap]")).toHaveText("no script yet");
  await expect(drawer.getByPlaceholder("Choose a script")).toHaveAttribute("aria-invalid", "true");
  await expect(drawer.getByText("stock has no script chosen.")).toHaveCount(1);
  await expect(drawer.locator("[data-problem] button")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("on a phone the For each drawer is a sheet and the list picker one too @fernhill @builder", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const { page, aside } = await open(browser, 390, "phone");
  const drawer = aside.locator("[data-step-drawer=foreach]");
  await drawer.waitFor();
  await expect(drawer.locator("[data-sentence] [data-gap]")).toHaveText("no script yet");
  await drawer.getByRole("button", { name: "Choose a list for Items" }).click();
  const picker = page.getByRole("region", { name: "Items: pick a list" });
  await picker.getByRole("option").first().waitFor({ timeout: 15_000 });
  const viewport = page.viewportSize();
  await expect
    .poll(async () => {
      const sheet = await picker.boundingBox();
      return sheet && Math.round(sheet.width);
    })
    .toBe(viewport?.width);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
    ),
  ).toBe(true);
});
