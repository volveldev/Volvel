// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { Button } from "./Button.tsx";
import { Dialog } from "./Dialog.tsx";
import { SideSheet } from "./SideSheet.tsx";
import { ToastProvider, type Toasts, useToast } from "./Toast.tsx";

afterEach(cleanup);

function Grab({ into }: { into: { toasts?: Toasts } }) {
  into.toasts = useToast();
  return null;
}
const mount = (navigate?: (href: string) => void) => {
  const into: { toasts?: Toasts } = {};
  render(
    <ToastProvider {...(navigate ? { navigate } : {})}>
      <Grab into={into} />
    </ToastProvider>,
  );
  return into.toasts as Toasts;
};

test("a toast names what was done, and links to the result through the app's router", () => {
  const navigate = vi.fn();
  const toasts = mount(navigate);
  act(() => {
    toasts.success("orders/sync is version 4.", {
      title: "Deployed",
      link: { label: "Open orders/sync", href: "/t/1/flows/orders/sync" },
    });
  });
  expect(screen.getByText("Deployed")).toBeTruthy();
  fireEvent.click(screen.getByRole("link", { name: "Open orders/sync" }));
  expect(navigate).toHaveBeenCalledWith("/t/1/flows/orders/sync");
  expect(screen.queryByText("Deployed")).toBeNull();
});

test("three are on screen at once; the next waits its turn", () => {
  const toasts = mount();
  act(() => {
    for (const n of [1, 2, 3, 4]) toasts.info(`Message ${n}`);
  });
  expect(screen.queryByText("Message 4")).toBeNull();
  fireEvent.click(screen.getAllByRole("button", { name: "Dismiss" })[0] as HTMLElement);
  expect(screen.getByText("Message 4")).toBeTruthy();
});

test("Esc dismisses the message that has focus", () => {
  const toasts = mount();
  act(() => {
    toasts.danger("It could not be saved.");
  });
  const dismiss = screen.getByRole("button", { name: "Dismiss" });
  dismiss.focus();
  fireEvent.keyDown(dismiss, { key: "Escape" });
  expect(screen.queryByText("It could not be saved.")).toBeNull();
});

test("a loading button keeps its label, says it is busy, and cannot be pressed again", () => {
  const press = vi.fn();
  render(
    <Button loading onClick={press}>
      Save draft
    </Button>,
  );
  const button = screen.getByRole("button", { name: "Save draft" });
  expect(button.getAttribute("aria-busy")).toBe("true");
  expect(button.getAttribute("aria-disabled")).toBe("true");
  // It is not disabled, so the focus a person had on it stays (NARROW-3).
  button.focus();
  expect(document.activeElement).toBe(button);
  fireEvent.click(button);
  expect(press).not.toHaveBeenCalled();
});

test("WLK-12f: the messages' right edge keeps clear of a panel that says how much room it takes", () => {
  mount();
  const holder = document.querySelector<HTMLElement>(".layer-toast");
  expect(holder?.style.right).toBe("calc(1rem + var(--vx-toast-inset, 0px))");
});

test("messages stay above the foot of an open sheet, and come down when it is gone", async () => {
  const height = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(61);
  const lift = () => document.documentElement.style.getPropertyValue("--vx-toast-lift");
  const sheet = (open: boolean) => (
    <SideSheet open={open} onClose={() => {}} title="A schedule" footer={<Button>Fire now</Button>}>
      It fires each hour.
    </SideSheet>
  );
  const { rerender } = render(<ToastProvider>{sheet(true)}</ToastProvider>);
  await waitFor(() => expect(lift()).toBe("61px"));
  expect(document.querySelector<HTMLElement>(".layer-toast")?.style.bottom).toBe(
    "calc(1rem + var(--vx-toast-lift, 0px))",
  );
  rerender(<ToastProvider>{sheet(false)}</ToastProvider>);
  await waitFor(() => expect(lift()).toBe(""));
  height.mockRestore();
});

test("a sheet that goes leaves the messages above the foot of the one that stays", async () => {
  const height = vi
    .spyOn(HTMLElement.prototype, "offsetHeight", "get")
    .mockImplementation(function (this: HTMLElement) {
      return this.textContent === "Fire now" ? 61 : 97;
    });
  const lift = () => document.documentElement.style.getPropertyValue("--vx-toast-lift");
  const both = (first: boolean, second: boolean) => (
    <ToastProvider>
      <SideSheet open={first} onClose={() => {}} title="One" footer={<Button>Fire now</Button>}>
        One
      </SideSheet>
      <SideSheet open={second} onClose={() => {}} title="Two" footer={<Button>Rename</Button>}>
        Two
      </SideSheet>
    </ToastProvider>
  );
  const { rerender } = render(both(true, false));
  await waitFor(() => expect(lift()).toBe("61px"));
  rerender(both(true, true));
  await waitFor(() => expect(lift()).toBe("97px"));
  // The older one goes: the newer one's height stays.
  rerender(both(false, true));
  await waitFor(() => expect(screen.queryByText("Fire now")).toBeNull());
  expect(lift()).toBe("97px");
  // The newer one goes while the older one is open: the older one's height is back.
  rerender(both(true, true));
  await waitFor(() => expect(lift()).toBe("61px"));
  rerender(both(true, false));
  await waitFor(() => expect(screen.queryByText("Rename")).toBeNull());
  expect(lift()).toBe("61px");
  rerender(both(false, false));
  await waitFor(() => expect(lift()).toBe(""));
  height.mockRestore();
});

const over = {
  nothing: () => null,
  "a side sheet": (open: boolean) => (
    <SideSheet open={open} onClose={() => {}} title="A schedule">
      It fires each hour.
    </SideSheet>
  ),
  "a dialog": (open: boolean) => (
    <Dialog open={open} onClose={() => {}} title="Pause it?">
      It stops until you resume it.
    </Dialog>
  ),
};

/** The live regions that hold this text and would read it out, from the inside out. */
function readBy(text: string) {
  const regions: string[] = [];
  let hidden = false;
  for (let at: Element | null = screen.getByText(text); at; at = at.parentElement) {
    if (at.getAttribute("aria-hidden") === "true" || at.hasAttribute("inert")) hidden = true;
    const live =
      at.getAttribute("aria-live") ?? (at.getAttribute("role") === "alert" ? "assertive" : "off");
    if (live !== "off") regions.push(live);
  }
  return hidden ? "hidden" : regions;
}

test.each(Object.entries(over))(
  "with %s open, a screen reader is given each message once",
  async (name, layer) => {
    const into: { toasts?: Toasts } = {};
    const page = (open: boolean) => (
      <ToastProvider>
        <Grab into={into} />
        {layer(open)}
      </ToastProvider>
    );
    const { rerender } = render(page(false));
    // One is there before it opens, and the others come while it is open.
    act(() => into.toasts?.danger("It failed before."));
    rerender(page(true));
    if (name !== "nothing") await screen.findByRole("dialog");
    act(() => into.toasts?.danger("It failed after."));
    act(() => into.toasts?.success("It is saved."));
    await waitFor(() => expect(readBy("It failed before.")).toEqual(["assertive"]));
    expect(readBy("It failed after.")).toEqual(["assertive"]);
    expect(readBy("It is saved.")).toEqual(["polite"]);
    expect(screen.getAllByRole("alert").map((one) => one.textContent)).toEqual([
      "It failed before.",
      "It failed after.",
    ]);
  },
);
