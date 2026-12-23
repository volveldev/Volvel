// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { PageFilter, PageWidget } from "@volvel/manifest";
import type { ValueFormat } from "@volvel/widgets";
import { corePack } from "@volvel/widgets-core/views";
import { useState } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { PageView } from "./PageView.tsx";
import { type FilterValues, type PageDataClient, viewRegistry, type WireData } from "./types.ts";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const registry = viewRegistry(corePack);

const rows: WireData = {
  shape: "rows",
  columns: [
    { name: "id", type: "uuid", label: "Id" },
    { name: "number", type: "text", label: "Number" },
  ],
  rows: [{ id: "a", number: "INV-1" }],
};

const table: PageWidget = {
  id: "invoices",
  type: "core/table",
  title: "Invoices",
  at: { x: 0, y: 2, w: 12, h: 6 },
  data: { rows: { source: { visual: { table: "invoices" } } } },
  config: { columns: [{ column: "number" }] },
} as PageWidget;

const filterWidget = (filters: PageFilter[], reset = true): PageWidget => ({
  id: "filters",
  type: "core/filter",
  at: { x: 0, y: 0, w: 12, h: 2 },
  config: { filters, reset },
});

function clientOf(extra: Omit<Partial<PageDataClient>, "read"> = {}) {
  const read = vi.fn(async (_widget: string, _values: FilterValues) => ({ inputs: { rows } }));
  return { ...extra, read } satisfies PageDataClient;
}

/** The page, as a host keeps its filter values. `seen` hears every change of them. */
function Page({
  client,
  widgets,
  filters,
  seen,
}: {
  client: PageDataClient;
  widgets: PageWidget[];
  filters: PageFilter[];
  seen?: (values: FilterValues) => void;
}) {
  const [values, setValues] = useState<FilterValues>({});
  return (
    <PageView
      widgets={widgets}
      filters={filters}
      registry={registry}
      client={client}
      filterValues={values}
      onFilterValues={(next) => {
        seen?.(next);
        setValues(next);
      }}
    />
  );
}

const search: PageFilter = { name: "q", type: "search", label: "Search" };
const lastRead = (client: ReturnType<typeof clientOf>) => client.read.mock.calls.at(-1)?.[1];

