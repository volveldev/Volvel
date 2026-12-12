import {
  Button,
  CheckboxField,
  ComboboxField,
  checkValue,
  type JsonSchema,
  Notice,
  type Option,
  SchemaForm,
  SegmentedControl,
  SideSheet,
  TextField,
} from "@volvel/ui";
import { Globe } from "lucide-react";
import { type ReactNode, useEffect, useId, useState } from "react";
import { api, useLoad } from "../api.ts";
import { failureText, notify, takenText } from "../ask.tsx";
import { FieldAbout } from "../help/FieldAbout.tsx";
import { nextRunWords, zoneWords } from "../kit/format.ts";
import { Link } from "../router.tsx";
import { TagsField } from "./FlowStepFields.tsx";
import {
  asEvery,
  clockOf,
  cronOf,
  type Every,
  LAST_DAY_OF_MONTH,
  ordinal,
  type PlainTime,
  plainOf,
  timeWords,
  WEEK,
} from "./scheduleWords.ts";

/** A schedule's body, as the manifest has it. */
export interface ScheduleBody {
  /** What the schedule is for. */
  description?: string | undefined;
  script?: string | undefined;
  flow?: string | undefined;
  cron?: string | undefined;
  timezone?: string | undefined;
  input?: unknown;
  overlap?: "allow" | "skip" | undefined;
  enabled?: boolean | undefined;
  source?: string | undefined;
  tags?: string[] | undefined;
  [more: string]: unknown;
}

/** The plain choices of when, and Cron for any other cron line (board 12). */
const EVERY: { value: Every | "custom"; label: string }[] = [
  { value: "hourly", label: "Hour" },
  { value: "daily", label: "Day" },
  { value: "weekly", label: "Week" },
  { value: "monthly", label: "Month" },
  { value: "custom", label: "Cron" },
];

/** How many of the next times are shown. */
const NEXT_RUNS = 3;

const SECTION_HEADING =
  "m-0 text-meta font-semibold uppercase tracking-wider text-ink-subtle [font-variant-caps:all-small-caps]";

/** A time zone as a picker lists it: "Pacific · America/Los_Angeles", "UTC". */
export function zoneLabel(zone: string): string {
  const words = zoneWords(zone);
  return words === zone ? zone.replace(/_/g, " ") : `${words} · ${zone}`;
}

let zones: Option[] | undefined;
/** The time zones the browser knows, UTC first, each with its name in words. Worked out once. */
function timeZones(): Option[] {
  if (zones) return zones;
  const known =
    typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [];
  zones = ["UTC", ...known.filter((zone) => zone !== "UTC")].map((zone) => ({
    value: zone,
    label: zoneLabel(zone),
  }));
  return zones;
}

/**
 * A schedule's settings: what it starts, when, in which time zone, and with
 * what input, drawn from what it starts. The next five times are shown as the
 * scheduler works them out. `onProblems` hears what would stop it being saved.
 */
