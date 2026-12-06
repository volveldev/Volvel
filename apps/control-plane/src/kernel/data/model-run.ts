import {
  CompiledQuery,
  type DataStore,
  type LandingColumn,
  type ModelRunStatus,
  newId,
  sql,
} from "@volvel/db";
import { MODEL_KIND, type ModelBody, type ModelTest } from "@volvel/manifest";
import type { CheckedQuery } from "@volvel/sql";
import type { Trx } from "../audit.js";
import { HttpError } from "../errors.js";
import { publishPlatformEvent } from "../flows/events.js";
import type { Kernel } from "../kernel.js";
import { resolveResource } from "../resolve.js";
import { loadCatalog, workspaceSchema } from "./apply.js";
import { rebuiltSelect } from "./derived.js";
import { clearLanding, type LandedRows, stagingName } from "./landing.js";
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
  /** Up to five of them, by the derived table's column names. For `unique`, each value and how many rows hold it. */
  sample: Record<string, unknown>[];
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
  try {
    store = await kernel.data.forTenant(started.tenant_id);
    const prepared = await prepare(kernel, store, started, session);
    table = prepared.table;
    await kernel.db
      .updateTable("model_run")
      .set({
        statement: prepared.statement,
        input_marks: JSON.stringify(prepared.marks),
        write_mode: prepared.mode,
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
    if (error instanceof RunStopped) {
      outcome = {
        status: error.status,
        error: { code: error.code, message: error.message },
        ...(error.tests ? { tests: error.tests } : {}),
        ...(error.counted ? { counted: error.counted } : {}),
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
  const counted = written ?? outcome.counted;
  const finished = await kernel.db
    .updateTable("model_run")
    .set({
      status: outcome.status,
      finished_at: new Date(),
      backend_pid: null,
      rows_given: counted?.given ?? null,
      rows_inserted: written?.inserted ?? null,
      rows_updated: written?.updated ?? null,
      rows_deleted: written?.deleted ?? null,
      rows_read: counted ? JSON.stringify(counted.read) : null,
      tests: outcome.tests ? JSON.stringify(outcome.tests) : null,
      error: outcome.error ? JSON.stringify(outcome.error) : null,
    })
    .where("id", "=", runId)
    .returningAll()
    .executeTakeFirstOrThrow();
  if (written && store && table && written.inserted + written.updated + written.deleted > 0) {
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

interface Prepared {
  /** The model run, named in the write's own transaction (decision 0014 §3). */
  runId: string;
  workspaceId: string;
  mode: "replace" | "append" | "merge";
  table: CatalogTable;
  catalog: CatalogTable[];
  /** What the rows come from: the tenant's SELECT as checked, or a landing session's staging table. */
  select: string;
  /** The workspace tables it reads, by name. None for landed rows: the worker read them. */
  inputs: string[];
  columns: WrittenColumn[];
  key: WrittenColumn[];
  tests: ModelTest[];
  /** The statement the platform built, without the plan that counts what it did. */
  statement: string;
  insert: string;
  marks: Record<string, number>;
}

/** A model as deployed, its derived table, and the columns a run writes into it. */
export interface ModelTarget {
  path: string;
  body: ModelBody;
  catalog: CatalogTable[];
  table: CatalogTable;
  columns: WrittenColumn[];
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
        .select(["id", "path", "body"])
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
  const columns = table.columns
    .filter((column) => column.status === "active")
    .map((column) => ({
      name: column.name,
      physical: column.physicalName,
      type: types.get(column.physicalName) ?? "text",
    }));
  return { path: resource.path, body, catalog, table, columns };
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
  run: { id: string; workspace_id: string; model_path: string; resource_id: string | null },
  landed?: LandedRows,
): Promise<Prepared> {
  const { path, body, catalog, table, columns } = await modelTarget(kernel, store, run);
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
  const mode = body.writeMode ?? "replace";
  const key =
    mode === "merge"
      ? (body.mergeKey ?? []).map((name) => {
          const found = columns.find((column) => column.name === name);
          if (!found) {
            throw new RunStopped(
              "failed",
              "no_key",
              `The table has no column "${name}" for the key to merge on: deploy the model again.`,
            );
          }
          return found;
        })
      : [];

  const target = `${q(schema)}.${q(table.physicalName)}`;
  const most = kernel.config.limits.modelRowsMost;
  // The tenant's SELECT, as `checkQuery` wrote it again, is the only part not written here. One
  // row past the most is read, to know there were more, and nothing after it.
  const source = `(select * from (${select}) as vx_q limit ${most + 1}) as vx_m`;
  const rest = columns.filter((column) => !key.includes(column));
  let insert = `insert into ${target} as vx_t (id${columns.map((c) => `, ${q(c.physical)}`).join("")}) select vx.uuid7()${columns.map((c) => `, vx_m.${q(c.name)}::${c.type}`).join("")} from ${source}`;
  if (mode === "merge") {
    insert += ` on conflict (${key.map((c) => q(c.physical)).join(", ")}) `;
    // A row whose values are the same is not written, so its `updated_at` stays and the count of
    // changed rows is true.
    insert +=
      rest.length === 0
        ? "do nothing"
        : `do update set ${rest.map((c) => `${q(c.physical)} = excluded.${q(c.physical)}`).join(", ")}, updated_at = now() where (${rest.map((c) => `vx_t.${q(c.physical)}`).join(", ")}) is distinct from (${rest.map((c) => `excluded.${q(c.physical)}`).join(", ")})`;
  }
  const statement = mode === "replace" ? `delete from ${target};\n${insert};` : `${insert};`;

  // Each input's change mark as the run starts, for "inputs changed" (decision 0014 §5).
  const read = catalog.filter((one) => inputs.includes(one.name));
  const marked =
    read.length === 0
      ? []
      : await store.owner
          .selectFrom("data_mark")
          .select(["table_id", "sequence"])
          .where(
            "table_id",
            "in",
            read.map((one) => one.id),
          )
          .execute();
  const marks = Object.fromEntries(
    read.map((one) => [
      one.name,
      Number(marked.find((mark) => mark.table_id === one.id)?.sequence ?? 0),
    ]),
  );
  return {
    runId: run.id,
    workspaceId: run.workspace_id,
    mode,
    table,
    catalog,
    select,
    inputs,
    columns,
    key,
    tests: body.tests ?? [],
    statement,
    insert,
    marks,
  };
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
  "Parent Relationship"?: string;
  "Tuples Inserted"?: number;
  "Conflicting Tuples"?: number;
  "Rows Removed by Conflict Filter"?: number;
  Plans?: PlanNode[];
}

const actual = (node: PlanNode | undefined) =>
  Math.round((node?.["Actual Rows"] ?? 0) * (node?.["Actual Loops"] ?? 1));

/** Rows each table was read for, by its name in the database, from every scan of the plan. */
function scanned(node: PlanNode, into: Map<string, number>) {
  if (node["Relation Name"] && node["Node Type"] !== "ModifyTable") {
    into.set(node["Relation Name"], (into.get(node["Relation Name"]) ?? 0) + actual(node));
  }
  for (const child of node.Plans ?? []) scanned(child, into);
}

/**
 * The write, in one transaction on the model pool, as the data role under a claim that reads
 * every row and writes only this table (decision 0012 §4). Rolled back by any `RunStopped`.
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
      let deleted = 0;
      if (plan.mode === "replace") {
        // Readers see the rows there were until this transaction commits (decision 0012 §3).
        const gone = await sql`delete from ${target}`.execute(trx);
        deleted = Number(gone.numAffectedRows ?? 0);
      }
      await signed();
      if (plan.mode === "merge") await sql`savepoint vx_write`.execute(trx);
      let root: PlanNode;
      try {
        // The plan of the write as it ran: what it inserted, what it found already there, and
        // how many rows it read from each input, counted by Postgres (decision 0014 §1).
        const explained = await trx.executeQuery<{ "QUERY PLAN": { Plan: PlanNode }[] }>(
          CompiledQuery.raw(
            `explain (analyze, timing off, summary off, format json) ${plan.insert}`,
          ),
        );
        root = explained.rows[0]?.["QUERY PLAN"][0]?.Plan as PlanNode;
      } catch (error) {
        if ((error as { code?: string }).code !== "21000" || plan.mode !== "merge") throw error;
        await sql`rollback to savepoint vx_write`.execute(trx);
        await signed();
        throw await repeatedKeys(trx, plan);
      }
      // The rows the SELECT gave: the write's own input, beside the plans that read the claim.
      const given = actual(root.Plans?.find((one) => one["Parent Relationship"] === "Outer"));
      if (given > most) {
        throw new RunStopped(
          "failed",
          "too_many_rows",
          `The SELECT gives more than ${most.toLocaleString("en-US")} rows, the most one run may write (MODEL_ROWS_MOST). Nothing was written. Narrow the SELECT, or write it as a merge of what changed.`,
        );
      }
      const conflicting = root["Conflicting Tuples"] ?? 0;
      const inserted = root["Tuples Inserted"] ?? given;
      const updated = Math.max(conflicting - (root["Rows Removed by Conflict Filter"] ?? 0), 0);
      const byPhysical = new Map<string, number>();
      scanned(root, byPhysical);
      const read: Record<string, number> = {};
      for (const input of plan.catalog) {
        if (input.id === plan.table.id || !plan.inputs.includes(input.name)) continue;
        read[input.name] = byPhysical.get(input.physicalName) ?? 0;
      }

      const tests: ModelTestResult[] = [];
      for (const test of plan.tests) {
        await signed();
        tests.push(await runTest(trx, plan, test));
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
      return { given, inserted, updated, deleted, read, tests };
    });
  } catch (error) {
    if (error instanceof RunStopped) throw error;
    throw stopped(error, timeoutMs, kernel.config.limits.modelTempFileLimitMb);
  }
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

const duration = (ms: number) => {
  const [count, unit] =
    ms % 60_000 === 0 ? [ms / 60_000, "minute"] : [Math.round(ms / 1000), "second"];
  return `${count} ${unit}${count === 1 ? "" : "s"}`;
};

/**
 * The keys a merge's SELECT gives more than once, read after Postgres refused the write for them
 * (`21000`, which names none), from the same SELECT in the same transaction (decision 0012 §3).
 */
async function repeatedKeys(trx: Trx, plan: Prepared): Promise<RunStopped> {
  const names = plan.key.map((column) => column.name);
  const keyed = names.map(q).join(", ");
  const found = await trx.executeQuery<{ keys: string; rows: string; sample: unknown[][] }>(
    CompiledQuery.raw(
      `select count(*) as keys, coalesce(sum(n), 0) as rows, (array_agg(k order by n desc))[1:${SAMPLE}] as sample from (select jsonb_build_array(${keyed}) as k, count(*) as n from (${plan.select}) as vx_m group by ${keyed} having count(*) > 1) as r`,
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
    `The key (${names.join(", ")}) is given more than once by the SELECT: ${keys === 1 ? "one key" : `${keys} keys`}, in ${rows} rows${examples ? `, such as ${examples}` : ""}. Nothing was written. Change the SELECT so that each key comes once, or merge on more columns.`,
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
  }
}

/**
 * One test, on the rows the run wrote. A replace wrote every row; an append or a merge the rows
 * whose `updated_at` is this transaction's time. `unique` looks at the whole table, since a row
 * written now may repeat one written before.
 */
async function runTest(trx: Trx, plan: Prepared, test: ModelTest): Promise<ModelTestResult> {
  const physical = (name: string) => {
    if (name === "id") return "id";
    const found = plan.columns.find((column) => column.name === name);
    if (!found) {
      throw new RunStopped(
        "failed",
        "test_invalid",
        `A test names "${name}", which the table has no column for.`,
      );
    }
    return found.physical;
  };
  const written = plan.mode === "replace" ? sql`true` : sql`vx_t.updated_at = now()`;
  const byName = new Map(plan.columns.map((column) => [column.physical, column.name]));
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
    const ours = plan.columns.find((one) => one.name === test.column)?.type;
    // Compared as they are when they are of one type, so an index on theirs is used; as text otherwise.
    const same = theirs === ours || (test.column === "id" && theirs === "uuid");
    const left = same ? sql`vx_o.${sql.id(toColumn)}` : sql`vx_o.${sql.id(toColumn)}::text`;
    const right = same ? sql`${column}` : sql`${column}::text`;
    broken = sql`${column} is not null and not exists (
      select 1 from ${sql.id(schema, other.physicalName)} as vx_o where ${left} = ${right})`;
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
