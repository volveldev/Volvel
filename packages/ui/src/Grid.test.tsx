// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { keepAnswer } from "@volvel/widgets/internal/json";
import { afterEach, describe, expect, test, vi } from "vitest";
import { keepsKey } from "./Grid.tsx";
import { Grid, type GridColumn, parseValue, showValue } from "./index.ts";

afterEach(cleanup);

test("a field of the grid keeps the grid's keys, and lets F1 and the palette's key go on", () => {
  expect(keepsKey({ key: "ArrowDown", metaKey: false, ctrlKey: false })).toBe(true);
  expect(keepsKey({ key: "Enter", metaKey: false, ctrlKey: false })).toBe(true);
  expect(keepsKey({ key: "F1", metaKey: false, ctrlKey: false })).toBe(false);
  expect(keepsKey({ key: "k", metaKey: true, ctrlKey: false })).toBe(false);
  expect(keepsKey({ key: "K", metaKey: false, ctrlKey: true })).toBe(false);
});

const columns: GridColumn[] = [
  { name: "title", type: "text", editable: true, sortable: true, filterable: true },
  { name: "total", type: "number", editable: true, sortable: true, filterable: true },
  { name: "done", type: "boolean", editable: true },
  { name: "id", type: "uuid" },
];
const rows = [
  { id: "a", title: "First", total: 10, done: false },
  { id: "b", title: "Second", total: null, done: true },
];