export function ScheduleFields({
  root,
  body,
  change,
  readOnly,
  onProblems,
  sources = [],
  fresh = false,
}: {
  root: string;
  body: ScheduleBody;
  change: (next: Partial<ScheduleBody>) => void;
  readOnly: boolean;
  onProblems: (problems: string[]) => void;
  /** Trigger sources a schedule can run on each tick, when the workspace has any. */
  sources?: Option[];
  /** A schedule being made: it starts in the workspace's time zone. */
  fresh?: boolean;
}) {
  const scripts = useLoad<{ items: { path: string; inputSchema?: JsonSchema }[] }>(
    `${root}/scripts`,
  );
  const flows = useLoad<{
    items: { path: string; triggers: string[]; manualInput: JsonSchema | null }[];
  }>(`${root}/flows`);
  const targets: Option[] = [
    ...(scripts.data?.items ?? []).map((one) => ({
      value: `script:${one.path}`,
      label: one.path,
      hint: "Script",
    })),
    ...(flows.data?.items ?? [])
      .filter((one) => one.triggers.includes("manual"))
      .map((one) => ({ value: `flow:${one.path}`, label: one.path, hint: "Flow" })),
  ];
  const chosen = body.flow
    ? `flow:${body.flow}`
    : body.script
      ? `script:${body.script}`
      : undefined;
  const schema: JsonSchema | undefined = body.flow
    ? (flows.data?.items.find((one) => one.path === body.flow)?.manualInput ?? undefined)
    : body.script
      ? scripts.data?.items.find((one) => one.path === body.script)?.inputSchema
      : undefined;

  const cron = (body.cron ?? "").trim();
  const [cronProblem, setCronProblem] = useState<string>();

  // With no schema the input is JSON, and only has to be that.
  const inputErrors = checkValue(schema ?? { type: "object" }, body.input ?? {});
  const problems = [
    ...(chosen ? [] : ["Choose the script or flow it starts."]),
    ...(cron ? [] : ["Say when, as a cron line."]),
    ...(cron && cronProblem ? [cronProblem] : []),
    ...(Object.keys(inputErrors).length > 0
      ? [`The input does not fit what it starts: ${Object.values(inputErrors)[0]}`]
      : []),
  ];
  const said = JSON.stringify(problems);
  // biome-ignore lint/correctness/useExhaustiveDependencies: what is said is compared as text
  useEffect(() => onProblems(problems), [said]);

  return (
    <div className="flex flex-col gap-4">
      <ComboboxField
        label="What it starts"
        options={targets}
        value={chosen}
        disabled={readOnly}
        empty="This workspace has no scripts, and no flows with a manual trigger."
        hint="A flow starts from its manual trigger."
        onChange={(value) => {
          const [kind, ...rest] = (value ?? "").split(":");
          const path = rest.join(":");
          change({
            script: kind === "script" ? path : undefined,
            flow: kind === "flow" ? path : undefined,
            input: undefined,
          });
        }}
      />
      <FieldAbout path="schedule.description" name="what it is for">
        <TextField
          name="description"
          label="What it is for"
          value={body.description ?? ""}
          disabled={readOnly}
          required={false}
          maxLength={500}
          onChange={(next) => change({ description: next === "" ? undefined : next })}
        />
      </FieldAbout>
      <WhenFields
        root={root}
        value={body}
        change={change}
        readOnly={readOnly}
        fresh={fresh}
        overlapDefault="allow"
        onCronProblem={setCronProblem}
      />
      {sources.length > 0 || body.source ? (
        <ComboboxField
          label="Trigger source (optional)"
          options={sources}
          value={body.source || undefined}
          disabled={readOnly}
          hint="Each tick runs it, and what it starts starts once for each thing it finds."
          onChange={(value) => change({ source: value })}
        />
      ) : null}
      {chosen ? (
        <div className="flex flex-col gap-1">
          <span className="text-body-sm font-medium text-ink">Input</span>
          <SchemaForm
            // A new target, or its schema arriving, starts a new form.
            key={`${chosen}:${JSON.stringify(schema ?? null)}`}
            schema={schema ?? { type: "object" }}
            value={body.input ?? {}}
            disabled={readOnly}
            errors={inputErrors}
            onChange={(value) => change({ input: value })}
          />
        </div>
      ) : null}
      <CheckboxField
        name="enabled"
        label="Turned on"
        checked={body.enabled !== false}
        disabled={readOnly}
        onChange={(on) => change({ enabled: on ? undefined : false })}
      />
    </div>
  );
}

/** The zone a workspace's schedules are written in unless they say otherwise. */
export function useWorkspaceZone(root: string): string | undefined {
  const workspace = useLoad<{ timeZone?: string }>(root);
  return workspace.data ? (workspace.data.timeZone ?? "UTC") : undefined;
}

/** A row of the When box: its label on the left, its control after it (board 12). */
function WhenRow({
  label,
  htmlFor,
  children,
}: {
  label: string;
  htmlFor?: string;
  children: ReactNode;
}) {
  return (
    <div className="grid min-h-11 min-w-0 grid-cols-1 gap-x-2 gap-y-1 @[24rem]:grid-cols-[3.25rem_minmax(0,1fr)] @[24rem]:items-center">
      {htmlFor ? (
        <label htmlFor={htmlFor} className="text-body-sm text-ink-muted">
          {label}
        </label>
      ) : (
        // Its control names itself (a group's legend, a button's label): the label is for the eye.
        <span aria-hidden="true" className="text-body-sm text-ink-muted">
          {label}
        </span>
      )}
      <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-body-sm text-ink">
        {children}
      </div>
    </div>
  );
}

