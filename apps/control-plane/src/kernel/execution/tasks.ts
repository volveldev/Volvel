/**
 * Tasks: work the tenant's execution context does for the platform that is not
 * a run of a script (decision 0001). The control plane never runs a tenant's
 * code, and does not reach a tenant's systems, to do these: it queues a task,
 * and a worker that takes that kind claims it, does it in a process of its own,
 * and reports what it found.
 */
import { newId, sql } from "@volvel/db";
import { isSourceConnectorName, noSourceReaderWords, READ_BY_EVERY_WORKER } from "@volvel/manifest";
import type { Db, Trx } from "../audit.js";
import { conflict, notFound } from "../errors.js";
import type { Kernel } from "../kernel.js";
import { storable } from "../storable.js";
import type { WorkerScope } from "./runs.js";
import {
  type MachineClaim,
  machineHasRoom,
  mustHold,
  noTaker,
  onMachine,
  readersOf,
  seeWorker,
  workerHeardSince,
} from "./workers.js";

export const TASK_KINDS = [
  "describe",
  "deliver",
  "test-connection",
  "describe-source",
  "extract",
  "read-source",
] as const;
export type TaskKind = (typeof TASK_KINDS)[number];

/**
 * The kinds that read a data source on the worker, given it by `GET /worker/tasks/:id/source`
 * (decision 0018): `read-source` reads one for a person, where only workers reach it (decision
 * 0024 §3).
 */
export const SOURCE_TASK_KINDS: readonly TaskKind[] = ["describe-source", "extract", "read-source"];

/** The kinds a person often waits for, which a worker keeps a slot of its own for (decision 0024 §3). */
export const SHORT_TASK_KINDS: readonly TaskKind[] = [
  "read-source",
  "describe-source",
  "test-connection",
];

/** How long a task may wait for a worker before whoever asked is told nobody took it. */
const WAIT: Record<TaskKind, number> = {
  describe: 10 * 60_000,
  deliver: 60 * 60_000,
  "test-connection": 2 * 60_000,
  "describe-source": 10 * 60_000,
  extract: 10 * 60_000,
  // A person waits for it: no longer than the extract editor's read (decision 0024 §6).
  "read-source": 30_000,
};
/** How long a task may take once a worker has it, and the memory its process may use. */
const TASK_SECONDS = 30;
const TASK_MEMORY_MB = 256;

/**
 * A task's limits by its kind. An extract reads a whole table and lands it: it may take as long
 * as a model's run may (`MODEL_STATEMENT_TIMEOUT_MS`, decision 0018 §1), with room for a fetch of
 * 5,000 rows beside the chunks in flight.
 */
export function taskLimits(kernel: Kernel, kind: TaskKind): { seconds: number; memoryMb: number } {
  if (kind === "extract") {
    return {
      seconds: Math.ceil(kernel.config.limits.modelStatementTimeoutMs / 1000),
      memoryMb: 512,
    };
  }
  return { seconds: TASK_SECONDS, memoryMb: TASK_MEMORY_MB };
}

/** A running task whose worker has said nothing for this long is failed. */
const SILENT_MS = 60_000;
/** The largest result a task may report. */
export const MAX_RESULT_BYTES = 256 * 1024;

export interface TaskRow {
  id: string;
  tenant_id: string;
  workspace_id: string;
  pool: string | null;
  kind: TaskKind;
  /** The connector of the data source it reads (decision 0023 §9); null for a task that reads none. */
  connector: string | null;
  request: Record<string, unknown>;
  subject: string | null;
  status: "queued" | "running" | "succeeded" | "failed";
  result: unknown;
  error: { message: string } | null;
  attempt: number;
  worker_id: string | null;
  created_at: Date;
  started_at: Date | null;
  finished_at: Date | null;
}

export type TaskOutcome =
  | { result: unknown }
  /** `described`: what an extract's check read of its table, when it found it changed (#597). */
  | { error: { message: string; described?: unknown } };

/**
 * What happens when a task of a kind ends, however it ends. It runs in the transaction that ends
 * the task, with `db`: whoever sees the task ended sees what its ending wrote (#89). What it
 * returns, if anything, is done once that transaction has committed: work that reads the task as
 * ended from another connection (an extract's model run, moved on with its pipeline run).
 */
