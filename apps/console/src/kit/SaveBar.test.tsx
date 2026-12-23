// @vitest-environment happy-dom
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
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

test("why a save was refused is said in the bar, and the page goes to the bar", () => {
  const went = vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(() => {});
  const view = (props: { saving?: boolean; problem?: string }) => (
    <div>
      <input aria-label="Name" />
      <SaveBar dirty {...props} onSave={() => {}} onDiscard={() => {}} />
    </div>
  );
  const { rerender } = show(view({ saving: true }));
  expect(went).not.toHaveBeenCalled();
  rerender(view({ problem: "Two workspaces cannot have one name." }));
  const bar = screen.getByRole("region", { name: "Unsaved changes" });
  expect(within(bar).getByRole("alert").textContent).toBe("Two workspaces cannot have one name.");
  expect(went.mock.contexts).toEqual([bar]);
  went.mockRestore();
});

test("a refusal that a field holds takes the keyboard to that field, before a save and after one", async () => {
  const view = (props: { saving?: boolean }, wrong: boolean) => (
    <div>
      <input aria-label="Days" aria-invalid={wrong} />
      <SaveBar dirty {...props} onSave={() => {}} onDiscard={() => {}} />
    </div>
  );
  const { rerender } = show(view({}, true));
  // The page does not start to save while the field is wrong.
  screen.getByRole("button", { name: "Save" }).focus();
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText("Days")));
  // The server refuses it.
  screen.getByRole("button", { name: "Discard changes" }).focus();
  rerender(view({ saving: true }, false));
  rerender(view({}, true));
  await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText("Days")));
});

test("a wrong field that the bar covers is brought into view", async () => {
  show(
    <div>
      <input aria-label="Days" aria-invalid />
      <SaveBar dirty onSave={() => {}} onDiscard={() => {}} />
    </div>,
  );
  const field = screen.getByLabelText("Days");
  const went = vi.fn();
  field.scrollIntoView = went;
  const there = document.elementFromPoint;
  document.elementFromPoint = () => screen.getByRole("region", { name: "Unsaved changes" });
  try {
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(went).toHaveBeenCalledWith({ block: "center" }));
    expect(document.activeElement).toBe(field);
  } finally {
    document.elementFromPoint = there;
  }
});
