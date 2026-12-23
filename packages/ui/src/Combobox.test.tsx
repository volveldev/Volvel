// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, test } from "vitest";
import { ComboboxField, MultiSelectField } from "./Combobox.tsx";

afterEach(cleanup);

const zones = [
  { value: "UTC", label: "UTC" },
  { value: "Europe/Berlin", label: "Europe/Berlin" },
  { value: "Europe/Paris", label: "Europe/Paris" },
];

const box = () => screen.getByRole("combobox") as HTMLInputElement;
const rows = () => screen.queryAllByRole("option").map((one) => one.textContent);
const closed = () => waitFor(() => expect(rows()).toEqual([]));
/** Opens the list as a person does with a press or the keyboard. */
const show = () => {
  fireEvent.click(box());
  fireEvent.keyDown(box(), { key: "ArrowDown" });
};
const held = () => screen.getByTestId("held").textContent;

/** A field whose empty value falls back to `fallback`, as Zone does to UTC. */
function Zone({ start, fallback }: { start?: string; fallback?: string }) {
  const [value, setValue] = useState<string | undefined>(start);
  return (
    <>
      <ComboboxField
        label="Zone"
        options={zones}
        value={value}
        onChange={(next) => setValue(next ?? fallback)}
      />
      <output data-testid="held">{value ?? "nothing"}</output>
      <button type="button">Next</button>
    </>
  );
}

test("Escape with the list closed keeps the choice, and reaches the dialog around the field", () => {
  let outer = 0;
  render(
    // biome-ignore lint/a11y/noStaticElementInteractions: counts the Escape that reaches a dialog
    <div
      onKeyDown={(event) => {
        if (event.key === "Escape") outer += 1;
      }}
    >
      <Zone start="Europe/Berlin" fallback="UTC" />
    </div>,
  );
  fireEvent.keyDown(box(), { key: "Escape" });
  expect(held()).toBe("Europe/Berlin");
  expect(box().value).toBe("Europe/Berlin");
  expect(outer).toBe(1);
});

test("Escape closes an open list, and a second Escape keeps the choice", async () => {
  render(<Zone start="Europe/Berlin" fallback="UTC" />);
  show();
  expect(rows()).toHaveLength(3);
  fireEvent.keyDown(box(), { key: "Escape" });
  await closed();
  fireEvent.keyDown(box(), { key: "Escape" });
  expect(held()).toBe("Europe/Berlin");
  expect(box().value).toBe("Europe/Berlin");
});

test("Escape with the list of a many-choice field closed keeps every choice", () => {
  let chosen: string[] = ["UTC", "Europe/Paris"];
  render(
    <MultiSelectField
      label="Zones"
      options={zones}
      value={chosen}
      onChange={(next) => {
        chosen = next;
      }}
    />,
  );
  fireEvent.keyDown(box(), { key: "Escape" });
  expect(chosen).toEqual(["UTC", "Europe/Paris"]);
});

test("Clear shows what the value becomes: the default, or nothing", () => {
  const { unmount } = render(<Zone start="UTC" fallback="UTC" />);
  fireEvent.click(screen.getByRole("button", { name: "Clear" }));
  expect(held()).toBe("UTC");
  expect(box().value).toBe("UTC");
  unmount();
  render(<Zone start="Europe/Paris" />);
  fireEvent.click(screen.getByRole("button", { name: "Clear" }));
  expect(held()).toBe("nothing");
  expect(box().value).toBe("");
});

test("a box erased to type another name stays empty while one types, then shows the value", async () => {
  render(<Zone start="Europe/Berlin" fallback="UTC" />);
  act(() => box().focus());
  show();
  fireEvent.change(box(), { target: { value: "" } });
  expect(box().value).toBe("");
  act(() => screen.getByText("Next").focus());
  await waitFor(() => expect(box().value).toBe(held()));
});

test("typed text that chooses nothing does not stay in the box when one leaves it", async () => {
  render(<Zone />);
  act(() => box().focus());
  fireEvent.change(box(), { target: { value: "Europe" } });
  expect(box().value).toBe("Europe");
  act(() => screen.getByText("Next").focus());
  await waitFor(() => expect(box().value).toBe(""));
  expect(held()).toBe("nothing");
});

test("a list the caller searches shows every option when it is opened again after a pick", async () => {
  function Searched() {
    const [value, setValue] = useState<string | undefined>();
    const [typed, setTyped] = useState("");
    return (
      <ComboboxField
        label="Zone"
        options={zones.filter((one) => one.label.includes(typed))}
        value={value}
        onChange={setValue}
        onSearch={setTyped}
      />
    );
  }
  render(<Searched />);
  show();
  fireEvent.change(box(), { target: { value: "Par" } });
  expect(rows()).toEqual(["Europe/Paris"]);
  fireEvent.click(screen.getByRole("option", { name: "Europe/Paris" }));
  await closed();
  expect(box().value).toBe("Europe/Paris");
  show();
  await waitFor(() => expect(rows()).toEqual(["UTC", "Europe/Berlin", "Europe/Paris"]));
  expect(screen.getByRole("option", { selected: true }).textContent).toBe("Europe/Paris");
});

/** A list the server reads: its first page holds two, and the rest is found by a search. */
function Paged({ start, onPick }: { start?: string; onPick?: (value?: string) => void }) {
  const [value, setValue] = useState<string | undefined>(start);
  const [typed, setTyped] = useState("");
  return (
    <ComboboxField
      label="Zone"
      options={zones.filter((one) => one.label.includes(typed)).slice(0, 2)}
      value={value}
      onChange={(next) => {
        onPick?.(next);
        setValue(next);
      }}
      onSearch={setTyped}
    />
  );
}

test("a chosen option past the first page is still in the list, marked, when it is opened again", async () => {
  const picked: (string | undefined)[] = [];
  render(<Paged onPick={(value) => picked.push(value)} />);
  show();
  fireEvent.change(box(), { target: { value: "Paris" } });
  fireEvent.click(screen.getByRole("option", { name: "Europe/Paris" }));
  await closed();
  show();
  await waitFor(() => expect(rows()).toEqual(["Europe/Paris", "UTC", "Europe/Berlin"]));
  expect(screen.getByRole("option", { selected: true }).textContent).toBe("Europe/Paris");
  // Picked again, it is no change: a caller that looks its name up in its own page keeps the name.
  fireEvent.click(screen.getByRole("option", { name: "Europe/Paris" }));
  await closed();
  expect(picked).toEqual(["Europe/Paris"]);
  expect(box().value).toBe("Europe/Paris");
});

test("Clear while one searches empties the box and ends the search, so the open list is whole", async () => {
  render(<Paged start="UTC" />);
  show();
  fireEvent.change(box(), { target: { value: "Paris" } });
  expect(rows()).toEqual(["Europe/Paris"]);
  // The open list hides what is around it from a screen reader, not from a press.
  fireEvent.click(screen.getByLabelText("Clear"));
  expect(box().value).toBe("");
  await waitFor(() => expect(rows()).toEqual(["UTC", "Europe/Berlin"]));
});
