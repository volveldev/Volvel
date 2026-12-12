// @vitest-environment happy-dom

// A table's readers filter it by a column and put its columns in another order (#731): the
// filter under a heading, what is set seen above the table, nothing matching, the filters
// asked of the server when the rows come a page at a time, and the order kept for the person.

import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  within,
} from "@testing-library/react";
import type { PageWidget } from "@volvel/manifest";
import type { ColumnFilter, RowsData, WidgetViewProps } from "@volvel/widgets";
import { corePack } from "@volvel/widgets-core/views";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { PageDataClient } from "./types.ts";
import { useWidgetData } from "./useWidgetData.ts";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const col = (name: string, type = "text", label = name, more: object = {}) => ({
  name,
  type,
  label,
  ...more,
});
const columns = [
  col("id", "uuid", "Id"),
  col("client", "text", "Client"),
  col("fee", "number", "Fee"),
  col("status", "enum", "Status", {
    values: [
      { value: "paid", label: "Paid" },
      { value: "due", label: "Due" },
    ],
  }),
  col("on", "date", "On"),
];
const rowsOf = [
  { id: "a", client: "Eva Lind", fee: 30, status: "paid", on: "2026-05-01" },
  { id: "b", client: "Bo Berg", fee: 10, status: "due", on: "2026-05-03" },
  { id: "c", client: "Evan Ross", fee: 20, status: "due", on: "2026-05-05" },
];
const View = corePack.views["core/table"] as unknown as (props: WidgetViewProps) => React.ReactNode;

function table(
  over: Partial<RowsData> = {},
  config: Record<string, unknown> = {},
  extra: Partial<WidgetViewProps> = {},
) {
  return render(
    <View
      config={{
        columns: [{ column: "client" }, { column: "fee" }, { column: "status" }, { column: "on" }],
        ...config,
      }}
      data={{ rows: { shape: "rows", columns, rows: rowsOf, ...over } }}
      size={{ w: 12, h: 8, narrow: false }}
      emit={() => {}}
      building={false}
      {...extra}
    />,
  );
}

const bodyCells = (at: number) =>
  within(screen.getAllByRole("rowgroup")[1] as HTMLElement)
    .getAllByRole("row")
    .map((row) => within(row).getAllByRole("cell")[at]?.textContent);

const headings = () =>
  within(screen.getAllByRole("rowgroup")[0] as HTMLElement)
    .getAllByRole("columnheader")
    .map((head) => head.getAttribute("data-column-head"));

