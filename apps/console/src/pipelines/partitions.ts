/**
 * The partition grid's data (#529, decision 0021): its columns, its rows and its cells, from the
 * two places the grid is drawn: a partitioned model's record (`GET …/models/<path>/partitions`, on
 * its derived table's page) and a backfill's model runs (`GET …/pipeline-runs/:id`, on its run's
 * page). Days are UTC days, as the runner cuts them, written `YYYY-MM-DD`.
 */
import { dayWords, MONTHS, type ModelRun, type PipelineRun } from "./runs.ts";

export type Grain = "day" | "week" | "month";

/** One partition, or one slice of a backfill: its first day and its last, both included. */
export interface GridColumn {
  starts: string;
  last: string;
}

/** What a cell shows: a partition's state and the run that left it so. */
export interface GridCell {
  /** A partition's state (`PartitionState`), or a slice's model run's status. */
  state: string;
  /** The last run that wrote it, or the run going over it. Null once pruned, or never run. */
  modelRunId: string | null;
  pipelineRunId: string | null;
  /** Its rows after its last successful write; for "Built, no record", as counted now. */
  rows?: number | null | undefined;
  succeededAt?: string | null | undefined;
  finishedAt?: string | null | undefined;
}

/** One row of the grid: a model, and its cells by the first day of each column. */
export interface GridRow {
  model: string;
  /** Said under the model's path: that its inputs changed since its last run. */
  inputsChanged?: readonly string[] | undefined;
  cells: ReadonlyMap<string, GridCell>;
}

/** `GET …/models/<path>/partitions` (#562). */
export interface ModelPartitionsAnswer {
  model: string;
  grain: Grain;
  keep: string | null;
  firstKept: string | null;
  from: string;
  to: string;
  inputsChanged: string[];
  /** Newest first. */
  partitions: (GridCell & { starts: string; last: string })[];
}

/** A model's record as the grid's one row and its columns, newest first. */
export function gridOfModel(answer: ModelPartitionsAnswer): {
  columns: GridColumn[];
  rows: GridRow[];
} {
  return {
    columns: answer.partitions.map((one) => ({ starts: one.starts, last: one.last })),
    rows: [
      {
        model: answer.model,
        inputsChanged: answer.inputsChanged,
        cells: new Map(answer.partitions.map((one) => [one.starts, one])),
      },
    ],
  };
}

/**
 * A backfill's grid: each model it ran by slices, in run order, and each slice of its range, newest
 * first. A model it ran once, whole (one that reads a backfilled model and is not incremental), is
 * not a row: it has no slices. Nothing for a run that is not a backfill.
 */
export function gridOfRun(
  run: Pick<PipelineRun, "range">,
  modelRuns: readonly ModelRun[],
): { grain: Grain; columns: GridColumn[]; rows: GridRow[] } | undefined {
  if (!run.range) return undefined;
  const columns = new Map<string, GridColumn>();
  const rows = new Map<string, Map<string, GridCell>>();
  for (const one of modelRuns) {
    if (!one.slice) continue;
    columns.set(one.slice.from, { starts: one.slice.from, last: one.slice.to });
    const cells = rows.get(one.path) ?? new Map<string, GridCell>();
    // A retry of a slice in the same run is newer: the last one listed stands.
    cells.set(one.slice.from, {
      state: one.status,
      modelRunId: one.id,
      pipelineRunId: one.pipelineRunId,
      rows: one.rows?.inserted ?? null,
      finishedAt: one.finishedAt,
    });
    rows.set(one.path, cells);
  }
  if (rows.size === 0) return undefined;
  return {
    grain: run.range.slice,
    columns: [...columns.values()].sort((a, b) => (a.starts < b.starts ? 1 : -1)),
    rows: [...rows].map(([model, cells]) => ({ model, cells })),
  };
}

/** The states "Only failed" keeps: a run that did not write the partition, by its own fault or another's. */
export const FAILED_STATES = new Set(["failed", "tests_failed", "blocked"]);

/**
 * The grid with only what failed: the rows with a cell that failed, and the columns where one did.
 */