describe("grid", () => {
  test("a screen reader is told rows that end at the count, with or without the filter row (TAB-39)", () => {
    for (const filtering of [false, true]) {
      const { container, unmount } = render(
        <Grid
          label="Rows of orders"
          columns={columns}
          rows={rows}
          rowKey={(r) => r.id}
          empty="None"
          navigation="grid"
          {...(filtering ? { onFilter: () => {} } : {})}
        />,
      );
      const count = Number(container.querySelector("table")?.getAttribute("aria-rowcount"));
      const indexes = Array.from(container.querySelectorAll("tbody tr")).map((row) =>
        Number(row.getAttribute("aria-rowindex")),
      );
      // The heading row, and the filter row when there is one, come before the first row.
      expect(indexes).toEqual(filtering ? [3, 4] : [2, 3]);
      expect(Math.max(...indexes)).toBe(count);
      unmount();
    }
  });

  test("with fill, the grid is the one scroller of the height left; without it, it stops at 70vh", () => {
    const grid = (fill?: boolean) => (
      <Grid
        label="Rows of orders"
        columns={columns}
        rows={rows}
        rowKey={(r) => r.id}
        empty="None"
        navigation="grid"
        {...(fill ? { fill } : {})}
      />
    );
    const { container, rerender } = render(grid());
    const box = () => container.querySelector("table")?.parentElement as HTMLElement;
    expect(box().className).toContain("max-h-[70vh]");
    expect(box().className).not.toContain("flex-1");
    rerender(grid(true));
    expect(box().className).toContain("min-h-0");
    expect(box().className).toContain("flex-1");
    expect(box().className).toContain("overflow-auto");
    expect(box().className).not.toContain("max-h-[70vh]");
    // The header row stays pinned inside it.
    expect(container.querySelector("thead")?.className).toContain("sticky");
  });

  test("shows rows, says when there are none, and marks an empty value", () => {
    const { rerender } = render(
      <Grid
        label="Rows of orders"
        columns={columns}
        rows={rows}
        rowKey={(r) => r.id}
        empty="None"
      />,
    );
    expect(screen.getByRole("table", { name: "Rows of orders" })).toBeTruthy();
    expect(screen.getByText("First")).toBeTruthy();
    expect(screen.getByText("empty")).toBeTruthy();
    rerender(
      <Grid
        label="Rows of orders"
        columns={columns}
        rows={[] as typeof rows}
        rowKey={(r) => r.id}
        empty="None"
      />,
    );
    expect(screen.getByText("None")).toBeTruthy();
  });

  test("a heading sorts, and says which way it is sorted", () => {
    const onSort = vi.fn();
    render(
      <Grid
        label="Rows"
        columns={columns}
        rows={rows}
        rowKey={(r) => r.id}
        empty="None"
        sort={{ column: "total", descending: true }}
        onSort={onSort}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /title/ }));
    expect(onSort).toHaveBeenCalledWith("title", false);
    expect(screen.getByRole("columnheader", { name: /total/ }).getAttribute("aria-sort")).toBe(
      "descending",
    );
    // A column that cannot be sorted has no button.
    expect(screen.queryByRole("button", { name: /^done/ })).toBeNull();
  });

  test("TAB-P9: a heading pressed with Shift adds to the sort, and several sorted columns say their order", async () => {
    const onSort = vi.fn();
    const sort = [
      { column: "total", descending: true },
      { column: "title", descending: false },
    ];
    render(
      <Grid
        navigation="grid"
        label="Rows"
        columns={columns}
        rows={rows}
        rowKey={(r) => r.id}
        empty="None"
        sort={sort}
        onSort={onSort}
      />,
    );
    const heading = (name: RegExp) => screen.getByRole("columnheader", { name });
    expect(heading(/total/).getAttribute("aria-sort")).toBe("descending");
    expect(heading(/title/).getAttribute("aria-sort")).toBe("ascending");
    // Which comes first is said by a number beside the arrow.
    expect(heading(/total/).textContent).toContain("1");
    expect(heading(/title/).textContent).toContain("2");
    fireEvent.click(heading(/title/), { shiftKey: true });
    expect(onSort).toHaveBeenLastCalledWith("title", true);
    fireEvent.click(heading(/total/));
    expect(onSort).toHaveBeenLastCalledWith("total", false);
    // The keyboard does the same: Shift with Enter on a heading.
    const cell = heading(/title/);
    fireEvent.focus(cell);
    fireEvent.keyDown(cell, { key: "Enter", shiftKey: true });
    expect(onSort).toHaveBeenLastCalledWith("title", true);
  });

  test("a filter is reported when it is committed", () => {
    const onFilter = vi.fn();
    render(
      <Grid
        label="Rows"
        columns={columns}
        rows={rows}
        rowKey={(r) => r.id}
        empty="None"
        onFilter={onFilter}
      />,
    );
    fireEvent.change(screen.getByLabelText("Filter by title"), { target: { value: "fir" } });
    expect(onFilter).toHaveBeenCalledWith("title", "fir");
    expect(screen.queryByLabelText("Filter by id")).toBeNull();
  });

  test("JSON with a number that a double cannot hold shows it, and is not saved with it", async () => {
    const onEdit = vi.fn(async () => undefined);
    const row = keepAnswer({
      items: [{ id: "r", extra: { id: Number("1234567890123456789") }, bare: 1e18 }],
      roundedNumbers: [
        { row: 0, column: "extra", numbers: [{ path: "/id", number: "1234567890123456789" }] },
        { row: 0, column: "bare", numbers: [{ path: "", number: "1000000000000000001" }] },
      ],
    }).items;
    render(
      <Grid
        label="Rows"
        columns={[
          { name: "extra", type: "json", editable: true },
          { name: "bare", type: "json", editable: true },
        ]}
        rows={row}
        rowKey={(r) => String(r.id)}
        empty="None"
        onEdit={onEdit}
      />,
    );
    expect(screen.getByText("1000000000000000001")).toBeTruthy();
    fireEvent.click(screen.getByText('{"id":1234567890123456789}'));
    const input = screen.getByLabelText("extra") as HTMLInputElement;
    fireEvent.input(input, { target: { value: '{"id":1234567890123456789,"a":1}' } });
    fireEvent.focusOut(input);
    expect((await screen.findByRole("alert")).textContent).toBe(
      "The number 1234567890123456789 at id has too many digits to save as a number. To save it as text, put it in quotes.",
    );
    expect(onEdit).not.toHaveBeenCalled();
  });

  test("JSON whose long numbers are not all named says so in its cell, and is not changed there", async () => {
    const onEdit = vi.fn(async () => undefined);
    const { items } = keepAnswer({
      items: [{ id: "r", extra: { id: Number("1234567890123456789") } }],
      roundedNumbers: [{ row: 0, column: "extra", numbers: [], more: true }],
    });
    render(
      <Grid
        label="Rows"
        columns={[{ name: "extra", type: "json", editable: true }]}
        rows={items}
        rowKey={(r) => String(r.id)}
        empty="None"
        onEdit={onEdit}
      />,
    );
    fireEvent.click(screen.getByText(/^Numbers here can be rounded: {/));
    const input = screen.getByLabelText("extra") as HTMLInputElement;
    expect(input.value).toMatch(/^Numbers here can be rounded: {/);
    for (const value of [input.value.replace(/: {/, ": { "), '{"a":1}']) {
      fireEvent.input(input, { target: { value } });
      fireEvent.focusOut(input);
      expect((await screen.findByRole("alert")).textContent).toMatch(
        /^This value has more long numbers than can be shown here exactly/,
      );
    }
    expect(onEdit).not.toHaveBeenCalled();
  });

  test("a cell is edited in place, as a value of the column's type", async () => {
    const onEdit = vi.fn(async () => undefined);
    render(
      <Grid
        label="Rows"
        columns={columns}
        rows={rows}
        rowKey={(r) => String(r.id)}
        empty="None"
        onEdit={onEdit}
      />,
    );
    fireEvent.click(screen.getByText("10"));
    const input = screen.getByLabelText("total") as HTMLInputElement;
    expect(input.value).toBe("10");
    fireEvent.input(input, { target: { value: "12.5" } });
    fireEvent.focusOut(input);
    await waitFor(() => expect(onEdit).toHaveBeenCalledWith(rows[0], "total", 12.5));

    // Escape leaves the value alone.
    fireEvent.click(screen.getByText("First"));
    fireEvent.input(screen.getByLabelText("title"), { target: { value: "Changed" } });
    fireEvent.keyDown(screen.getByLabelText("title"), { key: "Escape" });
    expect(onEdit).toHaveBeenCalledTimes(1);

    // A yes-or-no column is a checkbox.
    fireEvent.click(screen.getAllByRole("checkbox")[0] as HTMLElement);
    await waitFor(() => expect(onEdit).toHaveBeenCalledWith(rows[0], "done", true));
    // A column that is not editable offers nothing to press.
    expect(screen.getByText("a").closest("button")).toBeNull();
  });

  // Each grid edits a text with the same cell: the one apps show, and the one the rows screen has.
  test.each([undefined, "grid"] as const)(
    "a letter added to a text of several lines keeps its lines (#1088, navigation %s)",
    async (navigation) => {
      for (const lines of ["\n", "\r\n"]) {
        const memo = `Line one${lines}Line two`;
        const onEdit = vi.fn(async () => undefined);
        render(
          <Grid
            label="Notes"
            columns={[{ name: "memo", type: "text", editable: true }]}
            rows={[{ id: "a", memo }]}
            rowKey={(r) => String(r.id)}
            empty="None"
            onEdit={onEdit}
            {...(navigation ? { navigation } : {})}
          />,
        );
        const shown = screen.getByText(/Line one/);
        if (navigation) fireEvent.doubleClick(shown);
        else fireEvent.click(shown);
        const box = screen.getByLabelText("memo") as HTMLTextAreaElement;
        // What a browser gives after a key: the box's whole value, with one letter more.
        fireEvent.input(box, { target: { value: `${box.value.replace(/\r\n/g, "\n")}!` } });
        fireEvent.focusOut(box);
        await waitFor(() => expect(onEdit).toHaveBeenCalledTimes(1));
        expect(onEdit).toHaveBeenCalledWith(expect.anything(), "memo", `${memo}!`);
        cleanup();
      }
    },
  );

  test("a cell opened and left untouched does not write over what someone else saved meanwhile", async () => {
    const onEdit = vi.fn(async () => undefined);
    const held = { id: "a", title: "First", at: "2026-11-20T08:15:42.500Z", total: 10 };
    const grid = (row: object) => (
      <Grid
        label="Rows"
        columns={[
          { name: "title", type: "text", editable: true },
          { name: "at", type: "timestamp", editable: true },
          { name: "total", type: "number", editable: true },
        ]}
        rows={[{ ...held, ...row }]}
        rowKey={(r) => String(r.id)}
        empty="None"
        onEdit={onEdit}
      />
    );
    const other = { title: "Theirs", at: "2026-12-01T09:00:00.000Z", total: 11 };
    for (const name of ["title", "at", "total"] as const) {
      const { rerender } = render(grid({}));
      const cell = screen.getAllByTitle("Change this value")[Object.keys(other).indexOf(name)];
      fireEvent.click(cell as HTMLElement);
      const box = screen.getByLabelText(name);
      rerender(grid(other));
      fireEvent.focusOut(box);
      expect(screen.queryByLabelText(name)).toBeNull();
      cleanup();
    }
    expect(onEdit).not.toHaveBeenCalled();
  });

  test("in a text, Shift and Enter is a line more, and Enter saves", async () => {
    const onEdit = vi.fn(async () => undefined);
    render(
      <Grid
        label="Rows"
        columns={columns}
        rows={rows}
        rowKey={(r) => String(r.id)}
        empty="None"
        onEdit={onEdit}
      />,
    );
    fireEvent.click(screen.getByText("First"));
    const box = screen.getByLabelText("title");
    // Not prevented: the browser adds the line.
    expect(fireEvent.keyDown(box, { key: "Enter", shiftKey: true })).toBe(true);
    fireEvent.input(box, { target: { value: "First\nand more" } });
    expect(onEdit).not.toHaveBeenCalled();
    fireEvent.keyDown(box, { key: "Enter" });
    await waitFor(() => expect(onEdit).toHaveBeenCalledWith(rows[0], "title", "First\nand more"));
    expect(onEdit).toHaveBeenCalledTimes(1);
  });

  test("text that is not the column's type, or a save that is refused, is explained in the cell", async () => {
    const onEdit = vi.fn(async () => {
      throw new Error("Another row already has this title.");
    });
    render(
      <Grid
        label="Rows"
        columns={columns}
        rows={rows}
        rowKey={(r) => String(r.id)}
        empty="None"
        onEdit={onEdit}
      />,
    );
    fireEvent.click(screen.getByText("10"));
    fireEvent.input(screen.getByLabelText("total"), { target: { value: "lots" } });
    fireEvent.focusOut(screen.getByLabelText("total"));
    expect((await screen.findByRole("alert")).textContent).toBe("Enter a number.");
    expect(onEdit).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByLabelText("total"), { key: "Escape" });

    fireEvent.click(screen.getByText("First"));
    fireEvent.input(screen.getByLabelText("title"), { target: { value: "Second" } });
    fireEvent.focusOut(screen.getByLabelText("title"));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Another row already has this title.",
    );
  });

  test("a moment that does not exist is refused, with a zone as without one", () => {
    const said = "Enter a date and time that exists, such as 2026-06-01 09:00.";
    for (const typed of [
      "2026-02-31T09:00Z",
      "2026-02-29T23:30:00.5-05:00",
      "2026-04-31 09:00+02:00",
      "2026-03-01T24:00Z",
      "2026-02-31 09:00",
    ])
      expect(() => parseValue("timestamp", typed), typed).toThrow(said);
    // One that exists is the instant it says, also where its zone puts it on another day.
    expect(parseValue("timestamp", "2028-02-29T23:30:00.5-05:00")).toBe("2028-03-01T04:30:00.500Z");
    expect(parseValue("timestamp", "2026-02-28 09:00z")).toBe("2026-02-28T09:00:00.000Z");
  });

  test("values are parsed and shown by type", () => {
    expect(parseValue("integer", " 42 ")).toBe(42);
    expect(() => parseValue("integer", "4.2")).toThrow("Enter a whole number.");
    for (const type of ["integer", "number"]) {
      expect(() => parseValue(type, "12345678901234567891")).toThrow(
        "This number has too many digits to save as you typed it.",
      );
    }
    expect(parseValue("boolean", "Yes")).toBe(true);
    expect(parseValue("boolean", "no")).toBe(false);
    expect(parseValue("json", '{"a":1}')).toEqual({ a: 1 });
    expect(() => parseValue("json", "{")).toThrow("Enter valid JSON.");
    expect(parseValue("text", "")).toBeNull();
    expect(parseValue("text", " kept as typed ")).toBe(" kept as typed ");
    expect(showValue("boolean", false)).toBe("No");
    expect(showValue("json", { a: 1 })).toBe('{"a":1}');
    expect(showValue("number", null)).toBe("");
  });
});

