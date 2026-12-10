/**
 * The model editor's drawer (#403): every setting of a model that is not its SQL, each where the
 * file has it, so that what the drawer shows is what the file says (parity): what it reads and
 * what reads it, how it writes, what starts it, how fresh it must be, its tests, its columns and
 * who sees its rows.
 */
import {
  Button,
  CheckboxField,
  MultiSelectField,
  NumberField,
  SelectField,
  TextAreaField,
  TextField,
} from "@volvel/ui";
import { Plus, X } from "lucide-react";
import { lazy, type ReactNode, Suspense, useState } from "react";
import { useLoad } from "../api.ts";
import type { Marker } from "../editor/CodeEditor.tsx";
import { PermissionTo, useMay } from "../kit/Can.tsx";
import { Loading } from "../kit/LoadState.tsx";
import { SectionLabel, useWide, WIDE } from "../kit/layout.tsx";
import { objectHref } from "../kit/objects.tsx";
import {
  ImpactPreview,
  type ImpactReader,
  type IncrementalReads,
  lookbackWords,
  ModelStatusPill,
  modelStatusOf,
  rebuiltFromScratch,
  sourceDeletesSentence,
  type WriteCounts,
  type WriteMode,
  WriteModeSentence,
  writeModeSentence,
} from "../kit/pipelines.tsx";
import type { Reference } from "../kit/references.tsx";
import { when } from "../ListScreen.tsx";
import { Link, navigate } from "../router.tsx";
import { type Policy, RowRulesEditor } from "../screens/RowRules.tsx";
import { WhenFields } from "../screens/ScheduleForm.tsx";
import { useStreamConnected } from "../stream.ts";
import { factsOf, type ModelStatusList } from "./graph.ts";
import {
  type ModelBody,
  type ModelChange,
  type ModelInputRead,
  type ModelIssue,
  type ModelTest,
  type ModelTrigger,
  PLATFORM_COLUMNS,
  settingOf,
  testText,
} from "./model.ts";
import { folderOf, pipelineHref } from "./pipelineRows.ts";

/** A part of the model's settings, as the rail opens them (#679). */
export type SettingsPart =
  | "status"
  | "lineage"
  | "updates"
  | "runs"
  | "tests"
  | "columns"
  | "access"
  | "about";

/** A column the derived table will have: its name, and its type once a preview has said it. */
export interface KnownColumn {
  name: string;
  type?: string | undefined;
}

const WRITE_MODES: { value: WriteMode; label: string }[] = [
  { value: "replace", label: "Replace all rows" },
  { value: "append", label: "Add rows" },
  { value: "merge", label: "Merge on a key" },
  { value: "history", label: "Keep each version" },
];

/** What a column's type is, as the preview or the derived table's catalog said it. */
const TIMES = new Set(["timestamp", "date"]);
/** Types a column's type may be when it is not known yet: the check says if it does not fit. */
const UNKNOWN = new Set([undefined, "unknown"]);
/**
 * The columns an incremental model may read by (decision 0019 §1): a timestamp, a date or an
 * integer. A preview says only "number" for a whole number, so a number is listed, and the check
 * refuses one with a fraction.
 */
const fitsBy = (column: KnownColumn) =>
  UNKNOWN.has(column.type) ||
  TIMES.has(column.type as string) ||
  column.type === "integer" ||
  column.type === "number";
/** The columns a history's versions may be dated by (decision 0020 §5): a timestamp or a date. */
const fitsAt = (column: KnownColumn) =>
  UNKNOWN.has(column.type) || TIMES.has(column.type as string);
/** The columns a key may be made of: not a JSON value or a list. */
const fitsKey = (column: KnownColumn) =>
  column.type !== "json" && column.type !== "list" && column.type !== "file";

/** The lookback's units, for a timestamp; a date takes days and weeks. */
const LOOKBACK_UNITS = [
  { value: "minute", label: "minutes" },
  { value: "hour", label: "hours" },
  { value: "day", label: "days" },
  { value: "week", label: "weeks" },
];
const LOOKBACK = /^(0|[1-9][0-9]{0,5}) (minute|hour|day|week)s?$/;

/** A lookback, as the YAML writes it: `2 days`, `1 hour`. */
const lookbackOf = (amount: number, unit: string) => `${amount} ${unit}${amount === 1 ? "" : "s"}`;

const TEST_KINDS: { value: ModelTest["type"]; label: string }[] = [
  { value: "not_null", label: "Never empty" },
  { value: "unique", label: "Unique" },
  { value: "accepted_values", label: "One of a list" },
  { value: "references", label: "Found in another table" },
  { value: "sql", label: "A rule in SQL" },
];

/** The models' SQL editor, loaded when a rule in SQL is shown (#629). */
const CodeEditor = lazy(() =>
  import("../editor/CodeEditor.tsx").then((module) => ({ default: module.CodeEditor })),
);

/** A new rule in SQL: a SELECT that gives no row until its condition is written. */
const NEW_RULE_SQL = "select *\nfrom this\nwhere false";

/** A name for a new rule in SQL that no other test of the model has. */
const freeRuleName = (tests: readonly ModelTest[]) => {
  const taken = new Set(tests.flatMap((one) => (one.type === "sql" ? [one.name] : [])));
  let n = 1;
  while (taken.has(`rule_${n}`)) n += 1;
  return `rule_${n}`;
};

/** Seconds as a number of the largest unit that says them whole: 3600 is 1 hour. */
const UNITS = [
  { value: "86400", label: "days" },
  { value: "3600", label: "hours" },
  { value: "60", label: "minutes" },
  { value: "1", label: "seconds" },
];
const unitOf = (seconds: number) =>
  UNITS.find((unit) => seconds % Number(unit.value) === 0 && seconds >= Number(unit.value)) ??
  UNITS[UNITS.length - 1];

/** A length of time, typed as a number and a unit, kept in seconds. */
function SecondsField({
  name,
  label,
  value,
  onChange,
  readOnly,
  hint,
  units = UNITS,
}: {
  name: string;
  label: string;
  value: number;
  onChange: (seconds: number) => void;
  readOnly: boolean;
  hint?: string | undefined;
  units?: typeof UNITS;
}) {
  const unit = unitOf(value) ?? (UNITS[3] as (typeof UNITS)[number]);
  const [chosen, setChosen] = useState(unit.value);
  const per = Number(units.some((one) => one.value === chosen) ? chosen : unit.value);
  return (
    <div className="flex min-w-0 flex-wrap items-end gap-2">
      <div className="min-w-0 flex-[1_1_6rem]">
        <NumberField
          name={name}
          label={label}
          value={value / per}
          disabled={readOnly}
          min={0}
          {...(hint ? { hint } : {})}
          onChange={(next) => onChange(Math.round((next ?? 0) * per))}
        />
      </div>
      <div className="min-w-0 flex-[1_1_6rem]">
        <SelectField
          name={`${name}-unit`}
          label={`${label}, in`}
          labelHidden
          value={String(per)}
          options={units}
          disabled={readOnly}
          onChange={(next) => {
            setChosen(next);
            onChange(Math.round((value / per) * Number(next)));
          }}
        />
      </div>
    </div>
  );
}

