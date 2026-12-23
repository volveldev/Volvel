import {
  CompiledQuery,
  type DataStore,
  isDatabaseAway,
  isPoolTimeout,
  type LandingColumn,
  type ModelRunReads,
  type ModelRunStatus,
  newId,
  sql,
} from "@volvel/db";
import {
  HISTORY_COLUMNS,
  isCodeModel,
  isExtractModel,
  keepParts,
  MODEL_KIND,
  MODEL_SQL_TEST_SAMPLE,
  type ModelBody,
  type ModelPartitionGrain,
  type ModelTest,
  type ModelWriteMode,
} from "@volvel/manifest";
import {
  type CheckedQuery,
  holdQuery,
  incrementalLookback,
  type Lookback,
  QueryRefused,
} from "@volvel/sql";
import type { Trx } from "../audit.js";
import {
  firstKeptDay,
  partitionEnd,
  partitionOf,
  partitionsBetween,
  partitionWords,
  rangeOf,
  type Slice,
  slicesOf,
  sliceWords,
  wholeSlice,
} from "../backfill.js";
import { HttpError } from "../errors.js";
import { publishPlatformEvent } from "../flows/events.js";
import type { Kernel } from "../kernel.js";
import { resolveResource } from "../resolve.js";
import { currentColumnOf, loadCatalog, workspaceSchema } from "./apply.js";
import { rebuiltSelect, rebuiltTest } from "./derived.js";
import { clearLanding, type LandedRows, stagingName } from "./landing.js";
import { changeMarks } from "./marks.js";
import type { CatalogTable } from "./plan.js";

/**
 * The run of one model (decision 0012, #400): its SELECT checked again, its result written into
 * its derived table by a statement the platform builds, and its tests run on what it wrote, all
 * in one transaction on the model pool. A test that fails, a key the SELECT repeats, a run over
 * the size or time it may take: each rolls the transaction back, so readers keep the rows there
 * were. A run that changed the table sends one `platform/table-changed` event.
 *
 * What starts a run, the order runs go in, the queue and the pipeline run that groups them are
 * #401's: it makes a `model_run` row (`createModelRun`) and calls `runModel` with its ID, once,
 * from wherever it takes the job. `runModel` never throws for a run that went wrong: it records
 * how, and returns the record.
 */

/** How long a statement of a run waits for a lock (a deploy changing an input), as a flow's run does. */
const LOCK_TIMEOUT_MS = 15_000;
/** How long a claim outlives the statement it was signed for, for clocks that differ. */
const CLAIM_SECONDS = 300;
/** How many rows that broke a test, or keys a SELECT repeats, a run keeps to show. */
const SAMPLE = 5;

/** A name in SQL the platform writes: from the catalog, quoted. */
const q = (name: string) => `"${name.replaceAll('"', '""')}"`;

/** What a run says of one test: whether it held, and a few of the rows that broke it. */
export interface ModelTestResult {
  test: ModelTest;
  passed: boolean;
  /** How many rows broke it; for `unique`, how many values are held by more than one row. */
  failing: number;
  /**
   * Up to five of them, by the derived table's column names. For `unique`, each value and how many
   * rows hold it. For a SQL test, up to 20 of the rows its SELECT gave, by its column names (#629).
   */
  sample: Record<string, unknown>[];
  /** For a SQL test that failed: its SELECT's columns, in order, as a JSON object keeps none. */
  columns?: string[];
}

/** Why a run stopped without keeping what it wrote, said for a person. */
export class RunStopped extends Error {
  constructor(
    readonly status: Extract<ModelRunStatus, "failed" | "tests_failed" | "cancelled">,
    readonly code: string,
    message: string,
    readonly tests?: ModelTestResult[],
    /** What the plan counted before the write was rolled back: kept so a run's page can say it. */
    readonly counted?: { given: number; read: Record<string, number> },
  ) {
    super(message);
  }
}

/** What the write did, counted by Postgres. */
interface Written {
  given: number;
  inserted: number;
  updated: number;
  deleted: number;
  /** A history's versions closed for a change, and for a key no longer given (decision 0020 §8). */
  closed?: number;
  gone?: number;
  read: Record<string, number>;
  tests: ModelTestResult[];
}

export interface NewModelRun {
  workspaceId: string;
  /** The model's path, which is its derived table's. */
  path: string;
  /** The pipeline run it is part of (#401). */
  pipelineRunId?: string | null;
  /** Its place in the pipeline run's order. */
  position?: number;
  /** `waiting` until the models it reads have run (#401); `queued` to run when asked. */
  status?: "waiting" | "queued";
}

/**
 * How a run of the model reads and writes, as its definition says now (#625): kept on the run, so
 * its page says what it did, not what the model says later. A full refresh writes as a replace,
 * so it has no key, except a history's (decision 0020 §11). Only a SQL model is partitioned
 * (decision 0021): an extract's and a code model's rows are landed whole.
 */
export function runReadsOf(body: ModelBody, mode: ModelWriteMode): ModelRunReads {
  return {
    key: mode === "merge" || mode === "history" ? [...(body.mergeKey ?? [])] : [],
    by: body.incremental?.by ?? null,
    lookback: body.incremental?.lookback ?? null,
    partition: body.sql !== undefined && body.incremental && body.partition ? body.partition : null,
  };
}

/** Records a run of a deployed model, to be run by `runModel`. Refused for a model not deployed. */
export async function createModelRun(kernel: Kernel, run: NewModelRun): Promise<string> {
  // Followed through a rename, as a script's or a flow's path is: the run is of the model as it is now.
  const found = await resolveResource(kernel.db, run.workspaceId, run.path, { kind: MODEL_KIND });
  if (!found) {
    throw new HttpError(404, "not_found", `The workspace has no model "${run.path}" deployed.`);
  }
  const model = found.resource;
  const id = newId();
  await kernel.db
    .insertInto("model_run")
    .values({
      id,
      tenant_id: model.tenant_id,
      workspace_id: run.workspaceId,
      pipeline_run_id: run.pipelineRunId ?? null,
      resource_id: model.id,
      model_path: model.path,
      model_key: model.key,
      table_path: model.path,
      position: run.position ?? 0,
      status: run.status ?? "queued",
      job_id: null,
      waiting_for: null,
      write_mode: (model.body as unknown as ModelBody).writeMode ?? "replace",
      reads: JSON.stringify(
        runReadsOf(
          model.body as unknown as ModelBody,
          (model.body as unknown as ModelBody).writeMode ?? "replace",
        ),
      ),
      statement: null,
      started_at: null,
      finished_at: null,
    })
    .execute();
  return id;
}

/**
 * Runs a model run that is waiting or queued, and records how it ended. Returns the record.
 * One that has already started or ended is returned as it is: a job delivered twice runs once.
 *
 * With `landed`, the run's rows are the ones a worker landed in that session (decision 0016 §5),
 * not its SELECT's: the run is already running (its work was the worker's), and the session,
 * committed, is taken for the write once. Its staged rows are dropped once the write has ended.
 */
export async function runModel(kernel: Kernel, runId: string, landed?: { session: string }) {
  const record = () =>
    kernel.db.selectFrom("model_run").selectAll().where("id", "=", runId).executeTakeFirstOrThrow();
  let session: LandedRows | undefined;
  if (landed) {
    session = (await kernel.db
      .updateTable("landing_session")
      .set({ status: "writing" })
      .where("id", "=", landed.session)
      .where("model_run_id", "=", runId)
      .where("status", "=", "committed")
      .returningAll()
      .executeTakeFirst()) as LandedRows | undefined;
    if (!session) return record();
  }
  const started = await kernel.db
    .updateTable("model_run")
    .set({ status: "running", started_at: sql`coalesce(started_at, now())` })
    .where("id", "=", runId)
    .where("status", "in", session ? ["waiting", "queued", "running"] : ["waiting", "queued"])
    .returningAll()
    .executeTakeFirst();
  if (!started) {
    // Ended while its rows waited (a cancel): they are not written.
    if (session) await clearLanding(kernel, session, "dropped").catch(() => undefined);
    return record();
  }
  let outcome: {
    status: ModelRunStatus;
    written?: Written;
    error?: { code: string; message: string };
    tests?: ModelTestResult[];
    counted?: { given: number; read: Record<string, number> };
  };
  let store: DataStore | undefined;
  let table: CatalogTable | undefined;
  let prepared: Prepared | undefined;
  try {
    store = await kernel.data.forTenant(started.tenant_id);
    prepared = await prepare(kernel, store, started, session);
    table = prepared.table;
    await kernel.db
      .updateTable("model_run")
      .set({
        statement: prepared.statement,
        // Landed rows' inputs were marked when their code was queued (decision 0017 §3).
        ...(session
          ? {}
          : { input_marks: JSON.stringify(prepared.marks), model_version: prepared.version }),
        write_mode: prepared.mode,
        reads: JSON.stringify(prepared.reads),
      })
      .where("id", "=", runId)
      .execute();
    const written = await write(kernel, store, prepared, async (pid) => {
      await kernel.db
        .updateTable("model_run")
        .set({ backend_pid: pid })
        .where("id", "=", runId)
        .execute();
    });
    outcome = { status: "succeeded", written, tests: written.tests };
  } catch (error) {
    if (prepared?.committing && commitUnknown(error)) {
      // The rows may be there. The run goes on until its database has said (`finishLostModelRun`),
      // so no other run of the model writes meanwhile. What it staged is kept as long.
      kernel.log.warn({ err: error, modelRun: runId }, "a model run lost the answer to its commit");
      const { ran } = prepared;
      return kernel.db
        .updateTable("model_run")
        .set({
          backend_pid: null,
          error: JSON.stringify(asking("connection")),
          ...(ran ? { statement: ran.statement, write_mode: ran.mode, window_by: ran.by } : {}),
          ...(ran ? { window_from: ran.from } : {}),
          ...(ran?.to !== undefined ? { window_to: ran.to } : {}),
        })
        .where("id", "=", runId)
        .returningAll()
        .executeTakeFirstOrThrow();
    }
    const known = error instanceof RunStopped ? error : interrupted(error);
    if (known) {
      if (known !== error)
        kernel.log.warn({ err: error, modelRun: runId }, "a model run was interrupted");
      outcome = {
        status: known.status,
        error: { code: known.code, message: known.message },
        ...(known.tests ? { tests: known.tests } : {}),
        ...(known.counted ? { counted: known.counted } : {}),
      };
    } else {
      kernel.log.error({ err: error, modelRun: runId }, "a model run failed unexpectedly");
      outcome = {
        status: "failed",
        error: {
          code: "internal",
          message: `The run stopped on an error of Volvel's own: ${(error as Error).message}`,
        },
      };
    }
  }
  if (session) {
    // The staged rows are not needed whether the write was kept or not: a write that failed is
    // not tried again from them (decision 0016, owner's decision 3).
    await clearLanding(
      kernel,
      session,
      outcome.status === "succeeded" ? "written" : "failed",
      outcome.error,
    ).catch((error) => kernel.log.warn({ err: error }, "a landing session could not be cleared"));
  }
  const written = outcome.written;
  // Rows read and given are what the plan counted. When tests failed, nothing was kept, so
  // nothing is counted as written.
  let counted = written ?? outcome.counted;
  // What it read, once the write's transaction knew: kept for a run that stopped after too.
  const ran = prepared?.ran;
  // Landed rows were read by the worker's code: what it read is what its table calls returned,
  // counted as they were made (decision 0017 §3).
  if (session && counted) {
    counted = {
      ...counted,
      read: Object.fromEntries(
        Object.entries(started.rows_read ?? {}).map(([path, rows]) => [path, Number(rows)]),
      ),
    };
  }
  const finishedAt = new Date();
  // The run's end and, for a partitioned model, each partition it covered, in one transaction.
  const finished = await kernel.db.transaction().execute(async (trx) => {
    const ended = await trx
      .updateTable("model_run")
      .set({
        status: outcome.status,
        finished_at: finishedAt,
        backend_pid: null,
        rows_given: counted?.given ?? null,
        rows_inserted: written?.inserted ?? null,
        rows_updated: written?.updated ?? null,
        rows_deleted: written?.deleted ?? null,
        rows_closed: written?.closed ?? null,
        rows_gone: written?.gone ?? null,
        rows_read: counted ? JSON.stringify(counted.read) : null,
        tests: outcome.tests ? JSON.stringify(outcome.tests) : null,
        error: outcome.error ? JSON.stringify(outcome.error) : null,
        ...(ran
          ? {
              statement: ran.statement,
              write_mode: ran.mode,
              window_by: ran.by,
              window_from: ran.from,
              ...(ran.to !== undefined ? { window_to: ran.to } : {}),
              watermark: ran.watermark,
            }
          : {}),
      })
      .where("id", "=", runId)
      .returningAll()
      .executeTakeFirstOrThrow();
    if (prepared) await recordPartitions(trx, prepared, outcome.status, finishedAt);
    return ended;
  });
  const changed =
    written &&
    written.inserted +
      written.updated +
      written.deleted +
      (written.closed ?? 0) +
      (written.gone ?? 0);
  if (written && store && table && changed) {
    // Dead rows a replace leaves are autovacuum's; the planner's figures are brought up to date
    // now, so the models and queries that read the table next are planned for what it holds.
    await sql`analyze ${sql.id(workspaceSchema(started.workspace_id), table.physicalName)}`
      .execute(store.owner)
      .catch((error) => kernel.log.warn({ err: error }, "a derived table could not be analyzed"));
    await publishPlatformEvent(kernel, {
      tenantId: started.tenant_id,
      workspaceId: started.workspace_id,
      name: "platform/table-changed",
      payload: {
        table: started.table_path,
        model: started.model_path,
        run: runId,
        mode: finished.write_mode,
        inserted: written.inserted,
        updated: written.updated,
        deleted: written.deleted,
        ...(written.closed !== undefined ? { closed: written.closed } : {}),
        ...(written.gone !== undefined ? { gone: written.gone } : {}),
      },
      sourceId: runId,
      depth: 0,
    }).catch((error) =>
      kernel.log.error({ err: error }, "a platform event could not be published"),
    );
  }
  return finished;
}

