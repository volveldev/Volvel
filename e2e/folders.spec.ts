import { signInAs } from "./as.ts";
import { fernhillTenant } from "./fernhill.ts";
import { CODE_EDITOR, expect, type Page, test } from "./test.ts";
import { expectNoAxeViolations } from "./visual.ts";

/**
 * The journeys of workspace folders (#769, decision 0031), on Fernhill: a person opens a folder by
 * its title and comes back by the breadcrumb; makes a folder, sees it empty, puts a query in it and
 * deploys; finds a folder by its title; moves Fernhill's `inventory` to `stock` with the review of
 * the code to change, and lands on the new folder from its old address; runs the revenue pipeline
 * with its sub-pipeline, then pauses it; and reorders a folder of the handbook, which the served
 * site then shows in that order.
 *
 * Moving `inventory` and pausing `revenue` would change what the other Fernhill specs find in the
 * Sandbox, so the journeys walk a copy of the Sandbox of this run's own (`…/clones`, without its
 * rows), which is deleted at the end.
 */

const TENANT = fernhillTenant();
const SANDBOX = process.env.E2E_FERNHILL_SANDBOX ?? "sandbox";
const OWNER = "maya.brooks@fernhill.example";
const stamp = Date.now().toString(36);
const COPY = `folders-${stamp}`;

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

/** Whether the page scrolls sideways: it must not, at any width. */
const noSideways = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);

test.describe.configure({ mode: "serial" });

let page: Page;
let tenantId: string;
let copyId: string | undefined;
/** The copy's API path and its console address. */
let W: string;
let L: string;
/** The run of revenue and its sub-pipeline, walked at each width at the end. */
let runId: string | undefined;

test.beforeAll(async ({ browser }) => {
  test.setTimeout(120_000);
  page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  await signInAs(page, OWNER);
  const tenants = await call(page, "GET", `/tenants?search=${TENANT}&limit=200`);
  const tenant = tenants.items.find((one: { slug: string }) => one.slug === TENANT);
  test.skip(!tenant, `No tenant ${TENANT}: set up the Fernhill example first.`);
  tenantId = tenant.id;
  const workspaces = (await call(page, "GET", `/tenants/${tenantId}/workspaces`)).items;
  const sandbox = workspaces.find((one: { slug: string }) => one.slug === SANDBOX);
  test.skip(!sandbox, "Fernhill's sandbox workspace is needed.");
  const clone = await call(page, "POST", `/tenants/${tenantId}/workspaces/${sandbox.id}/clones`, {
    slug: COPY,
    name: `Folders ${stamp}`,
  });
  copyId = clone.workspaceId as string;
  await expect
    .poll(
      async () =>
        (await call(page, "GET", `/tenants/${tenantId}/workspace-clones`)).items.find(
          (one: { id: string }) => one.id === clone.id,
        )?.status,
      { timeout: 60_000 },
    )
    .toBe("succeeded");
  W = `/tenants/${tenantId}/workspaces/${copyId}`;
  L = `/t/${tenantId}/workspaces/${copyId}`;
});

test.afterAll(async () => {
  test.setTimeout(120_000);
  if (!page || !copyId) return;
  // A workspace is not deleted while a run is in it: the pipeline's run has ended by now, but a
  // failed test can leave one going.
  await expect
    .poll(
      async () => {
        try {
          await call(page, "DELETE", `/tenants/${tenantId}/workspaces/${copyId}?confirm=${COPY}`);
          return "deleted";
        } catch (error) {
          return String(error);
        }
      },
      { timeout: 90_000, intervals: [2_000] },
    )
    .toBe("deleted");
  await page.context().close();
});

const main = () => page.locator("main");
const trail = () => page.getByRole("navigation", { name: "Where you are" });

