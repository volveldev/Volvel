/**
 * When it runs (#681, board 12): "when is this table up to date?" as one popover, opened from the
 * rail's sentence. A live line on top says what starts it and lists its next runs, merged across
 * its schedules, as they are edited (#671). Each schedule is a sentence until it is opened, and
 * opens to the shared schedule editor (`WhenFields`, POLISH-013). One switch says whether a change
 * to what it reads starts it, and "stale after" is one sentence with blanks that names where the
 * workspace's alerts go (decision 3 of #687: there is no per-model alert key).
 *
 * By hand is not a control: a person, the CLI or the API can always start a run, so it is said
 * once, in the live line (board 10, F4). A `{type: manual}` in a file is kept as written.
 */
import { MODEL_INPUTS_LONGEST_WAIT_SECONDS, MODEL_INPUTS_QUIET_SECONDS } from "@volvel/manifest";
import { Button, Menu, Popover, SideSheet, Switch } from "@volvel/ui";
import { Clock, Ellipsis, Plus, X } from "lucide-react";
import {
  type ReactElement,
  type ReactNode,
  type RefObject,
  useEffect,
  useId,
  useState,
} from "react";
import { api } from "../api.ts";
import { listOf, zoneWords } from "../kit/format.ts";
import { useWide } from "../kit/layout.tsx";
import { Link } from "../router.tsx";
import { WhenFields } from "../screens/ScheduleForm.tsx";
import { scheduleLine, scheduleSaid } from "../screens/scheduleWords.ts";
import { PART_KEYS, WritesKeys } from "./ModelEditors.tsx";
import type { ModelBody, ModelChange, ModelIssue, ModelTrigger } from "./model.ts";

/** The kind's most triggers (`triggers.maxItems`). */
export const MOST_TRIGGERS = 10;

/** A link inside a sentence of When it runs, in the rail or the popover. */
export const LINK = "font-medium text-action hover:underline";

type Schedule = Extract<ModelTrigger, { type: "schedule" }>;
type OnInputs = Extract<ModelTrigger, { type: "inputs" }>;

const isSchedule = (one: ModelTrigger): one is Schedule => one.type === "schedule";
const isInputs = (one: ModelTrigger): one is OnInputs => one.type === "inputs";

/** A schedule's zone as the scheduler reads it: its own, else UTC. */
const zoneOf = (one: { timezone?: string | undefined }) =>
  !one.timezone || one.timezone === "Etc/UTC" ? "UTC" : one.timezone;

/** "Pacific", "UTC": a zone as a sentence names it. */
export const zoneName = (zone: string) => (zone === "UTC" ? "UTC" : zoneWords(zone));

// ----- The next runs (#671) -----

/** The next runs of the triggers on screen, as the scheduler works them out. */
export interface NextRuns {
  /** The triggers they were worked out for, as asked. */
  asked: string;
  /** Soonest first, merged across the schedules, in UTC. */
  merged: string[];
  /** Each schedule's own next run, in the order of the schedules; null when it has none. */
  each: (string | null)[];
  /** A schedule the scheduler refuses, by its place in `triggers`, in the words a deploy uses. */
  problems: Map<number, string>;
}

/** What `useNextRuns` knows: nothing to work out, being worked out, could not, or known. */
export type NextRunsState =
  | { state: "none" }
  | { state: "reading"; last?: NextRuns | undefined }
  | { state: "failed" }
  | { state: "known"; runs: NextRuns };

const shape = (one: ModelTrigger) =>
  one.type === "schedule"
    ? { type: one.type, cron: one.cron, ...(one.timezone ? { timezone: one.timezone } : {}) }
    : { type: one.type };

/**
 * The next runs of `triggers`, merged and per schedule, a moment after they stop changing. With
 * #671 out of reach the state is `failed`, so the chips are hidden, never shown wrong.
 */
