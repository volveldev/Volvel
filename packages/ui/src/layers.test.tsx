// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, test } from "vitest";
import { ComboboxField } from "./Combobox.tsx";
import { Dialog } from "./Dialog.tsx";
import { DialogsProvider, useDialogs } from "./Dialogs.tsx";
import { Popover } from "./Popover.tsx";

afterEach(cleanup);

const tokens = readFileSync(join(import.meta.dirname, "tokens.css"), "utf8");
/** The layer an element is drawn on: that of the nearest element that names one. */
function layerOf(element: Element): number {
  for (let one: Element | null = element; one; one = one.parentElement) {
    const name = /\blayer-[a-z]+/.exec(one.getAttribute("class") ?? "")?.[0];
    if (name)
      return Number(new RegExp(`@utility ${name} \\{\\s*z-index: (\\d+)`).exec(tokens)?.[1]);
  }
  return 0;
}
/** Whether the first covers the second: a higher layer, or later on the page on the same one. */
function covers(one: Element, other: Element): boolean {
  const [a, b] = [layerOf(one), layerOf(other)];
  if (a !== b) return a > b;
  return !!(other.compareDocumentPosition(one) & Node.DOCUMENT_POSITION_FOLLOWING);
}

function Renames() {
  const [open, setOpen] = useState(false);
  const [plan, setPlan] = useState<string>();
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Name and path
      </button>
      <Dialog open={open} onClose={() => setOpen(false)} title="Name and path of this flow">
        <ComboboxField
          label="Folder"
          value={plan}
          onChange={setPlan}
          options={[{ value: "billing", label: "billing" }]}
        />
      </Dialog>
    </>
  );
}
function Deletes() {
  const dialogs = useDialogs();
  return (
    <button
      type="button"
      onClick={() => void dialogs.confirm({ title: "Delete this draft?", text: "", action: "Yes" })}
    >
      Delete draft
    </button>
  );
}
const panel = () =>
  render(
    <DialogsProvider>
      <Popover title="More" trigger={<button type="button">More</button>}>
        <p>In the panel</p>
        <Renames />
        <Deletes />
      </Popover>
    </DialogsProvider>,
  );

test("a dialog opened from a panel is in front of it, and a list opened from the dialog in front of both (#1314)", async () => {
  panel();
  fireEvent.click(screen.getByRole("button", { name: "More" }));
  const inPanel = await screen.findByText("In the panel");
  fireEvent.click(screen.getByRole("button", { name: "Name and path" }));
  const title = await screen.findByText("Name and path of this flow");
  expect(covers(title, inPanel)).toBe(true);
  const folder = screen.getByRole("combobox", { name: "Folder" });
  fireEvent.click(folder);
  fireEvent.keyDown(folder, { key: "ArrowDown" });
  const option = await screen.findByRole("option", { name: "billing" });
  expect(covers(option, title)).toBe(true);
  expect(covers(option, inPanel)).toBe(true);
});

test("a question asked from a panel is in front of it (#1314)", async () => {
  panel();
  fireEvent.click(screen.getByRole("button", { name: "More" }));
  const inPanel = await screen.findByText("In the panel");
  fireEvent.click(screen.getByRole("button", { name: "Delete draft" }));
  expect(covers(await screen.findByText("Delete this draft?"), inPanel)).toBe(true);
});