test("All resources opens a folder by its title, shows what is in it by kind, and the breadcrumb leads back @fernhill @builder", async () => {
  await page.goto(`${L}/resources`);
  const folders = main().getByRole("region", { name: /^Folders/ });
  // "Inventory" is the title in `inventory/folder.yaml`; the path is said beside it.
  const row = folders.getByRole("row", { name: /^Inventory inventory/ });
  await expect(row).toContainText("1 flow, 6 scripts, 1 event, 1 schedule, 1 variable");
  // Opened by keyboard.
  await row.getByRole("link", { name: "Inventory" }).focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`${L}/resources/f/inventory$`));

  const checkFolder = async () => {
    await expect(main().getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible();
    await expect(
      main().getByText("Stock levels at each clinic, and the orders that refill them."),
    ).toBeVisible();
    await expect(main().getByText("Its folder.yaml is kept in the repository.")).toBeVisible();
    // Its items, a group for each kind, in the folder's order of kinds.
    const groups = main().locator("[data-kind-group]");
    await expect(groups).toHaveCount(5);
    for (const [name, item] of [
      ["Flows 1", "inventory/reorder"],
      ["Scripts 6", "inventory/place-order"],
      ["Events 1", "inventory/low"],
      ["Schedules 1", "inventory/half-hourly"],
      ["Variables 1", "inventory/approval-threshold"],
    ]) {
      await expect(main().getByRole("region", { name })).toContainText(item);
    }
    await expect(trail().getByText("Inventory")).toBeVisible();
  };
  await checkFolder();
  await page.reload();
  await checkFolder();

  // The breadcrumb goes back to the top of the workspace.
  await trail().getByRole("link", { name: "All resources" }).click();
  await expect(page).toHaveURL(new RegExp(`${L}/resources$`));
  await expect(main().getByRole("heading", { level: 1, name: "All resources" })).toBeVisible();
});

test("New folder makes a titled folder that says it is empty, a query saved in it deploys it, and Queries' tree names it by its title @fernhill @builder @data", async () => {
  await page.goto(`${L}/resources/f/inventory`);
  await main().getByRole("button", { name: "New" }).click();
  await page.getByRole("menuitem", { name: "Folder" }).click();
  const dialog = page.getByRole("dialog", { name: "New folder in inventory" });
  await dialog.getByRole("textbox", { name: "Name" }).fill("forecasts");
  await dialog.getByRole("textbox", { name: /^Title/ }).fill("Stock forecasts");
  await dialog.getByRole("button", { name: "Create folder" }).click();
  await expect(dialog).toBeHidden();
  await expect(
    page.getByText(/^Created the folder inventory\/forecasts as a draft\./),
  ).toBeVisible();

  // Listed in its parent by its title, marked new and empty.
  const row = main()
    .getByRole("region", { name: /^Folders/ })
    .getByRole("row", { name: /^Stock forecasts/ });
  await expect(row).toContainText("Empty. Add something to it before you deploy it.");
  await row.getByRole("link", { name: "Stock forecasts" }).click();
  await expect(page).toHaveURL(new RegExp(`${L}/resources/f/inventory/forecasts$`));
  await expect(main().getByRole("heading", { level: 1, name: "Stock forecasts" })).toBeVisible();
  await expect(main().getByText("Nothing is in this folder")).toBeVisible();
  await expect(main().getByText("Empty. Add something to it before you deploy it.")).toBeVisible();
  // The trail names both folders by their titles.
  await expect(trail().getByRole("link", { name: "Inventory" })).toBeVisible();
  await expect(trail().getByText("Stock forecasts")).toBeVisible();

  // A query saved in it.
  await page.goto(`${L}/queries`);
  await page.locator(CODE_EDITOR).first().click();
  await page.keyboard.type("select count(*) as lines from inventory", { delay: 10 });
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByRole("menuitem", { name: /^Save query…/ }).click();
  const asked = page.getByRole("dialog");
  await asked.getByRole("textbox").fill("inventory/forecasts/lines");
  await asked.getByRole("button", { name: "Save" }).click();
  await expect(asked).toBeHidden();

  // Deployed: the folder's file and the query, together.
  await page.goto(`${L}/release`);
  await page.getByRole("button", { name: "Deploy 2 changes" }).click();
  await expect(page.getByText(/^Deployed as version \d+:/).first()).toBeVisible({
    timeout: 60_000,
  });

  // Queries' tree shows the folders by their titles, with the query in the new one.
  await page.goto(`${L}/queries`);
  const saved = page.getByRole("tree", { name: "Saved queries" });
  await expect(saved.getByRole("treeitem", { name: /^Inventory inventory/ })).toBeVisible();
  const made = saved.getByRole("treeitem", { name: /^Stock forecasts inventory\/forecasts/ });
  await expect(made).toBeVisible();
  await expect(saved.getByRole("treeitem", { name: /inventory\/forecasts\/lines/ })).toBeVisible();
  // Deployed, the folder is not empty or new any more.
  await page.goto(`${L}/resources/f/inventory/forecasts`);
  await expect(main().getByRole("region", { name: "Queries 1" })).toContainText(
    "inventory/forecasts/lines",
  );
  await expect(main().getByText("Nothing is in this folder")).toBeHidden();
});