export function useNextRuns(root: string, triggers: readonly ModelTrigger[] | undefined) {
  const asked = JSON.stringify((triggers ?? []).map(shape));
  const [known, setKnown] = useState<NextRuns | "failed">();
  useEffect(() => {
    const all = JSON.parse(asked) as ModelTrigger[];
    const schedules = all.filter(isSchedule);
    if (schedules.length === 0) return;
    let current = true;
    const timer = setTimeout(() => {
      const url = `${root}/models/next-runs`;
      type Answer = { nextRuns: string[]; problems: { index: number; message: string }[] };
      Promise.all([
        api.post<Answer>(url, { triggers: all, count: 6 }),
        // With more than one schedule, each one's own next run: the live line names each.
        ...(schedules.length > 1
          ? schedules.map((one) => api.post<Answer>(url, { triggers: [one], count: 1 }))
          : []),
      ])
        .then(([merged, ...each]) => {
          if (!current || !merged) return;
          setKnown({
            asked,
            merged: merged.nextRuns,
            each:
              schedules.length > 1
                ? each.map((one) => one.nextRuns[0] ?? null)
                : [merged.nextRuns[0] ?? null],
            problems: new Map(merged.problems.map((one) => [one.index, one.message])),
          });
        })
        .catch(() => current && setKnown("failed"));
    }, 400);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [root, asked]);
  const schedules = (triggers ?? []).filter(isSchedule).length;
  const said: NextRunsState =
    schedules === 0
      ? { state: "none" }
      : known === "failed"
        ? { state: "failed" }
        : known && known.asked === asked
          ? { state: "known", runs: known }
          : { state: "reading", last: known };
  return said;
}

const dayKey = (at: Date, zone: string) =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(at);

/**
 * A next run as its chip says it, in the schedule's zone: "22:00" today, "Thu 06:30" within a
 * week, "Dec 18 06:30" past it (#681: "Thu" only when it is not today).
 */
export function runChip(iso: string, zone: string, now = new Date()): string {
  const at = new Date(iso);
  try {
    const time = new Intl.DateTimeFormat("en-GB", {
      timeZone: zone,
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).format(at);
    if (dayKey(at, zone) === dayKey(now, zone)) return time;
    const soon = at.getTime() - now.getTime() < 6 * 86_400_000;
    const day = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      ...(soon
        ? { weekday: "short" as const }
        : { month: "short" as const, day: "numeric" as const }),
    }).format(at);
    return `${day} ${time}`;
  } catch {
    return at.toISOString().slice(11, 16);
  }
}

/**
 * The chips of the next runs: the soonest three, then, after "…", the next run of each schedule
 * that is not among them, so every schedule is seen (board 12: "22:00 · 23:00 · Thu 00:00 · … ·
 * Thu 06:30").
 */
export function nextChips(runs: NextRuns, shown = 3): { at: string; gap?: true }[] {
  const first = runs.merged.slice(0, shown);
  const later = [...new Set(runs.each.filter((one): one is string => one !== null))]
    .filter((one) => !first.includes(one) && new Date(one) > new Date(first.at(-1) ?? 0))
    .sort();
  return [
    ...first.map((at) => ({ at })),
    ...(later.length > 0 ? [{ at: "…", gap: true as const }, ...later.map((at) => ({ at }))] : []),
  ];
}

/** The zone the next runs are said in: the schedules' own when they share one, else the workspace's. */
export function chipZone(triggers: readonly ModelTrigger[], workspaceZone: string | undefined) {
  const zones = [...new Set(triggers.filter(isSchedule).map(zoneOf))];
  return zones.length === 1 ? (zones[0] as string) : (workspaceZone ?? "UTC");
}

// ----- What starts it, in words -----

/** Seconds as the sentence's blanks say them: a number and its unit. */
const minutes = (seconds: number) => Math.round((seconds / 60) * 100) / 100;

/**
 * The live line (board 12): "Runs every hour at :00 and weekdays at 06:30, Pacific. Anyone can
 * also press Run." Times are said in the schedule's zone, named once when they share it.
 */
