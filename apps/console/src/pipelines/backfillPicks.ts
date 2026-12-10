/**
 * The backfill sheet's picks (#685), apart from React: the cells a person picks from, by the
 * model's grain, the runs of cells picked, and the slices each run is cut into. Days are UTC days,
 * written `YYYY-MM-DD`, as the runner cuts them (`kernel/backfill.ts`): a week is Monday to
 * Sunday, a month a calendar month.
 *
 * A model stored by a grain (decision 0021) is picked by its partitions, whole, so nothing is
 * widened. A model that is not is picked by days, and each run of days is cut into slices of the
 * grain the person chose, cut to the days picked: nothing is widened there either (F12).
 */
import { MONTHS } from "./runs.ts";

export type Grain = "day" | "week" | "month";

const DAY_MS = 86_400_000;

const at = (day: string) => new Date(`${day}T00:00:00Z`);
const written = (date: Date) => date.toISOString().slice(0, 10);

/** Today, in UTC. */
export const todayOf = (now = new Date()) => written(now);

/** A day moved by `n` days. */
export const addDays = (day: string, n: number) =>
  written(new Date(at(day).getTime() + n * DAY_MS));

/** The first day of the partition that holds `day`. */
export function partitionOf(day: string, grain: Grain): string {
  if (grain === "day") return day;
  const date = at(day);
  if (grain === "month") return `${day.slice(0, 7)}-01`;
  return addDays(day, -((date.getUTCDay() + 6) % 7));
}

/** The first day of the partition after the one that starts on `starts`. */
export function nextPartition(starts: string, grain: Grain): string {
  if (grain === "day") return addDays(starts, 1);
  if (grain === "week") return addDays(starts, 7);
  const date = at(starts);
  return written(new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1)));
}

/** The last day of the partition that starts on `starts`, included. */
export const partitionLast = (starts: string, grain: Grain) =>
  addDays(nextPartition(starts, grain), -1);

/** The partitions from the one that holds `from` to the one that holds `to`, both included. */
export function partitionsBetween(from: string, to: string, grain: Grain): string[] {
  const [first, last] = from <= to ? [from, to] : [to, from];
  const out: string[] = [];
  for (let one = partitionOf(first, grain); one <= last; one = nextPartition(one, grain)) {
    out.push(one);
  }
  return out;
}

/** A run of picks that follow one another: its partitions, oldest first, and its days. */
export interface PickRun {
  starts: string[];
  /** Its first day, and its last, included: the range a backfill is asked for. */
  from: string;
  to: string;
}

/** The picks as runs of partitions that follow one another, oldest first. */
export function runsOf(picked: Iterable<string>, grain: Grain): PickRun[] {
  const runs: PickRun[] = [];
  for (const one of [...new Set(picked)].sort()) {
    const run = runs[runs.length - 1];
    if (run && nextPartition(run.starts[run.starts.length - 1] as string, grain) === one) {
      run.starts.push(one);
      run.to = partitionLast(one, grain);
    } else {
      runs.push({ starts: [one], from: one, to: partitionLast(one, grain) });
    }
  }
  return runs;
}

/**
 * The slices of a range, oldest first, as the runner cuts them: by the grain, with the first and
 * the last cut to the range. Each is its first day and its last, included.
 */
export function slicesOf(from: string, to: string, grain: Grain): { from: string; to: string }[] {
  const out: { from: string; to: string }[] = [];
  for (let one = from; one <= to; ) {
    const next = nextPartition(partitionOf(one, grain), grain);
    const last = addDays(next, -1) < to ? addDays(next, -1) : to;
    out.push({ from: one, to: last });
    one = next;
  }
  return out;
}