test("a folder is found by its title in All resources' search and in the palette, and opens @fernhill @builder", async () => {
  // "Phone assistant" is the title in `agent/folder.yaml`, in no path.
  await page.goto(`${L}/resources`);
  await main().getByRole("searchbox", { name: "Find a resource" }).fill("Phone assistant");
  await expect(page).toHaveURL(/[?&]q=Phone/);
  const found = main().getByRole("link", { name: "Phone assistant", exact: true });
  await expect(found).toBeVisible();
  await found.click();
  await expect(page).toHaveURL(new RegExp(`${L}/resources/f/agent$`));
  await expect(main().getByRole("heading", { level: 1, name: "Phone assistant" })).toBeVisible();

  // The palette finds it first, by its title, with its path beside it; Enter opens it.
  await page.goto(`${L}/flows`);
  await expect(main()).toBeVisible();
  await page.keyboard.press("Control+k");
  const palette = page.getByRole("dialog", { name: "Go to" });
  await palette.getByRole("combobox").fill("phone asistant");
  const first = palette.getByRole("option").first();
  await expect(first).toContainText("Phone assistant");
  await expect(first).toContainText("agent");
  await expect(first).toContainText("Folder");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`${L}/resources/f/agent$`));
  await expect(main().getByRole("heading", { level: 1, name: "Phone assistant" })).toBeVisible();
});

