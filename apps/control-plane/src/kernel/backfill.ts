/**
 * A backfill's range and its slices (decision 0019 §6, #524). A range is two days, both included.
 * Slices are cut at midnight UTC: a day, a week from Monday to Sunday, or a calendar month. The
 * first and last slices are cut to the range. Each slice is `[from, to)`: `to` is the day after
 * its last, so a slice's window is the same statement an incremental run reads, with no lookback.
 */
import { runTitle } from "@volvel/manifest";

export type SliceGrain = "day" | "week" | "month";
export const SLICE_GRAINS: readonly SliceGrain[] = ["day", "week", "month"];

export interface BackfillRange {
  /** The first day, `YYYY-MM-DD`. */
  from: string;
  /** The last day, included, `YYYY-MM-DD`. */
  to: string;
  slice: SliceGrain;
}

/** One slice: its first day, and the day after its last. */
export interface Slice {
  from: string;
  to: string;
}

const DAY_MS = 86_400_000;

/** A day written `YYYY-MM-DD` that is a day of the calendar, as midnight UTC; undefined if not. */
export function parseDay(value: string): Date | undefined {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined;
  const at = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(at.getTime()) || at.toISOString().slice(0, 10) !== value) return undefined;
  return at;
}

const written = (at: Date) => at.toISOString().slice(0, 10);

/**
 * A `date` column as the driver reads it, a Date at local midnight, or text: as `YYYY-MM-DD`. Its
 * local parts are the day's, whatever the process's time zone.
 */
export function dayOf(value: Date | string): string {
  if (typeof value === "string") return value.slice(0, 10);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
}

/** A pipeline run's range, as its record holds it; undefined for a run that is not a backfill. */
export function rangeOf(run: {
  range_from: Date | string | null;
  range_to: Date | string | null;
  slice: SliceGrain | null;
}): BackfillRange | undefined {
  if (!run.range_from || !run.range_to || !run.slice) return undefined;
  return { from: dayOf(run.range_from), to: dayOf(run.range_to), slice: run.slice };
}

/** The first day of the slice that holds `at`. */
function sliceStart(at: Date, grain: SliceGrain): Date {
  if (grain === "day") return at;
  if (grain === "month") return new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), 1));
  // Monday is the first day of a week: getUTCDay is 0 for Sunday.
  const back = (at.getUTCDay() + 6) % 7;
  return new Date(at.getTime() - back * DAY_MS);
}

/** The first day of the slice after the one that starts at `start`. */
function nextStart(start: Date, grain: SliceGrain): Date {
  if (grain === "day") return new Date(start.getTime() + DAY_MS);
  if (grain === "week") return new Date(start.getTime() + 7 * DAY_MS);
  return new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 1));
}

/**
 * The slices of a range, oldest first. Counting stops past `most`, so a range of a century by day
 * is not cut whole to be refused: the answer then has `most + 1` slices.
 */
export function slicesOf(range: BackfillRange, most = Number.POSITIVE_INFINITY): Slice[] {
  const first = parseDay(range.from);
  const last = parseDay(range.to);
  if (!first || !last || last < first) return [];
  const end = new Date(last.getTime() + DAY_MS);
  const slices: Slice[] = [];
  let at = first;
  while (at < end && slices.length <= most) {
    const next = nextStart(sliceStart(at, range.slice), range.slice);
    const to = next < end ? next : end;
    slices.push({ from: written(at), to: written(to) });
    at = to;
  }
  return slices;
}

/**
 * The partitions of a partitioned model (decision 0021) are its grain's slices, whole: a run or a
 * backfill that touches one writes all of it. Each is named by its first day.
 */

/** The first day of the partition that holds a day: `2026-03-01` for `2026-03-17` by month. */
export function partitionOf(day: string, grain: SliceGrain): string {
  const at = parseDay(day);
  return at ? written(sliceStart(at, grain)) : day;
}

/** The last day of the partition that holds a day: `2026-03-31` for `2026-03-17` by month. */
export function partitionLast(day: string, grain: SliceGrain): string {
  const at = parseDay(day);
  if (!at) return day;
  return written(new Date(nextStart(sliceStart(at, grain), grain).getTime() - DAY_MS));
}

/** The first day after the partition that starts on `starts`. */
export function partitionEnd(starts: string, grain: SliceGrain): string {
  const at = parseDay(starts);
  return at ? written(nextStart(sliceStart(at, grain), grain)) : starts;
}

/** A slice widened to the whole partitions it touches: `to` stays the day after its last. */
export function wholeSlice(slice: Slice, grain: SliceGrain): Slice {
  const end = parseDay(slice.to);
  if (!parseDay(slice.from) || !end) return slice;
  const last = written(new Date(end.getTime() - DAY_MS));
  return {
    from: partitionOf(slice.from, grain),
    to: partitionEnd(partitionOf(last, grain), grain),
  };
}

/** A range widened to the whole partitions it touches. */
export function wholePartitions(range: BackfillRange, grain: SliceGrain): BackfillRange {
  if (!parseDay(range.from) || !parseDay(range.to)) return range;
  return { from: partitionOf(range.from, grain), to: partitionLast(range.to, grain), slice: grain };
}