export function startsSentence({
  triggers,
  inputs,
  after,
}: {
  triggers: readonly ModelTrigger[];
  /** The names of what it reads, for "and when invoices or clinics change". */
  inputs: readonly string[];
  /** The models it runs after, from the graph. */
  after: readonly string[];
}): ReactNode {
  const schedules = triggers.filter(isSchedule);
  const onInputs = triggers.some(isInputs);
  const zones = [...new Set(schedules.map(zoneOf))];
  const shared = zones.length === 1 ? zones[0] : undefined;
  /** "a, b and c" of nodes. */
  const join = (nodes: ReactNode[]) =>
    nodes.flatMap((node, at) => [
      ...(at === 0 ? [] : [at === nodes.length - 1 ? " and " : ", "]),
      node,
    ]);
  const parts: ReactNode[] = [];
  if (after.length > 0)
    parts.push(
      <span key="after">
        after <strong className="font-semibold">{listOf([...after])}</strong>
      </span>,
    );
  // The schedules, then their zone once when they share it: "every hour at :00 and weekdays at
  // 06:30, Pacific"; each with its own when they do not.
  if (schedules.length > 0)
    parts.push(
      <span key="schedules">
        {join(
          schedules.map((one, at) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: a schedule has no name but its place
            <span key={at}>
              <strong className="font-semibold">{scheduleSaid(one.cron)}</strong>
              {shared ? "" : ` (${zoneName(zoneOf(one))})`}
            </span>
          )),
        )}
        {shared ? `, ${zoneName(shared)}` : ""}
      </span>,
    );
  if (onInputs)
    parts.push(
      <span key="inputs">
        when {inputs.length === 0 ? "what it reads" : orList(inputs)}{" "}
        {inputs.length === 1 ? "changes" : "change"}
      </span>,
    );
  if (parts.length === 0) return <>Runs only when someone presses Run.</>;
  // Between the kinds of start, a comma and "and", so a zone after the schedules stays theirs.
  const joined = parts.flatMap((part, at) => [
    ...(at === 0 ? [] : [at === parts.length - 1 ? ", and " : ", "]),
    part,
  ]);
  return <>Runs {joined}. Anyone can also press Run.</>;
}

/** "invoices or clinics": what it reads, as a choice of any. */
export function orList(items: readonly string[]): string {
  return new Intl.ListFormat("en-US", { style: "long", type: "disjunction" }).format(items);
}

/** The same, as text: for what is deployed, beside a draft that changes it. */
function startsText(triggers: readonly ModelTrigger[], inputs: readonly string[]): string {
  const schedules = triggers.filter(isSchedule);
  const zones = [...new Set(schedules.map(zoneOf))];
  const said: string[] = [];
  if (schedules.length > 0)
    said.push(
      `${listOf(
        schedules.map(
          (one) =>
            `${scheduleSaid(one.cron)}${zones.length > 1 ? ` (${zoneName(zoneOf(one))})` : ""}`,
        ),
      )}${zones.length === 1 ? `, ${zoneName(zones[0] as string)}` : ""}`,
    );
  if (triggers.some(isInputs))
    said.push(
      `when ${inputs.length ? orList(inputs) : "what it reads"} ${inputs.length === 1 ? "changes" : "change"}`,
    );
  if (said.length === 0) return "only when someone presses Run";
  return said.join(", and ");
}

// ----- The popover -----

/** Where the workspace's alerts go (decision 3): read, unset (null), being read, or unreadable. */
export interface AlertsTo {
  to: string | null | undefined;
  failed: boolean;
  /** Operate › Alerts, where the workspace's alert setting is changed. */
  link: string;
}

/** What holds its schedule, and where it is resumed. */
export interface Paused {
  /** "the pipeline", "the workspace", "the instance", "itself". */
  by: string;
  /** Where Resume goes, when it can be resumed from the console. */
  resume?: string | undefined;
}

