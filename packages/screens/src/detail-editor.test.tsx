// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { RecordData } from "@volvel/widgets";
import { afterEach, describe, expect, test, vi } from "vitest";
import { DetailView } from "../../widgets-core/views/detail.tsx";

afterEach(cleanup);

// A field of a record opens in its place as text. What the text cannot say of the value must not
// be saved over it, so an editor that nobody typed in saves nothing.

const columns = [
  { name: "number", type: "text", label: "Number" },
  { name: "price", type: "number", label: "Price", description: "In cents." },
  // A price of one piece: in dollars, with parts of a cent.
  { name: "each", type: "number", label: "Each", description: "In dollars." },
  { name: "share", type: "number", label: "Share" },
  { name: "meter", type: "number", label: "Meter" },
  { name: "due", type: "date", label: "Due" },
  { name: "paid", type: "boolean", label: "Paid" },
  { name: "state", type: "enum", label: "State", values: [{ value: "open" }, { value: "done" }] },
  { name: "tags", type: "enum_list", label: "Tags", values: [{ value: "a" }, { value: "b" }] },
];
const held = {
  id: "1",
  number: "INV-1",
  price: 1234.5,
  each: 0.0125,
  share: 0.12345678901234,
  // More digits than a number of the browser holds: the server gives it as text.
  meter: "1234567890.12345678901",
  due: "2026-03-09",
  paid: true,
  state: "archived",
  // "old" was offered once. The row holds it still.
  tags: ["old", "b"],
};

const draw = (record: Record<string, unknown> = held) => {
  const act = vi.fn(async (_where: string, _what: unknown) => ({ ok: true as const }));
  const data = { shape: "record", columns, record } as unknown as RecordData;
  render(
    <DetailView
      config={{
        heading: "number",
        edit: true,
        fields: columns.map(({ name }) =>
          name === "share" ? { column: name, format: { style: "percent" } } : { column: name },
        ),
      }}
      data={{ record: data }}
      size={{ w: 12, h: 8, narrow: false }}
      emit={() => {}}
      building={false}
      act={act}
    />,
  );
  return act;
};
const open = (label: string) => {
  fireEvent.click(screen.getByRole("button", { name: new RegExp(`^Edit ${label}`) }));
  return screen.getByLabelText(label);
};
const closed = (label: string) =>
  waitFor(() =>
    expect(screen.getByRole("button", { name: new RegExp(`^Edit ${label}`) })).toBeTruthy(),
  );
const sent = (act: ReturnType<typeof draw>) => act.mock.calls.map((call) => call[1]);

test.each([
  ["Meter", "This number has too many digits to save as you typed it."],
  ["Price", "This amount has too many digits to save as you typed it."],
])(
  "%s with too many digits is refused, with the reason, and the text stays",
  async (label, why) => {
    const act = draw();
    const box = open(label) as HTMLInputElement;
    fireEvent.change(box, { target: { value: "12345678901234567890.5" } });
    fireEvent.keyDown(box, { key: "Enter" });
    await screen.findByText(why);
    expect(sent(act)).toEqual([]);
    expect(box.value).toBe("12345678901234567890.5");
  },
);

describe("an editor nobody typed in saves nothing", () => {
  test.each([["Price"], ["Each"], ["Share"], ["Meter"], ["Due"], ["Paid"], ["State"], ["Number"]])(
    "%s, opened and closed with Enter",
    async (label) => {
      const act = draw();
      fireEvent.keyDown(open(label), { key: "Enter" });
      await closed(label);
      expect(sent(act)).toEqual([]);
    },
  );

  test("a price of more than 15 digits is not read as dollars", async () => {
    const act = draw({ ...held, price: "12345678901234567.5" });
    fireEvent.keyDown(open("Price"), { key: "Enter" });
    await closed("Price");
    expect(sent(act)).toEqual([]);
  });

  test("a list, saved with nothing ticked anew, keeps a value that is no longer offered", async () => {
    const act = draw();
    open("Tags");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await closed("Tags");
    expect(sent(act)).toEqual([]);
  });

  test("a price that was opened and left is not sent with a change of another field", async () => {
    const act = draw();
    fireEvent.blur(open("Price"));
    fireEvent.change(open("Number"), { target: { value: "INV-2" } });
    fireEvent.keyDown(screen.getByLabelText("Number"), { key: "Enter" });
    await closed("Number");
    expect(sent(act)).toEqual([{ record: "1", inputs: { number: "INV-2" } }]);
  });
});

describe("a change is saved, and only that change", () => {
  test("a price typed anew is saved, and one typed back to what was shown is not", async () => {
    const act = draw();
    const box = open("Price") as HTMLInputElement;
    const shown = box.value;
    fireEvent.change(box, { target: { value: "20" } });
    fireEvent.change(box, { target: { value: shown } });
    fireEvent.keyDown(box, { key: "Enter" });
    await closed("Price");
    expect(sent(act)).toEqual([]);
    fireEvent.change(open("Price"), { target: { value: "20" } });
    fireEvent.keyDown(screen.getByLabelText("Price"), { key: "Enter" });
    await closed("Price");
    expect(sent(act)).toEqual([{ record: "1", inputs: { price: 2000 } }]);
  });

  test("a field emptied is saved as no value", async () => {
    const act = draw();
    fireEvent.change(open("Meter"), { target: { value: "" } });
    fireEvent.keyDown(screen.getByLabelText("Meter"), { key: "Enter" });
    await closed("Meter");
    expect(sent(act)).toEqual([{ record: "1", inputs: { meter: null } }]);
  });
});

describe("the line breaks of a text", () => {
  // What a browser gives after a key: the box's whole value, with one letter more.
  const more = (box: HTMLElement) => {
    const { value } = box as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: `${value.replace(/\r\n/g, "\n")}!` } });
  };

  test.each(["\n", "\r\n"])("a letter added keeps the others as they are: %j", async (lines) => {
    const number = `Line one${lines}Line two`;
    const act = draw({ ...held, number });
    const box = open("Number");
    more(box);
    fireEvent.keyDown(box, { key: "Enter" });
    await waitFor(() => expect(sent(act)).toHaveLength(1));
    expect(sent(act)[0]).toMatchObject({ inputs: { number: `${number}!` } });
  });

  test("a letter added and taken away again saves nothing", async () => {
    const act = draw({ ...held, number: "Line one\r\nLine two" });
    const box = open("Number");
    more(box);
    fireEvent.change(box, { target: { value: "Line one\nLine two" } });
    fireEvent.keyDown(box, { key: "Enter" });
    await closed("Number");
    expect(sent(act)).toEqual([]);
  });
});