/**
 * The partitions from the one that holds `first` to the one that holds `last`, both included, by
 * their first days, oldest first. Counting stops past `most`.
 */
export function partitionsBetween(
  first: string,
  last: string,
  grain: SliceGrain,
  most = Number.POSITIVE_INFINITY,
): string[] {
  return slicesOf(wholePartitions({ from: first, to: last, slice: grain }, grain), most).map(
    (one) => one.from,
  );
}

/**
 * The first day a partitioned model keeps (decision 0021 §7): the first day of the partition that
 * holds `today` less `keep`. With `keep: 24 months` by month on 6 December 2026, 1 December 2024.
 */
export function firstKeptDay(
  keep: { amount: number; unit: "day" | "week" | "month" },
  grain: SliceGrain,
  today: Date,
): string {
  const day = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()));
  let back: Date;
  if (keep.unit === "month") {
    // The same day of the month that many months before, or that month's last day.
    const month = Date.UTC(day.getUTCFullYear(), day.getUTCMonth() - keep.amount, 1);
    const first = new Date(month);
    const days = new Date(
      Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0),
    ).getUTCDate();
    back = new Date(month + (Math.min(day.getUTCDate(), days) - 1) * DAY_MS);
  } else {
    back = new Date(day.getTime() - keep.amount * (keep.unit === "week" ? 7 : 1) * DAY_MS);
  }
  return written(sliceStart(back, grain));
}

/** A partition as words: "2026-03-04", "the week of 2026-03-02", "March 2026". */
export function partitionWords(starts: string, grain: SliceGrain): string {
  if (grain === "day") return starts;
  if (grain === "week") return `the week of ${starts}`;
  const at = parseDay(starts);
  return at
    ? at.toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" })
    : starts;
}

/** The last day of a slice, included: the day before its `to`. */
const lastDay = (slice: Slice) => {
  const end = parseDay(slice.to);
  return end ? written(new Date(end.getTime() - DAY_MS)) : slice.to;
};

/** A slice's days: "2026-03-04", or "2026-03-02 to 2026-03-08" for more than one. */
export function sliceWords(slice: Slice | undefined): string {
  if (!slice) return "its slice";
  const last = lastDay(slice);
  return slice.from === last ? slice.from : `${slice.from} to ${last}`;
}

/** A model run's slice for the API: its place, its first day and its last, both included. */
export function sliceOf(
  slices: Slice[],
  at: number | null,
): { at: number; from: string; to: string } | null {
  if (at === null) return null;
  const slice = slices[at];
  if (!slice) return null;
  return { at, from: slice.from, to: lastDay(slice) };
}

/** The words of a slice size, for a count of them: "a day", "31 slices of a day". */
const GRAIN_WORDS: Record<SliceGrain, string> = { day: "a day", week: "a week", month: "a month" };

/** The words of a list of paths, as code: `a`, `a` and `b`, `a`, `b` and `c`. */
const pathsWords = (paths: readonly string[]) => {
  const coded = paths.map((one) => `\`${one}\``);
  return coded.length > 1 ? `${coded.slice(0, -1).join(", ")} and ${coded.at(-1)}` : coded[0];
};

/**
 * What a backfill will do, before it starts (#531, POLISH-010): the slices and the models first,
 * then what each slice writes. Said by the assistant's card; the console's backfill dialog (#530)
 * says the same facts, so the two agree (POLISH-002).
 */
export function backfillWords(
  model: string,
  range: BackfillRange,
  plan: {
    slices: readonly Slice[];
    order: readonly string[];
    sliced: readonly string[];
    /** `model` is a pipeline's path: a backfill of it and its sub-pipelines (#797). */
    pipeline?: boolean | undefined;
    /** That pipeline's title, which names it (#812). */
    title?: string | null | undefined;
    /** The models a pause holds, so it skips them. */
    paused?: readonly string[] | undefined;
    /** The models it leaves out, because their tables had rows before their first run (#1340). */
    filled?: readonly string[] | undefined;
  },
): string {
  const n = plan.slices.length;
  const slices = `${n.toLocaleString("en-US")} ${n === 1 ? "slice" : "slices"} of ${GRAIN_WORDS[range.slice]}`;
  const days = range.from === range.to ? `on ${range.from}` : `from ${range.from} to ${range.to}`;
  if (plan.pipeline) return pipelineBackfillWords(model, plan, { slices, days });
  const { sliced, once, runs } = backfillRuns(plan);
  const others = sliced.filter((one) => one !== model);
  const after = [
    others.length > 0
      ? `${pathsWords(others)} ${others.length === 1 ? "runs" : "run"} the same slices`
      : "",
    once.length > 0
      ? `${pathsWords(once)} ${once.length === 1 ? "runs" : "run"} once, after the last slice`
      : "",
  ].filter(Boolean);
  return [
    `Backfill the model \`${model}\` ${days}: ${slices}, each a run of its own, oldest first, that writes the rows of its days again.`,
    ...(after.length > 0 ? [`Then ${after.join(", and ")}.`] : []),
    ...skipWords("backfill", plan.order, plan),
    `${runs.toLocaleString("en-US")} model ${runs === 1 ? "run" : "runs"} in all.`,
  ].join(" ");
}