describe("Search and filter, drawn where the widget sits", () => {
  test("the filters are in the widget's cell, and nothing is drawn above the page", async () => {
    const client = clientOf();
    const { container } = render(
      <Page client={client} widgets={[filterWidget([search]), table]} filters={[search]} />,
    );
    await screen.findByText("INV-1");
    const bar = container.querySelector("search") as HTMLElement;
    expect(bar.getAttribute("aria-label")).toBe("Filters");
    // In its widget's section, which is a cell of the page's grid; not a bar before the grid.
    const cell = bar.closest("section");
    expect(cell?.getAttribute("aria-label")).toBe("Search and filter");
    expect(cell?.contains(bar)).toBe(true);
    expect(container.firstElementChild?.firstElementChild?.contains(bar)).toBe(true);
    expect(container.querySelectorAll("search")).toHaveLength(1);
    // It is drawn with no card around it.
    expect(cell?.className).not.toContain("rounded-panel border border-line bg-surface");
  });

  test("filters with no Search and filter widget on the page are not drawn at all", async () => {
    render(<Page client={clientOf()} widgets={[table]} filters={[search]} />);
    await screen.findByText("INV-1");
    expect(document.querySelector("search")).toBeNull();
  });

  test("typing a search sets it after the pause, and every widget reads again with it", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const client = clientOf();
    render(<Page client={client} widgets={[filterWidget([search]), table]} filters={[search]} />);
    await screen.findByText("INV-1");
    expect(client.read).toHaveBeenCalledTimes(1);
    const box = screen.getByLabelText("Search") as HTMLInputElement;
    expect(box.placeholder).toBe("Search");
    fireEvent.change(box, { target: { value: "ada" } });
    expect(client.read).toHaveBeenCalledTimes(1);
    await act(async () => {
      vi.advanceTimersByTime(400);
    });
    await waitFor(() => expect(client.read).toHaveBeenCalledTimes(2));
    expect(lastRead(client)).toEqual({ q: "ada" });
  });

  test("Clear puts every filter of the widget back to how it starts, and only when something differs", async () => {
    const choice: PageFilter = {
      name: "clinic",
      type: "choice",
      label: "Clinic",
      choices: ["Hilltop", "Northside"],
      default: "Hilltop",
    };
    const client = clientOf();
    render(
      <Page
        client={client}
        widgets={[filterWidget([choice, search]), table]}
        filters={[choice, search]}
      />,
    );
    await screen.findByText("INV-1");
    // At how it starts: nothing to clear.
    expect(screen.queryByRole("button", { name: "Clear" })).toBeNull();
    fireEvent.change(screen.getByLabelText("Clinic"), { target: { value: "Northside" } });
    await waitFor(() => expect(lastRead(client)).toEqual({ clinic: "Northside" }));
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    await waitFor(() => expect(lastRead(client)).toEqual({}));
    expect((screen.getByLabelText("Clinic") as HTMLSelectElement).value).toBe("Hilltop");
    expect(screen.queryByRole("button", { name: "Clear" })).toBeNull();
  });

  test("no Clear when the widget does not offer it", async () => {
    const client = clientOf();
    render(
      <Page
        client={client}
        widgets={[filterWidget([{ name: "n", type: "number", label: "At least" }], false), table]}
        filters={[{ name: "n", type: "number", label: "At least" }]}
      />,
    );
    await screen.findByText("INV-1");
    fireEvent.change(screen.getByLabelText("At least"), { target: { value: "5" } });
    fireEvent.submit(screen.getByLabelText("At least").closest("form") as HTMLFormElement);
    await waitFor(() => expect(lastRead(client)).toEqual({ n: 5 }));
    expect(screen.queryByRole("button", { name: "Clear" })).toBeNull();
  });

  test("a search has a clear button and Esc clears it", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const client = clientOf();
    render(<Page client={client} widgets={[filterWidget([search]), table]} filters={[search]} />);
    await screen.findByText("INV-1");
    expect(screen.queryByRole("button", { name: "Clear Search" })).toBeNull();
    const box = screen.getByLabelText("Search") as HTMLInputElement;
    fireEvent.change(box, { target: { value: "ada" } });
    expect(screen.getByRole("button", { name: "Clear Search" })).toBeTruthy();
    await act(async () => {
      vi.advanceTimersByTime(400);
    });
    await waitFor(() => expect(lastRead(client)).toEqual({ q: "ada" }));
    fireEvent.click(screen.getByRole("button", { name: "Clear Search" }));
    await waitFor(() => expect(lastRead(client)).toEqual({}));
    expect(box.value).toBe("");

    fireEvent.change(box, { target: { value: "grace" } });
    await act(async () => {
      vi.advanceTimersByTime(400);
    });
    await waitFor(() => expect(lastRead(client)).toEqual({ q: "grace" }));
    fireEvent.keyDown(box, { key: "Escape" });
    await waitFor(() => expect(lastRead(client)).toEqual({}));
    expect(box.value).toBe("");
  });

  const text: PageFilter = { name: "note", type: "text", label: "Note" };
  const letters = (count: number) => Array.from({ length: count }, () => "a").join(" ");
  test.each([
    ["a search over 10 words", search, letters(10), letters(11), "Use at most 10 words."],
    [
      "a search over 200 letters",
      search,
      "a".repeat(200),
      "a".repeat(201),
      "Use at most 200 letters.",
    ],
    [
      "a text filter over 200 letters",
      text,
      "a".repeat(200),
      "a".repeat(201),
      "Use at most 200 letters.",
    ],
  ])("%s says the limit under its box, and is not read", async (_, filter, most, over, says) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const client = clientOf();
    render(<Page client={client} widgets={[filterWidget([filter]), table]} filters={[filter]} />);
    await screen.findByText("INV-1");
    const box = screen.getByLabelText(filter.label as string) as HTMLInputElement;
    const enter = async (value: string) => {
      fireEvent.change(box, { target: { value } });
      await act(async () => {
        vi.advanceTimersByTime(400);
      });
    };
    await enter(most);
    await waitFor(() => expect(lastRead(client)).toEqual({ [filter.name]: most }));
    expect(screen.queryByRole("alert")).toBeNull();
    const reads = client.read.mock.calls.length;

    await enter(over);
    fireEvent.submit(box.closest("form") as HTMLFormElement);
    await act(async () => {
      vi.advanceTimersByTime(400);
    });
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toBe(says);
    expect(box.getAttribute("aria-invalid")).toBe("true");
    expect(box.getAttribute("aria-describedby")).toBe(alert.id);
    expect(box.value).toBe(over);
    // The table keeps the rows that it had.
    expect(client.read).toHaveBeenCalledTimes(reads);
    expect(screen.getByText("INV-1")).toBeTruthy();

    await enter("ada");
    await waitFor(() => expect(lastRead(client)).toEqual({ [filter.name]: "ada" }));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  test("a text filter takes more than 10 words", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const client = clientOf();
    render(<Page client={client} widgets={[filterWidget([text]), table]} filters={[text]} />);
    await screen.findByText("INV-1");
    fireEvent.change(screen.getByLabelText("Note"), { target: { value: letters(11) } });
    await act(async () => {
      vi.advanceTimersByTime(400);
    });
    await waitFor(() => expect(lastRead(client)).toEqual({ note: letters(11) }));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  test("/ focuses the first search box when the focus is not in a field", async () => {
    render(
      <Page client={clientOf()} widgets={[filterWidget([search]), table]} filters={[search]} />,
    );
    await screen.findByText("INV-1");
    const box = screen.getByLabelText("Search");
    expect(document.activeElement).not.toBe(box);
    fireEvent.keyDown(document.body, { key: "/" });
    expect(document.activeElement).toBe(box);
    // In a field it is the letter.
    const event = new KeyboardEvent("keydown", { key: "/", bubbles: true, cancelable: true });
    box.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
  });

  test("a choice over a table's column is offered what the host reads for it", async () => {
    const clinic: PageFilter = {
      name: "clinic",
      type: "choice",
      label: "Clinic",
      from: { table: "visits", column: "clinic" },
    };
    const options = vi.fn(async (_name: string) => ["Hilltop", "Northside"]);
    const client = clientOf({ options });
    render(<Page client={client} widgets={[filterWidget([clinic]), table]} filters={[clinic]} />);
    await screen.findByText("INV-1");
    await waitFor(() => expect(screen.getByLabelText("Clinic").tagName).toBe("SELECT"));
    expect(options).toHaveBeenCalledWith("clinic", {});
    const select = screen.getByLabelText("Clinic") as HTMLSelectElement;
    expect(
      within(select)
        .getAllByRole("option")
        .map((one) => one.textContent),
    ).toEqual(["Any", "Hilltop", "Northside"]);
    fireEvent.change(select, { target: { value: "Northside" } });
    await waitFor(() => expect(lastRead(client)).toEqual({ clinic: "Northside" }));
  });

  test("a choice shows how many rows each value has, and reads them again under the other filters", async () => {
    const clinic: PageFilter = {
      name: "clinic",
      type: "choice",
      label: "Clinic",
      from: { table: "visits", column: "clinic" },
    };
    const status: PageFilter = {
      name: "status",
      type: "choice",
      label: "Status",
      choices: ["open", "closed"],
    };
    const options = vi.fn(async (_name: string, set?: FilterValues) => [
      { value: "northside", label: "Northside", count: set?.status === "open" ? 1 : 1204 },
      { value: "hilltop", label: "Hilltop", count: set?.status === "open" ? 0 : 1 },
    ]);
    const client = clientOf({ options });
    render(
      <Page
        client={client}
        widgets={[filterWidget([clinic, status]), table]}
        filters={[clinic, status]}
      />,
    );
    await screen.findByText("INV-1");
    await waitFor(() => expect(screen.getByLabelText("Clinic").tagName).toBe("SELECT"));
    const select = screen.getByLabelText("Clinic") as HTMLSelectElement;
    const shown = () =>
      within(select)
        .getAllByRole("option")
        .map((one) => one.textContent);
    expect(shown()).toEqual(["Any", "Northside (1,204)", "Hilltop (1)"]);
    // A screen reader hears the name, then the count.
    expect(within(select).getAllByRole("option")[1]?.getAttribute("aria-label")).toBe(
      "Northside, 1,204 rows",
    );
    expect(within(select).getAllByRole("option")[2]?.getAttribute("aria-label")).toBe(
      "Hilltop, 1 row",
    );
    fireEvent.change(screen.getByLabelText("Status"), { target: { value: "open" } });
    await waitFor(() => expect(shown()).toEqual(["Any", "Northside (1)", "Hilltop (0)"]));
    expect(options).toHaveBeenLastCalledWith("clinic", { status: "open" });
    // Its own value is not among what its counts are read under.
    fireEvent.change(select, { target: { value: "northside" } });
    await waitFor(() => expect(lastRead(client)).toEqual({ status: "open", clinic: "northside" }));
    expect(options.mock.calls.every(([, set]) => set?.clinic === undefined)).toBe(true);
  });

  test("a choice whose values cannot be read is typed into", async () => {
    const clinic: PageFilter = {
      name: "clinic",
      type: "choice",
      label: "Clinic",
      from: { table: "visits", column: "clinic" },
    };
    const options = vi.fn(async () => {
      throw new Error("no");
    });
    render(
      <Page
        client={clientOf({ options })}
        widgets={[filterWidget([clinic]), table]}
        filters={[clinic]}
      />,
    );
    await screen.findByText("INV-1");
    await waitFor(() => expect(options).toHaveBeenCalled());
    expect(screen.getByLabelText("Clinic").tagName).toBe("INPUT");
  });
});

