/**
 * The model editor's rail (#679, boards 05, 10 and 11): a model's settings as sentences in a fixed
 * order, each true for the values on screen, draft or deployed (POLISH-009; F1, F2, F3). Status,
 * then the draft, then How it updates, When it runs, Lineage, Columns, Tests and Who sees its rows.
 *
 * Each section is its own component, so the issues that build on this shell (#680–#685) replace
 * one section, or the editor one opens, without touching the rest. A sentence with a pencil
 * opens its editor beside it (the `edit` slot); one with a `›` opens its tab under the SQL (the
 * `open` slot). Nothing here edits.
 */
import { MODEL_INPUTS_QUIET_SECONDS } from "@volvel/manifest";
import { Button, iconClassesOf, Menu } from "@volvel/ui";
import {
  Bell,
  Check,
  ChevronRight,
  Clock,
  Ellipsis,
  Pencil,
  RefreshCw,
  SlidersHorizontal,
  X,
} from "lucide-react";
import { type ComponentProps, type ReactNode, type RefObject, useRef, useState } from "react";
import { count, counted, hm, listOf, zonedRunWords } from "../kit/format.ts";
import { objectHref } from "../kit/objects.tsx";
import {
  type ModelStatus,
  ModelStatusPill,
  WhyHeld,
  type WriteMode,
  WriteModeSentence,
  writeModeSentence,
} from "../kit/pipelines.tsx";
import { Code } from "../kit/status.tsx";
import { Link } from "../router.tsx";
import type { Policy } from "../screens/RowRules.tsx";
import { columnWords } from "../screens/RowRules.tsx";
import { scheduleSaid } from "../screens/scheduleWords.ts";
import type { RunFacts } from "./graph.ts";
import type { ModelBody, ModelInputRead, ModelTrigger } from "./model.ts";
import {
  type AlertsTo,
  LINK,
  type NextRunsState,
  orList,
  type Paused,
  zoneName,
} from "./WhenItRuns.tsx";

// ----- The frame of a section -----

/** A section of the rail: its label in small capitals, then its card. */
export function RailSection({
  label,
  children,
  active = false,
}: {
  label: string;
  children: ReactNode;
  /** Its editor is open beside it: the card is ringed, as board 12 draws it. */
  active?: boolean;
}) {
  return (
    <section aria-label={label} data-rail-section={label} className="flex min-w-0 flex-col gap-1">
      <h2 className="m-0 text-label text-ink-subtle uppercase">{label}</h2>
      <div
        className={`flex min-w-0 flex-col rounded-control border bg-surface ${active ? "border-action/70 ring-1 ring-action/40" : "border-line"}`}
      >
        {children}
      </div>
    </section>
  );
}

/**
 * One row of a card: its sentence, then a pencil (`edit`) or a link to a tab (`open`) at its
 * top right. `icon` leads the row, as board 11 draws When it runs.
 */
export function RailRow({
  children,
  icon,
  edit,
  open,
}: {
  children: ReactNode;
  icon?: ReactNode;
  edit?: ReactNode;
  open?: ReactNode;
}) {
  return (
    <div className="flex min-w-0 items-start gap-2 border-line px-3 py-2 text-body-sm [&+&]:border-t">
      {icon ? <span className="mt-0.5 shrink-0 text-ink-muted">{icon}</span> : null}
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">{children}</div>
      {edit ? <span className="-my-1 -me-1 shrink-0">{edit}</span> : null}
      {open ? <span className="shrink-0">{open}</span> : null}
    </div>
  );
}

/** The quiet line under a sentence: its values, never a paragraph. */
export function RailNote({ children }: { children: ReactNode }) {
  return <span className="text-meta text-ink-muted [overflow-wrap:anywhere]">{children}</span>;
}

/** The pencil of a sentence: it names what it changes, for a screen reader and a pointer. */
export function RailPencil({
  label,
  onClick,
  readOnly = false,
  ...rest
}: Omit<ComponentProps<"button">, "onClick"> & {
  /** "Change how it updates". */
  label: string;
  onClick?: (() => void) | undefined;
  /** It opens the editor read only: the pencil says "See". */
  readOnly?: boolean;
}) {
  const said = readOnly ? label.replace(/^Change /, "See ") : label;
  return (
    // What opens a popover from it (When it runs, #681) gives it its ref and its state.
    <button
      {...rest}
      type="button"
      aria-label={said}
      title={said}
      data-rail-pencil=""
      onClick={onClick}
      className={iconClassesOf("quiet", "own", "size-7 pointer-coarse:size-9")}
    >
      <Pencil aria-hidden="true" size={14} />
    </button>
  );
}

