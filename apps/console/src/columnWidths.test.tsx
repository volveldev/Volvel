// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import {
  BIG_STEP,
  drawnWidths,
  longestWord,
  MIN_COLUMN,
  naturalWidth,
  ResetWidthsHost,
  ResetWidthsSlot,
  STEP,
} from "./kit/columnWidths.tsx";
import { classWidth, contentWidths, type DataColumn, DataTable } from "./kit/DataTable.tsx";
import { RowActionsCell } from "./kit/rowActions.tsx";
import { dropWaitingPreferences, readPreference, resetPreferences } from "./prefs.ts";

/** A console table's columns are resized, and keep their widths per person (#735). */

interface Row {
  id: string;
  path: string;
  key: string;
}
const ROWS: Row[] = [
  { id: "a", path: "access/agent-approvals", key: "" },
  { id: "b", path: "approvals/managers-approval", key: "" },
];
const COLUMNS: DataColumn<Row>[] = [
  { header: "Path", cell: (row) => row.path },
  { header: "Key", cell: (row) => row.key },
];
const KEY = "columns:console/resources";

const widths = (): Record<string, number> | undefined =>
  readPreference<{ widths?: Record<string, number> } | undefined>(KEY, undefined)?.widths;

const table = () => (
  <DataTable
    id="resources"
    label="Resources"
    columns={COLUMNS}
    rows={ROWS}
    rowKey={(row) => row.id}
    empty={{ title: "None" }}
  />
);

// happy-dom lays nothing out: the table's box is given a desktop's room, and a heading a width.
const room = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
const drawn = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetWidth");
beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, "clientWidth", {
    configurable: true,
    get: () => 1200,
  });
  Object.defineProperty(HTMLElement.prototype, "offsetWidth", {
    configurable: true,
    get: () => 200,
  });
});
afterAll(() => {
  if (room) Object.defineProperty(HTMLElement.prototype, "clientWidth", room);
  if (drawn) Object.defineProperty(HTMLElement.prototype, "offsetWidth", drawn);
});
beforeEach(() => {
  localStorage.clear();
  resetPreferences();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(null, { status: 204 })),
  );
});
afterEach(() => {
  cleanup();
  dropWaitingPreferences();
  vi.unstubAllGlobals();
});

const handle = (heading: string) => screen.getByRole("separator", { name: `Width of ${heading}` });
const heading = (name: string) =>
  screen.getByRole("columnheader", { name: new RegExp(`^${name}`) }) as HTMLElement;

