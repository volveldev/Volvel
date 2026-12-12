/**
 * A model's Tests tab (#683, board 14): each test a sentence with its last result, a new one
 * picked from `+ Test`, a test in SQL written and tried in place on the preview (#669), and tests
 * the key already makes true pointed out, not refused.
 *
 * `TestEditor` is the one form for a test, new or changed: the Columns tab (#682) opens it for a
 * column, with the column fixed. `useTestsTab` gives the tab's note, the actions on the tab strip
 * and its rows, so that the editor's strip holds `+ Test` and `Run tests on the preview`.
 */
import { Button, Menu, MultiSelectField, Notice, SelectField, TextField } from "@volvel/ui";
import { Check, ChevronDown, CircleDashed, MoreHorizontal, Play, Plus, X } from "lucide-react";
import { lazy, type ReactNode, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { type ApiError, api } from "../api.ts";
import { notify } from "../ask.tsx";
import type { Marker } from "../editor/CodeEditor.tsx";
import { count, counted } from "../kit/format.ts";
import { Loading } from "../kit/LoadState.tsx";
import { Code, DraftMark } from "../kit/status.tsx";
import { type DerivedTestResult, FailingRows } from "./DerivedTable.tsx";
import { shortWhen } from "./ModelRail.tsx";
import { type ModelIssue, type ModelTest, testText } from "./model.ts";
import {
  heldAlready,
  notOfferedWhy,
  oneRowColumns,
  PointedMisfitWords,
  pointedColumn,
  pointedMisfit,
  TEST_KINDS,
  TestKindTag,
  TestSentence,
  type TestTarget,
  type TypedColumn,
  testKey,
  testKindLabel,
  testMisfit,
} from "./testWords.tsx";

const CodeEditor = lazy(() =>
  import("../editor/CodeEditor.tsx").then((module) => ({ default: module.CodeEditor })),
);

/** The Columns tab shows each column's tests (#682): a column-shaped test says it is there too. */
export const COLUMN_TESTS_ON_COLUMNS_TAB = true;

/** The most tests a model may have, as the `model` kind has it. */
const MOST_TESTS = 50;
/** A test in SQL's name, as the `model` kind has it. */
const SQL_TEST_NAME = /^[a-z][a-z0-9_]*$/;

/** One test as the preview found it (#669). */
export interface PreviewTestResult {
  index: number;
  type: ModelTest["type"];
  name?: string;
  passed: boolean;
  broke: number;
  examples: Record<string, unknown>[];
  error: string | null;
  ran: boolean;
}

/** What `POST …/models/preview` answers with `tests`. */
interface PreviewWithTests {
  tests?: PreviewTestResult[];
  scope?: "whole_result";
  readAs?: "caller";
}

/** The rows of a preview, for the values a "one of" test is offered. */
export interface PreviewSample {
  columns: { name: string }[];
  rows: unknown[][];
}

/** Where tests are tried: the model's SELECT, on the preview route, as the person here. */
export interface TryOn {
  root: string;
  path: string;
  /** The model's SQL as it is now. */
  sql: string;
}

/** Asks the preview route to try tests on the SELECT's whole result (#669). */
async function tryTests(
  on: TryOn,
  tests: ModelTest[],
  signal: AbortSignal,
): Promise<PreviewTestResult[]> {
  const answer = await api.post<PreviewWithTests>(
    `${on.root}/models/preview`,
    { sql: on.sql, limit: 1, tests, path: on.path },
    signal,
  );
  return answer.tests ?? [];
}

/** Why a try did not answer, in the API's words: a refused SELECT names its place. */
function refusalOf(error: unknown): string {
  const caught = error as ApiError;
  const field = caught.fields?.[0];
  return field?.sentence ?? field?.message ?? caught.message ?? "The preview did not answer.";
}

const aborted = (error: unknown) => (error as { name?: string })?.name === "AbortError";

/** "3 rows break it", "2 values appear more than once": what broke a test, counted. */
export function brokeWords(type: ModelTest["type"], broke: number, tense: "now" | "past" = "now") {
  if (type === "unique") {
    if (broke === 0)
      return tense === "past" ? "no value was there twice" : "no value appears twice";
    return `${counted(broke, "value")} ${tense === "past" ? (broke === 1 ? "was" : "were") : broke === 1 ? "appears" : "appear"} more than once`;
  }
  return `${counted(broke, "row")} ${tense === "past" ? "broke" : "break"} it`;
}

/**
 * The line a Postgres error is about, when its words say where: `syntax error at or near "frm"`
 * is on the first line that has `frm` (F6: the error on its line).
 */
export function lineOfError(sql: string, error: string): number | undefined {
  const near = /at or near "([^"]+)"/.exec(error)?.[1];
  const named = near ?? /(?:column|relation) "([^"]+)" does not exist/.exec(error)?.[1];
  if (!named) return undefined;
  const at = sql.split("\n").findIndex((line) => line.includes(named));
  return at < 0 ? undefined : at + 1;
}