/** The `Columns ›` of a sentence: it opens its tab under the SQL. */
export function RailOpen({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      data-rail-open={label}
      onClick={onClick}
      className="inline-flex items-center gap-0.5 rounded-control text-meta font-medium text-action hover:underline"
    >
      {label}
      <ChevronRight aria-hidden="true" size={14} />
    </button>
  );
}

// ----- Times -----

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "21:00" for a time today, "Dec 8, 21:00" for another day: the reader's own clock. */
export function shortWhen(iso: string, now = new Date()): string {
  const at = new Date(iso);
  const sameDay =
    at.getFullYear() === now.getFullYear() &&
    at.getMonth() === now.getMonth() &&
    at.getDate() === now.getDate();
  return sameDay ? hm(at) : `${MONTHS[at.getMonth()]} ${at.getDate()}, ${hm(at)}`;
}

/** "2 hours", "1 day", "90 minutes": a length of time as the rail says it. */
export function secondsWords(seconds: number): string {
  for (const [unit, size] of [
    ["day", 86_400],
    ["hour", 3_600],
    ["minute", 60],
  ] as const) {
    if (seconds >= size && seconds % size === 0) return counted(seconds / size, unit);
  }
  return counted(seconds, "second");
}

// ----- Status -----

/** What the status card is told: the model's status, and the facts it is worked out from. */
export interface RailStatusFacts {
  status: ModelStatus;
  facts: RunFacts | undefined;
  /** When it next runs, soonest first. */
  nextRuns: readonly string[];
  /** The tables its last run read, as the check names them. */
  inputs: readonly string[];
  /** When the run going now started. */
  since?: string | null | undefined;
}

/**
 * The status card: "✓ Fresh · Last run 21:00 · next 22:00", then what its last run did. Running
 * says since when, with a link to the run; failed says the run's error in its words, with Open
 * the run (F6); never built says how to build it.
 */
export function RailStatus({
  link,
  deployed,
  loading,
  failed,
  onRetry,
  status,
  mode,
}: {
  link: string;
  /** A model only a draft makes has not run: a run runs what is deployed. */
  deployed: boolean;
  loading: boolean;
  /** Its runs could not be read. */
  failed: boolean;
  onRetry: () => void;
  status: RailStatusFacts | undefined;
  /** How what is deployed writes: its last run wrote that way. */
  mode: WriteMode;
}) {
  const frame = (children: ReactNode) => (
    <section
      aria-label="Status"
      data-rail-status=""
      className="flex min-w-0 flex-col gap-1 border-line border-b pb-3 text-body-sm"
    >
      {children}
    </section>
  );
  if (!deployed) {
    return frame(
      <span className="flex flex-wrap items-baseline gap-x-2">
        <ModelStatusPill status="never_built" built={false} />
        <RailNote>Deploy it, then run it to build its table.</RailNote>
      </span>,
    );
  }
  if (failed) {
    return frame(
      <span className="flex flex-wrap items-center gap-2 text-danger">
        Its runs could not be read.
        <Button size="small" onClick={onRetry}>
          Try again
        </Button>
      </span>,
    );
  }
  if (loading || !status) return frame(<RailNote>Reading its runs…</RailNote>);
  const { facts } = status;
  const run = facts?.pipelineRunId ? `${link}/pipeline-runs/${facts.pipelineRunId}` : undefined;
  const next = status.nextRuns[0];
  const head = (
    <span className="flex flex-wrap items-baseline gap-x-2">
      <ModelStatusPill
        status={status.status}
        built={Boolean(facts?.last || facts?.copied || facts?.heldForRows)}
      />
      {status.status === "running" && facts?.current ? (
        <RailNote>
          {run ? <Link to={run}>Running</Link> : "Running"}
          {status.since ? ` since ${shortWhen(status.since)}` : ""}
        </RailNote>
      ) : (
        <RailNote>
          {facts?.lastFinishedAt ? (
            <>
              Last run{" "}
              {run ? (
                <Link to={run}>{shortWhen(facts.lastFinishedAt)}</Link>
              ) : (
                shortWhen(facts.lastFinishedAt)
              )}
            </>
          ) : facts?.copied ? (
            "Not run here yet"
          ) : facts?.heldForRows ? (
            "Not run yet"
          ) : (
            "Not built yet"
          )}
          {next ? ` · next ${shortWhen(next)}` : ""}
        </RailNote>
      )}
    </span>
  );
  if (!facts?.last) {
    return frame(
      <>
        {head}
        {facts?.heldForRows ? null : (
          <RailNote>
            {facts?.copied
              ? "Its rows came with the copy of this workspace."
              : "Run it to build its table."}
          </RailNote>
        )}
        <WhyHeld of={facts} />
      </>,
    );
  }
  const failedRun =
    status.status === "failed" || status.status === "blocked" || status.status === "tests_failing";
  return frame(
    <>
      {head}
      {failedRun ? (
        <>
          {facts.lastError ? (
            <span className="text-danger [overflow-wrap:anywhere]">{facts.lastError}</span>
          ) : null}
          {run ? (
            <span>
              <Link to={run}>Open the run</Link>
            </span>
          ) : null}
        </>
      ) : (
        <span className="text-ink-muted">
          {facts.lastFinishedAt ? `Built at ${shortWhen(facts.lastFinishedAt)}` : "Built"}
          {status.inputs.length > 0 ? ` from ${listOf([...status.inputs])}` : ""}.{" "}
          {writtenWords(mode, facts.lastRows ?? null)}
        </span>
      )}
      <WhyHeld of={facts} />
    </>,
  );
}

