/**
 * The pieces every pipelines screen shares (#402), so that the model editor (#403), the graph
 * (#404), Build › Pipelines (#405), run pages (#406), the deploy review (#407) and a derived
 * table's page (#408) say the same things in the same words (POLISH-002, POLISH-013):
 *
 * - a model's status, with what readers of its derived table see now;
 * - the Derived tag, and what a derived table says where its rows would be changed;
 * - the write-mode sentence;
 * - the impact preview, before a save, a run, a run with what reads it, a deploy or a rename.
 *
 * The draft mark and the ownership tag are in `status.tsx`, beside the other states and tags.
 *
 * Props are plain data, not the server's types: the model resource (#398), the runner (#401)
 * and the routes that serve them map their answers onto these shapes.
 */
import { Button, Notice } from "@volvel/ui";
import { RotateCcw } from "lucide-react";
import type { ReactNode } from "react";
import type { ApiError } from "../api.ts";
import { dayWords, MONTHS } from "../pipelines/runs.ts";
import { Link } from "../router.tsx";
import { PermissionTo } from "./Can.tsx";
import { count, counted, listOf, roughlyCounted } from "./format.ts";
import { Loading } from "./LoadState.tsx";
import { objectHref } from "./objects.tsx";
import { Code, type State, StatePill, Tag } from "./status.tsx";
import { Time } from "./Time.tsx";

// ----- Status -----

/** A model's status, as its node, its row and its derived table show it. */
export type ModelStatus =
  | "fresh"
  | "stale"
  | "queued"
  | "running"
  | "failed"
  | "tests_failing"
  | "blocked"
  | "never_built"
  | "paused";

/** Every model status, in the order a legend or a filter lists them. */
export const MODEL_STATUSES: readonly ModelStatus[] = [
  "fresh",
  "stale",
  "queued",
  "running",
  "failed",
  "tests_failing",
  "blocked",
  "never_built",
  "paused",
];

/**
 * A model run's status as the runner records it (decision 0014, section 1). The words people
 * see for each are `modelRunState`'s.
 */
export type ModelRunStatus =
  | "waiting"
  | "queued"
  | "running"
  | "succeeded"
  | "failed"
  | "tests_failed"
  | "blocked"
  | "skipped"
  | "cancelled";

/**
 * The state a model run is shown in. A run waiting for the models it reads is Queued, as a run
 * waiting for a worker is; the record's own word is kept for anything this console does not know.
 */
export function modelRunState(status: string): State | (string & {}) {
  switch (status) {
    case "waiting":
      return "queued";
    case "tests_failed":
      return "tests_failing";
    case "cancelled":
      return "canceled";
    default:
      return status;
  }
}

/**
 * A partition's state as the server says it (decision 0021 §5): how the last run that wrote it
 * ended, a run going over it, or "Built, no record" and "never run". In a backfill's grid a
 * slice's cell is its model run's status, so `blocked` and `skipped` may be given too.
 */
export type PartitionState =
  | "succeeded"
  | "failed"
  | "tests_failed"
  | "cancelled"
  | "waiting"
  | "queued"
  | "running"
  | "built_no_record"
  | "never_run"
  | "blocked"
  | "skipped";

/**
 * The state a partition is shown in: a run's words, as `modelRunState` says them (a partition's
 * last run failed its tests is "Tests failing", as that run's row says), and the two a partition
 * has of its own.
 */
export const partitionState = (state: string): State | (string & {}) => modelRunState(state);

/** Every state a partition's cell is drawn in, in the order the grid's legend lists them. */
export const PARTITION_STATES: readonly State[] = [
  "succeeded",
  "failed",
  "tests_failing",
  "running",
  "queued",
  "canceled",
  "blocked",
  "built_no_record",
  "never_run",
];

/** What a partition's state means for its rows, said beside its pill. */
export function partitionSentence(state: string): string {
  switch (partitionState(state)) {
    case "succeeded":
      return "Its last run wrote it.";
    case "failed":
      return "Its last run failed and changed nothing: it keeps the rows it had.";
    case "tests_failing":
      return "Its last run's tests failed, so that run's rows were not kept: it keeps the rows it had.";
    case "canceled":
      return "Its last run was canceled before it ended: it keeps the rows it had.";
    case "queued":
      return "A run will write it, after what runs before it.";
    case "running":
      return "A run is writing it now. Readers see its rows as they were until the run ends.";
    case "blocked":
      return "A model it reads did not succeed for these days, so it did not run.";
    case "skipped":
      return "Its model is paused, so it did not run.";
    case "built_no_record":
      return "It has rows that no run recorded: written before the model was partitioned, by a full refresh, or copied by a clone or an import.";
    case "never_run":
      return "No run has written it, and it holds no rows.";
    default:
      return "";
  }
}

/** What a model's status is worked out from. Each part comes from the server. */
export interface ModelFacts {
  /** The model's run that has not ended, if one has been started. */
  current?: { status: string } | null | undefined;
  /** The last run that ended, or null when it has never run. */
  last?: { status: string } | null | undefined;
  /** Whether an input changed after the last successful run read it (decision 0014, section 5). */
  inputsChanged?: boolean | undefined;
  /** Whether its schedule and "inputs changed" are paused. */
  paused?: boolean | undefined;
}

/**
 * A model's status from its runs, one rule for every screen: what is happening now first, then
 * what went wrong last, then a pause, then whether its inputs moved on.
 */
