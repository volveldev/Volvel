// @vitest-environment happy-dom

// A form does not save half a number or half a date as empty over the value the record has.

import {
  cleanup,
  fireEvent,
  render,
  screen,
  act as settled,
  waitFor,
} from "@testing-library/react";
import type { PageWidget } from "@volvel/manifest";
import { corePack } from "@volvel/widgets-core/views";
import { afterEach, expect, test, vi } from "vitest";
import { PageView } from "./PageView.tsx";
import { type PageDataClient, viewRegistry } from "./types.ts";

afterEach(cleanup);

async function formOf(type: string, value: unknown) {
  const act = vi.fn(async () => ({ client: [] }));
  const columns = [
    { name: "id", type: "uuid", label: "Id" },
    { name: "amount", type, label: "Amount" },
    { name: "notes", type: "text", label: "Notes" },
  ];
  const record = { id: "a", amount: value, notes: "old" };
  const client = {
    read: async () => ({ inputs: { record: { shape: "record", columns, record } } }),
    act,
  } as unknown as PageDataClient;
  const form = {
    id: "form",
    type: "core/form",
    at: { x: 0, y: 0, w: 12, h: 6 },
    data: { record: { source: { record: "this" } } },
    config: {
      mode: "edit",
      fields: [{ column: "amount" }, { column: "notes" }],
      submit: { steps: [] },
    },
  } as unknown as PageWidget;
  render(
    <PageView
      widgets={[form]}
      filters={[]}
      registry={viewRegistry(corePack)}
      filterValues={{}}
      onFilterValues={() => undefined}
      client={client}
      record="a"
    />,
  );
  const amount = (await screen.findByLabelText(/Amount/)) as HTMLInputElement;
  const notes = screen.getByLabelText(/Notes/);
  const save = () => fireEvent.click(screen.getByRole("button", { name: /Save/ }));
  return { act, amount, notes, save };
}

/** Time for a save to be sent, if there is one. */
const sentBy = () => settled(() => new Promise((done) => setTimeout(done, 30)));

/** What a browser gives for "5e" in a number box: no value, and that the input is bad. */
function half(box: HTMLInputElement, bad = true) {
  Object.defineProperty(box, "validity", { configurable: true, value: { badInput: bad } });
  fireEvent.change(box, { target: { value: "" } });
  fireEvent.input(box);
}

test("half a number is said and not saved, and an empty box is saved as empty", async () => {
  const { act, amount, notes, save } = await formOf("number", 5);
  fireEvent.change(notes, { target: { value: "new" } });
  half(amount);
  save();
  await sentBy();
  expect(act.mock.calls).toEqual([]);
  expect(screen.getByText("This is not a number.")).toBeTruthy();
  // Taken out, the box is empty, and that is what the person wants.
  half(amount, false);
  expect(screen.queryByText("This is not a number.")).toBeNull();
  save();
  await waitFor(() => expect(act).toHaveBeenCalledTimes(1));
  expect((act.mock.calls as unknown[][])[0]?.[2]).toMatchObject({
    inputs: { amount: null, notes: "new" },
  });
});

test.each(["date", "timestamp"])("a %s that cannot be read is said and not saved", async (type) => {
  const { act, amount, notes, save } = await formOf(
    type,
    type === "date" ? "2026-01-02" : "2026-01-02T10:00:00.000Z",
  );
  fireEvent.change(notes, { target: { value: "new" } });
  fireEvent.change(amount, { target: { value: "03/04/x" } });
  fireEvent.blur(amount);
  save();
  await sentBy();
  expect(act.mock.calls).toEqual([]);
  expect(screen.getByText(/^This is not a date\./)).toBeTruthy();
});

const LONG = "12345678901234567890.5";

test("a number that would be saved as another one is said and not saved", async () => {
  const { act, amount, save } = await formOf("number", 5);
  fireEvent.change(amount, { target: { value: LONG } });
  save();
  await sentBy();
  expect(act.mock.calls).toEqual([]);
  expect(screen.getByText("This number has too many digits to save as you typed it.")).toBeTruthy();
  // What was typed stays, to be corrected.
  expect(amount.value).toBe(LONG);
  fireEvent.change(amount, { target: { value: "12.5" } });
  expect(screen.queryByText(/too many digits/)).toBeNull();
  save();
  await waitFor(() => expect(act).toHaveBeenCalledTimes(1));
  expect((act.mock.calls as unknown[][])[0]?.[2]).toMatchObject({ inputs: { amount: 12.5 } });
});

test("a long number that the record holds already does not stop a save", async () => {
  const { act, notes, save } = await formOf("number", 12345678901234567000);
  fireEvent.change(notes, { target: { value: "new" } });
  save();
  await waitFor(() => expect(act).toHaveBeenCalledTimes(1));
  const sent = (act.mock.calls as unknown[][])[0]?.[2] as { inputs: unknown };
  expect(sent.inputs).toEqual({ notes: "new" });
});