/** "November 2026", "2 to 8 November 2026", "4 November 2026": a slice as a person says it. */
export function sliceWords(slice: { from: string; to: string }): string {
  const [y1, m1, d1] = slice.from.split("-").map(Number) as [number, number, number];
  const [y2, m2, d2] = slice.to.split("-").map(Number) as [number, number, number];
  const month = (m: number) => MONTHS[m - 1] as string;
  if (slice.from === slice.to) return `${d1} ${month(m1)} ${y1}`;
  const wholeMonth =
    y1 === y2 && m1 === m2 && d1 === 1 && slice.to === partitionLast(slice.from, "month");
  if (wholeMonth) return `${month(m1)} ${y1}`;
  if (y1 === y2 && m1 === m2) return `${d1} to ${d2} ${month(m1)} ${y1}`;
  if (y1 === y2) return `${d1} ${month(m1)} to ${d2} ${month(m2)} ${y2}`;
  return `${d1} ${month(m1)} ${y1} to ${d2} ${month(m2)} ${y2}`;
}

/** Months from one to another, both whole: "May 2023", "May to July 2023", "November 2025 to January 2026". */
export function monthsWords(from: string, to: string): string {
  const [y1, m1] = from.split("-").map(Number) as [number, number];
  const [y2, m2] = to.split("-").map(Number) as [number, number];
  const month = (m: number) => MONTHS[m - 1] as string;
  if (y1 === y2 && m1 === m2) return `${month(m1)} ${y1}`;
  if (y1 === y2) return `${month(m1)} to ${month(m2)} ${y2}`;
  return `${month(m1)} ${y1} to ${month(m2)} ${y2}`;
}

/** A range of whole partitions in words: months as months, else as days. */
export const rangeOfWords = (from: string, to: string, grain: Grain) =>
  grain === "month" ? monthsWords(from, to) : sliceWords({ from, to });

// ----- The cells -----

/** What the partitions route says of one partition (`GET …/models/<path>/partitions`). */
export interface PartitionFact {
  starts: string;
  last: string;
  state: string;
  rows: number | null;
  pipelineRunId: string | null;
}

/** One cell of the picker: a partition, or a day of a model not stored by a grain. */
export interface PickCell {
  starts: string;
  last: string;
  /** Its short name in the cell: "N", "17", "8". */
  label: string;
  /** Its name for a person: "November 2026". */
  words: string;
  /** Whether it holds rows: unknown (undefined) for a model not stored by a grain. */
  rows: number | null | undefined;
  /** Why it cannot be picked, when it cannot. */
  off?: string | undefined;
  /** It holds today: its rows are "so far". */
  current: boolean;
}

/** One row of the picker: a year of months, a month of weeks, a week of days. */
export interface PickRow {
  label: string;
  /** A row's full name for a screen reader. */
  name: string;
  /** Null where a calendar has no day (before the 1st, after the last). */
  cells: (PickCell | null)[];
}

const SHORT = MONTHS.map((one) => one.slice(0, 3));

/** What makes a cell one that cannot be picked: past what it keeps, or not yet. */
export interface Limits {
  today: string;
  /** With `keep`: the first day kept, and the keep as the model says it. */
  firstKept?: string | null | undefined;
  keep?: string | null | undefined;
}

function offOf(starts: string, last: string, limits: Limits): string | undefined {
  if (starts > limits.today) return "Not yet";
  if (limits.firstKept && last < limits.firstKept) {
    return `Older than it keeps (${limits.keep ?? "its keep"})`;
  }
  return undefined;
}

function cellOf(
  starts: string,
  grain: Grain,
  label: string,
  facts: ReadonlyMap<string, PartitionFact> | undefined,
  limits: Limits,
): PickCell {
  const last = partitionLast(starts, grain);
  const fact = facts?.get(starts);
  return {
    starts,
    last,
    label,
    words: grain === "month" ? monthsWords(starts, starts) : sliceWords({ from: starts, to: last }),
    rows: facts ? (fact?.rows ?? null) : undefined,
    off: offOf(starts, last, limits),
    current: starts <= limits.today && limits.today <= last,
  };
}

/**
 * Months: a row for each year, from `firstYear` to this year, each January to December. On a
 * phone (`perRow` 6) a year is two rows of six.
 */