/** A part of the drawer: a heading, what is wrong with its settings, then the settings. */
function Part({
  label,
  problems,
  children,
}: {
  label: string;
  problems?: readonly ModelIssue[];
  children: ReactNode;
}) {
  return (
    <section aria-label={label} className="flex min-w-0 flex-col gap-2">
      <SectionLabel>{label}</SectionLabel>
      {(problems ?? []).map((problem) => (
        <p
          key={`${problem.field}:${problem.message}`}
          role="alert"
          className="m-0 text-body-sm text-danger"
        >
          {problem.sentence ?? problem.message}
        </p>
      ))}
      {children}
    </section>
  );
}

/** A table a model reads, as a chip: a link to it, or marked when it is not there. */
export function InputChip({
  input,
  link,
  onReveal,
}: {
  input: ModelInputRead;
  link: string;
  onReveal: (at: { line: number; column: number }) => void;
}) {
  const base =
    "inline-flex max-w-full items-center gap-1 rounded-inner border px-1.5 py-0.5 font-mono text-code-sm [overflow-wrap:anywhere]";
  if (input.kind === "unknown") {
    return (
      <button
        type="button"
        data-input={input.name}
        className={`${base} border-danger/40 bg-danger-soft text-danger`}
        onClick={() => onReveal({ line: input.line, column: input.column })}
        aria-label={`${input.name}: not a table of this workspace. Show it in the SQL, line ${input.line}.`}
      >
        {input.name}
        <span className="font-sans text-meta">not found</span>
      </button>
    );
  }
  return (
    <Link
      data-input={input.name}
      to={
        input.kind === "model"
          ? objectHref(link, "model", input.name)
          : `${link}/tables/${input.name}`
      }
      className={`${base} border-line bg-sunken text-ink hover:border-line-strong`}
    >
      {input.name}
      {input.kind === "model" ? (
        <span className="font-sans text-meta text-ink-muted">model</span>
      ) : null}
    </Link>
  );
}

