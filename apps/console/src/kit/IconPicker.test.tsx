// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { DOCS_ICON_NAMES } from "@volvel/docs-site/icons";
import { afterEach, expect, test, vi } from "vitest";
import { show } from "../testing.tsx";
import { FolderIcon, IconPicker } from "./IconPicker.tsx";

afterEach(cleanup);

function picker(
  value: string | undefined,
  onSave = vi.fn(async (_icon: string | undefined): Promise<string | undefined> => undefined),
) {
  const onClose = vi.fn();
  show(
    <IconPicker
      open
      title="Edit the icon of Front desk"
      value={value}
      onClose={onClose}
      onSave={onSave}
    />,
  );
  return { onSave, onClose };
}

const grid = () => screen.getByRole("listbox", { name: "Icons" });
const cells = () => within(grid()).getAllByRole("option");
const names = () => cells().map((one) => one.textContent);
const selected = () =>
  within(grid())
    .getAllByRole("option")
    .filter((one) => one.getAttribute("aria-selected") === "true")
    .map((one) => one.textContent);

test("is a grid of every icon a site can draw, each named, after No icon, with the current one selected", async () => {
  picker("book-open");
  await screen.findByRole("dialog", { name: "Edit the icon of Front desk" });
  expect(names()).toEqual(["No icon", ...DOCS_ICON_NAMES]);
  expect(within(grid()).getByRole("option", { name: "headset" })).toBeTruthy();
  expect(selected()).toEqual(["book-open"]);
  // Each icon is drawn as the site draws it.
  expect(
    within(grid()).getByRole("option", { name: "book-open" }).querySelector("svg"),
  ).toBeTruthy();
});

test("a folder with no icon has No icon selected", async () => {
  picker(undefined);
  await screen.findByRole("dialog");
  expect(selected()).toEqual(["No icon"]);
});

test("searches by name, forgiving a slip, and keeps No icon first", async () => {
  picker(undefined);
  const search = await screen.findByRole("searchbox", { name: "Search the icons" });
  fireEvent.change(search, { target: { value: "lifebuoy" } });
  expect(names()[0]).toBe("No icon");
  expect(names()[1]).toBe("life-buoy");
  fireEvent.change(search, { target: { value: "zzzz" } });
  expect(names()).toEqual(["No icon"]);
  expect(screen.getByRole("status").textContent).toContain("No icon matches");
});

test("Save writes what is selected; Cancel and Esc change nothing", async () => {
  const { onSave, onClose } = picker("book");
  await screen.findByRole("dialog");
  fireEvent.click(within(grid()).getByRole("option", { name: "headset" }));
  expect(selected()).toEqual(["headset"]);
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(onSave).toHaveBeenCalledWith("headset"));
  await waitFor(() => expect(onClose).toHaveBeenCalled());

  cleanup();
  const second = picker("book");
  await screen.findByRole("dialog");
  fireEvent.click(within(grid()).getByRole("option", { name: "headset" }));
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(second.onClose).toHaveBeenCalled();
  expect(second.onSave).not.toHaveBeenCalled();

  cleanup();
  const third = picker("book");
  const dialog = await screen.findByRole("dialog");
  fireEvent.keyDown(dialog, { key: "Escape" });
  await waitFor(() => expect(third.onClose).toHaveBeenCalled());
  expect(third.onSave).not.toHaveBeenCalled();
});

test("No icon saves none", async () => {
  const { onSave } = picker("book");
  await screen.findByRole("dialog");
  fireEvent.click(within(grid()).getByRole("option", { name: "No icon" }));
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(onSave).toHaveBeenCalledWith(undefined));
});