export interface WhenItRunsProps {
  root: string;
  body: ModelBody;
  deployed: ModelBody | undefined;
  change: (next: ModelChange, label: string, key?: string) => void;
  readOnly: boolean;
  /** The names of what it reads. */
  inputs: readonly string[];
  /** The models it reads, which it runs after (from the graph). */
  after: readonly string[];
  extract: boolean;
  /** A code model's worker settings, which are part of how it runs. */
  runsOn?: ReactNode;
  /** The check's problems with `triggers` and `freshness`. */
  problems: readonly ModelIssue[];
  next: NextRunsState;
  workspaceZone: string | undefined;
  paused?: Paused | undefined;
  alerts: AlertsTo;
}

/** The place in `triggers` a check's problem names: `/body/triggers/2/cron` is 2. */
const triggerAt = (problem: ModelIssue) => {
  const found = /^\/body\/triggers\/(\d+)/.exec(problem.field ?? "");
  return found ? Number(found[1]) : undefined;
};

/** A number blank in a sentence: as wide as its value, with its name for a screen reader. */
function Blank({
  label,
  value,
  onChange,
  readOnly,
  min = 0,
  placeholder,
}: {
  label: string;
  value: number | undefined;
  onChange: (next: number | undefined) => void;
  readOnly: boolean;
  min?: number;
  placeholder?: string;
}) {
  const [text, setText] = useState(value === undefined ? "" : String(value));
  // A value put back from elsewhere (Undo, a reload) is shown; one being typed is left alone.
  useEffect(() => {
    setText((typed) => {
      const meant = typed.trim() === "" ? undefined : Number(typed);
      return meant === value ? typed : value === undefined ? "" : String(value);
    });
  }, [value]);
  return (
    <input
      type="number"
      inputMode="decimal"
      aria-label={label}
      min={min}
      step="any"
      value={text}
      placeholder={placeholder}
      disabled={readOnly}
      onChange={(event) => {
        const typed = event.target.value;
        setText(typed);
        if (typed.trim() === "") return onChange(undefined);
        const n = Number(typed);
        if (Number.isFinite(n) && n >= min) onChange(n);
      }}
      className="mx-1 h-8 w-16 rounded-control border border-line-control bg-field px-2 text-right font-mono text-code text-ink disabled:opacity-70"
    />
  );
}

const SUBHEAD = "m-0 text-body-sm font-medium text-ink-muted";

/**
 * The popover's body: the live line, the schedules, on change, and stale after. Its frame (the
 * popover, or a sheet on a phone) adds the header and the footer.
 */
