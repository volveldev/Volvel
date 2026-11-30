import { signInAs } from "./as.ts";
import { writeExpression } from "./expression.ts";
import { fernhillTenant } from "./fernhill.ts";
import { expect, type Page, test } from "./test.ts";
import { expectNoAxeViolations } from "./visual.ts";

/**
 * The flow editor, in a browser (phase 10, milestone 4): a draft is tested
 * from its editor, each step's state shows on its own graph, a step's output
 * is read beside it, an expression shows what it gives against the test, and
 * a removed step comes back with ⌘Z, kept by autosave.
 */

const TENANT_ADMIN = "00000000-0000-7000-8000-000000000002";
const stamp = Date.now().toString(36);

// biome-ignore lint/suspicious/noExplicitAny: answers are inspected freely
const call = (page: Page, method: string, path: string, body?: unknown): Promise<any> =>
  page.evaluate(
    async ([method, path, body]) => {
      // A draft save names the draft it saw: its revision now, or none when there is none.
      if (
        method === "PUT" &&
        String(path).includes("/drafts/") &&
        body &&
        typeof body === "object" &&
        !("revision" in body) &&
        !("create" in body)
      ) {
        const seen = await fetch(`/api/v1${path}`);
        if (seen.ok) body = { ...body, revision: (await seen.json()).revision };
      }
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

const flow = {
  description: "Counts a customer's name",
  nodes: {
    start: {
      type: "trigger",
      trigger: {
        type: "manual",
        input: {
          type: "object",
          properties: { customer: { type: "string", title: "Customer" } },
          required: ["customer"],
        },
      },
    },
    totals: { type: "set", values: { count: "size(trigger.customer)" } },
    check: { type: "set", values: { double: "steps.totals.output.count * 2.0" } },
  },
  edges: [
    { from: "start", to: "totals" },
    { from: "totals", to: "check" },
  ],
};

test("a draft flow is tested, read, previewed and undone without leaving its editor @builder", async ({
  browser,
}) => {
  const page = await (await browser.newContext()).newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(String(error).slice(0, 300)));
  page.on("dialog", (dialog) => {
    errors.push(`a browser dialog: ${dialog.message()}`);
    void dialog.dismiss();
  });
  await signInAs(page, "operator");

  const tenant = await call(page, "POST", "/tenants", {
    slug: `fe-${stamp}`,
    name: "Flow editing",
  });
  await call(page, "POST", `/tenants/${tenant.id}/access-grants`, {
    reason: "The flow editor's e2e test",
    roleId: TENANT_ADMIN,
  });
  const dev = await call(page, "POST", `/tenants/${tenant.id}/workspaces`, {
    slug: "dev",
    name: "Dev",
    type: "dev",
  });
  const W = `/tenants/${tenant.id}/workspaces/${dev.id}`;
  await call(page, "PUT", `${W}/drafts/orders/count`, {
    kind: "flow",
    schemaVersion: 1,
    body: flow,
  });

  await page.goto(`/t/${tenant.id}/workspaces/${dev.id}/flows/edit/orders/count`);
  const canvas = page.getByTestId("flow-canvas");
  await canvas.getByText("totals", { exact: true }).waitFor();
  await expectNoAxeViolations(page, "the flow editor");

  // Tested from the editor: the steps' states fill in on its own graph.
  await page.getByRole("button", { name: "Test", exact: true }).click();
  const panel = page.getByRole("region", { name: "The test run" });
  await panel.getByLabel("Customer").fill("ada");
  await panel.getByRole("button", { name: "Run a test" }).click();
  const steps = panel.getByRole("list", { name: "Steps of the test" });
  await expect(steps.getByRole("button", { name: /^check/ })).toContainText("Succeeded", {
    timeout: 30_000,
  });
  await expect(canvas.getByText("Succeeded", { exact: true })).toHaveCount(3);
  await expect(page.getByRole("region", { name: "Test run status" })).toContainText(
    "The test run succeeded",
  );
  // The run is in the address, so a reload shows it again (POLISH-006).
  expect(page.url()).toContain("run=");
  expect(page.url()).toContain("/flows/edit/orders/count");

  // A step's output, beside its settings; and what an expression gives against the test.
  await canvas.getByText("totals", { exact: true }).click();
  const aside = page.getByRole("complementary", { name: "The chosen step" });
  const last = aside.getByRole("region", { name: "This run" });
  await expect(last).toContainText("Succeeded");
  await expect(last.getByRole("region", { name: "It gave" })).toContainText("count");
  await expect(aside.getByText("Gives 3", { exact: true })).toBeVisible();
  await writeExpression(page, aside, "Worked out from", "size(trigger.customr)");
  await expect(aside.getByText(/customr/).last()).toBeVisible();
  await writeExpression(page, aside, "Worked out from", "size(trigger.customer) * 10");
  await expect(aside.getByText("Gives 30", { exact: true })).toBeVisible();
  // Undone and redone from outside the field: the step stays chosen, its settings in view.
  await page.getByRole("heading", { name: "Test the draft" }).click();
  await page.keyboard.press("ControlOrMeta+z");
  const expression = aside.getByRole("button", { name: /^Worked out from( |$)/ });
  await expect(expression).not.toContainText("* 10");
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect(expression).toContainText("size(trigger.customer) * 10");

  // A step removed by mistake comes back with ⌘Z, and the draft keeps it.
  await canvas.getByText("check", { exact: true }).click();
  // Remove is in the drawer's ⋯ menu, never a red button at the bottom.
  await aside.getByRole("button", { name: "More for check" }).click();
  await page.getByRole("menuitem", { name: "Remove" }).click();
  // Removing never asks (D34): the message offers Undo, and ⌘Z does the same.
  await expect(page.getByText(/^Removed check\./)).toBeVisible();
  await expect(canvas.getByText("check", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("status").filter({ hasText: /Draft saved/ })).toBeVisible({
    timeout: 10_000,
  });
  await page.getByRole("heading", { name: "This flow", exact: true }).click();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(canvas.getByText("check", { exact: true })).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Redo" })).toBeEnabled();
  await expect(page.getByRole("status").filter({ hasText: /Draft saved/ })).toBeVisible({
    timeout: 10_000,
  });
  const saved = await call(page, "GET", `${W}/drafts/orders/count`);
  expect(Object.keys(saved.body.nodes).sort()).toEqual(["check", "start", "totals"]);
  expect(saved.body.nodes.totals.values.count).toBe("size(trigger.customer) * 10");

  // With the connection lost, saving says so and tries again, and leaving asks first.
  const draftAddress = `**/api/v1${W}/drafts/orders/count`;
  await page.route(draftAddress, (route) =>
    route.request().method() === "PUT" ? route.abort() : route.continue(),
  );
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect(canvas.getByText("check", { exact: true })).toHaveCount(0);
  await expect(
    page.getByRole("status").filter({ hasText: "Could not save. Trying again…" }),
  ).toBeVisible({ timeout: 10_000 });
  await page.getByRole("link", { name: "Flows", exact: true }).first().click();
  const leaving = page.getByRole("dialog");
  await expect(leaving).toContainText("Leave without saving?");
  await leaving.getByRole("button", { name: "Stay" }).click();
  expect(page.url()).toContain("/flows/edit/orders/count");
  // Back online, it catches up by itself.
  await page.unroute(draftAddress);
  await page.keyboard.press("ControlOrMeta+z");
  await expect(canvas.getByText("check", { exact: true })).toHaveCount(1);
  await expect(page.getByRole("status").filter({ hasText: /Draft saved/ })).toBeVisible({
    timeout: 20_000,
  });

  await page.reload();
  await canvas.getByText("check", { exact: true }).waitFor();
  expect(errors).toEqual([]);
});

test("a flow is built, saved and tested from the keyboard, without dragging @builder", async ({
  browser,
}) => {
  const page = await (await browser.newContext()).newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(String(error).slice(0, 300)));
  page.on("dialog", (dialog) => {
    errors.push(`a browser dialog: ${dialog.message()}`);
    void dialog.dismiss();
  });
  await signInAs(page, "operator");
  const tenant = await call(page, "POST", "/tenants", {
    slug: `fk-${stamp}`,
    name: "Flow by keyboard",
  });
  await call(page, "POST", `/tenants/${tenant.id}/access-grants`, {
    reason: "The flow editor's keyboard e2e test",
    roleId: TENANT_ADMIN,
  });
  const dev = await call(page, "POST", `/tenants/${tenant.id}/workspaces`, {
    slug: "dev",
    name: "Dev",
    type: "dev",
  });
  const W = `/tenants/${tenant.id}/workspaces/${dev.id}`;
  await page.goto(`/t/${tenant.id}/workspaces/${dev.id}/flows/new`);

  /** Presses a control by giving it focus and pressing Enter, as a keyboard does. */
  const press = async (control: ReturnType<Page["getByRole"]>) => {
    await control.focus();
    await page.keyboard.press("Enter");
  };
  await page.getByLabel("Path").fill("orders/route");
  const addStep = async (label: string) => {
    await press(page.getByRole("button", { name: "Add step" }));
    await page
      .getByRole("complementary", { name: "Steps to add" })
      .getByRole("option", { name: new RegExp(`^${label}`) })
      .click();
    // The new step takes the focus on the pencil of its name once it is drawn. Pressing Add step
    // before that would be pressed on what the focus then moves to, and the list would not open.
    await expect(
      page
        .getByRole("complementary", { name: "The chosen step" })
        .getByRole("button", { name: /^Rename / })
        .first(),
    ).toBeFocused();
  };
  await addStep("Branch");
  await addStep("Set values");
  await addStep("Approval");
  await addStep("Fail");

  const canvas = page.getByTestId("flow-canvas");
  const aside = page.getByRole("complementary", { name: "The chosen step" });
  const pick = async (step: string, field: string, target: string) => {
    // The cards are chosen by clicking: the list of steps that was a keyboard route is gone (#159 brings one back).
    // Fitted first: the canvas was left on the step that was added last.
    await page.getByRole("button", { name: /fit view/i }).click();
    await canvas.getByText(step, { exact: true }).click();
    await aside.getByLabel(field).selectOption(target);
  };
  await pick("start", "Next", "branch");
  await pick("branch", "yes goes to", "set");
  await pick("branch", "otherwise goes to", "approve");
  await pick("approve", "refused goes to", "fail");
  // Each connection is named for a screen reader.
  await expect(page.getByRole("group", { name: "approve to fail, refused" })).toHaveCount(1);

  await press(page.getByRole("button", { name: "Save draft" }));
  await expect(page).toHaveURL(/\/flows\/edit\/orders\/route(\?|$)/);
  const saved = await call(page, "GET", `${W}/drafts/orders/route`);
  expect(saved.body.edges).toEqual(
    expect.arrayContaining([
      { from: "start", to: "branch" },
      { from: "branch", to: "set", output: "yes" },
      { from: "branch", to: "approve", output: "otherwise" },
      { from: "approve", to: "fail", output: "refused" },
    ]),
  );

  await press(page.getByRole("button", { name: "Test", exact: true }));
  const panel = page.getByRole("region", { name: "The test run" });
  await press(panel.getByRole("button", { name: "Run a test" }));
  await expect(
    panel.getByRole("list", { name: "Steps of the test" }).getByRole("button", { name: /^set/ }),
  ).toContainText("Succeeded", { timeout: 30_000 });
  expect(errors).toEqual([]);
});

test("steps are duplicated, copied into another flow, and a renamed case keeps its connection @builder", async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    permissions: ["clipboard-read", "clipboard-write"],
  });
  const page = await context.newPage();
  await signInAs(page, "operator");
  const tenant = await call(page, "POST", "/tenants", {
    slug: `canvas-${stamp}`,
    name: "Canvas",
    addCreator: true,
  });
  const dev = await call(page, "POST", `/tenants/${tenant.id}/workspaces`, {
    slug: "dev",
    name: "Dev",
    type: "dev",
  });
  const W = `/tenants/${tenant.id}/workspaces/${dev.id}`;
  const link = `/t/${tenant.id}/workspaces/${dev.id}`;
  await call(page, "PUT", `${W}/drafts/orders/count`, {
    kind: "flow",
    schemaVersion: 1,
    body: flow,
  });
  await call(page, "PUT", `${W}/drafts/orders/other`, {
    kind: "flow",
    schemaVersion: 1,
    body: {
      nodes: {
        start: { type: "trigger", trigger: { type: "manual" } },
        size: { type: "branch", cases: [{ name: "large", when: "true" }] },
        big: { type: "set", values: { big: "true" } },
      },
      edges: [
        { from: "start", to: "size" },
        { from: "size", to: "big", output: "large" },
      ],
    },
  });
  const body = async (path: string) => (await call(page, "GET", `${W}/drafts/${path}`)).body;
  const saved = async (path: string, done: (flow: { nodes: Record<string, unknown> }) => boolean) =>
    expect.poll(async () => done(await body(path)), { timeout: 20_000 }).toBe(true);

  // ----- Duplicate: one action, a valid name, references between the copies following -----
  await page.goto(`${link}/flows/edit/orders/count`);
  const canvas = page.getByTestId("flow-canvas");
  await canvas.getByText("totals", { exact: true }).waitFor({ timeout: 30_000 });
  await canvas.getByText("totals", { exact: true }).click();
  await canvas.getByText("check", { exact: true }).click({ modifiers: ["ControlOrMeta"] });
  await expect(page.getByRole("region", { name: "The chosen steps" })).toContainText(
    "2 steps chosen",
  );
  await page.keyboard.press("ControlOrMeta+d");
  await expect(canvas.getByText("check_2", { exact: true })).toBeVisible();
  await saved("orders/count", (flow) => "totals_2" in flow.nodes && "check_2" in flow.nodes);
  const copied = (await body("orders/count")).nodes.check_2 as { values: Record<string, string> };
  expect(copied.values.double).toBe("steps.totals_2.output.count * 2.0");
  // One step to undo.
  await page.keyboard.press("ControlOrMeta+z");
  await expect(canvas.getByText("check_2", { exact: true })).toHaveCount(0);
  await saved("orders/count", (flow) => !("check_2" in flow.nodes));

  // ----- Copy into another flow -----
  await canvas.getByText("totals", { exact: true }).click();
  await canvas.getByText("check", { exact: true }).click({ modifiers: ["ControlOrMeta"] });
  await page.keyboard.press("ControlOrMeta+c");
  await expect(page.getByText("2 steps copied.")).toBeVisible();
  await page.goto(`${link}/flows/edit/orders/other`);
  await canvas.getByText("size", { exact: true }).waitFor({ timeout: 30_000 });
  await canvas.click({ position: { x: 40, y: 40 } });
  await page.keyboard.press("ControlOrMeta+v");
  await expect(canvas.getByText("check", { exact: true })).toBeVisible();
  await saved("orders/other", (flow) => "totals" in flow.nodes && "check" in flow.nodes);

  // ----- The context menu offers the same, on a step -----
  await canvas.getByText("big", { exact: true }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Duplicate" }).click();
  await expect(canvas.getByText("big_2", { exact: true })).toBeVisible();

  // ----- A renamed case keeps its connection -----
  await canvas.getByText("size", { exact: true }).click();
  const settings = page.getByRole("complementary", { name: "The chosen step" });
  // A case is edited from its row, in a popover beside the drawer.
  await settings
    .getByRole("list", { name: "Cases, tried in order" })
    .getByRole("button", { name: /^large\b/ })
    .click();
  const name = page.getByRole("textbox", { name: "Name", exact: true });
  await name.fill("huge");
  // A case is renamed on Enter or when the field is left, not on each key (FLW).
  await name.press("Enter");
  await saved("orders/other", (flow) => {
    const edges = (flow as unknown as { edges: { from: string; to: string; output?: string }[] })
      .edges;
    return edges.some(
      (edge) => edge.from === "size" && edge.to === "big" && edge.output === "huge",
    );
  });

  await call(page, "POST", `/tenants/${tenant.id}/deletion`, { confirm: tenant.slug }).catch(
    () => {},
  );
});