/** Why a test as it stands cannot be added, or nothing when it can. */
export function testProblem(
  test: ModelTest,
  others: readonly ModelTest[],
):
  | { field: "column" | "columns" | "values" | "table" | "name" | "sql"; words: string }
  | undefined {
  switch (test.type) {
    case "unique":
      if (test.columns.length === 0) return { field: "columns", words: "Choose a column." };
      break;
    case "sql": {
      if (!test.name) return { field: "name", words: "Give it a name." };
      if (!SQL_TEST_NAME.test(test.name)) {
        return {
          field: "name",
          words: "Small letters, digits and _, starting with a letter, as paid_not_over_billed.",
        };
      }
      if (others.some((one) => one.type === "sql" && one.name === test.name)) {
        return {
          field: "name",
          words: `Another test is named ${test.name}. Give this one its own.`,
        };
      }
      if (!test.sql.trim()) {
        return { field: "sql", words: "Write a SELECT of the rows that break it." };
      }
      return undefined;
    }
    default:
      if (!test.column) return { field: "column", words: "Choose a column." };
  }
  if (test.type === "accepted_values" && test.values.length === 0) {
    return { field: "values", words: "Choose or type at least one value." };
  }
  if (test.type === "references" && !test.table) {
    return { field: "table", words: "Choose the table it points to." };
  }
  if (others.some((one) => testKey(one) === testKey(test))) {
    return { field: "column", words: "The model has this test already." };
  }
  // A column holds one of each kind (#719): the Columns tab's + Test leaves it out, this says it.
  const column = test.type === "unique" ? test.columns[0] : test.column;
  if (
    column &&
    (test.type !== "unique" || test.columns.length === 1) &&
    heldAlready(test.type, column, others)
  ) {
    return {
      field: test.type === "unique" ? "columns" : "column",
      words: `${column} has a ${testKindLabel(test.type)} test already. Change that one.`,
    };
  }
  return undefined;
}

/** A new test of a kind, on a column when one is given. */
export function newTest(
  type: ModelTest["type"],
  others: readonly ModelTest[],
  column = "",
): ModelTest {
  switch (type) {
    case "not_null":
      return { type, column };
    case "unique":
      return { type, columns: column ? [column] : [] };
    case "accepted_values":
      return { type, column, values: [] };
    case "references":
      return { type, column, table: "" };
    case "sql": {
      const taken = new Set(others.flatMap((one) => (one.type === "sql" ? [one.name] : [])));
      let n = 1;
      while (taken.has(`test_${n}`)) n += 1;
      return { type, name: `test_${n}`, sql: "select *\n  from this\n  where false" };
    }
  }
}

/** What a new test of each kind is, as its form's title says it. */
const NEW_TITLE: Record<ModelTest["type"], string> = {
  not_null: "a column that is never empty",
  unique: "values that appear once",
  accepted_values: "a column's values come from a list",
  references: "values that are rows of another table",
  sql: "rows the query returns break it",
};

/** The values of a column in the preview's rows, the most common first, with how many rows hold each. */
function sampleValues(sample: PreviewSample | undefined, column: string) {
  const at = sample?.columns.findIndex((one) => one.name === column) ?? -1;
  if (!sample || at < 0) return [];
  const counts = new Map<string, { value: string | number | boolean; rows: number }>();
  for (const row of sample.rows) {
    const value = row[at];
    if (
      value === null ||
      value === undefined ||
      !["string", "number", "boolean"].includes(typeof value)
    )
      continue;
    const key = String(value);
    const seen = counts.get(key);
    if (seen) seen.rows += 1;
    else counts.set(key, { value: value as string | number | boolean, rows: 1 });
  }
  return [...counts.values()].sort((a, b) => b.rows - a.rows).slice(0, 24);
}

/** A typed value as a test holds it: a number or a boolean when it reads as one. */
const typedValue = (text: string): string | number | boolean =>
  /^-?\d+(\.\d+)?$/.test(text)
    ? Number(text)
    : text === "true" || text === "false"
      ? text === "true"
      : text;

/** A try of tests on the preview: running, cancellable, and what it found. */
function useTry() {
  const [state, setState] = useState<
    | { running: true }
    | { running: false; results: PreviewTestResult[]; asked: string }
    | { running: false; failed: string; asked: string }
    | undefined
  >();
  const controller = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => controller.current?.abort(), []);
  const run = async (on: TryOn, tests: ModelTest[]) => {
    controller.current?.abort();
    const mine = new AbortController();
    controller.current = mine;
    const asked = JSON.stringify([on.sql, tests]);
    setState({ running: true });
    try {
      const results = await tryTests(on, tests, mine.signal);
      if (controller.current === mine) setState({ running: false, results, asked });
    } catch (error) {
      if (aborted(error) || controller.current !== mine) return;
      setState({ running: false, failed: refusalOf(error), asked });
    }
  };
  const cancel = () => {
    controller.current?.abort();
    controller.current = undefined;
    setState(undefined);
  };
  return { state, run, cancel, clear: () => setState(undefined) };
}

/** A small icon, colour and word for how a test went (F14). */
function ResultIcon({ state }: { state: "passed" | "failed" | "none" }) {
  return state === "passed" ? (
    <Check aria-hidden="true" size={14} className="mt-0.5 shrink-0 text-success" />
  ) : state === "failed" ? (
    <X aria-hidden="true" size={14} className="mt-0.5 shrink-0 text-danger" />
  ) : (
    <CircleDashed aria-hidden="true" size={14} className="mt-0.5 shrink-0 text-ink-subtle" />
  );
}