/** A column the run writes: its name in the SELECT and the table, and its type as Postgres writes it. */
interface WrittenColumn {
  name: string;
  physical: string;
  type: string;
}

/** How a history model's run keeps versions (decision 0020): the columns, read from its catalog. */
interface History {
  /** The three columns the platform writes. */
  from: WrittenColumn;
  to: WrittenColumn;
  current: WrittenColumn;
  /** The columns whose change opens a version, and the others, changed in place. */
  tracked: WrittenColumn[];
  untracked: WrittenColumn[];
  /** The column that dates a change; the run's time when there is none. */
  at?: WrittenColumn;
  /** Whether a key the SELECT no longer gives is closed: a full read with `gone: close`. */
  gone: boolean;
  /** The query that finds a few changes dated before the version they would close. */
  early?: string;
}

/**
 * How an incremental model reads (decision 0019): past the highest value of `by` its table holds,
 * less the lookback, to when the run starts. A run whose table is empty reads every row up to
 * then (decision 0034).
 */
interface Incremental {
  by: WrittenColumn;
  lookback: Lookback;
  /** The statement of a run that reads a window: its bounds are `$1` and, but for an integer, `$2`. */
  statement: string;
  insert: string;
  /** A replace's delete of the rows of the window, before the insert. */
  remove?: string;
  /** The SELECT with its window, as a merge's repeated keys are looked for in it. */
  select: string;
  /** A backfill's slice: the window is the slice, with no lookback (decision 0019 §6). */
  slice?: Slice;
  /** A history's versions as a window keeps them: it never closes a key it does not read. */
  history?: History;
  /**
   * An extract's window, read by its worker (decision 0019 §9): its lower bound was set when the
   * read was asked for, and its rows are the landed ones, so its insert and SELECT take no bound
   * and only the delete of a replace takes `$1`.
   */
  fixed?: { from: string; to?: string };
}

/** What a run did read, known once its transaction has read the table's highest value. */
interface Ran {
  statement: string;
  mode: ModelWriteMode;
  /** The column an incremental model reads by. */
  by: string | null;
  /** The window's bounds, as Postgres writes the type of `by`. Null for no bound. */
  from: string | null;
  /** Left as recorded when undefined: an extract's is the snapshot's high mark, its worker's to say. */
  to: string | null | undefined;
  /** The highest value of `by` the table held after the write. */
  watermark: string | null;
  /**
   * A partitioned model's (decision 0021 §5): the partitions its window covers, by their first
   * days, known once the window is; for a read of every row, those it wrote, known after.
   */
  partitions?: string[];
  /** A replace's: the last partition whose time has come. It keeps no row after it. */
  lastPartition?: string;
  /** The rows of each partition it covers after the write, counted in its transaction. */
  counts?: Map<string, number>;
  /** It replaced the whole table: a partition it did not write has no rows now. */
  whole?: boolean;
}

/** How a partitioned model's run cuts its table (decision 0021). */
interface Partitioned {
  grain: ModelPartitionGrain;
  /** With `keep`: the first day kept. The rows before it are deleted at each run. */
  firstKept?: string;
}

interface Prepared {
  /** The model run, named in the write's own transaction (decision 0014 §3). */
  runId: string;
  /** Set once every statement of the write is done: only the commit is left. */
  committing?: boolean;
  /** How it reads and writes, as the definition it runs says (#625), kept on the run. */
  reads: ModelRunReads;
  workspaceId: string;
  /**
   * How it writes when it reads every row: a full refresh replaces, whatever the model's mode,
   * but a history's, which is a full read written as history (decision 0020 §6).
   */
  mode: ModelWriteMode;
  table: CatalogTable;
  catalog: CatalogTable[];
  /** What a read of every row writes: the SELECT, without the rows that wait for their time. */
  select: string;
  /** The workspace tables it reads, by name. None for landed rows: the worker read them. */
  inputs: string[];
  /** The columns the SELECT gives, as the table has them: a history's own three are not among them. */
  columns: WrittenColumn[];
  /** Every column of the table, a history's own three too: what a test may name. */
  every: WrittenColumn[];
  key: WrittenColumn[];
  /**
   * The columns the table holds one row (or one current version) for: the key, and a merge's under
   * a full refresh too, which writes as a replace but still cannot repeat it.
   */
  unique: WrittenColumn[];
  history?: History;
  tests: ModelTest[];
  /** The statement the platform built, without the plan that counts what it did. */
  statement: string;
  insert: string;
  marks: Record<string, number>;
  /** The version of the model it was prepared from. */
  version: number;
  /** For an incremental model, unless the run is a full refresh. */
  incremental?: Incremental;
  /** The run was asked to read every row and replace the table (decision 0019 §5). */
  full: boolean;
  /** Its rows are a worker's, landed: a code model's or an extract's (decision 0016). */
  landed: boolean;
  /** An incremental model's `by`, under a full refresh too: its highest value is recorded after the write. */
  by?: WrittenColumn;
  /**
   * `by` is a time or a day, so a row past the run's start waits (decision 0034), and a read of
   * every row takes that upper bound as its `$1`. An integer has none.
   */
  waits: boolean;
  /** The upper bound an extract's read was asked with, before its snapshot. */
  askedTo?: string;
  /** A partitioned model's grain, and what it keeps (decision 0021). */
  partition?: Partitioned;
  /** Where its partitions are recorded: the model's resource, and the run's pipeline run. */
  tenantId: string;
  resourceId: string;
  pipelineRunId: string | null;
  /** Set by the write's transaction: what the run read. */
  ran?: Ran;
}

/** A model as deployed, its derived table, and the columns a run writes into it. */
export interface ModelTarget {
  path: string;
  /** The version of the model this is. */
  version: number;
  body: ModelBody;
  catalog: CatalogTable[];
  table: CatalogTable;
  /** The columns the rows give: a history's own three are the platform's, and not among them. */
  columns: WrittenColumn[];
  /** Every column of the table, a history's own three too. */
  every: WrittenColumn[];
}

/**
 * The model a run is of, as deployed now, and its derived table with each column's Postgres type.
 * Refused, in words a run keeps, when the model or its table is gone.
 */
export async function modelTarget(
  kernel: Kernel,
  store: DataStore,
  run: { workspace_id: string; model_path: string; resource_id: string | null },
): Promise<ModelTarget> {
  // By its ID, as a flow run finds its flow: a model renamed since the run was made is the same
  // model, and builds the same table at its new path.
  const resource = run.resource_id
    ? await kernel.db
        .selectFrom("resource")
        .select(["id", "path", "version", "body"])
        .where("id", "=", run.resource_id)
        .where("workspace_id", "=", run.workspace_id)
        .where("kind", "=", MODEL_KIND)
        .executeTakeFirst()
    : undefined;
  if (!resource) {
    throw new RunStopped(
      "failed",
      "not_deployed",
      `The model "${run.model_path}" is no longer deployed.`,
    );
  }
  const body = resource.body as unknown as ModelBody;
  const catalog = (await loadCatalog(store.owner, run.workspace_id)).filter(
    (one) => one.status === "active",
  );
  const table = catalog.find((one) => one.name === resource.path && one.builtBy);
  if (!table) {
    throw new RunStopped(
      "failed",
      "no_table",
      `The model "${resource.path}" has no table: deploy it again to build one.`,
    );
  }
  const types = await columnTypes(
    store.owner,
    workspaceSchema(run.workspace_id),
    table.physicalName,
  );
  const every = table.columns
    .filter((column) => column.status === "active")
    .map((column) => ({
      name: column.name,
      physical: column.physicalName,
      type: types.get(column.physicalName) ?? "text",
    }));
  // A history's own columns are written by the platform, not given by the rows (decision 0020 §2).
  const platform = new Set<string>(body.writeMode === "history" ? HISTORY_COLUMNS : []);
  const columns = every.filter((column) => !platform.has(column.name));
  return { path: resource.path, version: resource.version, body, catalog, table, columns, every };
}

/** Whether two lists of columns are the same columns, in the same order, of the same types. */
const sameColumns = (a: LandingColumn[], b: LandingColumn[]) =>
  a.length === b.length &&
  a.every(
    (one, at) =>
      one.name === b[at]?.name && one.physical === b[at]?.physical && one.type === b[at]?.type,
  );

/**
 * Everything a run needs before it writes: the model as deployed, its table, its SELECT checked
 * again against the workspace as it is now (decision 0012 §1), and the statement built from them.
 * For rows a worker landed, the session's staging table in place of the SELECT (decision 0016 §5).
 */
