import { signInAs } from "./as.ts";
import { fernhillTenant } from "./fernhill.ts";
import { expect, type Page, test } from "./test.ts";

/**
 * A test run in the flow builder (issue #158), walked on Fernhill's `inventory/reorder` in its
 * sandbox: a sample is picked, the run waits at `approve`, each step says its state on the graph,
 * a step shows what it got and gave, the owner approves as themselves, the run is in the address
 * and survives a reload, a sample is saved from it, and a second run is stopped. At 390 px the
 * banner wraps and its buttons are 44 px targets.
 */

const TENANT = fernhillTenant();
const SANDBOX = process.env.E2E_FERNHILL_SANDBOX ?? "sandbox";
const OWNER = "maya.brooks@fernhill.example";
const stamp = Date.now().toString(36);
const SAMPLE = `Amoxicillin low ${stamp}`;
const SAVED = `Saved from a run ${stamp}`;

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

test.describe.configure({ mode: "serial" });

let W: string;
let L: string;
const ids: string[] = [];

async function open(page: Page) {
  await signInAs(page, OWNER);
  const tenants = await call(page, "GET", `/tenants?search=${TENANT}&limit=200`);
  const tenant = tenants.items.find((one: { slug: string }) => one.slug === TENANT);
  test.skip(!tenant, `No tenant ${TENANT}: set up the Fernhill example first.`);
  const workspaces = (await call(page, "GET", `/tenants/${tenant.id}/workspaces`)).items;
  const sandbox = workspaces.find((one: { slug: string }) => one.slug === SANDBOX);
  test.skip(!sandbox, "Fernhill's sandbox workspace is needed.");
  W = `/tenants/${tenant.id}/workspaces/${sandbox.id}`;
  L = `/t/${tenant.id}/workspaces/${sandbox.id}`;
}

/** The sample "Amoxicillin low", for the flow's event start `low`: a real stock line, so `place` can run. */
async function keepSample(page: Page) {
  if (ids.length > 0) return;
  const rows = (await call(page, "GET", `${W}/rows/inventory?limit=100`)).items as {
    id: string;
    sku: string;
    item: string;
  }[];
  const line = rows.find((row) => row.sku === "MED-AMOX") ?? rows[0];
  if (!line) throw new Error("Fernhill has no stock lines.");
  const made = await call(page, "POST", `${W}/flow-samples`, {
    flow: "inventory/reorder",
    start: "low",
    name: SAMPLE,
    input: {
      line: line.id,
      clinic: "northside",
      sku: line.sku,
      item: line.item,
      on_hand: 3,
      quantity: 24,
    },
  });
  ids.push(made.id);
}

