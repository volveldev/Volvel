// @vitest-environment happy-dom
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { show } from "../testing.tsx";
import { SaveBar } from "./SaveBar.tsx";

afterEach(cleanup);

test("Enter in a field of the page saves, once, as the Save button does", () => {
  const onSave = vi.fn();
  show(
    <div>
      <form>
        <input aria-label="Runs" />
        <input aria-label="Events" />
      </form>
      <SaveBar dirty onSave={onSave} onDiscard={() => {}} />
    </div>,
  );
  fireEvent.keyDown(screen.getByLabelText("Events"), { key: "Enter" });
  expect(onSave).toHaveBeenCalledTimes(1);
});

test("Enter does nothing while nothing differs, while saving, or in a text area, a dialog or a form with its own submit", () => {
  const onSave = vi.fn();
  const view = (props: { dirty: boolean; saving?: boolean }) => (
    <div>
      <textarea aria-label="Note" />
      <div role="dialog">
        <input aria-label="In dialog" />
      </div>
      <form>
        <input aria-label="Own" />
        <button type="submit">Add</button>
      </form>
      <input aria-label="Plain" />
      <SaveBar {...props} onSave={onSave} onDiscard={() => {}} />
    </div>
  );
  const { rerender } = show(view({ dirty: false }));
  fireEvent.keyDown(screen.getByLabelText("Plain"), { key: "Enter" });
  rerender(view({ dirty: true, saving: true }));
  fireEvent.keyDown(screen.getByLabelText("Plain"), { key: "Enter" });
  rerender(view({ dirty: true }));
  for (const name of ["Note", "In dialog", "Own"]) {
    fireEvent.keyDown(screen.getByLabelText(name), { key: "Enter" });
  }
  expect(onSave).not.toHaveBeenCalled();
  fireEvent.keyDown(screen.getByLabelText("Plain"), { key: "Enter", shiftKey: true });
  fireEvent.keyDown(screen.getByLabelText("Plain"), { key: "Enter", ctrlKey: true });
  fireEvent.keyDown(screen.getByLabelText("Plain"), { key: "Enter", isComposing: true });
  expect(onSave).not.toHaveBeenCalled();
  fireEvent.keyDown(screen.getByLabelText("Plain"), { key: "Enter" });
  expect(onSave).toHaveBeenCalledTimes(1);
});
