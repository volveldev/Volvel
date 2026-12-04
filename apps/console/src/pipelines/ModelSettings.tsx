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
import { type ReactNode, useState } from "react";
import { useLoad } from "../api.ts";
import { PermissionTo, useMay } from "../kit/Can.tsx";
import { SectionLabel, useWide, WIDE } from "../kit/layout.tsx";
import { objectHref } from "../kit/objects.tsx";
import {
  ImpactPreview,
  type ImpactReader,
  ModelStatusPill,
  modelStatusOf,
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

/** A column the derived table will have: its name, and its type once a preview has said it. */
export interface KnownColumn {
  name: string;
  type?: string | undefined;
}

const WRITE_MODES: { value: WriteMode; label: string }[] = [
  { value: "replace", label: "Replace all rows" },
  { value: "append", label: "Add rows" },
  { value: "merge", label: "Merge on a key" },
];

const TEST_KINDS: { value: ModelTest["type"]; label: string }[] = [
  { value: "not_null", label: "Never empty" },
  { value: "unique", label: "Unique" },
  { value: "accepted_values", label: "One of a list" },
  { value: "references", label: "Found in another table" },
];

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
}) {
  const of = (...settings: string[]) =>
    problems.filter((problem) => settings.includes(settingOf(problem)));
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
  const keyChanged =
    mode === "merge" &&
    deployed?.writeMode === "merge" &&
    JSON.stringify(deployed.mergeKey ?? []) !== JSON.stringify(body.mergeKey ?? []);

  return (
    <div className="flex min-w-0 flex-col gap-6">
      <Part label="Status">
        <ModelStatusLine
          root={root}
          link={link}
          path={path}
          deployed={deployed !== undefined}
          mode={mode}
          keys={body.mergeKey ?? []}
        />
      </Part>

      <Part label="Reads">
        {inputs === undefined ? (
          <p className="m-0 text-body-sm text-ink-muted">Reading the SQL…</p>
        ) : inputs.length === 0 ? (
          <p className="m-0 text-body-sm text-ink-muted">
            Its SQL names no table yet. Name one after <code className="font-mono">from</code>, and
            the editor offers the workspace's tables.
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
      </Part>

      <Part label="Read by">
        <ImpactPreview
          action={drafted ? "save" : "write"}
          link={link}
          error={readers.error ? readers.error.message : undefined}
          onRetry={() => void readers.reload()}
          tables={
            isNew
              ? [{ path, builtBy: path, fromScratch: mode === "replace", readers: [] }]
              : readers.data
                ? [
                    {
                      path,
                      builtBy: path,
                      fromScratch: mode === "replace",
                      // A new key keeps the rows; one they repeat is refused at deploy (owner, 2026-12-04).
                      ...(keyChanged
                        ? {
                            about:
                              "Its merge key changes. The rows it holds are kept, and its next run merges on the new key. A key those rows repeat is refused at deploy, which names the repeated values.",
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

      <Part label="How it writes" problems={of("writeMode", "mergeKey")}>
        <SelectField
          name="writeMode"
          label="Write mode"
          value={mode}
          options={WRITE_MODES}
          disabled={readOnly}
          hint={writeModeSentence(mode, { key: body.mergeKey ?? [] })}
          onChange={(next) =>
            change(
              {
                writeMode: next as WriteMode,
                // A merge needs a key: the first column is offered until one is chosen.
                ...(next === "merge" && !(body.mergeKey?.length ?? 0) && names[0]
                  ? { mergeKey: [names[0]] }
                  : {}),
              },
              "the change to how it writes",
            )
          }
        />
        {mode === "merge" ? (
          <MultiSelectField
            label="Key"
            hint="The columns that say which row a row is: a row with the same values is changed, not added."
            value={body.mergeKey ?? []}
            options={columnOptions(body.mergeKey)}
            disabled={readOnly}
            required
            empty={columns ? "Nothing matches." : "Preview the SQL to list its columns."}
            onChange={(next) => change({ mergeKey: next.slice(0, 5) }, "the change to the key")}
          />
        ) : null}
      </Part>

      <Part label="What starts it" problems={of("triggers")}>
        <p className="m-0 text-body-sm text-ink-muted">
          A person, the CLI or the API can start it at any time. A run of it runs the models that
          read its table after it.
        </p>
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

      <Part label="Tests" problems={of("tests")}>
        <p className="m-0 text-body-sm text-ink-muted">
          Checked after a run writes and before its rows are kept: a test that fails keeps the rows
          there were.
        </p>
        {tests.map((test, index) => (
          <TestFields
            // biome-ignore lint/suspicious/noArrayIndexKey: a test has no name but its place
            key={`${index}-${version}`}
            index={index}
            test={test}
            readOnly={readOnly}
            columns={columnOptions(test.type === "unique" ? test.columns : [test.column])}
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
                setTests([...tests, { type: "not_null", column: names[0] ?? "" }], "adding a test")
              }
            >
              <Plus aria-hidden="true" size={14} /> Add a test
            </Button>
          </div>
        )}
      </Part>

      <Part label="Columns" problems={of("columns", "display", "indexes")}>
        {columns === undefined ? (
          <p className="m-0 text-body-sm text-ink-muted">
            Its columns are the SELECT's. They are listed once the SQL names them, or once it is
            previewed when it selects <code className="font-mono">*</code>.
          </p>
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
          empty={columns ? "Nothing matches." : "Preview the SQL to list its columns."}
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
    </div>
  );
}

function TestFields({
  index,
  test,
  readOnly,
  columns,
  tables,
  onChange,
  onRemove,
}: {
  index: number;
  test: ModelTest;
  readOnly: boolean;
  columns: { value: string; label: string }[];
  tables: string[];
  onChange: (next: ModelTest, label: string, key?: string) => void;
  onRemove: () => void;
}) {
  const column = test.type === "unique" ? (test.columns[0] ?? "") : test.column;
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
                  : { type: "not_null", column },
            "the change to a test",
          )
        }
      />
      {test.type === "unique" ? (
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
}: {
  root: string;
  link: string;
  path: string;
  deployed: boolean;
  mode: WriteMode;
  keys: readonly string[];
}) {
  const sentence = (last?: WriteCounts | null, ran = false) => (
    <p className="m-0 text-body-sm text-ink-muted">
      <WriteModeSentence mode={mode} keys={keys} last={last ?? null} ran={ran} />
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
      <span className={tablet ? "flex flex-wrap items-center gap-2" : "hidden"}>
        <Button
          size="small"
          disabled={!may("model_run:write")}
          onClick={() => navigate(`${link}/pipelines/graph?view=list&model=${path}`)}
        >
          Run from the graph…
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