// biome-ignore lint/suspicious/noExplicitAny: answers are inspected freely
const read = (page: Page, path: string): Promise<any> =>
  page.evaluate(async (path) => (await fetch(`/api/v1${path}`)).json(), path);

test("a name a step does not give is underlined, says why on hover, and nothing offers a fix @fernhill @builder", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await signInAs(page, "maya");
  const tenants = await read(page, "/tenants");
  const tenant = tenants.items.find((one: { slug: string }) => one.slug === fernhillTenant());
  test.skip(!tenant, "No Fernhill: set up the example first.");
  const workspaces = await read(page, `/tenants/${tenant.id}/workspaces`);
  const sandbox = workspaces.items.find((one: { slug: string }) => one.slug === "sandbox");
  test.skip(!sandbox, "Fernhill has no sandbox workspace.");
  await page.goto(
    `/t/${tenant.id}/workspaces/${sandbox.id}/flows/edit/inventory/reorder?step=place`,
  );
  const aside = page.getByRole("complementary", { name: "The chosen step" });
  const field = aside.getByRole("button", { name: /^total( |$)/ });

  // Typing the name of an earlier step and a dot lists what it returns, with each type.
  await field.click();
  await page.locator("[data-cel-editor] .monaco-editor.focused").waitFor();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("quote.");
  const option = page.getByRole("option", { name: /^amount/ });
  await expect(option).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("option", { name: /^needs_approval/ })).toBeVisible();
  // The field is `total`, so the field of the same name is offered first.
  await page.keyboard.press("Tab");
  await expect(page.locator("[data-cel-editor] .view-lines")).toContainText("quote.total");

  // A name the step does not return is underlined; hovering says what it does return.
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("quote.price");
  await page.keyboard.press("Escape");
  await expect(page.locator(".squiggly-error")).toHaveCount(1, { timeout: 10_000 });
  await page.locator("[data-cel-editor] .view-line span", { hasText: "price" }).last().hover();
  const hover = page.locator(".monaco-hover:not(.hidden)").first();
  await expect(hover).toContainText('it has no "price"', { timeout: 10_000 });
  await expect(hover).toContainText("unit_price");
  // The editor shows and the person types: no fix is offered, not as a button and not as a list.
  await expect(page.getByRole("button", { name: /quick fix|use .* instead/i })).toHaveCount(0);
  await expect(hover).not.toContainText("Quick Fix", { useInnerText: true });
  await expect(hover).not.toContainText("No quick fixes", { useInnerText: true });

  // Esc goes back to the chips with the text kept, and the mistake is said at rest.
  await page.keyboard.press("Escape");
  await expect(page.locator("[data-cel-editor]")).toHaveCount(0);
  await expect(field).toContainText("quote · price");
  await expect(aside.getByText(/it has no "price"/)).toBeVisible();

  // The draft is left as it was.
  await page.getByRole("button", { name: "Discard draft" }).click();
  await page
    .getByRole("button", { name: /Discard/ })
    .last()
    .click()
    .catch(() => {});
});

