/**
 * A derived table's page (#408): what built it, what reads it, its history and its tests. The
 * table's page in Data › Tables draws these beside its rows and its schema when the table is
 * built by a model (`builtBy`), from the table's own detail (`model`, `changedAt`).
 *
 * Runs come from the runner's records (decision 0014). Until a model has run, its table says
 * so, in each place, in the shared words of #402.
 */
import { EmptyState } from "@volvel/ui";
import type { ReactNode } from "react";
import { useLoad } from "../api.ts";
import { DataTable } from "../kit/DataTable.tsx";
import { count, duration, listOf } from "../kit/format.ts";
import { ObjectLink, objectHref } from "../kit/objects.tsx";
import { type OwnedIn, ownedIn } from "../kit/ownership.ts";
import {
  historyWritten,
  type IncrementalReads,
  type ModelRunWindow,
  type ModelStatus,
  ModelStatusPill,
  modelRunState,
  modelStatusOf,
  readersCounted,
  WhyHeld,
  WindowAt,
  WindowRead,
  type WriteMode,
  WriteModeSentence,
} from "../kit/pipelines.tsx";
import { type Reference, UsedBy } from "../kit/references.tsx";
import { Code, OwnershipTag, StatePill } from "../kit/status.tsx";
import { Time } from "../kit/Time.tsx";
import { Link } from "../router.tsx";
import type { ModelTest } from "./model.ts";
import { TestSentence } from "./testWords.tsx";

/** One of a run's tests, as the runner records it. */
export interface DerivedTestResult {
  test: ModelTest;
  passed: boolean;
  failing: number;
  sample: Record<string, unknown>[];
  /** For a SQL test: its SELECT's columns, in order (#629). */
  columns?: string[];
}

