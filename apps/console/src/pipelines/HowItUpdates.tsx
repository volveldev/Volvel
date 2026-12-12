/**
 * How it updates (#680, board 06): "How does each run change this table?" as one decision. Five
 * plain options, the details of the one picked, a live sentence and the strip of days its next
 * run rewrites. Each option writes today's keys (decision 5): `writeMode`, `mergeKey`, `history`,
 * `incremental`, `partition` and `keep`, and the footer names them. A file whose keys none of the
 * five can say is shown as the file has it, "Set in the file" (F11; tracker #687, item 8).
 */
import {
  Button,
  MultiSelectField,
  NumberField,
  PanelPopover,
  SegmentedControl,
  SelectField,
  SideSheet,
} from "@volvel/ui";
import { KeyRound } from "lucide-react";
import { type ReactNode, type RefObject, useRef } from "react";
import { count } from "../kit/format.ts";
import {
  lookbackWords,
  type PartitionGrain,
  sourceDeletesSentence,
  type WriteMode,
} from "../kit/pipelines.tsx";
import { Code } from "../kit/status.tsx";
import { PART_KEYS, type SettingsProps, WritesKeys } from "./ModelEditors.tsx";
import { DayStrip, dayWords, lookbackMs } from "./ModelRail.tsx";
import type { KnownColumn } from "./ModelSettings.tsx";
import type { ModelBody, ModelChange, ModelChangeFrom } from "./model.ts";

// ----- The five options -----

export type UpdateChoice = "rebuild" | "append" | "recent" | "key" | "versions";

/** The five options, in the words of board 06; "Add new rows" as ADR 0019 has it (#687). */
export const UPDATE_CHOICES: { value: UpdateChoice; title: string; line: string }[] = [
  { value: "rebuild", title: "Rebuild the whole table", line: "Every run replaces every row." },
  {
    value: "append",
    title: "Add new rows",
    line: "Adds the rows its SELECT gives to the rows it has. Never changes a row.",
  },
  {
    value: "recent",
    title: "Rewrite recent days",
    line: "Replaces the rows of the last few days, for rows that arrive late or change.",
  },
  {
    value: "key",
    title: "Update rows by key",
    line: "Adds new keys and changes rows whose key it has.",
  },
  {
    value: "versions",
    title: "Keep every version",
    line: "When a key's row changes, closes the old one and adds the new one.",
  },
];

/** The title of each write mode's option, for a select that offers write modes (the new model). */
export const WRITE_MODE_TITLES: Record<WriteMode, string> = {
  replace: "Rebuild the whole table",
  append: "Add new rows",
  merge: "Update rows by key",
  history: "Keep every version",
};

const TIMES = new Set(["timestamp", "date"]);
const isTime = (type: string | undefined) => type !== undefined && TIMES.has(type);
const isWhole = (type: string | undefined) => type === "integer" || type === "number";
const unknownType = (type: string | undefined) => type === undefined || type === "unknown";
const LOOKBACK = /^(0|[1-9][0-9]{0,5}) (minute|hour|day|week)s?$/;
const KEEP = /^([1-9][0-9]{0,3}) (day|week|month)s?$/;

/** The lookback units a column offers: days and weeks for a date, and less for a time. */
const unitsFor = (type: string | undefined) =>
  type === "date" ? ["day", "week"] : ["minute", "hour", "day", "week"];

/**
 * Which option the body is, or why none can say it. A type not known yet (no preview) is taken
 * as fitting: the deploy's check says when it does not.
 */
export function choiceOf(
  body: ModelBody,
  typeOf: (name: string) => string | undefined,
): { choice: UpdateChoice | undefined; inFile?: string } {
  const mode = body.writeMode ?? "replace";
  const inc = body.incremental?.by ? body.incremental : undefined;
  const type = inc ? typeOf(inc.by) : undefined;
  const file = (why: string) => ({ choice: undefined, inFile: why });
  if (body.keep !== undefined && !body.partition)
    return file("It keeps recent rows, but is not stored by date.");
  if (body.partition && !inc) return file("It is stored by date, but reads every row.");
  if (body.partition && body.keep) {
    const unit = KEEP.exec(body.keep)?.[2];
    if (unit !== body.partition)
      return file(`It is stored by ${body.partition}, and keeps ${body.keep}.`);
  }
  if (inc) {
    const lookback = inc.lookback;
    if (typeof lookback === "number" && !isWhole(type) && !unknownType(type)) {
      return file(`It looks back ${count(lookback)} on ${inc.by}, a ${type}.`);
    }
    if (typeof lookback === "string") {
      const unit = LOOKBACK.exec(lookback)?.[2];
      if (!unit) return file(`It looks back ${lookback}.`);
      if (type === "date" && !unitsFor("date").includes(unit)) {
        return file(`It looks back ${lookback} on ${inc.by}, a date.`);
      }
      if (isWhole(type)) return file(`It looks back ${lookback} on ${inc.by}, a whole number.`);
    }
  }
  if (mode === "append") {
    return inc
      ? file("It adds rows and reads only new rows, which ADR 0019 refuses.")
      : { choice: "append" };
  }
  if (mode === "history") {
    return body.partition
      ? file("It keeps every version, and is stored by date.")
      : { choice: "versions" };
  }
  if (mode === "merge") return { choice: "key" };
  if (!inc) return { choice: "rebuild" };
  if (typeof inc.lookback === "number" || isWhole(type)) {
    return file(`It rewrites recent rows by ${inc.by}, a whole number, not by days.`);
  }
  return { choice: "recent" };
}