test("an approval's three outcomes are wired from its panel, drawn with their words, and each undone in one step @fernhill @builder", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await signInAs(page, "maya");
  const tenants = await read(page, "/tenants");
  const tenant = tenants.items.find((one: { slug: string }) => one.slug === fernhillTenant());
  test.skip(!tenant, "No Fernhill: set up the example first.");
  const workspaces = await read(page, `/tenants/${tenant.id}/workspaces`);
  const sandbox = workspaces.items.find((one: { slug: string }) => one.slug === "sandbox");
  test.skip(!sandbox, "Fernhill has no sandbox workspace.");
  await page.goto(
    `/t/${tenant.id}/workspaces/${sandbox.id}/flows/edit/inventory/reorder?step=approve`,
  );
  const aside = page.getByRole("complementary", { name: "The chosen step" });

  // The detail is five rows with chips, and the preview is the approver's view with no values made up.
  const rows = aside.getByRole("list", { name: "Fields the approver sees" }).getByRole("listitem");
  await expect(rows).toHaveCount(5);
  await expect(aside.getByRole("region", { name: "What the approver sees" })).toBeVisible();

  const approved = aside.getByLabel("Approved goes to");
  const refused = aside.getByLabel("Refused goes to");
  const gaveUp = aside.getByLabel("Gave up goes to");
  await expect(approved).toHaveValue("place");
  await expect(refused).toHaveValue("refused");
  await expect(gaveUp).toHaveValue("refused");

  // Each outcome goes where it is told, and the canvas says which outcome the connection is.
  await approved.selectOption("refused");
  await expect(approved).toHaveValue("refused");
  await page.keyboard.press("ControlOrMeta+z");
  await expect(approved).toHaveValue("place");

  await refused.selectOption("place");
  await expect(refused).toHaveValue("place");
  await page.keyboard.press("ControlOrMeta+z");
  await expect(refused).toHaveValue("refused");

  await gaveUp.selectOption("");
  await expect(gaveUp).toHaveValue("");
  await page.keyboard.press("ControlOrMeta+z");
  await expect(gaveUp).toHaveValue("refused");

  // "Gives up after" is what makes "gave up" an outcome: without it, and without a connection to
  // take away, the row is not drawn, and the panel says it waits as long as it takes.
  await gaveUp.selectOption("");
  await aside.getByRole("spinbutton", { name: "Amount" }).fill("");
  await expect(gaveUp).toHaveCount(0);
  await expect(aside.getByText(/waits as long as it takes/).first()).toBeVisible();

  // The draft is left as it was.
  await page.getByRole("button", { name: "Discard draft" }).click();
  await page
    .getByRole("button", { name: /Discard/ })
    .last()
    .click()
    .catch(() => {});
});