const WEEKDAYS = [1, 2, 3, 4, 5];

/** A day's button: 32 px drawn on a wide screen, 44 px to press everywhere (POLISH: targets). */
const DAY_BUTTON =
  "relative min-h-11 min-w-0 cursor-pointer rounded-control border px-2 text-body-sm sm:min-h-8 sm:min-w-8 sm:px-1.5 sm:before:absolute sm:before:-inset-1.5 sm:before:content-[''] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring disabled:cursor-default";

/**
 * When a schedule fires, the same wherever a schedule is made (a flow's schedule start, a schedule
 * of the Schedules screen, a model's When it runs): Every Hour, Day, Week, Month or Cron; On which
 * days; At what time; in which time zone (board 12). Cron edits the line itself, with its sentence
 * under it. A cron line that is one of the plain choices reads as it, so the presets and the cron
 * line stay in step. A schedule being made starts in the workspace's zone, and that zone is written
 * into it, so what is saved is what was shown; one that exists keeps its own.
 *
 * `layout: "section"` heads it When, boxes it, shows its cron line, and lists its next times as
 * the scheduler works them out. `layout: "inline"` is the box's rows alone, for a schedule's row
 * whose editor says the rest: a model's When it runs lists the next runs merged across its
 * schedules above them, and its footer names the keys (#681).
 */