describe("filters by column", () => {
  test("each column that takes one has a filter on its heading", () => {
    table();
    for (const name of ["Client", "Fee", "Status", "On"])
      expect(screen.getByRole("button", { name: `Filter by ${name}` })).toBeTruthy();
  });

  test("text waits until typing pauses, then narrows the rows that are all here", () => {
    vi.useFakeTimers();
    table();
    fireEvent.click(screen.getByRole("button", { name: "Filter by Client" }));
    fireEvent.change(screen.getByLabelText("Client contains"), { target: { value: "eva" } });
    // Not yet: a filter is asked for once typing pauses.
    expect(bodyCells(0)).toHaveLength(3);
    act(() => vi.advanceTimersByTime(300));
    expect(bodyCells(0)).toEqual(["Eva Lind", "Evan Ross"]);
    // What is set is seen without opening anything, and lit on its heading.
    expect(screen.getByText("Client contains “eva”")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Filter by Client, set" })).toBeTruthy();
    expect(screen.getByText("2 of 3 rows")).toBeTruthy();
  });

  test("a set filter is cleared from the row above the table", () => {
    const filterBy = vi.fn();
    table({ filterBy, filtered: [{ column: "client", op: "contains", value: "eva" }] });
    expect(bodyCells(0)).toEqual(["Eva Lind", "Evan Ross"]);
    fireEvent.click(screen.getByRole("button", { name: "Clear: Client contains “eva”" }));
    expect(filterBy).toHaveBeenCalledWith([]);
  });

  test("numbers and days are from and to, both included, and a few values are picked", () => {
    const filtered: ColumnFilter[] = [
      { column: "fee", op: "between", value: [10, 20] },
      { column: "on", op: "gte", value: "2026-05-03" },
      { column: "status", op: "in", value: ["due"] },
    ];
    table({ filterBy: () => {}, filtered });
    expect(bodyCells(0)).toEqual(["Bo Berg", "Evan Ross"]);
    expect(screen.getByText("Fee from 10 to 20")).toBeTruthy();
    expect(screen.getByText("Status is Due")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Clear all" })).toBeTruthy();
  });

  test("a status is picked from its values", () => {
    const filterBy = vi.fn();
    table({ filterBy, filtered: [] });
    fireEvent.click(screen.getByRole("button", { name: "Filter by Status" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Paid" }));
    expect(filterBy).toHaveBeenLastCalledWith([{ column: "status", op: "in", value: ["paid"] }]);
  });

  test("nothing matching says so, with Clear, and keeps the headings", () => {
    const filterBy = vi.fn();
    table({ filterBy, filtered: [{ column: "client", op: "contains", value: "zed" }] });
    expect(screen.getByText("No rows match these filters")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Filter by Client, set" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(filterBy).toHaveBeenCalledWith([]);
  });

  test("rows the server filtered are not filtered again, and a read on its way says so", () => {
    const filtered: ColumnFilter[] = [{ column: "client", op: "contains", value: "zed" }];
    table({ filterBy: () => {}, filtered, filteredOnServer: true, total: 120, more: () => {} });
    // The server's answer stands: its rows are what match, and its count is of them.
    expect(bodyCells(0)).toHaveLength(3);
    expect(screen.getByText("120 rows")).toBeTruthy();
    cleanup();
    table({ filterBy: () => {}, filtered, filtering: true, more: () => {} });
    expect(screen.getByText("Filtering…")).toBeTruthy();
    expect(screen.queryByText("No rows match these filters")).toBeNull();
  });

  test("an author who turned them off gives no filter", () => {
    table({}, { filterByColumn: false });
    expect(screen.queryByRole("button", { name: /^Filter by/ })).toBeNull();
  });

  test("on a phone, one Filter button chooses the column", () => {
    render(
      <View
        config={{ columns: [{ column: "client" }, { column: "fee" }] }}
        data={{ rows: { shape: "rows", columns, rows: rowsOf } }}
        size={{ w: 4, h: 8, narrow: true }}
        emit={() => {}}
        building={false}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Filter" }));
    expect(screen.getByLabelText("Column")).toBeTruthy();
    expect(screen.getByLabelText("Client contains")).toBeTruthy();
  });
});

describe("rearranging columns", () => {
  test("the person's order is drawn, and the author's changes since are taken in", () => {
    // `on` was added by the author after the order was kept, and `gone` removed.
    table({}, {}, { columns: { order: ["status", "client", "gone", "fee"], set: () => {} } });
    expect(headings()).toEqual(["status", "client", "fee", "on"]);
  });

  test("Alt and an arrow moves a column, and says where it went", () => {
    const set = vi.fn();
    table({}, {}, { columns: { order: undefined, set } });
    const fee = screen.getAllByRole("columnheader")[1] as HTMLElement;
    fireEvent.keyDown(within(fee).getAllByRole("button")[0] as HTMLElement, {
      key: "ArrowLeft",
      altKey: true,
    });
    expect(set).toHaveBeenCalledWith(["fee", "client", "status", "on"]);
    expect(screen.getByText("Fee moved to column 1 of 4")).toBeTruthy();
  });

  test("moving back to the author's order keeps nothing", () => {
    const set = vi.fn();
    table({}, {}, { columns: { order: ["fee", "client", "status", "on"], set } });
    const fee = screen.getAllByRole("columnheader")[0] as HTMLElement;
    fireEvent.keyDown(within(fee).getAllByRole("button")[0] as HTMLElement, {
      key: "ArrowRight",
      altKey: true,
    });
    expect(set).toHaveBeenCalledWith(undefined);
  });

  test("a column is dragged to a drop marker", () => {
    const set = vi.fn();
    table({}, {}, { columns: { order: undefined, set } });
    const [client, , status] = screen.getAllByRole("columnheader") as HTMLElement[];
    const transfer = { setData: () => {}, effectAllowed: "" };
    fireEvent.dragStart(client as HTMLElement, { dataTransfer: transfer });
    fireEvent.dragOver(status as HTMLElement, { dataTransfer: transfer, clientX: 0 });
    expect(document.querySelector("[data-drop-marker]")).toBeTruthy();
    fireEvent.drop(status as HTMLElement, { dataTransfer: transfer });
    expect(set).toHaveBeenCalledWith(["fee", "client", "status", "on"]);
  });

  test("an author who turned it off gives no menu and no drag", () => {
    table({}, { rearrangeColumns: false }, { columns: { order: ["fee"], set: () => {} } });
    expect(screen.queryByRole("button", { name: "Client column" })).toBeNull();
    expect(headings()).toEqual(["client", "fee", "status", "on"]);
    expect(screen.getAllByRole("columnheader")[0]?.getAttribute("draggable")).toBeNull();
  });

  test("on a phone, the order sets which fields come first", () => {
    render(
      <View
        config={{ columns: [{ column: "client" }, { column: "fee" }] }}
        data={{ rows: { shape: "rows", columns, rows: rowsOf } }}
        size={{ w: 4, h: 8, narrow: true }}
        emit={() => {}}
        building={false}
        columns={{ order: ["fee", "client"], set: () => {} }}
      />,
    );
    // The first column is the title of each row.
    expect(document.querySelector("li strong")?.textContent).toBe("30");
  });
});

describe("filters asked of the server", () => {
  const widget: PageWidget = {
    id: "list",
    type: "core/table",
    at: { x: 0, y: 0, w: 12, h: 6 },
    data: { rows: { source: { visual: { table: "visits" } } } },
  };
  let asked: { filter?: string | undefined }[];
  const client = (paged: boolean): PageDataClient => ({
    read: vi.fn(async (_widget, _filters, options = {}) => {
      asked.push({ filter: options.filter });
      return {
        inputs: {
          rows: {
            shape: "rows" as const,
            columns,
            rows: rowsOf,
            ...(paged ? { next: "25", total: 200 } : {}),
          },
        },
      };
    }),
  });
  beforeEach(() => {
    asked = [];
  });
  const hook = (paged: boolean, filters: readonly ColumnFilter[] | undefined) => {
    // One client for every render: a new one is a new source, read again.
    const reader = client(paged);
    return renderHook(
      ({ columnFilters }) =>
        useWidgetData({
          client: reader,
          widget,
          reads: true,
          filterValues: {},
          refreshKey: 0,
          emptyMessage: "Nothing",
          columnFilters,
          onColumnFilters: () => {},
        }),
      { initialProps: { columnFilters: filters } },
    );
  };
  const eva: ColumnFilter[] = [{ column: "client", op: "contains", value: "eva" }];

  test("rows that are all here are filtered by the view, not asked again", async () => {
    const { result, rerender } = hook(false, undefined);
    await vi.waitFor(() => expect(result.current.state.status).toBe("ready"));
    rerender({ columnFilters: eva });
    await act(async () => {});
    expect(asked).toEqual([{ filter: undefined }]);
    const rows = result.current.data.rows as RowsData;
    expect(rows.filtered).toEqual(eva);
    expect(rows.filteredOnServer).toBeUndefined();
  });

  test("rows that come a page at a time are filtered by the server, and say so until it answers", async () => {
    const { result, rerender } = hook(true, undefined);
    await vi.waitFor(() => expect(result.current.state.status).toBe("ready"));
    rerender({ columnFilters: eva });
    expect((result.current.data.rows as RowsData).filtering).toBe(true);
    await vi.waitFor(() =>
      expect((result.current.data.rows as RowsData).filteredOnServer).toBe(true),
    );
    expect(asked.at(-1)).toEqual({ filter: JSON.stringify(eva) });
    expect((result.current.data.rows as RowsData).filtering).toBeUndefined();
  });

  test("filters a link set are asked of the server from the first read", async () => {
    const { result } = hook(false, eva);
    await vi.waitFor(() => expect(result.current.state.status).toBe("ready"));
    expect(asked).toEqual([{ filter: JSON.stringify(eva) }]);
  });
});