describe("a console table's column widths", () => {
  test("each heading has a handle that says its width, for a keyboard and a reader", () => {
    render(table());
    const path = handle("Path");
    expect(path.getAttribute("aria-orientation")).toBe("vertical");
    expect(path.tabIndex).toBe(0);
    expect(Number(path.getAttribute("aria-valuenow"))).toBeGreaterThan(0);
    expect(handle("Key")).toBeTruthy();
  });

  test("a drag sets the column's width, and it is kept for the person", () => {
    render(table());
    const path = handle("Path");
    fireEvent.pointerDown(path, { button: 0, clientX: 100, pointerId: 1 });
    fireEvent.pointerMove(path, { clientX: 180, pointerId: 1 });
    // While dragging the heading follows; the width is kept when the drag ends.
    expect(heading("Path").style.width).toBe("280px");
    expect(widths()).toBeUndefined();
    fireEvent.pointerUp(path, { clientX: 180, pointerId: 1 });
    // Every column is pinned at its drawn width, so only the dragged edge moves (#861).
    expect(widths()).toEqual({ Path: 280, Key: 200 });
    expect(heading("Path").style.width).toBe("280px");
  });

  test("arrow keys move the handle 16 px, and 64 with Shift", () => {
    render(table());
    const key = handle("Key");
    const from = Number(key.getAttribute("aria-valuenow"));
    fireEvent.keyDown(key, { key: "ArrowRight" });
    expect(widths()?.Key).toBe(from + STEP);
    fireEvent.keyDown(key, { key: "ArrowRight", shiftKey: true });
    expect(widths()?.Key).toBe(from + STEP + BIG_STEP);
    expect(key.getAttribute("aria-valuenow")).toBe(String(from + STEP + BIG_STEP));
  });

  test("a column is never made narrower than its heading needs", () => {
    render(table());
    const key = handle("Key");
    for (let i = 0; i < 20; i++) fireEvent.keyDown(key, { key: "ArrowLeft", shiftKey: true });
    expect(widths()?.Key).toBeGreaterThanOrEqual(MIN_COLUMN);
    fireEvent.keyDown(key, { key: "Home" });
    expect(widths()?.Key).toBeGreaterThanOrEqual(MIN_COLUMN);
  });

  test("the width is there again after a reload, and Reset widths goes back to the default", async () => {
    const first = render(table());
    const from = Number(handle("Path").getAttribute("aria-valuenow"));
    fireEvent.keyDown(handle("Path"), { key: "ArrowRight", shiftKey: true });
    first.unmount();
    resetPreferences();
    render(table());
    expect(heading("Path").style.width).toBe(`${from + BIG_STEP}px`);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Reset widths" }));
    });
    expect(widths()).toBeUndefined();
    expect(screen.queryByRole("button", { name: "Reset widths" })).toBeNull();
  });

  test("with no toolbar, Reset widths has a line of its own above the table only while it shows, and pressing it leaves the focus on the first handle (#787)", async () => {
    const { container } = render(table());
    // Nothing is drawn above the table while no width is changed.
    expect(container.querySelector("[data-reset-widths]")).toBeNull();
    fireEvent.keyDown(handle("Key"), { key: "ArrowRight" });
    const line = container.querySelector("[data-reset-widths]") as HTMLElement;
    const reset = screen.getByRole("button", { name: "Reset widths" });
    expect(line.contains(reset)).toBe(true);
    expect(line.className).toContain("md:px-6");
    // Above the table, and before the handles in the tab order.
    expect(
      line.compareDocumentPosition(screen.getByRole("grid")) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    reset.focus();
    await act(async () => {
      fireEvent.click(reset);
    });
    expect(widths()).toBeUndefined();
    expect(container.querySelector("[data-reset-widths]")).toBeNull();
    expect(document.activeElement).toBe(handle("Path"));
  });

  test("a wrapper's toolbar takes Reset widths, first in its line; the toolbar is the same until a width is changed (#787)", async () => {
    const { container } = render(
      <ResetWidthsHost>
        <div data-toolbar="">
          <ResetWidthsSlot />
          <input aria-label="Find" />
        </div>
        {table()}
      </ResetWidthsHost>,
    );
    const toolbar = container.querySelector("[data-toolbar]") as HTMLElement;
    const before = toolbar.textContent;
    expect(container.querySelector("[data-reset-widths]")).toBeNull();
    fireEvent.keyDown(handle("Key"), { key: "ArrowRight" });
    const reset = screen.getByRole("button", { name: "Reset widths" });
    // In the toolbar, before its other controls, and not on a line above the table.
    expect(toolbar.contains(reset)).toBe(true);
    expect(
      reset.compareDocumentPosition(screen.getByLabelText("Find")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(container.querySelectorAll("[data-reset-widths]")).toHaveLength(1);
    reset.focus();
    await act(async () => {
      fireEvent.click(reset);
    });
    expect(widths()).toBeUndefined();
    expect(toolbar.textContent).toBe(before);
    expect(document.activeElement).toBe(handle("Path"));
  });

  test("a column added later takes its default width", () => {
    render(table());
    const from = Number(handle("Path").getAttribute("aria-valuenow"));
    fireEvent.keyDown(handle("Path"), { key: "ArrowRight" });
    cleanup();
    render(
      <DataTable
        id="resources"
        label="Resources"
        columns={[...COLUMNS, { key: "where", header: "Defined in", cell: () => "repo" }]}
        rows={ROWS}
        rowKey={(row) => row.id}
        empty={{ title: "None" }}
      />,
    );
    expect(widths()).toEqual({ Path: from + STEP, Key: 200 });
    expect(handle("Defined in")).toBeTruthy();
  });

  test("the arrows of the handle do not move the table's focus", () => {
    render(table());
    const path = handle("Path");
    path.focus();
    fireEvent.keyDown(path, { key: "ArrowRight" });
    expect(document.activeElement).toBe(path);
  });

  test("Enter on a handle changes no width and opens no row, so tabbing to a row changes nothing on the way (#781)", () => {
    const onOpen = vi.fn();
    render(
      <DataTable
        id="resources"
        label="Resources"
        columns={COLUMNS}
        rows={ROWS}
        rowKey={(row) => row.id}
        onOpen={onOpen}
        empty={{ title: "None" }}
      />,
    );
    const path = handle("Path");
    path.focus();
    fireEvent.keyDown(path, { key: "Enter" });
    expect(widths()).toBeUndefined();
    expect(onOpen).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Reset widths" })).toBeNull();
  });

  test("Down on a handle goes to the first row, not the second (#781)", async () => {
    render(table());
    const path = handle("Path");
    path.focus();
    fireEvent.keyDown(path, { key: "ArrowDown" });
    await act(() => new Promise((done) => requestAnimationFrame(() => done(undefined))));
    expect(document.activeElement?.closest("tr")?.getAttribute("data-row")).toBe("a");
  });

  describe("a column in the middle moves only the edge dragged (#861)", () => {
    const THREE: DataColumn<Row>[] = [
      { header: "Id", cell: (row) => row.id },
      { header: "Path", cell: (row) => row.path },
      { header: "Key", cell: (row) => row.key },
    ];
    const three = () => (
      <DataTable
        id="resources"
        label="Resources"
        columns={THREE}
        rows={ROWS}
        rowKey={(row) => row.id}
        empty={{ title: "None" }}
      />
    );
    const tableWidth = () =>
      (document.querySelector('table[aria-label="Resources"]') as HTMLElement).style.width;

    test("widened 100 px by a drag, the columns on its left keep their widths, and the table grows by as much", () => {
      render(three());
      const path = handle("Path");
      fireEvent.pointerDown(path, { button: 0, clientX: 400, pointerId: 1 });
      fireEvent.pointerMove(path, { clientX: 450, pointerId: 1 });
      // While dragging, the others are pinned already.
      expect(heading("Id").style.width).toBe("200px");
      expect(heading("Key").style.width).toBe("200px");
      fireEvent.pointerMove(path, { clientX: 500, pointerId: 1 });
      fireEvent.pointerUp(path, { clientX: 500, pointerId: 1 });
      expect(widths()).toEqual({ Id: 200, Path: 300, Key: 200 });
      expect(heading("Id").style.width).toBe("200px");
      expect(heading("Path").style.width).toBe("300px");
      expect(heading("Key").style.width).toBe("200px");
      // As wide as its columns: wider than its box it scrolls, narrower the room is at its right.
      expect(tableWidth()).toBe("700px");
    });

    test("narrowed, the room it leaves is at the table's right end", () => {
      render(three());
      fireEvent.keyDown(handle("Path"), { key: "ArrowLeft", shiftKey: true });
      expect(widths()).toEqual({ Id: 200, Path: 200 - BIG_STEP, Key: 200 });
      expect(heading("Id").style.width).toBe("200px");
      expect(tableWidth()).toBe(`${600 - BIG_STEP}px`);
    });

    test("the arrow keys and a double click pin the others the same way", () => {
      render(three());
      fireEvent.keyDown(handle("Path"), { key: "ArrowRight" });
      expect(widths()).toEqual({ Id: 200, Path: 200 + STEP, Key: 200 });
      cleanup();
      localStorage.clear();
      resetPreferences();
      render(three());
      fireEvent.doubleClick(handle("Key"));
      expect(widths()?.Id).toBe(200);
      expect(widths()?.Path).toBe(200);
    });

    test("a drag that ends where it started keeps nothing", () => {
      render(three());
      const path = handle("Path");
      fireEvent.pointerDown(path, { button: 0, clientX: 400, pointerId: 1 });
      fireEvent.pointerMove(path, { clientX: 450, pointerId: 1 });
      fireEvent.pointerMove(path, { clientX: 400, pointerId: 1 });
      fireEvent.pointerUp(path, { clientX: 400, pointerId: 1 });
      expect(widths()).toBeUndefined();
      expect(heading("Id").style.width).not.toBe("200px");
      expect(screen.queryByRole("button", { name: "Reset widths" })).toBeNull();
    });
  });

  test("a double click on a handle still fits the column", () => {
    render(table());
    fireEvent.doubleClick(handle("Path"));
    expect(widths()?.Path).toBeGreaterThanOrEqual(MIN_COLUMN);
  });
});

test("a column that holds only a row's actions is as wide as they are, with no handle, and the others share the rest (#876)", () => {
  // The actions measure 40 px; each cell is drawn, with no padding on the test page.
  const rect = vi
    .spyOn(HTMLElement.prototype, "getBoundingClientRect")
    .mockImplementation(function (this: HTMLElement) {
      const width = this.hasAttribute("data-fit") ? 40 : 200;
      return {
        width,
        height: 20,
        top: 0,
        left: 0,
        right: width,
        bottom: 20,
        x: 0,
        y: 0,
      } as DOMRect;
    });
  const rects = vi
    .spyOn(Element.prototype, "getClientRects")
    .mockImplementation(() => [{}] as unknown as DOMRectList);
  render(
    <DataTable
      id="resources"
      label="Resources"
      columns={[
        ...COLUMNS,
        {
          header: "",
          align: "end",
          wide: true,
          cell: () => (
            <RowActionsCell>
              <button type="button">More</button>
            </RowActionsCell>
          ),
        },
      ]}
      rows={ROWS}
      rowKey={(row) => row.id}
      empty={{ title: "None" }}
    />,
  );
  const last = [...document.querySelectorAll<HTMLElement>("thead th")].at(-1) as HTMLElement;
  expect(last.style.width).toBe("40px");
  expect(last.querySelector("[role=separator]")).toBeNull();
  expect(screen.getAllByRole("separator")).toHaveLength(2);
  rect.mockRestore();
  rects.mockRestore();
});

describe("a table of facts whose headings do not fit side by side (#930)", () => {
  const NAMES = ["code", "name", "email", "phone", "home_clinic", "notes"];
  const facts = (variant: "static" | "interactive") => (
    <DataTable<Record<string, string>>
      label="Rows this person would see"
      variant={variant}
      columns={NAMES.map((name) => ({
        header: name,
        truncate: true,
        cell: (row) => row[name] ?? "",
      }))}
      rows={[{ id: "a", email: "georgia.lewis@example.net", home_clinic: "Northside" }]}
      rowKey={(row) => row.id as string}
      empty={{ title: "None" }}
    />
  );
  const phone = () =>
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(() => 356);

  test("each heading keeps its room, and the table scrolls sideways in its box", () => {
    const width = phone();
    render(facts("static"));
    const set = NAMES.map((name) => Number.parseFloat(heading(name).style.width));
    // Where nothing can measure a text, each character is 7 px, and a heading has 8 to spare.
    expect(set.every((one, index) => one >= (NAMES[index] as string).length * 7 + 8)).toBe(true);
    expect(set.reduce((sum, one) => sum + one, 0)).toBeGreaterThan(356);
    width.mockRestore();
  });

  test("a list whose rows open an inspector shares the row, as before", () => {
    const width = phone();
    render(facts("interactive"));
    expect(NAMES.map((name) => heading(name).style.width)).toEqual(NAMES.map(() => ""));
    width.mockRestore();
  });

  test("a table that starts or stops scrolling is the same table: the focus inside it stays", () => {
    let resized = () => {};
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(read: () => void) {
          const last = resized;
          resized = () => {
            last();
            read();
          };
        }
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    let wide = 1200;
    const width = vi
      .spyOn(HTMLElement.prototype, "clientWidth", "get")
      .mockImplementation(() => wide);
    render(
      <DataTable<Record<string, string>>
        label="Facts"
        variant="static"
        columns={NAMES.map((name) => ({
          header: name,
          truncate: true,
          cell: () => <button type="button">{`Open ${name}`}</button>,
        }))}
        rows={[{ id: "a" }]}
        rowKey={(row) => row.id as string}
        empty={{ title: "None" }}
      />,
    );
    const button = screen.getByRole("button", { name: "Open email" });
    const turn = (to: number) =>
      act(() => {
        wide = to;
        resized();
      });
    act(() => button.focus());
    const px = () => Number.parseFloat(heading("home_clinic").style.width);
    turn(356);
    // It scrolls now: the heading has its room.
    expect(px()).toBeGreaterThanOrEqual(11 * 7 + 8);
    expect(document.activeElement).toBe(button);
    turn(1200);
    expect(document.activeElement).toBe(button);
    expect(button.isConnected).toBe(true);
    width.mockRestore();
  });

  test("a value that is cut stays on one line: it is given no place to break", () => {
    render(facts("static"));
    const cell = screen.getByText("georgia.lewis@example.net");
    expect(cell.querySelector("wbr")).toBeNull();
  });
});

describe("drawn widths", () => {
  test("each edge stays within half a pixel, and the widths add up to no more than was drawn", () => {
    const cell = (left: number, width: number) => {
      const one = document.createElement("th");
      one.getBoundingClientRect = () => ({ left, right: left + width, width }) as DOMRect;
      return one;
    };
    const lefts = [10.4, 110.8, 211.2, 311.6];
    const widths = drawnWidths(lefts.map((left) => cell(left, 100.4)));
    // Edges at 0, 100, 201, 301 and, rounded down, 401.
    expect(widths).toEqual([100, 101, 100, 100]);
    expect(widths.reduce((sum, one) => sum + one, 0)).toBeLessThanOrEqual(401.6);
    // A cell not shown is 0.
    expect(drawnWidths([cell(0, 50), cell(0, 0), cell(50, 50)])).toEqual([50, 0, 50]);
  });
});

describe("default widths by content", () => {
  test("when the room allows, each column gets its share of it by what its widest value needs", () => {
    expect(
      contentWidths(
        [
          { key: "path", natural: 300, min: 64 },
          { key: "key", natural: 64, min: 64 },
        ],
        1000,
      ),
    ).toEqual({ path: 824, key: 175 });
  });

  test("when they need more than there is, each gets its share, never less than its heading, and no more than the room", () => {
    expect(
      contentWidths(
        [
          { key: "path", natural: 800, min: 64 },
          { key: "key", natural: 200, min: 120 },
        ],
        500,
      ),
    ).toEqual({ path: 380, key: 120 });
    // Headings that need more than the room: nothing is set, and the table lays itself out.
    expect(
      contentWidths(
        [
          { key: "path", natural: 800, min: 300 },
          { key: "key", natural: 200, min: 300 },
        ],
        500,
      ),
    ).toEqual({});
  });

  test("a column's narrowest is its longest word: a word ends at a space, a hyphen or a <wbr>, and a line not drawn is not counted (#876)", () => {
    const cell = (html: string) => {
      const td = document.createElement("td");
      td.innerHTML = html;
      document.body.append(td);
      return td;
    };
    // Where nothing can measure a text, each character is 7 px.
    expect(longestWord([cell("PAYFERN_SIGNING_SECRET")])).toBe(22 * 7);
    expect(longestWord([cell("payments/<wbr>payfern"), cell("sub-pipeline")])).toBe(9 * 7);
    expect(
      longestWord([
        cell(
          '08:33:15 by admin@example.com <span style="display: none">averyveryverylongwordthatishidden</span>',
        ),
      ]),
    ).toBe(17 * 7);
    // A word in a button needs the button's padding and border beside it.
    expect(
      longestWord([
        cell(
          '<button style="display: inline-block; padding: 0 8px; border: 1px solid">Rename</button>',
        ),
      ]),
    ).toBe(6 * 7 + 18);
    document.body.replaceChildren();
  });

  test("a folder list's cells are measured too: their wrapper draws no box of its own (#930)", () => {
    const visible = vi
      .spyOn(Element.prototype, "checkVisibility")
      // As a browser answers: an element with no box is not visible, `display: contents` included.
      .mockImplementation(function (this: Element) {
        if (getComputedStyle(this).display === "contents") return false;
        for (let at: Element | null = this; at; at = at.parentElement)
          if (getComputedStyle(at).display === "none") return false;
        return true;
      });
    const cell = (html: string) => {
      const td = document.createElement("td");
      td.innerHTML = `<div style="display: contents"><div style="display: contents">${html}</div></div>`;
      document.body.append(td);
      return td;
    };
    expect(longestWord([cell("Password stored")])).toBe(8 * 7);
    expect(naturalWidth([cell("Password stored")])).toBe(15 * 7 + 16);
    expect(longestWord([cell('a <span style="display: none">hiddenword</span>')])).toBe(7);
    visible.mockRestore();
    document.body.replaceChildren();
  });

  test("the words under a state are kept whole, and do not ask for a line of their own (#930)", () => {
    const td = document.createElement("td");
    td.innerHTML = 'Failed <span data-detail="">authentication was refused</span>';
    document.body.append(td);
    expect(longestWord([td])).toBe(14 * 7);
    expect(naturalWidth([td])).toBe(6 * 7 + 16);
    document.body.replaceChildren();
  });

  test("a width class is read as the room it asks for", () => {
    const column = (width?: string, wide?: boolean): DataColumn<Row> => ({
      header: "x",
      cell: () => "",
      ...(width ? { width } : {}),
      ...(wide ? { wide } : {}),
    });
    expect(classWidth(column("w-40"))).toBe(160);
    expect(classWidth(column("w-[10rem]"))).toBe(160);
    expect(classWidth(column(undefined, true))).toBe(224);
    expect(classWidth(column())).toBeUndefined();
  });
});