export function ModelSettings({
  root,
  link,
  path,
  body,
  deployed,
  change,
  readOnly,
  columns,
  tables,
  inputs,
  problems,
  onReveal,
  version,
  isNew,
  drafted,
  code,
  extract,
  only,
}: {
  root: string;
  link: string;
  path: string;
  body: ModelBody;
  /** The body as it is deployed, or nothing for a model only a draft makes. */
  deployed: ModelBody | undefined;
  /** A setting changed. `label` names it for Undo; `key` joins changes typed into one field. */
  change: (next: ModelChange, label: string, key?: string) => void;
  readOnly: boolean;
  /** The columns the SELECT gives, or nothing while only the database can say (a `*`). */
  columns: KnownColumn[] | undefined;
  /** The workspace's tables and derived tables, for a test that looks a value up in one. */
  tables: string[];
  /** What the check found the SQL reads; nothing until it has answered. */
  inputs: ModelInputRead[] | undefined;
  problems: readonly ModelIssue[];
  onReveal: (at: { line: number; column: number }) => void;
  /** Changes when the body is put back (Undo, a reload): the parts that keep their own state start again. */
  version: number;
  isNew: boolean;
  /** A draft, saved or not, changes the deployed model: what the table becomes waits for its deploy. */
  drafted: boolean;
  /**
   * A code model's own settings (decision 0017; #526): what it declares it reads, in place of the
   * tables its SQL names, and what it runs on a worker with.
   */
  code?: { reads: ReactNode; runsOn: ReactNode } | undefined;
  /**
   * An extract's source table (decision 0018; #527): its one input, in place of the tables a SQL
   * model's SELECT names. Its rows are copied, so its sentence says what it copies.
   */
  extract?: { source: string; table: string } | undefined;
  /**
   * The parts to show, for one of the rail's editors (#679): what it reads and what reads it, how
   * it updates, when it runs, its tests, its columns, who sees its rows. Left out, every part.
   */
  only?: readonly SettingsPart[] | undefined;
}) {
  const show = (part: SettingsPart) => !only || only.includes(part);
  const of = (...settings: string[]) =>
    problems.filter((problem) => settings.includes(settingOf(problem)));
  // What a list of the columns says while they are not known: a code model's come from its output.
  const noColumns = code
    ? "Save the code to read its output's columns."
    : extract
      ? "Choose a table a worker has read to list its columns."
      : "Preview the SQL to list its columns.";
  const mode = body.writeMode ?? "replace";
  const names = (columns ?? []).map((column) => column.name);
  const columnOptions = (current: readonly string[] = []) => [
    ...names.map((name) => ({ value: name, label: name })),
    // A column the body names that the SELECT does not give is kept, so the field shows what is saved.
    ...current
      .filter((name) => name && !names.includes(name))
      .map((name) => ({ value: name, label: name })),
  ];
  const triggers = body.triggers ?? [];
  const schedules = triggers.filter(
    (one): one is Extract<ModelTrigger, { type: "schedule" }> => one.type === "schedule",
  );
  const onInputs = triggers.find(
    (one): one is Extract<ModelTrigger, { type: "inputs" }> => one.type === "inputs",
  );
  const setTriggers = (next: ModelTrigger[], label: string, key?: string) =>
    change({ triggers: next }, label, key);
  const tests = body.tests ?? [];
  const setTests = (next: ModelTest[], label: string, key?: string) =>
    change({ tests: next }, label, key);
  const [addedSchedule, setAddedSchedule] = useState<number>();

  // What reads the derived table now, and what the drafts make read it.
  const readers = useLoad<{ items: Reference[] }>(
    isNew ? null : `${root}/references?kind=table&name=${encodeURIComponent(path)}&drafts=true`,
  );
  const keyed = mode === "merge" || mode === "history";
  const keyChanged =
    keyed &&
    deployed?.writeMode === mode &&
    JSON.stringify(deployed.mergeKey ?? []) !== JSON.stringify(body.mergeKey ?? []);
  // How it reads only new rows: append never does (decision 0019, owner).
  const reads: IncrementalReads | undefined = body.incremental?.by ? body.incremental : undefined;
  const known = columns ?? [];
  const typeOf = (name: string) => known.find((column) => column.name === name)?.type;
  const optionsOf = (fits: (column: KnownColumn) => boolean, current: readonly string[] = []) =>
    columnOptions(current).filter((option) => {
      const column = known.find((one) => one.name === option.value);
      return !column || fits(column) || current.includes(option.value);
    });

  return (
    <div className="flex min-w-0 flex-col gap-6">
      {show("status") ? (
        <Part label="Status">
          <ModelStatusLine
            root={root}
            link={link}
            path={path}
            deployed={deployed !== undefined}
            // Its last run ran what is deployed: said in the deployed settings, not the draft's.
            mode={deployed ? (deployed.writeMode ?? "replace") : mode}
            keys={(deployed ?? body).mergeKey ?? []}
            reads={deployed ? (deployed.incremental?.by ? deployed.incremental : undefined) : reads}
            copies={extract !== undefined}
          />
        </Part>
      ) : null}

      {show("lineage") || (show("updates") && !code) ? (
        <Part
          label={show("lineage") ? "Reads" : "The rows a run reads"}
          problems={of(
            ...(show("lineage") && code ? ["reads"] : []),
            ...(show("updates") && !code ? ["incremental", "partition", "keep"] : []),
          )}
        >
          {!show("lineage") ? null : code ? (
            code.reads
          ) : extract ? (
            extract.source && extract.table ? (
              <ul aria-label="Tables it reads" className="m-0 flex list-none flex-wrap gap-1.5 p-0">
                <li className="min-w-0 max-w-full">
                  <Link
                    data-input={`${extract.source}.${extract.table}`}
                    to={`${link}/sources/${extract.source}?item=${encodeURIComponent(extract.table)}`}
                    className="inline-flex max-w-full items-center gap-1 rounded-inner border border-line bg-sunken px-1.5 py-0.5 font-mono text-code-sm text-ink [overflow-wrap:anywhere] hover:border-line-strong"
                  >
                    {extract.source}.{extract.table}
                    <span className="font-sans text-meta text-ink-muted">data source</span>
                  </Link>
                </li>
              </ul>
            ) : (
              <p className="m-0 text-body-sm text-ink-muted">
                Choose a data source and its table to copy.
              </p>
            )
          ) : inputs === undefined ? (
            <p className="m-0 text-body-sm text-ink-muted">Reading the SQL…</p>
          ) : inputs.length === 0 ? (
            <p className="m-0 text-body-sm text-ink-muted">
              Its SQL names no table yet. Name one after <code className="font-mono">from</code>,
              and the editor offers the workspace's tables.
            </p>
          ) : (
            <ul aria-label="Tables it reads" className="m-0 flex list-none flex-wrap gap-1.5 p-0">
              {inputs.map((input) => (
                <li key={input.name} className="min-w-0 max-w-full">
                  <InputChip input={input} link={link} onReveal={onReveal} />
                </li>
              ))}
            </ul>
          )}
          {/* Only a SQL model reads only new rows: a code model reads what its code asks for. */}
          {code || !show("updates") ? null : (
            <ReadsFields
              key={`reads-${version}`}
              mode={mode}
              reads={body.incremental}
              readOnly={readOnly}
              columns={columns}
              options={optionsOf(fitsBy, body.incremental?.by ? [body.incremental.by] : [])}
              typeOf={typeOf}
              change={change}
              extract={extract !== undefined}
            />
          )}
          {show("updates") && extract && sourceDeletesSentence(mode, reads) ? (
            <p className="m-0 text-body-sm text-ink-muted" data-source-deletes>
              {sourceDeletesSentence(mode, reads)}
            </p>
          ) : null}
          {/* Only a SQL model is partitioned (decision 0021): a partition is rewritten by narrowing
            its SELECT to the partition's days, and a code model or an extract has none. */}
          {code || extract || !show("updates") ? null : (
            <PartitionFields
              key={`partition-${version}`}
              mode={mode}
              reads={reads}
              partition={body.partition}
              keep={body.keep}
              readOnly={readOnly}
              typeOf={typeOf}
              change={change}
            />
          )}
        </Part>
      ) : null}

      {code && show("runs") ? (
        <Part
          label="Runs on a worker"
          problems={of("uses", "worker", "timeoutSeconds", "memoryMb", "retries")}
        >
          {code.runsOn}
        </Part>
      ) : null}

      {show("updates") ? (
        <Part label="Read by">
          <ImpactPreview
            action={drafted ? "save" : "write"}
            link={link}
            error={readers.error ? readers.error.message : undefined}
            onRetry={() => void readers.reload()}
            tables={
              isNew
                ? [
                    {
                      path,
                      builtBy: path,
                      fromScratch: rebuiltFromScratch(mode, reads).fromScratch,
                      readers: [],
                    },
                  ]
                : readers.data
                  ? [
                      {
                        path,
                        builtBy: path,
                        fromScratch: rebuiltFromScratch(mode, reads).fromScratch,
                        // A new key keeps the rows; one they repeat is refused at deploy (owner, 2026-12-04).
                        ...(keyChanged
                          ? {
                              about:
                                mode === "history"
                                  ? "Its key changes. The versions it holds are kept as they were made, and its next run keeps versions by the new key. A key the current versions repeat is refused at deploy, which names the repeated values."
                                  : "Its merge key changes. The rows it holds are kept, and its next run merges on the new key. A key those rows repeat is refused at deploy, which names the repeated values.",
                            }
                          : {}),
                        readers: readers.data.items.map(
                          (one): ImpactReader => ({
                            kind: one.by.kind,
                            path: one.by.path,
                            how: one.how,
                            ...(one.draft ? { draft: true } : {}),
                          }),
                        ),
                      },
                    ]
                  : undefined
            }
          />
        </Part>
      ) : null}

      {show("updates") ? (
        <Part label="How it writes" problems={of("writeMode", "mergeKey", "history")}>
          <SelectField
            name="writeMode"
            label="Write mode"
            value={mode}
            options={WRITE_MODES}
            disabled={readOnly}
            hint={writeModeSentence(mode, {
              key: body.mergeKey ?? [],
              reads,
              copies: extract !== undefined,
            })}
            onChange={(next) => {
              const firstKey = known.find(fitsKey)?.name ?? names[0];
              change(
                {
                  writeMode: next as WriteMode,
                  // A merge or a history needs a key: the first column is offered until one is chosen.
                  ...((next === "merge" || next === "history") &&
                  !(body.mergeKey?.length ?? 0) &&
                  firstKey
                    ? { mergeKey: [firstKey] }
                    : {}),
                },
                "the change to how it writes",
              );
            }}
          />
          {keyed ? (
            <MultiSelectField
              label="Key"
              hint={
                mode === "history"
                  ? "The columns that say which row a row is: when its other values change, its current version is closed and a new one opened."
                  : "The columns that say which row a row is: a row with the same values is changed, not added."
              }
              value={body.mergeKey ?? []}
              options={optionsOf(fitsKey, body.mergeKey)}
              disabled={readOnly}
              required
              empty={columns ? "Nothing matches." : noColumns}
              onChange={(next) => change({ mergeKey: next.slice(0, 5) }, "the change to the key")}
            />
          ) : null}
          {mode === "history" ? (
            <HistoryFields
              history={body.history ?? {}}
              readOnly={readOnly}
              columns={columns}
              track={optionsOf(() => true, body.history?.track).filter(
                (option) =>
                  !(body.mergeKey ?? []).includes(option.value) &&
                  option.value !== reads?.by &&
                  option.value !== body.history?.at,
              )}
              at={optionsOf(fitsAt, body.history?.at ? [body.history.at] : [])}
              incremental={reads !== undefined}
              noColumns={noColumns}
              change={(history, label) => change({ history }, label)}
            />
          ) : null}
        </Part>
      ) : null}

      {show("runs") ? (
        <Part label="What starts it" problems={of("triggers")}>
          <p className="m-0 text-body-sm text-ink-muted">
            A person, the CLI or the API can start it at any time. A run of it runs the models that
            read its table after it.
          </p>
          {/* A data source does not say when its tables change (decision 0018 §5): an extract has
            no "when its inputs change", unless the file says so, which the check refuses. */}
          {extract && !onInputs ? (
            <p className="m-0 text-body-sm text-ink-muted">
              A data source does not say when its tables change, so an extract runs on a schedule,
              by hand, or with its pipeline.
            </p>
          ) : (
            <CheckboxField
              name="onInputs"
              label="When a table it reads changes"
              checked={onInputs !== undefined}
              disabled={readOnly}
              hint="Once the changes have stopped for a while, or have gone on for the longest it waits."
              onChange={(on) =>
                setTriggers(
                  on
                    ? [...triggers, { type: "inputs" }]
                    : triggers.filter((one) => one.type !== "inputs"),
                  on ? "running when its inputs change" : "not running when its inputs change",
                )
              }
            />
          )}
          {onInputs ? (
            <div className="flex flex-col gap-2 ps-6">
              <SecondsField
                key={`quiet-${version}`}
                name="quietSeconds"
                label="Quiet for"
                value={onInputs.quietSeconds ?? 60}
                readOnly={readOnly}
                units={UNITS.slice(1)}
                onChange={(seconds) =>
                  setTriggers(
                    triggers.map((one) =>
                      one.type === "inputs" ? { ...one, quietSeconds: seconds } : one,
                    ),
                    "the change to how long it waits",
                    "quiet",
                  )
                }
              />
              <SecondsField
                key={`longest-${version}`}
                name="longestWaitSeconds"
                label="At most"
                value={onInputs.longestWaitSeconds ?? 600}
                readOnly={readOnly}
                units={UNITS.slice(1)}
                onChange={(seconds) =>
                  setTriggers(
                    triggers.map((one) =>
                      one.type === "inputs" ? { ...one, longestWaitSeconds: seconds } : one,
                    ),
                    "the change to how long it waits at most",
                    "longest",
                  )
                }
              />
            </div>
          ) : null}
          {schedules.map((schedule, index) => (
            <fieldset
              // biome-ignore lint/suspicious/noArrayIndexKey: a schedule has no name but its place
              key={`${index}-${version}`}
              className="m-0 flex min-w-0 flex-col gap-2 rounded-control border border-line p-3"
            >
              <legend className="px-1 text-meta text-ink-muted">Schedule {index + 1}</legend>
              <WhenFields
                root={root}
                value={schedule}
                readOnly={readOnly}
                fresh={addedSchedule === index}
                overlapDefault="skip"
                extras={false}
                change={(next) => {
                  let seen = -1;
                  setTriggers(
                    triggers.map((one) => {
                      if (one.type !== "schedule") return one;
                      seen += 1;
                      return seen === index
                        ? {
                            type: "schedule",
                            cron: next.cron ?? one.cron,
                            ...((next.timezone ?? one.timezone)
                              ? { timezone: next.timezone ?? one.timezone }
                              : {}),
                          }
                        : one;
                    }),
                    "the change to the schedule",
                    `schedule-${index}`,
                  );
                }}
              />
              {readOnly ? null : (
                <div>
                  <Button
                    size="small"
                    variant="quiet"
                    onClick={() => {
                      let seen = -1;
                      setTriggers(
                        triggers.filter((one) => one.type !== "schedule" || ++seen !== index),
                        "removing the schedule",
                      );
                    }}
                  >
                    Remove schedule {index + 1}
                  </Button>
                </div>
              )}
            </fieldset>
          ))}
          {readOnly || schedules.length >= 9 ? null : (
            <div>
              <Button
                size="small"
                onClick={() => {
                  setAddedSchedule(schedules.length);
                  setTriggers(
                    [...triggers, { type: "schedule", cron: "0 6 * * *" }],
                    "adding a schedule",
                  );
                }}
              >
                <Plus aria-hidden="true" size={14} /> Add a schedule
              </Button>
            </div>
          )}
        </Part>
      ) : null}

      {show("runs") ? (
        <Part label="Freshness" problems={of("freshness")}>
          <CheckboxField
            name="freshness"
            label="Say it is stale when it is old"
            checked={body.freshness !== undefined}
            disabled={readOnly}
            hint="Past this since its last run that succeeded, the table is stale, and an alert is sent."
            onChange={(on) =>
              change(
                on ? { freshness: { withinSeconds: 86_400 } } : { freshness: undefined },
                on ? "a freshness limit" : "removing the freshness limit",
              )
            }
          />
          {body.freshness ? (
            <div className="ps-6">
              <SecondsField
                key={`fresh-${version}`}
                name="withinSeconds"
                label="Within"
                value={body.freshness.withinSeconds}
                readOnly={readOnly}
                units={UNITS.slice(0, 3)}
                onChange={(seconds) =>
                  change(
                    { freshness: { withinSeconds: seconds } },
                    "the change to how fresh it must be",
                    "freshness",
                  )
                }
              />
            </div>
          ) : null}
        </Part>
      ) : null}

      {show("tests") ? (
        <Part label="Tests" problems={of("tests")}>
          <p className="m-0 text-body-sm text-ink-muted">
            Checked after a run writes and before its rows are kept: a test that fails keeps the
            rows there were.
          </p>
          {tests.map((test, index) => (
            <TestFields
              // biome-ignore lint/suspicious/noArrayIndexKey: a test has no name but its place
              key={`${index}-${version}`}
              index={index}
              test={test}
              path={path}
              ruleName={freeRuleName(tests)}
              problems={problems.filter((problem) =>
                (problem.field ?? "").startsWith(`/body/tests/${index}/`),
              )}
              readOnly={readOnly}
              columns={columnOptions(
                test.type === "unique" ? test.columns : test.type === "sql" ? [] : [test.column],
              )}
              tables={tables}
              onChange={(next, label, key) =>
                setTests(
                  tests.map((one, at) => (at === index ? next : one)),
                  label,
                  key,
                )
              }
              onRemove={() =>
                setTests(
                  tests.filter((_, at) => at !== index),
                  "removing the test",
                )
              }
            />
          ))}
          {readOnly || tests.length >= 50 ? null : (
            <div>
              <Button
                size="small"
                onClick={() =>
                  setTests(
                    [...tests, { type: "not_null", column: names[0] ?? "" }],
                    "adding a test",
                  )
                }
              >
                <Plus aria-hidden="true" size={14} /> Add a test
              </Button>
            </div>
          )}
        </Part>
      ) : null}

      {show("columns") ? (
        <Part label="Columns" problems={of("columns", "display", "indexes")}>
          {columns === undefined ? (
            extract ? (
              <p className="m-0 text-body-sm text-ink-muted">
                Its columns are its source table's, as a worker last read them. They are listed once
                a table is chosen.
              </p>
            ) : code ? (
              <p className="m-0 text-body-sm text-ink-muted">
                Its columns are the fields of its code's <code className="font-mono">output</code>,
                in their order. They are listed once a worker has read the output from the saved
                code.
              </p>
            ) : (
              <p className="m-0 text-body-sm text-ink-muted">
                Its columns are the SELECT's. They are listed once the SQL names them, or once it is
                previewed when it selects <code className="font-mono">*</code>.
              </p>
            )
          ) : (
            <>
              <ul aria-label="Its columns" className="m-0 flex list-none flex-col gap-2 p-0">
                {columns.map((column) => (
                  <li key={column.name} className="flex min-w-0 flex-col gap-1">
                    <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                      <code className="font-mono text-code [overflow-wrap:anywhere]">
                        {column.name}
                      </code>
                      {column.type ? (
                        <span className="text-meta text-ink-muted">{column.type}</span>
                      ) : null}
                    </span>
                    <TextField
                      name={`column-${column.name}`}
                      label={`What ${column.name} holds`}
                      labelHidden
                      required={false}
                      maxLength={500}
                      placeholder="What it holds"
                      disabled={readOnly}
                      value={body.columns?.[column.name]?.description ?? ""}
                      onChange={(text) =>
                        change(
                          {
                            columns: {
                              ...body.columns,
                              [column.name]: { ...body.columns?.[column.name], description: text },
                            },
                          },
                          `the note on ${column.name}`,
                          `note-${column.name}`,
                        )
                      }
                    />
                  </li>
                ))}
              </ul>
              <p className="m-0 text-meta text-ink-muted">
                Volvel adds {PLATFORM_COLUMNS.join(", ")} to every row.
              </p>
            </>
          )}
          <SelectField
            name="display"
            label="Shown as"
            hint="The column that stands for a row where it is shown in place of its ID."
            value={body.display ?? ""}
            disabled={readOnly}
            options={[
              { value: "", label: "Its name, else its title, else its first text column" },
              ...columnOptions(body.display ? [body.display] : []),
            ]}
            onChange={(next) =>
              change({ display: next || undefined }, "the change to how a row is shown")
            }
          />
          <MultiSelectField
            label="Index"
            hint="Columns to look rows up by quickly. One index on them all; a merge's key has its own."
            value={body.indexes?.[0] ?? []}
            options={columnOptions(body.indexes?.[0])}
            disabled={readOnly}
            empty={columns ? "Nothing matches." : noColumns}
            onChange={(next) =>
              change(
                {
                  indexes:
                    next.length > 0
                      ? [next.slice(0, 5), ...(body.indexes ?? []).slice(1)]
                      : (body.indexes ?? []).slice(1),
                },
                "the change to the index",
              )
            }
          />
          {(body.indexes?.length ?? 0) > 1 ? (
            <p className="m-0 text-meta text-ink-muted">
              And {(body.indexes?.length ?? 1) - 1} more, kept as the file has them:{" "}
              {(body.indexes ?? [])
                .slice(1)
                .map((one) => one.join(", "))
                .join("; ")}
              .
            </p>
          ) : null}
        </Part>
      ) : null}

      {show("access") ? (
        <Part label="Who sees its rows" problems={of("rules")}>
          <p className="m-0 text-body-sm text-ink-muted">
            A model reads every row of what it reads. Its table has its own rules, and its own{" "}
            <code className="font-mono">data:read</code>: rows of an input that some people may not
            see can reach its table.
          </p>
          <RowRulesEditor
            key={version}
            policy={(body.rules ?? { type: "open" }) as Policy}
            columns={(columns ?? []).map((column) => ({
              name: column.name,
              // Until a preview says, a column may be compared as text: the check says if it cannot.
              type: column.type === "number" ? "integer" : (column.type ?? "text"),
            }))}
            root={root}
            readsOnly
            readOnly={readOnly}
            onChange={(policy) => change({ rules: policy }, "the change to who sees rows")}
          />
        </Part>
      ) : null}

      {show("about") ? (
        <Part label="About" problems={of("description")}>
          <TextAreaField
            name="description"
            label="What it is for"
            rows={2}
            maxLength={500}
            disabled={readOnly}
            value={body.description ?? ""}
            onChange={(text) => change({ description: text }, "the description", "description")}
          />
        </Part>
      ) : null}
    </div>
  );
}