async function prepare(
  kernel: Kernel,
  store: DataStore,
  run: {
    id: string;
    tenant_id: string;
    workspace_id: string;
    model_path: string;
    resource_id: string | null;
    pipeline_run_id: string | null;
    slice: number | null;
    /** For an extract: the bounds of the window its worker read, set when it was asked. */
    window_from?: string | null;
    window_to?: string | null;
  },
  landed?: LandedRows,
): Promise<Prepared> {
  const { path, version, body, catalog, table, columns, every } = await modelTarget(
    kernel,
    store,
    run,
  );
  let select: string;
  let inputs: string[];
  if (landed) {
    // A deploy between the session's opening and its write changed the table: the rows were
    // landed for columns it no longer has.
    if (landed.table_id !== table.id || !sameColumns(landed.columns, columns)) {
      throw new RunStopped(
        "failed",
        "columns_changed",
        `The table "${path}" was deployed again with other columns while the rows were landing. Nothing was written. Run it again.`,
      );
    }
    select = `select * from vx_landing.${q(stagingName(landed.id))}`;
    inputs = [];
  } else {
    let checked: CheckedQuery;
    try {
      checked = await rebuiltSelect(
        path,
        body,
        catalog.filter((one) => one.id !== table.id),
        run.workspace_id,
      );
    } catch (error) {
      if (!(error instanceof HttpError)) throw error;
      const said = error.issues?.map((issue) => issue.message).join(" ") || error.message;
      throw new RunStopped("failed", "refused", said);
    }
    select = checked.sql;
    inputs = checked.tables;
  }

  const schema = workspaceSchema(run.workspace_id);
  // A full refresh is asked for with the pipeline run, and holds for each model it runs. So is a
  // backfill's range, which says the slice this run reads (decision 0019 §6).
  const pipeline = run.pipeline_run_id
    ? await kernel.db
        .selectFrom("pipeline_run")
        .select(["full_refresh", "range_from", "range_to", "slice"])
        .where("id", "=", run.pipeline_run_id)
        .executeTakeFirst()
    : undefined;
  const full = pipeline?.full_refresh ?? false;
  const range = pipeline && run.slice !== null ? rangeOf(pipeline) : undefined;
  const slice = range ? slicesOf(range)[run.slice as number] : undefined;
  if (run.slice !== null && !slice) {
    throw new RunStopped(
      "failed",
      "no_slice",
      "Its pipeline run has no range for the slice it was to read. Start the backfill again.",
    );
  }
  // A history's full refresh is a full read written as history: replacing it would lose every
  // closed version (decision 0020 §6).
  const declared = body.writeMode ?? "replace";
  const mode = full && declared !== "history" ? "replace" : declared;
  const unique =
    declared === "merge" || declared === "history"
      ? (body.mergeKey ?? []).map((name) => {
          const found = columns.find((column) => column.name === name);
          if (!found) {
            throw new RunStopped(
              "failed",
              "no_key",
              `The table has no column "${name}" for the key ${declared === "merge" ? "to merge on" : "of its history"}: deploy the model again.`,
            );
          }
          return found;
        })
      : [];
  const key = mode === declared ? unique : [];

  const target = `${q(schema)}.${q(table.physicalName)}`;
  const most = kernel.config.limits.modelRowsMost;
  const rest = columns.filter((column) => !key.includes(column));
  // The tenant's SELECT, as `checkQuery` wrote it again, is the only part not written here. An
  // incremental run's window is the platform's: over a column of the catalog, quoted, with its
  // bounds bound as `$1` and `$2`, never written into the text (decision 0019 §2). It goes before
  // the cap, which counts the window's rows. One row past the most is read, to know there were
  // more, and nothing after it. The SELECT is held whole in its place (`holdQuery`).
  const selectOf = (window?: { by: WrittenColumn; upper: boolean } | string) =>
    holdQuery(select, (query) => {
      if (!window) return `select * from (${query}) as vx_q`;
      if (typeof window === "string") return `select * from (${query}) as vx_q where ${window}`;
      const by = `vx_q.${q(window.by.name)}`;
      const upper = window.upper ? ` and ${by} < $2::${window.by.type}` : "";
      return `select * from (${query}) as vx_q where ${by} >= $1::${window.by.type}${upper}`;
    }).catch((error) => {
      if (error instanceof QueryRefused) throw new RunStopped("failed", "refused", error.message);
      throw error;
    });
  // A read of every row leaves out the rows whose time has not come, as a window does: they would
  // be the table's highest value, or be written twice (decision 0034). A row with no `by` is read.
  const by = body.incremental
    ? columns.find((column) => column.name === body.incremental?.by)
    : undefined;
  const waits = by !== undefined && !isInteger(by);
  const begun = by && waits ? `(vx_q.${q(by.name)} < $1::${by.type}) is not false` : undefined;
  const all = await selectOf();
  const whole = begun ? await selectOf(begun) : all;
  // A history's columns and how it keeps versions: a full read closes the keys it no longer
  // gives, a window never does (decision 0020 §6).
  const kept = mode === "history" ? historyOf(body, every, columns, key) : undefined;
  const historyFor = (select: string, windowed: boolean) => {
    if (!kept) return undefined;
    const how = windowed ? { ...kept, gone: false } : kept;
    // A key whose row waits for its time is still given: it is not closed as gone.
    const given = how.gone && begun ? { all: `${all} limit ${most + 1}`, where: begun } : undefined;
    const built = historyStatement(target, `${select} limit ${most + 1}`, columns, key, how, given);
    return { history: { ...how, early: built.early }, insert: built.insert };
  };
  const insertOf = (select: string, windowed = false) => {
    const written = historyFor(select, windowed);
    if (written) return written.insert;
    let insert = `insert into ${target} as vx_t (id${columns.map((c) => `, ${q(c.physical)}`).join("")}) select vx.uuid7()${columns.map((c) => `, vx_m.${q(c.name)}::${c.type}`).join("")} from (${select} limit ${most + 1}) as vx_m`;
    if (mode === "merge") {
      insert += ` on conflict (${key.map((c) => q(c.physical)).join(", ")}) `;
      // A row whose values are the same is not written, so its `updated_at` stays and the count of
      // changed rows is true.
      insert +=
        rest.length === 0
          ? "do nothing"
          : `do update set ${rest.map((c) => `${q(c.physical)} = excluded.${q(c.physical)}`).join(", ")}, updated_at = now() where (${rest.map((c) => `vx_t.${q(c.physical)}`).join(", ")}) is distinct from (${rest.map((c) => `excluded.${q(c.physical)}`).join(", ")})`;
    }
    return insert;
  };
  const insert = insertOf(whole);
  const history = historyFor(whole, false)?.history;
  const statement = mode === "replace" ? `delete from ${target};\n${insert};` : `${insert};`;

  let incremental: Incremental | undefined;
  // A partitioned model cuts its table by `by`, a date or a timestamp (decision 0021 §1): its
  // window, a full read's records and what it keeps all go by partition.
  let partition: Partitioned | undefined;
  if (body.partition && body.incremental && by && !landed) {
    if (by.type !== "date" && by.type !== "timestamp with time zone") {
      throw new RunStopped(
        "failed",
        "not_partitioned",
        `The model "${path}" is partitioned by "${by.name}", which is ${by.type}: a partition is a range of a date or a timestamp. Deploy the model again once it is changed.`,
      );
    }
    const kept = body.keep ? keepParts(body.keep) : undefined;
    partition = {
      grain: body.partition,
      ...(kept ? { firstKept: firstKeptDay(kept, body.partition, new Date()) } : {}),
    };
  }
  // An extract's slice is read by its worker, its days given as the window's bounds; a code
  // model's rows are its code's, which reads no window.
  const extractRead = Boolean(landed && isExtractModel(body));
  const extractWindow = extractRead && Boolean(run.window_from);
  if (slice && (!body.incremental || (landed && !extractWindow))) {
    throw new RunStopped(
      "failed",
      "not_incremental",
      `The model "${path}" is no longer incremental, so it has no slice of a range to read. Run it whole instead.`,
    );
  }
  if (body.incremental && !full && extractWindow && run.window_from) {
    // An extract's worker read its window (decision 0019 §9): from the bound it was given, to the
    // moment it was asked for (decision 0034), or for a backfill's slice, to the slice's end
    // (§6). Its landed rows are the window's, so a merge merges them, a history keeps them as a
    // window does, and a replace deletes what the table holds of the window.
    const { by: column, lookback } = lookbackOf(body, columns);
    const remove =
      mode === "replace"
        ? `delete from ${target} where ${q(column.physical)} >= $1::${column.type}${slice ? ` and ${q(column.physical)} < $2::${column.type}` : ""}`
        : undefined;
    const windowInsert = insertOf(all, true);
    const windowHistory = historyFor(all, true)?.history;
    incremental = {
      by: column,
      lookback,
      insert: windowInsert,
      select: all,
      ...(remove ? { remove } : {}),
      ...(windowHistory ? { history: windowHistory } : {}),
      statement: remove ? `${remove};\n${windowInsert};` : `${windowInsert};`,
      fixed: { from: run.window_from, ...(slice && run.window_to ? { to: run.window_to } : {}) },
      ...(slice ? { slice } : {}),
    };
  } else if (body.incremental && !full && !landed) {
    const { by: column, lookback } = lookbackOf(body, columns);
    if (slice && lookback.type === "integer") {
      throw new RunStopped(
        "failed",
        "not_sliced",
        `The model "${path}" reads new rows by "${column.name}", an integer, which has no days to cut a range into. Run it whole instead.`,
      );
    }
    // An integer has no upper bound: the statement's snapshot is one (decision 0019 §2).
    const upper = lookback.type !== "integer";
    const windowed = await selectOf({ by: column, upper });
    const windowInsert = insertOf(windowed, true);
    const windowHistory = historyFor(windowed, true)?.history;
    const remove =
      mode === "replace"
        ? `delete from ${target} where ${q(column.physical)} >= $1::${column.type}${upper ? ` and ${q(column.physical)} < $2::${column.type}` : ""}`
        : undefined;
    incremental = {
      by: column,
      lookback,
      insert: windowInsert,
      select: windowed,
      ...(remove ? { remove } : {}),
      ...(windowHistory ? { history: windowHistory } : {}),
      statement: remove ? `${remove};\n${windowInsert};` : `${windowInsert};`,
      // A partitioned model's slice is whole partitions, as its backfill was cut (decision 0021 §3).
      ...(slice ? { slice: partition ? wholeSlice(slice, partition.grain) : slice } : {}),
    };
  }

  // Each input's change mark as the run starts, before it reads any of them, for "inputs changed"
  // (decision 0014 §5): a write that commits after this starts a run, if this one read it or not.
  const read = catalog.filter((one) => inputs.includes(one.name));
  const marked = await changeMarks(
    store.owner,
    read.map((one) => one.id),
  );
  const marks = Object.fromEntries(
    read.map((one) => [one.name, marked.get(one.id)?.sequence ?? 0]),
  );
  return {
    runId: run.id,
    workspaceId: run.workspace_id,
    reads: {
      key: key.map((column) => column.name),
      by: body.incremental?.by ?? null,
      lookback: body.incremental?.lookback ?? null,
      partition: partition?.grain ?? null,
    },
    mode,
    table,
    catalog,
    select: whole,
    inputs,
    columns,
    every,
    key,
    unique,
    ...(history ? { history } : {}),
    tests: body.tests ?? [],
    // Before the write, the statement it will most likely run: its window's, for an incremental model.
    statement: incremental?.statement ?? statement,
    insert,
    marks,
    version,
    full,
    landed: !!landed,
    ...(by ? { by } : {}),
    waits,
    ...(extractRead && !slice && run.window_to ? { askedTo: run.window_to } : {}),
    ...(incremental ? { incremental } : {}),
    ...(partition ? { partition } : {}),
    tenantId: run.tenant_id,
    resourceId: run.resource_id as string,
    pipelineRunId: run.pipeline_run_id,
  };
}

/**
 * What a history model's run keeps, from its catalog and its body (decision 0020 §4): every
 * column but the key, `at` and an incremental model's `by` is tracked unless `track` narrows the list.
 */
function historyOf(
  body: ModelBody,
  all: WrittenColumn[],
  columns: WrittenColumn[],
  key: WrittenColumn[],
): History {
  const own = (name: (typeof HISTORY_COLUMNS)[number]) => {
    const found = all.find((column) => column.name === name);
    if (!found) {
      throw new RunStopped(
        "failed",
        "no_history_columns",
        `The table has no column "${name}" to keep its versions in: deploy the model again.`,
      );
    }
    return found;
  };
  const at = body.history?.at;
  const dated = at === undefined ? undefined : columns.find((column) => column.name === at);
  if (at !== undefined && !dated) {
    throw new RunStopped(
      "failed",
      "no_at",
      `The table has no column "${at}" to date a change by: deploy the model again.`,
    );
  }
  const rest = columns.filter((column) => !key.includes(column) && column !== dated);
  // An incremental model's `by` says when a row was last read, not what it holds: it is changed
  // in place, and never opens a version (decision 0020 §4).
  const by = body.incremental?.by;
  const listed = body.history?.track;
  const tracked = rest.filter((column) =>
    listed ? listed.includes(column.name) : column.name !== by,
  );
  return {
    from: own("valid_from"),
    to: own("valid_to"),
    current: own("is_current"),
    tracked,
    untracked: rest.filter((column) => !tracked.includes(column)),
    ...(dated ? { at: dated } : {}),
    gone: (body.history?.gone ?? "close") === "close",
  };
}

