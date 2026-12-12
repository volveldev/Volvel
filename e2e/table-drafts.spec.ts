import { signInAs } from "./as.ts";
import { expect, type Page, test } from "./test.ts";

/**
 * A table is changed as a script or a flow is (#272): a change made on the table screen is a
 * draft, the live table and its rows stay as they are, the screen says a draft waits with what
 * it changes, the release screen lists it beside the other drafts, and a deploy makes it real.
 * Removing a column that holds data is said before the deploy; discarding leaves the table as it
 * was; a new table is a draft until it is deployed. Each is read back from the API.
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

const liveColumns = async (table: string) =>
  ((await call(page, "GET", `${W}/tables/${table}`)).columns as { name: string; status: string }[])
    .filter((column) => column.status === "active")
    .map((column) => column.name)
    .sort();

test.beforeAll(async ({ browser }) => {
  test.setTimeout(120_000);
  page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
  await signInAs(page, "operator");
  const tenant = await call(page, "POST", "/tenants", {
    slug: `table-drafts-${stamp}`,
    name: "Table drafts",
    addCreator: true,
  });
  const dev = await call(page, "POST", `/tenants/${tenant.id}/workspaces`, {
    slug: "dev",
    name: "Dev",
    type: "dev",
  });
  W = `/tenants/${tenant.id}/workspaces/${dev.id}`;
  link = `/t/${tenant.id}/workspaces/${dev.id}`;
  await call(page, "PUT", `${W}/drafts/inventory`, {
    kind: "table",
    schemaVersion: 1,
    body: { columns: { item: { type: "text" }, note: { type: "text" } } },
    create: true,
  });
  await call(page, "POST", `${W}/changes/deploy`, {});
  await call(page, "POST", `${W}/rows/inventory`, { item: "Kibble", note: "Top shelf" });
});

test.afterAll(async () => {
  await page.context().close();
});

test("a column added on the table screen is a draft until it is deployed @data", async () => {
  await page.goto(`${link}/tables/inventory?view=definition`);
  await page.getByRole("button", { name: "Add column" }).click();
  const dialog = page.getByRole("dialog", { name: "Add column" });
  await dialog.getByLabel("Name").fill("shelf");
  await dialog.getByRole("button", { name: "Add column" }).click();
  await expect(dialog).toBeHidden();

  // The screen says a draft waits, and what it changes; the live table and its rows are as they were.
  const waiting = page.getByRole("region", { name: "Draft of this table" });
  await expect(waiting.getByText("Draft waiting", { exact: true })).toBeVisible();
  await expect(waiting.getByText("Adds the column shelf.")).toBeVisible();
  expect(await liveColumns("inventory")).toEqual(["item", "note"]);
  expect((await call(page, "GET", `${W}/rows/inventory`)).items).toHaveLength(1);
  // It holds after a reload.
  await page.reload();
  await expect(waiting.getByText("Adds the column shelf.")).toBeVisible();

  // The release screen lists it beside the other drafts, and says what deploying does.
  await page.goto(`${link}/release`);
  await expect(page.getByRole("link", { name: "inventory" })).toBeVisible();
  await expect(page.getByText("Adds the column shelf.")).toBeVisible();
  await expect(page.getByText(/Table inventory: column shelf added\./)).toBeVisible();
  await page.getByRole("button", { name: "Deploy 1 change" }).click();
  await expect.poll(() => liveColumns("inventory")).toEqual(["item", "note", "shelf"]);
});

test("removing a column that holds data is said before the deploy, and discarding leaves the table as it was @data", async () => {
  await page.goto(`${link}/tables/inventory?view=definition`);
  await page.getByRole("row", { name: /note/ }).getByRole("button", { name: "Retire" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Retire" }).click();
  const waiting = page.getByRole("region", { name: "Draft of this table" });
  await expect(waiting.getByText("Retires the column note; its data is kept.")).toBeVisible();
  await expect(
    waiting.getByText(/The column note of inventory holds a value in 1 row\./),
  ).toBeVisible();

  await waiting.getByRole("button", { name: "Delete draft" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete draft" }).click();
  await expect(waiting).toBeHidden();
  expect(await liveColumns("inventory")).toEqual(["item", "note", "shelf"]);
  expect((await call(page, "GET", `${W}/drafts`)).items).toEqual([]);
});

test("a new table is a draft, listed as one, and made by its deploy @data", async () => {
  await page.goto(`${link}/tables`);
  await page.getByRole("button", { name: "Create table" }).click();
  const sheet = page.getByRole("dialog", { name: "Create table" });
  await sheet.getByLabel("Name", { exact: true }).fill("suppliers");
  await sheet.getByLabel("First column").fill("company");
  await sheet.getByRole("button", { name: "Create table" }).click();

  await expect(page).toHaveURL(/\/tables\/suppliers\?view=definition/);
  const waiting = page.getByRole("region", { name: "Draft of this table" });
  await expect(waiting.getByText("Draft, never deployed", { exact: true })).toBeVisible();
  expect(
    await page.evaluate(
      async (path) => (await fetch(`/api/v1${path}`)).status,
      `${W}/tables/suppliers`,
    ),
  ).toBe(404);

  await page.goto(`${link}/tables`);
  await expect(
    page
      .getByRole("row", { name: /suppliers/ })
      .getByText("Draft, never deployed", { exact: true }),
  ).toBeVisible();
  await page.getByRole("link", { name: "suppliers" }).click();
  await waiting.getByRole("button", { name: "Deploy" }).click();
  await page.getByRole("menuitem", { name: "This change only" }).click();
  await expect(page.getByText(/^Deployed suppliers as version/)).toBeVisible();
  await expect.poll(() => liveColumns("suppliers")).toEqual(["company"]);
});