/**
 * Which rows each run reads (decision 0019, #528): all of them, or only new rows by a column of
 * the SELECT, looking back a while for rows that arrive late. The YAML's `incremental: { by,
 * lookback }`, field for field. A lookback left as it is stays out of the file: 1 day for a
 * timestamp or a date; a whole number must be given one.
 */
function ReadsFields({
  mode,
  reads,
  readOnly,
  columns,
  options,
  typeOf,
  change,
  extract = false,
}: {
  mode: WriteMode;
  reads: ModelBody["incremental"];
  readOnly: boolean;
  columns: KnownColumn[] | undefined;
  /** The columns it may read by: timestamps, dates and whole numbers, or all while types are unknown. */
  options: { value: string; label: string }[];
  typeOf: (name: string) => string | undefined;
  change: (next: ModelChange, label: string, key?: string) => void;
  /** An extract: its rows are its source table's, read past the column's highest value. */
  extract?: boolean;
}) {
  const on = reads !== undefined;
  const by = reads?.by ?? "";
  const type = by ? typeOf(by) : undefined;
  // A whole number looks back by a number; a time or a day by a duration.
  const counts = typeof reads?.lookback === "number" || type === "integer" || type === "number";
  const days = type === "date";
  const parts = typeof reads?.lookback === "string" ? LOOKBACK.exec(reads.lookback) : null;
  const amount = parts ? Number(parts[1]) : reads?.lookback === undefined && !counts ? 1 : 0;
  const unit = parts ? (parts[2] as string) : "day";
  const [chosenUnit, setChosenUnit] = useState(unit);
  // Why "Only new rows" cannot be chosen, said beside it (POLISH-001).
  const held =
    mode === "append"
      ? "Adding rows reads every row at each run: a lookback would add the same rows again. Merge, keep versions or replace to read only new rows."
      : columns === undefined
        ? extract
          ? "Choose a table a worker has read, then the column that says how new a row is."
          : "Preview the SQL to list its columns, then choose the one that says how new a row is."
        : options.length === 0
          ? extract
            ? "The table it copies has no timestamp, date or whole-number column to read new rows by."
            : "Its SELECT gives no timestamp, date or whole-number column to read new rows by."
          : undefined;
  const set = (next: ModelBody["incremental"], label: string, key?: string) =>
    change({ incremental: next }, label, key);
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <SelectField
        name="reads"
        label="Each run reads"
        value={on ? "new" : "all"}
        options={[
          { value: "all", label: "All rows each run" },
          { value: "new", label: "Only new rows" },
        ]}
        disabled={readOnly || (!on && held !== undefined)}
        hint={
          !on && held
            ? held
            : on
              ? extract
                ? "The first run, and a full refresh, copy every row. Each run after copies the source's rows from the highest value its table holds, less the lookback."
                : "The first run, and a full refresh, read every row. Each run after reads the rows from the highest value its table holds, less the lookback, to when it starts."
              : extract
                ? "Every run copies every row of the source table."
                : "Every run reads every row of what it reads."
        }
        onChange={(next) =>
          next === "new"
            ? set({ by: options[0]?.value ?? "" }, "reading only new rows")
            : // Partitions are ranges of `by`: they go with it (decision 0021 §1).
              change(
                { incremental: undefined, partition: undefined, keep: undefined },
                "reading all rows",
              )
        }
      />
      {on ? (
        <div className="flex min-w-0 flex-col gap-2 ps-6">
          <SelectField
            name="incrementalBy"
            label="By"
            value={by}
            options={[...(by ? [] : [{ value: "", label: "Choose" }]), ...options]}
            disabled={readOnly}
            hint={
              mode === "replace"
                ? "A column that says where a row belongs and never changes for it, such as an order's day: each run replaces the rows of its window. A time a row changed goes with Merge. Rows where it is empty are read only by a full refresh."
                : "A column that says when a row changed, such as an input's updated_at given a name of its own. A column that says where a row belongs goes with Replace. Rows where it is empty are read only by a full refresh."
            }
            onChange={(next) =>
              set(
                {
                  by: next,
                  ...(reads?.lookback !== undefined ? { lookback: reads.lookback } : {}),
                },
                "the change to the column it reads by",
              )
            }
          />
          {counts ? (
            <NumberField
              name="lookback"
              label="Looking back"
              value={typeof reads?.lookback === "number" ? reads.lookback : undefined}
              min={0}
              disabled={readOnly}
              required
              hint={`How far below the highest ${by || "value"} a run reads again, for rows that arrive late. A whole number has no default.`}
              onChange={(next) =>
                set(
                  {
                    by,
                    ...(next === undefined ? {} : { lookback: Math.max(0, Math.round(next)) }),
                  },
                  "the change to how far it looks back",
                  "lookback",
                )
              }
            />
          ) : (
            <div className="flex min-w-0 flex-col gap-1">
              {/* The hint goes under both, so the unit sits beside the number, not beside its hint. */}
              <div className="flex min-w-0 flex-wrap items-end gap-2">
                <div className="min-w-0 flex-[1_1_6rem]">
                  <NumberField
                    name="lookback"
                    label="Looking back"
                    value={amount}
                    min={0}
                    max={999999}
                    disabled={readOnly}
                    onChange={(next) =>
                      set(
                        {
                          by,
                          lookback: lookbackOf(
                            Math.min(999999, Math.max(0, Math.round(next ?? 0))),
                            days && !["day", "week"].includes(chosenUnit) ? "day" : chosenUnit,
                          ),
                        },
                        "the change to how far it looks back",
                        "lookback",
                      )
                    }
                  />
                </div>
                <div className="min-w-0 flex-[1_1_6rem]">
                  <SelectField
                    name="lookback-unit"
                    label="Looking back, in"
                    labelHidden
                    value={days && !["day", "week"].includes(unit) ? "day" : unit}
                    options={days ? LOOKBACK_UNITS.slice(2) : LOOKBACK_UNITS}
                    disabled={readOnly}
                    onChange={(next) => {
                      setChosenUnit(next);
                      set(
                        { by, lookback: lookbackOf(amount, next) },
                        "the change to how far it looks back",
                      );
                    }}
                  />
                </div>
              </div>
              <p className="m-0 text-body-sm text-ink-muted">
                For rows that arrive late: a run reads again this far below the highest{" "}
                {by || "value"}. Longer than the longest transaction that writes what it reads. Left
                as it is, {lookbackWords(undefined)}.
              </p>
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}

const GRAINS: { value: "" | NonNullable<ModelBody["partition"]>; label: string }[] = [
  { value: "", label: "Not partitioned" },
  { value: "day", label: "By day" },
  { value: "week", label: "By week, Monday to Sunday" },
  { value: "month", label: "By month" },
];

/** How much a partitioned model keeps, as the YAML writes it: `24 months`. */
const KEEP = /^([1-9][0-9]{0,3}) (day|week|month)s?$/;
const KEEP_UNITS = [
  { value: "day", label: "days" },
  { value: "week", label: "weeks" },
  { value: "month", label: "months" },
];
/** What "Keep only recent partitions" starts at, for each grain: about two years, or 90 days. */
const KEEP_FIRST: Record<NonNullable<ModelBody["partition"]>, string> = {
  day: "90 days",
  week: "104 weeks",
  month: "24 months",
};

/**
 * Partitions of the derived table, and how many it keeps (decision 0021, #529): the YAML's
 * `partition` and `keep`, field for field. Each is offered only where it applies, and says why
 * where it does not (POLISH-010): a partition is a range of days of the column the model reads
 * new rows by, written whole by a replace or a merge; `keep` counts partitions.
 */
function PartitionFields({
  mode,
  reads,
  partition,
  keep,
  readOnly,
  typeOf,
  change,
}: {
  mode: WriteMode;
  reads: IncrementalReads | undefined;
  partition: ModelBody["partition"];
  keep: string | undefined;
  readOnly: boolean;
  typeOf: (name: string) => string | undefined;
  change: (next: ModelChange, label: string, key?: string) => void;
}) {
  const type = reads?.by ? typeOf(reads.by) : undefined;
  // Why it cannot be partitioned, when it cannot. A type not known yet is the deploy's to check.
  const held =
    mode === "history"
      ? "A history is never partitioned: its versions are kept in the order they change, not rewritten a partition at a time."
      : mode === "append"
        ? "A partitioned model replaces or merges the rows of each partition it writes: adding rows cannot rewrite one. Replace or merge to partition it."
        : !reads
          ? "A partition is a range of days of the column it reads new rows by: read only new rows by a date or a timestamp to partition it."
          : type !== undefined && type !== "unknown" && !TIMES.has(type)
            ? `It reads new rows by ${reads.by}, a ${type}: a partition is a range of days, so it needs a date or a timestamp to read by.`
            : undefined;
  const lookback = lookbackWords(reads?.lookback);
  const parts = keep ? KEEP.exec(keep) : null;
  const amount = parts ? Number(parts[1]) : 0;
  const unit = parts ? (parts[2] as string) : (partition ?? "month");
  const setKeep = (next: string | undefined, label: string, key?: string) =>
    change({ keep: next }, label, key);
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <SelectField
        name="partition"
        label="Partitions"
        value={partition ?? ""}
        options={GRAINS}
        // Held, it can still be taken out: the check refuses what it cannot be.
        disabled={readOnly || (held !== undefined && !partition)}
        {...(held && partition ? { error: held } : {})}
        hint={
          held && !partition
            ? held
            : partition && reads
              ? `Each run rewrites whole partitions: from the start of the ${partition} that holds the highest ${reads.by}, less ${lookback}. A backfill runs a ${partition} at a time, and its table's page shows how each one went. Rows with no ${reads.by} belong to none.`
              : "Cut its table into ranges of days of the column it reads new rows by, each written whole and recorded: a backfill can rewrite one month and nothing else."
        }
        onChange={(next) =>
          next
            ? change(
                { partition: next as NonNullable<ModelBody["partition"]> },
                "the change to its partitions",
              )
            : change({ partition: undefined, keep: undefined }, "taking its partitions out")
        }
      />
      <CheckboxField
        name="keep"
        label="Keep only recent partitions"
        checked={keep !== undefined}
        disabled={readOnly || (!partition && keep === undefined)}
        hint={
          partition
            ? "Each run first deletes the rows before the first day of the oldest partition kept. The deploy review says how many rows that is. Taking it out deletes nothing more."
            : "Partition its table to keep only recent partitions: they are what it counts."
        }
        onChange={(on) =>
          setKeep(
            on ? KEEP_FIRST[partition ?? "month"] : undefined,
            on ? "keeping only recent partitions" : "keeping every partition",
          )
        }
      />
      {keep !== undefined && partition ? (
        <div className="flex min-w-0 flex-wrap items-end gap-2 ps-6">
          <div className="min-w-0 flex-[1_1_6rem]">
            <NumberField
              name="keep-amount"
              label="Keep the last"
              value={amount || undefined}
              min={1}
              max={9999}
              required
              disabled={readOnly}
              onChange={(next) =>
                setKeep(
                  `${Math.min(9999, Math.max(1, Math.round(next ?? 1)))} ${unit}${(next ?? 1) === 1 ? "" : "s"}`,
                  "the change to how much it keeps",
                  "keep",
                )
              }
            />
          </div>
          <div className="min-w-0 flex-[1_1_6rem]">
            <SelectField
              name="keep-unit"
              label="Keep the last, in"
              labelHidden
              value={unit}
              options={KEEP_UNITS}
              disabled={readOnly}
              onChange={(next) =>
                setKeep(
                  `${amount || 1} ${next}${(amount || 1) === 1 ? "" : "s"}`,
                  "the change to how much it keeps",
                )
              }
            />
          </div>
        </div>
      ) : null}
    </div>
  );
}

/**
 * How a history keeps versions (decision 0020, #528): what opens a version, what dates it, and
 * what a full read does with a key it no longer gives. The YAML's `history: { track, at, gone }`;
 * each left out says its default.
 */
function HistoryFields({
  history,
  readOnly,
  columns,
  track,
  at,
  incremental,
  noColumns,
  change,
}: {
  history: NonNullable<ModelBody["history"]>;
  readOnly: boolean;
  columns: KnownColumn[] | undefined;
  /** The columns a change to which may open a version: not the key, `by` or `at`. */
  track: { value: string; label: string }[];
  /** The timestamp and date columns it may be dated by. */
  at: { value: string; label: string }[];
  incremental: boolean;
  /** What the lists say while the columns are not known. */
  noColumns: string;
  change: (next: NonNullable<ModelBody["history"]>, label: string) => void;
}) {
  const without = <K extends keyof typeof history>(key: K) => {
    const { [key]: _gone, ...rest } = history;
    return rest;
  };
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <p className="m-0 text-body-sm text-ink-muted">
        Keeps each version from its first run. Volvel adds{" "}
        <code className="font-mono">valid_from</code>, <code className="font-mono">valid_to</code>{" "}
        and <code className="font-mono">is_current</code> to every row; a reader that wants only
        what is true now adds <code className="font-mono">where is_current</code>.
      </p>
      <MultiSelectField
        label="Opens a version when these change"
        hint="Left empty: any column but the key, the column it reads by and the one it is dated by. A change to another column is made in place on the current version."
        value={history.track ?? []}
        options={track}
        disabled={readOnly}
        empty={columns ? "Nothing matches." : noColumns}
        onChange={(next) =>
          change(
            next.length > 0 ? { ...history, track: next } : without("track"),
            "the change to what opens a version",
          )
        }
      />
      <SelectField
        name="historyAt"
        label="Dated by"
        value={history.at ?? ""}
        options={[{ value: "", label: "The time of each run" }, ...at]}
        disabled={readOnly}
        hint="A timestamp or date column that says when a row's values changed. A change dated before its current version fails the run, naming the keys."
        onChange={(next) =>
          change(
            next ? { ...history, at: next } : without("at"),
            "the change to how versions are dated",
          )
        }
      />
      <SelectField
        name="historyGone"
        label="When a key is no longer given"
        value={history.gone ?? "close"}
        options={[
          { value: "close", label: "Close its current version" },
          { value: "keep", label: "Keep it current" },
        ]}
        disabled={readOnly}
        hint={
          incremental
            ? "Seen only by a run that reads every row: its first, and a full refresh. A run that reads only new rows never closes a key for being absent."
            : "Seen by each run, since each reads every row."
        }
        onChange={(next) =>
          change(
            next === "keep" ? { ...history, gone: "keep" } : without("gone"),
            "the change to what happens to a key no longer given",
          )
        }
      />
    </div>
  );
}

function TestFields({
  index,
  test,
  path,
  ruleName,
  problems,
  readOnly,
  columns,
  tables,
  onChange,
  onRemove,
}: {
  index: number;
  test: ModelTest;
  /** The model's path: the test's SQL editor is named by it. */
  path: string;
  /** The name a rule in SQL is given when the test becomes one. */
  ruleName: string;
  /** The check's problems with this test: one in its SQL is marked on its line. */
  problems: readonly ModelIssue[];
  readOnly: boolean;
  columns: { value: string; label: string }[];
  tables: string[];
  onChange: (next: ModelTest, label: string, key?: string) => void;
  onRemove: () => void;
}) {
  const column =
    test.type === "unique" ? (test.columns[0] ?? "") : test.type === "sql" ? "" : test.column;
  const [values, setValues] = useState(
    test.type === "accepted_values" ? test.values.map(String).join(", ") : "",
  );
  return (
    <fieldset className="m-0 flex min-w-0 flex-col gap-2 rounded-control border border-line p-3">
      <legend className="px-1 text-meta text-ink-muted">{testText(test)}</legend>
      <SelectField
        name={`test-${index}-type`}
        label="Test"
        value={test.type}
        options={TEST_KINDS}
        disabled={readOnly}
        onChange={(type) =>
          onChange(
            type === "unique"
              ? { type: "unique", columns: column ? [column] : [] }
              : type === "accepted_values"
                ? { type: "accepted_values", column, values: [] }
                : type === "references"
                  ? { type: "references", column, table: "" }
                  : type === "sql"
                    ? { type: "sql", name: ruleName, sql: NEW_RULE_SQL }
                    : { type: "not_null", column },
            "the change to a test",
          )
        }
      />
      {test.type === "sql" ? (
        <SqlRuleFields
          index={index}
          test={test}
          path={path}
          problems={problems}
          readOnly={readOnly}
          onChange={onChange}
        />
      ) : test.type === "unique" ? (
        <MultiSelectField
          label="Columns"
          value={test.columns}
          options={columns}
          disabled={readOnly}
          onChange={(next) =>
            onChange({ type: "unique", columns: next.slice(0, 5) }, "the change to a test")
          }
        />
      ) : (
        <SelectField
          name={`test-${index}-column`}
          label="Column"
          value={column}
          options={[{ value: "", label: "Choose" }, ...columns]}
          disabled={readOnly}
          onChange={(next) => onChange({ ...test, column: next }, "the change to a test")}
        />
      )}
      {test.type === "accepted_values" ? (
        <TextField
          name={`test-${index}-values`}
          label="Values"
          hint="Separated by commas. An empty value passes."
          value={values}
          disabled={readOnly}
          onChange={(text) => {
            setValues(text);
            onChange(
              {
                ...test,
                values: [
                  ...new Set(
                    text
                      .split(",")
                      .map((one) => one.trim())
                      .filter(Boolean),
                  ),
                ].map((one) =>
                  /^-?\d+(\.\d+)?$/.test(one)
                    ? Number(one)
                    : one === "true" || one === "false"
                      ? one === "true"
                      : one,
                ),
              },
              "the change to a test",
              `test-${index}-values`,
            );
          }}
        />
      ) : null}
      {test.type === "references" ? (
        <>
          <SelectField
            name={`test-${index}-table`}
            label="Table"
            value={test.table}
            options={[
              { value: "", label: "Choose" },
              ...tables.map((one) => ({ value: one, label: one })),
              ...(test.table && !tables.includes(test.table)
                ? [{ value: test.table, label: test.table }]
                : []),
            ]}
            disabled={readOnly}
            onChange={(next) => onChange({ ...test, table: next }, "the change to a test")}
          />
          <TextField
            name={`test-${index}-to`}
            label="Its column"
            required={false}
            placeholder="id"
            value={test.to ?? ""}
            disabled={readOnly}
            onChange={(next) => {
              const { to: _to, ...rest } = test;
              onChange(
                next ? { ...rest, to: next } : rest,
                "the change to a test",
                `test-${index}-to`,
              );
            }}
          />
        </>
      ) : null}
      {readOnly ? null : (
        <div>
          <Button size="small" variant="quiet" onClick={onRemove}>
            <X aria-hidden="true" size={14} /> Remove test {index + 1}
          </Button>
        </div>
      )}
    </fieldset>
  );
}

/**
 * A rule in SQL (#629): its name, what it means, and a SELECT of the rows that break it, in the
 * models' SQL editor, marked where the check finds a problem, as the model's own SQL is.
 */
function SqlRuleFields({
  index,
  test,
  path,
  problems,
  readOnly,
  onChange,
}: {
  index: number;
  test: Extract<ModelTest, { type: "sql" }>;
  path: string;
  problems: readonly ModelIssue[];
  readOnly: boolean;
  onChange: (next: ModelTest, label: string, key?: string) => void;
}) {
  const markers: Marker[] = problems
    .filter((problem) => problem.field === `/body/tests/${index}/sql`)
    .map((problem) => ({
      line: problem.line ?? 1,
      column: problem.column ?? 1,
      message: problem.sentence ?? problem.message,
      severity: "error",
    }));
  return (
    <>
      <TextField
        name={`test-${index}-name`}
        label="Name"
        hint="Small letters, digits and _, as completed_not_over_visits. No other test may have it."
        value={test.name}
        maxLength={63}
        disabled={readOnly}
        onChange={(next) =>
          onChange({ ...test, name: next }, "the change to a test", `test-${index}-name`)
        }
      />
      <TextField
        name={`test-${index}-description`}
        label="What it means"
        hint="Said on the run's page when a run breaks the rule."
        required={false}
        value={test.description ?? ""}
        maxLength={500}
        disabled={readOnly}
        onChange={(next) => {
          const { description: _description, ...rest } = test;
          onChange(
            next ? { ...rest, description: next } : rest,
            "the change to a test",
            `test-${index}-description`,
          );
        }}
      />
      <div className="flex min-w-0 flex-col gap-1">
        <span className="text-body-sm font-medium text-ink">SQL</span>
        <Suspense fallback={<Loading />}>
          <CodeEditor
            label={`SQL of the test ${test.name || index + 1}`}
            language="sql"
            path={`models/${path}.test-${index + 1}.sql`}
            value={test.sql}
            onChange={(next) =>
              onChange({ ...test, sql: next }, "the change to a test", `test-${index}-sql`)
            }
            readOnly={readOnly}
            height="9rem"
            wrap
            problems={markers}
          />
        </Suspense>
        <p className="m-0 text-body-sm text-ink-muted">
          A SELECT of the rows that break the rule.{" "}
          <code className="font-mono text-code">this</code> is the rows the run is writing; another
          table is named by its path. The run keeps its rows only when the SELECT gives none.
        </p>
      </div>
    </>
  );
}

/**
 * What the runner says of this model (#401): its status as the graph and the lists show it, when
 * it last ran and what it said, and a way to run it, from the graph, where what the run would
 * change is shown first. A model only a draft makes has not run: a run runs what is deployed.
 */
function ModelStatusLine({
  root,
  link,
  path,
  deployed,
  mode,
  keys,
  reads,
  copies,
}: {
  root: string;
  link: string;
  path: string;
  deployed: boolean;
  mode: WriteMode;
  keys: readonly string[];
  reads?: IncrementalReads | undefined;
  /** An extract: said as what it copies. */
  copies?: boolean | undefined;
}) {
  const sentence = (last?: WriteCounts | null, ran = false) => (
    <p className="m-0 text-body-sm text-ink-muted">
      <WriteModeSentence
        mode={mode}
        keys={keys}
        reads={reads}
        last={last ?? null}
        ran={ran}
        copies={copies}
      />
    </p>
  );
  const streaming = useStreamConnected();
  const answer = useLoad<ModelStatusList>(deployed ? `${root}/models/status` : null, {
    every: streaming ? undefined : 10_000,
  });
  const may = useMay(root, "model_run:write");
  // A phone shows a model's status and history only, as the graph does: runs start on a wider screen.
  const tablet = useWide(WIDE.rail);
  if (!deployed) {
    return (
      <>
        <ModelStatusPill status="never_built" built={false} explain />
        <p className="m-0 text-body-sm text-ink-muted">
          A run runs what is deployed, so it can run once this model is deployed.
        </p>
        {sentence()}
      </>
    );
  }
  if (answer.error && !answer.data) {
    return (
      <p className="m-0 flex flex-wrap items-center gap-2 text-body-sm text-danger">
        Its runs could not be read.
        <Button size="small" onClick={() => void answer.reload()}>
          Try again
        </Button>
      </p>
    );
  }
  if (!answer.data) return <p className="m-0 text-body-sm text-ink-muted">Reading its runs…</p>;
  const facts = factsOf(answer.data).get(path);
  // The model is deployed but the runner has not listed it yet: it has not run.
  const status = modelStatusOf(facts ?? { last: null });
  const failed = status === "failed" || status === "blocked" || status === "tests_failing";
  return (
    <>
      <ModelStatusPill status={status} built={Boolean(facts?.last)} explain />
      {facts?.lastError && failed ? (
        <p className="m-0 text-body-sm text-danger [overflow-wrap:anywhere]">{facts.lastError}</p>
      ) : null}
      {sentence(facts?.lastRows, Boolean(facts?.lastFinishedAt))}
      <dl className="m-0 flex flex-col gap-1 text-body-sm">
        {facts?.lastFinishedAt ? (
          <div className="flex flex-wrap gap-x-2">
            <dt className="text-ink-muted">Last run</dt>
            <dd className="m-0">
              {facts.pipelineRunId ? (
                <Link to={`${link}/pipeline-runs/${facts.pipelineRunId}`}>
                  {when(facts.lastFinishedAt)}
                </Link>
              ) : (
                when(facts.lastFinishedAt)
              )}
            </dd>
          </div>
        ) : null}
        {facts?.nextRunAt ? (
          <div className="flex flex-wrap gap-x-2">
            <dt className="text-ink-muted">Next run</dt>
            <dd className="m-0">{when(facts.nextRunAt)}</dd>
          </div>
        ) : null}
      </dl>
      {/* A model in no pipeline has no pipeline page to run it from (#687, settled default 9). */}
      <span className={tablet && folderOf(path) ? "flex flex-wrap items-center gap-2" : "hidden"}>
        <Button
          size="small"
          disabled={!may("model_run:write")}
          onClick={() => navigate(pipelineHref(link, folderOf(path), path))}
        >
          Run from its pipeline…
        </Button>
        {may("model_run:write") ? null : (
          <span className="text-meta text-ink-muted">
            Starting a run takes <PermissionTo permission="model_run:write" />.
          </span>
        )}
      </span>
    </>
  );
}
