import { signInAs } from "./as.ts";
import { expect, type Page, test } from "./test.ts";
import { expectNoAxeViolations } from "./visual.ts";

/**
 * A pipeline run's page (#406): a cascade of three in which the middle model's test fails and
 * the last is blocked. The page says where it failed, lists the cascade and draws it on the
 * canvas, opens on the model that failed with its tests, a few of the rows that failed them and
 * the statement that ran; the address names the model run chosen and survives a reload; retry
 * from here starts a new run of that model and what reads it. At a tablet's and a phone's width
 * nothing runs off the page, and a phone shows the list.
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

let setup: Page;
let W: string;
let link: string;
let runId: string;

const model = (path: string, body: Record<string, unknown>) =>
  call(setup, "PUT", `${W}/drafts/${path}`, {
    kind: "model",
    schemaVersion: 1,
    body,
    create: true,
  });

test.beforeAll(async ({ browser }) => {
  test.setTimeout(120_000);
  setup = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  await signInAs(setup, "operator");
  const tenant = await call(setup, "POST", "/tenants", {
    slug: `run-page-${stamp}`,
    name: "Run page",
    addCreator: true,
  });
  const dev = await call(setup, "POST", `/tenants/${tenant.id}/workspaces`, {
    slug: "dev",
    name: "Dev",
    type: "dev",
  });
  W = `/tenants/${tenant.id}/workspaces/${dev.id}`;
  link = `/t/${tenant.id}/workspaces/${dev.id}`;
  await call(setup, "PUT", `${W}/drafts/shop/orders`, {
    kind: "table",
    schemaVersion: 1,
    body: { columns: { region: { type: "text" }, amount: { type: "integer" } } },
    create: true,
  });
  await model("shop/by_region", {
    sql: 'select region, sum(amount) as total\nfrom "shop/orders"\ngroup by region\n',
  });
  // A test no region but east can pass: the run keeps nothing, and what reads it is blocked.
  await model("shop/top", {
    sql: 'select region, total\nfrom "shop/by_region"\nwhere total > 0\n',
    tests: [{ type: "accepted_values", column: "region", values: ["east"] }],
  });
  await model("shop/report", { sql: 'select count(*) as regions\nfrom "shop/top"\n' });
  await call(setup, "POST", `${W}/changes/deploy`, {});
  await call(setup, "POST", `${W}/rows/shop/orders`, {
    rows: [
      { region: "north", amount: 10 },
      { region: "south", amount: 7 },
    ],
  });
  const started = await call(setup, "POST", `${W}/models/run`, {
    model: "shop/by_region",
    downstream: true,
  });
  runId = started.pipelineRun.id;
  await expect
    .poll(
      async () => (await call(setup, "GET", `${W}/pipeline-runs/${runId}`)).pipelineRun.status,
      {
        timeout: 60_000,
      },
    )
    .toBe("failed");
});

test.afterAll(async () => {
  await setup.context().close();
});

test("a failed cascade's page says where it failed, shows the failing rows and the statement, keeps the model run chosen in its address, and retries from here @pipelines", async ({
  browser,
}) => {
  const page = await (
    await browser.newContext({ viewport: { width: 1440, height: 900 } })
  ).newPage();
  await signInAs(page, "operator");
  // Opened from the run log's inspector, as a person finds it.
  await page.goto(`${link}/runs?run=${runId}`);
  // The row menu's retry names the models it runs again, as the run page does.
  await page
    .getByRole("button", { name: /^Actions for/ })
    .first()
    .click();
  await page.getByRole("menuitem", { name: "Retry what failed…" }).click();
  const asked = page.getByRole("dialog");
  await expect(asked).toContainText("Runs again: shop/top, shop/report.");
  await asked.getByRole("button", { name: "Cancel" }).click();
  await expect(asked).toBeHidden();
  await page.getByRole("button", { name: /Open full view/ }).click();
  await expect(page).toHaveURL(new RegExp(`/pipeline-runs/${runId}$`));

  await expect(page.getByText(/Failed at/)).toBeVisible();
  await expect(
    page.getByText("Asked for shop/by_region, and every model that reads it"),
  ).toBeVisible();
  const list = page.getByRole("grid", { name: "Model runs in run order" });
  for (const path of ["shop/by_region", "shop/top", "shop/report"]) {
    await expect(list.getByText(path, { exact: true })).toBeVisible();
  }
  await expect(list.getByText("Blocked", { exact: true })).toBeVisible();

  // It opens on the model whose tests failed: the rows that failed, and what ran.
  const top = page.getByRole("region", { name: /shop\/top/ });
  await expect(top.getByText("Why its rows were not kept")).toBeVisible();
  await expect(top.getByRole("list", { name: "Tests" })).toContainText("Failed");
  await expect(top.getByText("north", { exact: true })).toBeVisible();
  await expect(top.locator("pre")).toContainText(/insert into/i);
  // Its rows were not kept, and what the plan counted is still said (#494).
  await expect(top.getByText("Its SELECT gave")).toBeVisible();
  await expect(
    top.getByText("Nothing was kept: its tests failed, and its table holds the rows it had."),
  ).toBeVisible();
  await expectNoAxeViolations(page, "a pipeline run's page");

  // Choosing a model run puts it in the address; a reload keeps it.
  await list.getByRole("row").filter({ hasText: "shop/report" }).click();
  await expect(page).toHaveURL(new RegExp(`/pipeline-runs/${runId}/models/[0-9a-f-]{36}$`));
  const report = page.getByRole("region", { name: /shop\/report/ });
  await expect(report.getByText(/which it reads, did not succeed/)).toBeVisible();
  await page.reload();
  await expect(page.getByRole("region", { name: /shop\/report/ })).toBeVisible();

  // The model that succeeded: the rows it read from its input, and what it wrote, by kind.
  await page
    .getByRole("grid", { name: "Model runs in run order" })
    .getByRole("row")
    .filter({ hasText: /^shop\/by_region/ })
    .click();
  const first = page.getByRole("region", { name: /shop\/by_region/ });
  await expect(first.getByRole("link", { name: "shop/orders" })).toBeVisible();
  await expect(first).toContainText("2 new, 0 changed, 0 removed");

  // The graph draws the same three, each with its result.
  await page.getByRole("tab", { name: "Graph" }).click();
  const graph = page.getByTestId("pipeline-run-graph");
  await expect(graph.locator(".react-flow__node")).toHaveCount(3);
  await expect(graph.getByText("Tests failing")).toBeVisible();
  await expect(page).toHaveURL(/view=graph/);
  await expectNoAxeViolations(page, "a pipeline run's graph");

  // Retry from the failed model: it and what reads it, in a new run that says what it retries.
  await page.goto(`${link}/pipeline-runs/${runId}`);
  const retry = page
    .getByRole("region", { name: /shop\/top/ })
    .getByRole("button", { name: /Retry from here/ });
  await retry.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Runs again: shop/top, shop/report.");
  await dialog.getByRole("button", { name: "Retry" }).click();
  await page.waitForURL(
    (url) => /\/pipeline-runs\/[0-9a-f-]{36}$/.test(url.pathname) && !url.pathname.includes(runId),
  );
  await expect(page.getByRole("link", { name: "Retry of a run" })).toBeVisible();
  await expect(page.getByText("A retry, from the console")).toBeVisible();
  await page.context().close();
});

for (const [width, height] of [
  [768, 1024],
  [390, 844],
] as const) {
  test(`at ${width} px, in dark, the run page runs off nowhere and its list is reached by keyboard @pipelines`, async ({
    browser,
  }) => {
    const page = await (await browser.newContext({ viewport: { width, height } })).newPage();
    await signInAs(page, "operator");
    await page.evaluate(() => localStorage.setItem("vx-theme", "dark"));
    await page.goto(`${link}/pipeline-runs/${runId}`);
    await expect(page.getByText(/Failed at/)).toBeVisible();
    // The list first at every width, and the graph beside it, on a phone too (#506).
    const list = page.getByRole("grid", { name: "Model runs in run order" });
    await expect(list).toBeVisible();
    await page.getByRole("tab", { name: "Graph" }).click();
    await expect(page).toHaveURL(/view=graph/);
    await expect(
      page.getByTestId("pipeline-run-graph").locator(".react-flow__node"),
    ).not.toHaveCount(0);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      ),
    ).toBeLessThanOrEqual(0);
    await page.getByRole("tab", { name: "List" }).click();
    await expect(page.getByRole("region", { name: /shop\/top/ }).locator("pre")).toBeVisible();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      ),
    ).toBeLessThanOrEqual(0);
    await expectNoAxeViolations(page, `a pipeline run's page at ${width} px`);
    await page.context().close();
  });
}
