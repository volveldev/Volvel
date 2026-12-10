import { expect, type Locator, type Page } from "./test.ts";

/**
 * The model editor's settings (#679): the rail reads as sentences, and each one's pencil opens its
 * part in a sheet; its columns, tests and who sees its rows are tabs under the SQL. A change is
 * saved on its own; ⌘S saves at once and says so.
 */

/** A part of the rail, opened in its sheet: "how it updates", "when it runs", "what it reads". */
export async function modelSheet(
  page: Page,
  part: "how it updates" | "when it runs" | "what it reads",
): Promise<Locator> {
  const sheet = page.getByRole("dialog", { name: new RegExp(`^${part}$`, "i") });
  if (!(await sheet.isVisible()))
    await page.getByRole("button", { name: `Change ${part}` }).click();
  await expect(sheet).toBeVisible();
  return sheet;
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
