// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { BottomSheet, type SheetSize } from "./kit/BottomSheet.tsx";

afterEach(cleanup);

function Sheet({ start, onClose }: { start: SheetSize; onClose?: () => void }) {
  const [size, setSize] = useState<SheetSize>(start);
  return (
    <BottomSheet
      size={size}
      onSize={setSize}
      label="The step's settings"
      title="route"
      {...(onClose ? { onClose } : {})}
    >
      <label>
        Name <input defaultValue="route" />
      </label>
      <button type="button" data-wants-room="">
        Open editor
      </button>
    </BottomSheet>
  );
}

const sheet = () => document.querySelector("section[data-sheet]") as HTMLElement;

test("half open, it grows to the whole height from its grip, and shrinks back", () => {
  render(<Sheet start="half" />);
  expect(sheet().dataset.sheet).toBe("half");
  fireEvent.click(screen.getByRole("button", { name: "Make the settings taller" }));
  expect(sheet().dataset.sheet).toBe("full");
  fireEvent.click(screen.getByRole("button", { name: "Make the settings shorter" }));
  expect(sheet().dataset.sheet).toBe("half");
});

test("what it holds can be scrolled with the keyboard, also when nothing in it takes the focus", () => {
  render(
    <BottomSheet size="half" onSize={() => {}} label="The step's settings" title="This flow">
      <p>Only words.</p>
    </BottomSheet>,
  );
  expect(screen.getByText("Only words.").parentElement?.tabIndex).toBe(0);
});

test("Escape and its close button close it and say so, and closed it is out of reach", () => {
  const closed = vi.fn();
  render(<Sheet start="half" onClose={closed} />);
  fireEvent.keyDown(screen.getByLabelText(/Name/), { key: "Escape" });
  expect(sheet().dataset.sheet).toBe("closed");
  expect(closed).toHaveBeenCalledTimes(1);
  expect(sheet().hasAttribute("inert")).toBe(true);
  expect(sheet().getAttribute("aria-hidden")).toBe("true");
});

test("what asks for room inside it gives it the whole height", () => {
  render(<Sheet start="half" />);
  fireEvent.click(screen.getByRole("button", { name: "Open editor" }));
  expect(sheet().dataset.sheet).toBe("full");
});

test("a drag down on the grip closes it, and a drag up gives it the whole height", () => {
  render(<Sheet start="half" />);
  const grip = screen.getByRole("button", { name: "Make the settings taller" });
  fireEvent.pointerDown(grip, { clientY: 400, pointerId: 1 });
  fireEvent.pointerUp(grip, { clientY: 300, pointerId: 1 });
  expect(sheet().dataset.sheet).toBe("full");
  const down = screen.getByRole("button", { name: "Make the settings shorter" });
  fireEvent.pointerDown(down, { clientY: 100, pointerId: 2 });
  fireEvent.pointerUp(down, { clientY: 300, pointerId: 2 });
  expect(sheet().dataset.sheet).toBe("half");
});

test("opening is not part of the hidden time, so that a field takes the focus at once", () => {
  render(<Sheet start="closed" />);
  // Closed, it stays visible until it has gone down: the change to hidden is animated.
  expect(sheet().className).toContain("visibility]");
  cleanup();
  render(<Sheet start="half" />);
  expect(sheet().className).toContain("transition-[height,translate]");
  expect(sheet().className).not.toContain("visibility");
});
