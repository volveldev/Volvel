// @vitest-environment happy-dom

// What a record holds, and what a person is typing, stay as they are while something else is
// changed: a choice that is no longer offered, JSON that is text, and a number half typed.

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { WidgetViewProps } from "@volvel/widgets";
import { corePack } from "@volvel/widgets-core/views";
import { type ReactNode, useState } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";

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

  test("nobody typed in takes the new value", () => {
    const act = saves();
    const view = render(edit([extra], { extra: { a: 1 } }, act));
    view.rerender(edit([extra], { extra: { b: 2 } }, act));
    expect((screen.getByLabelText(/More/) as HTMLTextAreaElement).value).toContain('"b": 2');
    expect(screen.queryByText(/changed by someone else/)).toBeNull();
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