/** One run of a derived table's model, as the table's detail lists it (decision 0014, section 1). */
export interface DerivedRun {
  id: string;
  pipelineRunId: string | null;
  status: string;
  /** Null while the pipeline run's record is not read (#401). */
  trigger: string | null;
  from: string | null;
  writeMode: string;
  rows: {
    inserted: number;
    updated: number;
    deleted: number;
    /** A history's versions closed for a change, and for a key no longer given (decision 0020). */
    closed?: number;
    gone?: number;
  } | null;
  tests: DerivedTestResult[];
  /** For a run that read by a column: the window it read and the highest value kept after. */
  window?: ModelRunWindow | null | undefined;
  /** It was a full refresh: it read every row. */
  fullRefresh?: boolean | undefined;
  error: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

/** What a derived table's detail says of the model that builds it. */
export interface DerivedModelFacts {
  writeMode: WriteMode;
  mergeKey: string[];
  /** How it reads only new rows, when it does (decision 0019). */
  incremental?: IncrementalReads | undefined;
  /** For a history: its current versions and its closed ones (decision 0020 §9). */
  versions?: { current: number; closed: number } | undefined;
  /** The grain of its partitions, when it is partitioned, and how many it keeps (decision 0021). */
  partition?: "day" | "week" | "month" | undefined;
  keep?: string | undefined;
  /** For an extract: the data source's table it copies (decision 0018; #527). */
  extract?: { source: string; table: string } | undefined;
  tests: ModelTest[];
  /** Where the model is kept (#489). */
  keptIn?: OwnedIn | undefined;
  /** It has not run here: its rows came with a copy of the workspace (#1182). */
  copied?: boolean | undefined;
  inputsChanged?: boolean | undefined;
  heldSinceCopy?: boolean | undefined;
  heldAfterRename?: boolean | undefined;
  heldForRows?: boolean | undefined;
  runs: DerivedRun[];
}

/** The statuses of a model run that has not ended. */
const LIVE = new Set(["waiting", "queued", "running"]);

/** The run that is going on, and the last one that ended and did something (a skip did nothing). */
export function runsNowAndLast(runs: readonly DerivedRun[]): {
  current: DerivedRun | null;
  last: DerivedRun | null;
} {
  return {
    current: runs.find((run) => LIVE.has(run.status)) ?? null,
    last: runs.find((run) => !LIVE.has(run.status) && run.status !== "skipped") ?? null,
  };
}

/** The model's status, from its runs, by the one rule every pipelines screen uses. */
export function derivedStatus(
  runs: readonly DerivedRun[],
  said: Pick<DerivedModelFacts, "copied" | "inputsChanged" | "heldForRows"> = {},
): {
  status: ModelStatus;
  built: boolean;
} {
  const { current, last } = runsNowAndLast(runs);
  return {
    status: modelStatusOf({ current, last, ...said }),
    built:
      said.copied === true ||
      said.heldForRows === true ||
      runs.some((run) => run.status === "succeeded"),
  };
}

/** What a trigger and where it came from say: "By hand, from the CLI", "On its schedule". */
export function startedBy(run: Pick<DerivedRun, "trigger" | "from">): string {
  const from =
    run.from === "cli"
      ? "the CLI"
      : run.from === "api"
        ? "the API"
        : run.from === "assistant"
          ? "the assistant"
          : run.from === "console"
            ? "the console"
            : null;
  switch (run.trigger) {
    case "schedule":
      return "On its schedule";
    case "inputs":
      return "Its inputs changed";
    case "retry":
      return from ? `A retry, from ${from}` : "A retry";
    case null:
      return from ? `From ${from}` : "";
    default:
      return from ? `By hand, from ${from}` : "By hand";
  }
}

/** "1,204 new, 18 changed, 3 removed": what a run wrote, by kind, the kinds it wrote. */
export function rowsWritten(
  rows:
    | {
        inserted: number | null;
        updated: number | null;
        deleted: number | null;
        closed?: number | null | undefined;
        gone?: number | null | undefined;
      }
    | null
    | undefined,
): string {
  if (!rows) return "Nothing written";
  // Counted by the plan, then rolled back: its tests failed (#494).
  if (rows.inserted === null || rows.updated === null || rows.deleted === null) {
    return "Nothing was kept";
  }
  // A history's run opens and closes versions: said as its run page says it.
  if (typeof rows.closed === "number" || typeof rows.gone === "number") {
    return historyWritten({
      inserted: rows.inserted,
      updated: rows.updated,
      closed: rows.closed ?? 0,
      gone: rows.gone ?? 0,
    });
  }
  const parts = [
    rows.inserted > 0 ? `${count(rows.inserted)} new` : "",
    rows.updated > 0 ? `${count(rows.updated)} changed` : "",
    rows.deleted > 0 ? `${count(rows.deleted)} removed` : "",
  ].filter(Boolean);
  return parts.length === 0 ? "No row changed" : listOf(parts);
}

/** A key a test is known by, the same in the model and in a run's results. */
const testKey = (test: ModelTest) => JSON.stringify(test);

/**
 * The header's facts: its status with what readers see, when its rows last changed, the model
 * that built it and where that is kept, and what reads it.
 */
export function DerivedFacts({
  root,
  link,
  table,
}: {
  root: string;
  link: string;
  table: {
    name: string;
    builtBy: string;
    managedIn: string;
    changedAt?: string | null | undefined;
    model?: DerivedModelFacts | undefined;
  };
}) {
  const runs = table.model?.runs ?? [];
  const { status, built } = derivedStatus(runs, table.model);
  const readers = useLoad<{ items: Reference[] }>(
    `${root}/references?${new URLSearchParams({ kind: "table", name: table.name })}`,
  );
  const items = readers.data?.items ?? [];
  return (
    <section aria-label="About this derived table" className="min-w-0">
      {/* Label and value side by side at every width, so the rows keep the room below. On a
          phone it says the status and the model only (the owner's "status and history" for
          phones): when the rows last changed is in History, and what reads it in Schema. */}
      <dl className="m-0 grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-body-sm sm:gap-x-6">
        <dt className="text-ink-subtle">Status</dt>
        <dd className="m-0 min-w-0">
          {/* One held for its rows has had no run, and the sentence below says all there is. */}
          <ModelStatusPill status={status} built={built} explain={!table.model?.heldForRows} />
          <WhyHeld of={table.model} />
        </dd>
        <div className="hidden sm:contents">
          <dt className="text-ink-subtle">Rows last changed</dt>
          <dd className="m-0 min-w-0">
            <ChangedAt at={table.changedAt} />
          </dd>
        </div>
        {/* The rows tab says why its rows are not changed here (`derivedNote`): this names the model. */}
        <dt className="text-ink-subtle">Built by</dt>
        <dd className="m-0 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <ObjectLink
            link={link}
            kind="model"
            path={table.builtBy}
            className="min-w-0 font-mono text-code [overflow-wrap:anywhere]"
          >
            {table.builtBy}
          </ObjectLink>
          <OwnershipTag place={ownedIn(table.managedIn, table.model?.keptIn)} />
        </dd>
        <div className="hidden sm:contents">
          <dt className="text-ink-subtle">Read by</dt>
          <dd className="m-0 flex min-w-0 flex-col gap-0.5">
            {items.length > 0 ? <span>{readersCounted(items.map((one) => one.by))}</span> : null}
            <UsedBy
              uses={items}
              link={link}
              all={`${link}/tables/${table.name}?view=definition&at=readers`}
              failed={Boolean(readers.error)}
              loaded={Boolean(readers.data)}
            />
          </dd>
        </div>
      </dl>
    </section>
  );
}

/** When a table's rows last changed, from its change mark, or that they have not. */
function ChangedAt({ at }: { at: string | null | undefined }) {
  return at ? (
    <Time value={at} mode="ago" />
  ) : (
    <span className="text-ink-muted">Not since it was made</span>
  );
}

/** The runs that wrote the table: one row each, newest first, with what each wrote by kind. */
export function DerivedHistory({
  link,
  builtBy,
  model,
  changedAt,
}: {
  link: string;
  builtBy: string;
  model: DerivedModelFacts | undefined;
  changedAt?: string | null | undefined;
}) {
  const runs = model?.runs ?? [];
  return (
    <section aria-labelledby="derived-history" className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h2 id="derived-history" className="m-0 text-title font-semibold">
          History
        </h2>
        <p className="m-0 max-w-measure text-ink-muted">
          {model ? (
            // What the last run that ended wrote, as the graph's drawer says it: a table whose
            // runs ended is never "Not run yet" (#494).
            <WriteModeSentence
              mode={model.writeMode}
              keys={model.mergeKey}
              reads={model.incremental}
              stored={model.partition}
              last={runs.find((run) => run.finishedAt)?.rows ?? null}
              ran={runs.some((run) => run.finishedAt)}
              copies={model.extract !== undefined}
            />
          ) : null}{" "}
          Each run of the model writes its rows in one step: readers see the rows of the last good
          run until the next one ends.
        </p>
        <p className="m-0 text-body-sm">
          <span className="text-ink-subtle">Rows last changed:</span> <ChangedAt at={changedAt} />
        </p>
        {model ? <ReadAndKept model={model} /> : null}
      </div>
      <DataTable<DerivedRun>
        variant="static"
        framed
        label="Runs that wrote this table"
        rows={runs}
        rowKey={(run) => run.id}
        empty={
          model?.copied ? (
            <EmptyState title="Not run here yet">
              The rows of this table came with the copy of this workspace. The model{" "}
              <Code wrap>{builtBy}</Code> has not run here. Each run will be listed here, with the
              rows it added, changed and removed, and how its tests went.
            </EmptyState>
          ) : model?.heldForRows ? (
            <EmptyState title="Not run yet">
              The table had rows before the first run of the model <Code wrap>{builtBy}</Code>. Each
              run will be listed here, with the rows it added, changed and removed, and how its
              tests went.
            </EmptyState>
          ) : (
            <EmptyState title="Never built">
              The model <Code wrap>{builtBy}</Code> has not run yet, so nothing has written this
              table and readers see it empty. Each run will be listed here, with the rows it added,
              changed and removed, and how its tests went.
            </EmptyState>
          )
        }
        columns={[
          {
            header: "Run",
            cell: (run) => (
              <span className="flex flex-col gap-1">
                <StatePill state={modelRunState(run.status)} />
                {run.error ? (
                  <span className="text-meta text-danger [overflow-wrap:anywhere]">
                    {run.error}
                  </span>
                ) : null}
              </span>
            ),
          },
          {
            header: "Started",
            cell: (run) => (
              <span className="flex flex-col">
                {/* The run's page (#406), on this model's run. */}
                {run.pipelineRunId ? (
                  <Link
                    to={`${link}/pipeline-runs/${run.pipelineRunId}/models/${run.id}`}
                    className="text-action underline"
                  >
                    <Time value={run.startedAt ?? run.createdAt} mode="ago" />
                  </Link>
                ) : (
                  <Time value={run.startedAt ?? run.createdAt} mode="ago" />
                )}
                <span className="text-meta text-ink-muted">{startedBy(run)}</span>
              </span>
            ),
          },
          {
            header: "Rows written",
            cell: (run) => rowsWritten(run.rows),
          },
          // Which rows each run read, for a model that reads only new rows (decision 0019 §7).
          ...(model?.incremental
            ? [
                {
                  header: "Read",
                  priority: 3 as const,
                  cell: (run: DerivedRun) =>
                    run.window ? (
                      <WindowRead window={run.window} full={run.fullRefresh === true} />
                    ) : (
                      ""
                    ),
                },
              ]
            : []),
          {
            header: "Tests",
            priority: 2,
            cell: (run) => testsSaid(run.tests),
          },
          {
            header: "Took",
            priority: 3,
            align: "end",
            cell: (run) =>
              run.startedAt && run.finishedAt
                ? duration(new Date(run.finishedAt).getTime() - new Date(run.startedAt).getTime())
                : "",
          },
        ]}
      />
      {runs.length > 0 ? (
        <p className="m-0 text-body-sm text-ink-muted">
          The newest {runs.length === 1 ? "run" : `${count(runs.length)} runs`}. Every run of{" "}
          <Code wrap>{builtBy}</Code> is in the run log, under Operate.{" "}
          <Link className="text-action underline" to={`${link}/runs`}>
            Open the run log
          </Link>
        </p>
      ) : null}
    </section>
  );
}

/**
 * What an incremental model's last good run read and the highest value it kept (decision 0019
 * §7), and a history's versions, current and closed (decision 0020 §9): said under the table's
 * history, in the words of a run's page.
 */
function ReadAndKept({ model }: { model: DerivedModelFacts }) {
  const read = model.runs.find((run) => run.status === "succeeded" && run.window);
  const lines: { label: string; value: ReactNode }[] = [];
  if (model.incremental) {
    lines.push({
      label: "Last read",
      value:
        read?.window && read.window.by === model.incremental.by ? (
          <WindowRead window={read.window} full={read.fullRefresh === true} />
        ) : (
          <span className="text-ink-muted">
            No run has read by {model.incremental.by} yet: its next run reads every row.
          </span>
        ),
    });
    if (read?.window && read.window.by === model.incremental.by) {
      lines.push({
        label: "Highest kept",
        value: read.window.watermark ? (
          <WindowAt value={read.window.watermark} />
        ) : (
          <span className="text-ink-muted">None: no row has a value of {read.window.by}</span>
        ),
      });
    }
  }
  if (model.versions) {
    lines.push({
      label: "Versions",
      value: `${count(model.versions.current)} current, ${count(model.versions.closed)} closed`,
    });
  }
  if (lines.length === 0) return null;
  return (
    <dl
      aria-label="What it reads and keeps"
      className="m-0 grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-body-sm"
    >
      {lines.map((line) => (
        <div key={line.label} className="contents">
          <dt className="text-ink-subtle">{line.label}</dt>
          <dd className="m-0 min-w-0">{line.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** "3 passed", "1 of 3 failed", or nothing for a run that ran none. */
export function testsSaid(tests: readonly DerivedTestResult[]): string {
  if (tests.length === 0) return "";
  const failed = tests.filter((one) => !one.passed).length;
  return failed === 0
    ? `${count(tests.length)} passed`
    : `${count(failed)} of ${count(tests.length)} failed`;
}

/**
 * Each test the model holds its rows to, with how it went in the last run that ran tests and a
 * few of the rows that failed it.
 */
export function DerivedTests({
  link,
  builtBy,
  model,
}: {
  link: string;
  builtBy: string;
  model: DerivedModelFacts | undefined;
}) {
  const tests = model?.tests ?? [];
  const runs = model?.runs ?? [];
  // The last run that got as far as its tests: a failed or blocked run never ran them.
  const tested = runs.find((run) => run.tests.length > 0);
  const results = new Map((tested?.tests ?? []).map((one) => [testKey(one.test), one]));
  const editAt = objectHref(link, "model", builtBy);
  return (
    <section aria-labelledby="derived-tests" className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h2 id="derived-tests" className="m-0 text-title font-semibold">
          Tests
        </h2>
        <p className="m-0 max-w-measure text-ink-muted">
          A run checks its rows against these before they are kept. When one fails, the run keeps
          nothing and readers keep the rows of the last good run.
          {tested?.finishedAt ? (
            <>
              {" "}
              Results of the run that ended <Time value={tested.finishedAt} mode="ago" />.
            </>
          ) : null}
        </p>
      </div>
      {tests.length === 0 ? (
        <EmptyState
          title="No tests"
          action={
            <Link className="text-action underline" to={editAt}>
              Add a test to the model
            </Link>
          }
        >
          The model <Code wrap>{builtBy}</Code> holds its rows to no test. A test can say a column
          is never empty, is unique, is one of a list, or is found in another table, or hold the
          rows to a rule written in SQL.
        </EmptyState>
      ) : (
        <ul aria-label="Tests" className="m-0 flex list-none flex-col gap-2 p-0">
          {tests.map((test) => (
            <TestResultItem key={testKey(test)} test={test} result={results.get(testKey(test))} />
          ))}
        </ul>
      )}
    </section>
  );
}

/**
 * One test, with how it went and a few of the rows that failed it: a derived table's Tests, and
 * a model run's page (#406), say a test's result the same way.
 */
export function TestResultItem({
  test,
  result,
}: {
  test: ModelTest;
  /** How it went, or nothing when no run has run it. */
  result: DerivedTestResult | undefined;
}) {
  return (
    <li className="flex min-w-0 flex-col gap-2 rounded-panel border border-line px-4 py-3">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        {/* The test as the model's Tests tab says it (#683); a test in SQL with a description has its name under it. */}
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className="min-w-0 [overflow-wrap:anywhere]">
            <TestSentence test={test} />
          </span>
          {test.type === "sql" && test.description ? (
            <span className="text-meta text-ink-muted">
              <Code wrap>{test.name}</Code>
            </span>
          ) : null}
        </span>
        {result ? (
          <StatePill
            state={result.passed ? "succeeded" : "tests_failing"}
            detail={
              result.passed
                ? undefined
                : `${count(result.failing)} ${result.failing === 1 ? "row" : "rows"}`
            }
          >
            {result.passed ? "Passed" : "Failed"}
          </StatePill>
        ) : (
          <StatePill state="never_built">Not run yet</StatePill>
        )}
      </div>
      {test.type === "sql" ? (
        <details className="min-w-0">
          <summary className="cursor-pointer text-meta">The rule's SQL</summary>
          <pre className="m-0 mt-2 whitespace-pre-wrap rounded-control border border-line bg-sunken p-3 font-mono text-code [overflow-wrap:anywhere]">
            {test.sql}
          </pre>
        </details>
      ) : null}
      {result && !result.passed && result.sample.length > 0 ? (
        <>
          {test.type === "sql" ? (
            <p className="m-0 text-body-sm text-ink-muted">
              {result.failing > result.sample.length
                ? `The first ${count(result.sample.length)} of the ${count(result.failing)} rows its SELECT gave.`
                : `The ${result.failing === 1 ? "row" : `${count(result.failing)} rows`} its SELECT gave.`}
            </p>
          ) : null}
          <FailingRows sample={result.sample} columns={result.columns} />
        </>
      ) : null}
    </li>
  );
}

/** The columns every table has: shown after the model's own, which say why a row failed. */
const SYSTEM_COLUMNS = new Set(["id", "created_at", "updated_at"]);

/**
 * A few of the rows that failed a test, as a small table of their columns: for a basic test, the
 * model's own first, then the ones every table has, six at most; for a SQL test, its SELECT's.
 */
export function FailingRows({
  sample,
  columns: given,
}: {
  sample: Record<string, unknown>[];
  /** A SQL test's columns, in the order its SELECT gives them (#629). */
  columns?: string[] | undefined;
}) {
  const all = [...new Set(sample.flatMap((row) => Object.keys(row)))];
  // A SQL test's columns are the ones its SELECT chose to say why a row breaks the rule: each is
  // shown at every width, eight at most. A basic test's are the model's own, then the ones every
  // table has, six at most, the third on from a tablet up.
  const columns = given
    ? given.slice(0, 8)
    : [
        ...all.filter((name) => !SYSTEM_COLUMNS.has(name)),
        ...all.filter((name) => SYSTEM_COLUMNS.has(name)),
      ].slice(0, 6);
  const said = (value: unknown) =>
    value === null || value === undefined
      ? "empty"
      : typeof value === "object"
        ? JSON.stringify(value)
        : String(value);
  const table = (
    <DataTable<{ at: number; row: Record<string, unknown> }>
      variant="static"
      framed
      label="Rows that failed"
      rows={sample.map((row, at) => ({ at, row }))}
      rowKey={(one) => String(one.at)}
      empty={null}
      columns={columns.map((name, index) => ({
        key: name,
        header: name,
        ...(index > 1 && !given ? { priority: 2 as const } : {}),
        cell: (one) => (
          <span className="font-mono text-code [overflow-wrap:anywhere]">
            {said(one.row[name])}
          </span>
        ),
      }))}
    />
  );
  if (!given) return <div className="min-w-0 overflow-x-auto">{table}</div>;
  // On a phone, a SQL test's rows are a list, each row its columns and values, so that no column
  // the rule is about is dropped or cut.
  return (
    <>
      <ul aria-label="Rows that failed" className="m-0 flex list-none flex-col gap-1 p-0 sm:hidden">
        {sample.map((row, at) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: a sample row has no key but its place
          <li key={at}>
            <dl className="m-0 flex flex-wrap gap-x-4 gap-y-0.5 rounded-control border border-line px-3 py-2">
              {columns.map((name) => (
                <div key={name} className="flex min-w-0 gap-1.5">
                  <dt className="text-ink-muted">{name}</dt>
                  <dd className="m-0 min-w-0 font-mono text-code [overflow-wrap:anywhere]">
                    {said(row[name])}
                  </dd>
                </div>
              ))}
            </dl>
          </li>
        ))}
      </ul>
      <div className="hidden min-w-0 overflow-x-auto sm:block">{table}</div>
    </>
  );
}
