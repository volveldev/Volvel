import { signInAs } from "./as.ts";
import { fernhillTenant } from "./fernhill.ts";
import { expect, type Page, test } from "./test.ts";

/**
 * A flow's starts read as lists (board 9), on Fernhill's `inventory/reorder`: the by_hand start's
 * form is a row per field with an editor beside it (a sheet at 390 px), rows are moved by drag and
 * by Alt+arrows and kept through a reload, Row of offers the table's rows when the flow is run by
 * hand, and the table of what each start sends still explains. Each test leaves the draft as it was.
 */

// biome-ignore lint/suspicious/noExplicitAny: answers are inspected freely
const read = (page: Page, path: string): Promise<any> =>
  page.evaluate(async (path) => (await fetch(`/api/v1${path}`)).json(), path);

test("a by-hand start's form is a list: a row per field, an editor beside it, rows moved by drag and by Alt+arrows, and Row of offers the table's rows @fernhill @builder", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await signInAs(page, "maya");
  const tenants = await read(page, "/tenants");
  const tenant = tenants.items.find((one: { slug: string }) => one.slug === fernhillTenant());
  test.skip(!tenant, "No Fernhill: set up the example first.");
  const workspaces = await read(page, `/tenants/${tenant.id}/workspaces`);
  const sandbox = workspaces.items.find((one: { slug: string }) => one.slug === "sandbox");
  test.skip(!sandbox, "Fernhill has no sandbox workspace.");
  // Begun on the deployed flow: a draft an earlier run left is dropped.
  await page.evaluate(
    (path) => fetch(`/api/v1${path}`, { method: "DELETE" }),
    `/tenants/${tenant.id}/workspaces/${sandbox.id}/drafts/inventory/reorder`,
  );
  const W = `/tenants/${tenant.id}/workspaces/${sandbox.id}`;
  await page.goto(
    `/t/${tenant.id}/workspaces/${sandbox.id}/flows/edit/inventory/reorder?step=by_hand`,
  );
  const aside = page.getByRole("complementary", { name: "The chosen step" });
  const form = aside.getByRole("region", { name: "Start form" });
  const order = async () =>
    (await form.locator("[data-read-as]").allTextContents()).map((one) =>
      one.replace("trigger · ", ""),
    );

  // Six rows, each with its chip and its kind.
  await expect(form.getByRole("button", { name: /^Stock line, required, row id/ })).toContainText(
    "a row of inventory",
  );
  await expect(form.getByRole("button", { name: /^Clinic, required, pick one/ })).toContainText(
    "northside, riverside, hilltop",
  );
  await expect(form.getByRole("button", { name: /^SKU, required, text/ })).toBeVisible();
  await expect(form.getByRole("button", { name: /^Item, required, text/ })).toBeVisible();
  await expect(
    form.getByRole("button", { name: /^On hand, required, whole number/ }),
  ).toBeVisible();
  await expect(
    form.getByRole("button", { name: /^Quantity, required, whole number/ }),
  ).toBeVisible();
  expect(await order()).toEqual(["line", "clinic", "sku", "item", "on_hand", "quantity"]);
  await expect(form).toContainText(
    "Dot = required. Later steps read each field as trigger · name.",
  );

  // Clinic dragged by its handle below SKU, kept through a reload.
  const handle = form.getByRole("button", { name: /^Reorder Clinic/ });
  const sku = await form.getByRole("button", { name: /^SKU/ }).boundingBox();
  const row = await form.getByRole("button", { name: /^Clinic/ }).boundingBox();
  const from = await handle.boundingBox();
  if (!sku || !from || !row) throw new Error("The rows are not drawn.");
  // Clinic's middle is taken just past SKU's middle.
  const by = sku.y + sku.height / 2 - (row.y + row.height / 2) + 6;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2 + by, { steps: 12 });
  await page.mouse.up();
  await expect.poll(order).toEqual(["line", "sku", "clinic", "item", "on_hand", "quantity"]);
  await expect
    .poll(
      async () =>
        (await read(page, `${W}/drafts/inventory/reorder`))?.body?.nodes?.by_hand?.trigger?.input?.[
          "x-order"
        ],
    )
    .toEqual(["line", "sku", "clinic", "item", "on_hand", "quantity"]);
  await page.reload();
  await expect.poll(order).toEqual(["line", "sku", "clinic", "item", "on_hand", "quantity"]);

  // The same by the keyboard: Alt+↑ puts it back, Alt+↓ moves it again, and the focus stays on it.
  const clinic = form.getByRole("button", { name: /^Clinic/ });
  await clinic.focus();
  await page.keyboard.press("Alt+ArrowUp");
  await expect.poll(order).toEqual(["line", "clinic", "sku", "item", "on_hand", "quantity"]);
  await expect(form.getByRole("button", { name: /^Clinic/ })).toBeFocused();
  await page.keyboard.press("Alt+ArrowDown");
  await expect.poll(order).toEqual(["line", "sku", "clinic", "item", "on_hand", "quantity"]);

  // Stock line's editor: Row of, of inventory. Renamed, it is read by its new name.
  await form.getByRole("button", { name: /^Stock line/ }).click();
  const editor = page.locator("[data-field-editor]");
  await expect(editor.getByRole("radio", { name: "Row of" })).toBeChecked();
  await expect(editor.getByLabel("Row of which table")).toHaveValue("inventory");
  await expect(editor).toContainText("Read as trigger · line. Renaming updates every step");
  const name = editor.getByLabel("Name in the flow");
  await name.fill("stock");
  await name.press("Enter");
  await expect(editor).toContainText("Read as trigger · stock.");
  await expect
    .poll(
      async () =>
        (await read(page, `${W}/drafts/inventory/reorder`))?.body?.nodes?.place?.inputs?.line,
    )
    .toBe("trigger.stock");
  // Text: the follow-up goes with Row of. The tiles are one choice, by the arrow keys.
  await editor.getByRole("radio", { name: "Text" }).check({ force: true });
  await expect(editor.getByLabel("Row of which table")).toHaveCount(0);
  await editor.getByRole("radio", { name: "Text" }).press("ArrowRight");
  await expect(editor.getByRole("radio", { name: "Number" })).toBeChecked();
  await expect(editor.getByLabel("Smallest")).toBeVisible();
  // Esc closes the editor to its row.
  await page.keyboard.press("Escape");
  await expect(editor).toHaveCount(0);
  await expect(form.getByRole("button", { name: /^Stock line/ })).toBeFocused();

  // The draft is left as it was.
  await page.getByRole("button", { name: "Delete draft" }).click();
  await page
    .getByRole("button", { name: "Delete draft" })
    .last()
    .click()
    .catch(() => {});

  // Run by hand: Stock line offers the rows of inventory.
  await page.goto(`/t/${tenant.id}/workspaces/${sandbox.id}/flows/edit/inventory/reorder`);
  await page.getByTestId("flow-canvas").getByText("quote", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Test", exact: true }).click();
  const panel = page.getByRole("region", { name: "The test run" });
  await panel.getByLabel("Start from").selectOption({ label: "by_hand (manual)" });
  const pick = panel.getByRole("combobox", { name: /Stock line/ });
  await pick.click();
  await expect(page.getByRole("option").first()).toBeVisible();

  // At 390 px the editor is a sheet, and its tiles are at least 44 px high.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(
    `/t/${tenant.id}/workspaces/${sandbox.id}/flows/edit/inventory/reorder?step=by_hand`,
  );
  await page
    .getByRole("region", { name: "Start form" })
    .getByRole("button", { name: /^Stock line/ })
    .click();
  const sheet = page.getByRole("dialog", { name: "Field · Stock line" });
  await expect(sheet).toBeVisible();
  for (const tile of await sheet.locator("label:has(input[type=radio])").all()) {
    expect((await tile.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
  }
});