/** "0 rows added, 0 changed.": what a run wrote, in the words of its write mode. */
function writtenWords(
  mode: WriteMode,
  rows: { inserted: number; updated?: number | undefined } | null,
): string {
  if (!rows) return "";
  if (mode === "merge" || mode === "history")
    return `${counted(rows.inserted, "row")} added, ${count(rows.updated ?? 0)} changed.`;
  if (mode === "append") return `${counted(rows.inserted, "row")} added.`;
  return `${counted(rows.inserted, "row")} written.`;
}

// ----- The draft -----

/** The rail's words for each part of a model, as the Draft card names what differs. */
const PARTS: { words: string; keys: (keyof ModelBody)[] }[] = [
  { words: "its SQL", keys: ["sql"] },
  { words: "its code", keys: ["source", "output"] },
  { words: "what it copies", keys: ["extract"] },
  { words: "what it reads", keys: ["reads"] },
  {
    words: "how it updates",
    keys: ["writeMode", "mergeKey", "history", "incremental", "partition", "keep"],
  },
  {
    words: "when it runs",
    keys: ["triggers", "freshness", "worker", "timeoutSeconds", "memoryMb", "retries", "uses"],
  },
  { words: "its columns", keys: ["columns", "display", "indexes"] },
  { words: "its tests", keys: ["tests"] },
  { words: "who sees its rows", keys: ["rules"] },
  { words: "its description", keys: ["description"] },
];

const same = (a: unknown, b: unknown) =>
  JSON.stringify(a ?? null) === JSON.stringify(b ?? null) ||
  // An empty list or text is the same as none.
  ((a === undefined || a === "" || (Array.isArray(a) && a.length === 0)) &&
    (b === undefined || b === "" || (Array.isArray(b) && b.length === 0)));

/** What differs from what is deployed, in the rail's words: "how it updates", "when it runs". */
export function draftChanges(deployed: ModelBody | undefined, now: ModelBody): string[] {
  if (!deployed) return [];
  return PARTS.filter((part) => part.keys.some((key) => !same(deployed[key], now[key]))).map(
    (part) => part.words,
  );
}

/**
 * The Draft card (board 06): what differs from what is deployed, in the words of the rail's
 * sections, with Compare with deployed (F10). Delete draft is under its ⋯ (F9).
 */
export function RailDraft({
  state,
  changes,
  onCompare,
  more,
}: {
  state: "new" | "changed" | "removed";
  changes: readonly string[];
  onCompare?: (() => void) | undefined;
  /** The ⋯ menu's items: Delete draft. */
  more: { label: string; onSelect: () => void; danger?: boolean }[];
}) {
  const said =
    state === "removed"
      ? "Removed in your drafts. Nothing changes until that draft is deployed."
      : state === "new"
        ? "Never deployed. It runs once you deploy it."
        : changes.length === 0
          ? "No change from what's deployed yet. The deployed model keeps running until you deploy."
          : `${counted(changes.length, "change")} from what's deployed: ${listOf([...changes])}. The deployed model keeps running until you deploy.`;
  return (
    <section
      aria-label="Draft"
      data-rail-draft={state}
      className="flex min-w-0 flex-col gap-1.5 border-line border-b pb-3 text-body-sm"
    >
      <span className="flex items-center gap-1.5">
        <Pencil aria-hidden="true" size={14} className="shrink-0 text-attention" />
        <span className="font-medium text-attention">
          {state === "removed" ? "Removing" : "Draft"}
        </span>
        <span className="flex-1" />
        {more.length > 0 ? (
          <Menu
            label={<Ellipsis aria-hidden="true" size={16} />}
            ariaLabel="More for the draft"
            align="end"
            triggerClassName={iconClassesOf("quiet", "small", "pointer-coarse:size-9")}
            items={more}
          />
        ) : null}
      </span>
      <span className="text-ink-muted">{said}</span>
      {onCompare && state === "changed" ? (
        <span>
          <Button size="small" variant="quiet" onClick={onCompare}>
            Compare with deployed
          </Button>
        </span>
      ) : null}
    </section>
  );
}