describe("a number filter over a column that shows another number than it keeps", () => {
  const cents = { style: "currency", currency: "USD", minorUnits: true } as const;
  const filters: PageFilter[] = [{ name: "fee", label: "Fee", type: "number" }];
  const bound = {
    ...table,
    data: {
      rows: {
        source: { visual: { table: "invoices" } },
        filters: [{ filter: "fee", column: "fee" }],
      },
    },
  } as PageWidget;
  const draw = (
    formats: PageDataClient["formats"],
    start: FilterValues = {},
    seen = vi.fn<(values: FilterValues) => void>(),
  ) => {
    const client = clientOf(formats ? { formats } : {});
    const Host = () => {
      const [values, setValues] = useState(start);
      return (
        <>
          <button type="button" onClick={() => setValues({ fee: 500 })}>
            Outside
          </button>
          <PageView
            widgets={[filterWidget(filters), bound]}
            filters={filters}
            registry={registry}
            client={client}
            filterValues={values}
            onFilterValues={(next) => {
              seen(next);
              setValues(next);
            }}
          />
        </>
      );
    };
    render(<Host />);
    return seen;
  };
  const box = (name = "Fee") => screen.getByRole("textbox", { name }) as HTMLInputElement;
  const enter = (value: string, name = "Fee") => {
    fireEvent.change(box(name), { target: { value } });
    fireEvent.submit(box(name).form as HTMLFormElement);
  };

  test("takes the amount that the table shows, and hands on the cents", async () => {
    const seen = draw(async () => ({ fee: cents }));
    await waitFor(() => expect(box().readOnly).toBe(false));
    enter("100");
    expect(seen).toHaveBeenLastCalledWith({ fee: 10000 });
    expect(box().value).toBe("100");
    enter("1,250.50");
    expect(seen).toHaveBeenLastCalledWith({ fee: 125050 });
    enter("");
    expect(seen).toHaveBeenLastCalledWith({});
  });

  test("shows the amount of a link that holds cents, and of a value from elsewhere", async () => {
    draw(async () => ({ fee: cents }), { fee: 10000 });
    await waitFor(() => expect(box().value).toBe("100.00"));
    fireEvent.click(screen.getByRole("button", { name: "Outside" }));
    expect(box().value).toBe("5.00");
  });

  test("takes 25 for 25%, and a link that holds 0.25 shows 25", async () => {
    const seen = draw(async () => ({ fee: { style: "percent" } }), { fee: 0.25 });
    await waitFor(() => expect(box("Fee (%)").value).toBe("25"));
    enter("12.5", "Fee (%)");
    expect(seen).toHaveBeenLastCalledWith({ fee: 0.125 });
    enter("7%", "Fee (%)");
    expect(seen).toHaveBeenLastCalledWith({ fee: 0.07 });
  });

  test("says what is not an amount, and does not hand it on", async () => {
    const seen = draw(async () => ({ fee: cents }));
    await waitFor(() => expect(box().readOnly).toBe(false));
    enter("abc");
    expect(screen.getByRole("alert").textContent).toBeTruthy();
    expect(box().getAttribute("aria-invalid")).toBe("true");
    expect(seen).not.toHaveBeenCalled();
  });

  test.each([
    ["half a cent", cents, 1234.5, "12.35"],
    ["a part of a cent in whole units", { style: "currency" }, 19.995, "20.00"],
    ["whole yen", { style: "currency", currency: "JPY" }, 1500, "1500"],
    ["a part of a yen", { style: "currency", currency: "JPY" }, 1500.4, "1500.40"],
    ["dinars", { style: "currency", currency: "KWD" }, 1.23456, "1.235"],
    ["a third of 100%", { style: "percent" }, 1 / 3, "33.3333333333333"],
    ["a sum of floats", { style: "percent" }, 0.1 + 0.2, "30"],
    ["hundredths", { style: "number", minorUnits: true }, 1 / 3, "0.00333333333333333"],
    ["money in whole units", { style: "currency", currency: "USD" }, 250, "250.00"],
    [
      "money in whole units, said",
      { style: "currency", currency: "USD", minorUnits: false },
      250,
      "250.00",
    ],
    ["a number as text", cents, "10000", "100.00"],
  ] as [string, ValueFormat, unknown, string][])(
    "leaves a link as it is until a person types: %s",
    async (_name, format, value, words) => {
      const seen = draw(async () => ({ fee: format }), { fee: value });
      const name = format.style === "percent" ? "Fee (%)" : "Fee";
      await waitFor(() => expect(box(name).value).toBe(words));
      vi.useFakeTimers();
      fireEvent.submit(box(name).form as HTMLFormElement);
      // Typed on, and back to what was there.
      fireEvent.change(box(name), { target: { value: `${words}1` } });
      fireEvent.change(box(name), { target: { value: words } });
      act(() => vi.advanceTimersByTime(1000));
      expect(seen).not.toHaveBeenCalled();
    },
  );

  test("cannot be typed in until it is known how, and can be read again in place", async () => {
    let calls = 0;
    const formats = vi.fn(async () => {
      calls += 1;
      if (calls === 1) throw new Error("no");
      return { fee: cents };
    });
    const seen = draw(formats, { fee: 10000 });
    expect(box().readOnly).toBe(true);
    await screen.findByText("The format of this number could not be read.");
    expect(box().value).toBe("A number is set");
    expect(seen).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(box().value).toBe("100.00"));
    expect(formats).toHaveBeenCalledTimes(2);
  });

  test("whose format is not known says that it is set, and can be cleared", async () => {
    const seen = draw(() => Promise.reject(new Error("no")), { fee: 10000 });
    fireEvent.click(await screen.findByRole("button", { name: "Clear Fee" }));
    expect(seen).toHaveBeenLastCalledWith({});
    expect(box().value).toBe("");
    // The cross is gone, and the keyboard is still in the filter.
    expect(document.activeElement).toBe(box());
    expect(screen.queryByRole("button", { name: "Clear Fee" })).toBeNull();
  });

  test("does not wait for ever, and takes an answer that comes late", async () => {
    vi.useFakeTimers();
    let answer: (formats: Record<string, ValueFormat>) => void = () => {};
    draw(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    await act(async () => vi.advanceTimersByTime(5000));
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    await act(async () => answer({ fee: cents }));
    expect(box().readOnly).toBe(false);
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  test.each([
    ["before", 0, 50],
    ["after", 50, 0],
  ])(
    "is open without the answer when the rows, read %s it failed, say how it is typed",
    async (_when, rowsAfter, refusedAfter) => {
      const all: PageFilter[] = ["nights", "fee", "hidden", "least"].map((name) => ({
        name,
        label: name,
        type: "number",
      }));
      const stays = {
        ...table,
        id: "stays",
        data: {
          rows: {
            source: { visual: { table: "stays" } },
            filters: ["nights", "fee", "hidden"].map((name) => ({ filter: name, column: name })),
          },
          other: {
            source: { query: "q" },
            filters: [{ filter: "least", parameter: "least" }],
          },
        },
        config: { columns: [{ column: "nights" }, { column: "fee" }] },
      } as unknown as PageWidget;
      const read = {
        shape: "rows",
        columns: [
          { name: "id", type: "uuid", label: "Id" },
          { name: "nights", type: "integer", label: "Nights" },
          { name: "fee", type: "integer", label: "Fee", description: "The fee, in cents." },
        ],
        rows: [{ id: "a", nights: 3, fee: 10000 }],
      } as WireData;
      const client = {
        read: () =>
          new Promise((resolve) =>
            setTimeout(() => resolve({ inputs: { rows: read } }), rowsAfter),
          ),
        formats: () =>
          new Promise<never>((_, reject) => setTimeout(() => reject(new Error()), refusedAfter)),
      } as unknown as PageDataClient;
      render(<Page client={client} widgets={[filterWidget(all), stays]} filters={all} />);
      // It fills a parameter, which the page says by itself.
      expect(screen.getByRole("spinbutton", { name: "least" })).toBeTruthy();
      expect(await screen.findByRole("spinbutton", { name: "nights" })).toBeTruthy();
      expect(box("fee").readOnly).toBe(false);
      await waitFor(() =>
        expect(screen.getAllByRole("button", { name: "Try again" })).toHaveLength(1),
      );
      expect(box("hidden").readOnly).toBe(true);
    },
  );

  test("is a plain number when no format is known for it", async () => {
    const seen = draw(async () => ({}));
    const plain = (await screen.findByRole("spinbutton", { name: "Fee" })) as HTMLInputElement;
    fireEvent.change(plain, { target: { value: "100" } });
    await waitFor(() => expect(seen).toHaveBeenLastCalledWith({ fee: 100 }));
  });
});