test("Fernhill's route: cases tried in order, a case editor by type, and one THEN row per way out @fernhill @builder", async ({
  page,
}) => {
  test.setTimeout(150_000);
  await signInAs(page, "maya");
  const tenants = await read(page, "/tenants");
  const tenant = tenants.items.find((one: { slug: string }) => one.slug === fernhillTenant());
  test.skip(!tenant, "No Fernhill: set up the example first.");
  const workspaces = await read(page, `/tenants/${tenant.id}/workspaces`);
  const sandbox = workspaces.items.find((one: { slug: string }) => one.slug === "sandbox");
  test.skip(!sandbox, "Fernhill has no sandbox workspace.");
  const W = `/tenants/${tenant.id}/workspaces/${sandbox.id}`;
  const cases = async () =>
    ((await read(page, `${W}/drafts/inventory/reorder`))?.body?.nodes?.route?.cases ?? []) as {
      name: string;
      when: string;
    }[];
  await page.goto(
    `/t/${tenant.id}/workspaces/${sandbox.id}/flows/edit/inventory/reorder?step=route`,
  );
  const aside = page.getByRole("complementary", { name: "The chosen step" });

  // The sentence names where each way goes, and the case's condition.
  const sentence = aside.locator("[data-sentence]");
  await expect(sentence).toHaveText(
    "Goes to approve when quote · needs_approval is true, otherwise to place.",
    { timeout: 20_000 },
  );
  // CASES, TRIED IN ORDER: large, 1st.
  const list = aside.getByRole("list", { name: "Cases, tried in order" });
  const large = list.getByRole("button", { name: /^large\b/ });
  await expect(large).toContainText("1st");
  // THEN: one row per way out, each a picker of where it goes.
  const then = aside.getByRole("group", { name: "Where it goes" });
  await expect(then.getByLabel("large goes to")).toHaveValue("approve");
  await expect(then.getByLabel("otherwise goes to")).toHaveValue("place");
  await expect(then.getByLabel("If it fails")).toHaveValue("");
  await expect(then.getByLabel("If it fails").locator("option:checked")).toHaveText("Stop the run");
  await expect(
    aside.getByText("One row per way out. Same as dragging from its dot."),
  ).toBeVisible();

  // The case's editor: a yes/no value offers is true and is false, and is true is chosen.
  await large.click();
  const editor = page.getByRole("group", { name: "Case large" });
  await expect(editor.getByText("yes/no", { exact: true })).toBeVisible();
  await expect(editor.getByLabel("is true")).toBeChecked();
  await editor.getByText("is false", { exact: true }).click();
  await expect
    .poll(async () => (await cases())[0]?.when, { timeout: 15_000 })
    .toBe("!quote.needs_approval");
  await expect(sentence).toContainText("quote · needs_approval is false");
  // The card on the canvas says it too.
  const canvas = page.locator(".react-flow");
  await expect(canvas.getByText("needs_approval is false", { exact: true })).toBeVisible();
  // Esc closes the editor, back on the row.
  await page.keyboard.press("Escape");
  await expect(editor).toHaveCount(0);
  await expect(large).toBeFocused();

  // A second case, moved above large by Alt+Up: the order is saved, and the sentence follows.
  await aside.getByRole("button", { name: "Case", exact: true }).click();
  await expect(page.getByRole("group", { name: "Case case_2" })).toBeVisible();
  await page.keyboard.press("Escape");
  const second = list.getByRole("button", { name: /^case_2\b/ });
  await expect(second).toContainText("2nd");
  await second.focus();
  await page.keyboard.press("Alt+ArrowUp");
  await expect
    .poll(async () => (await cases()).map((one) => one.name), { timeout: 15_000 })
    .toEqual(["case_2", "large"]);
  await expect(list.getByRole("button", { name: /^case_2\b/ })).toContainText("1st");
  await expect(sentence).toContainText("to the end of the flow when case_2 holds, not written yet");
  // By the handle too: large is dragged back above case_2.
  const handle = list.locator("li").nth(1).locator("[data-handle]");
  const box = await list.locator("li").first().boundingBox();
  await handle.hover();
  await page.mouse.down();
  if (box) await page.mouse.move(box.x + 10, box.y + 2, { steps: 8 });
  await page.mouse.up();
  await expect
    .poll(async () => (await cases()).map((one) => one.name), { timeout: 15_000 })
    .toEqual(["large", "case_2"]);

  // The draft is left as it was.
  await page.getByRole("button", { name: "Discard draft" }).click();
  await page
    .getByRole("button", { name: /Discard/ })
    .last()
    .click()
    .catch(() => {});
});