async function startTest(page: Page) {
  await page.goto(`${L}/flows/edit/inventory/reorder`);
  const canvas = page.getByTestId("flow-canvas");
  await canvas.getByText("quote", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Test", exact: true }).click();
  const panel = page.getByRole("region", { name: "The test run" });
  await panel.getByLabel("Start from").selectOption({ label: "low (event)" });
  await panel.getByLabel("Use a sample").selectOption({ label: SAMPLE });
  await panel.getByRole("button", { name: /Run a test|Run again/ }).click();
  return { canvas, panel, banner: page.getByRole("region", { name: "Test run status" }) };
}

test.afterAll(async ({ browser }) => {
  const page = await (await browser.newContext()).newPage();
  await signInAs(page, OWNER);
  const found = await call(page, "GET", `${W}/flow-samples?flow=inventory/reorder&start=low`);
  for (const one of found.items as { id: string; name: string }[]) {
    if (ids.includes(one.id) || one.name === SAVED) {
      await call(page, "DELETE", `${W}/flow-samples/${one.id}`);
    }
  }
});

test("a test run waits at the approval, shows each step, is approved as the owner, kept in the address, and stopped @builder", async ({
  browser,
}) => {
  const page = await (
    await browser.newContext({ viewport: { width: 1440, height: 900 } })
  ).newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(String(error).slice(0, 300)));
  await open(page);
  await keepSample(page);
  const { canvas, banner } = await startTest(page);

  await expect(banner).toContainText(
    `waiting at approve, started by low with the sample “${SAMPLE}”`,
    {
      timeout: 60_000,
    },
  );
  await expect(canvas.getByText("Succeeded", { exact: true })).toHaveCount(3);
  await expect(canvas.getByText("Not reached", { exact: true })).toHaveCount(3);
  await expect(canvas.getByText("Waiting for approval", { exact: true })).toBeVisible();
  expect(page.url()).toContain("run=");

  // What `quote` got and gave, typed.
  await canvas.getByText("quote", { exact: true }).click();
  const aside = page.getByRole("complementary", { name: "The chosen step" });
  const got = aside.getByRole("region", { name: "It got" });
  await expect(got).toContainText("sku");
  await expect(got).toContainText("quantity");
  const gave = aside.getByRole("region", { name: "It gave" });
  await expect(gave).toContainText("needs_approval");
  await expect(gave).toContainText("lead_days");
  await expect(aside.getByRole("button", { name: "Run from this step again" })).toBeVisible();

  // Approve as the owner, with a note; the run goes on and ends.
  await banner.getByRole("button", { name: "Approve as me" }).focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox").fill("Looks right");
  await dialog.getByRole("button", { name: "Approve as me" }).click();
  await expect(banner).toContainText("The test run succeeded", { timeout: 60_000 });
  await expect(canvas.getByText("Not reached", { exact: true })).toHaveCount(1);

  // A reload shows the same run and the same step (POLISH-006).
  await page.reload();
  await expect(banner).toContainText("The test run succeeded", { timeout: 30_000 });
  expect(page.url()).toContain("step=quote");
  await expect(page.getByRole("region", { name: "It got" })).toContainText("sku");

  // The run's start, kept as a sample.
  await page.getByRole("button", { name: "Save as a sample" }).click();
  const naming = page.getByRole("dialog");
  await naming.getByRole("textbox").fill(SAVED);
  await naming.getByRole("button", { name: "Save the sample" }).click();
  await expect(page.getByText(`Saved the sample “${SAVED}”`)).toBeVisible();

  // A second run is stopped while it waits.
  const panel = page.getByRole("region", { name: "The test run" });
  await panel.getByLabel("Start from").selectOption({ label: "low (event)" });
  await panel.getByLabel("Use a sample").selectOption({ label: SAMPLE });
  await panel.getByRole("button", { name: /Run again|Run a test/ }).click();
  await expect(banner).toContainText("waiting at approve", { timeout: 60_000 });
  await banner.getByRole("button", { name: "Stop" }).click();
  await expect(banner).toContainText("The test run was stopped", { timeout: 30_000 });
  await expect(banner.getByRole("button", { name: "Run again" })).toBeVisible();
  expect(errors).toEqual([]);
});

test("at 390 px the banner wraps over the graph and its buttons are 44 px targets @builder", async ({
  browser,
}) => {
  const page = await (
    await browser.newContext({ viewport: { width: 390, height: 844 } })
  ).newPage();
  await open(page);
  await keepSample(page);
  const { banner } = await startTest(page);
  await expect(banner).toContainText("waiting at approve", { timeout: 60_000 });
  for (const name of ["Approve as me", "Stop"]) {
    const box = await banner.getByRole("button", { name }).boundingBox();
    expect(box?.height).toBeGreaterThanOrEqual(44);
  }
  const bounds = await banner.boundingBox();
  expect(bounds?.x).toBeGreaterThanOrEqual(0);
  expect((bounds?.x ?? 0) + (bounds?.width ?? 0)).toBeLessThanOrEqual(390);
  // The page does not scroll sideways.
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await banner.getByRole("button", { name: "Stop" }).click();
  await expect(banner).toContainText("The test run was stopped", { timeout: 30_000 });
});