/** What moving to an option writes, keeping what still applies. */
function moveTo(
  choice: UpdateChoice,
  body: ModelBody,
  memory: Partial<ModelBody>,
  firstTime: string | undefined,
  firstKey: string | undefined,
): ModelChange {
  const key =
    (body.mergeKey?.length ? body.mergeKey : memory.mergeKey) ??
    (firstKey ? [firstKey] : undefined);
  const inc = body.incremental ?? memory.incremental;
  const none = {
    mergeKey: undefined,
    history: undefined,
    incremental: undefined,
    partition: undefined,
    keep: undefined,
  };
  if (choice === "rebuild") return { ...none, writeMode: "replace" };
  if (choice === "append") return { ...none, writeMode: "append" };
  if (choice === "recent") {
    const by = inc?.by ?? firstTime;
    return {
      ...none,
      writeMode: "replace",
      ...(by
        ? {
            incremental: { by, ...(inc?.lookback !== undefined ? { lookback: inc.lookback } : {}) },
          }
        : {}),
      ...(by && (body.partition ?? memory.partition)
        ? { partition: body.partition ?? memory.partition }
        : {}),
      ...(by && (body.keep ?? memory.keep) ? { keep: body.keep ?? memory.keep } : {}),
    };
  }
  if (choice === "key") {
    return {
      ...none,
      writeMode: "merge",
      ...(key ? { mergeKey: key } : {}),
      ...(body.incremental ? { incremental: body.incremental } : {}),
      ...(body.incremental && body.partition ? { partition: body.partition } : {}),
      ...(body.incremental && body.keep ? { keep: body.keep } : {}),
    };
  }
  return {
    ...none,
    writeMode: "history",
    ...(key ? { mergeKey: key } : {}),
    ...((body.history ?? memory.history) ? { history: body.history ?? memory.history } : {}),
    ...(body.incremental ? { incremental: body.incremental } : {}),
  };
}

/** What a move took out, in words: "its key day + clinic, and storing by month". */
function droppedWords(before: ModelBody, after: ModelChange): string[] {
  const out: string[] = [];
  const gone = <K extends keyof ModelBody>(key: K) =>
    before[key] !== undefined &&
    after[key] === undefined &&
    !(Array.isArray(before[key]) && (before[key] as unknown[]).length === 0);
  if (gone("mergeKey")) out.push(`its key ${(before.mergeKey ?? []).join(" + ")}`);
  if (gone("incremental"))
    out.push(`reading only rows newer than its newest ${before.incremental?.by}`);
  if (gone("partition")) out.push(`storing by ${before.partition}`);
  if (gone("keep")) out.push(`deleting what is older than ${before.keep}`);
  if (gone("history")) out.push("how it keeps versions");
  return out;
}

// ----- What the next run reads -----

/** The rows its next run reads, from the draft's values and what its last run kept. */
export type NextWindow =
  | { kind: "all" }
  | { kind: "loading" }
  | { kind: "first"; by: string }
  | { kind: "other"; by: string; was: string }
  | {
      kind: "from";
      by: string;
      newest: Date;
      /** Its lookback before the newest. */
      from: Date;
      /** The start of the partition that holds `from`, or `from`. */
      start: Date;
      lookback: string;
      grain?: PartitionGrain | undefined;
    }
  | { kind: "count"; by: string; newest: string; lookback: string };

/** A watermark as Postgres writes it, as a time: `2026-12-08`, `2026-12-08 10:00:00+00`. */
function watermarkTime(value: string): Date | undefined {
  const iso = /^\d{4}-\d{2}-\d{2}$/.test(value)
    ? `${value}T00:00:00Z`
    : value.replace(" ", "T").replace(/([+-]\d{2})$/, "$1:00");
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? undefined : at;
}

/** The first day of the partition that holds a day, in UTC (a week starts on Monday). */
function partitionStart(at: Date, grain: PartitionGrain): Date {
  const day = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()));
  if (grain === "month") return new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), 1));
  if (grain === "week") return new Date(day.getTime() - ((day.getUTCDay() + 6) % 7) * 86_400_000);
  return day;
}

export function nextWindow(
  body: ModelBody,
  kept: { by: string; watermark: string | null } | null | undefined,
  deployed: boolean,
): NextWindow {
  const mode = body.writeMode ?? "replace";
  const inc = body.incremental?.by && mode !== "append" ? body.incremental : undefined;
  if (!inc) return { kind: "all" };
  if (deployed && kept === undefined) return { kind: "loading" };
  if (!kept?.watermark) return { kind: "first", by: inc.by };
  if (kept.by !== inc.by) return { kind: "other", by: inc.by, was: kept.by };
  const lookback = lookbackWords(inc.lookback);
  if (typeof inc.lookback === "number" || /^-?\d+(\.\d+)?$/.test(kept.watermark)) {
    return { kind: "count", by: inc.by, newest: kept.watermark, lookback };
  }
  const newest = watermarkTime(kept.watermark);
  const ms = lookbackMs(inc.lookback);
  if (!newest || ms === undefined) return { kind: "first", by: inc.by };
  const from = new Date(newest.getTime() - ms);
  const grain = body.partition;
  return {
    kind: "from",
    by: inc.by,
    newest,
    from,
    start: grain ? partitionStart(from, grain) : from,
    lookback,
    grain,
  };
}

