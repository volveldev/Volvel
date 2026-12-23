// @vitest-environment happy-dom

// What a person types for one record is saved in that record or not at all, also when another row is
// chosen while it is typed, read or saved (#1204).

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { PageWidget } from "@volvel/manifest";
import { ToastProvider } from "@volvel/ui";
import { corePack } from "@volvel/widgets-core/views";
import { useState } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { PageView, type PageViewProps } from "./PageView.tsx";
import { type FilterValues, type PageDataClient, viewRegistry, type WireData } from "./types.ts";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const registry = viewRegistry(corePack);
const columns = [
  { name: "id", type: "uuid", label: "Id" },
  { name: "number", type: "text", label: "Number" },
  { name: "notes", type: "text", label: "Notes" },
];
const ROWS: Record<string, Record<string, unknown>> = {
  a: { id: "a", number: "INV-A", notes: "about a" },
  b: { id: "b", number: "INV-B", notes: "about b" },
};
const recordWire = (id: string): WireData =>
  ({ shape: "record", columns, record: ROWS[id] ?? null }) as WireData;

const at = (y: number, h: number) => ({ x: 0, y, w: 12, h });
const detail = (source: unknown, config: Record<string, unknown> = {}) =>
  ({
    id: "detail",
    type: "core/detail",
    at: at(1, 6),
    data: { record: { source } },
    config: { fields: [{ column: "number" }, { column: "notes" }], ...config },
  }) as unknown as PageWidget;
const TABLE = {
  id: "list",
  type: "core/table",
  at: at(0, 6),
  data: { rows: { source: { visual: { table: "invoices" } } } },
  config: { columns: [{ column: "number" }] },
} as unknown as PageWidget;

function Page(props: Partial<PageViewProps> & { client: PageDataClient; widgets: PageWidget[] }) {
  const [values, setValues] = useState<FilterValues>({});
  return (
    <ToastProvider>
      <PageView
        filters={[]}
        registry={registry}
        filterValues={values}
        onFilterValues={setValues}
        {...props}
      />
    </ToastProvider>
  );
}

/** A client whose reads of the record are answered by hand. */
function held() {
  const waiting: { answer(wire: WireData): void; fail(message: string): void }[] = [];
  const act = vi.fn(async () => ({ client: [] }));
  const client = {
    read: vi.fn((widget: string) =>
      widget === "list"
        ? Promise.resolve({
            inputs: { rows: { shape: "rows", columns, rows: Object.values(ROWS) } },
          })
        : new Promise((resolve, reject) =>
            waiting.push({
              answer: (wire) => resolve({ inputs: { record: wire } }),
              fail: (message) => reject(new Error(message)),
            }),
          ),
    ),
    act,
  } as unknown as PageDataClient;
  return { client, act, waiting };
}

const FOLLOWS = { selected: "list" };
const table = () => screen.getByRole("region", { name: /list|table/i });
const choose = (number: string) => fireEvent.click(within(table()).getByText(number));

/** The page with A chosen and read, its Notes open for editing, and what was typed there for A. */
async function typedForA(widget = detail(FOLLOWS, { edit: true })) {
  const all = held();
  render(<Page client={all.client} widgets={[TABLE, widget]} />);
  await screen.findByText("INV-A");
  await waitFor(() => expect(all.waiting.length).toBe(1));
  choose("INV-A");
  await waitFor(() => expect(all.waiting.length).toBe(2));
  all.waiting[1]?.answer(recordWire("a"));
  return all;
}
const open = async () => {
  fireEvent.click(await screen.findByRole("button", { name: /Edit Notes/ }));
  const box = screen.getByRole("textbox", { name: "Notes" });
  fireEvent.change(box, { target: { value: "typed for a" } });
  return box;
};
const SAVED_IN_A = [
  "detail",
  "config/edit",
  { records: { this: "a" }, inputs: { notes: "typed for a" } },
];

test("a field left by choosing another row is saved in the record it was typed for, never in the other", async () => {
  const { act, waiting } = await typedForA();
  await open();
  choose("INV-B");
  await waitFor(() => expect(waiting.length).toBe(3));
  waiting[2]?.answer(recordWire("b"));
  await screen.findByText("about b");
  expect(screen.queryByRole("textbox", { name: "Notes" })).toBeNull();
  await waitFor(() => expect(act.mock.calls).toEqual([SAVED_IN_A]));
});

