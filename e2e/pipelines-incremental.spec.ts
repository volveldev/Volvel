import { signInAs } from "./as.ts";
import {
  checksPass,
  doneWith,
  modelSheet,
  pickUpdates,
  saveModel,
  segment,
} from "./model-editor.ts";
import { expect, type Page, test } from "./test.ts";
import { expectNoAxeViolations } from "./visual.ts";

/**
 * Incremental and history settings in the console (#528, decisions 0019 and 0020): a model set in
 * the editor to read only new rows says so in its one sentence, is deployed, runs twice, and its
 * table's page shows the window its last run read and the highest value it kept; its Run menu
 * offers a full refresh, saying what it does first. A merge model switched to keep each version
 * is read in the deploy review before it is deployed.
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

/** Runs a model and waits for its pipeline run to end. */
async function runOnce(model: string) {
  const started = await call(page, "POST", `${W}/models/run`, { model });
  await expect
    .poll(
      async () =>
        (await call(page, "GET", `${W}/pipeline-runs/${started.pipelineRun.id}`)).pipelineRun
          .status,
      { timeout: 60_000 },
    )
    .toBe("succeeded");
}

test.beforeAll(async ({ browser }) => {
  test.setTimeout(120_000);
  page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  await signInAs(page, "operator");
  const tenant = await call(page, "POST", "/tenants", {
    slug: `incremental-${stamp}`,
    name: "Incremental",
    addCreator: true,
  });
  const dev = await call(page, "POST", `/tenants/${tenant.id}/workspaces`, {
    slug: "dev",
    name: "Dev",
    type: "dev",
  });
  W = `/tenants/${tenant.id}/workspaces/${dev.id}`;
  link = `/t/${tenant.id}/workspaces/${dev.id}`;
  await call(page, "PUT", `${W}/drafts/shop/orders`, {
    kind: "table",
    schemaVersion: 1,
    body: {
      columns: { code: { type: "text" }, region: { type: "text" }, changed: { type: "timestamp" } },
    },
    create: true,
  });
  for (const name of ["sales/orders", "sales/customers"]) {
    await call(page, "PUT", `${W}/drafts/${name}`, {
      kind: "model",
      schemaVersion: 1,
      body: {
        sql: 'select code, region, changed as changed_at\nfrom "shop/orders"\n',
        writeMode: "merge",
        mergeKey: ["code"],
      },
      create: true,
    });
  }
  await call(page, "POST", `${W}/changes/deploy`, {});
  await call(page, "POST", `${W}/rows/shop/orders`, {
    rows: [
      { code: "a", region: "north", changed: "2026-12-01T10:00:00Z" },
      { code: "b", region: "south", changed: "2026-12-02T10:00:00Z" },
    ],
  });
  await runOnce("sales/customers");
});

test.afterAll(async () => {
  await page.context().close();
});

test("a model set in the editor to read only new rows says so, runs twice, and its table shows the window @pipelines", async () => {
  await page.goto(`${link}/pipelines/edit/sales/orders`);
  await expect(checksPass(page)).toBeVisible();
  const updates = await modelSheet(page, "how it updates");
  await segment(updates, "Each run reads", "Only rows newer than…");
  await updates.getByLabel("By", { exact: true }).selectOption("changed_at");
  await doneWith(updates);
  // The rail says it in a sentence, the one every screen says (#680).
  await expect(
    page
      .getByRole("complementary", { name: "The model's settings" })
      .getByText("Updates rows by code.", { exact: true }),
  ).toBeVisible();
  await saveModel(page, "sales/orders");
  const saved = await call(page, "GET", `${W}/drafts/sales/orders`);
  expect(saved.body.incremental).toEqual({ by: "changed_at" });
  // The File view writes the YAML's twin of each field.
  await page.getByText("File", { exact: true }).click();
  await expect(page.locator(".monaco-editor").last()).toContainText("incremental:");

  await call(page, "POST", `${W}/changes/deploy`, {});
  await runOnce("sales/orders");
  await call(page, "POST", `${W}/rows/shop/orders`, {
    rows: [{ code: "c", region: "east", changed: "2026-12-03T10:00:00Z" }],
  });
  await runOnce("sales/orders");

  await page.goto(`${link}/tables/sales/orders?view=history`);
  const kept = page.getByRole("definition").filter({ hasText: "By changed_at, from" });
  await expect(kept.first()).toBeVisible();
  await expect(page.getByText("Highest kept")).toBeVisible();
  await expectNoAxeViolations(page, "a derived table's history, read by a window");
  await page.reload();
  await expect(page.getByText("Highest kept")).toBeVisible();

  // Run ▾ on its pipeline's page offers a full refresh, each choice saying what it does (#676).
  await page.goto(`${link}/pipelines/p/sales?view=list&model=sales/orders`);
  await page.getByRole("button", { name: "Run sales/orders" }).click();
  // A model that reads only new rows rewrites its window, not its whole table.
  const alone = page.getByRole("menuitem", { name: /Run this model/ });
  await expect(alone).toContainText("Rewrites");
  await expect(alone).not.toContainText("whole table");
  const full = page.getByRole("menuitem", { name: /Run a full refresh/ });
  await expect(full).toContainText("Reads every row and replaces its table whole");
  await full.click();
  const sheet = page.getByRole("dialog", { name: "Run a full refresh" });
  await expect(sheet).toContainText("A full refresh reads every row and replaces the table whole");
  await expect(sheet.getByRole("button", { name: "Run a full refresh" })).toBeEnabled();
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
});

test("a merge model switched to keep each version is read in the deploy review before it is deployed @pipelines", async () => {
  await page.goto(`${link}/pipelines/edit/sales/customers`);
  await expect(checksPass(page)).toBeVisible();
  const updates = await modelSheet(page, "how it updates");
  await pickUpdates(updates, "Keep every version");
  await updates.getByLabel("A key no longer given").selectOption("keep");
  await doneWith(updates);
  // The popover holds the focus while open: the rail says the new sentence once it closes.
  await expect(
    page
      .getByRole("complementary", { name: "The model's settings" })
      .getByText("Keeps every version by code.", { exact: true }),
  ).toBeVisible();
  await saveModel(page, "sales/customers");
  const saved = await call(page, "GET", `${W}/drafts/sales/customers`);
  expect(saved.body).toMatchObject({ writeMode: "history", history: { gone: "keep" } });

  await page.goto(`${link}/release`);
  const review = page.getByRole("region", { name: "Models and their tables" });
  await expect(review).toContainText(
    "The rows already there become current versions, valid from this deploy.",
  );
  await expect(review).toContainText(
    "It merged rows at each run, and now keeps each version of its rows.",
  );
  await expectNoAxeViolations(page, "the deploy review of a model that becomes a history");
});
