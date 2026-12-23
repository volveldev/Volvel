// @vitest-environment happy-dom

// What a record holds, and what a person is typing, stay as they are while something else is
// changed: a choice that is no longer offered, JSON that is text, and a number half typed.

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { WidgetViewProps } from "@volvel/widgets";
import { keepAnswer } from "@volvel/widgets/internal/json";
import { corePack } from "@volvel/widgets-core/views";
import { cloneElement, type ReactNode, useState } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { useWidgetData } from "./useWidgetData.ts";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

type View = (props: WidgetViewProps) => ReactNode;
const Form = corePack.views["core/form"] as unknown as View;
const Detail = corePack.views["core/detail"] as unknown as View;
const Filter = corePack.views["core/filter"] as unknown as View;

const size = { w: 6, h: 8, narrow: false };
const name = { name: "name", type: "text", label: "Name" };
const extra = { name: "extra", type: "json", label: "More" };
const status = {
  name: "status",
  type: "enum",
  label: "Status",
  values: [{ value: "open", label: "Open" }],
};
const tags = {
  name: "tags",
  type: "enum_list",
  label: "Tags",
  values: [{ value: "late" }, { value: "vip" }],
};

type Act = NonNullable<WidgetViewProps["act"]>;
const saves = () => vi.fn<Act>(async () => ({ ok: true }));
const edit = (columns: { name: string }[], record: object, act: Act) => (
  <Form
    config={{ mode: "edit", fields: columns.map((one) => ({ column: one.name })) }}
    data={{ record: { shape: "record", columns, record: { id: "r", ...record } } as never }}
    size={size}
    emit={() => {}}
    building={false}
    act={act}
  />
);
const type = (label: RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const sent = async (act: ReturnType<typeof saves>) => {
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(act).toHaveBeenCalled());
  return (act.mock.calls.at(-1)?.[1] as { inputs?: unknown } | undefined)?.inputs;
};

describe("a choice the list no longer offers", () => {
  test("stays, is shown as what it is, and does not stop another field being saved", async () => {
    const act = saves();
    render(edit([name, status], { name: "Ann", status: "archived" }, act));
    const list = screen.getByLabelText(/Status/) as HTMLSelectElement;
    expect(list.selectedOptions[0]?.textContent).toBe("archived (no longer offered)");
    type(/Name/, "Bea");
    expect(await sent(act)).toEqual({ name: "Bea" });
  });

  test("can be changed, and put back before it is saved", async () => {
    const act = saves();
    render(edit([name, status], { name: "Ann", status: "archived" }, act));
    type(/Status/, "open");
    type(/Status/, "archived");
    type(/Name/, "Bea");
    expect(await sent(act)).toEqual({ name: "Bea" });
  });

  test("a list keeps the one it holds beside one that is added", async () => {
    const act = saves();
    render(edit([tags], { tags: ["gone"] }, act));
    expect(screen.getByText("gone (no longer offered)")).toBeTruthy();
    const box = screen.getByRole("combobox");
    fireEvent.click(box);
    fireEvent.keyDown(box, { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("option", { name: "vip" }));
    fireEvent.keyDown(box, { key: "Escape" });
    expect(await sent(act)).toEqual({ tags: ["gone", "vip"] });
  });

  const detail = (column: object, value: unknown, act: Act) => (
    <Detail
      config={{ edit: true, fields: [{ column: (column as { name: string }).name }] }}
      data={{
        record: {
          shape: "record",
          columns: [column],
          record: { id: "r", [(column as { name: string }).name]: value },
        } as never,
      }}
      size={size}
      emit={() => {}}
      building={false}
      act={act}
    />
  );
  test("is kept by the editor of a detail too, which took it off a list without a word", async () => {
    const act = saves();
    render(detail(tags, ["gone", "late"], act));
    fireEvent.click(screen.getByRole("button", { name: /Tags/ }));
    expect((screen.getByLabelText("gone (no longer offered)") as HTMLInputElement).checked).toBe(
      true,
    );
    fireEvent.click(screen.getByLabelText("vip"));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(act).toHaveBeenCalled());
    expect(JSON.stringify(act.mock.calls[0])).toContain('["late","vip","gone"]');
  });
});