/**
 * A history model's write, as one statement (decision 0020 §3). The SELECT is read once, as a
 * materialized CTE. Each CTE sees the table as it was when the statement began: one closes the
 * current versions whose tracked values changed, one changes the untracked values of the others in
 * place, one closes the keys a full read no longer gives, and the insert opens the new keys and
 * the keys just closed, as an anti-join and a join (the shape that was measured: a `not exists …
 * or key in …` scanned the table once for each row). `vx_empty`, `vx_repeated`, `vx_undated` and
 * `vx_early` are counted in the plan: past zero, the run fails and rolls back, and they keep the
 * insert from opening anything meanwhile. A key that comes back with an `at` before its last
 * version ended starts where that one ended (`vx_last`), so one version is true at a time, and
 * a change dated before that start is made in place (`vx_placed`, decision 0035). With `given`, the SELECT is read once as `vx_all`, the write takes
 * the rows of it whose time has come, and only a key in none of its rows is gone (decision 0034).
 */
function historyStatement(
  target: string,
  select: string,
  columns: WrittenColumn[],
  key: WrittenColumn[],
  history: History,
  given?: { all: string; where: string },
): { insert: string; early: string } {
  const { from, to, current, tracked, untracked, at } = history;
  const m = (column: WrittenColumn) => `vx_m.${q(column.name)}::${column.type}`;
  const t = (column: WrittenColumn, alias = "vx_t") => `${alias}.${q(column.physical)}`;
  const tuple = (list: string[]) => `(${list.join(", ")})`;
  // Nothing tracked never differs; nothing untracked never needs changing.
  const differs = (list: WrittenColumn[], not = false) =>
    list.length === 0
      ? not
        ? "true"
        : "false"
      : `${tuple(list.map((column) => t(column)))} is ${not ? "not " : ""}distinct from ${tuple(list.map(m))}`;
  const sameKey = (alias: string) =>
    key.map((column) => `${t(column, alias)} = ${m(column)}`).join(" and ");
  const time = at ? `vx_m.${q(at.name)}::timestamp with time zone` : "now()";
  const parts = [
    ...(given
      ? [
          `vx_all as materialized (${given.all})`,
          // Read in place, so that the rows are held once; those that wait are counted beside it.
          `vx_m as not materialized (select * from vx_all as vx_q where ${given.where})`,
          `vx_waits as materialized (select 1 from vx_all as vx_q where not (${given.where}))`,
        ]
      : [`vx_m as materialized (${select})`]),
    `vx_closed as (update ${target} as vx_t set ${q(to.physical)} = ${time}, ${q(current.physical)} = false, updated_at = now() from vx_m where ${t(current)} and ${sameKey("vx_t")} and ${differs(tracked)}${at ? ` and ${time} > ${t(from)}` : ""} returning ${key.map((column) => t(column)).join(", ")})`,
  ];
  // A version is dated by its row's own `at`. It can begin later than that, when its key came back
  // (decision 0035). A change dated between the two would begin where the version does, so the
  // version takes it in place: none is kept that lasted no time. Without a value there (the column
  // is new to the table), or with a later one, the version is dated by its start.
  const datedAt = at ? `least(${t(at)}::timestamp with time zone, ${t(from)})` : t(from);
  if (at) {
    const all = [...tracked, ...untracked, at];
    parts.push(
      `vx_placed as (update ${target} as vx_t set ${all.map((column) => `${q(column.physical)} = ${m(column)}`).join(", ")}, updated_at = now() from vx_m where ${t(current)} and ${sameKey("vx_t")} and ${differs(tracked)} and ${time} <= ${t(from)} and ${time} > ${datedAt} returning 1)`,
    );
  }
  if (untracked.length > 0) {
    parts.push(
      `vx_touched as (update ${target} as vx_t set ${untracked.map((column) => `${q(column.physical)} = ${m(column)}`).join(", ")}, updated_at = now() from vx_m where ${t(current)} and ${sameKey("vx_t")} and ${differs(tracked, true)} and ${differs(untracked)} returning 1)`,
    );
  }
  if (history.gone) {
    parts.push(
      `vx_gone as (update ${target} as vx_t set ${q(to.physical)} = now(), ${q(current.physical)} = false, updated_at = now() where ${t(current)} and not exists (select 1 from ${given ? "vx_all as vx_m" : "vx_m"} where ${sameKey("vx_t")}) returning 1)`,
    );
  }
  const checks = [
    `vx_empty as materialized (select 1 from vx_m where ${key.map((column) => `vx_m.${q(column.name)} is null`).join(" or ")})`,
    // Before the write: two rows that both match the current version would each change it in
    // place, and which one stays would be Postgres's to pick.
    `vx_repeated as materialized (select 1 from vx_m group by ${key.map((column) => `vx_m.${q(column.name)}`).join(", ")} having count(*) > 1)`,
  ];
  if (at) {
    checks.push(
      `vx_undated as materialized (select 1 from vx_m where vx_m.${q(at.name)} is null)`,
      `vx_early as materialized (select 1 from vx_m join ${target} as vx_t on ${t(current)} and ${sameKey("vx_t")} where ${time} <= ${datedAt} and ${differs(tracked)})`,
    );
  }
  parts.push(...checks);
  // When a version opens. The name is free: a history's SELECT may not give it.
  const opens = q(from.name);
  const isNew = `not exists (select 1 from ${target} as vx_c where ${t(current, "vx_c")} and ${sameKey("vx_c")})`;
  if (at) {
    parts.push(
      `vx_new as materialized (select vx_m.* from vx_m where ${isNew})`,
      `vx_last as materialized (select ${key.map((column) => t(column)).join(", ")}, max(${t(to)}) as ended from ${target} as vx_t join vx_new as vx_m on ${sameKey("vx_t")} group by ${key.map((column) => t(column)).join(", ")})`,
    );
  }
  const fresh = at
    ? `select vx_m.*, greatest(${time}, vx_last.ended) as ${opens} from vx_new as vx_m left join vx_last on ${sameKey("vx_last")}`
    : `select vx_m.*, ${time} as ${opens} from vx_m where ${isNew}`;
  parts.push(
    `vx_open as (${fresh} union all select vx_m.*, ${time} as ${opens} from vx_m join vx_closed on ${sameKey("vx_closed")})`,
  );
  const held = [
    ...checks.map((check) => `(select count(*) from ${check.slice(0, check.indexOf(" "))}) = 0`),
    // Always so: a CTE that nothing reads is not run, and its rows would not be counted.
    ...(given ? ["(select count(*) from vx_waits) >= 0"] : []),
  ].join(" and ");
  // The changes dated at or before the version they would close, a few of them, read again once
  // the write is rolled back (decision 0020 §5).
  const early = `select jsonb_build_array(${key.map((column) => `vx_m.${q(column.name)}`).join(", ")}) as key, ${time} as at, ${datedAt} as began, count(*) over () as n from (${select}) as vx_m join ${target} as vx_t on ${t(current)} and ${sameKey("vx_t")} where ${time} <= ${datedAt} and ${differs(tracked)} order by ${datedAt} - ${time} desc limit ${SAMPLE}`;
  const insert = `with ${parts.join(",\n")}\ninsert into ${target} (id${columns.map((c) => `, ${q(c.physical)}`).join("")}, ${q(from.physical)}, ${q(to.physical)}, ${q(current.physical)}) select vx.uuid7()${columns.map((c) => `, ${m(c)}`).join("")}, vx_m.${opens}, null, true from vx_open as vx_m where ${held}`;
  return { insert, early };
}

/**
 * An incremental model's column and lookback, from its table as deployed now. Refused in words a
 * run keeps when the table has lost the column, or its type no longer takes the lookback.
 */
export function lookbackOf(
  body: ModelBody,
  columns: WrittenColumn[],
): { by: WrittenColumn; lookback: Lookback } {
  const incremental = body.incremental;
  const by = incremental ? columns.find((column) => column.name === incremental.by) : undefined;
  if (!incremental || !by) {
    throw new RunStopped(
      "failed",
      "no_by",
      `The table has no column "${incremental?.by ?? ""}" to read new rows by: deploy the model again.`,
    );
  }
  const found = incrementalLookback(incremental, INCREMENTAL_KIND[by.type] ?? by.type, by.type);
  if (!("lookback" in found)) {
    throw new RunStopped(
      "failed",
      "incremental_invalid",
      `${found.problems.map((one) => one.message).join(" ")} Deploy the model again once it is changed.`,
    );
  }
  return { by, lookback: found.lookback };
}

/** Each type Postgres writes that an incremental model reads by, as a table's column type. */
const INCREMENTAL_KIND: Record<string, string> = {
  "timestamp with time zone": "timestamp",
  date: "date",
  bigint: "integer",
  integer: "integer",
  smallint: "integer",
};
/** A window as a run reads it. No lower bound reads every row; an integer has no upper bound. */
interface Bounds {
  from: string | null;
  to: string | null;
}

const isInteger = (by: WrittenColumn) => INCREMENTAL_KIND[by.type] === "integer";

/** The day after today: the first day whose time has not come. A day is a day in UTC. */
const TOMORROW = sql`((now() at time zone 'UTC')::date + 1)`;

/** The upper bound of every read by a time or a day, excluded: the rows past it wait (decision 0034). */
const startOfRun = (by: WrittenColumn) => (by.type === "date" ? TOMORROW : sql`now()`);

/**
 * The highest value of `by` a table (as `vx_t`) holds that a next run may start from. A row counts
 * only when its time had come as it was written (`updated_at`, which a clone and an import carry):
 * the run that wrote it had read everything before it. One written ahead of its time, by a
 * release before 0.15 or before the model read by `by`, says nothing of the rows before it, not
 * even once its time has come (decision 0034).
 */
const highest = (workspaceId: string, physicalName: string, by: WrittenColumn) => {
  const column = sql.ref(`vx_t.${by.physical}`);
  // Both conditions: the first is read from the index on `by`, from its end.
  const begun = isInteger(by)
    ? sql`true`
    : by.type === "date"
      ? sql`${column} < ${TOMORROW} and ${column} <= (vx_t.updated_at at time zone 'UTC')::date`
      : sql`${column} < now() and ${column} < vx_t.updated_at`;
  return sql`select max(${column}) as top
    from ${sql.id(workspaceSchema(workspaceId), physicalName)} as vx_t where ${begun}`;
};

/**
 * The bounds of an incremental run's window, read in its transaction after the lock: the highest
 * value of `by` the table holds, less the lookback, included; and the run's start, excluded. For a
 * date, the day after today in UTC; for an integer, no upper bound. No lower one when the table
 * holds no value of `by` yet: its first run reads every row (decision 0019 §3).
 */
async function windowOf(trx: Trx, plan: Prepared, incremental: Incremental): Promise<Bounds> {
  if (incremental.fixed) {
    return { from: incremental.fixed.from, to: incremental.fixed.to ?? null };
  }
  if (incremental.slice) {
    return sliceBounds(trx, incremental.slice, incremental.by, plan.partition);
  }
  return boundsOf(
    trx,
    plan.workspaceId,
    plan.table.physicalName,
    incremental.by,
    incremental.lookback,
    plan.partition,
  );
}

/** The upper bound of a read of every row: an extract's was fixed before its snapshot. */
async function upperOf(trx: Trx, plan: Prepared): Promise<string | null> {
  if (!plan.by || !plan.waits) return null;
  return plan.askedTo ?? (await upperBound(trx, plan.by));
}

/** The upper bound of a read that starts now, as Postgres writes the type of `by`. */
export async function upperBound(
  db: Trx | DataStore["owner"],
  by: WrittenColumn,
): Promise<string | null> {
  if (isInteger(by)) return null;
  const found = await sql<{ to: string }>`select ${startOfRun(by)}::text as "to"`.execute(db);
  return found.rows[0]?.to ?? null;
}

/**
 * The bounds of a window over a table, read now: its highest value of `by` less the lookback, and
 * the upper bound. An extract's worker is asked for the same.
 */
