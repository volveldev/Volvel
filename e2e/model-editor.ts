import { expect, type Locator, type Page } from "./test.ts";

/**
 * The model editor's settings (#679): the rail reads as sentences, and each one's pencil opens its
 * part in a sheet; its columns, tests and who sees its rows are tabs under the SQL. A change is
 * saved on its own; ⌘S saves at once and says so.
 */

/**
 * A part of the rail, opened in its sheet: "when it runs", "what it reads"; "how it updates" opens
 * its popover, "How each run updates its table" (#680).
 */
export async function modelSheet(
  page: Page,
  part: "how it updates" | "when it runs" | "what it reads",
): Promise<Locator> {
  const sheet = page.getByRole("dialog", {
    name:
      part === "how it updates" ? /^How each run updates its table$/ : new RegExp(`^${part}$`, "i"),
  });
  if (!(await sheet.isVisible()))
    await page.getByRole("button", { name: `Change ${part}` }).click();
  await expect(sheet).toBeVisible();
  return sheet;
}

/** How it updates (#680): one of its five options, picked in its popover. */
export async function pickUpdates(
  updates: Locator,
  choice:
    | "Rebuild the whole table"
    | "Add new rows"
    | "Rewrite recent days"
    | "Update rows by key"
    | "Keep every version",
) {
  const radio = updates.getByRole("radio", { name: new RegExp(`^${choice}`) });
  await radio.check();
  await expect(radio).toBeChecked();
}

/** How it updates' key (#680): its columns are chips, pressed for the key's. */
export async function setKey(updates: Locator, key: readonly string[]) {
  const chips = updates.getByRole("group", { name: "Key" }).getByRole("button");
  await expect(chips.first()).toBeVisible();
  for (const chip of await chips.all()) {
    const name = (await chip.textContent())?.trim() ?? "";
    const pressed = (await chip.getAttribute("aria-pressed")) === "true";
    if (pressed !== key.includes(name)) await chip.click();
  }
  for (const name of key) {
    await expect(
      updates.getByRole("group", { name: "Key" }).getByRole("button", { name, exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
  }
}

/**
 * One choice of a segmented control in How it updates (#680): "Each run reads" or "Store by". Its
 * radios are hidden under their labels, so the label is pressed, then the radio is checked.
 */
export async function segment(updates: Locator, group: string, name: string) {
  const choice = updates.getByRole("group", { name: group });
  await expect(choice.getByRole("radio", { name, exact: true })).toBeEnabled();
  await choice.locator("label").filter({ hasText: name }).click();
  await expect(choice.getByRole("radio", { name, exact: true })).toBeChecked();
}

/** Closes a part's sheet with its Done. */
export async function doneWith(sheet: Locator) {
  await sheet.getByRole("button", { name: "Done", exact: true }).click();
  await expect(sheet).toBeHidden();
}

/** A tab under the SQL, chosen: its panel. */
export async function modelTab(
  page: Page,
  tab: "Preview" | "Columns" | "Tests" | "Access" | "Settings",
): Promise<Locator> {
  await page.getByRole("tab", { name: new RegExp(`^${tab}`) }).click();
  return page.getByRole("tabpanel");
}

/** Saves the draft by keyboard, and waits for the editor to say so. */
export async function saveModel(page: Page, path: string) {
  await page.keyboard.press("ControlOrMeta+S");
  await expect(page.getByText(`${path} is saved as a draft.`)).toBeVisible();
}

/**
 * New model (#678): a dialog over the page, with three cards (SQL, Code, Copy a table), the
 * pipeline at its foot and a name. Opened at its old address, which names where it starts:
 * `pipelines/new?folder=…&language=typescript|extract&source=…`.
 */
export async function newModelDialog(page: Page, address: string): Promise<Locator> {
  await page.goto(address);
  const dialog = page.getByRole("dialog", { name: /^New model/ });
  await expect(dialog).toBeVisible();
  return dialog;
}

/** Puts the new model in a pipeline the workspace has. */
export async function inPipeline(page: Page, dialog: Locator, name: string) {
  await dialog
    .getByRole("button", { name: "Select a pipeline" })
    .or(dialog.getByRole("button", { name: "Change the pipeline" }))
    .click();
  await page.getByRole("menuitem", { name, exact: true }).click();
  await expect(dialog.getByRole("heading", { name: `New model in ${name}` })).toBeVisible();
}

/** Puts the new model in a new pipeline, named in the dialog. */
export async function inNewPipeline(page: Page, dialog: Locator, name: string) {
  await dialog
    .getByRole("button", { name: "Select a pipeline" })
    .or(dialog.getByRole("button", { name: "Change the pipeline" }))
    .click();
  await page.getByRole("menuitem", { name: "New pipeline…" }).click();
  await dialog.getByLabel("New pipeline", { exact: true }).fill(name);
}

/**
 * Copy a table: chooses a source's table from what a worker read of it, asking for a read when
 * the table is not listed yet.
 */
export async function copyTable(dialog: Locator, source: string, table: string) {
  const tables = dialog.getByRole("radiogroup", { name: `Tables of ${source}` });
  const row = tables.getByRole("radio", { name: new RegExp(`^${table}\\b`) });
  const read = dialog
    .getByRole("button", { name: /^Read the tables/ })
    .or(dialog.getByRole("button", { name: "read again" }));
  await expect(tables.or(read).first()).toBeVisible({ timeout: 30_000 });
  if (!(await row.isVisible())) await read.first().click();
  await row.click({ timeout: 90_000 });
}

/** Creates the model the dialog describes, and waits for its editor. */
export async function createAndOpen(page: Page, dialog: Locator, path: string) {
  await dialog.getByRole("button", { name: "Create draft and open" }).click();
  await expect(page).toHaveURL(new RegExp(`/pipelines/edit/${path}$`));
}

/** The line that says the checks a deploy runs pass. */
export const checksPass = (page: Page) => page.getByText("Checks pass", { exact: true });

/**
 * Adds a test on the Tests tab (#683): `+ Test`, its kind, then the form in place, filled by
 * `fill`, and Add test.
 */
export async function addTest(
  page: Page,
  kind: "Not empty" | "Unique" | "One of" | "Points to" | "SQL",
  fill: (form: Locator) => Promise<unknown>,
) {
  await modelTab(page, "Tests");
  await page.getByRole("button", { name: "Add a test" }).first().click();
  await page.getByRole("menuitem", { name: new RegExp(`^${kind}`) }).click();
  const form = page.getByRole("region", { name: /^New test/ });
  await expect(form).toBeVisible();
  await fill(form);
  await form.getByRole("button", { name: "Add test" }).click();
  await expect(form).toBeHidden();
}
