// @vitest-environment happy-dom
import { cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { useEffect, useState } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { Dialog } from "./Dialog.tsx";
import { DialogsProvider, useDialogs } from "./Dialogs.tsx";
import { SelectField } from "./Fields.tsx";
import { useReturnFocus } from "./returnFocus.ts";
import { SideSheet } from "./SideSheet.tsx";

afterEach(cleanup);

test("a dialog opens with the focus on what marks itself data-autofocus", async () => {
  render(
    <Dialog open onClose={() => undefined} title="Add to page" bare>
      <input aria-label="Find" data-autofocus="" />
      <button type="button">Other</button>
    </Dialog>,
  );
  await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText("Find")));
});

test("a dialog that asks for something to type opens with the focus in the first field, not on Close", async () => {
  render(
    <Dialog open onClose={() => undefined} title="Make an app">
      <input type="checkbox" aria-label="Switch" />
      <input aria-label="Name" />
      <input aria-label="Address" />
    </Dialog>,
  );
  await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText("Name")));
});

test("a dialog with nothing to type keeps the focus on its first control", async () => {
  render(
    <Dialog open onClose={() => undefined} title="Remove it?">
      <button type="button">Remove</button>
    </Dialog>,
  );
  await waitFor(() =>
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Close" })),
  );
});

test("a bare dialog keeps its title for a screen reader and draws no bar or close button of its own", async () => {
  render(
    <Dialog open onClose={() => undefined} title="Add to page" bare>
      <p>Inside</p>
    </Dialog>,
  );
  expect(await screen.findByRole("dialog", { name: "Add to page" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Close" })).toBeNull();
});

test("a select can carry an icon inside its box", () => {
  render(
    <SelectField
      label="Table"
      name="t"
      icon={<svg data-testid="icon" />}
      value="a"
      options={[{ value: "a", label: "A" }]}
    />,
  );
  expect(screen.getByTestId("icon")).toBeTruthy();
  expect(screen.getByLabelText("Table").className).toContain("pl-10");
});

test("a form that arrives after the dialog opened takes the focus, but not on an optional date", async () => {
  const Later = () => {
    const [ready, setReady] = useState(false);
    useEffect(() => {
      const wait = setTimeout(() => setReady(true), 50);
      return () => clearTimeout(wait);
    }, []);
    return (
      <Dialog open onClose={() => undefined} title="New invoice">
        {ready ? (
          <form>
            <input aria-label="A day" data-date-input="" />
            <select aria-label="Clinic" required>
              <option value="a">A</option>
            </select>
          </form>
        ) : null}
      </Dialog>
    );
  };
  render(<Later />);
  await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText("Clinic")));
});

function Asker({ danger }: { danger: boolean }) {
  const dialogs = useDialogs();
  return (
    <button
      type="button"
      onClick={() => void dialogs.confirm({ title: "Go on?", action: "Go on", danger })}
    >
      Ask
    </button>
  );
}

test("WLK-10: a confirmation starts on its main button, and on Cancel when the answer destroys", async () => {
  const view = render(
    <DialogsProvider>
      <Asker danger={false} />
    </DialogsProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Ask" }));
  await waitFor(() =>
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Go on" })),
  );
  view.unmount();
  render(
    <DialogsProvider>
      <Asker danger />
    </DialogsProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Ask" }));
  await waitFor(() =>
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Cancel" })),
  );
});

const sheets = {
  "a side sheet": SideSheet,
  "a dialog": Dialog,
};

test.each(Object.entries(sheets))(
  "Escape pressed as a question opens over %s closes the question, and only it",
  async (_, Panel) => {
    const closed = vi.fn();
    const answers: boolean[] = [];
    function Ask() {
      const dialogs = useDialogs();
      return (
        <button
          type="button"
          onClick={async () => answers.push(await dialogs.confirm({ title: "Delete it?" }))}
        >
          Delete
        </button>
      );
    }
    render(
      <DialogsProvider>
        <Panel open onClose={closed} title="An end user">
          <input aria-label="Name" />
          <Ask />
        </Panel>
      </DialogsProvider>,
    );
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText("Name")));
    const ask = screen.getByRole("button", { name: "Delete" });
    ask.focus();
    fireEvent.click(ask);
    // The question is drawn, and the focus has not moved into it yet: the panel hears the key.
    expect(screen.getByText("Delete it?")).toBeTruthy();
    expect(document.activeElement).toBe(ask);
    fireEvent.keyDown(ask, { key: "Escape" });
    await waitFor(() => expect(answers).toEqual([false]));
    expect(closed).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByText("Delete it?")).toBeNull());
    // With the question gone the next press closes the panel, once.
    fireEvent.keyDown(ask, { key: "Escape" });
    expect(closed).toHaveBeenCalledTimes(1);
  },
);

test("WLK-10: a side sheet that asks for something to type opens in the first field, not on Close", async () => {
  render(
    <SideSheet open onClose={() => undefined} title="Change source">
      <input aria-label="Host" />
      <input aria-label="Port" />
    </SideSheet>,
  );
  await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText("Host")));
});