export function WhenFields({
  root,
  value,
  change,
  readOnly,
  fresh = false,
  overlapDefault,
  onCronProblem,
  extras = true,
  layout = "section",
}: {
  root: string;
  value: {
    cron?: string | undefined;
    timezone?: string | undefined;
    overlap?: "allow" | "skip" | undefined;
    tags?: string[] | undefined;
  };
  change: (next: {
    cron?: string;
    timezone?: string;
    overlap?: "allow" | "skip" | undefined;
    tags?: string[] | undefined;
  }) => void;
  readOnly: boolean;
  fresh?: boolean;
  /** What this kind of schedule does when overlap is not set. */
  overlapDefault: "allow" | "skip";
  onCronProblem?: (problem: string | undefined) => void;
  /**
   * Whether a time is skipped while the last run goes on, and the tags a run is given: a
   * schedule's and a flow's. A model's schedule has neither, so it leaves them out.
   */
  extras?: boolean;
  layout?: "section" | "inline";
}) {
  const id = useId();
  const inline = layout === "inline";
  const workspaceZone = useWorkspaceZone(root);
  const cron = (value.cron ?? "").trim();
  const zone = value.timezone || (fresh ? (workspaceZone ?? "UTC") : "UTC");
  // A new schedule takes the workspace's zone as its own, once it is known.
  useEffect(() => {
    if (fresh && !readOnly && !value.timezone && workspaceZone) change({ timezone: workspaceZone });
  }, [fresh, readOnly, value.timezone, workspaceZone, change]);
  // The preview is asked for once typing stops.
  const [asked, setAsked] = useState({ cron, zone });
  useEffect(() => {
    const timer = setTimeout(() => setAsked({ cron, zone }), 300);
    return () => clearTimeout(timer);
  }, [cron, zone]);
  const preview = useLoad<{ times: string[] }>(
    asked.cron
      ? `${root}/schedule-preview?cron=${encodeURIComponent(asked.cron)}&timezone=${encodeURIComponent(asked.zone)}`
      : null,
  );
  const cronProblem = preview.error?.fields[0]?.message ?? preview.error?.message;
  useEffect(
    () => onCronProblem?.(cron ? cronProblem : undefined),
    [cron, cronProblem, onCronProblem],
  );
  const plain = plainOf(cron);
  // Cron is kept once chosen, even while the line typed reads as a plain choice.
  const [mode, setMode] = useState<Every | "custom">(() => plain?.every ?? "custom");
  // A line changed from elsewhere (undo, the JSON) that is not the plain choice shown moves the choice.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when the line changes, not the choice
  useEffect(() => {
    if (mode === "custom") return;
    if (!plain) setMode("custom");
    else if (plain.every !== mode && !(plain.every === "weekly" && mode === "daily"))
      setMode(plain.every);
  }, [cron]);
  const shownTime: PlainTime = plain ?? {
    every: "daily",
    days: [1, 2, 3, 4, 5],
    hour: 8,
    minute: 0,
  };
  const put = (time: PlainTime) => change({ cron: cronOf(time) });
  const pick = (next: Every | "custom") => {
    setMode(next);
    if (next !== "custom") put(asEvery(shownTime, next));
  };
  const toggleDay = (day: number) => {
    if (mode === "weekly") return put({ ...shownTime, every: "weekly", days: [day] });
    const on = shownTime.days.includes(day);
    // The last day stays: a schedule runs on at least one.
    if (on && shownTime.days.length === 1) return;
    put({
      ...shownTime,
      every: mode === "hourly" ? "hourly" : "daily",
      days: on ? shownTime.days.filter((one) => one !== day) : [...shownTime.days, day],
    });
  };
  const weekdays =
    shownTime.days.length === WEEKDAYS.length && WEEKDAYS.every((d) => shownTime.days.includes(d));
  const skips = (value.overlap ?? overlapDefault) === "skip";
  const words = cron ? timeWords(cron) : undefined;
  const timeId = `${id}-at`;
  const dayId = `${id}-day`;
  // Inline, the editor around it names the zone once; on its own, the field says whose it is.
  const zoneHint = !workspaceZone
    ? undefined
    : zone !== workspaceZone
      ? `This workspace's zone is ${zoneLabel(workspaceZone)}.`
      : inline
        ? undefined
        : "This workspace's zone.";

  const rows = (
    <div className="@container flex min-w-0 flex-col gap-1">
      <WhenRow label="Every">
        <SegmentedControl
          label="Every"
          value={mode}
          options={EVERY.map((one) => ({
            ...one,
            ...(readOnly ? { disabled: true } : {}),
          }))}
          onChange={pick}
        />
      </WhenRow>
      {mode === "hourly" || mode === "daily" || mode === "weekly" ? (
        <WhenRow label="On">
          {/* biome-ignore lint/a11y/useSemanticElements: a group of toggles, not a form's fieldset */}
          <div
            role="group"
            aria-label="Days"
            className="grid w-full grid-cols-7 gap-0.5 @[24rem]:flex @[24rem]:w-auto @[24rem]:gap-1"
          >
            {WEEK.map((one) => {
              const on = shownTime.days.includes(one.day);
              return (
                <button
                  key={one.day}
                  type="button"
                  aria-pressed={on}
                  aria-label={one.name}
                  title={one.name}
                  disabled={readOnly}
                  onClick={() => toggleDay(one.day)}
                  className={`${DAY_BUTTON} ${
                    on
                      ? "border-action-ink/60 bg-selected text-ink"
                      : "border-line-control text-ink-muted hover:bg-hover hover:text-ink"
                  }`}
                >
                  {one.short.charAt(0)}
                </button>
              );
            })}
          </div>
          {mode === "weekly" ? null : (
            <button
              type="button"
              aria-pressed={weekdays}
              disabled={readOnly}
              onClick={() =>
                put({ ...shownTime, every: mode === "hourly" ? "hourly" : "daily", days: WEEKDAYS })
              }
              className={`${DAY_BUTTON} border-transparent ${weekdays ? "text-ink" : "text-ink-muted hover:bg-hover hover:text-ink"}`}
            >
              Weekdays
            </button>
          )}
        </WhenRow>
      ) : mode === "monthly" ? (
        <WhenRow label="On" htmlFor={dayId}>
          <select
            id={dayId}
            value={shownTime.dayOfMonth ?? 1}
            disabled={readOnly}
            onChange={(event) =>
              put({ ...shownTime, every: "monthly", dayOfMonth: Number(event.target.value) })
            }
            className="h-8 rounded-control border border-line-control bg-field px-2 text-body-sm text-ink"
          >
            {Array.from({ length: LAST_DAY_OF_MONTH }, (_, at) => at + 1).map((day) => (
              <option key={day} value={day}>
                the {ordinal(day)}
              </option>
            ))}
          </select>
          <span className="text-ink-muted">of each month</span>
        </WhenRow>
      ) : null}
      {mode !== "custom" ? (
        <WhenRow label="At" htmlFor={timeId}>
          {mode === "hourly" ? (
            <span className="inline-flex items-center gap-1 font-mono text-code text-ink-muted">
              :
              <input
                id={timeId}
                type="number"
                min={0}
                max={59}
                aria-label="At minute"
                value={shownTime.minute}
                disabled={readOnly}
                onChange={(event) => {
                  const minute = Number(event.target.value);
                  if (Number.isInteger(minute) && minute >= 0 && minute <= 59)
                    put({ ...shownTime, every: "hourly", minute });
                }}
                className="h-8 w-20 rounded-control border border-line-control bg-field px-2 text-right font-mono text-code text-ink"
              />
              <span className="font-sans text-body-sm">past the hour</span>
            </span>
          ) : (
            <input
              id={timeId}
              type="time"
              value={clockOf(shownTime)}
              disabled={readOnly}
              onChange={(event) => {
                const [hour, minute] = event.target.value.split(":").map(Number);
                if (hour === undefined || minute === undefined) return;
                if (Number.isNaN(hour) || Number.isNaN(minute)) return;
                put({ ...shownTime, every: mode, hour, minute });
              }}
              className="h-8 rounded-control border border-line-control bg-field px-2 font-mono text-code text-ink"
            />
          )}
        </WhenRow>
      ) : (
        <div className="flex flex-col gap-1">
          <FieldAbout path="schedule.cron" name="the cron line">
            <TextField
              name="cron"
              label="Cron line"
              value={value.cron ?? ""}
              disabled={readOnly}
              hint="Minute, hour, day of month, month, day of week."
              {...(cron && cronProblem ? { error: cronProblem } : {})}
              onChange={(next) => change({ cron: next })}
            />
          </FieldAbout>
          {words ? <p className="m-0 text-meta text-ink-muted">Reads as {words}.</p> : null}
        </div>
      )}
      <div className="flex min-w-0 items-start gap-2 pt-1">
        <Globe aria-hidden="true" size={14} className="mt-3 shrink-0 text-ink-muted" />
        <div className="min-w-0 flex-1">
          <FieldAbout path="schedule.timezone" name="the time zone">
            <ComboboxField
              label="Time zone"
              labelHidden
              options={timeZones()}
              value={zone}
              disabled={readOnly}
              {...(zoneHint ? { hint: zoneHint } : {})}
              onChange={(next) => change({ timezone: next ?? "UTC" })}
            />
          </FieldAbout>
        </div>
      </div>
    </div>
  );

  if (inline) return rows;
  return (
    <>
      <section aria-label="When" className="flex min-w-0 flex-col gap-2">
        <h3 className={SECTION_HEADING}>When</h3>
        <div className="@container flex min-w-0 flex-col gap-1 rounded-panel border border-line p-3">
          {rows}
          {mode !== "custom" && cron ? (
            <WhenRow label="As cron">
              <button
                type="button"
                disabled={readOnly}
                title="Edit the cron line"
                aria-label={`As cron ${cron}. Edit it under Cron.`}
                onClick={() => setMode("custom")}
                className="border border-line-control cursor-pointer rounded-inner bg-transparent px-1 font-mono text-code text-ink hover:bg-hover focus-visible:outline-2 focus-visible:outline-ring"
              >
                {cron}
              </button>
            </WhenRow>
          ) : null}
        </div>
      </section>
      <section aria-label="Next runs" aria-live="polite" className="flex min-w-0 flex-col gap-2">
        <h3 className={SECTION_HEADING}>Next runs</h3>
        {!cron ? (
          <p className="m-0 text-body-sm text-ink-muted">Shown once there is a cron line.</p>
        ) : cronProblem ? (
          mode === "custom" ? (
            <p className="m-0 text-body-sm text-ink-muted">Shown once the cron line is valid.</p>
          ) : (
            <p role="alert" className="m-0 text-body-sm text-danger">
              {cronProblem}
            </p>
          )
        ) : !preview.data ? (
          <p className="m-0 text-body-sm text-ink-muted">Working them out…</p>
        ) : (
          <ol className="m-0 flex list-none flex-col divide-y divide-line rounded-panel border border-line p-0">
            {(preview.data.times ?? []).slice(0, NEXT_RUNS).map((time) => {
              const shown = nextRunWords(time, zone);
              return (
                <li
                  key={time}
                  className="flex min-h-9 items-center justify-between gap-3 px-3 py-1.5 text-body-sm"
                >
                  <span className="text-ink">{shown.day}</span>
                  <span className="font-mono text-code text-ink-muted">{shown.time}</span>
                </li>
              );
            })}
          </ol>
        )}
      </section>
      {extras ? (
        <>
          <CheckboxField
            name="overlap"
            label="Skip a time while the run it started last is still going"
            {...(overlapDefault === "skip" ? { hint: "On unless turned off." } : {})}
            checked={skips}
            disabled={readOnly}
            onChange={(on) => {
              const next = on ? "skip" : "allow";
              change({ overlap: next === overlapDefault ? undefined : next });
            }}
          />
          <TagsField
            value={value.tags}
            readOnly={readOnly}
            given="what the schedule gives it: its input"
            onChange={(tags) => change({ tags })}
          />
        </>
      ) : null}
    </>
  );
}

