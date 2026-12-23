// @vitest-environment happy-dom

// An action that names or changes the page's record waits for it: while it is read, after a move to
// the next one, and when it could not be read (#1205).

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { PageWidget } from "@volvel/manifest";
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

const paid = {
  confirm: { title: "Mark {number} as paid?", button: "Mark paid" },
  steps: [{ do: "update", table: "invoices", record: "this", set: { notes: { value: "paid" } } }],
};
const at = (y: number, h: number) => ({ x: 0, y, w: 12, h });
const ACTIONS = {
  id: "actions",
  type: "core/actions",
  at: at(0, 1),
  config: { actions: [{ id: "paid", label: "Mark paid", action: paid }] },
} as unknown as PageWidget;
const detail = (source: unknown, config: Record<string, unknown> = {}) =>
  ({
    id: "detail",
    type: "core/detail",
    at: at(1, 6),
    data: { record: { source } },
    config: { fields: [{ column: "number" }, { column: "notes" }], ...config },
  }) as unknown as PageWidget;
function Page(props: Partial<PageViewProps> & { client: PageDataClient; widgets: PageWidget[] }) {
  const [values, setValues] = useState<FilterValues>({});
  return (
    <PageView
      filters={[]}
      registry={registry}
      filterValues={values}
      onFilterValues={setValues}
      {...props}
    />
  );
}