export async function boundsOf(
  trx: Trx | DataStore["owner"],
  workspaceId: string,
  physicalName: string,
  by: WrittenColumn,
  lookback: Lookback,
  partition?: Partitioned,
): Promise<Bounds> {
  // A partitioned model's window starts at the start of the partition that holds its lower bound,
  // so that each partition it touches is written whole (decision 0021 §3). Weeks start on Monday,
  // as `date_trunc` has them; the zone is UTC. It keeps nothing before its first day kept: no
  // window starts before it.
  const grain = partition?.grain;
  const firstKept = partition?.firstKept;
  const lower = (value: ReturnType<typeof sql>, type: "timestamptz" | "date") => {
    const cut = grain
      ? type === "date"
        ? sql`date_trunc(${grain}, ${value})::date`
        : sql`date_trunc(${grain}, ${value})`
      : value;
    return firstKept
      ? sql`greatest(${cut}, ${firstKept}::date::${sql.raw(type === "date" ? "date" : "timestamptz")})::text`
      : sql`(${cut})::text`;
  };
  const from =
    lookback.type === "timestamp"
      ? lower(sql`vx_h.top - ${lookback.interval}::interval`, "timestamptz")
      : lookback.type === "date"
        ? lower(sql`vx_h.top - ${lookback.days}::integer`, "date")
        : sql`(vx_h.top - ${lookback.by}::bigint)::text`;
  const to = lookback.type === "integer" ? sql`null` : startOfRun(by);
  // With nothing to start from there is no lower bound, whatever `keep` says.
  const found = await sql<Bounds>`
    select case when vx_h.top is not null then ${from} end as "from", ${to}::text as "to"
    from (${highest(workspaceId, physicalName, by)}) as vx_h
  `.execute(trx);
  return found.rows[0] as Bounds;
}

/**
 * The window a run of the model would read if it started now (#673), worked out as `prepare` and
 * an extract's start work it out, for a check to say which days a run rewrites: its table's
 * highest value of `by` less the lookback, a partitioned model's widened to whole partitions, to
 * now. Undefined for a model that reads every row: one that is not incremental, a code model, a
 * full refresh, or a first run, whose table holds no value of `by` yet.
 */
export async function plannedWindow(
  kernel: Kernel,
  store: DataStore,
  run: { workspace_id: string; model_path: string; resource_id: string | null },
  full: boolean,
): Promise<{ by: string; from: string; to: string | null } | undefined> {
  if (full) return undefined;
  let target: ModelTarget;
  try {
    target = await modelTarget(kernel, store, run);
  } catch (error) {
    // Not deployed, or no table yet: its run would say so, and a check reads no window.
    if (error instanceof RunStopped) return undefined;
    throw error;
  }
  const { body, table, columns } = target;
  const extract = isExtractModel(body);
  if (!body.incremental || (isCodeModel(body) && !extract)) return undefined;
  let found: { by: WrittenColumn; lookback: Lookback };
  try {
    found = lookbackOf(body, columns);
  } catch (error) {
    if (error instanceof RunStopped) return undefined;
    throw error;
  }
  const { by, lookback } = found;
  // An extract's worker is asked from the bound with no partition (decision 0019 §9).
  let partition: Partitioned | undefined;
  if (
    !extract &&
    body.partition &&
    (by.type === "date" || by.type === "timestamp with time zone")
  ) {
    const kept = body.keep ? keepParts(body.keep) : undefined;
    partition = {
      grain: body.partition,
      ...(kept ? { firstKept: firstKeptDay(kept, body.partition, new Date()) } : {}),
    };
  }
  const bounds = await boundsOf(
    store.owner,
    run.workspace_id,
    table.physicalName,
    by,
    lookback,
    partition,
  );
  if (bounds.from === null) return undefined;
  return { by: by.name, from: bounds.from, to: bounds.to };
}

/** Each partition record, in batches: a full read of years by day is a thousand rows or more. */
const PARTITION_BATCH = 500;

const partitionRow = (plan: Prepared, starts: string) => ({
  tenant_id: plan.tenantId,
  workspace_id: plan.workspaceId,
  resource_id: plan.resourceId,
  grain: plan.partition?.grain as ModelPartitionGrain,
  starts,
  model_run_id: plan.runId,
  pipeline_run_id: plan.pipelineRunId,
});

/**
 * Sets the partitions a run's window covers running, with the run, once its window is known
 * (decision 0021 §5). What they held, and when they last succeeded, stay until it ends.
 */
async function markPartitions(kernel: Kernel, plan: Prepared, partitions: string[]) {
  for (let at = 0; at < partitions.length; at += PARTITION_BATCH) {
    await kernel.db
      .insertInto("model_partition")
      .values(
        partitions.slice(at, at + PARTITION_BATCH).map((starts) => ({
          ...partitionRow(plan, starts),
          status: "running" as const,
          rows: null,
          succeeded_at: null,
          finished_at: null,
        })),
      )
      .onConflict((oc) =>
        oc.columns(["resource_id", "starts"]).doUpdateSet((eb) => ({
          grain: eb.ref("excluded.grain"),
          status: eb.ref("excluded.status"),
          model_run_id: eb.ref("excluded.model_run_id"),
          pipeline_run_id: eb.ref("excluded.pipeline_run_id"),
        })),
      )
      .execute();
  }
}

/**
 * Records how a partitioned model's run ended for each partition it covered, in the transaction
 * that records the run's end (decision 0021 §5). One that succeeded sets each partition's rows, as
 * counted in its write's transaction; a replace of the whole table empties the partitions it did
 * not write. One that did not keeps their rows and when they last succeeded. The records below
 * `keep`, past the last partition whose time has come, and of another grain, go.
 */
async function recordPartitions(
  trx: Trx,
  plan: Prepared,
  status: ModelRunStatus,
  finishedAt: Date,
) {
  const partition = plan.partition;
  const ran = plan.ran;
  if (!partition || !ran?.partitions) return;
  const succeeded = status === "succeeded";
  if (!succeeded && status !== "failed" && status !== "tests_failed" && status !== "cancelled") {
    return;
  }
  const covered = ran.partitions;
  for (let at = 0; at < covered.length; at += PARTITION_BATCH) {
    const rows = covered.slice(at, at + PARTITION_BATCH).map((starts) => ({
      ...partitionRow(plan, starts),
      status,
      rows: succeeded ? (ran.counts?.get(starts) ?? 0) : null,
      succeeded_at: succeeded ? finishedAt : null,
      finished_at: finishedAt,
    }));
    await trx
      .insertInto("model_partition")
      .values(rows)
      .onConflict((oc) =>
        oc.columns(["resource_id", "starts"]).doUpdateSet((eb) => ({
          grain: eb.ref("excluded.grain"),
          status: eb.ref("excluded.status"),
          model_run_id: eb.ref("excluded.model_run_id"),
          pipeline_run_id: eb.ref("excluded.pipeline_run_id"),
          finished_at: eb.ref("excluded.finished_at"),
          ...(succeeded
            ? { rows: eb.ref("excluded.rows"), succeeded_at: eb.ref("excluded.succeeded_at") }
            : {}),
        })),
      )
      .execute();
  }
  if (!succeeded) return;
  if (ran.whole) {
    // Replaced whole: a partition it did not write holds nothing now.
    await trx
      .updateTable("model_partition")
      .set({
        status: "succeeded",
        rows: 0,
        model_run_id: plan.runId,
        pipeline_run_id: plan.pipelineRunId,
        succeeded_at: finishedAt,
        finished_at: finishedAt,
      })
      .where("resource_id", "=", plan.resourceId)
      .$if(covered.length > 0, (query) => query.where("starts", "not in", covered))
      .execute();
  }
  await trx
    .deleteFrom("model_partition")
    .where("resource_id", "=", plan.resourceId)
    .where((eb) =>
      eb.or([
        eb("grain", "!=", partition.grain),
        ...(partition.firstKept ? [eb("starts", "<", partition.firstKept)] : []),
        ...(ran.lastPartition ? [eb("starts", ">", ran.lastPartition)] : []),
      ]),
    )
    .execute();
}

/**
 * A backfill's slice as bounds: its days, at midnight UTC (runs set the zone), as the column's
 * type writes them, whatever the table holds already. The first is included, the last excluded.
 * Only a date or a timestamp column is cut into slices. A partitioned model's slice starts no
 * earlier than its first day kept. A slice reads no further than any run does: one of days still
 * to come is empty (decision 0034).
 */
export async function sliceBounds(
  trx: Trx | DataStore["owner"],
  slice: Slice,
  by: WrittenColumn,
  partition?: Partitioned,
): Promise<{ from: string; to: string }> {
  const type = sql.raw(by.type === "date" ? "date" : "timestamptz");
  const firstKept = partition?.firstKept;
  const from = firstKept && firstKept > slice.from ? firstKept : slice.from;
  const bounds = await sql<{ from: string; to: string }>`
    select ${from}::date::${type}::text as "from",
      greatest(${from}::date::${type}, least(${slice.to}::date::${type}, ${startOfRun(by)}))::text as "to"
  `.execute(trx);
  return bounds.rows[0] as { from: string; to: string };
}

/** The highest value of `by` the table holds, read after the write: what the next run starts from. */
async function watermarkOf(trx: Trx, plan: Prepared, by: WrittenColumn) {
  const found = await sql<{ top: string | null }>`
    select vx_h.top::text as top
    from (${highest(plan.workspaceId, plan.table.physicalName, by)}) as vx_h
  `.execute(trx);
  return found.rows[0]?.top ?? null;
}

/** Each column's type as Postgres writes it (`bigint`, `timestamp with time zone`), by its name in the table. */
async function columnTypes(
  db: DataStore["owner"] | Trx,
  schema: string,
  table: string,
): Promise<Map<string, string>> {
  const found = await sql<{ name: string; type: string }>`
    select attname::text as name, format_type(atttypid, atttypmod) as type from pg_attribute
    where attrelid = ${`${q(schema)}.${q(table)}`}::regclass and attnum > 0 and not attisdropped
  `.execute(db);
  return new Map(found.rows.map((row) => [row.name, row.type]));
}

/** A plan node as `explain (format json)` gives it: only what a run reads of it. */
interface PlanNode {
  "Node Type": string;
  "Relation Name"?: string;
  "Actual Rows"?: number;
  "Actual Loops"?: number;
  "Rows Removed by Filter"?: number;
  "Parallel Aware"?: boolean;
  "Parent Relationship"?: string;
  /** For a CTE's own plan, `CTE <name>`. */
  "Subplan Name"?: string;
  "Tuples Inserted"?: number;
  "Conflicting Tuples"?: number;
  "Rows Removed by Conflict Filter"?: number;
  Plans?: PlanNode[];
}

const actual = (node: PlanNode | undefined) =>
  Math.round((node?.["Actual Rows"] ?? 0) * (node?.["Actual Loops"] ?? 1));

/** What the scans of one table gave. */
interface Scanned {
  rows: number;
  /** Whether the statement went over the table more than once. */
  again: boolean;
  /** How many rows the table holds, when a scan went over it from end to end. */
  held?: number;
}

/**
 * What each table was read for, by its name in the database, from every scan of the plan.
 * `stops` once a node above may stop reading before the end: a limit, a subquery, or the side of
 * a nested loop that is asked for each row. The first limit is the run's own, over the whole
 * SELECT (`MODEL_ROWS_MOST`): a run that reaches it is refused before anything asks what it read.
 */
function scanned(node: PlanNode, into: Map<string, Scanned>, stops = false, own = true) {
  const relationship = node["Parent Relationship"];
  const limit = node["Node Type"] === "Limit";
  // A history's SELECT is its first CTE, which is read whole.
  const subquery =
    (relationship === "InitPlan" || relationship === "SubPlan") &&
    node["Subplan Name"] !== "CTE vx_m";
  const early = stops || subquery || (limit && !own);
  const name = node["Relation Name"];
  const loops = node["Actual Loops"] ?? 1;
  if (name && node["Node Type"] !== "ModifyTable" && loops > 0) {
    const before = into.get(name);
    // One sequential scan meets each row of the table once, and gives it or leaves it out.
    const whole =
      node["Node Type"] === "Seq Scan" && loops === 1 && !early && !node["Parallel Aware"];
    const held = whole ? actual(node) + (node["Rows Removed by Filter"] ?? 0) : before?.held;
    into.set(name, {
      rows: (before?.rows ?? 0) + actual(node),
      again: before !== undefined || loops > 1,
      ...(held === undefined ? {} : { held }),
    });
  }
  for (const child of node.Plans ?? []) {
    const asked = node["Node Type"] === "Nested Loop" && child["Parent Relationship"] === "Inner";
    scanned(child, into, early || asked, own && !limit);
  }
}

/** Up to this many rows are counted again without asking the plan: it takes a few milliseconds. */
const COUNTED_AT_ONCE = 100_000;