type Ended = (
  kernel: Kernel,
  task: TaskRow,
  outcome: TaskOutcome,
  db: Trx,
) => Promise<void | (() => Promise<void>)>;
const ended = new Map<TaskKind, Ended>();

/** Says what to do when a task of `kind` ends. One per kind. */
export function onTaskEnded(kind: TaskKind, handler: Ended) {
  ended.set(kind, handler);
}

/**
 * The connector of the data source at `path` as deployed in the workspace (decision 0023 §9):
 * Postgres for one that names none, or is not there.
 */
export async function connectorOf(
  db: Db | Trx,
  workspaceId: string,
  path: string,
): Promise<string> {
  // The definition at the exact path the extract or read names, as deployed now: the task reads
  // the source bound at that path, so a source renamed away is not followed (as `poolOf`).
  const row = await db
    .selectFrom("resource")
    .select(sql<string | null>`body->>'connector'`.as("connector"))
    .where("workspace_id", "=", workspaceId)
    .where("kind", "=", "data_source")
    .where("path", "=", path)
    .executeTakeFirst();
  return isSourceConnectorName(row?.connector) ? row.connector : "postgres";
}

/**
 * Queues a task for the tenant's workers. A task that reads a data source carries the source's
 * connector, given or else read from its deployed definition: only a worker that reads it takes
 * the task.
 */
export async function queueTask(
  db: Db | Trx,
  task: {
    tenantId: string;
    workspaceId: string;
    pool?: string | null;
    kind: TaskKind;
    request: Record<string, unknown>;
    subject?: string;
    /** The source's connector, when the caller knows it better than what is deployed. */
    connector?: string | undefined;
    /** How long it may wait for a worker, when not its kind's: a scheduled health check's 2 minutes. */
    waitMs?: number;
  },
): Promise<TaskRow> {
  const source = task.request.source;
  const connector = SOURCE_TASK_KINDS.includes(task.kind)
    ? (task.connector ??
      (typeof source === "string" ? await connectorOf(db, task.workspaceId, source) : "postgres"))
    : null;
  return (await db
    .insertInto("task")
    .values({
      id: newId(),
      tenant_id: task.tenantId,
      workspace_id: task.workspaceId,
      pool: task.pool ?? null,
      kind: task.kind,
      connector,
      request: JSON.stringify(task.request),
      subject: task.subject ?? null,
      expires_at: new Date(Date.now() + (task.waitMs ?? WAIT[task.kind])),
    })
    .returningAll()
    .executeTakeFirstOrThrow()) as TaskRow;
}

/**
 * The worker pool that can reach a connection: the pool a script that uses it runs on (the first
 * by path, when several name one), or the default pool when none names a pool. A Test, or a test
 * alert, then speaks for the network a script would.
 */
export async function poolOfConnection(
  db: Db | Trx,
  workspaceId: string,
  connection: string,
): Promise<string | null> {
  const found = await sql<{ pool: string }>`
    select body->>'worker' as pool from resource
    where workspace_id = ${workspaceId} and kind in ('script', 'trigger_source')
      and body->>'worker' is not null
      and (
        coalesce(body->'uses'->'connections', '[]'::jsonb) @> to_jsonb(${connection}::text)
        or body->'onFailure'->>'notify' = ${connection}
      )
    order by path limit 1
  `.execute(db);
  return found.rows[0]?.pool ?? null;
}

/** The oldest queued task a worker may take, now its own; or nothing. */
export async function claimTask(
  kernel: Kernel,
  scope: WorkerScope,
  workerId: string,
  kinds: readonly string[],
  /** The machine the worker shares with others, whose slots it must keep within. */
  machine?: MachineClaim,
  /**
   * The connectors the worker reads (decision 0023 §9). A worker that says nothing reads
   * Postgres only: a worker older than 0.12 refuses any other.
   */
  connectors: readonly string[] = READ_BY_EVERY_WORKER,
): Promise<TaskRow | undefined> {
  const wanted = kinds.filter((kind): kind is TaskKind =>
    (TASK_KINDS as readonly string[]).includes(kind),
  );
  if (wanted.length === 0) return undefined;
  const take = (db: Db | Trx) => takeTask(db, scope, workerId, wanted, connectors);
  if (!machine) return take(kernel.db);
  // A worker that shares its machine takes a task only when the machine has room.
  return onMachine(
    machine,
    (noteFull, noteShare) =>
      kernel.db.transaction().execute(async (trx) => {
        const room = await machineHasRoom(trx, machine, scope.tenantId);
        if (room === "full") noteFull();
        if (room === "share") noteShare();
        return room === "room" ? take(trx) : undefined;
      }),
    scope.tenantId,
  );
}