// ----- How it updates -----

/** The day strip (board 05): this month in UTC, the days a run would rewrite (or read) marked. */
export function DayStrip({
  from,
  now = new Date(),
  word = "rewritten",
}: {
  from: Date;
  now?: Date;
  /** What the marked days are: "rewritten", or "read" for a merge that reads only new rows. */
  word?: "rewritten" | "read";
}) {
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth();
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const today = now.getUTCDate();
  const start =
    from.getUTCFullYear() === year && from.getUTCMonth() === month ? from.getUTCDate() : 1;
  const firstRewritten = from > now ? today : start;
  const days = Array.from({ length: last }, (_, at) => at + 1);
  const label =
    firstRewritten === today
      ? `${MONTHS[month]} ${today} ${word}`
      : `${MONTHS[month]} ${firstRewritten} – ${today} ${word}`;
  return (
    <span
      className="flex min-w-0 flex-col gap-1"
      role="img"
      aria-label={`${label}, in UTC, of ${MONTHS[month]} 1 to ${last}.`}
      data-day-strip=""
    >
      <span className="flex gap-px">
        {days.map((day) => (
          <span
            key={day}
            className={`h-3 min-w-0 flex-1 rounded-inner ${
              day >= firstRewritten && day <= today
                ? "bg-action"
                : day < firstRewritten
                  ? "bg-line-strong"
                  : "border border-line border-dashed"
            }`}
          />
        ))}
      </span>
      <span className="flex justify-between gap-2 whitespace-nowrap text-meta text-ink-muted tabular-nums">
        <span>{MONTHS[month]} 1</span>
        <span className="truncate text-action">{label}</span>
        <span>
          {MONTHS[month]} {last}
        </span>
      </span>
    </span>
  );
}

/** How a lookback is in milliseconds, for the strip: "2 days", "6 hours". A number has none. */
export function lookbackMs(lookback: string | number | undefined): number | undefined {
  if (lookback === undefined) return 86_400_000;
  if (typeof lookback === "number") return undefined;
  const found = /^(\d+) (minute|hour|day|week)s?$/.exec(lookback);
  if (!found) return undefined;
  const size = { minute: 60_000, hour: 3_600_000, day: 86_400_000, week: 604_800_000 }[
    found[2] as "minute" | "hour" | "day" | "week"
  ];
  return Number(found[1]) * size;
}

/** A UTC day as "Jun 27, 2023", or "Dec 8" in this year. */
export function dayWords(at: Date, now = new Date()): string {
  const day = `${MONTHS[at.getUTCMonth()]} ${at.getUTCDate()}`;
  return at.getUTCFullYear() === now.getUTCFullYear() ? day : `${day}, ${at.getUTCFullYear()}`;
}

/** The keys How it updates writes, for the Draft mark: what differs from what is deployed. */
const UPDATE_KEYS = [
  "writeMode",
  "mergeKey",
  "history",
  "incremental",
  "partition",
  "keep",
] as const;

/**
 * HOW IT UPDATES (#680, boards 05, 06 and 11): the sentence every screen says of how a model
 * updates its table, then what its next run reads (the day strip for a model that rewrites recent
 * days). The sentence and its pencil open the popover beside the card (`popover`), and the focus
 * comes back to the sentence when it closes (POLISH-007). A draft that changes it is marked, with
 * what is deployed (F10).
 */