/** The rail's quiet line under the sentence: what each run reads, or the strip of days. */
export function NextReadsLine({
  body,
  window,
  copies,
  code,
}: {
  body: ModelBody;
  window: NextWindow;
  copies: boolean;
  code: boolean;
}): ReactNode {
  const mode = body.writeMode ?? "replace";
  if (window.kind === "all") {
    if (code) return null;
    if (copies) return "Copies the whole source table each run.";
    return `Reads every row of its inputs each run.${mode === "append" ? "" : " Not stored by date."}`;
  }
  if (window.kind === "loading") return null;
  if (window.kind === "first") return "The first run reads every row.";
  if (window.kind === "other") {
    return (
      <>
        No run has read by <Code>{window.by}</Code> yet: the next run reads every row.
      </>
    );
  }
  if (window.kind === "count") {
    return (
      <>
        Its next run reads rows from {window.lookback} below the newest <Code>{window.by}</Code>,{" "}
        {window.newest}.
      </>
    );
  }
  const now = new Date();
  const rewrites = mode === "replace";
  const thisMonth =
    window.start.getUTCFullYear() === now.getUTCFullYear() &&
    window.start.getUTCMonth() === now.getUTCMonth();
  if (thisMonth && window.start <= now) {
    return <DayStrip from={window.start} now={now} word={rewrites ? "rewritten" : "read"} />;
  }
  return `Its next run ${rewrites ? "rewrites" : "reads"} rows from ${dayWords(window.start, now)} on, in UTC.`;
}

/** The popover's live line: "The next run rewrites Dec 6 to now: 2 days before the newest day…" */
function LiveLine({
  body,
  window,
  copies,
}: {
  body: ModelBody;
  window: NextWindow;
  copies: boolean;
}) {
  const mode = body.writeMode ?? "replace";
  const now = new Date();
  if (window.kind === "all") {
    return (
      <p className="m-0">
        {copies
          ? "The next run copies the whole source table."
          : mode === "append"
            ? "The next run adds every row its SELECT gives. The rows it has stay."
            : mode === "replace"
              ? "The next run reads every row of its inputs and replaces every row of its table."
              : "The next run reads every row of its inputs."}
      </p>
    );
  }
  if (window.kind === "loading") return <p className="m-0 text-ink-muted">Reading its last run…</p>;
  if (window.kind === "first") return <p className="m-0">The first run reads every row.</p>;
  if (window.kind === "other") {
    return (
      <p className="m-0">
        No run has read by <Code>{window.by}</Code> yet: the next run reads every row.
      </p>
    );
  }
  if (window.kind === "count") {
    return (
      <p className="m-0">
        The next run reads rows from {window.lookback} below the newest <Code>{window.by}</Code> it
        has, {window.newest}.
      </p>
    );
  }
  const verb = copies ? "copies the rows changed" : mode === "replace" ? "rewrites" : "reads";
  const span = copies
    ? `from ${dayWords(window.start, now)} on`
    : `${dayWords(window.start, now)} to now`;
  const newest = dayWords(window.newest, now);
  const before = `${window.lookback} before the newest ${window.by} it has, ${newest}`;
  const thisMonth =
    window.start.getUTCFullYear() === now.getUTCFullYear() &&
    window.start.getUTCMonth() === now.getUTCMonth();
  return (
    <>
      <p className="m-0">
        The next run {verb} <strong className="font-semibold">{span}</strong>:{" "}
        {window.grain && window.start.getTime() !== window.from.getTime()
          ? `the whole ${window.grain} that holds ${dayWords(window.from, now)}, ${before}.`
          : `${before}.`}
        {mode === "replace" && !copies
          ? ` Older ${window.grain ? `${window.grain}s` : "rows"} stay.`
          : ""}
      </p>
      {thisMonth && window.start <= now ? (
        <DayStrip from={window.start} now={now} word={verb === "rewrites" ? "rewritten" : "read"} />
      ) : null}
    </>
  );
}

// ----- The details of each option -----

/** A column as a picker offers it: its name and type, or grayed with why. */
function columnOptions(
  columns: readonly KnownColumn[],
  fits: (type: string | undefined) => boolean,
  why: string,
  current: string | undefined,
) {
  const listed = columns.map((one) => {
    const ok = unknownType(one.type) || fits(one.type);
    return {
      value: one.name,
      label: `${one.name}${one.type && one.type !== "unknown" ? ` · ${one.type}` : ""}${ok ? "" : `, ${why}`}`,
      disabled: !ok,
    };
  });
  // A column the file names that the SELECT does not give is kept, so the field says what is saved.
  return current && !columns.some((one) => one.name === current)
    ? [{ value: current, label: current }, ...listed]
    : listed;
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <span className="text-meta text-ink-muted">{label}</span>
      {children}
    </div>
  );
}

