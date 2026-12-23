// @vitest-environment happy-dom

// What a person types for one record is saved in that record or not at all, also when another row is
// chosen while it is typed, read or saved (#1204).

import {
  cleanup,
  fireEvent,
  render,
  screen,
  act as settled,
  waitFor,
  within,
} from "@testing-library/react";
import type { PageWidget } from "@volvel/manifest";
import { ToastProvider } from "@volvel/ui";
import { corePack } from "@volvel/widgets-core/views";
import { useState } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { PageView, type PageViewProps } from "./PageView.tsx";
import {
  ActionError,
  type FilterValues,
  type PageDataClient,
  viewRegistry,
  type WireData,
} from "./types.ts";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const registry = viewRegistry(corePack);
const columnsOf = (type: string) => [
  { name: "id", type: "uuid", label: "Id" },
  { name: "number", type: "text", label: "Number" },
  {
    name: "notes",
    type,
    label: "Notes",
    ...(type === "enum_list" ? { values: [{ value: "x" }, { value: "y" }] } : {}),
  },
];
const columns = columnsOf("text");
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
  const waiting: { answer(wire: WireData): void; fail(message: string, status?: number): void }[] =
    [];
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
              fail: (message, status) => reject(Object.assign(new Error(message), { status })),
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
/** The focus goes from the field, as when the person presses another part of the page. */
const leave = () => settled(() => (document.activeElement as HTMLElement).blur());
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
  leave();
  expect(screen.queryByRole("textbox", { name: "Notes" })).toBeNull();
  fireEvent.keyDown(await open(), { key: "Escape" });
  expect(act).not.toHaveBeenCalled();
  await open();
  leave();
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
  expect(
    await screen.findByText(
      'Notes of INV-A was not saved. Notes is too long. You typed "typed for a".',
    ),
  ).toBeTruthy();
  expect(act.mock.calls).toEqual([SAVED_IN_A]);
  expect(screen.getByText("about b")).toBeTruthy();
});

/** Runs `then` once `isDrawn`, before React has run the effects of that drawing. */
const asDrawn = (isDrawn: () => boolean, then: () => void) => {
  const watch = new MutationObserver(() => {
    if (!isDrawn()) return;
    watch.disconnect();
    then();
  });
  watch.observe(document.body, { childList: true, subtree: true, characterData: true });
};

const EDITS = {
  id: "detail",
  type: "core/form",
  at: at(6, 6),
  data: { record: { source: FOLLOWS } },
  config: { mode: "edit", fields: [{ column: "notes" }], submit: { steps: [] } },
} as unknown as PageWidget;

describe.each([
  ["before the other record's answer, at once with it", "before"],
  ["after the other record's answer, at once with it", "after"],
  ["as the other record is drawn", "drawn"],
])("a save that is refused %s says so once", (_name, when) => {
  /** Holds the save, and refuses it at that moment. `send` starts it. */
  const refusedAt = async (
    { act, waiting }: Awaited<ReturnType<typeof typedForA>>,
    send: () => void,
    isDrawn: () => boolean,
  ) => {
    let refuse: () => void = () => undefined;
    act.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          refuse = () => reject(new Error("Notes is too long."));
        }),
    );
    send();
    await waitFor(() => expect(act).toHaveBeenCalledTimes(1));
    choose("INV-B");
    await waitFor(() => expect(waiting.length).toBe(3));
    if (when === "drawn") asDrawn(isDrawn, refuse);
    if (when === "before") refuse();
    waiting[2]?.answer(recordWire("b"));
    if (when === "after") refuse();
  };

  test("a field of record details", async () => {
    const all = await typedForA();
    const box = await open();
    await refusedAt(
      all,
      () => fireEvent.keyDown(box, { key: "Enter" }),
      () => document.body.textContent?.includes("about b") === true,
    );
    await screen.findByText("about b");
    expect(
      await screen.findAllByText(
        'Notes of INV-A was not saved. Notes is too long. You typed "typed for a".',
      ),
    ).toHaveLength(1);
    expect(all.act.mock.calls).toEqual([SAVED_IN_A]);
  });

  test("a form", async () => {
    const all = await typedForA(EDITS);
    const notes = () => screen.getByRole("textbox", { name: /Notes/ }) as HTMLInputElement;
    await waitFor(() => expect(notes().value).toBe("about a"));
    const old = notes();
    fireEvent.change(old, { target: { value: "typed for a" } });
    await refusedAt(
      all,
      () => fireEvent.submit(old.closest("form") as HTMLFormElement),
      // A form shows its record in its boxes: the new one is there when the old box is not.
      () => !old.isConnected,
    );
    await waitFor(() => expect(notes().value).toBe("about b"));
    expect(
      await screen.findAllByText("What you typed for INV-A was not saved. Notes is too long."),
    ).toHaveLength(1);
    expect(all.act).toHaveBeenCalledTimes(1);
  });
});