export function modelStatusOf(facts: ModelFacts): ModelStatus {
  const now = facts.current?.status;
  if (now === "running") return "running";
  if (now === "waiting" || now === "queued") return "queued";
  const last = facts.last?.status;
  if (last === "failed") return "failed";
  if (last === "tests_failed") return "tests_failing";
  if (last === "blocked") return "blocked";
  if (!facts.last) return facts.paused ? "paused" : "never_built";
  if (facts.paused) return "paused";
  return facts.inputsChanged ? "stale" : "fresh";
}

/**
 * Which status a pipeline (a folder of models) shows when its models differ: what needs a person
 * first, then what is behind, then what is happening now. First is worst. The list (#405) and
 * a folder collapsed on the graph (#404) both take it.
 */
const PIPELINE_ORDER: readonly ModelStatus[] = [
  "failed",
  "tests_failing",
  "blocked",
  "stale",
  "running",
  "queued",
  "paused",
  "never_built",
  "fresh",
];

/**
 * A pipeline's status from its models' (#405; a folder collapsed into one node on the graph, #404,
 * takes the same): the worst of them, and how many models have it. `undefined` with no models.
 */
export function pipelineStatusOf(
  statuses: readonly ModelStatus[],
): { status: ModelStatus; count: number } | undefined {
  const status = PIPELINE_ORDER.find((one) => statuses.includes(one));
  return status === undefined
    ? undefined
    : { status, count: statuses.filter((one) => one === status).length };
}

/**
 * What the people who read a model's derived table see now, for each status. `built` is false
 * when no run of it has ever kept its rows: the table is then empty, whatever the status.
 */
export function modelStatusSentence(status: ModelStatus, built = true): string {
  const rows = built ? "Readers see the rows of its last good run" : "Readers see an empty table";
  switch (status) {
    case "fresh":
      return "Up to date with its inputs. Readers see rows built from the newest ones.";
    case "stale":
      return `An input changed after its last run. ${rows} until it runs again.`;
    case "queued":
      return `Waiting for its turn, or for the models it reads. ${rows} until it ends.`;
    case "running":
      return `Running now. ${rows} until it ends, then the new ones all at once.`;
    case "failed":
      return `Its last run failed and changed nothing. ${rows}.`;
    case "tests_failing":
      return `Its last run's tests failed, so its rows were not kept. ${rows}.`;
    case "blocked":
      return `A model it reads failed, so it did not run. ${rows}.`;
    case "never_built":
      return "It has not run yet. Readers see an empty table.";
    case "paused":
      return `Its schedule is paused: it runs only when started by hand. ${rows}.`;
  }
}

/**
 * A model's status as a pill, with what readers see now after it when `explain` is set (a
 * header, a sheet), or as the pill alone in a cell or on a card.
 */
export function ModelStatusPill({
  status,
  built = true,
  explain = false,
}: {
  status: ModelStatus;
  built?: boolean;
  explain?: boolean;
}) {
  return (
    <StatePill state={status} detail={explain ? modelStatusSentence(status, built) : undefined} />
  );
}

// ----- Derived tables -----

/** Anything that may be a derived table: a table of the list, of the catalog, of a picker. */
export interface MaybeDerived {
  /** The path of the model that builds it, when it is a derived table (decision 0013). */
  builtBy?: string | null | undefined;
}

export const isDerived = (table: MaybeDerived): boolean => Boolean(table.builtBy);

/**
 * The Derived tag beside a table's name. It is fixed when the table is made, so a tag, not a
 * state (`status.tsx`).
 */
export function DerivedTag() {
  return <Tag tone="neutral">Derived</Tag>;
}

/** What a derived table says where its rows would be changed: one sentence, as the server's refusal says it. */
export const derivedNote = (builtBy: string): string =>
  `Built by ${builtBy}. Change the model, not the rows.`;

/**
 * The same sentence with the model's path set as code, for a place that draws it. A long path
 * breaks where it must, never past the edge of a phone's window (#408).
 */
export function DerivedNote({ builtBy, link }: { builtBy: string; link?: string | undefined }) {
  return (
    <span className="min-w-0 [overflow-wrap:anywhere]">
      Built by{" "}
      {link ? (
        <Link to={objectHref(link, "model", builtBy)} className="font-mono text-code">
          {builtBy}
        </Link>
      ) : (
        <Code>{builtBy}</Code>
      )}
      . Change the model, not the rows.
    </span>
  );
}

/**
 * The tables a picker that writes may offer: a form, an action that makes or changes a record,
 * a page's record, a reference. Derived tables are left out (the owner's decision on #412).
 */
export const writableTables = <T extends MaybeDerived>(tables: readonly T[]): T[] =>
  tables.filter((table) => !isDerived(table));

/**
 * The line under a picker that writes, when derived tables were left out of it, or nothing.
 */
export function derivedLeftOut(tables: readonly MaybeDerived[]): string | undefined {
  const left = tables.filter(isDerived).length;
  if (left === 0) return undefined;
  return `${left === 1 ? "1 derived table is" : `${count(left)} derived tables are`} left out: a model builds ${left === 1 ? "its" : "their"} rows, and only the model changes them.`;
}

/** `derivedLeftOut` as a field's `hint`, spread into the field: `{...leftOutHint(tables)}`. */
export function leftOutHint(tables: readonly MaybeDerived[]): { hint?: string } {
  const said = derivedLeftOut(tables);
  return said ? { hint: said } : {};
}

// ----- Write modes -----

/** How a model writes its derived table (decision 0012), and `history` keeps each version (decision 0020). */
export type WriteMode = "replace" | "append" | "merge" | "history";