describe("a JSON field", () => {
  test.each([["hello"], ["12"], [""], ["0123"]])(
    "that holds the text %j is not touched by saving another",
    async (held) => {
      const act = saves();
      render(edit([name, extra], { name: "Ann", extra: held }, act));
      expect((screen.getByLabelText(/More/) as HTMLTextAreaElement).value).toBe(
        JSON.stringify(held),
      );
      type(/Name/, "Bea");
      expect(await sent(act)).toEqual({ name: "Bea" });
    },
  );

  test("sends what was typed, and an empty list is a value", async () => {
    const act = saves();
    render(edit([extra], { extra: "12" }, act));
    type(/More/, "12");
    expect(await sent(act)).toEqual({ extra: 12 });
    type(/More/, "[]");
    expect(await sent(act)).toEqual({ extra: [] });
    type(/More/, "");
    expect(await sent(act)).toEqual({ extra: null });
  });

  test("being typed is kept when someone else changes the column, and says so", async () => {
    const act = saves();
    const columns = [name, extra];
    const view = render(edit(columns, { name: "Ann", extra: { a: 1 } }, act));
    type(/More/, '{"mine":true}');
    view.rerender(edit(columns, { name: "Ann", extra: { b: 2 } }, act));
    expect((screen.getByLabelText(/More/) as HTMLTextAreaElement).value).toBe('{"mine":true}');
    expect(screen.getByText(/More was changed by someone else/)).toBeTruthy();
    expect(await sent(act)).toEqual({ extra: { mine: true } });
  });

  test("saved and read back is not called someone else's, whatever its layout or the order of its keys", async () => {
    const act = saves();
    const columns = [name, extra];
    const view = render(edit(columns, { name: "Ann", extra: { a: 1 } }, act));
    type(/More/, '{"b":[1.0],"a":2}');
    expect(await sent(act)).toEqual({ extra: { a: 2, b: [1] } });
    view.rerender(edit(columns, { name: "Ann", extra: { a: 2, b: [1] } }, act));
    expect(screen.queryByText(/changed by someone else/)).toBeNull();
    // Someone else changes it, and this person saves another field.
    view.rerender(edit(columns, { name: "Ann", extra: { a: 3 } }, act));
    expect(screen.queryByText(/changed by someone else/)).toBeNull();
    type(/Name/, "Bea");
    act.mockClear();
    expect(await sent(act)).toEqual({ name: "Bea" });
  });

  describe("with a number that has more digits than a double holds", () => {
    /** The record as the server sends it: the number rounded, and beside it which one it was. */
    const read = (id = "1234567890123456789") => {
      const answer = JSON.parse(
        `{"inputs":{"record":{"record":{"name":"Ann","extra":{"a":1,"id":${id}}},"roundedNumbers":[{"row":0,"column":"extra","numbers":[{"path":"/id","number":"${id}"}]}]}}}`,
      );
      return keepAnswer(answer).inputs.record.record;
    };
    const box = () => screen.getByLabelText(/More/) as HTMLTextAreaElement;

    test("shows that number, and saves another field without it", async () => {
      const act = saves();
      render(edit([name, extra], read(), act));
      expect(box().value).toBe('{\n  "a": 1,\n  "id": 1234567890123456789\n}');
      type(/Name/, "Bea");
      expect(await sent(act)).toEqual({ name: "Bea" });
    });

    test("does not save the value while the number is in it, and says which number", async () => {
      const act = saves();
      render(edit([name, extra], read(), act));
      type(/More/, '{"a":2,"id":1234567890123456789}');
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      expect(
        await screen.findByText(/The number 1234567890123456789 at id has too many/),
      ).toBeTruthy();
      expect(act).not.toHaveBeenCalled();
      type(/More/, '{"a":2,"id":"1234567890123456789"}');
      expect(await sent(act)).toEqual({ extra: { a: 2, id: "1234567890123456789" } });
    });

    test("typed and put back as it was is no change", async () => {
      const act = saves();
      render(edit([name, extra], read(), act));
      const before = box().value;
      type(/More/, "{}");
      type(/More/, before);
      type(/Name/, "Bea");
      expect(await sent(act)).toEqual({ name: "Bea" });
    });

    test("says when not all are named, and is no change when typed and put back", async () => {
      const act = saves();
      const { record } = keepAnswer({
        inputs: {
          record: {
            record: { name: "Ann", extra: { id: Number("1234567890123456789") } },
            roundedNumbers: [{ row: 0, column: "extra", numbers: [], more: true }],
          },
        },
      }).inputs.record;
      render(edit([name, extra], record, act));
      const before = box().value;
      expect(before).toMatch(/^Numbers here can be rounded: {/);
      type(/More/, `${before} `);
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      expect(await screen.findByText(/more long numbers than can be shown here/)).toBeTruthy();
      expect(act).not.toHaveBeenCalled();
      type(/More/, before);
      type(/Name/, "Bea");
      expect(await sent(act)).toEqual({ name: "Bea" });
    });

    test("put back as it was, it is not said to be unsaved", async () => {
      const { record } = keepAnswer({
        inputs: {
          record: {
            record: { id: "r", name: "Ann", extra: { id: Number("1234567890123456789") } },
            roundedNumbers: [{ row: 0, column: "extra", numbers: [], more: true }],
          },
        },
      }).inputs.record;
      const unsaved = vi.fn();
      const form = edit([name, extra], record, saves());
      render(cloneElement(form, { unsaved }));
      const before = box().value;
      type(/More/, "{}");
      await waitFor(() => expect(unsaved.mock.lastCall?.[0]).toMatch(/was not saved/));
      type(/More/, before);
      await waitFor(() => expect(unsaved.mock.lastCall).toEqual([undefined]));
    });

    test("shows the new number when another person changes only that", () => {
      const act = saves();
      const view = render(edit([name, extra], read(), act));
      view.rerender(edit([name, extra], read("1234567890123456780"), act));
      expect(box().value).toContain("1234567890123456780");
    });
  });

  test("written in another layout is no change", async () => {
    const act = saves();
    const columns = [name, extra];
    const view = render(edit(columns, { name: "Ann", extra: { a: 1, b: 2 } }, act));
    type(/More/, '{"b":2,"a":1}');
    type(/Name/, "Bea");
    expect(await sent(act)).toEqual({ name: "Bea" });
    view.rerender(edit(columns, { name: "Bea", extra: { a: 3 } }, act));
    expect((screen.getByLabelText(/More/) as HTMLTextAreaElement).value).toContain('"a": 3');
    // An empty list is a value here too.
    view.rerender(edit(columns, { name: "Bea", extra: [] }, act));
    expect((screen.getByLabelText(/More/) as HTMLTextAreaElement).value).toBe("[]");
  });

  test("of a new record that starts as text is read as JSON", async () => {
    const act = saves();
    render(
      <Form
        config={{
          mode: "create",
          fields: [{ column: "extra", initial: { kind: "value", value: '{"a":1}' } }],
        }}
        data={{ record: { shape: "record", columns: [extra], record: null } as never }}
        size={size}
        emit={() => {}}
        building={false}
        act={act}
      />,
    );
    expect(await sent(act)).toEqual({ extra: { a: 1 } });
  });

  test("nobody typed in takes the new value", () => {
    const act = saves();
    const view = render(edit([extra], { extra: { a: 1 } }, act));
    view.rerender(edit([extra], { extra: { b: 2 } }, act));
    expect((screen.getByLabelText(/More/) as HTMLTextAreaElement).value).toContain('"b": 2');
    expect(screen.queryByText(/changed by someone else/)).toBeNull();
  });
});

describe("what is typed in any field", () => {
  const at = { name: "at", type: "timestamp", label: "Seen" };
  const notes = { name: "notes", type: "text", label: "Notes", maxLength: 5000 };
  const fee = { name: "fee", type: "money", label: "Fee" };

  test("is not sent again when another's change comes with the read of its own save", async () => {
    const act = saves();
    const columns = [name, notes, extra];
    const held = { name: "Ann", notes: "a", extra: { a: 1 } };
    const view = render(edit(columns, held, act));
    type(/Notes/, "b");
    type(/More/, '{"a":2}');
    await sent(act);
    view.rerender(edit(columns, { ...held, notes: "c", extra: { a: 3 } }, act));
    expect((screen.getByLabelText(/Notes/) as HTMLTextAreaElement).value).toBe("c");
    type(/Name/, "Bea");
    act.mockClear();
    expect(await sent(act)).toEqual({ name: "Bea" });
  });

  test("after a save is kept when that save is read back, with nobody else named", async () => {
    const act = saves();
    const view = render(edit([notes, extra], { notes: "a", extra: { a: 1 } }, act));
    type(/Notes/, "b");
    type(/More/, '{"a":2}');
    await sent(act);
    type(/Notes/, "bc");
    type(/More/, '{"a":2,');
    view.rerender(edit([notes, extra], { notes: "b", extra: { a: 2 } }, act));
    expect((screen.getByLabelText(/Notes/) as HTMLTextAreaElement).value).toBe("bc");
    expect((screen.getByLabelText(/More/) as HTMLTextAreaElement).value).toBe('{"a":2,');
    expect(screen.queryByText(/changed by someone else/)).toBeNull();
    // A change after that is someone else's.
    view.rerender(edit([notes, extra], { notes: "z", extra: { a: 2 } }, act));
    expect(screen.getByText(/Notes was changed by someone else/)).toBeTruthy();
  });

  test("and put back is no change: a time without its seconds, text without its carriage returns", async () => {
    const act = saves();
    const seconds = new Date("2026-06-03T09:30:45").toISOString();
    const held = { name: "Ann", at: seconds, notes: "one\r\ntwo" };
    render(edit([name, at, notes], held, act));
    type(/Seen/, "2026-06-04T10:00");
    type(/Seen/, "2026-06-03T09:30");
    type(/Notes/, "one");
    type(/Notes/, "one\ntwo");
    type(/Name/, "Bea");
    expect(await sent(act)).toEqual({ name: "Bea" });
  });

  test("and is the time that someone else saved is no conflict, however it is written", () => {
    const act = saves();
    const view = render(edit([at], { at: null }, act));
    type(/Seen/, "2026-06-04T10:00");
    const typed = new Date("2026-06-04T10:00").toISOString().replace(".000Z", "Z");
    view.rerender(edit([at], { at: typed }, act));
    expect(screen.queryByText(/changed by someone else/)).toBeNull();
  });

  test("and is not an amount yet is not taken for an untouched field", () => {
    const act = saves();
    const view = render(edit([fee], { fee: null }, act));
    type(/Fee/, "12.345");
    view.rerender(edit([fee], { fee: 500 }, act));
    expect(screen.getByText(/Fee was changed by someone else/)).toBeTruthy();
  });
});

const at = { name: "at", type: "timestamp", label: "Seen" };
const notes = { name: "notes", type: "text", label: "Notes", maxLength: 5000 };
const num = { name: "num", type: "number", label: "Num" };
const int = { name: "int", type: "integer", label: "Int" };
const shown = (label: RegExp) => (screen.getByLabelText(label) as HTMLTextAreaElement).value;
const conflict = () => /changed by someone else/.test(document.body.textContent ?? "");

describe("another person's change under what is typed is said, and what is typed stays", () => {
  test.each([
    ["a number and its last digits", num, 1, "0.3", 0.1 + 0.2],
    ["a number that is too long for a double", num, "1", "5", "12345678901234567891"],
    ["the order of a JSON list", extra, [1], "[1,2]", [2, 1]],
    ["JSON null and no key", extra, { b: 1 }, '{"a":null}', {}],
    ["JSON text and number", extra, { b: 1 }, '"1"', 1],
    ["JSON false and 0", extra, { b: 1 }, "false", 0],
    ["JSON empty text and nothing", extra, { b: 1 }, '""', null],
    ["a JSON empty list and nothing", extra, { b: 1 }, "[]", null],
    ["a blank line at the end", notes, "x", "one", "one\n"],
    ["a whole number", int, 1, "7", 8],
    [
      "the next minute",
      at,
      "2026-06-01T10:00:00Z",
      "2026-06-04T10:00",
      new Date("2026-06-04T10:01").toISOString(),
    ],
  ] as [string, { name: string; label: string }, unknown, string, unknown][])(
    "%s",
    (_, column, before, mine, theirs) => {
      const act = saves();
      const label = new RegExp(column.label);
      const view = render(edit([column], { [column.name]: before }, act));
      type(label, mine);
      const kept = shown(label);
      view.rerender(edit([column], { [column.name]: theirs }, act));
      expect(conflict()).toBe(true);
      expect(shown(label)).toBe(kept);
    },
  );

  test("the hour that comes twice when clocks go back is two different hours", () => {
    const zone = process.env.TZ;
    process.env.TZ = "America/New_York";
    try {
      const act = saves();
      const view = render(edit([at], { at: "2026-06-01T10:00:00Z" }, act));
      type(/Seen/, "2026-11-01T01:30");
      view.rerender(edit([at], { at: "2026-11-01T06:30:00.000Z" }, act));
      expect(conflict()).toBe(true);
    } finally {
      if (zone === undefined) delete process.env.TZ;
      else process.env.TZ = zone;
    }
  });
});

describe("after a save, a form compares with what it saved", () => {
  const columns = [name, notes];
  test.each([
    [notes, "a", "b", "b"],
    [extra, { k: 1 }, '{"k":2}', { k: 2 }],
  ] as [{ name: string; label: string }, unknown, string, unknown][])(
    "the old value that another person puts back is shown, and is not undone ($0.name)",
    async (column, old, mine) => {
      const act = saves();
      const label = new RegExp(column.label);
      const view = render(edit([name, column], { name: "Ann", [column.name]: old }, act));
      const first = shown(label);
      type(label, mine);
      await sent(act);
      view.rerender(edit([name, column], { name: "Ann", [column.name]: old }, act));
      expect(shown(label)).toBe(first);
      expect(conflict()).toBe(false);
      type(/Name/, "Bea");
      act.mockClear();
      expect(await sent(act)).toEqual({ name: "Bea" });
    },
  );

  test("a field that the record did not take, typed on in, blames nobody", async () => {
    // Its action gives the text to a flow only, or somebody put the old value back.
    const act = saves();
    const view = render(edit(columns, { name: "Ann", notes: "a" }, act));
    type(/Notes/, "b");
    await sent(act);
    type(/Notes/, "b and more");
    view.rerender(edit(columns, { name: "Ann", notes: "a" }, act));
    expect(shown(/Notes/)).toBe("b and more");
    expect(conflict()).toBe(false);
    expect(
      screen.getByText("Notes does not hold what you saved. What you typed is kept."),
    ).toBeTruthy();
  });

  test("a third value that is read after a save is still someone else's", async () => {
    const act = saves();
    const view = render(edit(columns, { name: "Ann", notes: "a" }, act));
    type(/Notes/, "b");
    await sent(act);
    type(/Notes/, "b and more");
    view.rerender(edit(columns, { name: "Ann", notes: "z" }, act));
    expect(conflict()).toBe(true);
    expect(screen.queryByText(/does not hold what you saved/)).toBeNull();
  });

  test("a second save before the first is read back does not send it again", async () => {
    const act = saves();
    render(edit(columns, { name: "Ann", notes: "a" }, act));
    type(/Notes/, "b");
    await sent(act);
    type(/Name/, "Bea");
    act.mockClear();
    expect(await sent(act)).toEqual({ name: "Bea" });
  });

  test.each([
    [notes, "a", "b", "a", "a"],
    [extra, { k: 1 }, '{"k":2}', '{"k":1}', { k: 1 }],
  ] as [{ name: string; label: string }, unknown, string, string, unknown][])(
    "a value typed back to the old one is a change, and is sent ($0.name)",
    async (column, old, mine, back, value) => {
      const act = saves();
      const label = new RegExp(column.label);
      render(edit([column], { [column.name]: old }, act));
      type(label, mine);
      await sent(act);
      type(label, back);
      act.mockClear();
      expect(await sent(act)).toEqual({ [column.name]: value });
    },
  );

  test("a save that failed is still to be sent", async () => {
    const act = saves();
    act.mockResolvedValueOnce({ ok: false, message: "No" });
    render(edit(columns, { name: "Ann", notes: "a" }, act));
    type(/Notes/, "b");
    await sent(act);
    await screen.findByText("No");
    type(/Name/, "Bea");
    act.mockClear();
    expect(await sent(act)).toEqual({ name: "Bea", notes: "b" });
  });

  test("a save that is read back before its answer comes is over: a later change is someone else's", async () => {
    let answer: (outcome: { ok: true }) => void = () => {};
    const act = saves();
    act.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    const view = render(edit(columns, { name: "Ann", notes: "a" }, act));
    type(/Notes/, "b");
    await sent(act);
    view.rerender(edit(columns, { name: "Ann", notes: "b" }, act));
    answer({ ok: true });
    const save = screen.getByRole("button", { name: "Save" }) as HTMLButtonElement;
    await waitFor(() => expect(save.disabled).toBe(false));
    // Another person's value is read, and is the base from now on: b is a change again.
    view.rerender(edit(columns, { name: "Ann", notes: "z" }, act));
    expect(shown(/Notes/)).toBe("z");
    type(/Notes/, "b");
    act.mockClear();
    expect(await sent(act)).toEqual({ notes: "b" });
  });

  test("the page hands on a record that reads as it did before the save", async () => {
    // Built once: the hook reads again when its client is another one.
    const columns = [name, notes];
    const stored = { id: "r", name: "Ann", notes: "a" };
    const read = vi.fn(async () => ({
      inputs: { record: { shape: "record", columns, record: { ...stored } } },
    }));
    const client = { read } as never;
    const widget = { id: "form", type: "core/form", data: {} } as never;
    const none = {};
    const act = saves();
    const Page = ({ again }: { again: number }) => {
      const reading = useWidgetData({
        client,
        widget,
        reads: true,
        filterValues: none,
        refreshKey: again,
        emptyMessage: "",
      }) as unknown as { data?: WidgetViewProps["data"] };
      return reading.data ? (
        <Form
          config={{ mode: "edit", fields: [{ column: "name" }, { column: "notes" }] }}
          data={reading.data}
          size={size}
          emit={() => {}}
          building={false}
          act={act}
        />
      ) : null;
    };
    const view = render(<Page again={0} />);
    await screen.findByLabelText(/Notes/);
    type(/Notes/, "b");
    await sent(act);
    view.rerender(<Page again={1} />);
    await waitFor(() => expect(shown(/Notes/)).toBe("a"));
    expect(read).toHaveBeenCalledTimes(2);
  });
});

describe("a new record's JSON that the table starts as text", () => {
  test.each([["hello"], ["12"]])("is sent as the text %s", async (text) => {
    const act = saves();
    render(
      <Form
        config={{ mode: "create", fields: [{ column: "extra" }] }}
        data={
          {
            record: { shape: "record", columns: [{ ...extra, default: text }], record: null },
          } as never
        }
        size={size}
        emit={() => {}}
        building={false}
        act={act}
      />,
    );
    expect(shown(/More/)).toBe(JSON.stringify(text));
    // A default is what the table gives a row, so a form that sends it sends the same text.
    expect(await sent(act)).toEqual({ extra: text });
  });
});

describe("a number filter", () => {
  const set = vi.fn();
  function Bar() {
    const [values, setValues] = useState<Record<string, unknown>>({});
    return (
      <>
        <button type="button" onClick={() => setValues({})}>
          Outside
        </button>
        <button type="button" onClick={() => setValues({ n: 7 })}>
          Seven
        </button>
        <Filter
          config={{ filters: [{ name: "n", type: "number", label: "At least" }] }}
          filters={
            {
              values,
              set: (key: string, value: unknown) => {
                set(value);
                setValues({ [key]: value });
              },
              reset: () => setValues({}),
            } as never
          }
          data={{}}
          size={size}
          emit={() => {}}
          building={false}
        />
      </>
    );
  }
  const box = () => screen.getByLabelText("At least") as HTMLInputElement;
  const pause = () => act(() => vi.advanceTimersByTime(1000));

  test("is not rewritten while it is typed, and still gives way to a value from outside", () => {
    vi.useFakeTimers();
    render(<Bar />);
    fireEvent.change(box(), { target: { value: "1.0" } });
    pause();
    expect(box().value).toBe("1.0");
    expect(set.mock.calls).toEqual([[1]]);
    fireEvent.change(box(), { target: { value: "1.05" } });
    pause();
    expect(set).toHaveBeenLastCalledWith(1.05);
    fireEvent.click(screen.getByRole("button", { name: "Outside" }));
    expect(box().value).toBe("");
    // The same number as before, set from outside this time.
    fireEvent.click(screen.getByRole("button", { name: "Seven" }));
    expect(box().value).toBe("7");
  });
});