/**
 * How many rows of a table a run read. A join can go over a table once for each row of another,
 * and a SELECT can name it twice, so the scans can give more rows than there are: then it is
 * never more than the table holds. For many rows the plan mostly says how many that is, and
 * nothing is counted: on a table of 5 million rows the count took 5% of the run. Otherwise the
 * rows are counted, up to what the scans gave.
 */
async function rowsRead(
  trx: Trx,
  plan: Prepared,
  physicalName: string,
  scan: Scanned | undefined,
  signed: () => Promise<unknown>,
): Promise<number> {
  if (!scan?.again || scan.rows === 0) return scan?.rows ?? 0;
  if (scan.rows > COUNTED_AT_ONCE && scan.held !== undefined) return Math.min(scan.rows, scan.held);
  await signed();
  const held = await sql<{ n: string }>`
    select count(*) as n from (
      select 1 from ${sql.id(workspaceSchema(plan.workspaceId), physicalName)} limit ${scan.rows}
    ) as held
  `.execute(trx);
  return Number(held.rows[0]?.n ?? 0);
}

/** What a history's statement did, by its CTEs' plans (decision 0020 §3). */
interface HistoryCounts {
  given: number;
  /** The rows the SELECT gave with those that wait for their time: what the cap counts. */
  all: number;
  opened: number;
  closed: number;
  touched: number;
  gone: number;
  /** Rows refused: an empty key, keys given more than once, an empty `at`, a change dated before its current version. */
  empty: number;
  repeated: number;
  undated: number;
  early: number;
}

/** The rows of a CTE's own plan, found by its name: zero when the statement has no such CTE. */
function cteRows(node: PlanNode, name: string): number {
  if (node["Subplan Name"] === `CTE ${name}`) return actual(node);
  for (const child of node.Plans ?? []) {
    const found = cteRows(child, name);
    if (found >= 0) return found;
  }
  return -1;
}

function historyCounts(root: PlanNode): HistoryCounts {
  const of = (name: string) => Math.max(cteRows(root, name), 0);
  return {
    given: of("vx_m") + of("vx_all") - of("vx_waits"),
    all: of("vx_m") + of("vx_all"),
    // The insert's own input: the rows of `vx_open` that held.
    opened: actual(root.Plans?.find((one) => one["Parent Relationship"] === "Outer")),
    // An `update … returning` plans as many rows as it changed.
    closed: of("vx_closed"),
    touched: of("vx_touched") + of("vx_placed"),
    gone: of("vx_gone"),
    empty: of("vx_empty"),
    repeated: of("vx_repeated"),
    undated: of("vx_undated"),
    early: of("vx_early"),
  };
}

/** A time as a run's message says it: `5 Dec 2026, 18:16 UTC`. */
const shownTime = (value: unknown) =>
  `${new Date(value as string).toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "UTC",
  })} UTC`;

/** A key's values, as a run's message says them: `(code 11, region "north")`. */
const shownKey = (names: string[], values: unknown[]) =>
  `(${names.map((name, at) => `${name} ${values[at] === null ? "empty" : JSON.stringify(values[at])}`).join(", ")})`;

/**
 * Fails a history's run for the rows its statement counted and could not place (decision 0020
 * §2, §5): an empty key, a key given twice, an empty `at`, a change dated at or before the version it would close.
 * The write is rolled back first, so the changes are named against the table as it was.
 */
async function historyRefusals(
  trx: Trx,
  plan: Prepared,
  history: History,
  counts: HistoryCounts,
  signed: () => Promise<unknown>,
  select: string,
  bound: unknown[],
) {
  if (counts.empty + counts.repeated + counts.undated + counts.early === 0) return;
  await sql`rollback to savepoint vx_write`.execute(trx);
  await signed();
  const names = plan.key.map((column) => column.name);
  const rows = (n: number) => (n === 1 ? "1 row" : `${n.toLocaleString("en-US")} rows`);
  if (counts.empty > 0) {
    throw new RunStopped(
      "failed",
      "empty_key",
      `The key (${names.join(", ")}) is empty in ${rows(counts.empty)} the SELECT gives. A history's key may not be empty, so that each version is found by it. Nothing was written. Leave those rows out, as \`where ${names[0]} is not null\`, or give them a key.`,
    );
  }
  if (counts.repeated > 0) throw await repeatedKeys(trx, plan, select, bound);
  if (counts.undated > 0 && history.at) {
    throw new RunStopped(
      "failed",
      "undated",
      `\`${history.at.name}\` is empty in ${rows(counts.undated)} the SELECT gives, so their changes cannot be dated. Nothing was written. Give every row a time, as \`coalesce(${history.at.name}, created_at)\`.`,
    );
  }
  const found = history.early
    ? await trx.executeQuery<{ key: unknown[]; at: unknown; began: unknown; n: string }>(
        CompiledQuery.raw(history.early, bound),
      )
    : { rows: [] };
  const n = Number(found.rows[0]?.n ?? counts.early);
  const said = found.rows.map(
    (row) =>
      `${shownKey(names, row.key)} is dated ${shownTime(row.at)}, which is not after the date of its current version (${shownTime(row.began)})`,
  );
  throw new RunStopped(
    "failed",
    "dated_early",
    n === 1 && said.length === 1
      ? `The change of ${said[0]}. Versions are written in time order, so it cannot be placed. Nothing was written.`
      : `${n.toLocaleString("en-US")} changes are dated at or before the version they would close: ${said.join("; ")}${n > said.length ? `, and ${n - said.length} more` : ""}. Versions are written in time order, so they cannot be placed. Nothing was written.`,
  );
}

/**
 * Takes out the rows a table holds ahead of their time (decision 0034): written by a release
 * before 0.15, or before the model read by `by`. Each comes back when its time does, if the
 * SELECT still gives it. A replace's would stay beside the row it became, when that moved to a
 * day that has come. A history's versions, when `by` dates them, have not begun: they go, and the
 * versions they closed are current again, or a change dated now could not be placed. A merge
 * keeps them: its key finds each one again. Returns how many rows went.
 */
async function takeOutEarly(trx: Trx, plan: Prepared, by: WrittenColumn, ran: Ran, whole: boolean) {
  const target = sql.id(workspaceSchema(plan.workspaceId), plan.table.physicalName);
  if (plan.mode === "replace") {
    if (plan.partition) {
      const today = await sql<{ day: string }>`
        select to_char(now() at time zone 'UTC', 'YYYY-MM-DD') as day
      `.execute(trx);
      ran.lastPartition = partitionOf(today.rows[0]?.day as string, plan.partition.grain);
    }
    const gone = await sql`
      delete from ${target} where ${sql.id(by.physical)} >= ${startOfRun(by)}
    `.execute(trx);
    return Number(gone.numAffectedRows ?? 0);
  }
  const history = plan.history;
  if (history?.at !== by) return 0;
  const start = sql`${startOfRun(by)}::timestamptz`;
  // No index holds `valid_from`, and one holds `by`. A version dated by `by` holds the value it
  // began at, or an earlier one: the write changes a history's `at` in place only for a version
  // that has begun (decision 0035). Only one written while `at` was
  // another column can differ, and a read of every row, which scans the table anyway, finds it.
  const indexed = whole ? sql`` : sql`and ${sql.id(by.physical)} >= ${startOfRun(by)}`;
  const gone = await sql`
    delete from ${target} where ${sql.id(history.from.physical)} >= ${start} ${indexed}
  `.execute(trx);
  const count = Number(gone.numAffectedRows ?? 0);
  if (count > 0) {
    await sql`
      update ${target} set ${sql.id(history.to.physical)} = null,
        ${sql.id(history.current.physical)} = true
      where ${sql.id(history.to.physical)} >= ${start}
    `.execute(trx);
  }
  return count;
}

/**
 * The write, in one transaction on the model pool, as the data role under a claim that reads
 * every row of its workspace and writes only this table (decision 0012 §4, decision 0032). Rolled back by any `RunStopped`.
 */
