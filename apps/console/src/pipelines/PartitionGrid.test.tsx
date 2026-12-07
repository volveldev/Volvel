// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { PartitionGrid } from "./PartitionGrid.tsx";
import {
  cellOf,
  columnHeading,
  type GridCell,
  type GridRow,
  gridOfModel,
  gridOfRun,
  monthsAfter,
  onlyFailed,
  pageOf,
  pageWords,
  partitionWords,
} from "./partitions.ts";
import type { ModelRun } from "./runs.ts";

afterEach(cleanup);
beforeEach(() => {
  history.replaceState(null, "", "/");
  // A tablet's width and up draws the grid; below it, the list.
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 1440 });
  window.matchMedia = ((query: string) => ({
    matches: /min-width:\s*(\d+)/.test(query)
      ? Number(/min-width:\s*(\d+)/.exec(query)?.[1]) <= window.innerWidth
      : false,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
});

const cell = (state: string, over: Partial<GridCell> = {}): GridCell => ({
  state,
  modelRunId: `m-${state}`,
  pipelineRunId: "p1",
  ...over,
});

const modelRun = (path: string, at: number, from: string, status: string): ModelRun =>
  ({
    id: `${path}-${at}`,
    pipelineRunId: "p1",
    path,
    table: path,
    position: at,
    slice: { at, from, to: from },
    status,
    after: [],
    waitingFor: null,
    writeMode: "replace",
    statement: null,
    rows: null,
    tests: null,
    inputMarks: null,
    error: null,
    work: null,
    createdAt: "2026-11-01T00:00:00Z",
    startedAt: null,
    finishedAt: null,
  }) as ModelRun;

describe("the grid's data", () => {
  test("a backfill's slices by model, newest first; a model run whole is not a row", () => {
    const grid = gridOfRun({ range: { from: "2026-11-01", to: "2026-11-03", slice: "day" } }, [
      modelRun("sales/daily", 0, "2026-11-01", "succeeded"),
      modelRun("sales/daily", 1, "2026-11-02", "failed"),
      modelRun("sales/daily", 2, "2026-11-03", "blocked"),
      { ...modelRun("sales/summary", 3, "", "blocked"), slice: null },
    ]);
    expect(grid?.grain).toBe("day");
    expect(grid?.columns.map((one) => one.starts)).toEqual([
      "2026-11-03",
      "2026-11-02",
      "2026-11-01",
    ]);
    expect(grid?.rows.map((row) => row.model)).toEqual(["sales/daily"]);
    expect(grid?.rows[0]?.cells.get("2026-11-02")?.state).toBe("failed");
    expect(gridOfRun({ range: null }, [])).toBeUndefined();
  });

  test("a model's record is one row, with what changed of its inputs", () => {
    const grid = gridOfModel({
      model: "sales/daily",
      grain: "month",
      keep: null,
      firstKept: null,
      from: "2026-10-01",
      to: "2026-11-30",
      inputsChanged: ["shop/orders"],
      partitions: [
        { starts: "2026-11-01", last: "2026-11-30", ...cell("never_run") },
        { starts: "2026-10-01", last: "2026-10-31", ...cell("built_no_record") },
      ],
    });
    expect(grid.columns.map((one) => one.starts)).toEqual(["2026-11-01", "2026-10-01"]);
    expect(grid.rows[0]?.inputsChanged).toEqual(["shop/orders"]);
  });

  test("only failed keeps the rows and the columns where something failed", () => {
    const columns = [
      { starts: "2026-11-02", last: "2026-11-02" },
      { starts: "2026-11-01", last: "2026-11-01" },
    ];
    const rows: GridRow[] = [
      { model: "a", cells: new Map([["2026-11-01", cell("tests_failed")]]) },
      { model: "b", cells: new Map([["2026-11-02", cell("succeeded")]]) },
    ];
    const shown = onlyFailed(columns, rows);
    expect(shown.rows.map((row) => row.model)).toEqual(["a"]);
    expect(shown.columns.map((one) => one.starts)).toEqual(["2026-11-01"]);
  });

  test("a partition's words, and its column's heading", () => {
    expect(partitionWords({ starts: "2026-11-04", last: "2026-11-04" }, "day")).toBe(
      "4 November 2026",
    );
    expect(partitionWords({ starts: "2026-11-30", last: "2026-12-06" }, "week")).toBe(
      "30 November to 6 December 2026",
    );
    expect(partitionWords({ starts: "2026-11-01", last: "2026-11-30" }, "month")).toBe(
      "November 2026",
    );
    expect(columnHeading({ starts: "2026-11-04", last: "2026-11-04" }, "day")).toEqual({
      over: "Wed",
      under: "4",
    });
    expect(columnHeading({ starts: "2026-11-01", last: "2026-11-30" }, "month")).toEqual({
      over: "2026",
      under: "Nov",
    });
  });

  test("a page is a month of days, or two years of weeks or months", () => {
    expect(pageOf("day", "2026-02")).toEqual({ from: "2026-02-01", to: "2026-02-28" });
    expect(pageOf("month", "2026-11")).toEqual({ from: "2024-12-01", to: "2026-11-30" });
    expect(pageWords("week", "2026-11")).toBe("December 2024 to November 2026");
    expect(monthsAfter("2026-01", -1)).toBe("2025-12");
    expect(cellOf("2026-11-04/sales/daily")).toEqual({
      starts: "2026-11-04",
      model: "sales/daily",
    });
    expect(cellOf("sales/daily")).toBeUndefined();
  });
});

describe("the grid", () => {
  const columns = [
    { starts: "2026-11-03", last: "2026-11-03" },
    { starts: "2026-11-02", last: "2026-11-02" },
    { starts: "2026-11-01", last: "2026-11-01" },
  ];
  const rows: GridRow[] = [
    {
      model: "sales/daily",
      inputsChanged: ["shop/orders"],
      cells: new Map([
        ["2026-11-03", cell("running")],
        ["2026-11-02", cell("failed")],
        ["2026-11-01", cell("succeeded")],
      ]),
    },
    {
      model: "sales/weekly",
      cells: new Map([["2026-11-01", cell("built_no_record")]]),
    },
  ];
  const grid = () =>
    render(
      <PartitionGrid
        label="Partitions of sales"
        grain="day"
        columns={columns}
        rows={rows}
        root="/tenants/t/workspaces/w"
        link="/t/t/workspaces/w"
      />,
    );

  test("is a grid whose cells say their model, partition and state", () => {
    grid();
    const table = screen.getByRole("grid", { name: "Partitions of sales" });
    expect(
      within(table).getByRole("gridcell", { name: "sales/daily, 2 November 2026, Failed" }),
    ).toBeTruthy();
    expect(
      within(table).getByRole("gridcell", {
        name: "sales/weekly, 1 November 2026, Built, no record",
      }),
    ).toBeTruthy();
    expect(
      within(table).getByRole("gridcell", {
        name: "sales/weekly, 3 November 2026, Not in this run",
      }),
    ).toBeTruthy();
    // No stale cell: the model's row says its inputs changed (decision 0021 §6).
    expect(screen.getByText("Inputs changed since its last run: shop/orders")).toBeTruthy();
    expect(screen.getByRole("list", { name: "What each cell means" })).toBeTruthy();
  });

  test("arrows move between cells, and Enter opens one", () => {
    grid();
    const first = screen.getByRole("gridcell", { name: /sales\/daily, 3 November/ });
    expect(first.tabIndex).toBe(0);
    act(() => first.focus());
    fireEvent.keyDown(first, { key: "ArrowRight" });
    const next = screen.getByRole("gridcell", { name: /sales\/daily, 2 November/ });
    expect(next.tabIndex).toBe(0);
    expect(first.tabIndex).toBe(-1);
    fireEvent.keyDown(next, { key: "Enter" });
    const details = screen.getByRole("region", { name: "sales/daily, 2 November 2026" });
    expect(within(details).getByText(/failed and changed nothing/)).toBeTruthy();
    expect(within(details).getByRole("link", { name: "Open its last run" })).toBeTruthy();
    expect(location.search).toContain("cell=2026-11-02");
    // Shift with an arrow chooses a range of the model's partitions.
    fireEvent.keyDown(next, { key: "ArrowRight", shiftKey: true });
    expect(screen.getByRole("region", { name: /sales\/daily, 2 partitions/ })).toBeTruthy();
  });

  test("only failed is kept in the address", () => {
    grid();
    fireEvent.click(screen.getByRole("radio", { name: /Only failed/ }));
    expect(location.search).toContain("only=failed");
    expect(screen.queryByRole("rowheader", { name: /sales\/weekly/ })).toBeNull();
  });
});
