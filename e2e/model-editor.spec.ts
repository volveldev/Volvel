import { signInAs } from "./as.ts";
import { expect, type Page, test } from "./test.ts";
import { expectNoAxeViolations } from "./visual.ts";

/**
 * The model editor (#403): a model made from a table's page starts as a draft that passes the
 * checks; a table that is not there is marked on its line with the name to use instead; the
 * preview runs the SELECT on a sample and lists the columns the derived table will have; the
 * drawer's settings are saved with the SQL as one draft, and the Source view shows the file as
 * it is committed. At a phone's width nothing runs off the side.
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

test.beforeAll(async ({ browser }) => {
  test.setTimeout(120_000);
  page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  await signInAs(page, "operator");
  const tenant = await call(page, "POST", "/tenants", {
    slug: `models-${stamp}`,
    name: "Models",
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
    body: { columns: { day: { type: "date" }, amount: { type: "number" } } },
    create: true,
  });
  await call(page, "POST", `${W}/changes/deploy`, {});
  for (const [day, amount] of [
    ["2026-12-01", 10],
    ["2026-12-01", 5],
    ["2026-12-02", 7],
  ]) {
    await call(page, "POST", `${W}/rows/shop/orders`, { day, amount });
  }
  // A model of its own for the narrow widths, which do not wait on the tests that make one.
  await call(page, "PUT", `${W}/drafts/sales/weekly_totals_for_each_shop_and_each_kind_of_order`, {
    kind: "model",
    schemaVersion: 1,
    body: {
      sql: 'select day, sum(amount) as total\nfrom "shop/orders"\ngroup by day\n',
      writeMode: "merge",
      mergeKey: ["day"],
      tests: [{ type: "not_null", column: "day" }],
      triggers: [{ type: "schedule", cron: "0 6 * * 1" }, { type: "inputs" }],
    },
    create: true,
  });
});

test.afterAll(async () => {
  await page.context().close();
});

/** Puts text in the SQL editor in place of what is there, as typing would. */
async function typeSql(text: string) {
  const editor = page.getByRole("code").or(page.locator(".monaco-editor")).first();
  await editor.click();
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.press("Delete");
  await page.keyboard.insertText(text);
}

test("a model made from a table passes the checks, a table that is not there is marked with the name to use, and the preview shows its rows and columns @pipelines", async () => {
  await page.goto(`${link}/tables/shop/orders`);
  await page.getByRole("button", { name: "New model reading this" }).click();
  await expect(page.getByRole("heading", { name: "New model" })).toBeVisible();
  await page.getByLabel("Pipeline", { exact: true }).selectOption("+new");
  await page.getByLabel("Folder", { exact: true }).fill("sales");
  await page.getByLabel("Name").fill("daily");
  await expect(page.getByLabel("Reads")).toHaveValue("shop/orders");
  await page.getByRole("button", { name: "Make the model" }).click();

  await expect(page).toHaveURL(/\/pipelines\/edit\/sales\/daily$/);
  await expect(page.getByText("Draft, never deployed")).toBeVisible();
  await expect(page.getByText("Passes the checks a deploy runs.")).toBeVisible();
  const reads = page.getByRole("list", { name: "Tables it reads" });
  await expect(reads.getByRole("link", { name: "shop/orders" })).toBeVisible();

  await typeSql('select day, sum(amount) as total\nfrom "shop/order"\ngroup by day');
  await expect(page.getByText("1 problem a deploy would refuse.")).toBeVisible();
  await expect(reads.getByRole("button", { name: /shop\/order: not a table/ })).toBeVisible();
  await page.getByRole("button", { name: "Use shop/orders" }).click();
  await expect(page.getByText("Passes the checks a deploy runs.")).toBeVisible();

  await page.getByRole("button", { name: "Preview" }).click();
  const preview = page.getByRole("region", { name: "Preview" });
  await expect(preview.getByText(/^2 rows/)).toBeVisible();
  await expect(preview.getByRole("region", { name: "Its table's columns" })).toContainText("total");
  await expect(page.getByText(/A preview stops after \d+ seconds/)).toBeVisible();
  await expectNoAxeViolations(page, "the model editor");
});

test("the drawer's settings and the SQL are saved as one draft, which a reload and the Source view show @pipelines", async () => {
  await page.goto(`${link}/pipelines/edit/sales/daily`);
  await expect(page.getByText("Passes the checks a deploy runs.")).toBeVisible();
  await page.getByLabel("Write mode").selectOption("merge");
  await expect(page.getByText("Merges on day", { exact: false }).first()).toBeVisible();
  await page.getByRole("button", { name: "Add a test" }).click();
  // Saved by keyboard, as every editor saves.
  await page.keyboard.press("ControlOrMeta+S");
  await expect(page.getByText("sales/daily is saved as a draft.")).toBeVisible();

  const saved = await call(page, "GET", `${W}/drafts/sales/daily`);
  expect(saved.body.writeMode).toBe("merge");
  expect(saved.body.mergeKey).toEqual(["day"]);
  expect(saved.body.tests).toEqual([{ type: "not_null", column: "day" }]);
  expect(saved.body.sql).toContain('"shop/orders"');

  await page.reload();
  await expect(page.getByLabel("Write mode")).toHaveValue("merge");
  await page.getByText("Source", { exact: true }).click();
  await expect(page).toHaveURL(/view=source/);
  await expect(page.getByText("sales/daily.model.yaml")).toBeVisible();
  await expect(page.locator(".monaco-editor").last()).toContainText("sql: |");
});