test("Move inventory to stock: the review lists the flow and the lines of src/scripts.ts, one deploy moves it, and the old address opens the new folder @fernhill @builder", async () => {
  await page.goto(`${L}/resources/f/inventory`);
  await main().getByRole("button", { name: "Actions for the folder inventory" }).click();
  await page.getByRole("menuitem", { name: /^Move or rename…/ }).click();
  const dialog = page.getByRole("dialog", { name: "Move or rename inventory" });
  await dialog.getByRole("textbox", { name: "Name" }).fill("stock");
  await expect(dialog.getByText("New path:")).toContainText("stock");
  const review = dialog.getByTestId("move-review");
  // What moves: the flow whose steps name the scripts and the event that move with it.
  await expect(review.getByRole("heading", { name: /resources move: / })).toBeVisible();
  await review
    .getByRole("button", { name: /^Show all \d+ resources$/ })
    .first()
    .click();
  await expect(
    review.getByRole("listitem").filter({ hasText: "inventory/reorder" }).first(),
  ).toContainText("stock/reorder");
  // The scripts the repository defines in TypeScript: what to write, and the lines to change.
  await expect(review.getByRole("heading", { name: "Change the repository's code" })).toBeVisible();
  await expect(review).toContainText('path: "stock/place-order", key: "inventory/place-order"');
  const lines = review.getByRole("button", { name: /^Show all \d+ lines$/ });
  if (await lines.isVisible()) await lines.click();
  await expect(review.getByText(/^src\/scripts\.ts:\d+$/).first()).toBeVisible();
  const go = dialog.getByRole("button", { name: /^Move \d+ resources$/ });
  await expect(go).toBeEnabled();
  await go.click();
  await expect(
    page.getByText(/^Moved \d+ resources from inventory to stock in drafts\./),
  ).toBeVisible();
  // The page follows the folder to its new address.
  await expect(page).toHaveURL(new RegExp(`${L}/resources/f/stock$`));

  // One deploy: the review groups the move, and deploys it.
  await page.goto(`${L}/release`);
  await expect(main().getByText("Moved folder").first()).toBeVisible();
  await page.getByRole("button", { name: /^Deploy \d+ changes$/ }).click();
  await expect(page.getByText(/^Deployed as version \d+:/).first()).toBeVisible({
    timeout: 60_000,
  });

  // The flow kept its key, and its steps name the scripts at their new paths.
  const flow = await call(page, "GET", `${W}/resources/stock/reorder`);
  expect(flow.key).toBe("inventory/reorder");
  expect(flow.body.nodes.place.script).toBe("stock/place-order");

  // The old address opens the folder where it is now, by its title.
  await page.goto(`${L}/resources/f/inventory`);
  await expect(page).toHaveURL(new RegExp(`${L}/resources/f/stock$`));
  await expect(main().getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible();
  await expect(main().getByRole("region", { name: "Flows 1" })).toContainText("stock/reorder");
});

test("a run of revenue runs its sub-pipeline too: the confirmation and the run list both, the child runs after the model it reads, and a pause of the parent holds the child @fernhill @pipelines", async () => {
  test.setTimeout(120_000);
  await page.goto(`${L}/pipelines/p/revenue`);
  // The parent's page shows the sub-pipeline as a group of its own, by its title.
  await expect(main().getByRole("article", { name: "Sub-pipeline Forecast" })).toBeVisible();
  await page.getByRole("button", { name: "Run the pipeline revenue" }).click();
  await page.getByRole("menuitem", { name: /Run the pipeline/ }).click();
  const dialog = page.getByRole("dialog", { name: "Run the pipeline" });
  // The confirmation lists both: the parent's models, and the sub-pipeline's inside it.
  const parent = dialog.getByRole("region", { name: "Pipeline Revenue" });
  const child = parent.getByRole("region", { name: "Sub-pipeline Forecast" });
  await expect(parent).toContainText("revenue/daily_by_clinic");
  await expect(child).toContainText("revenue/forecast/next_month");
  await dialog.getByRole("button", { name: "Run 4 models" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText("Started a run of 4 models.")).toBeVisible();
  await page.getByRole("link", { name: "Open the run" }).click();
  await expect(page).toHaveURL(/\/pipeline-runs\/[0-9a-f-]{36}/);
  const id = /pipeline-runs\/([0-9a-f-]{36})/.exec(page.url())?.[1] as string;
  runId = id;

  // The run page groups both, the sub-pipeline inside its parent.
  const listed = main().getByRole("region", { name: "Pipeline Revenue" });
  await expect(listed.getByRole("region", { name: "Sub-pipeline Forecast" })).toContainText(
    "next_month",
  );
  // biome-ignore lint/suspicious/noExplicitAny: the answer is inspected freely
  let runs: any[] = [];
  await expect
    .poll(
      async () => {
        const answer = await call(page, "GET", `${W}/pipeline-runs/${id}`);
        runs = answer.modelRuns;
        return answer.pipelineRun.status;
      },
      { timeout: 60_000 },
    )
    .toBe("succeeded");
  const at = (path: string) => runs.find((one) => one.path === path);
  expect(runs.map((one) => one.path).sort()).toEqual([
    "revenue/clinic_summary",
    "revenue/daily_by_clinic",
    "revenue/forecast/next_month",
    "revenue/outlook",
  ]);
  // The child's model reads the parent's daily model, so it started after that one ended; and the
  // parent's outlook reads the child's, so it started after the child's ended (decision 0014).
  expect(Date.parse(at("revenue/forecast/next_month").startedAt)).toBeGreaterThanOrEqual(
    Date.parse(at("revenue/daily_by_clinic").finishedAt),
  );
  expect(Date.parse(at("revenue/outlook").startedAt)).toBeGreaterThanOrEqual(
    Date.parse(at("revenue/forecast/next_month").finishedAt),
  );
  await expect(listed).toContainText("Succeeded");

  // Paused, the parent holds the child: its page says so, and its own switch is held on.
  await page.goto(`${L}/pipelines/p/revenue?tab=settings`);
  const pause = main().getByRole("switch", { name: "Pause this pipeline" });
  await pause.focus();
  await page.keyboard.press("Space");
  await expect(pause).toBeChecked();
  await page.goto(`${L}/pipelines/p/revenue/forecast?tab=settings`);
  await expect(main().getByText("Paused with its parent,").first()).toBeVisible();
  await expect(main().getByRole("link", { name: "Revenue" }).first()).toBeVisible();
  const held = main().getByRole("switch", { name: "Pause this pipeline" });
  await expect(held).toBeChecked();
  await expect(held).toBeDisabled();
  await page.reload();
  await expect(held).toBeChecked();
  // A run of the parent now runs nothing, and says why.
  await page.goto(`${L}/pipelines/p/revenue`);
  await page.getByRole("button", { name: "Run the pipeline revenue" }).click();
  await page.getByRole("menuitem", { name: /Run the pipeline/ }).click();
  const paused = page.getByRole("dialog", { name: "Run the pipeline" });
  await expect(paused.getByRole("region", { name: "Sub-pipeline Forecast" })).toContainText(
    "Paused with",
  );
  await expect(paused.getByRole("button", { name: /^Run/ })).toBeDisabled();
  await page.keyboard.press("Escape");
});

test("a page dragged above another in the Documentation tree, then moved down and up by keyboard in a tree of one Tab stop, keeps its place through a reload, and the served site shows that order @fernhill @docs", async () => {
  test.setTimeout(120_000);
  await page.goto(`${L}/docs/handbook/front-desk/checking-in/arrivals`);
  const tree = page.getByRole("tree", { name: "Pages" });
  const late = tree.getByRole("treeitem", { name: /^Late arrivals/ });
  const arrivals = tree.getByRole("treeitem", { name: /^Arrivals/ });
  await expect(late).toBeVisible({ timeout: 30_000 });
  const order = async () =>
    (await tree.getByRole("treeitem", { name: /arrivals/i }).allTextContents()).map((text) =>
      text.startsWith("Late") ? "late" : "arrivals",
    );
  expect(await order()).toEqual(["arrivals", "late"]);
  // Let go over the top of Arrivals: before it, in the same folder (its folder.yaml's order).
  await late.dragTo(arrivals, { targetPosition: { x: 40, y: 3 } });
  await expect(page.getByText("Put Late arrivals in its new place.")).toBeVisible();
  await expect.poll(order).toEqual(["late", "arrivals"]);
  await page.reload();
  await expect(late).toBeVisible({ timeout: 30_000 });
  await expect.poll(order).toEqual(["late", "arrivals"]);

  // By keyboard (#837): Alt and Down on the row moves it below Arrivals, and it keeps the focus.
  await late.focus();
  await page.keyboard.press("Alt+ArrowDown");
  await expect.poll(order).toEqual(["arrivals", "late"]);
  await expect(late).toBeFocused();
  await page.reload();
  await expect(late).toBeVisible({ timeout: 30_000 });
  await expect.poll(order).toEqual(["arrivals", "late"]);
  // The tree is one Tab stop (#844): Tab from the filter lands on a row, not on a row's buttons.
  await tree.page().getByPlaceholder("Filter pages").focus();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect(page.locator(":focus")).toHaveAttribute("role", "treeitem");
  // Its menu, opened by Shift+F10: Move up names the keys and takes it back above; Move down is
  // off at the end.
  await late.focus();
  await page.keyboard.press("Shift+F10");
  await expect(page.getByRole("menuitem", { name: /Move down/ })).toBeDisabled();
  const up = page.getByRole("menuitem", { name: /Move up/ });
  await expect(up).toContainText(/Alt\+↑|⌥↑/);
  await up.click();
  await expect.poll(order).toEqual(["late", "arrivals"]);
  await expect(late).toBeFocused();
  await page.reload();
  await expect(late).toBeVisible({ timeout: 30_000 });
  await expect.poll(order).toEqual(["late", "arrivals"]);
  // It is a draft of the folder's folder.yaml, its order.
  const drafted = await call(page, "GET", `${W}/drafts/handbook/front-desk/checking-in/folder`);
  expect(drafted.body.order).toEqual(["late-arrivals", "arrivals"]);

  await page.goto(`${L}/release`);
  await page.getByRole("button", { name: /^Deploy \d+ changes?$/ }).click();
  await expect(page.getByText(/^Deployed as version \d+:/).first()).toBeVisible({
    timeout: 60_000,
  });

  // The served site lists the folder's pages in the new order, in its navigation and on the
  // folder's own page.
  await page.goto(`/apps/${TENANT}/${COPY}/handbook/front-desk/checking-in/`);
  const nav = page.getByRole("navigation", { name: "Front desk" });
  await expect(nav.getByRole("link", { name: "Late arrivals" })).toBeVisible();
  expect(await nav.getByRole("link", { name: /arrivals/i }).allTextContents()).toEqual([
    "Late arrivals",
    "Arrivals",
  ]);
  const listed = page.locator("main article").getByRole("link");
  await expect(listed.first()).toContainText("Late arrivals");
  await expect(listed.nth(1)).toContainText("Arrivals");
});

test("the screens the folders changed fit at 1440, 768 and 390 px, in light and dark, through a reload @fernhill @builder", async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const places: [string, string, RegExp | string][] = [
    ["All resources", `${L}/resources`, "All resources"],
    ["a folder page", `${L}/resources/f/stock`, "Inventory"],
    ["Flows' folder tree, opened at a folder", `${L}/flows?folder=stock`, "Flows"],
    ["Queries' folder tree", `${L}/queries`, "A new query"],
    [
      "a parent pipeline, its sub-pipeline open",
      `${L}/pipelines/p/revenue?open=revenue/forecast`,
      "Revenue",
    ],
    ...(runId
      ? ([
          ["the run of a pipeline and its sub-pipeline", `${L}/pipeline-runs/${runId}`, /Revenue/],
        ] as [string, string, RegExp][])
      : []),
    ["the Documentation tree", `${L}/docs/handbook/front-desk/checking-in`, "Documentation"],
  ];
  for (const width of [1440, 768, 390]) {
    for (const colorScheme of ["light", "dark"] as const) {
      const context = await browser.newContext({
        viewport: { width, height: 900 },
        colorScheme,
      });
      const seen = await context.newPage();
      await signInAs(seen, OWNER);
      for (const [name, address, heading] of places) {
        await seen.goto(address);
        const top = seen.locator("main").getByRole("heading", { level: 1, name: heading }).first();
        await expect(top, `${name} at ${width} px, ${colorScheme}`).toBeVisible({
          timeout: 30_000,
        });
        expect(await noSideways(seen), `${name} scrolls sideways at ${width} px`).toBe(true);
        if (width === 390 && colorScheme === "dark") {
          await expectNoAxeViolations(seen, `${name} at 390 px, dark`);
        }
        if (width === 768 && colorScheme === "light") {
          await seen.reload();
          await expect(top, `${name} after a reload`).toBeVisible({ timeout: 30_000 });
        }
      }
      await context.close();
    }
  }
});
