// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { Dialog } from "./Dialog.tsx";
import { filterTerm } from "./Grid.tsx";
import {
  SUGGEST_LIMIT,
  SuggestField,
  SuggestInput,
  type Suggestions,
  type SuggestWords,
} from "./SuggestInput.tsx";

afterEach(cleanup);

function Field({
  load,
  list = false,
  seen,
}: {
  load: (search: string) => Promise<Suggestions>;
  list?: boolean;
  seen?: (text: string) => void;
}) {
  const [value, setValue] = useState("");
  return (
    <SuggestInput
      id="v"
      label="Value"
      value={value}
      load={load}
      list={list}
      onChange={(text) => {
        seen?.(text);
        setValue(text);
      }}
    />
  );
}

const clinics: Suggestions = {
  values: [
    { value: "riverside", label: "Riverside", count: 25 },
    { value: "hilltop", label: "Hilltop", count: 1 },
  ],
  more: false,
};
const options = () => screen.queryAllByRole("option").map((one) => one.textContent);
const status = () =>
  (document.querySelector("[role=status]")?.textContent ?? "").replace(/\u2060/g, "");
const type = (text: string) =>
  fireEvent.change(screen.getByLabelText("Value"), { target: { value: text } });

test("lists the values with nothing typed, each in its words with its key and count", async () => {
  const load = vi.fn(async () => clinics);
  render(<Field load={load} />);
  await waitFor(() => expect(options()).toHaveLength(2));
  expect(load).toHaveBeenCalledWith("");
  const first = screen.getAllByRole("option")[0] as HTMLElement;
  expect(within(first).getByText("Riverside")).toBeTruthy();
  expect(within(first).getByText("riverside")).toBeTruthy();
  expect(within(first).getByText("25 rows")).toBeTruthy();
  expect(within(screen.getAllByRole("option")[1] as HTMLElement).getByText("1 row")).toBeTruthy();
});

test("narrows a whole list as it is typed, without asking again, and keeps what matches nothing", async () => {
  const load = vi.fn(async () => clinics);
  const seen = vi.fn();
  render(<Field load={load} seen={seen} />);
  await waitFor(() => expect(options()).toHaveLength(2));
  type("hill");
  await waitFor(() => expect(options()).toHaveLength(1));
  expect(load).toHaveBeenCalledTimes(1);
  type("nowhere");
  await waitFor(() => expect(status()).toBe("No value has “nowhere”. It is kept as typed."));
  expect(seen).toHaveBeenLastCalledWith("nowhere");
});

test("says there are more than it shows, and asks the server for what is typed", async () => {
  const many = Array.from({ length: SUGGEST_LIMIT }, (_, at) => ({
    value: `Pet ${at}`,
    count: 1,
  }));
  const load = vi.fn(async (search: string) =>
    search === ""
      ? { values: many, more: true }
      : { values: [{ value: "Pet 777", count: 3 }], more: false },
  );
  render(<Field load={load} />);
  await waitFor(() => expect(options()).toHaveLength(SUGGEST_LIMIT));
  expect(status()).toBe("Showing the first 50 values. Type to find others.");
  type("777");
  await waitFor(() => expect(options()).toEqual(["Pet 7773 rows"]));
  expect(load).toHaveBeenLastCalledWith("777");
});

test("takes a value by keyboard, and in a list puts it after the last comma", async () => {
  const seen = vi.fn();
  render(<Field load={async () => clinics} list seen={seen} />);
  await waitFor(() => expect(options()).toHaveLength(2));
  const input = screen.getByLabelText("Value");
  type("riverside, hil");
  await waitFor(() => expect(options()).toHaveLength(1));
  fireEvent.keyDown(input, { key: "ArrowDown" });
  fireEvent.keyDown(input, { key: "Enter" });
  await waitFor(() => expect(seen).toHaveBeenLastCalledWith("riverside, hilltop"));
  // A click takes one too: alone, it is the whole value.
  cleanup();
  render(<Field load={async () => clinics} seen={seen} />);
  await waitFor(() => expect(options()).toHaveLength(2));
  fireEvent.click(screen.getAllByRole("option")[0] as HTMLElement);
  await waitFor(() => expect(seen).toHaveBeenLastCalledWith("riverside"));
  expect((screen.getByLabelText("Value") as HTMLInputElement).value).toBe("riverside");
});

test("says when the values are read, could not be, or there are none", async () => {
  let fail: (error: Error) => void = () => undefined;
  const { unmount } = render(
    <Field
      load={() =>
        new Promise((_, reject) => {
          fail = reject;
        })
      }
    />,
  );
  expect(status()).toBe("Reading the values…");
  fail(new Error("no"));
  await waitFor(() => expect(status()).toBe("The values could not be read. Type a value."));
  unmount();
  render(<Field load={async () => ({ values: [], more: false })} />);
  await waitFor(() => expect(status()).toBe("This column has no values yet. Type one."));
});