test("a start is built as fields with the form people get beside it, and says what each start sends @fernhill @builder", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await signInAs(page, "maya");
  const tenants = await read(page, "/tenants");
  const tenant = tenants.items.find((one: { slug: string }) => one.slug === fernhillTenant());
  test.skip(!tenant, "No Fernhill: set up the example first.");
  const workspaces = await read(page, `/tenants/${tenant.id}/workspaces`);
  const sandbox = workspaces.items.find((one: { slug: string }) => one.slug === "sandbox");
  test.skip(!sandbox, "Fernhill has no sandbox workspace.");
  await page.goto(
    `/t/${tenant.id}/workspaces/${sandbox.id}/flows/edit/inventory/reorder?step=by_hand`,
  );
  const aside = page.getByRole("complementary", { name: "The chosen step" });
  const kinds = aside.getByRole("group", { name: "How it starts" });

  // Five kinds, one chosen; By hand shows its six fields, and the preview is the form people get.
  await expect(kinds.getByRole("radio")).toHaveCount(5);
  await expect(kinds.getByRole("radio", { name: "By hand" })).toBeChecked();
  await expect(
    aside.getByRole("button", { name: /^(Edit|Close) field \d+, clinic/ }),
  ).toContainText("Pick from: northside, riverside, hilltop");
  const preview = aside.getByRole("region", { name: /^Preview of the form of/ });
  await expect(preview.getByText("northside")).toBeVisible();

  // Both starts send the same fields, so nothing is missing.
  await expect(aside.getByRole("region", { name: "What each start sends" })).not.toContainText(
    "missing",
  );

  // A field added shows in the preview; the JSON keeps what the builder does not edit.
  await aside.getByRole("button", { name: "Add a field" }).click();
  await page.keyboard.type("batch");
  await expect(preview.getByText("Batch")).toBeVisible();
  await aside.getByRole("button", { name: "Edit as JSON Schema" }).click();
  const schema = JSON.parse(await aside.getByLabel(/What it takes, as JSON Schema/).inputValue());
  expect(schema.$schema).toBe("https://json-schema.org/draft/2020-12/schema");
  expect(schema.properties.line).toMatchObject({ format: "uuid" });
  expect(schema.properties.line.pattern).toBeTruthy();
  expect(schema.properties.clinic.enum).toEqual(["northside", "riverside", "hilltop"]);

  // A field only by_hand has is marked; taking `line` from by_hand marks that too.
  const table = aside.getByRole("region", { name: "What each start sends" });
  await expect(table).toContainText("Not sent by low.");
  const line = aside.getByRole("button", { name: /^(Edit|Close) field \d+, line/ });
  if ((await line.getAttribute("aria-expanded")) !== "true") await line.click();
  const at = (await line.getAttribute("aria-label"))?.match(/field (\d+)/)?.[1];
  await aside.getByRole("button", { name: `Remove field ${at}` }).click();
  await expect(table).toContainText("Not sent by by_hand.");
  await expect(table.getByRole("button", { name: "place" })).toBeVisible();
  // The table explains and offers no fix.
  await expect(table.getByRole("button", { name: /add|fix/i })).toHaveCount(0);

  // The draft is left as it was.
  await page.getByRole("button", { name: "Discard draft" }).click();
  await page
    .getByRole("button", { name: /Discard/ })
    .last()
    .click()
    .catch(() => {});
});

