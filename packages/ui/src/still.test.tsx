// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { DateInput } from "./DateInput.tsx";
import { DateField, NumberField } from "./Fields.tsx";
import { stopAtHalfTyped } from "./halfTyped.ts";

afterEach(cleanup);

/** A form with a date above its button, which counts how often it was sent. */
function invoice() {
  const sent = vi.fn();
  render(
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (!stopAtHalfTyped(event.currentTarget)) sent();
      }}
    >
      <DateField name="issued" label="Issued" value="2026-03-09" />
      <button type="submit">Save</button>
    </form>,
  );
  const box = screen.getByLabelText("Issued") as HTMLInputElement;
  const save = screen.getByRole("button", { name: "Save" });
  box.focus();
  fireEvent.change(box, { target: { value: "03/04/x" } });
  return { sent, box, save };
}
const reason = () => screen.queryByRole("alert")?.textContent;
const later = () => act(() => new Promise<void>((done) => setTimeout(done, 5)));

test("a press on Save counts: what is wrong above it is said once the press has reached it", () => {
  const { sent, box, save } = invoice();
  fireEvent.pointerDown(save);
  fireEvent.mouseDown(save);
  act(() => save.focus());
  // The field was left, and nothing above the button has moved.
  expect(reason()).toBeUndefined();
  fireEvent.pointerUp(save);
  fireEvent.mouseUp(save);
  expect(reason()).toBeUndefined();
  fireEvent.click(save);
  expect(reason()).toContain("This is not a date.");
  expect(sent).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(box);
});

test("a finger's press counts too: its mouse events come after the finger went up", async () => {
  const { box, save } = invoice();
  fireEvent.pointerDown(save, { pointerType: "touch" });
  fireEvent.pointerUp(save, { pointerType: "touch" });
  fireEvent.mouseDown(save);
  act(() => save.focus());
  expect(reason()).toBeUndefined();
  fireEvent.mouseUp(save);
  fireEvent.click(save);
  expect(reason()).toContain("This is not a date.");
  expect(document.activeElement).toBe(box);
});

test("a press that ends without a click says it all the same", async () => {
  const { box } = invoice();
  fireEvent.pointerDown(document.body);
  fireEvent.mouseDown(document.body);
  act(() => box.blur());
  expect(reason()).toBeUndefined();
  fireEvent.pointerUp(document.body);
  fireEvent.mouseUp(document.body);
  await later();
  expect(reason()).toContain("This is not a date.");
});

test("a field left with the keyboard says it at once", () => {
  const { box } = invoice();
  act(() => box.blur());
  expect(reason()).toContain("This is not a date.");
});

test("a number's field, and a date box without a field, wait for the press too", () => {
  render(
    <>
      <NumberField name="total" label="Total" />
      <DateInput aria-label="From" value="" onChange={() => {}} />
      <button type="button">Save</button>
    </>,
  );
  const total = screen.getByLabelText("Total") as HTMLInputElement;
  const save = screen.getByRole("button", { name: "Save" });
  Object.defineProperty(total, "validity", { value: { badInput: true } });
  total.focus();
  fireEvent.input(total, { target: { value: "" } });
  fireEvent.mouseDown(save);
  act(() => total.blur());
  const from = screen.getByLabelText("From") as HTMLInputElement;
  act(() => from.focus());
  fireEvent.change(from, { target: { value: "banana" } });
  act(() => from.blur());
  expect(screen.queryAllByRole("alert")).toEqual([]);
  fireEvent.click(save);
  expect(screen.getAllByRole("alert").map((one) => one.textContent)).toEqual([
    "This is not a number.",
    expect.stringContaining("This is not a date."),
  ]);
});