test("a start says what each start sends, and the JSON keeps what the list does not edit @fernhill @builder", async ({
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
  // Begun on the deployed flow: a draft an earlier run left is dropped.
  await page.evaluate(
    (path) => fetch(`/api/v1${path}`, { method: "DELETE" }),
    `/tenants/${tenant.id}/workspaces/${sandbox.id}/drafts/inventory/reorder`,
  );
  await page.goto(
    `/t/${tenant.id}/workspaces/${sandbox.id}/flows/edit/inventory/reorder?step=by_hand`,
  );
  const aside = page.getByRole("complementary", { name: "The chosen step" });

  // How it starts is a row that opens the five kinds.
  await aside.getByRole("button", { name: /^How/ }).click();
  const kinds = aside.getByRole("group", { name: "How it starts" });
  await expect(kinds.getByRole("radio")).toHaveCount(5);
  await expect(kinds.getByRole("radio", { name: "By hand" })).toBeChecked();

  // Preview shows the form people get.
  await aside.getByRole("button", { name: "Preview" }).click();
  const preview = page.getByRole("region", { name: /^Preview of the form of/ });
  await expect(preview.getByText("northside")).toBeVisible();
  await page.keyboard.press("Escape");

  // Both starts send the same fields, so nothing is missing.
  const table = aside.getByRole("region", { name: "What each start sends" });
  await expect(table).not.toContainText("missing");

  // The JSON keeps what the list does not edit.
  await aside.getByRole("button", { name: "JSON Schema" }).click();
  // The field is the code editor (#754), which draws only the lines in view: its whole text is
  // copied out of it.
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await aside
    .locator("[data-field-root]", { hasText: "What it takes, as JSON Schema" })
    .locator(".view-lines")
    .click();
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.press("ControlOrMeta+C");
  const schema = JSON.parse(await page.evaluate(() => navigator.clipboard.readText()));
  expect(schema.$schema).toBe("https://json-schema.org/draft/2020-12/schema");
  expect(schema.properties.line).toMatchObject({ format: "uuid", "x-row-of": "inventory" });
  expect(schema.properties.line.pattern).toBeTruthy();
  expect(schema.properties.clinic.enum).toEqual(["northside", "riverside", "hilltop"]);

  // A field only by_hand has is marked; taking `line` from by_hand marks that too.
  await aside.getByRole("button", { name: "Field" }).click();
  await page.keyboard.type("Batch");
  await page.keyboard.press("Escape");
  await expect(table).toContainText("Not sent by low.");
  await aside.getByRole("button", { name: /^Stock line/ }).click();
  await page.locator("[data-field-editor]").getByRole("button", { name: "Remove field 1" }).click();
  await expect(table).toContainText("Not sent by by_hand.");
  await expect(table.getByRole("button", { name: "place" })).toBeVisible();
  // The table explains and offers no fix.
  await expect(table.getByRole("button", { name: /add|fix/i })).toHaveCount(0);

  // The draft is left as it was.
  await page.getByRole("button", { name: "Delete draft" }).click();
  await page
    .getByRole("button", { name: "Delete draft" })
    .last()
    .click()
    .catch(() => {});
});