async function write(
  kernel: Kernel,
  store: DataStore,
  plan: Prepared,
  onBackend: (pid: number) => Promise<void>,
): Promise<Written> {
  const timeoutMs = kernel.config.limits.modelStatementTimeoutMs;
  const most = kernel.config.limits.modelRowsMost;
  // Signed again before each statement: a run may outlast one claim (decision 0012 §4).
  const claim = () =>
    store.sign(
      JSON.stringify({
        // Its own workspace's tables only (decision 0032), as every claim.
        tenant: plan.tenantId,
        workspace: plan.workspaceId,
        principal: "",
        all: true,
        groups: [],
        attrs: {},
        build: plan.table.id,
        exp: Math.floor(Date.now() / 1000) + Math.ceil(timeoutMs / 1000) + CLAIM_SECONDS,
      }),
    );
  try {
    return await store.models.transaction().execute(async (trx) => {
      const signed = () => sql`select set_config('app.claim', ${claim()}, true)`.execute(trx);
      const pid = await sql<{ pid: number }>`select
        pg_backend_pid() as pid,
        set_config('app.claim', ${claim()}, true),
        set_config('statement_timeout', ${String(timeoutMs)}, true),
        set_config('lock_timeout', ${String(LOCK_TIMEOUT_MS)}, true),
        set_config('TimeZone', 'UTC', true),
        set_config('search_path', 'pg_catalog', true)`.execute(trx);
      await onBackend(pid.rows[0]?.pid as number);
      // Held to the end of the write, so that whoever asks if it was kept waits for its commit.
      await sql`select pg_advisory_xact_lock(${writeLock(plan.runId)})`.execute(trx);
      // Two runs of one model never write at once (decision 0012 §3): the runner keeps them
      // apart (#401), and this holds whatever it does.
      const locked = await sql<{ ok: boolean }>`
        select pg_try_advisory_xact_lock(hashtextextended(${`vx_model:${plan.table.id}`}, 0)) as ok
      `.execute(trx);
      if (!locked.rows[0]?.ok) {
        throw new RunStopped(
          "failed",
          "busy",
          "Another run of this model is writing its table. This one did not start.",
        );
      }
      const target = sql.id(workspaceSchema(plan.workspaceId), plan.table.physicalName);
      // An incremental run reads its window; with nothing to start from (an empty table), every
      // row up to its start, written by its mode. The bounds are bound values, as the statement's
      // `$1` and `$2`.
      const incremental = plan.incremental;
      const found = incremental ? await windowOf(trx, plan, incremental) : undefined;
      const windowed = found && found.from !== null ? incremental : undefined;
      const window: Bounds =
        windowed && found ? found : { from: null, to: await upperOf(trx, plan) };
      const bound = [window.from, window.to].filter((one) => one !== null);
      // An extract's window was read by its worker: its rows take no bound, only its delete does.
      const selectBound = windowed?.fixed ? [] : bound;
      const insert = windowed ? windowed.insert : plan.insert;
      const ran: Ran = {
        statement: windowed
          ? windowed.statement
          : plan.mode === "replace"
            ? `delete from ${q(workspaceSchema(plan.workspaceId))}.${q(plan.table.physicalName)};\n${plan.insert};`
            : `${plan.insert};`,
        mode: plan.mode,
        by: plan.by?.name ?? null,
        from: window.from,
        // An extract's was recorded when its read was asked for.
        to: plan.landed ? undefined : window.to,
        watermark: null,
      };
      plan.ran = ran;
      const partition = plan.partition;
      // Only a date or a timestamp is cut into partitions (`prepare` refuses the rest).
      const byType =
        plan.by && partition
          ? sql.raw(plan.by.type === "date" ? "date" : "timestamptz")
          : undefined;
      if (partition && windowed && byType) {
        // The partitions its window covers, from its first day to the day before its end, set
        // running while it goes (decision 0021 §5).
        const days = await sql<{ first: string; last: string }>`
          select to_char(${window.from}::${byType}::timestamp, 'YYYY-MM-DD') as "first",
            to_char(${window.to}::${byType}::timestamp - interval '1 microsecond', 'YYYY-MM-DD') as "last"
        `.execute(trx);
        const { first, last } = days.rows[0] as { first: string; last: string };
        ran.partitions = last < first ? [] : partitionsBetween(first, last, partition.grain);
        await markPartitions(kernel, plan, ran.partitions);
      }
      let deleted = 0;
      if (plan.by && plan.waits) deleted += await takeOutEarly(trx, plan, plan.by, ran, !windowed);
      if (windowed?.remove) {
        // A replace by window: the rows of the window go, and the window's rows are written.
        const gone = await trx.executeQuery(CompiledQuery.raw(windowed.remove, bound));
        deleted += Number(gone.numAffectedRows ?? 0);
      } else if (plan.mode === "replace" && !windowed) {
        // Readers see the rows there were until this transaction commits (decision 0012 §3).
        const gone = await sql`delete from ${target}`.execute(trx);
        deleted += Number(gone.numAffectedRows ?? 0);
      }
      await signed();
      const selected = windowed ? windowed.select : plan.select;
      if (plan.unique.length > 0) await sql`savepoint vx_write`.execute(trx);
      let root: PlanNode;
      try {
        // The plan of the write as it ran: what it inserted, what it found already there, and
        // how many rows it read from each input, counted by Postgres (decision 0014 §1).
        const explained = await trx.executeQuery<{ "QUERY PLAN": { Plan: PlanNode }[] }>(
          CompiledQuery.raw(
            `explain (analyze, timing off, summary off, format json) ${insert}`,
            selectBound,
          ),
        );
        root = explained.rows[0]?.["QUERY PLAN"][0]?.Plan as PlanNode;
      } catch (error) {
        const { code, constraint } = error as { code?: string; constraint?: string };
        // A merge's `on conflict` met a key twice (`21000`). A full refresh of a merge wrote it
        // twice as a replace, which the key's unique index refused (`23505`).
        const repeated =
          (plan.mode === "merge" && code === "21000") ||
          (plan.unique.length > 0 && code === "23505" && !!constraint?.startsWith("ux_"));
        if (!repeated) throw error;
        await sql`rollback to savepoint vx_write`.execute(trx);
        await signed();
        throw await repeatedKeys(trx, plan, selected, selectBound);
      }
      // A window keeps versions as a full read does, but closes no key it did not read.
      const keeps = windowed ? windowed.history : plan.history;
      const history = keeps ? historyCounts(root) : undefined;
      // The rows the SELECT gave: the write's own input, beside the plans that read the claim. A
      // history reads it once, as its first CTE.
      const given = history
        ? history.given
        : actual(root.Plans?.find((one) => one["Parent Relationship"] === "Outer"));
      // The cap is on the rows read: a history's full read counts those that wait too.
      const past = (history?.all ?? given) > most;
      if (past && partition && ran.partitions?.length) {
        // `MODEL_ROWS_MOST` holds per run, so per partition (decision 0021 §3).
        const [first, last] = [ran.partitions[0] as string, ran.partitions.at(-1) as string];
        const which =
          first === last
            ? `Its partition, ${partitionWords(first, partition.grain)},`
            : `Its window, the ${partition.grain}s from ${partitionWords(first, partition.grain)} to ${partitionWords(last, partition.grain)},`;
        const smaller =
          partition.grain === "month"
            ? "Partition the model by week or day, so that each run writes fewer rows."
            : partition.grain === "week"
              ? "Partition the model by day, so that each run writes fewer rows."
              : "A day is the smallest partition: narrow the SELECT, or write fewer rows a day.";
        throw new RunStopped(
          "failed",
          "too_many_rows",
          `${which} gives more than ${most.toLocaleString("en-US")} rows, the most one run may write (MODEL_ROWS_MOST). Nothing was written. ${smaller}`,
        );
      }
      if (past && incremental?.slice) {
        throw new RunStopped(
          "failed",
          "too_many_rows",
          `Its slice, ${sliceWords(incremental.slice)}, gives more than ${most.toLocaleString("en-US")} rows, the most one run may write (MODEL_ROWS_MOST). Nothing was written. Backfill by a shorter slice.`,
        );
      }
      if (past) {
        // A full read of an incremental model by a time or a day is backfilled in slices instead.
        const backfill = Boolean(
          (incremental && !windowed && incremental.lookback.type !== "integer") ||
            (plan.full && plan.by && INCREMENTAL_KIND[plan.by.type] !== "integer"),
        );
        throw new RunStopped(
          "failed",
          "too_many_rows",
          backfill
            ? `A full read gives more than ${most.toLocaleString("en-US")} rows, the most one run may write (MODEL_ROWS_MOST). Nothing was written. Backfill the model in slices from its first day instead.`
            : `The SELECT gives more than ${most.toLocaleString("en-US")} rows, the most one run may write (MODEL_ROWS_MOST). Nothing was written. Narrow the SELECT, or write it as a merge of what changed.`,
        );
      }
      if (history && keeps) {
        await historyRefusals(trx, plan, keeps, history, signed, selected, selectBound);
      }
      const conflicting = root["Conflicting Tuples"] ?? 0;
      const inserted = history ? history.opened : (root["Tuples Inserted"] ?? given);
      const updated = history
        ? history.touched
        : Math.max(conflicting - (root["Rows Removed by Conflict Filter"] ?? 0), 0);
      const byPhysical = new Map<string, Scanned>();
      scanned(root, byPhysical);
      const read: Record<string, number> = {};
      for (const input of plan.catalog) {
        if (input.id === plan.table.id || !plan.inputs.includes(input.name)) continue;
        const scan = byPhysical.get(input.physicalName);
        read[input.name] = await rowsRead(trx, plan, input.physicalName, scan, signed);
      }

      if (partition?.firstKept && plan.by && byType) {
        // `keep`: the rows before the oldest partition kept go, in this transaction and under
        // its lock (decision 0021 §7). A window never starts before it, so only a read of every
        // row writes any of them again, and they go with the rest.
        await signed();
        const gone = await sql`
          delete from ${target} where ${sql.id(plan.by.physical)} < ${partition.firstKept}::date::${byType}
        `.execute(trx);
        deleted += Number(gone.numAffectedRows ?? 0);
      }

      const tests: ModelTestResult[] = [];
      // A replace by window wrote the rows of its window, not the whole table.
      const whole = plan.mode === "replace" && !windowed;
      for (const test of plan.tests) {
        await signed();
        tests.push(await runTest(trx, plan, test, whole));
      }
      const failed = tests.filter((one) => !one.passed);
      if (failed.length > 0) {
        throw new RunStopped(
          "tests_failed",
          "tests_failed",
          `${failed.length === 1 ? "A test" : `${failed.length} tests`} of the rows failed, so they were not kept: the table holds the rows it had. ${failed.map(testSentence).join(" ")}`,
          tests,
          { given, read },
        );
      }
      // Beside the catalog, in this transaction: kept exactly when the write is. Read when the
      // replica running it stopped before it could record how it ended (decision 0014 §3).
      await sql`insert into public.data_model_write (model_run_id, table_id) values (${plan.runId}, ${plan.table.id})`.execute(
        trx,
      );
      if (plan.by) ran.watermark = await watermarkOf(trx, plan, plan.by);
      if (partition && plan.by && byType) {
        // Each partition's rows after the write, through the index on `by` (decision 0021 §5): of
        // the partitions its window covers, or of every one for a read of every row.
        const covered = windowed ? (ran.partitions ?? []) : undefined;
        if (!covered || covered.length > 0) {
          const column = sql.id(plan.by.physical);
          const within = covered
            ? sql`${column} >= ${covered[0]}::date::${byType} and ${column} < ${partitionEnd(covered.at(-1) as string, partition.grain)}::date::${byType}`
            : sql`${column} is not null`;
          await signed();
          const found = await sql<{ starts: string; n: string }>`
            select to_char(date_trunc(${partition.grain}, ${column}::timestamp), 'YYYY-MM-DD') as starts,
              count(*) as n
            from ${target} where ${within} group by 1 order by 1
          `.execute(trx);
          ran.counts = new Map(found.rows.map((row) => [row.starts, Number(row.n)]));
          if (!covered) ran.partitions = [...ran.counts.keys()];
        }
        ran.whole = !windowed && plan.mode === "replace";
      }
      plan.committing = true;
      return {
        given,
        inserted,
        updated,
        deleted,
        ...(history ? { closed: history.closed, gone: history.gone } : {}),
        read,
        tests,
      };
    });
  } catch (error) {
    if (error instanceof RunStopped) throw error;
    throw stopped(error, timeoutMs, kernel.config.limits.modelTempFileLimitMb);
  }
}

/** What to do when it is not known if a run's rows were saved: more than a person starts a model. */
export const LOOK_FIRST =
  "Look at the table before the model runs again. A person can start it, and so can its schedule or a new change in its inputs.";

/** The code of a run whose database has not said yet if it kept the rows. */
export const ASKING = "asking";

/** What such a run's record holds: what a person reads, and the question itself (`askUnansweredModelRuns`). */
export interface Asking {
  code: typeof ASKING;
  message: string;
  /** The connection was lost, or the replica running it stopped. */
  why: "connection" | "stopped";
  /** Since when it is asked, how many times it was with no answer, and when it is next. */
  since: string;
  asks: number;
  next: string;
}

export const asking = (why: Asking["why"], now = new Date()): Asking => ({
  code: ASKING,
  message: `Volvel lost the connection to the database, or stopped, while the rows were being saved. It does not know if they were saved. It asks the database until it answers, and this model does not run again before that. If the database will not come back, cancel the run. ${LOOK_FIRST}`,
  why,
  since: now.toISOString(),
  asks: 0,
  next: now.toISOString(),
});

/** How such a run ends when a person does not wait for the answer. It counts as tried. */
export const NOT_KNOWN = {
  code: "not_known",
  message: `The run was canceled. Volvel does not know if the rows were saved, because the database gave no answer. ${LOOK_FIRST}`,
};

/** Whether an error of a commit leaves open if the write was kept: any that is no refusal. */
function commitUnknown(error: unknown): boolean {
  if (error instanceof RunStopped) return false;
  const { code } = (error ?? {}) as { code?: string };
  // `statement_completion_unknown`, or no answer of Postgres's at all.
  return isDatabaseAway(error) || code === "40003" || !/^[0-9A-Z]{5}$/.test(code ?? "");
}

const writeLock = (runId: string) => sql`hashtextextended(${`vx_model_run:${runId}`}, 0)`;

/**
 * Whether a model run's write was kept, as its own database says: the write's transaction names the
 * run beside the rows (decision 0014 §3). It waits for a write that is still going. Throws when the
 * database gives no answer to rely on: it is away, the write has not ended, or it is a standby,
 * which may not have the last commits yet.
 */
export async function writeKept(store: DataStore, runId: string): Promise<boolean> {
  // Each statement sees what is committed as it starts, whatever the server's default: the row is
  // looked for after the lock was waited for, and must be seen then.
  const read = store.owner.transaction().setIsolationLevel("read committed");
  return read.execute(async (trx) => {
    const { rows } = await sql<{ standby: boolean }>`
      select pg_is_in_recovery() as standby, set_config('lock_timeout', '2000', true)
    `.execute(trx);
    if (rows[0]?.standby)
      throw new Error("The database is a standby: it may lack the last writes.");
    await sql`select pg_advisory_xact_lock(${writeLock(runId)})`.execute(trx);
    const kept = await trx
      .selectFrom("data_model_write")
      .select("model_run_id")
      .where("model_run_id", "=", runId)
      .executeTakeFirst();
    return !!kept;
  });
}