export function onlyFailed(
  columns: readonly GridColumn[],
  rows: readonly GridRow[],
): { columns: GridColumn[]; rows: GridRow[] } {
  const failed = (cell: GridCell | undefined) =>
    cell !== undefined && FAILED_STATES.has(cell.state);
  const kept = rows.filter((row) => [...row.cells.values()].some(failed));
  return {
    rows: kept,
    columns: columns.filter((column) => kept.some((row) => failed(row.cells.get(column.starts)))),
  };
}

const SHORT_MONTHS = MONTHS.map((one) => one.slice(0, 3));
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

const parts = (day: string) => day.split("-").map(Number) as [number, number, number];

/** A partition as a person says it: "4 November 2026", "2 to 8 November 2026", "November 2026". */
export function partitionWords(column: GridColumn, grain: Grain): string {
  const [year, month] = parts(column.starts);
  if (grain === "month") return `${MONTHS[month - 1]} ${year}`;
  if (grain === "day" || column.starts === column.last) return dayWords(column.starts);
  const [toYear, toMonth, toDay] = parts(column.last);
  const [, , fromDay] = parts(column.starts);
  if (year === toYear && month === toMonth) return `${fromDay} to ${dayWords(column.last)}`;
  if (year === toYear) {
    return `${fromDay} ${MONTHS[month - 1]} to ${toDay} ${MONTHS[toMonth - 1]} ${toYear}`;
  }
  return `${dayWords(column.starts)} to ${dayWords(column.last)}`;
}

/** Days from one to another, both included: "2 to 8 November 2026", "4 November 2026". */
export const spanWords = (span: GridColumn): string => partitionWords(span, "week");

/**
 * A column's heading, in two short lines: the weekday over the day's number, the month over a
 * week's Monday, the year over a month.
 */
export function columnHeading(column: GridColumn, grain: Grain): { over: string; under: string } {
  const [year, month, day] = parts(column.starts);
  if (grain === "month") return { over: String(year), under: SHORT_MONTHS[month - 1] as string };
  if (grain === "week") return { over: SHORT_MONTHS[month - 1] as string, under: String(day) };
  const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  return { over: WEEKDAYS[weekday] as string, under: String(day) };
}

// ----- Pages -----

/** This month, as a page of the grid names it: `2026-12`. */
export const thisMonth = (now = new Date()) => now.toISOString().slice(0, 7);

/** The last day of a month `YYYY-MM`. */
const lastOfMonth = (month: string) => {
  const [year, at] = month.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(year, at, 0)).toISOString().slice(0, 10);
};

/** `YYYY-MM` moved by `n` months. */
export function monthsAfter(month: string, n: number): string {
  const [year, at] = month.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(year, at - 1 + n, 1)).toISOString().slice(0, 7);
}

/** How many months a page of each grain shows: a month of days, two years of weeks or months (decision 0021 §5). */
export const PAGE_MONTHS: Record<Grain, number> = { day: 1, week: 24, month: 24 };

/** Whether `through` is a month the grid can page to: `YYYY-MM`. */
export const isMonth = (value: string | undefined): value is string =>
  value !== undefined && /^\d{4}-(0[1-9]|1[0-2])$/.test(value);

/**
 * The days a page of the grid asks for, ending with the month `through`: that month for a model
 * partitioned by day, the two years to it for one by week or month.
 */
export function pageOf(grain: Grain, through: string): { from: string; to: string } {
  return {
    from: `${monthsAfter(through, 1 - PAGE_MONTHS[grain])}-01`,
    to: lastOfMonth(through),
  };
}

/** A page's name: "November 2026", or "December 2024 to November 2026". */
export function pageWords(grain: Grain, through: string): string {
  const name = (month: string) => {
    const [year, at] = month.split("-").map(Number) as [number, number];
    return `${MONTHS[at - 1]} ${year}`;
  };
  return PAGE_MONTHS[grain] === 1
    ? name(through)
    : `${name(monthsAfter(through, 1 - PAGE_MONTHS[grain]))} to ${name(through)}`;
}

/** The address's chosen cell, `<first day>/<model>`, in its parts. */
export function cellOf(value: string | undefined): { starts: string; model: string } | undefined {
  if (!value || !/^\d{4}-\d{2}-\d{2}\//.test(value)) return undefined;
  return { starts: value.slice(0, 10), model: value.slice(11) };
}
