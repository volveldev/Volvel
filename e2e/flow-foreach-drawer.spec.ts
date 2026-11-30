import { signInAs } from "./as.ts";
import { fernhillTenant } from "./fernhill.ts";
import { type Browser, expect, type Page, test } from "./test.ts";

/**
 * The For each drawer (board 10, without its fix buttons) on a copy of Fernhill's
 * `inventory/reorder` with a For each added after a step that gives a list. With nothing to run
 * and a list not every start sends, the drawer counts two problems, says the gap in red in its
 * sentence, marks the Script box and says the rest in words, with no button. Pick on Items offers
 * the lists; the Options row opens the shared Options editor and says what changed; A flow keeps
 * Items and one Undo brings the script back. On a phone, the drawer is a sheet. Each test works on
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
async function open(browser: Browser, width: number, name: string) {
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
      },
      edges: [...body.edges, { from: "quote", to: "stock" }, { from: "stock", to: "each" }],
    },
  });
  made.push({ W, path });
  await page.goto(`${L}/flows/edit/${path}?step=each`);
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
  await drawer.getByRole("button", { name: "Pick a list for Items" }).click();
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

test("on a phone the For each drawer is a sheet and the list picker one too @fernhill @builder", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const { page, aside } = await open(browser, 390, "phone");
  const drawer = aside.locator("[data-step-drawer=foreach]");
  await drawer.waitFor();
  await expect(drawer.locator("[data-sentence] [data-gap]")).toHaveText("no script yet");
  await drawer.getByRole("button", { name: "Pick a list for Items" }).click();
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