describe("grid navigation (the WAI-ARIA grid pattern)", () => {
  const flush = () => new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
  const mount = (more: Partial<Parameters<typeof Grid>[0]> = {}) => {
    const onEdit = vi.fn(async () => {});
    const onSort = vi.fn();
    const onCheck = vi.fn();
    render(
      <Grid
        navigation="grid"
        label="Rows of orders"
        columns={columns}
        rows={rows}
        rowKey={(r) => String(r.id)}
        empty="None"
        onEdit={onEdit}
        onSort={onSort}
        checked={new Set<string>()}
        onCheck={onCheck}
        {...more}
      />,
    );
    return { onEdit, onSort, onCheck, grid: screen.getByRole("grid", { name: "Rows of orders" }) };
  };

  test("the grid is one tab stop, and arrow keys move between its cells", async () => {
    const { grid } = mount();
    const stops = grid.querySelectorAll('[tabindex="0"]');
    expect(stops).toHaveLength(1);
    const first = stops[0] as HTMLElement;
    expect(first.textContent).toBe("First");
    first.focus();
    fireEvent.keyDown(first, { key: "ArrowRight" });
    await flush();
    expect(document.activeElement?.textContent).toBe("10");
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "ArrowDown" });
    await flush();
    expect(document.activeElement?.textContent).toBe("empty");
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Home" });
    await flush();
    expect(document.activeElement?.querySelector("input[type=checkbox]")).toBeTruthy();
    // Still one tab stop, wherever focus has gone.
    expect(grid.querySelectorAll('[tabindex="0"]')).toHaveLength(1);
  });

  test("Enter edits a cell, Escape puts back what was there and keeps focus on it", async () => {
    const { grid, onEdit } = mount();
    const cell = grid.querySelector('[tabindex="0"]') as HTMLElement;
    cell.focus();
    fireEvent.keyDown(cell, { key: "Enter" });
    const input = (await screen.findByRole("textbox", { name: "title" })) as HTMLInputElement;
    expect(input.value).toBe("First");
    fireEvent.change(input, { target: { value: "Changed" } });
    fireEvent.keyDown(input, { key: "Escape" });
    await flush();
    expect(screen.queryByRole("textbox", { name: "title" })).toBeNull();
    expect(onEdit).not.toHaveBeenCalled();
    expect(document.activeElement?.textContent).toBe("First");
    // F2 edits too, and Enter in the field saves.
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "F2" });
    const again = (await screen.findByRole("textbox", { name: "title" })) as HTMLInputElement;
    fireEvent.change(again, { target: { value: "Renamed" } });
    fireEvent.keyDown(again, { key: "Enter" });
    fireEvent.blur(again);
    await waitFor(() => expect(onEdit).toHaveBeenCalledWith(rows[0], "title", "Renamed"));
  });

  test("a cell opened while another is saved keeps what is typed in it (#1088)", async () => {
    let saved: () => void = () => {};
    const { grid } = mount({ onEdit: () => new Promise<void>((done) => (saved = done)) });
    const cell = (at: string) => grid.querySelector(`[data-cell="${at}"]`) as HTMLElement;
    fireEvent.doubleClick(cell("1:1"));
    const first = await screen.findByRole("textbox", { name: "title" });
    fireEvent.change(first, { target: { value: "Changed" } });
    fireEvent.blur(first);
    fireEvent.doubleClick(cell("2:1"));
    const second = cell("2:1").querySelector("textarea") as HTMLTextAreaElement;
    second.focus();
    fireEvent.change(second, { target: { value: "typed meanwhile" } });
    await act(async () => saved());
    await flush();
    expect(cell("2:1").querySelector("textarea")?.value).toBe("typed meanwhile");
    expect(document.activeElement).toBe(second);
  });

  test("a press in the text box of a cell does not choose its row", async () => {
    const onSelect = vi.fn();
    const { grid } = mount({ onSelect });
    fireEvent.doubleClick(grid.querySelector('[data-cell="1:1"]') as HTMLElement);
    fireEvent.click(await screen.findByRole("textbox", { name: "title" }));
    expect(onSelect).not.toHaveBeenCalled();
  });

  test("a text typed back to what it was does not undo another person's change", async () => {
    const onEdit = vi.fn(async () => {});
    const at = (title: string) => (
      <Grid
        navigation="grid"
        label="Rows of orders"
        columns={columns}
        rows={[{ ...rows[0], title }]}
        rowKey={() => "a"}
        empty="None"
        onEdit={onEdit}
      />
    );
    const { rerender } = render(at("First"));
    fireEvent.doubleClick(screen.getByText("First"));
    const box = screen.getByRole("textbox", { name: "title" });
    fireEvent.change(box, { target: { value: "First!" } });
    rerender(at("Theirs"));
    fireEvent.change(box, { target: { value: "First" } });
    fireEvent.blur(box);
    await flush();
    expect(onEdit).not.toHaveBeenCalled();
    expect(screen.getByText("Theirs")).toBeTruthy();
  });

  test("a yes/no cell toggles on Enter and on a double-click, and says why a refusal failed (A2-05)", async () => {
    const onEdit = vi.fn(async () => {
      throw new Error("Not allowed.");
    });
    const { grid } = mount({ onEdit });
    const cell = grid.querySelector('[data-cell="1:3"]') as HTMLElement;
    fireEvent.doubleClick(cell);
    await waitFor(() => expect(onEdit).toHaveBeenCalledWith(rows[0], "done", true));
    expect((await screen.findByRole("alert")).textContent).toBe("Not allowed.");
    cell.focus();
    fireEvent.keyDown(cell, { key: "Enter" });
    await waitFor(() => expect(onEdit).toHaveBeenCalledTimes(2));
    expect(cell.querySelector("input")).toBeNull();
  });

  test("Space checks a row, and Enter on a heading sorts by it", async () => {
    const { grid, onCheck, onSort } = mount();
    const cell = grid.querySelector('[tabindex="0"]') as HTMLElement;
    cell.focus();
    fireEvent.keyDown(cell, { key: " " });
    expect(onCheck).toHaveBeenCalledWith(new Set(["a"]));
    fireEvent.keyDown(cell, { key: "ArrowUp" });
    await flush();
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Enter" });
    expect(onSort).toHaveBeenCalledWith("title", false);
  });
});
