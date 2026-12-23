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
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { PageView } from "./PageView.tsx";
import { type PageDataClient, viewRegistry } from "./types.ts";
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

describe("a range typed the wrong way round", () => {
  test("is said at the field and not asked, and the table keeps the filter it has", () => {
    const filterBy = vi.fn();
    table({ filterBy, filtered: [{ column: "fee", op: "gte", value: 50 }] });
    fireEvent.click(screen.getByRole("button", { name: "Filter by Fee, set" }));
    const to = screen.getByLabelText("Fee to") as HTMLInputElement;
    // On the way to 100: 1 is before the 50 it starts from.
    fireEvent.change(to, { target: { value: "1" } });
    expect(filterBy).not.toHaveBeenCalled();
    expect(to.value).toBe("1");
    expect(screen.getByText("The start is after the end.")).toBeTruthy();
    fireEvent.change(to, { target: { value: "100" } });
    expect(filterBy).toHaveBeenLastCalledWith([{ column: "fee", op: "between", value: [50, 100] }]);
  });

  test("Clear takes off what was typed too", () => {
    const Kept = () => {
      const [filtered, filterBy] = useState<readonly ColumnFilter[]>([
        { column: "fee", op: "gte", value: 50 },
      ]);
      return (
        <View
          config={{ columns: [{ column: "fee" }] }}
          data={{ rows: { shape: "rows", columns, rows: rowsOf, filterBy, filtered } }}
          size={{ w: 12, h: 8, narrow: false }}
          emit={() => {}}
          building={false}
        />
      );
    };
    render(<Kept />);
    fireEvent.click(screen.getByRole("button", { name: "Filter by Fee, set" }));
    fireEvent.change(screen.getByLabelText("Fee to"), { target: { value: "1" } });
    const popover = screen.getByLabelText("Fee to").closest("[role=dialog]") as HTMLElement;
    fireEvent.click(within(popover).getByRole("button", { name: "Clear" }));
    expect((screen.getByLabelText("Fee to") as HTMLInputElement).value).toBe("");
    expect(screen.queryByText("The start is after the end.")).toBeNull();
  });
});

describe("money", () => {
  const cents = [
    { id: "a", fee: 500 },
    { id: "b", fee: 12000 },
  ];
  const Fees = ({ format, more = {} }: { format?: object; more?: object }) => {
    const [filtered, filterBy] = useState<readonly ColumnFilter[]>([]);
    return (
      <>
        <output>{JSON.stringify(filtered)}</output>
        <View
          config={{ columns: [{ column: "fee", ...(format ? { format } : {}) }] }}
          data={{
            rows: {
              shape: "rows",
              columns: [col("id", "uuid", "Id"), col("fee", "integer", "Fee", more)],
              rows: cents,
              filterBy,
              filtered,
            },
          }}
          size={{ w: 12, h: 8, narrow: false }}
          emit={() => {}}
          building={false}
        />
      </>
    );
  };
  const asked = () => JSON.parse(document.querySelector("output")?.textContent as string);
  const from = (typed: string) =>
    fireEvent.change(screen.getByLabelText("Fee from"), { target: { value: typed } });

  test.each([
    ["the widget's format", { format: { style: "currency", currency: "USD", minorUnits: true } }],
    ["what its table says it holds", { more: { description: "What is owed, in cents." } }],
  ])("kept in cents is filtered as it is shown, by %s", (_name, props) => {
    render(<Fees {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "Filter by Fee" }));
    from("100");
    expect(asked()).toEqual([{ column: "fee", op: "gte", value: 10000 }]);
    expect(bodyCells(0)).toEqual(["$120.00"]);
    expect(screen.getByText("Fee from $100.00")).toBeTruthy();
    expect((screen.getByLabelText("Fee from") as HTMLInputElement).value).toBe("100");
    from("19.99");
    expect(asked()).toEqual([{ column: "fee", op: "gte", value: 1999 }]);
    // Not an amount: said, and the table stays as it was.
    from("19.999");
    expect(asked()).toEqual([{ column: "fee", op: "gte", value: 1999 }]);
  });

  test("kept in whole units is not multiplied", () => {
    render(<Fees format={{ style: "currency", currency: "EUR" }} />);
    fireEvent.click(screen.getByRole("button", { name: "Filter by Fee" }));
    from("600");
    expect(asked()).toEqual([{ column: "fee", op: "gte", value: 600 }]);
    expect(screen.getByText("Fee from €600.00")).toBeTruthy();
  });
});