/** What a try on the preview found for one test, in one line. */
function PreviewSaid({
  type,
  result,
  rowsShown,
  onRows,
}: {
  type: ModelTest["type"];
  result: PreviewTestResult;
  rowsShown?: boolean;
  onRows?: (() => void) | undefined;
}) {
  if (result.error !== null || !result.ran) {
    return (
      <span className="text-danger [overflow-wrap:anywhere]">
        <X aria-hidden="true" size={14} className="me-1 inline align-[-2px]" />
        On the preview it did not run: {result.error ?? "the preview ended first."}
      </span>
    );
  }
  return result.passed ? (
    <span className="text-success">
      <Check aria-hidden="true" size={14} className="me-1 inline align-[-2px]" />
      On the preview: {brokeWords(type, 0)}
    </span>
  ) : (
    <span className="text-danger">
      <X aria-hidden="true" size={14} className="me-1 inline align-[-2px]" />
      On the preview: {brokeWords(type, result.broke)}
      {onRows && result.examples.length > 0 ? (
        <>
          {" · "}
          <button
            type="button"
            aria-expanded={rowsShown}
            className="cursor-pointer border-0 bg-transparent p-0 text-action underline"
            onClick={onRows}
          >
            {rowsShown ? "Hide them" : "Show them"}
          </button>
        </>
      ) : null}
    </span>
  );
}

/**
 * The column a "Points to" test names on its table (#715): picked from the table's columns, those
 * that hold one row each first and said so, when they are known; typed while they are not (a
 * model not deployed yet). Nothing given is `id`, as a run reads it.
 */
function PointedField({
  target,
  to,
  onChange,
}: {
  target: TestTarget | undefined;
  to: string | undefined;
  onChange: (next: string) => void;
}) {
  const label = "By its column";
  if (!target?.columns) {
    return (
      <TextField
        name="test-to"
        label={label}
        placeholder="id"
        {...(target ? { hint: `${target.name} is not built yet: name its column.` } : {})}
        value={to ?? ""}
        onChange={(next) => onChange(next.trim())}
      />
    );
  }
  const oneRow = oneRowColumns(target);
  const value = to ?? "id";
  const options = [
    ...oneRow.map((one) => ({ value: one.name, label: `${one.name} · ${one.why}` })),
    ...target.columns
      .filter((one) => !oneRow.some((column) => column.name === one.name))
      .map((one) => ({ value: one.name, label: one.name })),
  ];
  return (
    <SelectField
      name="test-to"
      label={label}
      value={value}
      options={
        options.some((one) => one.value === value) ? options : [...options, { value, label: value }]
      }
      onChange={onChange}
    />
  );
}

/**
 * One test, new or changed, in place (board 14): its kind and what it holds, picked where the
 * choices are known (F5, F12); a test in SQL with its name, what it says and its SELECT over
 * `this`; and Try it, which runs it alone on the preview. Adding does not wait for a try.
 */