/**
 * A pipeline as the assistant's card names it, by the rule every place follows (#812, `runTitle`):
 * its title with its path beside it, "Sales (`sales`)", or its path alone.
 */
export const pipelineNamed = (pipeline: string, title?: string | null): string => {
  const named = runTitle({ model: pipeline, pipeline, pipelineTitle: title ?? null });
  return named.title ? `${named.title} (\`${named.path}\`)` : `\`${named.path}\``;
};

/** The folder a model is in: its path less its name. Empty at the top. */
const folderOfPath = (path: string) =>
  path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";

/**
 * What a start runs, and how many model runs that is: each model once, or once for each slice. A
 * model that a pause holds, or that is left out (`skips`), does not run. This is the one rule for
 * it: the API's check, and so the CLI and the console, and the assistant's cards count by it.
 */
export function whatRuns<
  T extends { slices: number | null; paused?: boolean; skips?: string | boolean | null },
>(models: readonly T[]): { running: T[]; runs: number } {
  const running = models.filter((one) => !one.paused && !one.skips);
  return { running, runs: running.reduce((sum, one) => sum + (one.slices ?? 1), 0) };
}

/** Said of the models that a run does not run: those a pause holds, and those left out (#1340). */
export function skipWords(
  what: "run" | "backfill",
  order: readonly string[],
  not: { paused?: readonly string[] | undefined; filled?: readonly string[] | undefined },
): string[] {
  const paused = order.filter((one) => not.paused?.includes(one));
  const filled = order.filter((one) => not.filled?.includes(one));
  return [
    ...(paused.length > 0
      ? [
          `A pause holds ${pathsWords(paused)}, so the ${what} skips ${paused.length === 1 ? "it" : "them"}.`,
        ]
      : []),
    ...(filled.length > 0
      ? [
          `${pathsWords(filled)} ${filled.length === 1 ? "does" : "do"} not run: the table had rows before the model's first run, and a run adds all its rows again.`,
        ]
      : []),
  ];
}

/** The models of a backfill's plan that run in slices, those that run once, and all their runs. */
function backfillRuns(plan: {
  slices: readonly Slice[];
  order: readonly string[];
  sliced: readonly string[];
  paused?: readonly string[] | undefined;
  filled?: readonly string[] | undefined;
}) {
  const { running, runs } = whatRuns(
    plan.order.map((path) => ({
      path,
      slices: plan.sliced.includes(path) ? plan.slices.length : null,
      paused: plan.paused?.includes(path) ?? false,
      skips: plan.filled?.includes(path) ?? false,
    })),
  );
  const paths = (inSlices: boolean) =>
    running.filter((one) => (one.slices !== null) === inSlices).map((one) => one.path);
  return { sliced: paths(true), once: paths(false), runs };
}

/**
 * A pipeline's backfill in words (#797, decision 0031 §7): the pipeline and its sub-pipelines, the
 * slices, which models run each slice and which run once, and which a pause skips.
 */
function pipelineBackfillWords(
  pipeline: string,
  plan: {
    slices: readonly Slice[];
    order: readonly string[];
    sliced: readonly string[];
    paused?: readonly string[] | undefined;
    filled?: readonly string[] | undefined;
    title?: string | null | undefined;
  },
  said: { slices: string; days: string },
): string {
  const subs = [
    ...new Set(plan.order.map(folderOfPath).filter((folder) => folder.startsWith(`${pipeline}/`))),
  ].sort();
  const what =
    subs.length === 0
      ? `the pipeline ${pipelineNamed(pipeline, plan.title)}`
      : `the pipeline ${pipelineNamed(pipeline, plan.title)} and its ${subs.length === 1 ? "sub-pipeline" : "sub-pipelines"} ${pathsWords(subs)}`;
  const { sliced, once, runs } = backfillRuns(plan);
  const each = [
    sliced.length > 0
      ? `${pathsWords(sliced)} ${sliced.length === 1 ? "runs" : "run"} each slice${sliced.length > 1 ? ", in the order they read each other" : ""}`
      : "",
    once.length > 0
      ? `${pathsWords(once)} ${once.length === 1 ? "runs" : "run"} once, after the last slice of what ${once.length === 1 ? "it reads" : "they read"}`
      : "",
  ].filter(Boolean);
  return [
    `Backfill ${what} ${said.days}: ${said.slices}, each a run of its own, oldest first, that writes the rows of its days again.`,
    ...(each.length > 0 ? [`${upperFirst(each.join("; "))}.`] : []),
    ...skipWords("backfill", plan.order, plan),
    `${runs.toLocaleString("en-US")} model ${runs === 1 ? "run" : "runs"} in all.`,
  ].join(" ");
}

const upperFirst = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