/** What the last run wrote, as the runner records it (decision 0012, "Counts"). */
export interface WriteCounts {
  inserted: number;
  updated?: number | undefined;
  deleted?: number | undefined;
  /** For a history: versions closed for a change, and for a key no longer given. */
  closed?: number | undefined;
  gone?: number | undefined;
}

/** How an incremental model reads (decision 0019): past the highest `by`, less `lookback`. */
export interface IncrementalReads {
  by: string;
  lookback?: string | number | undefined;
}

/** "1 day", "6 hours", "1,000": a lookback as a model says it, or its default for a time or a day. */
export function lookbackWords(lookback: string | number | undefined): string {
  if (lookback === undefined) return "1 day";
  return typeof lookback === "number" ? count(lookback) : lookback;
}

/**
 * An extract's sentence (decision 0018; #527), what it copies of its source table and how: "Copies
 * the whole table each run, in place of the rows it had." or "Copies the rows whose `updated_at`
 * is past the last copy, looking back 2 days, merged on `id`." A name is `{ code }`.
 */
function copyParts(
  mode: WriteMode,
  key: readonly string[],
  reads: IncrementalReads | null | undefined,
): (string | { code: string })[] {
  const keys = (lead: string) => [
    lead,
    ...(key.length === 0
      ? [" its key"]
      : key.flatMap((one, index) => [
          index === 0 ? " " : index === key.length - 1 ? " and " : ", ",
          { code: one },
        ])),
    ".",
  ];
  // Append is never incremental (decision 0019, owner).
  if (reads?.by && mode !== "append") {
    const start = [
      "Copies the rows whose ",
      { code: reads.by },
      ` is past the last copy, looking back ${lookbackWords(reads.lookback)},`,
    ];
    if (mode === "merge") return [...start, ...keys(" merged on")];
    if (mode === "history") return [...start, ...keys(" keeping each version by")];
    return [...start, " in place of the rows of that window."];
  }
  if (mode === "merge") return keys("Copies the whole table each run, merged on");
  if (mode === "history") return keys("Copies the whole table each run, keeping each version by");
  if (mode === "append") return ["Copies the whole table each run, added to the rows it has."];
  return ["Copies the whole table each run, in place of the rows it had."];
}

/**
 * What becomes of a row deleted at the source (#521, decision 0018 §8): a data source does not
 * say a row is gone, so only a read of the whole table sees it. Nothing for a model that replaces
 * the whole table, which drops it at its next run.
 */
export function sourceDeletesSentence(
  mode: WriteMode,
  reads: IncrementalReads | null | undefined,
): string | undefined {
  if (reads?.by && mode !== "append") {
    return "A row deleted at the source is not seen by a copy of only new rows: it stays here until a full refresh reads the whole table.";
  }
  if (mode === "merge") {
    return "A row deleted at the source stays here: a merge adds and changes rows, and removes none. Replace all rows to drop it.";
  }
  if (mode === "append") return "Each run adds every row of the source again.";
  if (mode === "history") {
    return "A row deleted at the source has its current version closed at the next run, which reads the whole table, unless it keeps keys no longer given.";
  }
  return undefined;
}

/** The parts of the sentence: the mode, the merge key, how it reads, and what the last run wrote. */
function writeModeParts(
  mode: WriteMode,
  key: readonly string[],
  last: WriteCounts | null | undefined,
  ran: boolean | undefined,
  reads: IncrementalReads | null | undefined,
): {
  lead: string;
  keys: readonly string[];
  /** What ends the first sentence, after the keys. */
  close: string;
  /** " Reads only new rows by", then `by` as code, then `rest`: said only of an incremental model. */
  reads?: { by: string; rest: string } | undefined;
  after: string;
} {
  const lastRun = (said: string) => ` Last run: ${said}.`;
  // Only a model known not to have run says so. One that ran without a row count (a run that
  // failed), and one whose runs the caller does not know, say nothing of its runs (#494).
  const never = ran === false ? " Not run yet." : "";
  // Append is never incremental (decision 0019, owner): the check refuses it, so it says none.
  const read =
    reads?.by && mode !== "append"
      ? { by: reads.by, rest: `, looking back ${lookbackWords(reads.lookback)}.` }
      : undefined;
  if (mode === "merge") {
    return {
      lead: key.length > 0 ? "Merges on" : "Merges on its key",
      keys: key,
      close: ".",
      reads: read,
      after: last
        ? lastRun(`${count(last.inserted)} new, ${count(last.updated ?? 0)} changed`)
        : never,
    };
  }
  if (mode === "history") {
    const closed = (last?.closed ?? 0) + (last?.gone ?? 0);
    return {
      lead: key.length > 0 ? "Keeps each version by" : "Keeps each version by its key",
      keys: key,
      close: ".",
      reads: read,
      after: last ? lastRun(`${count(last.inserted)} opened, ${count(closed)} closed`) : never,
    };
  }
  if (mode === "append") {
    return {
      lead: "Adds rows.",
      keys: [],
      close: "",
      after: last ? lastRun(`${count(last.inserted)} added`) : never,
    };
  }
  // A replace that reads only new rows replaces the rows of its window (decision 0019 §4).
  return {
    lead: read ? "Replaces the rows of its window." : "Replaces all rows.",
    keys: [],
    close: "",
    reads: read,
    after: last ? lastRun(counted(last.inserted, "row")) : never,
  };
}