/** By and Look back: the column it reads by, and how far back from its newest value. */
function ReadsBy({
  reads,
  columns,
  typeOf,
  readOnly,
  wholeNumbers,
  set,
  version,
}: {
  reads: { by: string; lookback?: string | number };
  columns: KnownColumn[] | undefined;
  typeOf: (name: string) => string | undefined;
  readOnly: boolean;
  /** A merge or a history may read by a whole number too (decision 0019 §1). */
  wholeNumbers: boolean;
  set: (next: { by: string; lookback?: string | number }, label: string, key?: string) => void;
  version: number;
}) {
  const type = typeOf(reads.by);
  const counts = typeof reads.lookback === "number" || isWhole(type);
  const parts = typeof reads.lookback === "string" ? LOOKBACK.exec(reads.lookback) : null;
  const amount = parts ? Number(parts[1]) : reads.lookback === undefined ? 1 : 0;
  const unit = parts ? (parts[2] as string) : "day";
  const units = unitsFor(type);
  const lookbackOf = (n: number, u: string) => `${n} ${u}${n === 1 ? "" : "s"}`;
  return (
    <div className="flex min-w-0 flex-wrap items-end gap-3">
      <div className="min-w-0 flex-[1_1_8rem]">
        {columns ? (
          <SelectField
            name="incrementalBy"
            label="By"
            value={reads.by}
            options={columnOptions(
              columns,
              wholeNumbers ? (t) => isTime(t) || isWhole(t) : isTime,
              wholeNumbers ? "needs a date, a time or a whole number" : "needs a date",
              reads.by,
            )}
            disabled={readOnly}
            onChange={(by) =>
              set(
                { by, ...(reads.lookback !== undefined ? { lookback: reads.lookback } : {}) },
                "the change to the column it reads by",
              )
            }
          />
        ) : (
          <Row label="By">
            <span className="text-body-sm">
              {reads.by ? <Code>{reads.by}</Code> : null}{" "}
              <span className="text-ink-muted">Preview to pick from the columns.</span>
            </span>
          </Row>
        )}
      </div>
      {counts ? (
        <div className="min-w-0 flex-[1_1_6rem]">
          <NumberField
            key={`lookback-${version}`}
            name="lookback"
            label="Look back"
            value={typeof reads.lookback === "number" ? reads.lookback : undefined}
            min={0}
            required
            disabled={readOnly}
            onChange={(next) =>
              set(
                {
                  by: reads.by,
                  ...(next === undefined ? {} : { lookback: Math.max(0, Math.round(next)) }),
                },
                "the change to how far it looks back",
                "lookback",
              )
            }
          />
        </div>
      ) : (
        <div className="flex min-w-0 shrink-0 flex-col gap-1">
          <span aria-hidden="true" className="text-body-sm font-medium text-ink">
            Look back
          </span>
          <div className="flex items-end gap-1.5">
            <div className="w-16 shrink-0">
              <NumberField
                key={`lookback-${version}`}
                name="lookback"
                label="Look back"
                labelHidden
                value={amount}
                min={0}
                max={999999}
                disabled={readOnly}
                onChange={(next) =>
                  set(
                    {
                      by: reads.by,
                      lookback: lookbackOf(
                        Math.min(999999, Math.max(0, Math.round(next ?? 0))),
                        units.includes(unit) ? unit : "day",
                      ),
                    },
                    "the change to how far it looks back",
                    "lookback",
                  )
                }
              />
            </div>
            <div className="w-28 shrink-0">
              <SelectField
                name="lookback-unit"
                label="Look back, in"
                labelHidden
                value={units.includes(unit) ? unit : "day"}
                options={units.map((one) => ({ value: one, label: `${one}s` }))}
                disabled={readOnly}
                onChange={(next) =>
                  set(
                    { by: reads.by, lookback: lookbackOf(amount, next) },
                    "the change to how far it looks back",
                  )
                }
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

const GRAINS: { value: "" | PartitionGrain; label: string }[] = [
  { value: "", label: "Nothing" },
  { value: "day", label: "Day" },
  { value: "week", label: "Week" },
  { value: "month", label: "Month" },
];
const KEEP_FIRST: Record<PartitionGrain, number> = { day: 90, week: 104, month: 24 };

/** Store by, and what it keeps: `partition` and `keep` (decision 0021; no Year, decision 4). */
function StoreBy({
  body,
  held,
  readOnly,
  change,
  version,
}: {
  body: ModelBody;
  /** Why it cannot be stored by date now, said beside it (F12). */
  held: string | undefined;
  readOnly: boolean;
  change: (next: ModelChange, label: string, key?: string) => void;
  version: number;
}) {
  const grain = body.partition;
  const amount = body.keep ? Number(KEEP.exec(body.keep)?.[1] ?? 0) : 0;
  const keepOf = (n: number, g: PartitionGrain) => `${n} ${g}${n === 1 ? "" : "s"}`;
  return (
    <div className="flex min-w-0 flex-col gap-2" data-store-by="">
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        <span className="text-meta text-ink-muted">Store by</span>
        <SegmentedControl
          label="Store by"
          size="small"
          value={grain ?? ""}
          options={GRAINS.map((one) => ({
            ...one,
            disabled: readOnly || (held !== undefined && one.value !== (grain ?? "")),
          }))}
          onChange={(next) =>
            next
              ? change(
                  {
                    partition: next,
                    ...(body.keep ? { keep: keepOf(amount || KEEP_FIRST[next], next) } : {}),
                  },
                  "the change to how it is stored",
                )
              : change({ partition: undefined, keep: undefined }, "storing it by nothing")
          }
        />
      </div>
      <span className="text-meta text-ink-muted">
        {held ??
          (grain
            ? `Partitions are ${grain}s in UTC${grain === "week" ? ", Monday to Sunday" : ""}.`
            : "")}
      </span>
      {grain ? (
        <div className="flex min-w-0 flex-wrap items-center gap-2 text-body-sm">
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              name="keep"
              className="size-4 accent-(--vx-action) disabled:opacity-60"
              checked={body.keep !== undefined}
              disabled={readOnly}
              onChange={(event) =>
                change(
                  {
                    keep: event.currentTarget.checked
                      ? keepOf(KEEP_FIRST[grain], grain)
                      : undefined,
                  },
                  event.currentTarget.checked ? "deleting old rows" : "keeping every row",
                )
              }
            />
            Delete {grain}s older than
          </label>
          {body.keep !== undefined ? (
            <>
              <div className="w-20">
                <NumberField
                  key={`keep-${version}`}
                  name="keep-amount"
                  label={`Delete ${grain}s older than`}
                  labelHidden
                  value={amount || undefined}
                  min={1}
                  max={9999}
                  required
                  disabled={readOnly}
                  onChange={(next) =>
                    change(
                      { keep: keepOf(Math.min(9999, Math.max(1, Math.round(next ?? 1))), grain) },
                      "the change to what it keeps",
                      "keep",
                    )
                  }
                />
              </div>
              <span>{grain}s</span>
            </>
          ) : (
            <span className="text-ink-muted">off</span>
          )}
        </div>
      ) : null}
    </div>
  );
}

/** The key, picked from the SELECT's columns as chips (F5); a key's column has a key icon. */
function KeyChips({
  body,
  deployed,
  columns,
  readOnly,
  change,
}: {
  body: ModelBody;
  deployed: ModelBody | undefined;
  columns: KnownColumn[] | undefined;
  readOnly: boolean;
  change: (next: ModelChangeFrom, label: string) => void;
}) {
  const key = body.mergeKey ?? [];
  const names = [
    ...(columns ?? []).map((one) => one.name),
    ...key.filter((one) => !(columns ?? []).some((c) => c.name === one)),
  ];
  const fits = (name: string) => {
    const type = columns?.find((one) => one.name === name)?.type;
    return type !== "json" && type !== "list" && type !== "file";
  };
  const keyChanged =
    deployed?.writeMode === body.writeMode &&
    JSON.stringify(deployed?.mergeKey ?? []) !== JSON.stringify(key) &&
    (deployed?.mergeKey?.length ?? 0) > 0;
  return (
    <fieldset className="m-0 flex min-w-0 flex-col gap-1 border-0 p-0" data-key-chips="">
      <legend className="mb-1 text-meta text-ink-muted">Key</legend>
      <span className="flex min-w-0 flex-wrap gap-1.5">
        {names.map((name) => {
          const on = key.includes(name);
          const ok = fits(name);
          return (
            <button
              key={name}
              type="button"
              aria-pressed={on}
              disabled={readOnly || (!on && (!ok || key.length >= 5))}
              title={ok ? undefined : "A list or a JSON value can't be a key"}
              onClick={() =>
                // From the key as it is now: a chip clicked before the screen draws again counts (#713).
                change((now) => {
                  const was = now.mergeKey ?? [];
                  return {
                    mergeKey: was.includes(name)
                      ? was.filter((one) => one !== name)
                      : was.length >= 5
                        ? was
                        : [...was, name],
                  };
                }, "the change to the key")
              }
              className={`inline-flex items-center gap-1 rounded-inner border px-1.5 py-0.5 font-mono text-code-sm disabled:cursor-default disabled:opacity-50 ${
                on
                  ? "border-action bg-action-soft text-action"
                  : "border-line-control bg-sunken text-ink hover:border-line-button"
              }`}
            >
              {/* Every chip has the icon, faint until picked: picking one doesn't widen it and move
                  the chips after it, so a second quick click lands where it was aimed (#713). */}
              <KeyRound
                aria-hidden="true"
                size={14}
                className={on ? undefined : "text-ink-subtle"}
              />
              {name}
            </button>
          );
        })}
      </span>
      {columns === undefined ? (
        <span className="text-meta text-ink-muted">Preview to pick from the columns.</span>
      ) : key.length === 0 ? (
        <span className="text-meta text-danger">Pick the columns that say which row a row is.</span>
      ) : keyChanged ? (
        <span className="text-meta text-ink-muted">
          The rows it holds are kept. A key they repeat is refused at deploy, which names the
          values.
        </span>
      ) : null}
    </fieldset>
  );
}

/** Each run reads: every row, or only rows newer than a column (a merge's or a history's). */
function EachRunReads({
  body,
  columns,
  typeOf,
  readOnly,
  change,
  version,
}: {
  body: ModelBody;
  columns: KnownColumn[] | undefined;
  typeOf: (name: string) => string | undefined;
  readOnly: boolean;
  change: (next: ModelChange, label: string, key?: string) => void;
  version: number;
}) {
  const inc = body.incremental?.by ? body.incremental : undefined;
  const first = (
    columns?.find((one) => isTime(one.type) || isWhole(one.type)) ??
    columns?.find((one) => unknownType(one.type))
  )?.name;
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        <span className="text-meta text-ink-muted">Each run reads</span>
        <SegmentedControl
          label="Each run reads"
          size="small"
          value={inc ? "new" : "all"}
          options={[
            { value: "all", label: "Every row", disabled: readOnly },
            {
              value: "new",
              label: "Only rows newer than…",
              disabled: readOnly || (!inc && !first),
            },
          ]}
          onChange={(next) =>
            next === "new" && first
              ? change({ incremental: { by: first } }, "reading only new rows")
              : change(
                  { incremental: undefined, partition: undefined, keep: undefined },
                  "reading every row",
                )
          }
        />
      </div>
      {!inc && !first ? (
        <span className="text-meta text-ink-muted">
          {columns
            ? "Its SELECT gives no date, time or whole-number column."
            : "Preview to pick from the columns."}
        </span>
      ) : null}
      {inc ? (
        <ReadsBy
          reads={inc}
          columns={columns}
          typeOf={typeOf}
          readOnly={readOnly}
          wholeNumbers
          version={version}
          set={(next, label, key) => change({ incremental: next }, label, key)}
        />
      ) : null}
    </div>
  );
}

/** A history's own settings (decision 0020): what opens a version, what dates it, a key gone. */
function VersionFields({
  body,
  columns,
  readOnly,
  change,
}: {
  body: ModelBody;
  columns: KnownColumn[] | undefined;
  readOnly: boolean;
  change: (next: ModelChange, label: string) => void;
}) {
  const history = body.history ?? {};
  const names = (columns ?? []).map((one) => one.name);
  const without = <K extends keyof typeof history>(key: K) => {
    const { [key]: _gone, ...rest } = history;
    return rest;
  };
  const key = body.mergeKey ?? [];
  const track = [...names, ...(history.track ?? []).filter((one) => !names.includes(one))]
    .filter((one) => !key.includes(one) && one !== body.incremental?.by && one !== history.at)
    .map((one) => ({ value: one, label: one }));
  const at = (columns ?? [])
    .filter((one) => unknownType(one.type) || isTime(one.type))
    .map((one) => ({ value: one.name, label: one.name }));
  if (history.at && !at.some((one) => one.value === history.at))
    at.unshift({ value: history.at, label: history.at });
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <MultiSelectField
        label="Opens a version when these change"
        hint="Left empty: any column but the key."
        value={history.track ?? []}
        options={track}
        disabled={readOnly}
        empty={columns ? "Nothing matches." : "Preview to pick from the columns."}
        onChange={(next) =>
          change(
            { history: next.length > 0 ? { ...history, track: next } : without("track") },
            "the change to what opens a version",
          )
        }
      />
      <div className="flex min-w-0 flex-wrap gap-3">
        <div className="min-w-0 flex-[1_1_10rem]">
          <SelectField
            name="historyAt"
            label="Dated by"
            value={history.at ?? ""}
            options={[{ value: "", label: "The time of each run" }, ...at]}
            disabled={readOnly}
            onChange={(next) =>
              change(
                { history: next ? { ...history, at: next } : without("at") },
                "the change to how versions are dated",
              )
            }
          />
        </div>
        <div className="min-w-0 flex-[1_1_10rem]">
          <SelectField
            name="historyGone"
            label="A key no longer given"
            value={history.gone ?? "close"}
            options={[
              { value: "close", label: "Close its version" },
              { value: "keep", label: "Keep it current" },
            ]}
            disabled={readOnly}
            onChange={(next) =>
              change(
                { history: next === "keep" ? { ...history, gone: "keep" } : without("gone") },
                "the change to what happens to a key no longer given",
              )
            }
          />
        </div>
      </div>
      <span className="text-meta text-ink-muted">
        Volvel adds <Code>valid_from</Code>, <Code>valid_to</Code> and <Code>is_current</Code> to
        every row.
      </span>
    </div>
  );
}

/** The file's keys, as it has them, for a combination none of the options says. */
function fileLines(body: ModelBody): string[] {
  const lines = [`writeMode: ${body.writeMode ?? "replace"}`];
  if (body.mergeKey?.length) lines.push(`mergeKey: [${body.mergeKey.join(", ")}]`);
  if (body.incremental) {
    lines.push(
      `incremental: { by: ${body.incremental.by}${body.incremental.lookback !== undefined ? `, lookback: ${body.incremental.lookback}` : ""} }`,
    );
  }
  if (body.partition) lines.push(`partition: ${body.partition}`);
  if (body.keep) lines.push(`keep: ${body.keep}`);
  return lines;
}

// ----- The editor -----

/** The popover's body: the live line, the five options, the details of the one picked. */
export function HowItUpdatesEditor({
  settings,
  window,
  bar,
  memory,
}: {
  settings: SettingsProps;
  window: NextWindow;
  /** Why it is read only, and Take over… (F11): the editor's own bar. */
  bar?: ReactNode;
  /**
   * What an option took out, kept while the editor is open again and again, so picking the
   * option back puts it back.
   */
  memory: { current: Partial<ModelBody> };
}) {
  const { body, deployed, change, readOnly, columns, problems, version } = settings;
  const code = settings.code !== undefined;
  const extract = settings.extract !== undefined;
  const typeOf = (name: string) => columns?.find((one) => one.name === name)?.type;
  const { choice, inFile } = choiceOf(body, typeOf);
  const dropped = useRef<string[]>([]);
  // A date or a time first; a column whose type no preview has said yet may be one.
  const firstTime = (
    columns?.find((one) => isTime(one.type)) ?? columns?.find((one) => unknownType(one.type))
  )?.name;
  const firstKey = columns?.find((one) => one.type !== "json" && one.type !== "list")?.name;
  const of = (...keys: string[]) =>
    problems.filter((problem) =>
      keys.some((key) => (problem.field ?? "").startsWith(`/body/${key}`)),
    );
  const fieldProblems = of("writeMode", "mergeKey", "history", "incremental", "partition", "keep");
  const pick = (next: UpdateChoice) => {
    if (next === choice) return;
    // What it had is remembered, so moving back puts it back.
    memory.current = {
      ...memory.current,
      ...(body.mergeKey?.length ? { mergeKey: body.mergeKey } : {}),
      ...(body.incremental ? { incremental: body.incremental } : {}),
      ...(body.partition ? { partition: body.partition } : {}),
      ...(body.keep ? { keep: body.keep } : {}),
      ...(body.history ? { history: body.history } : {}),
    };
    const after = moveTo(next, body, memory.current, firstTime, firstKey);
    dropped.current = droppedWords(body, after);
    const title = UPDATE_CHOICES.find((one) => one.value === next)?.title ?? next;
    change(after, `the change to ${title.toLowerCase()}`);
  };
  // Why an option cannot be picked, said under it (F12).
  const heldWhy = (value: UpdateChoice): string | undefined => {
    if (value !== "recent") return undefined;
    if (code) return "A code model reads what its code asks for, not recent days.";
    if (body.incremental?.by || memory.current.incremental?.by) return undefined;
    if (columns === undefined) return "Preview to pick its day column.";
    if (!firstTime) return "Its SELECT gives no date or time column.";
    return undefined;
  };
  const details = (value: UpdateChoice): ReactNode => {
    if (value === "recent" && body.incremental) {
      return (
        <>
          <ReadsBy
            reads={body.incremental}
            columns={columns}
            typeOf={typeOf}
            readOnly={readOnly}
            wholeNumbers={false}
            version={version}
            set={(next, label, key) => change({ incremental: next }, label, key)}
          />
          <span className="text-meta text-ink-muted">
            {extract
              ? sourceDeletesSentence("replace", body.incremental)
              : "Only date and time columns are offered. Rows with no day are read only by a full rebuild."}
          </span>
          {extract ? null : (
            <StoreBy
              body={body}
              held={undefined}
              readOnly={readOnly}
              change={change}
              version={version}
            />
          )}
        </>
      );
    }
    if (value === "key" || value === "versions") {
      const inc = body.incremental?.by ? body.incremental : undefined;
      const type = inc ? typeOf(inc.by) : undefined;
      return (
        <>
          <KeyChips
            body={body}
            deployed={deployed}
            columns={columns}
            readOnly={readOnly}
            change={change}
          />
          {code ? null : (
            <EachRunReads
              body={body}
              columns={columns}
              typeOf={typeOf}
              readOnly={readOnly}
              change={change}
              version={version}
            />
          )}
          {value === "key" && !code && !extract ? (
            <StoreBy
              body={body}
              held={
                !inc
                  ? "Pick Rewrite recent days or a By column first."
                  : !unknownType(type) && !isTime(type)
                    ? `Stored by date needs a date or time column; ${inc.by} is a ${type}.`
                    : undefined
              }
              readOnly={readOnly}
              change={change}
              version={version}
            />
          ) : null}
          {value === "versions" ? (
            <VersionFields body={body} columns={columns} readOnly={readOnly} change={change} />
          ) : null}
          {extract ? (
            <span className="text-meta text-ink-muted">
              {sourceDeletesSentence(body.writeMode ?? "replace", inc)}
            </span>
          ) : null}
        </>
      );
    }
    if (value === "append" && extract) {
      return (
        <span className="text-meta text-ink-muted">
          {sourceDeletesSentence("append", undefined)}
        </span>
      );
    }
    return null;
  };
  return (
    <div className="flex min-w-0 flex-col gap-3" data-how-it-updates="">
      {readOnly && bar ? <div className="[&>*]:rounded-control">{bar}</div> : null}
      <div
        className="flex min-w-0 flex-col gap-2 rounded-control bg-sunken px-3 py-2 text-body-sm"
        data-live-line=""
        aria-live="polite"
      >
        <LiveLine body={body} window={window} copies={extract} />
      </div>
      {inFile ? (
        <div
          className="flex min-w-0 flex-col gap-1 rounded-control border border-line px-3 py-2 text-body-sm"
          data-set-in-file=""
        >
          <span className="font-medium">Set in the file</span>
          <span className="text-ink-muted">
            {inFile} None of the options below says this
            {readOnly ? "." : "; picking one replaces it."}
          </span>
          <pre className="m-0 overflow-x-auto font-mono text-code-sm">
            {fileLines(body).join("\n")}
          </pre>
        </div>
      ) : null}
      {fieldProblems.map((problem) => (
        <p
          key={`${problem.field}:${problem.message}`}
          role="alert"
          className="m-0 text-body-sm text-danger"
        >
          {problem.sentence ?? problem.message}
        </p>
      ))}
      <fieldset className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0" disabled={readOnly}>
        <legend className="sr-only">How each run updates its table</legend>
        {UPDATE_CHOICES.map((option) => {
          const on = option.value === choice;
          const held = heldWhy(option.value);
          return (
            <div
              key={option.value}
              data-update-choice={option.value}
              data-selected={on ? "" : undefined}
              className={`flex min-w-0 flex-col gap-3 rounded-control border px-3 py-3 ${
                on ? "border-action bg-action-soft/40" : "border-line"
              }`}
            >
              <label
                className={`flex items-start gap-3 ${held || readOnly ? "cursor-default" : "cursor-pointer"} ${held ? "opacity-60" : ""}`}
              >
                <input
                  type="radio"
                  name="update-choice"
                  value={option.value}
                  checked={on}
                  disabled={readOnly || held !== undefined}
                  onChange={() => pick(option.value)}
                  className="mt-0.5 size-4 shrink-0 accent-(--vx-action)"
                />
                <span className="flex min-w-0 flex-col">
                  <span className="text-body-sm font-medium text-ink">{option.title}</span>
                  <span className="text-meta text-ink-muted">{held ?? option.line}</span>
                </span>
              </label>
              {on ? (
                <div className="flex min-w-0 flex-col gap-3 ps-7 empty:hidden">
                  {details(option.value)}
                </div>
              ) : null}
            </div>
          );
        })}
      </fieldset>
      {dropped.current.length > 0 && !readOnly ? (
        <p className="m-0 text-meta text-ink-muted" data-dropped="">
          Took out {dropped.current.join(", ")}. Picking the option again puts it back.
        </p>
      ) : null}
    </div>
  );
}

/** "Takes effect on the next run…", the keys it writes, and Done: the popover's footer. */
function Footer({
  settings,
  onClose,
  saveFailure,
}: {
  settings: SettingsProps;
  onClose: () => void;
  saveFailure?: string | undefined;
}) {
  const kind = { code: settings.code !== undefined, extract: settings.extract !== undefined };
  return (
    <span className="flex min-w-0 flex-1 items-end justify-between gap-3">
      <span className="flex min-w-0 flex-col gap-0.5 text-meta text-ink-muted">
        {saveFailure ? (
          <span role="alert" className="text-danger">
            Not saved: {saveFailure}
          </span>
        ) : null}
        <span>Takes effect on the next run. Old rows aren't rewritten; Backfill does that.</span>
        <WritesKeys keys={PART_KEYS.updates(kind)} />
      </span>
      <Button variant="primary" size="small" onClick={onClose}>
        Done
      </Button>
    </span>
  );
}

/**
 * The popover beside the rail's How it updates (board 06). Below the width the rail is a column
 * at, and on a phone, it is a sheet; on a phone the sheet is the screen.
 */
export function HowItUpdatesPopover({
  open,
  onClose,
  anchor,
  returnFocus,
  beside,
  settings,
  window,
  bar,
  saveFailure,
}: {
  open: boolean;
  onClose: () => void;
  anchor: RefObject<Element | null>;
  returnFocus: RefObject<HTMLElement | null>;
  /** The rail is a column beside the SQL: the popover opens beside it. */
  beside: boolean;
  settings: SettingsProps;
  window: NextWindow;
  bar?: ReactNode;
  saveFailure?: string | undefined;
}) {
  const title = "How each run updates its table";
  const memory = useRef<Partial<ModelBody>>({});
  const body = open ? (
    <HowItUpdatesEditor settings={settings} window={window} bar={bar} memory={memory} />
  ) : null;
  const footer = <Footer settings={settings} onClose={onClose} saveFailure={saveFailure} />;
  if (beside) {
    return (
      <PanelPopover
        open={open}
        onClose={onClose}
        anchor={anchor}
        returnFocus={returnFocus}
        title={title}
        footer={footer}
      >
        {body}
      </PanelPopover>
    );
  }
  return (
    <SideSheet
      open={open}
      onClose={onClose}
      title={title}
      returnFocus={() => returnFocus.current}
      footer={footer}
    >
      {body}
    </SideSheet>
  );
}