/** A client whose reads of the record are answered by hand. */
function held() {
  const waiting: { answer(wire: WireData): void; fail(message: string): void }[] = [];
  const act = vi.fn(async () => ({ client: [] }));
  const client = {
    read: vi.fn(
      () =>
        new Promise((resolve, reject) =>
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

const press = () => screen.getByRole("button", { name: "Mark paid" }) as HTMLButtonElement;
const says = async (button: HTMLElement, words: string) => {
  fireEvent.focus(button.closest("span[tabindex]") as HTMLElement);
  expect(await screen.findByText(words)).toBeTruthy();
};
const RECORD = { record: "this" };

test("an action that names the record waits until the record is read, and then names it", async () => {
  const { client, act, waiting } = held();
  render(<Page client={client} widgets={[ACTIONS, detail(RECORD)]} record="a" />);
  await waitFor(() => expect(waiting).toHaveLength(1));
  expect(press().disabled).toBe(true);
  await says(press(), "The record is loading.");
  fireEvent.click(press());
  expect(screen.queryByRole("dialog")).toBeNull();
  waiting[0]?.answer(recordWire("a"));
  await waitFor(() => expect(press().disabled).toBe(false));
  fireEvent.click(press());
  const dialog = await screen.findByRole("dialog");
  expect(dialog.textContent).toContain("Mark INV-A as paid?");
  fireEvent.click(within(dialog).getByRole("button", { name: "Mark paid" }));
  await waitFor(() =>
    expect(act).toHaveBeenCalledWith("actions", "config/actions/0/action", {
      records: { this: "a" },
    }),
  );
});

test("after a move to the next record it waits for that one, and never names the one before", async () => {
  const { client, waiting } = held();
  const widgets = [ACTIONS, detail(RECORD)];
  const { rerender } = render(<Page client={client} widgets={widgets} record="a" />);
  await waitFor(() => expect(waiting).toHaveLength(1));
  waiting[0]?.answer(recordWire("a"));
  await waitFor(() => expect(press().disabled).toBe(false));
  // The host goes on to the next record and gives another client, as a page's stepper does.
  rerender(<Page client={{ ...client }} widgets={widgets} record="b" />);
  await waitFor(() => expect(waiting).toHaveLength(2));
  expect(press().disabled).toBe(true);
  waiting[1]?.answer(recordWire("b"));
  await waitFor(() => expect(press().disabled).toBe(false));
  fireEvent.click(press());
  expect((await screen.findByRole("dialog")).textContent).toContain("Mark INV-B as paid?");
});

test("a record that could not be read keeps the action off, with the reason, until it is read again", async () => {
  const { client, waiting } = held();
  render(<Page client={client} widgets={[ACTIONS, detail(RECORD)]} record="a" />);
  await waitFor(() => expect(waiting).toHaveLength(1));
  waiting[0]?.fail("The database did not answer.");
  const again = await screen.findByRole("button", { name: "Try again" });
  expect(press().disabled).toBe(true);
  await says(press(), "The record could not be loaded.");
  fireEvent.click(again);
  await waitFor(() => expect(waiting).toHaveLength(2));
  waiting[1]?.answer(recordWire("a"));
  await waitFor(() => expect(press().disabled).toBe(false));
});

test("what needs no record works while it loads, and so does an action where nothing reads the record", async () => {
  const { client, waiting } = held();
  const close = {
    ...ACTIONS,
    config: { actions: [{ id: "x", label: "Close", action: { steps: [{ do: "close" }] } }] },
  } as unknown as PageWidget;
  const { unmount } = render(<Page client={client} widgets={[close, detail(RECORD)]} record="a" />);
  await waitFor(() => expect(waiting).toHaveLength(1));
  expect((screen.getByRole("button", { name: "Close" }) as HTMLButtonElement).disabled).toBe(false);
  unmount();
  render(<Page client={client} widgets={[ACTIONS]} record="a" />);
  expect(press().disabled).toBe(false);
});

test("a question that the address names is asked when the record is read, with its name", async () => {
  const { client, waiting } = held();
  const ask = { open: "actions|config/actions/0/action|", set: vi.fn() };
  render(<Page client={client} widgets={[ACTIONS, detail(RECORD)]} record="a" ask={ask} />);
  await waitFor(() => expect(waiting).toHaveLength(1));
  await new Promise((done) => setTimeout(done, 20));
  expect(screen.queryByRole("dialog")).toBeNull();
  waiting[0]?.answer(recordWire("a"));
  expect((await screen.findByRole("dialog")).textContent).toContain("Mark INV-A as paid?");
});

const note = (showWhen: unknown[], extra: Record<string, unknown> = {}) =>
  ({
    id: "note",
    type: "core/text",
    at: at(8, 1),
    config: { text: "Not paid yet." },
    rules: { showWhen },
    ...extra,
  }) as unknown as PageWidget;
const ABOUT_B = { field: "notes", of: "this", test: "is", value: "about b" };

test("a widget with a rule about the record is shown when the record is read and the rule holds", async () => {
  const { client, waiting } = held();
  const widgets = [note([{ record: "exists" }, ABOUT_B]), detail(RECORD)];
  const { rerender } = render(<Page client={client} widgets={widgets} record="a" />);
  expect(screen.queryByText("Not paid yet.")).toBeNull();
  await waitFor(() => expect(waiting).toHaveLength(1));
  expect(screen.queryByText("Not paid yet.")).toBeNull();
  waiting[0]?.answer(recordWire("a"));
  await screen.findByText("about a");
  expect(screen.queryByText("Not paid yet.")).toBeNull();
  rerender(<Page client={{ ...client }} widgets={widgets} record="b" />);
  await waitFor(() => expect(waiting).toHaveLength(2));
  expect(screen.queryByText("Not paid yet.")).toBeNull();
  waiting[1]?.answer(recordWire("b"));
  expect(await screen.findByText("Not paid yet.")).toBeTruthy();
});

test("a widget with a rule about a record that could not be read is not shown", async () => {
  const { client, waiting } = held();
  render(<Page client={client} widgets={[note([ABOUT_B]), detail(RECORD)]} record="a" />);
  await waitFor(() => expect(waiting).toHaveLength(1));
  waiting[0]?.fail("The database did not answer.");
  await screen.findByRole("button", { name: "Try again" });
  expect(screen.queryByText("Not paid yet.")).toBeNull();
});

test("a widget that reads the record its own rule asks about is still drawn, and so reads it", async () => {
  const { client, waiting } = held();
  const own = { ...detail(RECORD), rules: { showWhen: [ABOUT_B] } } as unknown as PageWidget;
  render(<Page client={client} widgets={[own, note([ABOUT_B])]} record="b" />);
  await waitFor(() => expect(waiting).toHaveLength(1));
  waiting[0]?.answer(recordWire("b"));
  expect(await screen.findByText("about b")).toBeTruthy();
  expect(screen.getByText("Not paid yet.")).toBeTruthy();
  cleanup();
  // A box is drawn for what is in it.
  const box = {
    id: "box",
    type: "core/section",
    at: at(0, 8),
    config: {},
    rules: { showWhen: [ABOUT_B] },
  } as unknown as PageWidget;
  const inside = { ...detail(RECORD), in: { widget: "box" } } as unknown as PageWidget;
  render(<Page client={client} widgets={[box, inside]} record="b" />);
  await waitFor(() => expect(waiting).toHaveLength(2));
  waiting[1]?.answer(recordWire("b"));
  expect(await screen.findByText("about b")).toBeTruthy();
});

test("a rule about the person does not wait for the record", async () => {
  const { client, waiting } = held();
  const user = { groups: ["billing"] } as unknown as NonNullable<PageViewProps["user"]>;
  const widgets = [note([{ user: "in", group: "billing" }]), detail(RECORD)];
  render(<Page client={client} widgets={widgets} record="a" user={user} />);
  await waitFor(() => expect(waiting).toHaveLength(1));
  expect(screen.getByText("Not paid yet.")).toBeTruthy();
});