/**
 * What a history's run wrote (decision 0020 §8): "Opened 11,000 versions (1,000 new keys). Closed
 * 10,000 that changed and 1,000 no longer given. 989,000 unchanged." Versions opened for a changed
 * key are as many as it closed for a change; the rest are new keys. With `given`, the keys it read
 * and left as they were are counted too. One place for the run page and the table's page.
 */
export function historyWritten(rows: {
  given?: number | undefined;
  inserted: number;
  updated?: number | undefined;
  closed?: number | undefined;
  gone?: number | undefined;
}): string {
  const closed = rows.closed ?? 0;
  const gone = rows.gone ?? 0;
  const updated = rows.updated ?? 0;
  const fresh = Math.max(rows.inserted - closed, 0);
  const versions = (n: number) => (n === 1 ? "1 version" : `${count(n)} versions`);
  const parts: string[] = [];
  if (rows.inserted > 0) {
    parts.push(
      `Opened ${versions(rows.inserted)}${fresh > 0 ? ` (${fresh === 1 ? "1 new key" : `${count(fresh)} new keys`})` : ""}.`,
    );
  }
  if (closed + gone > 0) {
    const why = listOf(
      [
        closed > 0 ? `${count(closed)} that changed` : "",
        gone > 0 ? `${count(gone)} no longer given` : "",
      ].filter(Boolean),
    );
    parts.push(`Closed ${why}.`);
  }
  if (updated > 0) parts.push(`Changed ${count(updated)} in place.`);
  if (rows.given !== undefined) {
    const unchanged = Math.max(rows.given - rows.inserted - updated, 0);
    if (unchanged > 0 || parts.length === 0) parts.push(`${count(unchanged)} unchanged.`);
  }
  return parts.length === 0 ? "No version changed." : parts.join(" ");
}

/** A partitioned model's grain (decision 0021): its window covers whole partitions. */
export type PartitionGrain = "day" | "week" | "month";

/**
 * How a run read and wrote, as its model said when it started (#625), kept on the run: a run's
 * page says what it did from this, never from today's definition. Null for a run made before 0.12.
 */
export interface ModelRunReads {
  key: readonly string[];
  by: string | null;
  lookback: string | number | null;
  partition: PartitionGrain | null;
}

/** What one run read, for the sentence said of a run rather than of a model (#625). */
export interface RunRead {
  /** As the run kept it; null or left out for a run made before 0.12, said without it. */
  reads?: ModelRunReads | null | undefined;
  /** The rows it read by its `by`: a window, or `from` null for every row. Null for a full read. */
  window?: { by: string; from: string | null; to: string | null } | null | undefined;
  /** A backfill's slice: it reads its days alone, with no lookback (decision 0019 §6). */
  slice?: boolean | undefined;
}

const DAY_MS = 86_400_000;
const utcDay = (value: string): Date => new Date(`${value.slice(0, 10)}T00:00:00Z`);
const isoDay = (at: Date) => at.toISOString().slice(0, 10);
// A UTC day in the words a backfill's range and the partition grid use (`dayWords`, `MONTHS`).
const monthYear = (at: Date) => `${MONTHS[at.getUTCMonth()]} ${at.getUTCFullYear()}`;
const dayMonthYear = (at: Date) => dayWords(isoDay(at));

/**
 * The whole partitions a window covers (decision 0021 §3), as a person says them, and how many:
 * "November and December 2026", "1 to 7 December 2026", "the weeks of 23 and 30 November 2026".
 * `to` is not included: a date's is the day after the last, a time's is when the run started.
 */
export function partitionsCovered(
  from: string,
  to: string | null,
  grain: PartitionGrain,
): { words: string; count: number } {
  const first = utcDay(from);
  // A bound at midnight is not included; a time past it is in that day.
  const end = to === null ? first : utcDay(to);
  const last =
    to === null || (to.length > 10 && !/ 00:00:00(\.0+)?([+-]|$)/.test(to.slice(10)))
      ? end
      : new Date(Math.max(end.getTime() - DAY_MS, first.getTime()));
  if (grain === "month") {
    const months =
      (last.getUTCFullYear() - first.getUTCFullYear()) * 12 +
      last.getUTCMonth() -
      first.getUTCMonth() +
      1;
    if (months <= 1) return { words: monthYear(first), count: 1 };
    const sameYear = first.getUTCFullYear() === last.getUTCFullYear();
    const start = sameYear ? monthYear(first).replace(/ \d+$/, "") : monthYear(first);
    return { words: `${start} ${months === 2 ? "and" : "to"} ${monthYear(last)}`, count: months };
  }
  // A week starts on Monday, as `date_trunc` has it.
  const weekOf = (at: Date) => new Date(at.getTime() - ((at.getUTCDay() + 6) % 7) * DAY_MS);
  const a = grain === "week" ? weekOf(first) : first;
  const b = grain === "week" ? weekOf(last) : last;
  const n = Math.round((b.getTime() - a.getTime()) / DAY_MS / (grain === "week" ? 7 : 1)) + 1;
  const span =
    isoDay(a) === isoDay(b)
      ? dayMonthYear(a)
      : `${a.getUTCMonth() === b.getUTCMonth() && a.getUTCFullYear() === b.getUTCFullYear() ? String(a.getUTCDate()) : dayMonthYear(a)} ${grain === "week" && n === 2 ? "and" : "to"} ${dayMonthYear(b)}`;
  if (grain === "week")
    return { words: `${n === 1 ? "the week" : "the weeks"} of ${span}`, count: n };
  return { words: span, count: n };
}

