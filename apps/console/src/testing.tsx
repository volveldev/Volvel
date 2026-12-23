import { configure, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach } from "vitest";
import { Providers } from "./ask.tsx";
import { dropWaitingPreferences, sendPreferencesAfter } from "./prefs.ts";

// A screen that loads its editor or its lists late is waited for longer than a second: with the
// whole suite running at once, a few take that long to draw, and that is not a failure.
configure({ asyncUtilTimeout: 10_000 });

// A setting a screen changes by itself, such as "this list was seen", is not sent while a test runs:
// a test that took longer than the usual wait found that request where it looked for its own.
// What is sent, and when, is tested in prefs.test.ts.
sendPreferencesAfter(60 * 60_000);

// A screen keeps its filters and open item in the address. Each test starts without
// what the one before left there.
afterEach(() => {
  dropWaitingPreferences();
  if (typeof location === "object" && location.search) {
    history.replaceState(history.state, "", location.pathname);
  }
});

/** Renders a screen with the console's dialogs and toasts around it. */
export function show(ui: ReactElement) {
  return render(ui, { wrapper: Providers });
}

/**
 * Presses a button once it can be pressed: it is off while what it needs is read, and while what it
 * did before is under way.
 */
export async function pressWhenOn(button: () => HTMLElement) {
  await waitFor(() => {
    const now = button() as HTMLButtonElement;
    if (now.disabled || now.getAttribute("aria-disabled") === "true")
      throw new Error("The button is still off.");
  });
  fireEvent.click(button());
}

/**
 * Answers the dialog that is open: types `text` into its field when given,
 * then presses the button called `action`. Returns what the dialog said.
 */
export async function answer(action: string, text?: string): Promise<string> {
  const dialog = await screen.findByRole("dialog");
  const said = dialog.textContent ?? "";
  if (text !== undefined) {
    fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: text } });
  }
  fireEvent.click(await within(dialog).findByRole("button", { name: action }));
  return said;
}

/**
 * Opens a row's ⋯ and finds the item called `item` in it (#860): the row's actions that delete,
 * remove, revoke or end are there. `row` names the row as its ⋯ does ("Actions for <row>"); without
 * it, each row's ⋯ is opened in turn until one holds the item. The item is returned, not chosen.
 */
export async function rowMenuItem(item: string, row?: string): Promise<HTMLElement> {
  const triggers = row
    ? [await screen.findByRole("button", { name: `Actions for ${row}` })]
    : await screen.findAllByRole("button", { name: /^Actions for (?!the folder )/ });
  for (const trigger of triggers) {
    fireEvent.click(trigger);
    await screen.findAllByRole("menuitem");
    const found =
      screen.queryByRole("menuitem", { name: item }) ??
      screen
        .queryAllByRole("menuitem")
        .find((one) => one.textContent?.trim().startsWith(item) === true);
    if (found) return found;
    fireEvent.keyDown(trigger, { key: "Escape" });
  }
  throw new Error(`No row's ⋯ holds "${item}".`);
}
