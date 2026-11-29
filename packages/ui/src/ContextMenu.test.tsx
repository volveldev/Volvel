// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { ContextMenu } from "./ContextMenu.tsx";

afterEach(cleanup);

const mount = (onOpen = vi.fn()) =>
  render(
    <ContextMenu items={[{ label: "Fit the flow in view", onSelect: () => {} }]} onOpen={onOpen}>
      <button type="button">A step</button>
    </ContextMenu>,
  );

test("POLISH-007: Shift+F10 on what has focus opens the menu, and says what it opened on", async () => {
  const onOpen = vi.fn();
  mount(onOpen);
  const step = screen.getByRole("button", { name: "A step" });
  step.focus();
  fireEvent.keyDown(step, { key: "F10", shiftKey: true });
  expect(await screen.findByRole("menuitem", { name: /Fit the flow in view/ })).toBeTruthy();
  expect(onOpen).toHaveBeenCalledWith(step);
});

test("the Menu key opens it as well, and F10 alone does not", async () => {
  mount();
  const step = screen.getByRole("button", { name: "A step" });
  step.focus();
  fireEvent.keyDown(step, { key: "F10" });
  expect(screen.queryByRole("menu")).toBeNull();
  fireEvent.keyDown(step, { key: "ContextMenu" });
  expect(await screen.findByRole("menu")).toBeTruthy();
});

test("Escape closes the menu and focus returns to the element it was opened from", async () => {
  mount();
  const step = screen.getByRole("button", { name: "A step" });
  step.focus();
  fireEvent.keyDown(step, { key: "F10", shiftKey: true });
  const menu = await screen.findByRole("menu");
  fireEvent.keyDown(menu, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(step));
});

test("a key typed in a field is the field's: it does not open the menu", () => {
  render(
    <ContextMenu items={[{ label: "Fit", onSelect: () => {} }]}>
      <input aria-label="Name" />
    </ContextMenu>,
  );
  const field = screen.getByLabelText("Name");
  field.focus();
  fireEvent.keyDown(field, { key: "F10", shiftKey: true });
  expect(screen.queryByRole("menu")).toBeNull();
});