export function monthRows(
  firstYear: number,
  facts: ReadonlyMap<string, PartitionFact> | undefined,
  limits: Limits,
  perRow: 6 | 12 = 12,
): PickRow[] {
  const thisYear = Number(limits.today.slice(0, 4));
  const rows: PickRow[] = [];
  for (let year = firstYear; year <= thisYear; year++) {
    const cells = SHORT.map((_, at) =>
      cellOf(
        `${year}-${String(at + 1).padStart(2, "0")}-01`,
        "month",
        (MONTHS[at] as string).slice(0, 1),
        facts,
        limits,
      ),
    );
    if (perRow === 12) rows.push({ label: String(year), name: String(year), cells });
    else {
      rows.push({ label: String(year), name: `January to June ${year}`, cells: cells.slice(0, 6) });
      rows.push({ label: "", name: `July to December ${year}`, cells: cells.slice(6) });
    }
  }
  return rows;
}

/** Weeks: a row for each month of `year`, with the weeks whose Monday is in it. */
export function weekRows(
  year: number,
  facts: ReadonlyMap<string, PartitionFact> | undefined,
  limits: Limits,
): PickRow[] {
  const rows: PickRow[] = [];
  for (let month = 1; month <= 12; month++) {
    const first = `${year}-${String(month).padStart(2, "0")}-01`;
    const cells: PickCell[] = [];
    let monday = partitionOf(first, "week");
    if (monday < first) monday = addDays(monday, 7);
    for (; monday.slice(0, 7) === first.slice(0, 7); monday = addDays(monday, 7)) {
      cells.push(cellOf(monday, "week", String(Number(monday.slice(8))), facts, limits));
    }
    rows.push({ label: SHORT[month - 1] as string, name: `${MONTHS[month - 1]} ${year}`, cells });
  }
  return rows;
}

/** Days: a calendar month, a week to a row, Monday first. */
export function dayRows(
  month: string,
  facts: ReadonlyMap<string, PartitionFact> | undefined,
  limits: Limits,
): PickRow[] {
  const first = `${month}-01`;
  const last = partitionLast(first, "month");
  const rows: PickRow[] = [];
  for (let monday = partitionOf(first, "week"); monday <= last; monday = addDays(monday, 7)) {
    const cells = Array.from({ length: 7 }, (_, at) => {
      const day = addDays(monday, at);
      return day < first || day > last
        ? null
        : cellOf(day, "day", String(Number(day.slice(8))), facts, limits);
    });
    rows.push({
      label: "",
      name: `The week of ${sliceWords({ from: monday, to: monday })}`,
      cells,
    });
  }
  return rows;
}

/** `YYYY-MM` moved by `n` months. */
export function monthAfter(month: string, n: number): string {
  const [year, at] = month.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(year, at - 1 + n, 1)).toISOString().slice(0, 7);
}

/** The days a page of the picker asks the partitions route for: a year of weeks, a month of days. */
export function pageDays(grain: Grain, page: string): { from: string; to: string } {
  if (grain === "week") return { from: `${page}-01-01`, to: `${page}-12-31` };
  return { from: `${page}-01`, to: partitionLast(`${page}-01`, "month") };
}

// ----- Quick picks -----

export type QuickPick = "this" | "recent" | "rows";

/** The quick picks' names, by grain. */
export function quickPickLabels(grain: Grain, stored: boolean): Record<QuickPick, string> {
  if (grain === "month") {
    return { this: "This month", recent: "Last 3 months", rows: "Every month with rows" };
  }
  if (grain === "week") {
    return { this: "This week", recent: "Last 4 weeks", rows: "Every week with rows" };
  }
  return {
    this: "Today",
    recent: "Last 7 days",
    rows: stored ? "Every day with rows" : "",
  };
}

/** The partitions a quick pick picks: those that can be picked. */
export function quickPick(
  pick: QuickPick,
  grain: Grain,
  cells: readonly PickCell[],
  today: string,
): string[] {
  const now = partitionOf(today, grain);
  if (pick === "this") return [now];
  if (pick === "recent") {
    const back = grain === "month" ? 3 : grain === "week" ? 4 : 7;
    const out = [now];
    let one = now;
    for (let n = 1; n < back; n++) {
      // The partition before: a day before this one's first, then its start.
      one = partitionOf(addDays(one, -1), grain);
      out.push(one);
    }
    return out.sort();
  }
  return cells.filter((cell) => !cell.off && (cell.rows ?? 0) > 0).map((cell) => cell.starts);
}