async function takeTask(
  db: Db | Trx,
  scope: WorkerScope,
  workerId: string,
  wanted: TaskKind[],
  connectors: readonly string[],
): Promise<TaskRow | undefined> {
  const claimed = await sql<TaskRow>`
    update task set status = 'running', worker_id = ${workerId}, started_at = now(),
      last_heartbeat_at = now(), attempt = attempt + 1
    where id = (
      select id from task
      where tenant_id = ${scope.tenantId} and status = 'queued' and expires_at > now()
        and kind in (${sql.join(wanted)})
        ${scope.workspaceId ? sql`and workspace_id = ${scope.workspaceId}` : sql``}
        and pool is not distinct from ${scope.pool}
        and (connector is null or connector = any(${sql.val([...connectors])}::text[]))
      order by created_at
      limit 1
      for update skip locked
    )
    returning *
  `.execute(db);
  return claimed.rows[0];
}

/** A task the worker holds, or an error saying why it may not touch it. */
export async function heldTask(db: Db | Trx, scope: WorkerScope, id: string): Promise<TaskRow> {
  let query = db
    .selectFrom("task")
    .selectAll()
    .where("id", "=", id)
    .where("tenant_id", "=", scope.tenantId);
  if (scope.workspaceId) query = query.where("workspace_id", "=", scope.workspaceId);
  const task = (await query.executeTakeFirst()) as TaskRow | undefined;
  if (!task) throw notFound("The task");
  if (task.status !== "running") {
    throw conflict("This task is no longer in progress. Its result is not recorded.");
  }
  await mustHold(db, scope, task.worker_id);
  return task;
}

/**
 * Records that the worker holding a task is still at it. A worker whose places are all taken asks
 * for no more work, so this is how it is heard from: what waits for its pool waits for its turn.
 */
export async function beatTask(kernel: Kernel, scope: WorkerScope, id: string) {
  const held = await heldTask(kernel.db, scope, id);
  if (held.worker_id) await seeWorker(kernel, scope, held.worker_id);
  await kernel.db
    .updateTable("task")
    .set({ last_heartbeat_at: new Date() })
    .where("id", "=", id)
    .execute();
}

/** Ends a task with what the worker found, or why it could not, and does what its kind does then. */
export async function endTask(
  kernel: Kernel,
  scope: WorkerScope | undefined,
  id: string,
  reported: TaskOutcome,
) {
  // What a data source or another system said is kept, and handed on, as the database can hold it.
  const outcome = storable(reported);
  const task = scope
    ? await heldTask(kernel.db, scope, id)
    : ((await kernel.db
        .selectFrom("task")
        .selectAll()
        .where("id", "=", id)
        .executeTakeFirstOrThrow()) as TaskRow);
  const succeeded = "result" in outcome;
  // The task is ended, and what its kind does then is done, in one transaction. Ended first and
  // done after, a reader who waited for the task could find it succeeded and its work not yet
  // there: a draft's schema read from code, missing for a moment (#89).
  const after = await kernel.db.transaction().execute(async (trx) => {
    const finished = await trx
      .updateTable("task")
      .set({
        status: succeeded ? "succeeded" : "failed",
        result: succeeded ? JSON.stringify(outcome.result ?? null) : null,
        error: succeeded ? null : JSON.stringify(outcome.error),
        finished_at: new Date(),
      })
      .where("id", "=", id)
      .where("status", "in", ["queued", "running"])
      .returningAll()
      .executeTakeFirst();
    // Another ended it first: what it did stands.
    if (!finished) return undefined;
    const handler = ended.get(task.kind);
    if (!handler) return undefined;
    // A handler that fails leaves the task ended, as before: its work alone is undone.
    await sql`savepoint task_ended`.execute(trx);
    try {
      return await handler(kernel, finished as TaskRow, outcome, trx);
    } catch (error) {
      await sql`rollback to savepoint task_ended`.execute(trx);
      kernel.log.error({ err: error, taskId: id, kind: task.kind }, "a task's ending failed");
      return undefined;
    }
  });
  if (typeof after === "function") {
    await after().catch((error) =>
      kernel.log.error({ err: error, taskId: id, kind: task.kind }, "a task's ending failed"),
    );
  }
}