export function RailHowItUpdates({
  body,
  deployed,
  copies,
  readOnly,
  next,
  popover,
}: {
  body: ModelBody;
  /** What is deployed, to mark a draft that changes how it updates. */
  deployed?: ModelBody | undefined;
  copies: boolean;
  readOnly: boolean;
  /** What its next run reads, under the sentence: the strip, or a line. */
  next: ReactNode;
  /** The popover, given where to open and where the focus goes back to. */
  popover: (at: {
    open: boolean;
    onClose: () => void;
    anchor: RefObject<HTMLDivElement | null>;
    returnFocus: RefObject<HTMLButtonElement | null>;
  }) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLDivElement>(null);
  const sentence = useRef<HTMLButtonElement>(null);
  const said = (one: ModelBody) => (
    <WriteModeSentence
      mode={one.writeMode ?? "replace"}
      keys={one.mergeKey ?? []}
      reads={one.incremental?.by ? one.incremental : undefined}
      stored={one.partition}
      copies={copies}
      brief
    />
  );
  // A draft that changes how it updates says what is deployed beside it (F10).
  const drafted =
    deployed !== undefined &&
    UPDATE_KEYS.some(
      (key) => JSON.stringify(deployed[key] ?? null) !== JSON.stringify(body[key] ?? null),
    );
  const deployedWords = deployed
    ? writeModeSentence(deployed.writeMode ?? "replace", {
        key: deployed.mergeKey ?? [],
        reads: deployed.incremental?.by ? deployed.incremental : undefined,
        stored: deployed.partition,
        copies,
        brief: true,
      })
    : "";
  return (
    <div ref={anchor} data-rail-updates={open ? "open" : ""}>
      <RailSection label="How it updates">
        <RailRow
          edit={
            <RailPencil
              label="Change how it updates"
              readOnly={readOnly}
              onClick={() => setOpen(true)}
            />
          }
        >
          <button /* button-look: the rail's sentence, which opens what its pencil opens */
            ref={sentence}
            type="button"
            data-rail-sentence="updates"
            onClick={() => setOpen(true)}
            className="min-w-0 rounded-inner text-left text-ink [overflow-wrap:anywhere] hover:text-action"
          >
            {said(body)}
          </button>
          {drafted && deployed ? (
            <span
              className="text-meta text-attention [overflow-wrap:anywhere]"
              data-updates-drafted=""
            >
              Changed in your draft. Deployed, it {deployedWords.charAt(0).toLowerCase()}
              {deployedWords.slice(1)}
            </span>
          ) : null}
          {next ? <RailNote>{next}</RailNote> : null}
        </RailRow>
      </RailSection>
      {popover({ open, onClose: () => setOpen(false), anchor, returnFocus: sentence })}
    </div>
  );
}

// ----- When it runs -----

/**
 * What starts it, as the rail's first line says it (#681, board 11): "Every hour at :00 and
 * weekdays at 06:30, Pacific"; each schedule in its own zone when they differ.
 */
export function schedulesWords(
  schedules: readonly { cron: string; timezone?: string | undefined }[],
) {
  const zones = [...new Set(schedules.map(zoneOfSchedule))];
  const said = schedules.map(
    (one) =>
      `${scheduleSaid(one.cron)}${zones.length > 1 ? ` (${zoneName(zoneOfSchedule(one))})` : ""}`,
  );
  const words = `${listOf(said)}${zones.length === 1 ? `, ${zoneName(zones[0] as string)}` : ""}`;
  return words.charAt(0).toUpperCase() + words.slice(1);
}

const zoneOfSchedule = (one: { timezone?: string | undefined }) =>
  !one.timezone || one.timezone === "Etc/UTC" ? "UTC" : one.timezone;

/** A code model's Options row: only what differs from the default (F3, principle 8). */
export function optionsWords(body: ModelBody): string {
  const said: string[] = [];
  if (body.worker) said.push(`on pool ${body.worker}`);
  if (body.timeoutSeconds) said.push(`stops after ${secondsWords(body.timeoutSeconds)}`);
  if (body.memoryMb) said.push(`${count(body.memoryMb)} MB of memory`);
  if (body.retries && body.retries.limit > 0)
    said.push(`${counted(body.retries.limit, "retry", "retries")}`);
  // What it uses, by name: "uses the connection supplier and the secret token".
  const uses: string[] = [];
  const named = (list: readonly string[] | undefined, one: string, many: string) => {
    if (list && list.length > 0)
      uses.push(`the ${list.length === 1 ? one : many} ${listOf([...list])}`);
  };
  named(body.uses?.connections, "connection", "connections");
  named(body.uses?.secrets, "secret", "secrets");
  named(body.uses?.variables, "variable", "variables");
  if (uses.length > 0) said.push(`uses ${listOf(uses)}`);
  if (said.length === 0) return "The defaults";
  const words = said.join("; ");
  return `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
}

/**
 * WHEN IT RUNS (#681, boards 05 and 11): what starts it with its next runs in its schedule's zone,
 * what holds it, when it is stale and where the workspace's alerts go (decision 3), and whether a
 * change to what it reads starts it. A model that reads another model says "After vetbase/visits"
 * first: it is shown from the graph, never asked (board 10). A code model adds one Options row.
 * By hand is said, never offered: it cannot be off.
 */
export function RailWhenItRuns({
  body,
  inputs,
  after = [],
  next,
  zone,
  paused,
  alerts,
  extract,
  code,
  edit,
  onSet,
  active = false,
  readOnly = false,
}: {
  body: ModelBody;
  /** The names of what it reads, for "Not started when invoices changes". */
  inputs: readonly string[];
  /** The models it reads, which it runs after. */
  after?: readonly string[];
  /** Its next runs, merged across its schedules (#671). */
  next: NextRunsState;
  /** The zone its next runs are said in. */
  zone: string;
  /** What holds its schedule, and where it is resumed. */
  paused?: Paused | undefined;
  /** Where the workspace's alerts go (decision 3): a connection or a script, or nothing set. */
  alerts: AlertsTo;
  extract: boolean;
  code: boolean;
  /** The pencil, which opens the popover. */
  edit?: ReactNode;
  /** Opens the popover at stale after, from the rail's Set. */
  onSet?: (() => void) | undefined;
  /** The popover is open. */
  active?: boolean;
  readOnly?: boolean;
}) {
  const triggers: ModelTrigger[] = body.triggers ?? [];
  const schedules = triggers.filter(
    (one): one is Extract<ModelTrigger, { type: "schedule" }> => one.type === "schedule",
  );
  const onInputs = triggers.find(
    (one): one is Extract<ModelTrigger, { type: "inputs" }> => one.type === "inputs",
  );
  const named = inputs.length === 0 ? "what it reads" : orList(inputs);
  const changes = inputs.length > 1 ? "change" : "changes";
  const afterWords = after.length > 0 ? `After ${listOf([...after])}` : undefined;
  const starts =
    schedules.length > 0
      ? schedulesWords(schedules)
      : (afterWords ??
        (onInputs
          ? `When ${orList(inputs.length ? inputs : ["what it reads"])} ${changes}`
          : "Only when someone presses Run"));
  const runs = next.state === "known" ? next.runs : undefined;
  const pausedNote = paused ? (
    <RailNote>
      <span className="text-attention">Paused by {paused.by}</span>
      {paused.resume ? (
        <>
          {" · "}
          <Link className={LINK} to={paused.resume}>
            Resume
          </Link>
        </>
      ) : null}
    </RailNote>
  ) : null;
  return (
    <RailSection label="When it runs" active={active}>
      <RailRow icon={<Clock aria-hidden="true" size={14} />} edit={edit}>
        <span data-rail-sentence="runs">{starts}</span>
        {pausedNote}
        {paused ? null : schedules.length > 0 ? (
          next.state === "failed" ? null : (
            <RailNote>
              {!runs
                ? "Working out its next runs…"
                : runs.merged.length === 0
                  ? "No time it would run"
                  : `Next ${runs.merged
                      .slice(0, 3)
                      .map((one) => zonedRunWords(one, zone))
                      .join(" · ")}`}
            </RailNote>
          )
        ) : afterWords || onInputs ? (
          <RailNote>And whenever someone presses Run.</RailNote>
        ) : null}
      </RailRow>
      {schedules.length > 0 && afterWords ? (
        <RailRow icon={<Clock aria-hidden="true" size={14} />}>
          <span data-rail-sentence="after">{afterWords}</span>
        </RailRow>
      ) : null}
      <RailRow
        icon={<Bell aria-hidden="true" size={14} />}
        open={
          !body.freshness && onSet && !readOnly ? (
            <button
              type="button"
              onClick={onSet}
              className="rounded-control text-meta font-medium text-action hover:underline"
            >
              Set
            </button>
          ) : undefined
        }
      >
        {body.freshness ? (
          <>
            <span data-rail-sentence="stale">
              Stale after {secondsWords(body.freshness.withinSeconds)}{" "}
              <span className="text-ink-muted">without a good run</span>
            </span>
            <RailNote>
              {alerts.failed ? (
                <Link className={LINK} to={alerts.link}>
                  Where alerts go
                </Link>
              ) : alerts.to === undefined ? (
                "Reading where alerts go…"
              ) : alerts.to === null ? (
                <>
                  Nobody is alerted yet ·{" "}
                  <Link className={LINK} to={alerts.link}>
                    Set where alerts go
                  </Link>
                </>
              ) : (
                <>
                  Alerts{" "}
                  <Link className={LINK} to={alerts.link}>
                    {alerts.to}
                  </Link>
                </>
              )}
            </RailNote>
          </>
        ) : (
          <span>
            <span className="text-ink-muted">Stale after </span>
            <span data-rail-sentence="stale">Not set</span>
          </span>
        )}
      </RailRow>
      {(extract || inputs.length === 0) && !onInputs ? null : (
        <RailRow icon={<RefreshCw aria-hidden="true" size={14} />}>
          <span data-rail-sentence="on-change" className={onInputs ? "" : "text-ink-muted"}>
            {onInputs
              ? `Runs when ${named} ${changes}, after ${secondsWords(onInputs.quietSeconds ?? MODEL_INPUTS_QUIET_SECONDS)} without a change`
              : `Not started when ${named} ${changes}`}
          </span>
        </RailRow>
      )}
      {code ? (
        <RailRow icon={<SlidersHorizontal aria-hidden="true" size={14} />}>
          <span className="text-ink-muted">Options</span>
          <span data-rail-sentence="options">{optionsWords(body)}</span>
        </RailRow>
      ) : null}
    </RailSection>
  );
}

// ----- Lineage -----

/** A table or a model as a chip that opens its page. */
export function LineageChip({
  name,
  kind,
  link,
  to,
  onReveal,
}: {
  name: string;
  kind: "model" | "table" | "unknown" | "source";
  link: string;
  /** Where a source's table opens. */
  to?: string | undefined;
  onReveal?: (() => void) | undefined;
}) {
  const base =
    "inline-flex max-w-full items-center gap-1 rounded-inner border px-1.5 py-0.5 font-mono text-code-sm [overflow-wrap:anywhere]";
  if (kind === "unknown") {
    return (
      <button
        type="button"
        data-input={name}
        className={`${base} border-danger bg-danger-soft text-danger`}
        onClick={onReveal}
        aria-label={`${name}: not a table of this workspace. Show it in the SQL.`}
      >
        {name}
        <span className="font-sans text-meta">not found</span>
      </button>
    );
  }
  return (
    <Link
      data-input={name}
      to={to ?? (kind === "model" ? objectHref(link, "model", name) : `${link}/tables/${name}`)}
      className={`${base} border-line bg-sunken text-ink no-underline hover:border-line-strong`}
    >
      {name}
    </Link>
  );
}

/** LINEAGE: what it reads, from the SQL, and what reads it. Both are derived: shown, never asked. */
export function RailLineage({
  link,
  reads,
  readBy,
  from,
  edit,
}: {
  link: string;
  /** What it reads: undefined while the check reads the SQL. */
  reads:
    | {
        name: string;
        kind: ModelInputRead["kind"] | "source";
        to?: string;
        onReveal?: () => void;
      }[]
    | undefined;
  /** What reads its table: undefined while it is read, or when it could not be. */
  readBy: { name: string; kind: "model" | "table" | "other"; to?: string }[] | undefined;
  /** "From the SQL." or "Runs after what it reads.": the only helper lines the rail has. */
  from: string | undefined;
  /** A code model's: what it declares it reads, changed here. */
  edit?: ReactNode;
}) {
  return (
    <RailSection label="Lineage">
      <RailRow edit={edit}>
        <span className="flex flex-wrap items-center gap-1.5" data-rail-sentence="reads">
          <span>Reads</span>
          {reads === undefined ? (
            <span className="text-ink-muted">…</span>
          ) : reads.length === 0 ? (
            <span className="text-ink-muted">nothing yet</span>
          ) : (
            <ul aria-label="Tables it reads" className="m-0 contents list-none p-0">
              {reads.map((one) => (
                <li key={one.name} className="contents">
                  <LineageChip
                    name={one.name}
                    kind={one.kind}
                    link={link}
                    to={one.to}
                    onReveal={one.onReveal}
                  />
                </li>
              ))}
            </ul>
          )}
        </span>
        {from ? <RailNote>{from}</RailNote> : null}
      </RailRow>
      <RailRow>
        <span className="flex flex-wrap items-center gap-1.5" data-rail-sentence="read-by">
          <span>Read by</span>
          {readBy === undefined ? (
            <span className="text-ink-muted">…</span>
          ) : readBy.length === 0 ? (
            <span className="text-ink-muted">nothing yet</span>
          ) : (
            readBy.map((one) =>
              one.kind === "other" && one.to ? (
                <Link
                  key={one.name}
                  to={one.to}
                  className="inline-flex max-w-full items-center rounded-inner border border-line bg-sunken px-1.5 py-0.5 font-mono text-code-sm text-ink no-underline hover:border-line-strong"
                >
                  {one.name}
                </Link>
              ) : (
                <LineageChip
                  key={one.name}
                  name={one.name}
                  kind={one.kind === "other" ? "table" : one.kind}
                  link={link}
                  to={one.to}
                />
              ),
            )
          )}
        </span>
      </RailRow>
    </RailSection>
  );
}

// ----- Columns, tests, access -----

/** COLUMNS: "5 columns, 4 described", then "Shown as clinic", with Columns › (board 11). */
export function RailColumns({
  columns,
  body,
  open,
}: {
  columns: readonly string[] | undefined;
  body: ModelBody;
  open: ReactNode;
}) {
  const described = (columns ?? []).filter(
    (name) => (body.columns?.[name]?.description ?? "").trim() !== "",
  ).length;
  return (
    <RailSection label="Columns">
      <RailRow open={open}>
        <span data-rail-sentence="columns">
          {columns === undefined
            ? "Its columns are known once the SQL is checked"
            : `${counted(columns.length, "column")}, ${count(described)} described`}
        </span>
        {body.display ? (
          <RailNote>
            Shown as <Code>{body.display}</Code>
          </RailNote>
        ) : null}
      </RailRow>
    </RailSection>
  );
}

/** TESTS: "✓ 3 tests passed at 21:00", with Tests ›. */
export function RailTests({
  tests,
  reading = false,
  last,
  open,
}: {
  /** How many tests the model has, draft or deployed. */
  tests: number;
  /** Its runs are still being read: nothing is said of them yet. */
  reading?: boolean;
  /**
   * The last run that ran tests (#683): of the tests on screen, how many it passed and failed,
   * and when it ended. A test it did not run (new, or changed since) is in neither count.
   */
  last: { passed: number; failed: number; at: string | null } | undefined;
  open: ReactNode;
}) {
  const ran = last ? last.passed + last.failed : 0;
  const at = last?.at ? ` at ${shortWhen(last.at)}` : "";
  const notRun = tests - ran;
  const failed = !reading && last !== undefined && last.failed > 0;
  const icon =
    reading || ran === 0 || tests === 0 ? null : failed ? (
      <X aria-hidden="true" size={14} className="mt-0.5 shrink-0 text-danger" />
    ) : (
      <Check aria-hidden="true" size={14} className="mt-0.5 shrink-0 text-success" />
    );
  const said =
    tests === 0
      ? "No tests"
      : reading
        ? counted(tests, "test")
        : !last || ran === 0
          ? `${counted(tests, "test")}, not run yet`
          : failed
            ? `${count(last.failed)} of ${counted(tests, "test")} failed${at}: its rows were not kept`
            : notRun > 0
              ? `${count(last.passed)} of ${counted(tests, "test")} passed${at}, ${count(notRun)} not run yet`
              : `${counted(tests, "test")} passed${at}`;
  return (
    <RailSection label="Tests">
      <RailRow open={open}>
        <span className="flex items-start gap-1.5" data-rail-sentence="tests">
          {icon}
          <span className={failed && tests > 0 ? "text-danger" : ""}>{said}</span>
        </span>
      </RailRow>
    </RailSection>
  );
}

/** Who sees a model's rows, in one sentence (board 11): "A reader sees a row when its clinic is one of their groups." */
export function readersSentence(policy: Policy | undefined): ReactNode {
  if (!policy || policy.type === "open") return "Everyone who can read data sees every row.";
  // "its clinic", or "the code of its client" for a column read through a reference.
  const its = (column: string) =>
    column.includes(".") ? (
      columnWords(column)
    ) : (
      <>
        its <Code>{column}</Code>
      </>
    );
  if (policy.type === "owner") {
    return <>A reader sees a row when {its(policy.column)} is them.</>;
  }
  const rules = policy.rules.filter((rule) => rule.allow !== "write");
  if (rules.length === 0) return "Only people with the all-rows permission see its rows.";
  if (rules.some((rule) => "everyone" in rule.when))
    return "Everyone who can read data sees every row.";
  const parts = rules.map((rule, at) => {
    const when = rule.when;
    if ("everyone" in when) return null;
    return (
      // biome-ignore lint/suspicious/noArrayIndexKey: the rules of one policy, in order
      <span key={at}>
        {at > 0 ? " or " : ""}
        {its(when.column)}{" "}
        {"is" in when
          ? "is them"
          : "in" in when
            ? "is one of their groups"
            : `is their ${when.equals.attribute}`}
      </span>
    );
  });
  return <>A reader sees a row when {parts}.</>;
}

/** WHO SEES ITS ROWS: the sentence, with Access ›. */
export function RailAccess({ policy, open }: { policy: Policy | undefined; open: ReactNode }) {
  return (
    <RailSection label="Who sees its rows">
      <RailRow open={open}>
        <span data-rail-sentence="access">{readersSentence(policy)}</span>
      </RailRow>
    </RailSection>
  );
}