/**
 * The sentence said of one run (#625): how it wrote, and of an incremental model, what it read
 * this time. An extract's run that read a window does not say it copied the whole table, and a
 * partitioned model's says the whole partitions it rewrote. A run made before 0.12, which kept
 * neither its key nor its lookback, says "its key" and no lookback, never more than it knows.
 */
function runParts(mode: WriteMode, copies: boolean, run: RunRead): (string | { code: string })[] {
  const key = run.reads?.key ?? [];
  const keys = (lead: string) => [
    lead,
    ...(key.length === 0
      ? [" its key"]
      : key.flatMap((one, index) => [
          index === 0 ? " " : index === key.length - 1 ? " and " : ", ",
          { code: one },
        ])),
    ".",
  ];
  const window = run.window;
  const from = window?.from ?? null;
  // Append is never incremental (decision 0019, owner).
  const windowed = Boolean(window && from !== null && mode !== "append");
  const incremental = Boolean(run.reads?.by || window);
  const lookback = run.reads ? lookbackWords(run.reads.lookback ?? undefined) : undefined;
  const grain = run.reads?.partition ?? null;
  const covered =
    windowed && grain && from !== null
      ? partitionsCovered(from, window?.to ?? null, grain)
      : undefined;
  const whole = covered
    ? `${covered.count === 1 ? `a whole ${grain}` : `whole ${grain}s`}: ${covered.words}`
    : "";
  if (copies) {
    if (!windowed) {
      // It read every row: each run of a model that is not incremental does; an incremental
      // one's did this time (a first run, a full refresh), so not "each run".
      const lead = incremental ? "Copies the whole table" : "Copies the whole table each run";
      if (mode === "merge") return keys(`${lead}, merged on`);
      if (mode === "history") return keys(`${lead}, keeping each version by`);
      if (mode === "append") return [`${lead}, added to the rows it has.`];
      return [`${lead}, in place of the rows it had.`];
    }
    const start: (string | { code: string })[] = run.slice
      ? ["Copies the rows of its slice,"]
      : [
          "Copies the rows whose ",
          { code: window?.by ?? "" },
          ` is past the last copy${lookback ? `, looking back ${lookback}` : ""},`,
        ];
    if (mode === "merge") return [...start, ...keys(" merged on")];
    if (mode === "history") return [...start, ...keys(" keeping each version by")];
    return [...start, ` in place of the rows of that ${run.slice ? "slice" : "window"}.`];
  }
  const lead: (string | { code: string })[] =
    mode === "merge"
      ? keys("Merges on")
      : mode === "history"
        ? keys("Keeps each version by")
        : mode === "append"
          ? ["Adds rows."]
          : !windowed
            ? ["Replaces all rows."]
            : covered
              ? [`Rewrites ${whole}.`]
              : [`Replaces the rows of its ${run.slice ? "slice" : "window"}.`];
  if (!windowed) return lead;
  // A merge's or a history's partitions: read whole, as a replace's are rewritten.
  const partitions = covered && mode !== "replace" ? `, in ${whole}` : "";
  if (run.slice) return partitions ? [...lead, ` Reads ${whole}.`] : lead;
  return [
    ...lead,
    " Reads only new rows by ",
    { code: window?.by ?? "" },
    `${lookback ? `, looking back ${lookback}` : ""}${partitions}.`,
  ];
}

/**
 * "Replaces all rows. Last run: 1,204 rows.", "Merges on day. Last run: 32 new, 118 changed.",
 * "Adds rows. Last run: 40 added.", "Keeps each version by code. Reads only new rows by
 * changed_at, looking back 1 day.": how a model writes and reads, and what its last run wrote, as
 * text. The one sentence the editor, the graph's drawer, a derived table's page, a run's page and
 * the deploy review say (POLISH-002).
 */
export function writeModeSentence(
  mode: WriteMode,
  options: {
    key?: readonly string[];
    last?: WriteCounts | null;
    ran?: boolean;
    reads?: IncrementalReads | null | undefined;
    /** An extract (decision 0018; #527): said as what it copies of its source table. */
    copies?: boolean | undefined;
    /** Said of one run, as it read (#625): its page's sentence. `key` and `reads` are not read. */
    run?: RunRead | undefined;
  } = {},
): string {
  if (options.run) {
    return runParts(mode, options.copies === true, options.run)
      .map((part) => (typeof part === "string" ? part : part.code))
      .join("");
  }
  const parts = writeModeParts(mode, options.key ?? [], options.last, options.ran, options.reads);
  if (options.copies) {
    return `${copyParts(mode, options.key ?? [], options.reads)
      .map((part) => (typeof part === "string" ? part : part.code))
      .join("")}${parts.after}`;
  }
  return `${parts.lead}${parts.keys.length > 0 ? ` ${listOf([...parts.keys])}` : ""}${parts.close}${parts.reads ? ` Reads only new rows by ${parts.reads.by}${parts.reads.rest}` : ""}${parts.after}`;
}