test.each([
  [
    "one field",
    ["notes"],
    { "/inputs/notes": "Another row already has this value." },
    'Notes of INV-A was not saved. Another row already has this value. You typed "typed for a".',
  ],
  [
    "one field of two that were sent",
    ["number", "notes"],
    { "/inputs/notes": "Another row already has this value." },
    'What you typed for INV-A was not saved. Notes: Another row already has this value. You typed "typed for a".',
  ],
  [
    "two fields",
    ["number", "notes"],
    { "/inputs/number": "This is too short.", "/inputs/notes": "This is too long." },
    'What you typed for INV-A was not saved. Number: This is too short. You typed "I". Notes: This is too long. You typed "typed for a".',
  ],
])("a form refused after it was left names %s, and why", async (_name, typed, fields, words) => {
  const all = await typedForA({
    ...EDITS,
    config: { ...EDITS.config, fields: [{ column: "number" }, { column: "notes" }] },
  } as unknown as PageWidget);
  const box = (name: RegExp) => screen.getByRole("textbox", { name }) as HTMLInputElement;
  await waitFor(() => expect(box(/Notes/).value).toBe("about a"));
  if (typed.includes("number")) fireEvent.change(box(/Number/), { target: { value: "I" } });
  fireEvent.change(box(/Notes/), { target: { value: "typed for a" } });
  let refuse: () => void = () => undefined;
  all.act.mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        refuse = () =>
          reject(new ActionError("Some of what was typed needs another look.", 422, fields));
      }),
  );
  fireEvent.submit(box(/Notes/).closest("form") as HTMLFormElement);
  await waitFor(() => expect(all.act).toHaveBeenCalledTimes(1));
  choose("INV-B");
  await waitFor(() => expect(all.waiting.length).toBe(3));
  all.waiting[2]?.answer(recordWire("b"));
  await waitFor(() => expect(box(/Notes/).value).toBe("about b"));
  refuse();
  expect(await screen.findAllByText(words)).toHaveLength(1);
});