export function TestEditor({
  initial,
  isNew,
  others,
  columns,
  tables,
  sample,
  tryOn,
  mayTry,
  column: fixedColumn,
  onCancel,
  onDone,
}: {
  initial: ModelTest;
  isNew: boolean;
  /** The model's other tests: a name or a test is the model's once. */
  others: readonly ModelTest[];
  /** The model's columns, with their types once known; nothing while only the database can say. */
  columns: readonly TypedColumn[] | undefined;
  /** The workspace's tables and derived tables, for a test that points to a row of one. */
  tables: readonly TestTarget[];
  /** The preview's rows, for the values a "one of" test is offered with their counts. */
  sample: PreviewSample | undefined;
  /** Where Try it runs; nothing for a model whose tests cannot be tried here (code, extract). */
  tryOn: TryOn | undefined;
  /** Whether whoever is here may run SQL (`sql:read`). */
  mayTry: boolean;
  /** The column the test is on, fixed, as the Columns tab opens it (#682). */
  column?: string | undefined;
  onCancel: () => void;
  onDone: (test: ModelTest) => void;
}) {
  const [test, setTest] = useState<ModelTest>(initial);
  const [touched, setTouched] = useState(false);
  const [otherValues, setOtherValues] = useState("");
  const tried = useTry();
  const [rowsShown, setRowsShown] = useState(false);
  const problem = testProblem(test, others);
  const shownProblem = touched || test.type === "sql" ? problem : undefined;
  const change = (next: ModelTest) => {
    setTest(next);
    setTouched(true);
  };
  // The column a "Points to" test names on its table follows the table, and the column it is on
  // until whoever is here picks one (#715): the table's key of the column's type, not `id`. A test
  // opened to be changed keeps its own until its table changes.
  const [toChosen, setToChosen] = useState(!isNew);
  const targetOf = (name: string): TestTarget =>
    tables.find((one) => one.name === name) ?? { name };
  const pointed = (next: ModelTest, chosen: boolean): ModelTest => {
    if (next.type !== "references" || chosen || !next.table) return next;
    const from = columns?.find((one) => one.name === next.column);
    const to = pointedColumn(targetOf(next.table), from);
    const { to: _was, ...rest } = next;
    return to && to !== "id" ? { ...rest, to } : rest;
  };
  const known = columns ?? [];
  // A column the kind does not fit, or that holds one of the kind already, is not offered (#719);
  // a Unique's columns may make a key of several, so only a misfit leaves one out there.
  const why = (one: TypedColumn) =>
    test.type === "unique" ? testMisfit(test.type, one) : notOfferedWhy(test.type, one, others);
  const fitting = known.filter((one) => !why(one));
  const leftOut = known.filter((one) => why(one));
  const leftOutHint =
    leftOut.length > 0
      ? `Not offered: ${leftOut.map((one) => `${one.name} (${why(one)})`).join(", ")}.`
      : undefined;
  const columnOptions = (current: string) => [
    ...fitting.map((one) => ({ value: one.name, label: one.name })),
    ...(current && !fitting.some((one) => one.name === current)
      ? [{ value: current, label: current }]
      : []),
  ];
  const asked = tryOn ? JSON.stringify([tryOn.sql, [test]]) : "";
  const tryState = tried.state;
  const fresh = tryState && !tryState.running && tryState.asked === asked ? tryState : undefined;
  const result = fresh && "results" in fresh ? fresh.results[0] : undefined;
  const sqlError =
    test.type === "sql" && result?.error ? lineOfError(test.sql, result.error) : undefined;
  const markers: Marker[] =
    test.type === "sql" && result?.error
      ? [{ line: sqlError ?? 1, column: 1, message: result.error, severity: "error" }]
      : [];
  const lines = test.type === "sql" ? test.sql.split("\n").length : 0;
  const editorHeight = `${Math.min(12, Math.max(3, lines)) * 19 + 16}px`;
  const title = isNew ? `New test: ${NEW_TITLE[test.type]}` : "Change the test";
  const columnField = (label: string) =>
    fixedColumn !== undefined || test.type === "sql" || test.type === "unique" ? null : columns ===
      undefined ? (
      <TextField
        name="test-column"
        label={label}
        hint="Preview the SQL to pick from its columns."
        value={test.column}
        error={shownProblem?.field === "column" ? shownProblem.words : undefined}
        onChange={(next) => change(pointed({ ...test, column: next.trim() }, toChosen))}
      />
    ) : (
      <SelectField
        name="test-column"
        label={label}
        value={test.column}
        {...(leftOutHint ? { hint: leftOutHint } : {})}
        options={[{ value: "", label: "Choose a column" }, ...columnOptions(test.column)]}
        error={shownProblem?.field === "column" ? shownProblem.words : undefined}
        onChange={(next) => change(pointed({ ...test, column: next }, toChosen))}
      />
    );
  const values = test.type === "accepted_values" ? sampleValues(sample, test.column) : [];

  return (
    <section
      aria-label={title}
      data-test-editor=""
      className="m-3 flex min-w-0 flex-col gap-3 rounded-panel border border-action/60 bg-surface p-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        {/* The title reads as one line of words that wraps whole at a phone's width, its tag and
            column in its flow, and Try it goes under it once the two do not fit side by side. */}
        <p
          data-test-editor-title=""
          className="m-0 min-w-0 flex-[1_1_16rem] [overflow-wrap:anywhere]"
        >
          <span className="mr-2 inline-flex">
            <TestKindTag type={test.type} />
          </span>
          <span className="font-medium">{title}</span>
          {fixedColumn ? (
            <span className="ml-2 inline-flex">
              <Code>{fixedColumn}</Code>
            </span>
          ) : null}
        </p>
        {tryOn && mayTry ? (
          tryState?.running ? (
            <span className="flex items-center gap-2">
              <Button size="small" loading>
                Trying…
              </Button>
              <Button size="small" variant="quiet" onClick={tried.cancel}>
                Cancel
              </Button>
            </span>
          ) : (
            <Button
              size="small"
              disabled={problem !== undefined}
              tooltip={problem ? problem.words : "Run this test alone on the preview"}
              onClick={() => void tried.run(tryOn, [test])}
            >
              <Play aria-hidden="true" size={14} /> Try it
            </Button>
          )
        ) : null}
      </div>

      {test.type === "sql" ? (
        <>
          <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)]">
            <TextField
              name="test-name"
              label="Name"
              value={test.name}
              maxLength={63}
              required
              error={shownProblem?.field === "name" ? shownProblem.words : undefined}
              onChange={(next) => change({ ...test, name: next })}
            />
            <TextField
              name="test-says"
              label="Says"
              placeholder="What a row that passes holds, in a sentence"
              value={test.description ?? ""}
              maxLength={500}
              onChange={(next) => {
                const { description: _gone, ...rest } = test;
                change(next ? { ...rest, description: next } : rest);
              }}
            />
          </div>
          <div className="flex min-w-0 flex-col gap-1">
            <Suspense fallback={<Loading />}>
              <CodeEditor
                label={`SQL of the test ${test.name || "being added"}`}
                language="sql"
                path={`models/${tryOn?.path ?? "model"}.test-${isNew ? "new" : "edit"}.sql`}
                value={test.sql}
                onChange={(next) => change({ ...test, sql: next })}
                height={editorHeight}
                wrap
                problems={markers}
              />
            </Suspense>
            {shownProblem?.field === "sql" ? (
              <p role="alert" className="m-0 text-body-sm text-danger">
                {shownProblem.words}
              </p>
            ) : null}
          </div>
        </>
      ) : test.type === "unique" ? (
        fixedColumn !== undefined ? null : (
          <MultiSelectField
            label="Columns, taken together"
            value={test.columns}
            options={columnOptions("").concat(
              test.columns
                .filter((one) => !fitting.some((column) => column.name === one))
                .map((one) => ({ value: one, label: one })),
            )}
            {...(leftOutHint ? { hint: leftOutHint } : {})}
            error={shownProblem?.field === "columns" ? shownProblem.words : undefined}
            onChange={(next) => change({ type: "unique", columns: next.slice(0, 5) })}
          />
        )
      ) : (
        columnField("Column")
      )}

      {test.type === "accepted_values" ? (
        <fieldset className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0">
          <legend className="mb-1 p-0 font-medium text-body-sm">Its values</legend>
          {values.length > 0 ? (
            <ul
              aria-label="Values in the preview"
              className="m-0 flex list-none flex-wrap gap-2 p-0"
            >
              {values.map((one) => {
                const on = test.values.some((value) => String(value) === String(one.value));
                return (
                  <li key={String(one.value)}>
                    <label className="flex cursor-pointer items-center gap-1.5 rounded-control border border-line px-2 py-1 text-body-sm has-[:checked]:border-action">
                      <input
                        type="checkbox"
                        checked={on}
                        onChange={() =>
                          change({
                            ...test,
                            values: on
                              ? test.values.filter((value) => String(value) !== String(one.value))
                              : [...test.values, one.value],
                          })
                        }
                      />
                      <Code>{String(one.value)}</Code>
                      <span className="text-meta text-ink-muted">{counted(one.rows, "row")}</span>
                    </label>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="m-0 text-body-sm text-ink-muted">
              {test.column
                ? "Preview the SQL to pick from the values it gives."
                : "Choose a column to pick from its values."}
            </p>
          )}
          {test.values.some(
            (value) => !values.some((one) => String(one.value) === String(value)),
          ) ? (
            <p className="m-0 text-body-sm">
              Also:{" "}
              {test.values
                .filter((value) => !values.some((one) => String(one.value) === String(value)))
                .map((value, at) => (
                  <span key={String(value)}>
                    {at > 0 ? ", " : ""}
                    <button /* button-look: a value in a chip, pressed to remove it; the chip carries the outline */
                      type="button"
                      aria-label={`Remove ${String(value)}`}
                      className="cursor-pointer border-0 bg-transparent p-0 font-mono text-code text-ink hover:line-through"
                      onClick={() =>
                        change({
                          ...test,
                          values: test.values.filter((one) => String(one) !== String(value)),
                        })
                      }
                    >
                      {String(value)}
                    </button>
                  </span>
                ))}
            </p>
          ) : null}
          <TextField
            name="test-other-values"
            label="Add values"
            hint="Separated by commas; Enter adds them. An empty value always passes."
            value={otherValues}
            error={shownProblem?.field === "values" ? shownProblem.words : undefined}
            onChange={setOtherValues}
            onKeyDown={(event) => {
              if (event.key !== "Enter") return;
              event.preventDefault();
              const added = otherValues
                .split(",")
                .map((one) => one.trim())
                .filter(Boolean)
                .map(typedValue)
                .filter((one) => !test.values.some((value) => String(value) === String(one)));
              if (added.length > 0) change({ ...test, values: [...test.values, ...added] });
              setOtherValues("");
            }}
          />
        </fieldset>
      ) : null}

      {test.type === "references" ? (
        <div className="flex min-w-0 flex-col gap-2">
          <div className="grid gap-3 sm:grid-cols-2">
            <SelectField
              name="test-table"
              label="Points to a row of"
              value={test.table}
              options={[
                { value: "", label: "Choose a table" },
                ...tables.map((one) => ({ value: one.name, label: one.name })),
                ...(test.table && !tables.some((one) => one.name === test.table)
                  ? [{ value: test.table, label: test.table }]
                  : []),
              ]}
              error={shownProblem?.field === "table" ? shownProblem.words : undefined}
              onChange={(next) => {
                // Another table: its own key, whatever the last one's was.
                setToChosen(false);
                change(pointed({ ...test, table: next }, false));
              }}
            />
            <PointedField
              target={test.table ? targetOf(test.table) : undefined}
              to={test.to}
              onChange={(next) => {
                setToChosen(true);
                const { to: _gone, ...rest } = test;
                change(next && next !== "id" ? { ...rest, to: next } : rest);
              }}
            />
          </div>
          {test.table && pointedMisfit(targetOf(test.table), test.to ?? "id") ? (
            <Notice tone="attention">
              <PointedMisfitWords target={targetOf(test.table)} to={test.to ?? "id"} />
            </Notice>
          ) : null}
        </div>
      ) : null}

      {fresh && "failed" in fresh ? (
        <Notice tone="danger">
          The preview did not run: {fresh.failed} Fix the model's SQL, then try again.
        </Notice>
      ) : null}
      {result && rowsShown && result.examples.length > 0 ? (
        <FailingRows
          sample={result.examples}
          columns={test.type === "sql" ? Object.keys(result.examples[0] ?? {}) : undefined}
        />
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <p className="m-0 min-w-0 flex-1 text-body-sm" aria-live="polite">
          {tryState?.running ? (
            <span className="text-ink-muted">Trying it on the preview…</span>
          ) : result ? (
            <>
              <PreviewSaid
                type={test.type}
                result={result}
                rowsShown={rowsShown}
                onRows={() => setRowsShown((now) => !now)}
              />
              {test.type === "sql" && result.ran && result.error === null ? (
                <span className="text-ink-muted">
                  {" "}
                  <Code>this</Code> is the rows the run just wrote.
                </span>
              ) : null}
              {sqlError ? <span className="text-ink-muted"> Line {sqlError}.</span> : null}
            </>
          ) : test.type === "sql" ? (
            <span className="text-ink-muted">
              <Code>this</Code> is the rows the run just wrote; another table is named by its path.
            </span>
          ) : null}
        </p>
        <span className="flex items-center gap-2 max-sm:w-full max-sm:justify-end">
          <Button variant="quiet" onClick={onCancel}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={problem !== undefined}
            tooltip={problem?.words}
            onClick={() => (problem ? setTouched(true) : onDone(test))}
          >
            {isNew ? "Add test" : "Keep the change"}
          </Button>
        </span>
      </div>
    </section>
  );
}

/** A model's last tested run: each test's result, and when the run ended. */
export interface LastTests {
  results: DerivedTestResult[];
  at: string | null;
}

/**
 * Whether the key already makes a test true (board 14, point 3): a `unique` on exactly a merge's
 * or a history's key (its table's unique index holds it), and a `not_null` on a history's key
 * column (a history's run refuses an empty key). A merge may write an empty key, so its
 * `not_null` is not pointed out.
 */
export function keyMakesTrue(
  test: ModelTest,
  writeMode: string,
  mergeKey: readonly string[] | undefined,
): boolean {
  const key = mergeKey ?? [];
  if (key.length === 0 || (writeMode !== "merge" && writeMode !== "history")) return false;
  if (test.type === "unique") {
    return test.columns.length === key.length && test.columns.every((one) => key.includes(one));
  }
  return test.type === "not_null" && writeMode === "history" && key.includes(test.column);
}

/** A column-shaped test: the Columns tab shows it on its column's row (#682). */
export const onAColumn = (test: ModelTest): boolean =>
  test.type === "not_null" ||
  test.type === "accepted_values" ||
  test.type === "references" ||
  (test.type === "unique" && test.columns.length === 1);

/** Of the tests on screen, how many the last tested run passed and failed, and when it ended. */
export function testsCounted(
  tests: readonly ModelTest[],
  last: LastTests,
): { passed: number; failed: number; at: string | null } {
  const results = new Map(last.results.map((one) => [testKey(one.test), one]));
  const found = tests.flatMap((one) => {
    const result = results.get(testKey(one));
    return result ? [result] : [];
  });
  return {
    passed: found.filter((one) => one.passed).length,
    failed: found.filter((one) => !one.passed).length,
    at: last.at,
  };
}

/** The tab's note: "3 pass", "1 failing", or how many tests there are. */
export function testsNote(
  tests: readonly ModelTest[],
  last: LastTests | undefined,
): string | undefined {
  if (tests.length === 0) return undefined;
  const results = new Map((last?.results ?? []).map((one) => [testKey(one.test), one]));
  const all = tests.map((one) => results.get(testKey(one)));
  const failing = all.filter((one) => one && !one.passed).length;
  if (failing > 0) return `${count(failing)} failing`;
  if (all.every((one) => one?.passed)) return `${count(tests.length)} pass`;
  return counted(tests.length, "test");
}

/**
 * The Tests tab: the note on the tab, the actions on the strip (`+ Test ▾`, `Run tests on the
 * preview`), and its rows.
 */
export function useTestsTab({
  tests,
  deployed,
  setTests,
  readOnly,
  columns,
  tables,
  writeMode,
  mergeKey,
  windowed,
  tryOn,
  mayTry,
  problems,
  last,
  reading,
  sample,
}: {
  tests: ModelTest[];
  /** The tests as deployed, or nothing for a model only a draft makes. */
  deployed: readonly ModelTest[] | undefined;
  setTests: (next: ModelTest[], label: string) => void;
  readOnly: boolean;
  columns: readonly TypedColumn[] | undefined;
  tables: readonly TestTarget[];
  writeMode: string;
  mergeKey: readonly string[] | undefined;
  /** A run reads a window (incremental or partitioned): its tests see only the window's rows. */
  windowed: boolean;
  tryOn: TryOn | undefined;
  mayTry: boolean;
  problems: readonly ModelIssue[];
  last: LastTests | undefined;
  /** Its runs are still being read: nothing is said of them yet. */
  reading: boolean;
  sample: PreviewSample | undefined;
}): { note: string | undefined; actions: ReactNode; content: ReactNode } {
  const [editing, setEditing] = useState<
    { at: number | "new"; test: ModelTest; key: number } | undefined
  >();
  const [shown, setShown] = useState<ReadonlySet<string>>(new Set());
  const all = useTry();
  const latest = useRef(tests);
  latest.current = tests;
  const counter = useRef(0);
  const open = (at: number | "new", test: ModelTest) => {
    counter.current += 1;
    setEditing({ at, test, key: counter.current });
  };
  const results = useMemo(
    () => new Map((last?.results ?? []).map((one) => [testKey(one.test), one])),
    [last],
  );
  const deployedKeys = useMemo(() => new Set((deployed ?? []).map(testKey)), [deployed]);
  const askedAll = tryOn ? JSON.stringify([tryOn.sql, tests]) : "";
  const tried =
    all.state && !all.state.running && all.state.asked === askedAll ? all.state : undefined;
  const triedResults = tried && "results" in tried ? tried.results : undefined;
  const toggle = (key: string) =>
    setShown((now) => {
      const next = new Set(now);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const remove = (index: number) => {
    const gone = tests[index] as ModelTest;
    setTests(
      tests.filter((_, at) => at !== index),
      "removing the test",
    );
    notify.success(`Removed the test “${testText(gone)}”.`, {
      action: {
        label: "Undo",
        onClick: () => {
          const now = latest.current;
          if (now.some((one) => testKey(one) === testKey(gone))) return;
          setTests([...now.slice(0, index), gone, ...now.slice(index)], "putting the test back");
        },
      },
    });
  };

  const addMenu = (label: ReactNode, aria?: string) => (
    <Menu
      label={label}
      {...(aria ? { ariaLabel: aria } : {})}
      align="end"
      triggerClassName="inline-flex h-7 items-center gap-1.5 rounded-control border border-line-control bg-surface px-3 text-body-sm text-ink hover:bg-hover"
      items={TEST_KINDS.map((kind) => ({
        label: kind.label,
        detail: <span className="text-meta text-ink-muted">{kindDetail[kind.type]}</span>,
        onSelect: () => open("new", newTest(kind.type, tests)),
      }))}
    />
  );
  const mayAdd = !readOnly && tests.length < MOST_TESTS;
  const actions = (
    <span className="flex items-center gap-2" data-tests-actions="">
      {mayAdd
        ? addMenu(
            <>
              <Plus aria-hidden="true" size={14} /> Test
              <ChevronDown aria-hidden="true" size={14} />
            </>,
            "Add a test",
          )
        : null}
      {tryOn && mayTry && tests.length > 0 ? (
        all.state?.running ? (
          <span className="flex items-center gap-1">
            <Button size="small" variant="quiet" loading>
              Running tests…
            </Button>
            <Button size="small" variant="quiet" onClick={all.cancel}>
              Cancel
            </Button>
          </span>
        ) : (
          <Button size="small" variant="quiet" onClick={() => void all.run(tryOn, tests)}>
            <Play aria-hidden="true" size={14} /> Run tests on the preview
          </Button>
        )
      ) : null}
    </span>
  );

  const editor = (at: number | "new", test: ModelTest, key: number) => (
    <TestEditor
      key={key}
      initial={test}
      isNew={at === "new"}
      others={tests.filter((_, index) => index !== at)}
      columns={columns}
      tables={tables}
      sample={sample}
      tryOn={tryOn}
      mayTry={mayTry}
      onCancel={() => setEditing(undefined)}
      onDone={(next) => {
        setTests(
          at === "new" ? [...tests, next] : tests.map((one, index) => (index === at ? next : one)),
          at === "new" ? "adding a test" : "the change to a test",
        );
        setEditing(undefined);
      }}
    />
  );

  const row = (test: ModelTest, index: number) => {
    const key = testKey(test);
    const result = results.get(key);
    const draft = deployed === undefined || !deployedKeys.has(key);
    const previewed = triedResults?.find((one) => one.index === index);
    const mine = problems.filter(
      (problem) =>
        (problem.field ?? "").startsWith(`/body/tests/${index}/`) ||
        problem.field === `/body/tests/${index}`,
    );
    const state = reading || draft || !result ? "none" : result.passed ? "passed" : "failed";
    const notes = [
      keyMakesTrue(test, writeMode, mergeKey) ? "the key already makes this true" : null,
      COLUMN_TESTS_ON_COLUMNS_TAB && onAColumn(test) ? "also on the Columns tab" : null,
    ].filter(Boolean);
    const at = result && last?.at ? ` at ${shortWhen(last.at)}` : "";
    const lastWords = reading ? (
      <span className="text-ink-muted">…</span>
    ) : !result || draft ? (
      <span className="text-ink-subtle">Not run yet</span>
    ) : result.passed ? (
      <span className="text-ink-muted">Passed{at}</span>
    ) : (
      <span className="text-danger">
        Failed{at} · {brokeWords(test.type, result.failing, "past")}
        {result.sample.length > 0 ? (
          <>
            {" · "}
            <button
              type="button"
              aria-expanded={shown.has(`last:${key}`)}
              className="cursor-pointer border-0 bg-transparent p-0 text-action underline"
              onClick={() => toggle(`last:${key}`)}
            >
              {shown.has(`last:${key}`) ? "Hide the rows" : "Show the rows"}
            </button>
          </>
        ) : null}
      </span>
    );
    const sqlNamed = test.type === "sql" && test.description;
    const menu = readOnly ? null : (
      <Menu
        label={<MoreHorizontal aria-hidden="true" size={16} />}
        ariaLabel={`More for the test ${testText(test)}`}
        align="end"
        triggerClassName="border border-line-control inline-flex size-7 shrink-0 items-center justify-center rounded-control text-ink-muted hover:bg-hover"
        items={[
          { label: "Edit", onSelect: () => open(index, test) },
          ...(mayAdd
            ? [
                {
                  label: "Duplicate",
                  onSelect: () =>
                    open(
                      "new",
                      test.type === "sql" ? { ...test, name: freeName(test.name, tests) } : test,
                    ),
                },
              ]
            : []),
          { label: "Remove", danger: true, separated: true, onSelect: () => remove(index) },
        ]}
      />
    );
    return (
      <li
        key={`${key}-${index}`}
        data-test-row={test.type}
        className="flex min-w-0 items-center gap-3 border-line border-b px-3 py-2"
      >
        <ResultIcon state={state} />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
            <span className="min-w-0 [overflow-wrap:anywhere]">
              <TestSentence test={test} />
            </span>
            {draft ? <DraftMark draft /> : null}
            <span className="sm:hidden">
              <TestKindTag type={test.type} />
            </span>
          </span>
          <span className="text-meta [overflow-wrap:anywhere]">
            {sqlNamed ? (
              <>
                <Code>{test.name}</Code>
                <span className="text-ink-muted"> · </span>
              </>
            ) : null}
            {lastWords}
            {notes.map((note) => (
              <span key={note} className="text-ink-muted">
                {" "}
                · {note}
              </span>
            ))}
          </span>
          {previewed ? (
            <span className="text-meta">
              <PreviewSaid
                type={test.type}
                result={previewed}
                rowsShown={shown.has(`preview:${key}`)}
                onRows={() => toggle(`preview:${key}`)}
              />
            </span>
          ) : null}
          {mine.map((problem) => (
            <p
              key={`${problem.field}:${problem.message}`}
              role="alert"
              className="m-0 flex flex-wrap items-baseline gap-x-2 text-body-sm text-danger"
            >
              {problem.sentence ?? problem.message}
              {readOnly ? null : (
                <Button size="small" variant="quiet" onClick={() => open(index, test)}>
                  Fix the test
                </Button>
              )}
            </p>
          ))}
          {shown.has(`last:${key}`) && result && result.sample.length > 0 ? (
            <div className="pt-2">
              <FailingRows sample={result.sample} columns={result.columns} />
            </div>
          ) : null}
          {shown.has(`preview:${key}`) && previewed && previewed.examples.length > 0 ? (
            <div className="pt-2">
              <FailingRows
                sample={previewed.examples}
                columns={test.type === "sql" ? Object.keys(previewed.examples[0] ?? {}) : undefined}
              />
            </div>
          ) : null}
        </div>
        <span className="max-sm:hidden">
          <TestKindTag type={test.type} />
        </span>
        {menu}
      </li>
    );
  };

  const other = problems.filter(
    (problem) =>
      problem.field === "/body/tests" ||
      ((problem.field ?? "").startsWith("/body/tests/") &&
        !tests.some((_, index) => (problem.field ?? "").startsWith(`/body/tests/${index}`))),
  );

  const content = (
    <section aria-label="Tests" data-model-tests="" className="flex min-w-0 flex-col pb-3">
      <p className="m-0 px-3 pt-2 pb-1 text-meta text-ink-muted">
        Checked after a run writes and before its rows are kept. A failing test keeps the rows from
        before.
      </p>
      {tried ? (
        "failed" in tried ? (
          <div className="px-3 py-1">
            <Notice tone="danger">
              The tests could not run on the preview: {tried.failed} Fix the model's SQL, then run
              them again.
            </Notice>
          </div>
        ) : (
          <p className="m-0 px-3 pb-1 text-meta text-ink-muted" data-preview-scope="">
            On the preview: over the rows you can see
            {windowed
              ? ", and the whole result, not only the window a run reads."
              : ", and the whole result."}{" "}
            A run reads every row.
          </p>
        )
      ) : null}
      {other.map((problem) => (
        <p
          key={`${problem.field}:${problem.message}`}
          role="alert"
          className="m-0 px-3 py-1 text-body-sm text-danger"
        >
          {problem.sentence ?? problem.message}
        </p>
      ))}
      {tests.length === 0 && editing === undefined ? (
        <p className="m-0 flex flex-wrap items-center gap-2 px-3 py-3 text-body-sm">
          <span>No tests yet.</span>
          {mayAdd ? (
            <>
              <span className="text-ink-muted">A test keeps bad rows out:</span>
              {addMenu(
                <>
                  <Plus aria-hidden="true" size={14} /> Test
                </>,
                "Add a test",
              )}
            </>
          ) : null}
        </p>
      ) : (
        <ul aria-label="The model's tests" className="m-0 flex list-none flex-col p-0">
          {tests.map((test, index) =>
            editing && editing.at === index ? (
              <li key={`editing-${editing.key}`}>{editor(index, editing.test, editing.key)}</li>
            ) : (
              row(test, index)
            ),
          )}
        </ul>
      )}
      {editing && editing.at === "new" ? editor("new", editing.test, editing.key) : null}
    </section>
  );

  return { note: testsNote(tests, last), actions, content };
}

/** What each kind tests, beside its name in `+ Test`. */
const kindDetail: Record<ModelTest["type"], string> = {
  not_null: "a column",
  unique: "columns",
  accepted_values: "a list",
  references: "a table",
  sql: "a query",
};

/** A test in SQL's name that no other test has: `paid_not_over_billed_2`. */
function freeName(name: string, tests: readonly ModelTest[]): string {
  const taken = new Set(tests.flatMap((one) => (one.type === "sql" ? [one.name] : [])));
  const base = name.replace(/_\d+$/, "");
  let n = 2;
  while (taken.has(`${base}_${n}`)) n += 1;
  return `${base}_${n}`.slice(0, 63);
}