/** The same sentence, with the merge key's columns and the column it reads by set as code. */
export function WriteModeSentence({
  mode,
  keys = [],
  last,
  ran,
  reads,
  copies,
  run,
}: {
  mode: WriteMode;
  keys?: readonly string[];
  last?: WriteCounts | null | undefined;
  /**
   * Whether it has run, whatever the last run wrote. Only `false` says "Not run yet": left out,
   * nothing is said of its runs unless `last` is given.
   */
  ran?: boolean | undefined;
  /** How it reads only new rows, for an incremental model (decision 0019). */
  reads?: IncrementalReads | null | undefined;
  /** An extract (decision 0018; #527): said as what it copies of its source table. */
  copies?: boolean | undefined;
  /**
   * Said of one run, as it read (#625): the run page's sentence, from what the run kept, never
   * today's definition. `keys`, `reads`, `last` and `ran` are not read.
   */
  run?: RunRead | undefined;
}) {
  if (run) {
    const by = run.window?.from != null ? run.window.by : undefined;
    return (
      <span data-write-mode={mode} data-run-read {...(by ? { "data-reads-by": by } : {})}>
        {runParts(mode, copies === true, run).map((part, index) =>
          typeof part === "string" ? (
            // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one sentence, in order
            <span key={index}>{part}</span>
          ) : (
            // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one sentence, in order
            <Code key={index}>{part.code}</Code>
          ),
        )}
      </span>
    );
  }
  const parts = writeModeParts(mode, keys, last, ran, reads);
  if (copies) {
    return (
      <span data-write-mode={mode} {...(reads?.by ? { "data-reads-by": reads.by } : {})}>
        {copyParts(mode, keys, reads).map((part, index) =>
          typeof part === "string" ? (
            // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one sentence, in order
            <span key={index}>{part}</span>
          ) : (
            // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one sentence, in order
            <Code key={index}>{part.code}</Code>
          ),
        )}
        {parts.after}
      </span>
    );
  }
  return (
    <span data-write-mode={mode} {...(parts.reads ? { "data-reads-by": parts.reads.by } : {})}>
      {parts.lead}
      {parts.keys.map((one, index) => (
        <span key={one}>
          {index === 0 ? " " : index === parts.keys.length - 1 ? " and " : ", "}
          <Code>{one}</Code>
        </span>
      ))}
      {parts.close}
      {parts.reads ? (
        <>
          {" "}
          Reads only new rows by <Code>{parts.reads.by}</Code>
          {parts.reads.rest}
        </>
      ) : null}
      {parts.after}
    </span>
  );
}

// ----- Windows (decision 0019) -----

/** The rows an incremental model's run read, as Postgres writes its column's type. */
export interface ModelRunWindow {
  by: string;
  from: string | null;
  to: string | null;
  watermark: string | null;
}

/**
 * A bound or a watermark as Postgres wrote it, for a person: a time (`2026-12-05 19:58:00+00`) as
 * an instant to show in the reader's zone; a day (`2026-12-05`) or a number as it is.
 */
export function windowValue(value: string): { time: string } | { text: string } {
  const found = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}(?:\.\d+)?)([+-]\d{2})(?::?(\d{2}))?$/.exec(
    value,
  );
  if (!found) return { text: value };
  const [, date, time, hours, minutes] = found;
  return { time: `${date}T${time}${hours}:${minutes ?? "00"}` };
}

/** A bound or a watermark: a time in the reader's zone, a day or a number as Postgres wrote it. */
export function WindowAt({ value }: { value: string }) {
  const shown = windowValue(value);
  return "time" in shown ? (
    <Time value={shown.time} mode="stamp" />
  ) : (
    <span className="font-mono text-code tabular-nums">{shown.text}</span>
  );
}

/**
 * Which rows an incremental model's run read: its window, or every row and why. A run's page and
 * a derived table's page say it alike.
 */
export function WindowRead({ window, full }: { window: ModelRunWindow; full: boolean }) {
  if (window.from === null) {
    return (
      <span>
        Every row:{" "}
        {full ? "a full refresh" : `its table held no value of ${window.by} to start from`}
      </span>
    );
  }
  // Inline, with its spaces in the text: a screen reader and a copy read it as a sentence.
  return (
    <span>
      By <Code>{window.by}</Code>, from <WindowAt value={window.from} />
      {window.to === null ? (
        " on"
      ) : (
        <>
          {" "}
          to <WindowAt value={window.to} />
        </>
      )}
    </span>
  );
}

/**
 * What the next run of a model will read, said before it starts (decision 0019 §3, §5): every row
 * for a first run, else the window from the highest value its table keeps, less the lookback, to
 * when the run starts. A full refresh says its own reason (`rebuiltFromScratch`), not this. `kept` is the highest value after its last good run that
 * read by `by`, when the runner knows one.
 */
export function NextRead({
  reads,
  rows,
  kept,
}: {
  reads: IncrementalReads;
  /** The rows its table holds, when known. */
  rows: number | null | undefined;
  kept?: { by: string; watermark: string | null } | null | undefined;
}) {
  const lookback = lookbackWords(reads.lookback);
  if (rows === 0) {
    return (
      <span data-next-read="first">
        Its table holds no rows, so this run reads every row. Each run after it reads only new rows
        by <Code>{reads.by}</Code>.
      </span>
    );
  }
  const known = kept && kept.by === reads.by && kept.watermark !== null ? kept.watermark : null;
  return (
    <span data-next-read="window">
      Reads only new rows by <Code>{reads.by}</Code>: from{" "}
      {known ? (
        <>
          <WindowAt value={known} /> (the highest kept) less {lookback},
        </>
      ) : (
        <>the highest value its table holds, less {lookback},</>
      )}{" "}
      to when it starts.
    </span>
  );
}

// ----- When the runner's answer is missing -----

/**
 * Said where the models' statuses would be when `GET …/models/status` did not answer: without
 * the permission to read model runs, or because the request failed. A status worked out from no
 * runs would say Never built, which is untrue (#494). The pipeline graph and Build › Pipelines
 * both say it.
 */