/** A Postgres error that ended a run, in words for a person. */
export function stopped(error: unknown, timeoutMs: number, tempFileLimitMb: number): unknown {
  const { code, message = "" } = error as { code?: string; message?: string };
  if (code === "57014") {
    return message.includes("statement timeout")
      ? new RunStopped(
          "failed",
          "timeout",
          `The run took longer than ${duration(timeoutMs)}, the most one statement may take (MODEL_STATEMENT_TIMEOUT_MS), and was stopped. Nothing was written. Narrow the SELECT, or add an index on what it joins and filters by.`,
        )
      : new RunStopped("cancelled", "cancelled", "The run was canceled. Nothing was written.");
  }
  // `configuration_limit_exceeded`: more temporary files than one statement may spill to.
  if (code === "53400" && message.includes("temp_file_limit")) {
    return new RunStopped(
      "failed",
      "temp_files",
      `The run needed more than ${tempFileLimitMb.toLocaleString("en-US")} MB of Postgres's temporary files, the most one statement may use (MODEL_TEMP_FILE_LIMIT_MB), and was stopped. Nothing was written. Narrow the SELECT, or add an index on what it joins, groups and sorts by.`,
    );
  }
  if (code === "55P03") {
    return new RunStopped(
      "failed",
      "locked",
      `A table the model reads or writes was held by another change, such as a deploy, for over ${LOCK_TIMEOUT_MS / 1000} seconds. Nothing was written. Run it again.`,
    );
  }
  if (code === "42703") {
    const column = /column vx_m\.(?:"([^"]+)"|(\S+)) does not exist/.exec(message);
    if (column) {
      return new RunStopped(
        "failed",
        "columns_changed",
        `The SELECT no longer gives the column "${column[1] ?? column[2]}" its table has. Deploy the model again to change its table.`,
      );
    }
  }
  if (code && /^(22|23|42)/.test(code)) {
    return new RunStopped(
      "failed",
      "write_failed",
      `Postgres refused the write: ${message}. Nothing was written.`,
    );
  }
  return error;
}

/** What a run that says nothing about its model tells a person to do. */
export const TRY_AGAIN =
  "Run it again. If the model runs when its inputs change, Volvel tries it again by itself.";
export const CONNECTION_LOST =
  "The connection to the database was lost while the model ran. This happens, for example, when the database restarts.";

/**
 * A run that the database ended for a reason of its own before its rows were saved, in words for a
 * person: the database was away (`isDatabaseAway`), it lost to other work (40), or the database had no
 * room (53). It says nothing about the model, so the change it was started for is tried again
 * (`NOT_TRIED`). Undefined for any other error.
 */
export function interrupted(error: unknown): RunStopped | undefined {
  const said = interruptedWords(error);
  if (!said) return undefined;
  return new RunStopped("failed", "interrupted", `${said} Nothing was written. ${TRY_AGAIN}`);
}

function interruptedWords(error: unknown): string | undefined {
  const { code = "" } = (error ?? {}) as { code?: string };
  if (code === "53300" || isPoolTimeout(error)) {
    return "The database had no free connection for the run.";
  }
  if (code === "25006") {
    return "The database takes no writes now. This happens, for example, while another server takes over from it.";
  }
  if (isDatabaseAway(error)) return CONNECTION_LOST;
  if (/^40/.test(code)) {
    return "The database stopped the run, because it and other work were waiting for each other.";
  }
  if (code === "53100") {
    return "The database's disk is full, so the rows could not be saved. Ask the operator to make room on the disk.";
  }
  if (code === "53200") return "The database had no memory left for the run.";
  if (/^53/.test(code)) return "The database reached one of its limits.";
  return undefined;
}

const duration = (ms: number) => {
  const [count, unit] =
    ms % 60_000 === 0 ? [ms / 60_000, "minute"] : [Math.round(ms / 1000), "second"];
  return `${count} ${unit}${count === 1 ? "" : "s"}`;
};

/**
 * The keys a SELECT gives more than once, read after a merge's or a history's write was refused
 * for them, from the same SELECT in the same transaction (decision 0012 §3).
 */
async function repeatedKeys(
  trx: Trx,
  plan: Prepared,
  select: string,
  bound: unknown[],
): Promise<RunStopped> {
  const names = plan.unique.map((column) => column.name);
  const keyed = names.map(q).join(", ");
  const found = await trx.executeQuery<{ keys: string; rows: string; sample: unknown[][] }>(
    CompiledQuery.raw(
      `select count(*) as keys, coalesce(sum(n), 0) as rows, (array_agg(k order by n desc))[1:${SAMPLE}] as sample from (select jsonb_build_array(${keyed}) as k, count(*) as n from (${select}) as vx_m group by ${keyed} having count(*) > 1) as r`,
      bound,
    ),
  );
  const row = found.rows[0];
  const keys = Number(row?.keys ?? 0);
  const rows = Number(row?.rows ?? 0);
  const examples = (row?.sample ?? [])
    .map(
      (values) =>
        `(${values.map((value) => (value === null ? "empty" : String(value))).join(", ")})`,
    )
    .join(", ");
  return new RunStopped(
    "failed",
    "repeated_key",
    `The key (${names.join(", ")}) is given more than once by the SELECT: ${keys === 1 ? "one key" : `${keys} keys`}, in ${rows} rows${examples ? `, such as ${examples}` : ""}. Nothing was written. Change the SELECT so that each key comes once, or ${plan.mode === "history" ? "key" : "merge"} on more columns.`,
  );
}

/** A failed test, in a sentence. */
function testSentence(result: ModelTestResult): string {
  const { test, failing } = result;
  const rows = failing === 1 ? "1 row" : `${failing.toLocaleString("en-US")} rows`;
  switch (test.type) {
    case "not_null":
      return `"${test.column}" is empty in ${rows}.`;
    case "unique":
      return `${failing === 1 ? "1 value" : `${failing.toLocaleString("en-US")} values`} of (${test.columns.join(", ")}) ${failing === 1 ? "is" : "are"} held by more than one row.`;
    case "accepted_values":
      return `"${test.column}" holds a value not in its list in ${rows}.`;
    case "references":
      return `"${test.column}" holds a value not in "${test.table}"'s "${test.to ?? "id"}" in ${rows}.`;
    case "sql":
      return `The test "${test.name}" found ${rows} that break its rule${test.description ? `: ${test.description.replace(/\.$/, "")}` : ""}.`;
  }
}

/**
 * One test, on the rows the run wrote. A replace of the whole table wrote every row; an append, a
 * merge or a replace of a window the rows whose `updated_at` is this transaction's time; a history
 * the current versions it opened or changed in place, since a closed version was tested when it
 * was opened (decision 0020 §7). `unique` looks at the whole table, since a row written now may
 * repeat one written before, and at a history's current versions. A reference to a history's
 * table is to its current versions.
 */
async function runTest(
  trx: Trx,
  plan: Prepared,
  test: ModelTest,
  whole: boolean,
): Promise<ModelTestResult> {
  const physical = (name: string) => {
    if (name === "id") return "id";
    const found = plan.every.find((column) => column.name === name);
    if (!found) {
      throw new RunStopped(
        "failed",
        "test_invalid",
        `A test names "${name}", which the table has no column for.`,
      );
    }
    return found.physical;
  };
  const current = plan.history ? sql.ref(`vx_t.${plan.history.current.physical}`) : undefined;
  const written = whole
    ? sql`true`
    : current
      ? sql`vx_t.updated_at = now() and ${current}`
      : sql`vx_t.updated_at = now()`;
  if (test.type === "sql") {
    // `this` is the rows the run wrote, picked by the same condition as the other tests' (#629).
    // The test's SQL is checked again, as the model's is on every run (decision 0012 §1). Its
    // rows are counted, and only the first few are read.
    const where = whole
      ? undefined
      : current
        ? `vx_t.updated_at = now() and vx_t.${q(plan.history?.current.physical as string)}`
        : "vx_t.updated_at = now()";
    let checked: CheckedQuery;
    try {
      checked = await rebuiltTest(
        plan.table.name,
        plan.tests.indexOf(test),
        test,
        plan.catalog,
        plan.table,
        plan.workspaceId,
        where,
      );
    } catch (error) {
      if (!(error instanceof HttpError)) throw error;
      const said = error.issues?.map((issue) => issue.message).join(" ") || error.message;
      throw new RunStopped("failed", "test_invalid", `The test "${test.name}": ${said}`);
    }
    // As JSON text, which keeps the columns in the order the SELECT gives them.
    const found = await trx.executeQuery<{ n: string; row: string }>(
      CompiledQuery.raw(
        await holdQuery(
          checked.sql,
          (query) =>
            `select count(*) over () as n, row_to_json(vx_s)::text as row from (${query}) as vx_s limit ${MODEL_SQL_TEST_SAMPLE}`,
        ).catch((error) => {
          if (!(error instanceof QueryRefused)) throw error;
          throw new RunStopped(
            "failed",
            "test_invalid",
            `The test "${test.name}": ${error.message}`,
          );
        }),
      ),
    );
    const failing = Number(found.rows[0]?.n ?? 0);
    const sample = found.rows.map((row) => JSON.parse(row.row) as Record<string, unknown>);
    return {
      test,
      passed: failing === 0,
      failing,
      sample,
      ...(sample[0] ? { columns: Object.keys(sample[0]) } : {}),
    };
  }

  const byName = new Map(plan.every.map((column) => [column.physical, column.name]));
  // A row by the names its columns have now: a retired column's values are left out.
  const named = (row: Record<string, unknown>) =>
    Object.fromEntries(
      Object.entries(row).flatMap(([key, value]) => {
        const name = ["id", "created_at", "updated_at"].includes(key) ? key : byName.get(key);
        return name ? [[name, value]] : [];
      }),
    );

  if (test.type === "unique") {
    const columns = test.columns.map(physical);
    const ids = sql.join(columns.map((name) => sql.id(name)));
    const pairs = sql.join(
      test.columns.map((name, at) => sql`${name}::text, ${sql.id(columns[at] as string)}`),
    );
    const found = await sql<{ n: string; value: Record<string, unknown>; times: string }>`
      select count(*) over () as n, jsonb_build_object(${pairs}) as value, count(*) as times
      from ${sql.id(workspaceSchema(plan.workspaceId), plan.table.physicalName)} as vx_t
      ${current ? sql`where ${current}` : sql``}
      group by ${ids} having count(*) > 1 order by count(*) desc limit ${SAMPLE}
    `.execute(trx);
    const failing = Number(found.rows[0]?.n ?? 0);
    return {
      test,
      passed: failing === 0,
      failing,
      sample: found.rows.map((row) => ({ ...row.value, rows: Number(row.times) })),
    };
  }

  const column = sql.ref(`vx_t.${physical(test.column)}`);
  let broken: ReturnType<typeof sql>;
  if (test.type === "not_null") {
    broken = sql`${column} is null`;
  } else if (test.type === "accepted_values") {
    // A number is matched as a number (1 is 1.0), and any value by how it is written.
    broken = sql`${column} is not null and not (
      ${column}::text = any(${test.values.map(String)}::text[])
      or ${JSON.stringify(test.values)}::jsonb @> jsonb_build_array(to_jsonb(${column})))`;
  } else {
    const other = plan.catalog.find((one) => one.name === test.table);
    const to = test.to ?? "id";
    const toColumn =
      to === "id" || to === "created_at" || to === "updated_at"
        ? to
        : other?.columns.find((one) => one.status === "active" && one.name === to)?.physicalName;
    if (!other || !toColumn) {
      throw new RunStopped(
        "failed",
        "test_invalid",
        other
          ? `A test of "${test.column}" names "${test.table}"'s "${to}", which that table has no column for.`
          : `A test of "${test.column}" names "${test.table}", which the workspace has no table for.`,
      );
    }
    const schema = workspaceSchema(plan.workspaceId);
    const theirs = (await columnTypes(trx, schema, other.physicalName)).get(toColumn);
    const ours = plan.every.find((one) => one.name === test.column)?.type;
    const theirCurrent = await currentColumnOf(trx, schema, other.physicalName);
    // Compared as they are when they are of one type, so an index on theirs is used; as text otherwise.
    const same = theirs === ours || (test.column === "id" && theirs === "uuid");
    const left = same ? sql`vx_o.${sql.id(toColumn)}` : sql`vx_o.${sql.id(toColumn)}::text`;
    const right = same ? sql`${column}` : sql`${column}::text`;
    broken = sql`${column} is not null and not exists (
      select 1 from ${sql.id(schema, other.physicalName)} as vx_o where ${left} = ${right}
      ${theirCurrent ? sql`and vx_o.${sql.id(theirCurrent)}` : sql``})`;
  }
  const found = await sql<{ n: string; row: Record<string, unknown> }>`
    select count(*) over () as n, to_jsonb(vx_t) as row from ${sql.id(workspaceSchema(plan.workspaceId), plan.table.physicalName)} as vx_t
    where ${written} and ${broken} limit ${SAMPLE}
  `.execute(trx);
  const failing = Number(found.rows[0]?.n ?? 0);
  return {
    test,
    passed: failing === 0,
    failing,
    sample: found.rows.map((row) => named(row.row)),
  };
}