export function WhenItRunsBody(props: WhenItRunsProps) {
  const { body, change, readOnly, inputs, after, extract, next, problems } = props;
  const triggers: ModelTrigger[] = body.triggers ?? [];
  const schedules = triggers.filter(isSchedule);
  const onInputs = triggers.find(isInputs);
  const [openAt, setOpenAt] = useState<number>();
  const [added, setAdded] = useState<number>();
  const setTriggers = (list: ModelTrigger[], label: string, key?: string) =>
    change({ triggers: list.length > 0 ? list : undefined }, label, key);
  const id = useId();

  // ----- The live line -----
  const zone = chipZone(triggers, props.workspaceZone);
  const runs =
    next.state === "known" ? next.runs : next.state === "reading" ? next.last : undefined;
  const deployedTriggers = props.deployed?.triggers ?? [];
  const differs =
    props.deployed !== undefined &&
    JSON.stringify(deployedTriggers.map(shape)) !== JSON.stringify(triggers.map(shape));
  const line = (
    <div
      className="flex min-w-0 flex-col gap-2 rounded-control bg-sunken px-3 py-2.5"
      data-when-live=""
    >
      <p className="m-0 text-body-sm text-ink" data-when-sentence="">
        {startsSentence({ triggers, inputs, after })}
      </p>
      {props.paused ? (
        <p className="m-0 text-body-sm text-attention" data-when-paused="">
          Paused by {props.paused.by}
          {props.paused.resume ? (
            <>
              {" · "}
              <Link className={LINK} to={props.paused.resume}>
                Resume
              </Link>
            </>
          ) : null}
        </p>
      ) : null}
      {schedules.length > 0 && next.state !== "failed" && runs ? (
        <div
          className={`flex min-w-0 flex-wrap items-center gap-1.5 ${next.state === "reading" ? "opacity-60" : ""}`}
          aria-busy={next.state === "reading"}
          data-when-next=""
        >
          <span className="text-meta text-ink-muted">
            {props.paused ? "Once resumed:" : "Next:"}
          </span>
          {runs.merged.length === 0 ? (
            <span className="text-meta text-ink-muted">No time it would run</span>
          ) : (
            <ol className="m-0 flex list-none flex-wrap gap-1 p-0">
              {nextChips(runs).map((one) => (
                <li
                  key={one.at}
                  className="rounded-inner border border-line bg-surface px-1.5 py-0.5 font-mono text-code-sm text-ink"
                  {...(one.gap ? { "aria-label": "and later" } : {})}
                >
                  {one.gap ? "…" : runChip(one.at, zone)}
                </li>
              ))}
            </ol>
          )}
        </div>
      ) : null}
      {differs ? (
        <p className="m-0 text-meta text-ink-muted" data-when-deployed="">
          Deployed, it runs {startsText(deployedTriggers, inputs)}.
        </p>
      ) : null}
    </div>
  );

  // ----- The schedules -----
  const problemOf = (index: number) =>
    (next.state === "known" ? next.runs.problems.get(index) : undefined) ??
    problems.find((one) => triggerAt(one) === index)?.sentence ??
    problems.find((one) => triggerAt(one) === index)?.message;
  const others = problems.filter(
    (one) => triggerAt(one) === undefined && (one.field ?? "").startsWith("/body/triggers"),
  );
  const putSchedule = (index: number, next: { cron?: string; timezone?: string }) =>
    setTriggers(
      triggers.map((one, at) =>
        at === index && one.type === "schedule"
          ? {
              type: "schedule",
              cron: next.cron ?? one.cron,
              ...((next.timezone ?? one.timezone)
                ? { timezone: next.timezone ?? one.timezone }
                : {}),
            }
          : one,
      ),
      "the change to the schedule",
      `schedule-${index}`,
    );
  const full = triggers.length >= MOST_TRIGGERS;
  const scheduleRows = triggers.flatMap((one, index) => {
    if (one.type !== "schedule") return [];
    const said = scheduleLine(one.cron);
    const problem = problemOf(index);
    const open = openAt === index;
    const more = readOnly ? null : (
      <Menu
        key="more"
        label={<Ellipsis aria-hidden="true" size={16} />}
        ariaLabel={`More for ${said.sentence}`}
        align="end"
        triggerClassName="inline-flex size-8 shrink-0 items-center justify-center rounded-control text-ink-muted hover:bg-hover hover:text-ink pointer-coarse:size-11"
        items={[
          ...(full
            ? []
            : [
                {
                  label: "Duplicate",
                  onSelect: () => {
                    setTriggers(
                      [...triggers.slice(0, index + 1), { ...one }, ...triggers.slice(index + 1)],
                      "duplicating the schedule",
                    );
                    setOpenAt(index + 1);
                  },
                },
              ]),
          {
            label: "Remove",
            danger: true,
            separated: !full,
            onSelect: () => {
              setTriggers(
                triggers.filter((_, at) => at !== index),
                "removing the schedule",
              );
              setOpenAt(undefined);
            },
          },
        ]}
      />
    );
    return [
      <li
        // biome-ignore lint/suspicious/noArrayIndexKey: a schedule has no name but its place
        key={index}
        data-schedule-row={index}
        className={`flex min-w-0 flex-col rounded-control border ${
          problem
            ? "border-danger/60"
            : open
              ? "border-action/70 ring-1 ring-action/40"
              : "border-line"
        } bg-surface`}
      >
        <div className="flex min-w-0 items-center gap-1 pe-1">
          <button
            type="button"
            aria-expanded={open}
            aria-controls={`${id}-s${index}`}
            onClick={() => setOpenAt(open ? undefined : index)}
            className="flex min-h-11 min-w-0 flex-1 cursor-pointer items-start gap-2.5 rounded-control px-3 py-2 text-left hover:bg-hover focus-visible:outline-2 focus-visible:outline-ring"
          >
            <Clock aria-hidden="true" size={14} className="mt-1 shrink-0 text-ink-muted" />
            <span className="flex min-w-0 flex-col">
              <span className={`text-body-sm text-ink ${said.cron ? "font-mono" : ""}`}>
                {said.cron ? `Cron ${said.sentence}` : said.sentence}
              </span>
              {problem ? (
                <span className="text-meta text-danger" data-schedule-problem="">
                  {problem}
                </span>
              ) : said.days && !open ? (
                <span className="text-meta text-ink-muted">{said.days}</span>
              ) : null}
            </span>
          </button>
          {open ? (
            <button
              type="button"
              aria-label={`Close ${said.sentence}`}
              onClick={() => setOpenAt(undefined)}
              className="inline-flex size-8 shrink-0 items-center justify-center rounded-control text-ink-muted hover:bg-hover hover:text-ink pointer-coarse:size-11"
            >
              <X aria-hidden="true" size={14} />
            </button>
          ) : (
            more
          )}
        </div>
        {open ? (
          <div id={`${id}-s${index}`} className="border-line border-t px-3 py-2">
            <WhenFields
              root={props.root}
              value={one}
              readOnly={readOnly}
              fresh={added === index}
              overlapDefault="skip"
              extras={false}
              layout="inline"
              change={(fields) => putSchedule(index, fields)}
            />
          </div>
        ) : null}
      </li>,
    ];
  });

  // ----- On change -----
  const quiet = onInputs?.quietSeconds ?? MODEL_INPUTS_QUIET_SECONDS;
  const longest = onInputs?.longestWaitSeconds ?? MODEL_INPUTS_LONGEST_WAIT_SECONDS;
  const putWait = (key: "quietSeconds" | "longestWaitSeconds", value: number | undefined) => {
    const fallback =
      key === "quietSeconds" ? MODEL_INPUTS_QUIET_SECONDS : MODEL_INPUTS_LONGEST_WAIT_SECONDS;
    const seconds = value === undefined ? fallback : Math.round(value * 60);
    setTriggers(
      triggers.map((one) => {
        if (one.type !== "inputs") return one;
        const { [key]: _dropped, ...rest } = one;
        // A default left as the default writes no key.
        return seconds === fallback ? rest : { ...rest, [key]: seconds };
      }),
      key === "quietSeconds"
        ? "the change to how long it waits"
        : "the change to how long it waits at most",
      key,
    );
  };
  // An extract's source does not say when its tables change (decision 0018 §5).
  const offersOnChange = (!extract || onInputs !== undefined) && (inputs.length > 0 || onInputs);
  const named = inputs.length === 0 ? "what it reads" : orList(inputs);

  // ----- Stale after -----
  const within = body.freshness?.withinSeconds;
  const [unit, setUnit] = useState<"3600" | "86400">(() =>
    within !== undefined && within % 86_400 === 0 ? "86400" : "3600",
  );
  const per = Number(unit);
  const putWithin = (amount: number | undefined, size = per) =>
    change(
      amount === undefined || amount <= 0
        ? { freshness: undefined }
        : { freshness: { withinSeconds: Math.max(60, Math.round(amount * size)) } },
      amount === undefined ? "removing stale after" : "the change to stale after",
      "freshness",
    );
  const freshnessProblem = problems.find((one) => (one.field ?? "").startsWith("/body/freshness"));
  const alerts = props.alerts;

  return (
    <div className="flex min-w-0 flex-col gap-4">
      {line}

      <section aria-labelledby={`${id}-schedules`} className="flex min-w-0 flex-col gap-2">
        <h3 id={`${id}-schedules`} className={SUBHEAD}>
          Schedules
        </h3>
        {others.map((one) => (
          <p key={one.message} role="alert" className="m-0 text-body-sm text-danger">
            {one.sentence ?? one.message}
          </p>
        ))}
        {scheduleRows.length > 0 ? (
          <ul className="m-0 flex list-none flex-col gap-2 p-0">{scheduleRows}</ul>
        ) : (
          <p className="m-0 text-body-sm text-ink-muted">No schedule.</p>
        )}
        {readOnly ? null : full ? (
          <p className="m-0 text-meta text-ink-muted">
            A model has at most {MOST_TRIGGERS} ways to start.
          </p>
        ) : (
          <button
            type="button"
            data-add-schedule=""
            onClick={() => {
              const at = triggers.length;
              // A new schedule is in the zone the others share, so the times stay said in one
              // zone; with none, the workspace's, which the schedule editor writes into it.
              const zones = [...new Set(schedules.map(zoneOf))];
              const shared = zones.length === 1 ? zones[0] : undefined;
              setAdded(at);
              setOpenAt(at);
              setTriggers(
                [
                  ...triggers,
                  { type: "schedule", cron: "0 6 * * *", ...(shared ? { timezone: shared } : {}) },
                ],
                "adding a schedule",
              );
            }}
            className="flex min-h-10 cursor-pointer items-center gap-2 rounded-control border border-line-strong border-dashed px-3 text-body-sm text-ink-muted hover:bg-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-ring"
          >
            <Plus aria-hidden="true" size={14} /> Schedule
          </button>
        )}
      </section>

      {offersOnChange ? (
        <section
          aria-label="On change"
          className="flex min-w-0 flex-col gap-1 rounded-control border border-line bg-surface px-3 py-2.5"
          data-when-on-change=""
        >
          <Switch
            name="on-change"
            label={`Also run when ${named} ${inputs.length === 1 ? "changes" : "change"}`}
            checked={onInputs !== undefined}
            disabled={readOnly}
            onChange={(on) =>
              setTriggers(
                on
                  ? [...triggers, { type: "inputs" }]
                  : triggers.filter((one) => one.type !== "inputs"),
                on ? "running when its inputs change" : "not running when its inputs change",
              )
            }
          />
          {onInputs ? (
            <p className="m-0 flex flex-wrap items-center text-body-sm text-ink-muted">
              After
              <Blank
                label="Minutes without a change"
                value={minutes(quiet)}
                readOnly={readOnly}
                onChange={(value) => putWait("quietSeconds", value)}
              />
              {minutes(quiet) === 1 ? "minute" : "minutes"} without a change, or
              <Blank
                label="Minutes at most"
                value={minutes(longest)}
                min={0.02}
                readOnly={readOnly}
                onChange={(value) => putWait("longestWaitSeconds", value)}
              />
              {minutes(longest) === 1 ? "minute" : "minutes"} at most.
            </p>
          ) : null}
        </section>
      ) : null}

      <section aria-labelledby={`${id}-behind`} className="flex min-w-0 flex-col gap-1.5">
        <h3 id={`${id}-behind`} className={SUBHEAD}>
          If it falls behind
        </h3>
        <p className="m-0 flex flex-wrap items-center gap-y-1 text-body-sm text-ink">
          Call it stale after
          <Blank
            label="Stale after"
            value={within === undefined ? undefined : Math.round((within / per) * 100) / 100}
            placeholder="—"
            readOnly={readOnly}
            onChange={(value) => putWithin(value)}
          />
          <select
            aria-label="Stale after, in"
            value={unit}
            disabled={readOnly}
            onChange={(event) => {
              const next = event.target.value as "3600" | "86400";
              setUnit(next);
              if (within !== undefined) putWithin(within / per, Number(next));
            }}
            className="me-1 h-8 rounded-control border border-line-control bg-field px-2 text-body-sm text-ink disabled:opacity-70"
          >
            <option value="3600">{within === 3600 ? "hour" : "hours"}</option>
            <option value="86400">{within === 86_400 ? "day" : "days"}</option>
          </select>
          without a good run{within === undefined ? "." : ","}
        </p>
        {freshnessProblem ? (
          <p role="alert" className="m-0 text-body-sm text-danger">
            {freshnessProblem.sentence ?? freshnessProblem.message}
          </p>
        ) : null}
        {within === undefined ? (
          <p className="m-0 text-meta text-ink-muted">Not set: it is never called stale.</p>
        ) : (
          <p className="m-0 text-body-sm text-ink" data-when-alerts="">
            {alerts.failed ? (
              <>
                and an alert is sent where the workspace's alerts go ·{" "}
                <Link className={LINK} to={alerts.link}>
                  See where
                </Link>
              </>
            ) : alerts.to === undefined ? (
              <span className="text-ink-muted">Reading where alerts go…</span>
            ) : alerts.to === null ? (
              <>
                <span className="text-attention">Nobody is alerted yet</span> ·{" "}
                <Link className={LINK} to={alerts.link}>
                  Set where alerts go
                </Link>
              </>
            ) : (
              <>
                and alerts go to <strong className="font-semibold">{alerts.to}</strong>{" "}
                <span className="text-ink-muted">(the workspace's alert setting)</span> ·{" "}
                <Link className={LINK} to={alerts.link}>
                  Change
                </Link>
              </>
            )}
          </p>
        )}
      </section>

      {props.runsOn ? (
        <section aria-label="Runs on a worker" className="flex min-w-0 flex-col gap-2">
          <h3 className={SUBHEAD}>Runs on a worker</h3>
          {props.runsOn}
        </section>
      ) : null}
    </div>
  );
}

/**
 * The popover itself: beside the rail on a wide screen, under its pencil on a tablet, and a sheet
 * that fills a phone's screen (#681). Its body is its one scroll region; the footer names the keys
 * it writes and stays in view.
 */
/**
 * What the popover is placed against: the rail's When it runs card, not its pencil, so it opens
 * beside the rail and leaves the card in view (board 12). Read when it opens, wherever the rail is.
 */
const RAIL_CARD: RefObject<Element | null> = {
  get current() {
    return typeof document === "undefined"
      ? null
      : document.querySelector('[data-rail-section="When it runs"]');
  },
};

export function WhenItRunsPopover({
  trigger,
  open,
  onOpenChange,
  code,
  side = "left",
  ...props
}: WhenItRunsProps & {
  trigger: ReactElement;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  code: boolean;
  side?: "left" | "bottom";
}) {
  const phone = !useWide(640);
  const keys = PART_KEYS.runs({ code, extract: props.extract });
  const footer = (
    <span className="flex flex-wrap items-center justify-between gap-2">
      <WritesKeys keys={keys} />
      <Button variant="primary" onClick={() => onOpenChange(false)}>
        Done
      </Button>
    </span>
  );
  const body = <WhenItRunsBody {...props} />;
  if (phone)
    return (
      <>
        {trigger}
        <SideSheet
          open={open}
          onClose={() => onOpenChange(false)}
          title="When it runs"
          footer={footer}
        >
          {open ? body : null}
        </SideSheet>
      </>
    );
  return (
    <Popover
      trigger={trigger}
      title="When it runs"
      framed
      side={side}
      align="start"
      anchor={RAIL_CARD}
      open={open}
      onOpenChange={onOpenChange}
    >
      <div
        className="flex max-h-[min(46rem,var(--available-height))] w-[29.5rem] max-w-full min-w-0 flex-col"
        data-when-it-runs=""
      >
        <div className="flex shrink-0 items-center justify-between gap-2 border-line border-b py-2 ps-4 pe-2">
          <p aria-hidden="true" className="m-0 text-body font-semibold text-ink">
            When it runs
          </p>
          <button
            type="button"
            aria-label="Close When it runs"
            onClick={() => onOpenChange(false)}
            className="flex size-8 shrink-0 items-center justify-center rounded-control text-ink-muted hover:bg-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-focus"
          >
            <X aria-hidden="true" size={16} />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">{open ? body : null}</div>
        <div className="shrink-0 border-line border-t px-4 py-2.5">{footer}</div>
      </div>
    </Popover>
  );
}