test("by keyboard: down into the grid, the arrows move and select, typing goes to the search, Enter saves", async () => {
  const { onSave } = picker(undefined);
  const search = await screen.findByRole("searchbox", { name: "Search the icons" });
  search.focus();
  fireEvent.keyDown(search, { key: "ArrowDown" });
  const none = within(grid()).getByRole("option", { name: "No icon" });
  expect(document.activeElement).toBe(none);
  // Right moves one; down moves a row of six (the grid's columns before it is measured).
  fireEvent.keyDown(none, { key: "ArrowRight" });
  expect(document.activeElement?.textContent).toBe(DOCS_ICON_NAMES[0]);
  expect(selected()).toEqual([DOCS_ICON_NAMES[0]]);
  fireEvent.keyDown(document.activeElement as Element, { key: "ArrowDown" });
  expect(document.activeElement?.textContent).toBe(DOCS_ICON_NAMES[6]);
  fireEvent.keyDown(document.activeElement as Element, { key: "ArrowLeft" });
  expect(document.activeElement?.textContent).toBe(DOCS_ICON_NAMES[5]);
  // Up from the top row goes back to the search.
  fireEvent.keyDown(document.activeElement as Element, { key: "ArrowUp" });
  fireEvent.keyDown(document.activeElement as Element, { key: "ArrowUp" });
  expect(document.activeElement).toBe(search);
  // A letter typed in the grid goes to the search.
  fireEvent.keyDown(search, { key: "ArrowDown" });
  fireEvent.keyDown(document.activeElement as Element, { key: "h" });
  expect(document.activeElement).toBe(search);
  expect((search as HTMLInputElement).value).toBe("h");
  fireEvent.change(search, { target: { value: "headset" } });
  fireEvent.keyDown(search, { key: "ArrowDown" });
  expect(document.activeElement?.textContent).toBe("headset");
  fireEvent.keyDown(document.activeElement as Element, { key: "Enter" });
  await waitFor(() => expect(onSave).toHaveBeenCalledWith("headset"));
});

test("Enter in the search saves the icon that matches best", async () => {
  const { onSave } = picker(undefined);
  const search = await screen.findByRole("searchbox", { name: "Search the icons" });
  fireEvent.change(search, { target: { value: "truck" } });
  fireEvent.keyDown(search, { key: "Enter" });
  await waitFor(() => expect(onSave).toHaveBeenCalledWith("truck"));
});

test("an icon a site cannot draw is said, and a problem saving stays in the picker", async () => {
  const onSave = vi.fn(
    async (_icon: string | undefined): Promise<string | undefined> =>
      "The draft could not be saved.",
  );
  const { onClose } = picker("repeat", onSave);
  await screen.findByRole("dialog");
  expect(screen.getByText(/is not one a site can draw/)).toBeTruthy();
  expect(selected()).toEqual([]);
  fireEvent.click(within(grid()).getByRole("option", { name: "map" }));
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(await screen.findByText("The draft could not be saved.")).toBeTruthy();
  expect(onClose).not.toHaveBeenCalled();
});

test("a note, when given, says where the icon shows; with none, nothing is said", async () => {
  show(
    <IconPicker
      open
      title="Edit the icon of Checking in"
      value={undefined}
      onClose={() => {}}
      onSave={() => undefined}
      note="A docs site does not draw the icon of this folder."
    />,
  );
  expect(
    await screen.findByText("A docs site does not draw the icon of this folder."),
  ).toBeTruthy();
  cleanup();
  picker(undefined);
  await screen.findByRole("dialog");
  expect(document.querySelector("[data-icon-note]")).toBeNull();
});

test("a folder's icon is drawn by one rule: a site's icon, then a page's, then a folder (#826)", () => {
  const drawn = (element: Parameters<typeof render>[0]) => {
    const { container, unmount } = render(element);
    const svg = container.querySelector("svg");
    const name = svg?.getAttribute("data-icon");
    // A site's icon is the shapes the site draws; a page's, Lucide's.
    const site = svg?.classList.contains("icon") && !svg.classList.contains("lucide");
    unmount();
    return `${name}${site ? " (site)" : ""}`;
  };
  // credit-card is a site's icon only: a page cannot draw it.
  expect(drawn(<FolderIcon icon="credit-card" />)).toBe("credit-card (site)");
  // package is both: drawn as the site draws it.
  expect(drawn(<FolderIcon icon="package" />)).toBe("package (site)");
  // wallet is a page's only, from a folder's file before #807.
  expect(drawn(<FolderIcon icon="wallet" />)).toBe("wallet");
  expect(drawn(<FolderIcon icon="nonsense" />)).toBe("folder");
  expect(drawn(<FolderIcon icon={null} open />)).toBe("folder-open");
  // The Documentation tree shows what the site shows.
  expect(drawn(<FolderIcon icon="wallet" siteOnly />)).toBe("folder");
  expect(drawn(<FolderIcon icon="credit-card" siteOnly />)).toBe("credit-card (site)");
});