test("choosing Left to right tidies Fernhill's reorder flow for that way, and one Undo puts every step back @fernhill @builder", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await signInAs(page, "maya");
  const tenants = await read(page, "/tenants");
  const tenant = tenants.items.find((one: { slug: string }) => one.slug === fernhillTenant());
  test.skip(!tenant, "No Fernhill: set up the example first.");
  const workspaces = await read(page, `/tenants/${tenant.id}/workspaces`);
  const sandbox = workspaces.items.find((one: { slug: string }) => one.slug === "sandbox");
  test.skip(!sandbox, "Fernhill has no sandbox workspace.");
  // From the deployed flow, as Fernhill has it, and not from a draft left by an earlier try.
  await call(
    page,
    "DELETE",
    `/tenants/${tenant.id}/workspaces/${sandbox.id}/drafts/inventory/reorder`,
  ).catch(() => {});
  await page.goto(`/t/${tenant.id}/workspaces/${sandbox.id}/flows/edit/inventory/reorder`);
  const cards = page.locator(".react-flow__node");
  await cards.first().waitFor();
  const vertical = page.getByRole("button", { name: "Top to bottom" });
  const horizontal = page.getByRole("button", { name: "Left to right" });
  await expect(vertical).toHaveAttribute("aria-pressed", "true");

  // Where each step is on the flow's own page (not on the screen, which moves as the view fits).
  const places = () =>
    cards.evaluateAll((all) =>
      Object.fromEntries(all.map((one) => [one.dataset.id, (one as HTMLElement).style.transform])),
    );
  const before = await places();

  const switched = async (press: () => Promise<void>) => {
    await press();
    await expect(horizontal).toHaveAttribute("aria-pressed", "true");
    await expect.poll(places).not.toEqual(before);
    // Once the glide and the fit are over: laid out left to right, no two steps overlap, all in view.
    await page.waitForTimeout(600);
    const boxes = await cards.evaluateAll((all) =>
      all.map((one) => {
        const box = one.getBoundingClientRect();
        return { id: one.dataset.id, x: box.x, y: box.y, w: box.width, h: box.height };
      }),
    );
    const starts = boxes.filter((box) => box.id === "low" || box.id === "by_hand");
    const quote = boxes.find((box) => box.id === "quote");
    expect(starts).toHaveLength(2);
    for (const start of starts) expect(start.x + start.w).toBeLessThanOrEqual(quote?.x ?? 0);
    for (const box of boxes)
      if (!["low", "by_hand", "quote"].includes(box.id ?? ""))
        expect(box.x).toBeGreaterThan(quote?.x ?? 0);
    for (const a of boxes)
      for (const b of boxes)
        if (a !== b)
          expect(
            a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y,
            `${a.id} and ${b.id} overlap`,
          ).toBe(true);
    // The view is fitted as "Fit the flow in view" fits it: all of the flow, centred; or, when that
    // would shrink the cards past reading, the flow from its first step at the canvas's left.
    const fit = await page.evaluate(() => {
      const pane = (document.querySelector(".react-flow") as HTMLElement).getBoundingClientRect();
      const all = [...document.querySelectorAll<HTMLElement>(".react-flow__node")].map((one) => ({
        id: one.dataset.id,
        box: one.getBoundingClientRect(),
      }));
      const left = Math.min(...all.map((one) => one.box.left));
      const right = Math.max(...all.map((one) => one.box.right));
      const top = Math.min(...all.map((one) => one.box.top));
      const bottom = Math.max(...all.map((one) => one.box.bottom));
      const starts = all.filter((one) => one.id === "low" || one.id === "by_hand");
      return {
        off: Math.abs((left + right) / 2 - (pane.left + pane.right) / 2),
        inside:
          left >= pane.left && right <= pane.right && top >= pane.top && bottom <= pane.bottom,
        first: Math.min(...starts.map((one) => one.box.left)) - pane.left,
      };
    });
    if (fit.inside) expect(fit.off).toBeLessThan(48);
    else expect(fit.first >= 0 && fit.first < 48, `the first step is ${fit.first}px in`).toBe(true);
    await expect(page.getByRole("button", { name: "Undo" })).toHaveAttribute(
      "title",
      "Undo: Change direction",
    );
    // One Undo: the flow is vertical again, with every step where it was.
    await page.keyboard.press("ControlOrMeta+z");
    await expect(vertical).toHaveAttribute("aria-pressed", "true");
    await expect.poll(places).toEqual(before);
  };

  // By pointer, and then by keyboard.
  await switched(() => horizontal.click());
  await expect(page.getByRole("button", { name: "Discard draft" })).toBeVisible();
  await switched(async () => {
    await horizontal.focus();
    await page.keyboard.press("Space");
  });

  // The draft is left as it was.
  await page.getByRole("button", { name: "Discard draft" }).click();
  await page
    .getByRole("button", { name: /Discard/ })
    .last()
    .click()
    .catch(() => {});
});