test("a code model made in the console previews on a worker with nothing written, deploys, runs, and a failing run keeps its rows @pipelines", async () => {
  test.setTimeout(240_000);
  await page.goto(`${link}/pipelines/new?language=typescript`);
  await expect(page.getByRole("radio", { name: "Code" })).toBeChecked();
  await page.getByLabel("Pipeline", { exact: true }).selectOption("+new");
  await page.getByLabel("Folder", { exact: true }).fill("feeds");
  await page.getByLabel("Name").fill("hello");
  await page.getByLabel("Reads").selectOption("shop/orders");
  await page.getByRole("button", { name: "Make the model" }).click();

  await expect(page).toHaveURL(/\/pipelines\/edit\/feeds\/hello$/);
  await expect(page.locator(".monaco-editor").first()).toContainText("export const output");
  // The output's columns come from the code, read by a worker.
  const columns = page.getByRole("list", { name: "Its columns" });
  await expect(columns).toContainText("day", { timeout: 60_000 });
  await expect(columns).toContainText("note");

  // The first preview asks, in the words beside the button.
  await page.getByRole("button", { name: "Preview", exact: true }).click();
  const asked = page.getByRole("dialog");
  await expect(asked).toContainText("Its calls to outside services are really made");
  await asked.getByRole("button", { name: "Preview" }).click();
  const preview = page.getByRole("region", { name: "Preview", exact: true });
  await expect(preview.getByText(/^1 row\./)).toBeVisible({ timeout: 90_000 });
  await expect(preview.getByText("Hello from code")).toBeVisible();
  await expect(preview.getByRole("region", { name: "The preview's log" })).toContainText(
    "Read rows",
  );
  // Nothing was written: the model has no table until it is deployed and run.
  const before = await page.evaluate(
    async (path) => (await fetch(`/api/v1${path}/tables/feeds/hello`)).status,
    W,
  );
  expect(before).toBe(404);
  await expectNoAxeViolations(page, "the code model editor");

  // Deployed and run, its rows are written.
  await call(page, "POST", `${W}/changes/deploy`, { paths: ["feeds/hello"] });
  const ran = await call(page, "POST", `${W}/models/run`, { model: "feeds/hello" });
  await expect
    .poll(
      async () =>
        (await call(page, "GET", `${W}/pipeline-runs/${ran.pipelineRun.id}`)).pipelineRun.status,
      { timeout: 90_000 },
    )
    .toBe("succeeded");
  const rows = await call(page, "GET", `${W}/rows/feeds/hello`);
  expect(rows.items).toHaveLength(1);

  // Code that throws fails the run, and the table keeps the rows it had.
  const draft = await call(page, "GET", `${W}/drafts/feeds/hello`).catch(() => undefined);
  const deployed = await call(page, "GET", `${W}/resources/feeds/hello`);
  const body = (draft?.body ?? deployed.body) as { source: { code: string } };
  await call(page, "PUT", `${W}/drafts/feeds/hello`, {
    kind: "model",
    schemaVersion: 1,
    body: {
      ...body,
      source: {
        language: "typescript",
        code: body.source.code.replace(
          "export default async function* (ctx: ScriptContext) {",
          'export default async function* (ctx: ScriptContext) {\n  throw new Error("the feed is down");',
        ),
      },
    },
    ...(draft ? { revision: draft.revision } : { first: true }),
  });
  await call(page, "POST", `${W}/changes/deploy`, { paths: ["feeds/hello"] });
  const failing = await call(page, "POST", `${W}/models/run`, { model: "feeds/hello" });
  await expect
    .poll(
      async () =>
        (await call(page, "GET", `${W}/pipeline-runs/${failing.pipelineRun.id}`)).pipelineRun
          .status,
      { timeout: 90_000 },
    )
    .toBe("failed");
  expect((await call(page, "GET", `${W}/rows/feeds/hello`)).items).toHaveLength(1);
  await page.goto(`${link}/pipeline-runs/${failing.pipelineRun.id}`);
  await expect(page.getByText(/the feed is down/).first()).toBeVisible();
});

for (const [width, height] of [
  [768, 1024],
  [390, 844],
] as const) {
  test(`at ${width} px, in dark, the editor and its drawer fit the width @pipelines`, async ({
    browser,
  }) => {
    const narrow = await (await browser.newContext({ viewport: { width, height } })).newPage();
    await signInAs(narrow, "operator");
    await narrow.evaluate(() => localStorage.setItem("vx-theme", "dark"));
    await narrow.goto(
      `${link}/pipelines/edit/sales/weekly_totals_for_each_shop_and_each_kind_of_order`,
    );
    await expect(narrow.getByText("Passes the checks a deploy runs.")).toBeVisible();
    await expect(narrow.getByRole("complementary", { name: "The model's settings" })).toBeVisible();
    const sideways = await narrow.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(sideways).toBeLessThanOrEqual(0);
    await narrow.context().close();
  });
}