test("WLK-17i: closing a question puts the focus back where it was, even when the button that asked is gone", async () => {
  function Page() {
    const dialogs = useDialogs();
    const [gone, setGone] = useState(false);
    return (
      <section aria-label="Draft">
        {gone ? (
          <p>Discarded.</p>
        ) : (
          <button
            type="button"
            onClick={async () => {
              if (await dialogs.confirm({ title: "Discard it?", action: "Discard" })) setGone(true);
            }}
          >
            Discard
          </button>
        )}
      </section>
    );
  }
  render(
    <DialogsProvider>
      <Page />
    </DialogsProvider>,
  );
  const opener = screen.getByRole("button", { name: "Discard" });
  opener.focus();
  fireEvent.click(opener);
  await screen.findByRole("dialog");
  // The question has two Discard buttons for a moment: the dialog's is the last.
  const all = screen.getAllByRole("button", { name: "Discard" });
  fireEvent.click(all[all.length - 1] as HTMLElement);
  await screen.findByText("Discarded.");
  await waitFor(() =>
    expect(document.activeElement).toBe(document.querySelector("section[aria-label=Draft]")),
  );
});

test("WLK-17i: a question that is canceled returns the focus to the button that asked", async () => {
  function Page() {
    const dialogs = useDialogs();
    return (
      <button type="button" onClick={() => void dialogs.confirm({ title: "Sure?", action: "Go" })}>
        Ask
      </button>
    );
  }
  render(
    <DialogsProvider>
      <Page />
    </DialogsProvider>,
  );
  const opener = screen.getByRole("button", { name: "Ask" });
  opener.focus();
  fireEvent.click(opener);
  fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(document.activeElement).toBe(opener));
});

test("Tab in a side sheet goes from its last control to its first, and Shift+Tab back, never to the page", async () => {
  render(
    <>
      <button type="button">Behind</button>
      <SideSheet
        open
        onClose={() => undefined}
        title="Create group"
        footer={<button type="button">Create</button>}
      >
        <input aria-label="Name" />
      </SideSheet>
    </>,
  );
  const name = await screen.findByLabelText("Name");
  const create = screen.getByRole("button", { name: "Create" });
  const close = screen.getByRole("button", { name: "Close" });
  create.focus();
  const forward = fireEvent.keyDown(create, { key: "Tab" });
  expect(forward).toBe(false);
  expect(document.activeElement).toBe(close);
  close.focus();
  expect(fireEvent.keyDown(close, { key: "Tab", shiftKey: true })).toBe(false);
  expect(document.activeElement).toBe(create);
  name.focus();
  expect(fireEvent.keyDown(name, { key: "Tab" })).toBe(true);
});

test("the side sheet's last stop is the browser's: a hidden input or an unchecked radio after the last control does not hide it (r-screens 3)", async () => {
  render(
    <SideSheet
      open
      onClose={() => undefined}
      title="Create group"
      footer={
        <>
          <button type="button">Create</button>
          <input type="hidden" name="kept" value="1" />
          <input type="radio" name="kind" aria-label="First kind" defaultChecked />
          <input type="radio" name="kind" aria-label="Second kind" />
        </>
      }
    >
      <input aria-label="Name" />
    </SideSheet>,
  );
  const close = await screen.findByRole("button", { name: "Close" });
  // The browser's last stop is the checked radio: the second is skipped, the hidden input is not one.
  const last = screen.getByLabelText("First kind");
  last.focus();
  expect(fireEvent.keyDown(last, { key: "Tab" })).toBe(false);
  expect(document.activeElement).toBe(close);
});

test("focus that Tab lets slip onto a focus guard goes back into the side sheet (r-screens 3)", async () => {
  render(
    <SideSheet open onClose={() => undefined} title="Create group">
      <input aria-label="Name" />
    </SideSheet>,
  );
  const close = await screen.findByRole("button", { name: "Close" });
  const name = screen.getByLabelText("Name");
  name.focus();
  fireEvent.keyDown(name, { key: "Tab" });
  const guard = document.createElement("span");
  guard.tabIndex = 0;
  guard.setAttribute("data-base-ui-focus-guard", "");
  document.body.append(guard);
  guard.focus();
  expect(document.activeElement).toBe(close);
  guard.remove();
});

test("a question answered by opening another dialog leaves the focus in that one, and does not take it back to the page", async () => {
  function Page() {
    const dialogs = useDialogs();
    const [result, setResult] = useState(false);
    return (
      <>
        <button
          type="button"
          onClick={async () => {
            if (await dialogs.confirm({ title: "Make it?", action: "Make it" })) setResult(true);
          }}
        >
          Make
        </button>
        <Dialog open={result} onClose={() => setResult(false)} title="Result">
          <button type="button" data-autofocus="">
            Done
          </button>
        </Dialog>
      </>
    );
  }
  render(
    <DialogsProvider>
      <Page />
    </DialogsProvider>,
  );
  const trigger = screen.getByRole("button", { name: "Make" });
  trigger.focus();
  fireEvent.click(trigger);
  const buttons = await screen.findAllByRole("button", { name: "Make it" });
  fireEvent.click(buttons[buttons.length - 1] as HTMLElement);
  const done = await screen.findByRole("button", { name: "Done" });
  await waitFor(() => expect(document.activeElement).toBe(done));
  await new Promise((wait) => setTimeout(wait, 700));
  expect(document.activeElement).toBe(done);
});

test("the focus a closing dialog hands back is not taken from another dialog that has opened (the reset link's result)", () => {
  // In a browser the question leaves by a transition, and its answer's dialog is open before the
  // hand-back runs; a test has no transition, so the hand-back is asked for at that moment.
  const page = document.createElement("button");
  document.body.append(page);
  page.focus();
  const { result } = renderHook(() => useReturnFocus(true));
  const second = document.createElement("div");
  second.setAttribute("role", "dialog");
  const done = document.createElement("button");
  second.append(done);
  document.body.append(second);
  done.focus();
  expect(result.current()).toBe(false);
  second.setAttribute("data-ending-style", "");
  expect(result.current()).toBe(page);
  second.remove();
  page.remove();
});