test("a field that loses the focus is saved, one that was not changed is not, and Escape saves nothing", async () => {
  const { act } = await typedForA();
  fireEvent.click(await screen.findByRole("button", { name: /Edit Notes/ }));
  fireEvent.blur(screen.getByRole("textbox", { name: "Notes" }));
  expect(screen.queryByRole("textbox", { name: "Notes" })).toBeNull();
  fireEvent.keyDown(await open(), { key: "Escape" });
  expect(act).not.toHaveBeenCalled();
  fireEvent.blur(await open());
  await waitFor(() => expect(act.mock.calls).toEqual([SAVED_IN_A]));
});

test("while the next record is read slowly, its actions wait, and what is typed goes to the record on screen", async () => {
  const actions = [
    {
      id: "paid",
      label: "Mark paid",
      action: { steps: [{ do: "update", record: "event", set: { notes: { value: "paid" } } }] },
    },
  ];
  const { act, waiting } = await typedForA(detail(FOLLOWS, { edit: true, actions }));
  const paid = () => screen.getByRole("button", { name: "Mark paid" }) as HTMLButtonElement;
  await screen.findByText("about a");
  expect(paid().disabled).toBe(false);
  choose("INV-B");
  await waitFor(() => expect(waiting.length).toBe(3));
  expect(paid().disabled).toBe(true);
  fireEvent.focus(paid().closest("span[tabindex]") as HTMLElement);
  expect(await screen.findByText("The record is loading.")).toBeTruthy();
  fireEvent.click(paid());
  expect(act).not.toHaveBeenCalled();
  fireEvent.keyDown(await open(), { key: "Enter" });
  await waitFor(() => expect(act.mock.calls).toEqual([SAVED_IN_A]));
  for (const one of waiting.slice(2)) one.answer(recordWire("b"));
  await screen.findByText("about b");
  await waitFor(() => expect(paid().disabled).toBe(false));
  fireEvent.click(paid());
  await waitFor(() => expect(act).toHaveBeenCalledTimes(2));
  expect((act.mock.calls as unknown[][])[1]?.[2]).toEqual({ records: { event: "b" } });
});

test("a save under way while another row is chosen stays with its record, and says so when it fails", async () => {
  const { act, waiting } = await typedForA();
  let refuse: (error: Error) => void = () => undefined;
  act.mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        refuse = reject;
      }),
  );
  fireEvent.keyDown(await open(), { key: "Enter" });
  choose("INV-B");
  await waitFor(() => expect(waiting.length).toBe(3));
  waiting[2]?.answer(recordWire("b"));
  await screen.findByText("about b");
  refuse(new Error("Notes is too long."));
  expect(await screen.findByText("Notes of INV-A was not saved. Notes is too long.")).toBeTruthy();
  expect(act.mock.calls).toEqual([SAVED_IN_A]);
  expect(screen.getByText("about b")).toBeTruthy();
});

test("a form left by choosing another row says what was not saved, and starts on the other record", async () => {
  const form = {
    id: "detail",
    type: "core/form",
    at: at(6, 6),
    data: { record: { source: FOLLOWS } },
    config: {
      mode: "edit",
      fields: [{ column: "notes" }],
      submit: { steps: [{ do: "update", record: "event", set: { notes: { asked: "notes" } } }] },
    },
  } as unknown as PageWidget;
  const { act, waiting } = await typedForA(form);
  const notes = () => screen.getByRole("textbox", { name: /Notes/ }) as HTMLInputElement;
  await waitFor(() => expect(notes().value).toBe("about a"));
  fireEvent.change(notes(), { target: { value: "typed for a" } });
  choose("INV-B");
  await waitFor(() => expect(waiting.length).toBe(3));
  waiting[2]?.answer(recordWire("b"));
  expect(await screen.findByText("What you typed for INV-A was not saved.")).toBeTruthy();
  expect(notes().value).toBe("about b");
  expect(act).not.toHaveBeenCalled();
});