test("a form refused twice at once with the same words, and seen, does not say it again as it is left", async () => {
  const { act, waiting } = await typedForA(EDITS);
  const notes = () => screen.getByRole("textbox", { name: /Notes/ }) as HTMLInputElement;
  await waitFor(() => expect(notes().value).toBe("about a"));
  fireEvent.change(notes(), { target: { value: "typed for a" } });
  act.mockImplementation(() => Promise.reject(new Error("Notes is too long.")));
  for (const times of [1, 2]) {
    // The answer is there before anything is drawn of the sending.
    await settled(async () => {
      fireEvent.submit(notes().closest("form") as HTMLFormElement);
    });
    expect(act).toHaveBeenCalledTimes(times);
    expect(screen.getByText("Notes is too long.")).toBeTruthy();
  }
  choose("INV-B");
  await waitFor(() => expect(waiting.length).toBe(3));
  waiting[2]?.answer(recordWire("b"));
  await waitFor(() => expect(notes().value).toBe("about b"));
  // The host says that the typed text is not saved, as for any form that is left.
  expect(await screen.findByText("What you typed for INV-A was not saved.")).toBeTruthy();
  expect(
    screen.queryByText("What you typed for INV-A was not saved. Notes is too long."),
  ).toBeNull();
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

test.each([
  ["number", 5],
  ["date", "2026-01-02"],
])("a form left with half a %s says that it was not saved", async (type, value) => {
  const form = {
    id: "detail",
    type: "core/form",
    at: at(6, 6),
    data: { record: { source: FOLLOWS } },
    config: { mode: "edit", fields: [{ column: "notes" }], submit: { steps: [] } },
  } as unknown as PageWidget;
  const all = held();
  render(<Page client={all.client} widgets={[TABLE, form]} />);
  await screen.findByText("INV-A");
  choose("INV-A");
  await waitFor(() => expect(all.waiting.length).toBe(2));
  const wire = (id: string) =>
    ({
      shape: "record",
      columns: columnsOf(type),
      record: { id, number: `INV-${id.toUpperCase()}`, notes: value },
    }) as WireData;
  all.waiting[1]?.answer(wire("a"));
  const box = (await screen.findByLabelText(/Notes/)) as HTMLInputElement;
  settled(() => box.focus());
  if (type === "number") {
    Object.defineProperty(box, "validity", { configurable: true, value: { badInput: true } });
    fireEvent.change(box, { target: { value: "" } });
  } else fireEvent.change(box, { target: { value: "03/04/x" } });
  leave();
  choose("INV-B");
  await waitFor(() => expect(all.waiting.length).toBe(3));
  all.waiting[2]?.answer(wire("b"));
  expect(await screen.findByText("What you typed for INV-A was not saved.")).toBeTruthy();
  expect(all.act).not.toHaveBeenCalled();
});

/** A's Notes as a column of another type, open for editing. */
async function typedAs(type: string, value: unknown) {
  const all = held();
  render(<Page client={all.client} widgets={[TABLE, detail(FOLLOWS, { edit: true })]} />);
  await screen.findByText("INV-A");
  choose("INV-A");
  await waitFor(() => expect(all.waiting.length).toBe(2));
  const wire = (id: string) =>
    ({
      shape: "record",
      columns: columnsOf(type),
      record: { id, number: `INV-${id.toUpperCase()}`, notes: value },
    }) as WireData;
  all.waiting[1]?.answer(wire("a"));
  fireEvent.click(await screen.findByRole("button", { name: /Edit Notes/ }));
  return { ...all, wire, box: () => screen.getByLabelText("Notes") as HTMLInputElement };
}

test.each([
  ["number", 5, "This is not a number."],
  ["date", "2026-01-02", "This is not a date."],
])(
  "half a %s is not sent as empty: not by Enter, not by leaving, and the notice says it",
  async (type, value, words) => {
    const { act, waiting, wire, box } = await typedAs(type, value);
    // What a browser gives for "5e" or "03/04/----".
    Object.defineProperty(box(), "validity", { value: { badInput: true } });
    fireEvent.change(box(), { target: { value: "" } });
    fireEvent.keyDown(box(), { key: "Enter" });
    expect(screen.getByRole("alert").textContent).toBe(words);
    leave();
    choose("INV-B");
    await waitFor(() => expect(waiting.length).toBe(3));
    waiting[2]?.answer(wire("b"));
    expect(await screen.findByText(`Notes of INV-A was not saved. ${words}`)).toBeTruthy();
    expect(act).not.toHaveBeenCalled();
  },
);

test("a year that is half typed is not a date, and an empty field is saved as empty", async () => {
  const { act, box } = await typedAs("date", "2026-01-02");
  fireEvent.change(box(), { target: { value: "0020-03-04" } });
  leave();
  expect(screen.getByRole("alert").textContent).toBe("This is not a date.");
  expect(act).not.toHaveBeenCalled();
  fireEvent.change(box(), { target: { value: "" } });
  fireEvent.keyDown(box(), { key: "Enter" });
  await waitFor(() =>
    expect(act.mock.calls).toEqual([
      ["detail", "config/edit", { records: { this: "a" }, inputs: { notes: null } }],
    ]),
  );
});

test("a refresh of the same record that fails keeps the open field, and sends nothing", async () => {
  const all = held();
  const widgets = [TABLE, detail(FOLLOWS, { edit: true })];
  const { rerender } = render(<Page client={all.client} widgets={widgets} />);
  await screen.findByText("INV-A");
  choose("INV-A");
  await waitFor(() => expect(all.waiting.length).toBe(2));
  all.waiting[1]?.answer(recordWire("a"));
  const box = await open();
  rerender(<Page client={all.client} widgets={widgets} refreshKey={1} />);
  await waitFor(() => expect(all.waiting.length).toBe(3));
  all.waiting[2]?.fail("Offline.");
  expect(await screen.findByText("Offline.")).toBeTruthy();
  // The very same box, with the focus still in it.
  expect(screen.getByRole("textbox", { name: "Notes" })).toBe(box);
  expect(document.activeElement).toBe(box);
  expect((box as HTMLInputElement).value).toBe("typed for a");
  expect(all.act).not.toHaveBeenCalled();
});

test("a read of the next record that fails does not leave the one before on screen", async () => {
  const { waiting } = await typedForA();
  await screen.findByText("about a");
  choose("INV-B");
  await waitFor(() => expect(waiting.length).toBe(3));
  waiting[2]?.fail("Offline.");
  expect(await screen.findByText("Offline.")).toBeTruthy();
  expect(screen.queryByText("about a")).toBeNull();
});

test("a form that makes a record keeps what was typed when another row is chosen, or its read fails", async () => {
  const form = {
    id: "detail",
    type: "core/form",
    at: at(6, 6),
    data: { record: { source: FOLLOWS } },
    config: { mode: "create", fields: [{ column: "notes" }], submit: { steps: [] } },
  } as unknown as PageWidget;
  const { waiting } = await typedForA(form);
  const notes = () => screen.getByRole("textbox", { name: /Notes/ }) as HTMLInputElement;
  await waitFor(() => expect(notes()).toBeTruthy());
  fireEvent.change(notes(), { target: { value: "a new one" } });
  choose("INV-B");
  await waitFor(() => expect(waiting.length).toBe(3));
  waiting[2]?.answer(recordWire("b"));
  await settled(() => new Promise((done) => setTimeout(done, 20)));
  expect(notes().value).toBe("a new one");
  choose("INV-A");
  await waitFor(() => expect(waiting.length).toBe(4));
  waiting[3]?.fail("Offline.");
  expect(await screen.findByText("Offline.")).toBeTruthy();
  expect(notes().value).toBe("a new one");
});

test("the window that loses the focus sends nothing and closes nothing", async () => {
  const { act } = await typedForA();
  const box = await open();
  expect(document.activeElement).toBe(box);
  fireEvent.blur(box);
  expect(screen.getByRole("textbox", { name: "Notes" })).toBe(box);
  expect(act).not.toHaveBeenCalled();
});

test("what was refused is not sent again by leaving", async () => {
  const { act, waiting } = await typedForA();
  act.mockRejectedValue(new Error("Too long."));
  await open();
  leave();
  expect((await screen.findByRole("alert")).textContent).toBe("Too long.");
  choose("INV-B");
  await waitFor(() => expect(waiting.length).toBe(3));
  waiting[2]?.answer(recordWire("b"));
  expect(
    await screen.findByText('Notes of INV-A was not saved. Too long. You typed "typed for a".'),
  ).toBeTruthy();
  expect(act).toHaveBeenCalledTimes(1);
});

test("a list of choices is left by a press on an empty part of the page, not by one between its boxes", async () => {
  const { act } = await typedAs("enum_list", ["x"]);
  const boxes = () => screen.getAllByRole("checkbox") as HTMLInputElement[];
  const press = (on: Element) => {
    fireEvent.mouseDown(on);
    leave();
    fireEvent.mouseUp(on);
  };
  fireEvent.click(boxes()[1] as HTMLInputElement);
  press(boxes()[0]?.closest("fieldset") as Element);
  expect(act).not.toHaveBeenCalled();
  // The focus is gone from the list by now: the next press outside is the one that leaves it.
  press(document.body);
  await waitFor(() =>
    expect(act.mock.calls).toEqual([
      ["detail", "config/edit", { records: { this: "a" }, inputs: { notes: ["x", "y"] } }],
    ]),
  );
});

test("a list of choices that was not changed stays in its place until the press is over", async () => {
  await typedAs("enum_list", ["x"]);
  fireEvent.mouseDown(document.body);
  leave();
  expect(screen.getAllByRole("checkbox")).toHaveLength(2);
  fireEvent.mouseUp(document.body);
  await waitFor(() => expect(screen.queryAllByRole("checkbox")).toHaveLength(0));
});

test("a press that is never let go (a context menu takes it) loses nothing that is typed after it", async () => {
  const { act, waiting } = await typedForA();
  const box = await open();
  // The right button on another part of the page: the field is left and saved, with no mouseup.
  fireEvent.mouseDown(document.body, { button: 2 });
  leave();
  await waitFor(() => expect(act.mock.calls).toEqual([SAVED_IN_A]));
  await waitFor(() => expect(box.isConnected).toBe(false));
  // The main button, let go outside the window: the field waits, and is typed in again.
  const again = await open();
  fireEvent.mouseDown(document.body);
  leave();
  await waitFor(() => expect(act).toHaveBeenCalledTimes(2));
  await waitFor(() => expect((again as HTMLInputElement).disabled).toBe(false));
  settled(() => again.focus());
  fireEvent.change(again, { target: { value: "typed later" } });
  // Each save has read the record again.
  const reads = waiting.length;
  choose("INV-B");
  await waitFor(() => expect(waiting.length).toBe(reads + 1));
  waiting[reads]?.answer(recordWire("b"));
  await screen.findByText("about b");
  await waitFor(() => expect(act).toHaveBeenCalledTimes(3));
  expect((act.mock.calls as unknown[][])[2]?.[2]).toEqual({
    records: { this: "a" },
    inputs: { notes: "typed later" },
  });
});

test("a record that may no longer be read goes from the screen, and what was typed is said and not sent", async () => {
  const all = held();
  const widgets = [TABLE, detail(FOLLOWS, { edit: true })];
  const { rerender } = render(<Page client={all.client} widgets={widgets} />);
  await screen.findByText("INV-A");
  choose("INV-A");
  await waitFor(() => expect(all.waiting.length).toBe(2));
  all.waiting[1]?.answer(recordWire("a"));
  await open();
  rerender(<Page client={all.client} widgets={widgets} refreshKey={1} />);
  await waitFor(() => expect(all.waiting.length).toBe(3));
  all.waiting[2]?.fail("Not yours.", 403);
  expect(await screen.findByText(/You may not see this/)).toBeTruthy();
  expect(
    await screen.findByText(
      'Notes of INV-A was not saved. You may not see this record any more. You typed "typed for a".',
    ),
  ).toBeTruthy();
  expect(all.act).not.toHaveBeenCalled();
  // The next read fails for another reason: the record does not come back.
  rerender(<Page client={all.client} widgets={widgets} refreshKey={2} />);
  await waitFor(() => expect(all.waiting.length).toBe(4));
  all.waiting[3]?.fail("Offline.");
  expect(await screen.findByText("Offline.")).toBeTruthy();
  expect(screen.queryByText("about a")).toBeNull();
});