const PATH = /^[a-z0-9][a-z0-9_-]*(\/[a-z0-9][a-z0-9_-]*)*$/;

/** Drops what says nothing, so that the manifest holds only what was set. */
function tidy(body: ScheduleBody): ScheduleBody {
  return Object.fromEntries(
    Object.entries(body).filter(([, value]) => value !== undefined && value !== ""),
  ) as ScheduleBody;
}

/**
 * A new schedule, made as a draft: from the Triggers page, or from the script
 * or flow it starts, with that filled in.
 */
export function NewScheduleSheet({
  root,
  link,
  open,
  onClose,
  target,
}: {
  root: string;
  link: string;
  open: boolean;
  onClose: () => void;
  /** What it starts, when made from that thing's own page. */
  target?: { kind: "script" | "flow"; path: string } | undefined;
}) {
  const [path, setPath] = useState(() => (target ? `${target.path}-schedule` : ""));
  // Its time zone is the workspace's, filled in once known, and shown.
  const [body, setBody] = useState<ScheduleBody>(() => ({
    cron: "0 9 * * *",
    ...(target ? { [target.kind]: target.path } : {}),
  }));
  const [problems, setProblems] = useState<string[]>([]);
  const [failure, setFailure] = useState<string>();
  const [taken, setTaken] = useState<string>();
  const [busy, setBusy] = useState(false);
  const pathProblem =
    taken ??
    (path && !PATH.test(path)
      ? "Lowercase letters, digits, hyphens and underscores, in folders, such as reports/daily."
      : undefined);
  const ready = PATH.test(path) && problems.length === 0;

  const save = async () => {
    setFailure(undefined);
    setTaken(undefined);
    setBusy(true);
    try {
      await api.put(`${root}/drafts/${path}`, {
        kind: "schedule",
        schemaVersion: 1,
        body: tidy(body),
        create: true,
      });
      notify.success(`${path} is saved as a draft. Deploy it from the Deploy screen.`);
      onClose();
    } catch (error) {
      const refused = takenText(error);
      if (refused) setTaken(refused);
      else setFailure(failureText(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <SideSheet
      open={open}
      onClose={onClose}
      title="New schedule"
      description="Starts a script or a flow at the times you set. It is saved as a draft and runs once it is deployed."
      footer={
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-body-sm text-ink-muted">
            {problems[0] ?? (path ? "" : "Give it a path.")}
          </span>
          <span className="flex gap-2">
            <Button onClick={onClose}>Cancel</Button>
            <Button variant="primary" disabled={!ready || busy} onClick={save}>
              Save draft
            </Button>
          </span>
        </div>
      }
    >
      <div className="flex flex-col gap-4">
        {failure ? <Notice tone="danger">{failure}</Notice> : null}
        <TextField
          name="path"
          label="Path"
          value={path}
          placeholder="reports/daily"
          hint="Its name in this workspace. It can be renamed later, and stays the same resource."
          error={pathProblem}
          onChange={(value) => {
            setTaken(undefined);
            setPath(value);
          }}
        />
        <ScheduleFields
          root={root}
          body={body}
          change={(next) => setBody((before) => tidy({ ...before, ...next }))}
          readOnly={false}
          onProblems={setProblems}
          fresh
        />
        <p className="m-0 text-body-sm text-ink-muted">
          Drafts are deployed from the <Link to={`${link}/release`}>Deploy</Link> screen.
        </p>
      </div>
    </SideSheet>
  );
}