function FilterBox({
  load,
  seen,
  start = "",
}: {
  load: (search: string) => Promise<Suggestions>;
  seen?: (text: string) => void;
  start?: string;
}) {
  const [value, setValue] = useState(start);
  return (
    <SuggestInput
      id="f"
      label="Filter by clinic"
      value={value}
      load={load}
      split={filterTerm}
      popup
      compact="h-6"
      onChange={(text) => {
        seen?.(text);
        setValue(text);
      }}
    />
  );
}

test("as a popup, reads nothing until it is opened, then lists the values with nothing typed", async () => {
  const load = vi.fn(async () => clinics);
  render(<FilterBox load={load} />);
  const input = screen.getByLabelText("Filter by clinic");
  expect(load).not.toHaveBeenCalled();
  expect(options()).toEqual([]);
  // Down opens it, by keyboard alone.
  fireEvent.keyDown(input, { key: "ArrowDown" });
  await waitFor(() => expect(options()).toHaveLength(2));
  expect(load).toHaveBeenCalledWith("");
});

test("as a popup, keeps what comes before the value typed: a `|` list, and a leading !", async () => {
  const seen = vi.fn();
  render(<FilterBox load={async () => clinics} seen={seen} start="hilltop | !riv" />);
  const input = screen.getByLabelText("Filter by clinic");
  fireEvent.keyDown(input, { key: "ArrowDown" });
  await waitFor(() => expect(options()).toHaveLength(1));
  fireEvent.keyDown(input, { key: "ArrowDown" });
  fireEvent.keyDown(input, { key: "Enter" });
  await waitFor(() => expect(seen).toHaveBeenLastCalledWith("hilltop | !riverside"));
});

test("finds the value being typed in a filter box's text", () => {
  expect(filterTerm("riv")).toEqual({ head: "", term: "riv" });
  expect(filterTerm("!riv")).toEqual({ head: "!", term: "riv" });
  expect(filterTerm("!~ riv")).toEqual({ head: "!~ ", term: "riv" });
  expect(filterTerm("not riv")).toEqual({ head: "not ", term: "riv" });
  expect(filterTerm("a | b")).toEqual({ head: "a | ", term: "b" });
  expect(filterTerm("a | !b")).toEqual({ head: "a | !", term: "b" });
  // A word that starts with "not" is a value, not a negation.
  expect(filterTerm("notes")).toEqual({ head: "", term: "notes" });
});

const people: SuggestWords = {
  unit: ["person", "people"],
  empty: "No one has an attribute yet. Type a name.",
  noMatch: (term) => `No one has “${term}” yet. It is kept as typed.`,
};

test("as a field, says its own words for what it lists, under a label with its hint (#297)", async () => {
  function Named({ load }: { load: (search: string) => Promise<Suggestions> }) {
    const [value, setValue] = useState("");
    return (
      <SuggestField
        id="a"
        label="Attribute"
        hint="A name people carry."
        value={value}
        load={load}
        words={people}
        onChange={setValue}
      />
    );
  }
  render(
    <Named
      load={async () => ({
        values: [
          { value: "client_id", count: 3 },
          { value: "region", count: 1 },
        ],
        more: false,
      })}
    />,
  );
  await waitFor(() => expect(options()).toEqual(["client_id3 people", "region1 person"]));
  const box = screen.getByLabelText("Attribute");
  expect(screen.getByText("A name people carry.")).toBeTruthy();
  fireEvent.change(box, { target: { value: "team" } });
  await waitFor(() => expect(status()).toBe("No one has “team” yet. It is kept as typed."));
  cleanup();
  render(<Named load={async () => ({ values: [], more: false })} />);
  await waitFor(() => expect(status()).toBe("No one has an attribute yet. Type a name."));
});

test("as a popup in a dialog, the first Escape closes the list even when it shows only its status (#297)", async () => {
  const closed = vi.fn();
  function InDialog() {
    const [value, setValue] = useState("");
    return (
      <Dialog open onClose={closed} title="Attributes">
        <SuggestInput
          id="n"
          label="Name"
          value={value}
          load={async () => clinics}
          popup
          onChange={setValue}
        />
      </Dialog>
    );
  }
  render(<InDialog />);
  const input = screen.getByLabelText("Name");
  fireEvent.keyDown(input, { key: "ArrowDown" });
  await waitFor(() => expect(options()).toHaveLength(2));
  fireEvent.change(input, { target: { value: "nowhere" } });
  await waitFor(() => expect(status()).toBe("No value has “nowhere”. It is kept as typed."));
  fireEvent.keyDown(input, { key: "Escape" });
  await waitFor(() => expect(status()).toBe(""));
  expect(closed).not.toHaveBeenCalled();
});