export function RunsUnknown({ error, onRetry }: { error: Error; onRetry: () => void }) {
  if ((error as Partial<ApiError>).status === 403) {
    return (
      <Notice tone="plain">
        Each model's status and last run are not shown: they take{" "}
        <PermissionTo permission="model_run:read" /> in this workspace. Ask whoever manages roles in
        this tenant.
      </Notice>
    );
  }
  return (
    <Notice
      tone="danger"
      action={
        <Button size="small" onClick={onRetry}>
          Try again
        </Button>
      }
    >
      The runs of these models could not be read, so their statuses are not known. Try again.
    </Notice>
  );
}

// ----- Impact -----

/** What is about to happen, and so what the preview's first sentence says. */
export type ImpactAction =
  | "save"
  | "write"
  | "run"
  | "run_downstream"
  | "full_refresh"
  | "backfill"
  | "deploy"
  | "rename"
  | "remove";

/**
 * Whether a run writes a model's table again from nothing, and why: a replace that reads every
 * row does, a replace that reads only new rows replaces its window's rows and keeps the rest
 * (decision 0019 §4), and a full refresh replaces the table whole, except a history's, which
 * keeps every version (decision 0020 §11). The editor, the graph and the run's preview say it so.
 */
export function rebuiltFromScratch(
  mode: WriteMode,
  reads: IncrementalReads | null | undefined,
  full = false,
): { fromScratch: boolean; why?: string } {
  if (full && mode !== "history") {
    return {
      fromScratch: true,
      why: "A full refresh reads every row and replaces the table whole, whatever its write mode.",
    };
  }
  if (mode === "replace" && !reads?.by) {
    return { fromScratch: true, why: "A replace model writes every row again at each run." };
  }
  return { fromScratch: false };
}

/** Something that reads a table that changes: a model, an app, a dashboard, a query, a script. */
export interface ImpactReader {
  kind: string;
  path: string;
  /** How it reads it, as `references` says it ("reads it in its SELECT"). */
  how?: string | undefined;
  /** In a draft, not deployed yet. */
  draft?: boolean | undefined;
}

/** One table the action changes. */
export interface ImpactTable extends MaybeDerived {
  path: string;
  /** About how many rows it holds now, when known. */
  rows?: number | null | undefined;
  /** Whether it is written again from nothing: a replace model. A changed merge key keeps the rows. */
  fromScratch?: boolean | undefined;
  /** Why it is rebuilt from scratch ("A replace model writes every row again at its next run."). */
  why?: string | undefined;
  /** More about what happens to it, under its name: the deploy review's lines for its model. */
  about?: ReactNode;
  /** What reads it, models first. Empty when nothing does. */
  readers: readonly ImpactReader[];
}

const LEAD: Record<ImpactAction, string> = {
  save: "Once deployed, this draft changes",
  // A deployed model with no draft: what each of its runs writes.
  write: "Each run of this model writes",
  run: "This run changes",
  run_downstream: "This run and the models after it change",
  full_refresh: "This full refresh changes",
  backfill: "This backfill changes",
  deploy: "This deploy changes",
  rename: "This rename moves",
  remove: "Once deployed, this removal drops",
};

/** The kinds a reader can be, plural, in the order they are counted. */
const READER_KINDS: [kind: string, one: string, many: string][] = [
  ["model", "model", "models"],
  ["app", "app", "apps"],
  ["interface", "app", "apps"],
  ["dashboard", "dashboard", "dashboards"],
  ["query", "query", "queries"],
  ["script", "script", "scripts"],
  ["flow", "flow", "flows"],
];

/** "2 models, 1 app and 3 dashboards": what reads, counted by kind, each named once. */
export function readersCounted(readers: readonly ImpactReader[]): string {
  const unique = [...new Map(readers.map((one) => [`${one.kind}:${one.path}`, one])).values()];
  const by = new Map<string, { one: string; many: string; n: number }>();
  for (const reader of unique) {
    const known = READER_KINDS.find(([kind]) => kind === reader.kind);
    const [one, many] = known
      ? [known[1], known[2]]
      : [reader.kind.replaceAll("_", " "), `${reader.kind.replaceAll("_", " ")}s`];
    const at = by.get(one) ?? { one, many, n: 0 };
    at.n += 1;
    by.set(one, at);
  }
  // Models first, then apps, dashboards, queries: the order of READER_KINDS, the rest after.
  const rank = (one: string) => {
    const at = READER_KINDS.findIndex(([, word]) => word === one);
    return at === -1 ? READER_KINDS.length : at;
  };
  return listOf(
    [...by.values()]
      .sort((a, b) => rank(a.one) - rank(b.one))
      .map((one) => counted(one.n, one.one, one.many)),
  );
}

/**
 * The first sentence of an impact: how many tables change and how large they are, how many are
 * rebuilt from scratch, and what reads them.
 */
export function impactSummary(action: ImpactAction, tables: readonly ImpactTable[]): string {
  if (tables.length === 0) return "No table changes.";
  const known = tables.filter((one) => typeof one.rows === "number");
  const rows = known.reduce((sum, one) => sum + (one.rows ?? 0), 0);
  // "at least 2,300 rows", not "at least about 2,300 rows" (#572).
  const size =
    known.length === 0
      ? ""
      : known.length < tables.length
        ? `, at least ${roughlyCounted(rows, "row").replace(/^about /, "")}`
        : `, ${roughlyCounted(rows, "row")}`;
  const scratch = tables.filter((one) => one.fromScratch).length;
  const readers = tables.flatMap((one) => one.readers);
  return [
    `${LEAD[action]} ${counted(tables.length, "table")}${size}.`,
    scratch === 0
      ? null
      : scratch === tables.length
        ? tables.length === 1
          ? "It is rebuilt from scratch."
          : "Each is rebuilt from scratch."
        : `${count(scratch)} of them ${scratch === 1 ? "is" : "are"} rebuilt from scratch.`,
    readers.length === 0
      ? tables.length === 1
        ? "Nothing reads it."
        : "Nothing reads them."
      : `Read by ${readersCounted(readers)}.`,
  ]
    .filter(Boolean)
    .join(" ");
}

