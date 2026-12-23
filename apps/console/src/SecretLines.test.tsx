// @vitest-environment happy-dom
import { cleanup, createEvent, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { CreateDialog } from "./ListScreen.tsx";
import { show } from "./testing.tsx";

afterEach(cleanup);

const KEY = "-----BEGIN TEST-----\nline one\nline two\n-----END TEST-----\n";

/** The form a secret is made in; what it sends is in `submit`. */
function form() {
  const submit = vi.fn(async (_values: Record<string, string>) => ({}));
  show(
    <CreateDialog
      open
      onClose={() => {}}
      onCreated={() => {}}
      config={{
        action: "New secret",
        fields: [{ name: "value", label: "Value", type: "secret" }],
        submit,
      }}
    />,
  );
  const box = () => screen.getByLabelText("Value") as HTMLInputElement;
  /** Pastes as a browser does: what the page does not take itself goes in as one line. */
  const paste = (text: string) => {
    const event = createEvent.paste(box(), { clipboardData: { getData: () => text } });
    fireEvent(box(), event);
    if (!event.defaultPrevented)
      fireEvent.change(box(), {
        target: { value: box().value + text.replace(/[\r\n]+$/, "").replace(/\r?\n/g, " ") },
      });
  };
  const sent = async () => {
    fireEvent.submit(box().form as HTMLFormElement);
    await waitFor(() => expect(submit).toHaveBeenCalled());
    return submit.mock.calls[0]?.[0].value;
  };
  return { box, paste, sent };
}

test("#1053: a value of several lines is sent as it was pasted, and the page shows only their count", async () => {
  const { box, paste, sent } = form();
  paste(KEY);
  expect(box().value).toBe("4 lines, not shown");
  expect(screen.getByText(/^4 lines pasted/)).toBeTruthy();
  expect(document.documentElement.outerHTML).not.toContain("line one");
  expect(await sent()).toBe(KEY);
});

test("#1053: Windows line ends become plain ones", async () => {
  const { paste, sent } = form();
  paste(KEY.replaceAll("\n", "\r\n"));
  expect(await sent()).toBe(KEY);
});

test("#1053: one line copied with its line break is that one line, in a password box", async () => {
  const { box, paste, sent } = form();
  paste("sk_test_1\r\n");
  expect(box().type).toBe("password");
  expect(await sent()).toBe("sk_test_1");
});

test("#1053: what is pasted joins what was typed, at the cursor", async () => {
  const { box, paste, sent } = form();
  fireEvent.change(box(), { target: { value: "ab" } });
  box().setSelectionRange(1, 1);
  paste("1\n2");
  expect(await sent()).toBe("a1\n2b");
});

test("#1053: another paste replaces the lines, and Remove or Backspace empties the box", () => {
  const { box, paste } = form();
  paste(KEY);
  paste("one\ntwo");
  expect(box().value).toBe("2 lines, not shown");
  paste("just one");
  expect(box().value).toBe("just one");
  fireEvent.change(box(), { target: { value: "" } });
  paste(KEY);
  fireEvent.click(screen.getByRole("button", { name: "Remove the pasted value" }));
  expect(box().value).toBe("");
  expect(box().type).toBe("password");
  expect(document.activeElement).toBe(box());
  paste(KEY);
  fireEvent.keyDown(box(), { key: "Backspace" });
  expect(box().value).toBe("");
});

test("lines from the clipboard of a phone's keyboard, which gives no paste, are kept too", async () => {
  const { box, sent } = form();
  /** As Chrome gives such text: a break is still in `data`, and a space in what it puts in the box. */
  const keyboard = (text: string) => {
    const event = new InputEvent("beforeinput", {
      ...{ bubbles: true, cancelable: true, inputType: "insertText", data: text },
    });
    fireEvent(box(), event);
    if (!event.defaultPrevented)
      fireEvent.change(box(), {
        target: { value: box().value + text.replace(/[\r\n]+$/, "").replace(/\r?\n/g, " ") },
      });
  };
  keyboard("a");
  keyboard("b\n");
  expect(box().value).toBe("ab");
  expect(box().type).toBe("password");
  fireEvent.change(box(), { target: { value: "" } });
  keyboard(KEY);
  expect(box().value).toBe("4 lines, not shown");
  expect(document.documentElement.outerHTML).not.toContain("line one");
  // The browser sends this for a read-only box too: a key press or a word replaces nothing.
  for (const typed of ["x", " ", "word", "word\n"]) {
    fireEvent(
      box(),
      new InputEvent("beforeinput", {
        ...{ bubbles: true, cancelable: true, inputType: "insertText", data: typed },
      }),
    );
    expect(box().value).toBe("4 lines, not shown");
  }
  expect(await sent()).toBe(KEY);
});
