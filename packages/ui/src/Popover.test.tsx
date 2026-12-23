// @vitest-environment happy-dom

// What a press in a popover opens elsewhere takes the popover's place: it closes, and does not lie
// over what it opened.

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useRef, useState } from "react";
import { afterEach, expect, test } from "vitest";
import { ComboboxField } from "./Combobox.tsx";
import { Dialog } from "./Dialog.tsx";
import { DateField } from "./Fields.tsx";
import { Popover } from "./Popover.tsx";

afterEach(cleanup);

/** A ⋯ menu with a button that shows something elsewhere, one that does not, and one with its own dialog. */
function Page({ controlled = false }: { controlled?: boolean }) {
  const sheet = useRef<HTMLHeadingElement>(null);
  const [open, setOpen] = useState(false);
  const [asked, setAsked] = useState(false);
  return (
    <>
      <Popover
        title="More"
        {...(controlled ? { open, onOpenChange: setOpen } : {})}
        trigger={<button type="button">⋯</button>}
      >
        <button
          type="button"
          onClick={() =>
            // Two frames later, as an editor does it: what is opened has to be drawn first.
            requestAnimationFrame(() => requestAnimationFrame(() => sheet.current?.focus()))
          }
        >
          Settings
        </button>
        <button type="button">Tidy up</button>
        <button type="button" onClick={() => setAsked(true)}>
          Rename
        </button>
        <Dialog open={asked} onClose={() => setAsked(false)} title="New name">
          <input aria-label="Name" />
        </Dialog>
      </Popover>
      <h2 ref={sheet} tabIndex={-1}>
        The settings
      </h2>
    </>
  );
}
const menu = () => screen.queryByRole("dialog", { name: "More" });
/** Presses as a person does: the focus goes to the button first. */
const press = (name: string) => {
  const button = screen.getByRole("button", { name });
  fireEvent.pointerDown(button);
  fireEvent.mouseDown(button);
  button.focus();
  fireEvent.pointerUp(button);
  fireEvent.mouseUp(button);
  fireEvent.click(button);
};

for (const controlled of [false, true]) {
  test(`a popover closes when a press in it moves the focus elsewhere${controlled ? ", opened from outside too" : ""}`, async () => {
    render(<Page controlled={controlled} />);
    press("⋯");
    await waitFor(() => expect(menu()).toBeTruthy());
    press("Tidy up");
    await new Promise((done) => setTimeout(done, 30));
    expect(menu()).toBeTruthy();
    press("Settings");
    await waitFor(() => expect(menu()).toBeNull());
    expect(document.activeElement?.textContent).toBe("The settings");
    // It opens again, as before.
    press("⋯");
    await waitFor(() => expect(menu()).toBeTruthy());
  });
}

test("a dialog that belongs to a popover keeps it open", async () => {
  render(<Page />);
  press("⋯");
  await waitFor(() => expect(menu()).toBeTruthy());
  const menuPanel = menu();
  press("Rename");
  const name = await screen.findByRole("textbox", { name: "Name" });
  await waitFor(() => expect(document.activeElement).toBe(name));
  await new Promise((done) => setTimeout(done, 30));
  expect(document.contains(menuPanel)).toBe(true);
});

/** Filters in a popover: a list and a calendar, which are both drawn outside it. */
function Filters() {
  const [zone, setZone] = useState<string>();
  const [due, setDue] = useState("2026-03-09");
  return (
    <Popover title="Filters" trigger={<button type="button">Filter</button>}>
      <button type="button">Clear</button>
      <ComboboxField
        label="Zone"
        options={[
          { value: "UTC", label: "UTC" },
          { value: "Europe/Paris", label: "Europe/Paris" },
        ]}
        value={zone}
        onChange={setZone}
      />
      <DateField label="Due" name="due" value={due} onChange={setDue} />
    </Popover>
  );
}
const filters = () => screen.queryByRole("dialog", { name: "Filters" });
const settled = () => act(() => new Promise((done) => setTimeout(done, 60)));

test("a list and a calendar opened in a popover keep it open", async () => {
  render(<Filters />);
  press("Filter");
  await waitFor(() => expect(filters()).toBeTruthy());
  // The library's own closing is off after a press inside, so only ours could close it.
  press("Clear");
  const zone = screen.getByRole("combobox", { name: "Zone" }) as HTMLInputElement;
  act(() => zone.focus());
  fireEvent.click(zone);
  fireEvent.keyDown(zone, { key: "ArrowDown" });
  const choice = await screen.findByRole("option", { name: "Europe/Paris" });
  expect(filters()?.contains(choice)).toBe(false);
  // A list may take the focus itself.
  act(() => {
    choice.tabIndex = -1;
    choice.focus();
  });
  await settled();
  expect(filters()).toBeTruthy();
  fireEvent.click(choice);
  await waitFor(() => expect(zone.value).toBe("Europe/Paris"));
  await settled();
  expect(filters()).toBeTruthy();

  press("Open calendar");
  const calendar = await screen.findByRole("dialog", { name: "Select date" });
  await waitFor(() => expect(calendar.contains(document.activeElement)).toBe(true));
  await settled();
  expect(filters()?.contains(calendar)).toBe(false);
  expect(filters()).toBeTruthy();
  fireEvent.click(calendar.querySelector("[data-date='2026-03-12']") as HTMLElement);
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Select date" })).toBeNull());
  await settled();
  expect(filters()).toBeTruthy();
  expect((screen.getByLabelText("Due") as HTMLInputElement).value).toBe("Mar 12, 2026");
});