/**
 * The impact preview: before a save, a run, a run with what reads it, a deploy or a rename,
 * the tables that will change, about how many rows each holds, which are rebuilt from scratch,
 * and what reads each one (models, apps, dashboards, queries). The same set the graph lights
 * up (#404).
 *
 * `tables` is undefined while it is worked out, and `error` says when it could not be.
 */
export function ImpactPreview({
  action,
  tables,
  error,
  onRetry,
  link,
}: {
  action: ImpactAction;
  tables: readonly ImpactTable[] | undefined;
  error?: string | undefined;
  onRetry?: (() => void) | undefined;
  /** The workspace's console address: readers and tables become links to their pages. */
  link?: string | undefined;
}) {
  if (error) {
    return (
      <Notice
        tone="danger"
        action={
          onRetry ? (
            <Button size="small" onClick={onRetry}>
              Try again
            </Button>
          ) : undefined
        }
      >
        What this changes could not be worked out: {error}
      </Notice>
    );
  }
  if (!tables) return <Loading what="what this changes" lines={2} />;
  return (
    <section data-impact="" aria-label="What this changes" className="flex min-w-0 flex-col gap-3">
      <p className="m-0">{impactSummary(action, tables)}</p>
      {tables.length > 0 ? (
        <ul className="m-0 flex list-none flex-col gap-3 p-0">
          {tables.map((table) => (
            <ImpactRow
              key={table.path}
              table={table}
              link={link}
              said={{
                // The first sentence already says these of every table: a row does not say them
                // again (#565).
                fromScratch: tables.every((one) => one.fromScratch),
                nothingReads: tables.every((one) => one.readers.length === 0),
              }}
            />
          ))}
        </ul>
      ) : null}
    </section>
  );
}

function ImpactRow({
  table,
  link,
  said,
}: {
  table: ImpactTable;
  link?: string | undefined;
  /** What the first sentence says of every table, which the row leaves out. */
  said: { fromScratch: boolean; nothingReads: boolean };
}) {
  // A reader that reads it twice in the same way is named once.
  const readers = [
    ...new Map(
      table.readers.map((one) => [`${one.kind}:${one.path}:${one.how ?? ""}`, one]),
    ).values(),
  ];
  const name: ReactNode = link ? (
    <Link
      to={objectHref(link, "table", table.path)}
      className="font-mono text-code [overflow-wrap:anywhere]"
    >
      {table.path}
    </Link>
  ) : (
    <Code wrap>{table.path}</Code>
  );
  return (
    <li className="flex min-w-0 flex-col gap-1 border-line border-t pt-3 first:border-t-0 first:pt-0">
      <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <span className="min-w-0">{name}</span>
        {isDerived(table) ? <DerivedTag /> : null}
        {typeof table.rows === "number" ? (
          <span className="text-meta text-ink-muted">{roughlyCounted(table.rows, "row")}</span>
        ) : null}
      </span>
      {table.fromScratch && (!said.fromScratch || table.why) ? (
        <span className="inline-flex items-start gap-1.5 text-body-sm text-attention">
          <RotateCcw aria-hidden="true" size={14} className="mt-[3px] shrink-0" />
          <span>
            {[said.fromScratch ? null : "Rebuilt from scratch.", table.why]
              .filter(Boolean)
              .join(" ")}
          </span>
        </span>
      ) : null}
      {table.about ? <div className="min-w-0 text-body-sm">{table.about}</div> : null}
      {readers.length === 0 ? (
        said.nothingReads ? null : (
          <span className="text-body-sm text-ink-subtle">Nothing reads it.</span>
        )
      ) : (
        <ul
          aria-label={`What reads ${table.path}`}
          className="m-0 flex list-none flex-col gap-1 p-0 text-body-sm"
        >
          {readers.map((reader) => (
            <li
              key={`${reader.kind}:${reader.path}:${reader.how ?? ""}`}
              className="flex min-w-0 flex-wrap items-baseline gap-x-2"
            >
              <span className="w-20 shrink-0 text-meta text-ink-subtle">
                {readerKind(reader.kind)}
              </span>
              {link ? (
                <Link
                  to={objectHref(link, reader.kind, reader.path)}
                  className="min-w-0 font-mono text-code [overflow-wrap:anywhere]"
                >
                  {reader.path}
                </Link>
              ) : (
                <span className="min-w-0 font-mono text-code [overflow-wrap:anywhere]">
                  {reader.path}
                </span>
              )}
              {reader.how ? <span className="text-ink-muted">{reader.how}</span> : null}
              {reader.draft ? <span className="text-meta text-attention">in a draft</span> : null}
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

/** A reader's kind, as one word: Model, App, Dashboard. */
function readerKind(kind: string): string {
  const one = READER_KINDS.find(([known]) => known === kind)?.[1] ?? kind.replaceAll("_", " ");
  return `${one[0]?.toUpperCase() ?? ""}${one.slice(1)}`;
}