describe("a percentage", () => {
  test.each([
    ["25", 0.25, "Share from 25%"],
    ["12.345", 0.12345, "Share from 12.345%"],
    ["7", 0.07, "Share from 7%"],
  ])("is typed as it is shown: %s", (typed, kept, words) => {
    const Shares = () => {
      const [filtered, filterBy] = useState<readonly ColumnFilter[]>([]);
      return (
        <>
          <output>{JSON.stringify(filtered)}</output>
          <View
            config={{ columns: [{ column: "share", format: { style: "percent" } }] }}
            data={{
              rows: {
                shape: "rows",
                columns: [col("id", "uuid", "Id"), col("share", "number", "Share")],
                rows: [
                  { id: "a", share: 0.05 },
                  { id: "b", share: 0.5 },
                ],
                filterBy,
                filtered,
              },
            }}
            size={{ w: 12, h: 8, narrow: false }}
            emit={() => {}}
            building={false}
          />
        </>
      );
    };
    render(<Shares />);
    fireEvent.click(screen.getByRole("button", { name: "Filter by Share" }));
    const box = screen.getByLabelText("Share from (%)") as HTMLInputElement;
    fireEvent.change(box, { target: { value: typed } });
    expect(JSON.parse(document.querySelector("output")?.textContent as string)).toEqual([
      { column: "share", op: "gte", value: kept },
    ]);
    expect(bodyCells(0)).toEqual(["50%"]);
    expect(screen.getByText(words)).toBeTruthy();
    expect(box.value).toBe(typed);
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

describe("a filter the server refuses", () => {
  const tables: PageWidget[] = [
    {
      id: "t",
      type: "core/table",
      at: { x: 0, y: 0, w: 12, h: 6 },
      data: { rows: { source: { visual: { table: "visits" } } } },
    },
  ];
  const refusing = (bare = true): PageDataClient => ({
    read: async (_widget, _filters, options = {}) => {
      if (options.filter) throw new Error("A value does not fit its column.");
      if (!bare) throw new Error("The instance cannot be reached.");
      return {
        inputs: { rows: { shape: "rows", columns, rows: rowsOf, next: "25", total: 200 } },
      };
    },
  });
  const fee: ColumnFilter = { column: "fee", op: "gte", value: 1.5 };
  const Page = ({ client, start }: { client: PageDataClient; start: readonly ColumnFilter[] }) => {
    const [value, setValue] = useState<Record<string, readonly ColumnFilter[]>>({ t: start });
    return (
      <>
        <button type="button" onClick={() => setValue({ t: [fee] })}>
          Set it
        </button>
        <PageView
          registry={registry}
          widgets={tables}
          filters={[]}
          client={client}
          filterValues={{}}
          onFilterValues={() => {}}
          columnFilters={{ value, set: (id, next) => setValue({ [id]: next }) }}
        />
      </>
    );
  };
  const registry = viewRegistry(corePack);

  test("keeps the headings and the filter, shows no rows, and comes back when it is cleared", async () => {
    render(<Page client={refusing()} start={[]} />);
    await screen.findByText("Eva Lind");
    fireEvent.click(screen.getByRole("button", { name: "Set it" }));
    await screen.findByText("A value does not fit its column.");
    expect(screen.getByRole("button", { name: "Filter by Fee, set" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    // The rows from before are not an answer to the filter, and nothing says that none match.
    expect(screen.queryByText("Eva Lind")).toBeNull();
    expect(screen.queryByText(/No rows match|Filtering|0 of/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Clear: Fee from 1.5" }));
    await screen.findByText("Eva Lind");
    expect(screen.queryByText("A value does not fit its column.")).toBeNull();
  });

  test("after a reload too, when only the address has the filter", async () => {
    render(<Page client={refusing()} start={[fee]} />);
    await screen.findByText("A value does not fit its column.");
    expect(screen.queryByText("Eva Lind")).toBeNull();
    fireEvent.click(await screen.findByRole("button", { name: "Clear" }));
    await screen.findByText("Eva Lind");
  });

  test("a table that cannot be read at all says so, as before", async () => {
    render(<Page client={refusing(false)} start={[fee]} />);
    await screen.findByText("A value does not fit its column.");
    expect(screen.queryByRole("button", { name: /^Filter by/ })).toBeNull();
  });
});
