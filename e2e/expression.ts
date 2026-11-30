import type { Locator, Page } from "@playwright/test";

/**
 * Writes an expression in a flow editor's field. A field shows chips until it is opened, and
 * opens in a code editor: this clicks the chips, replaces what is there by typing, and goes back
 * to the chips (Esc closes the suggestions first, if they are open, then the editor).
 */
export async function writeExpression(page: Page, scope: Locator, label: string, text: string) {
  await scope
    // The name is the label and then what the chips show.
    .getByRole("button", {
      name: new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}( |$)`),
    })
    .first()
    .click();
  // Typed into once the editor has the focus: its place is drawn a moment before that.
  await page
    .locator("[data-cel-editor] .monaco-editor.focused, textarea[aria-label]:focus")
    .first()
    .waitFor();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type(text);
  await page.keyboard.press("Escape");
  if (await page.locator("[data-cel-editor]").count()) await page.keyboard.press("Escape");
}