/**
 * Why a queued task that reads a data source has nobody to take it, when that is its connector:
 * workers of its pool are online, and none reads it (decision 0023 §9), or none copies a source's
 * tables at all (#1206). Undefined when one does,
 * when none is online (the task waits as any does), and for a task that reads no source.
 */
export async function noReaderFor(
  db: Db | Trx,
  task: Pick<TaskRow, "tenant_id" | "workspace_id" | "pool" | "connector" | "kind">,
): Promise<string | undefined> {
  if (!task.connector) return undefined;
  if (task.kind === "extract") {
    const at = { tenantId: task.tenant_id, workspaceId: task.workspace_id, pool: task.pool };
    const none = await noTaker(db, at, "extract");
    if (none) return none;
  }
  const { online, reading } = await readersOf(
    db,
    { tenantId: task.tenant_id, workspaceId: task.workspace_id, pool: task.pool },
    task.connector,
  );
  return online > 0 && reading === 0 ? noSourceReaderWords(task.pool, task.connector) : undefined;
}

/** How long an extract's read waits on, once its wait is over and a worker of its pool is there. */
const WAIT_ON_SECONDS = 60;

/**
 * Fails tasks nobody will finish: one whose worker went silent, and one that
 * waited longer than its kind allows for a worker to take it. A task that waited for a worker
 * that reads its source's connector says so. An extract's read waits on while a worker that could
 * take it was heard from in its wait: the worker is busy, and the read waits for its turn.
 */
export async function sweepTasks(kernel: Kernel): Promise<number> {
  const waitsOn = sql`kind = 'extract'
    and ${workerHeardSince("task", new Date(Date.now() - WAIT.extract))}`;
  await sql`
    update task set expires_at = now() + make_interval(secs => ${WAIT_ON_SECONDS})
    where status = 'queued' and expires_at <= now() and ${waitsOn}
  `.execute(kernel.db);
  const stuck = await sql<
    Pick<TaskRow, "id" | "status" | "tenant_id" | "workspace_id" | "pool" | "connector" | "kind">
  >`
    select id, status, tenant_id, workspace_id, pool, connector, kind from task
    where (status = 'running' and last_heartbeat_at < now() - make_interval(secs => ${SILENT_MS / 1000}))
       -- A wait can end after the statement above: the next sweep lets that one wait on.
       or (status = 'queued' and expires_at <= now() and not (${waitsOn}))
    limit 200
  `.execute(kernel.db);
  for (const task of stuck.rows) {
    const unread = task.status === "queued" ? await noReaderFor(kernel.db, task) : undefined;
    await endTask(kernel, undefined, task.id, {
      error: {
        message:
          unread ??
          (task.status === "queued"
            ? "No worker took it in time. Start a worker for this workspace, or let the instance start one."
            : "Its worker stopped responding."),
      },
    });
  }
  return stuck.rows.length;
}

/** A task as the API shows it. */
export function toTask(row: TaskRow) {
  // A preview's rows of a data source are read with `data_source:read`, from its own route.
  let result = row.result ?? null;
  if (
    row.kind === "describe-source" &&
    result &&
    typeof result === "object" &&
    "sample" in result
  ) {
    const { sample: _sample, ...rest } = result as Record<string, unknown>;
    result = rest;
  }
  return {
    id: row.id,
    kind: row.kind,
    subject: row.subject,
    status: row.status,
    result,
    error: row.error ? { message: row.error.message } : null,
    createdAt: row.created_at.toISOString(),
    finishedAt: row.finished_at ? row.finished_at.toISOString() : null,
  };
}
