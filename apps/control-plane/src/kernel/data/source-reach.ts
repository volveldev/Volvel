/**
 * A data source only workers reach (decision 0024, #593). Its binding says `reach: workers`, and
 * the control plane never connects to it: its Test and health check are `read-source` tasks
 * (`op: "check"`), its tables and schema are what a `describe-source` task last read of them, and
 * nothing writes to it. Each task goes to a worker of the source's pool (`poolOf`: the binding's,
 * the definition's `worker:`, the default), and only one that reads its connector takes it.
 *
 * The route waits for the task, not the browser: woken by the task's notification, and answered
 * at once with `503 no_worker` when no worker of the pool has been seen for a minute.
 *
 * `readThroughWorker` is the one way a read is asked: a page of rows, one row and a count
 * (`op: "select"`, #594) and scripts' `uses.sources` (#595) come through it too.
 */
import { sql } from "@volvel/db";
import { type CopyFacts, type DescribedSourceTable, describedCopyFacts } from "@volvel/manifest";
import type { Db, Trx } from "../audit.js";
import { HttpError } from "../errors.js";
import { endTask, noReaderFor, onTaskEnded, queueTask, type TaskRow } from "../execution/tasks.js";
import type { Kernel } from "../kernel.js";
import { type HealthResult, recordHealth } from "./health.js";
import { schemaReadRequest } from "./schema-reads.js";
import {
  editorReadWait,
  noWorkerForSource,
  poolOf,
  readSourceTables,
} from "./source-descriptions.js";
import { boundConnector, type SourceReach, sourceColumnMeta } from "./sources.js";

export interface SourceAt {
  tenantId: string;
  workspaceId: string;
}

/** A worker of a pool seen this recently is online (decision 0024 §6). */
export const ONLINE_SECONDS = 60;
/** How long a scheduled check waits for a worker to take it: a Test's `test-connection` wait. */
export const CHECK_WAIT_MS = 2 * 60_000;
/** How often the route looks at its task when no notification has woken it. */
const LOOK_MS = 250;
/** Past its claim, how long a worker has to answer: its task's 30 seconds, and a little more. */
const ANSWER_MS = 35_000;

/** What the pool is called in a sentence. */
export const poolWords = (pool: string | null) =>
  pool ? `the "${pool}" pool` : "the default pool";

/** A moment in words, the same on every replica: `3 December, 14:02 UTC`. */
const when = (at: Date) =>
  `${at.toLocaleString("en-GB", { day: "numeric", month: "long", timeZone: "UTC" })}, ${at.toLocaleString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "UTC" })} UTC`;

/** The words for a read asked while no worker of the source's pool is online (decision 0024 §6). */
export const noWorkerOnlineWords = (source: string, pool: string | null, lastSeen: Date | null) =>
  `No worker of ${poolWords(pool)} is online to read "${source}" (${lastSeen ? `last seen ${when(lastSeen)}` : "none has ever connected"}). Start one, then try again.`;

/** The words every write to a source only workers reach is refused with (decision 0024 §4). */
export const readOnlyWords = (source: string, pool: string | null) =>
  `"${source}" is reached only through a worker of ${poolWords(pool)}, and Volvel only reads it: rows cannot be added, changed or deleted here.`;

/** What a table of a source only workers reach says of its rows (decision 0024 §4). */
export const READ_ONLY_TABLE = "Reached only through a worker: read-only.";

/** A binding's reach and pool, as stored. Undefined when the source is not bound here. */
export async function bindingReach(
  db: Db | Trx,
  at: SourceAt,
  path: string,
): Promise<
  | { id: string; reach: SourceReach; pool: string | null; connector: string; updatedAt: Date }
  | undefined
> {
  const row = await db
    .selectFrom("data_source_binding")
    .select(["id", "reach", "pool", "connector", "updated_at"])
    .where("workspace_id", "=", at.workspaceId)
    .where("tenant_id", "=", at.tenantId)
    .where("path", "=", path)
    .executeTakeFirst();
  return row
    ? {
        id: row.id,
        reach: row.reach,
        pool: row.pool,
        connector: boundConnector(row),
        updatedAt: row.updated_at,
      }
    : undefined;
}

/** Whether the source at `path` is bound here to be reached only by workers. */
export async function reachedByWorkers(db: Db | Trx, at: SourceAt, path: string) {
  return (await bindingReach(db, at, path))?.reach === "workers";
}

/**
 * Refuses a write to a source only workers reach, before anything reaches it (decision 0024 §4):
 * the rows routes and scripts' `insert`, `update` and `delete` say the same words.
 */
export async function refuseWriteThroughWorkers(db: Db | Trx, at: SourceAt, path: string) {
  const binding = await bindingReach(db, at, path);
  if (binding?.reach !== "workers") return;
  const pool = await poolOf(db, at.workspaceId, path);
  throw new HttpError(409, "source_read_only", readOnlyWords(path, pool));
}

/**
 * Whether a worker of `pool` is online for the workspace (decision 0024 §6): one seen in the last
 * minute, or, for the default pool, a tenant whose workers the instance starts. With when one was
 * last seen, for the words, how many were seen in that minute ("1 online"), and whether the
 * instance starts the pool's workers itself.
 */
export async function poolPresence(
  kernel: Kernel,
  at: SourceAt,
  pool: string | null,
): Promise<{ online: boolean; lastSeenAt: Date | null; count: number; managed: boolean }> {
  const found = await sql<{ last_seen: Date | null; seen: number; managed: boolean }>`
    select
      (select max(w.last_seen_at)
        from worker w join worker_credential c on c.id = w.credential_id
        where w.tenant_id = ${at.tenantId} and c.revoked_at is null
          and (c.workspace_id is null or c.workspace_id = ${at.workspaceId})
          and c.pool is not distinct from ${pool}) as last_seen,
      (select count(*)::int
        from worker w join worker_credential c on c.id = w.credential_id
        where w.tenant_id = ${at.tenantId} and c.revoked_at is null
          and (c.workspace_id is null or c.workspace_id = ${at.workspaceId})
          and c.pool is not distinct from ${pool}
          and w.last_seen_at > now() - make_interval(secs => ${ONLINE_SECONDS})) as seen,
      coalesce((select managed_workers from tenant where id = ${at.tenantId}), false) as managed
  `.execute(kernel.db);
  const row = found.rows[0];
  const lastSeenAt = row?.last_seen ? new Date(row.last_seen) : null;
  const managed = pool === null && kernel.config.managedWorkers !== false && row?.managed === true;
  const recent = lastSeenAt !== null && Date.now() - lastSeenAt.getTime() < ONLINE_SECONDS * 1000;
  return {
    online: recent || managed,
    lastSeenAt,
    count: recent ? Number(row?.seen ?? 0) : 0,
    managed,
  };
}

/** Whether a worker of `pool` has ever connected for the tenant: the deploy review warns when none has. */
export async function poolEverSeen(db: Db | Trx, tenantId: string, pool: string) {
  const found = await db
    .selectFrom("worker")
    .innerJoin("worker_credential", "worker_credential.id", "worker.credential_id")
    .select("worker.id")
    .where("worker.tenant_id", "=", tenantId)
    .where("worker_credential.pool", "=", pool)
    .limit(1)
    .executeTakeFirst();
  return found !== undefined;
}

/** Whether a read was ended because its asker went away, before any worker took it. */
export const askerLeft = (task: TaskRow) =>
  task.status === "failed" && task.started_at === null && task.error?.message === ASKER_LEFT;
const ASKER_LEFT = "Whoever asked went away.";

/** The refusal a read gets when no worker of the pool can answer it. */
const noWorker = (words: string) => new HttpError(503, "no_worker", words);

/**
 * Waits for a task a person is waiting on (decision 0024 §3): woken by the task's notification,
 * else it looks every 250 ms. A task no worker took in `waitMs` is ended, saying so, and answered
 * `503 no_worker` in the same words. A request whose caller went away ends its task if no worker
 * has taken it; one who shared that read gets the task as it ended (`askerLeft`), to ask again.
 */
export async function awaitTask(
  kernel: Kernel,
  task: TaskRow,
  options: { source: string; waitMs?: number; gone?: () => boolean },
): Promise<TaskRow> {
  const claimBy = task.created_at.getTime() + (options.waitMs ?? editorReadWait.ms);
  for (;;) {
    // Listening before looking: an end between the two wakes the wait at once.
    const armed = await kernel.stream.armWork(task.tenant_id);
    const now = (await kernel.db
      .selectFrom("task")
      .selectAll()
      .where("id", "=", task.id)
      .executeTakeFirstOrThrow()) as TaskRow;
    if (askerLeft(now)) {
      armed.cancel();
      return now;
    }
    // Ended by the sweep before any worker took it: no worker answered, said as one (#595).
    if (now.status === "failed" && now.started_at === null) {
      armed.cancel();
      throw noWorker(
        (await noReaderFor(kernel.db, now)) ?? noWorkerForSource(options.source, now.pool),
      );
    }
    if (now.status === "succeeded" || now.status === "failed") {
      armed.cancel();
      return now;
    }
    if (now.status === "queued" && (options.gone?.() || Date.now() >= claimBy)) {
      armed.cancel();
      const words =
        (await noReaderFor(kernel.db, now)) ?? noWorkerForSource(options.source, now.pool);
      await endTask(kernel, undefined, now.id, {
        error: { message: options.gone?.() ? ASKER_LEFT : words },
      });
      throw noWorker(words);
    }
    if (now.status === "running" && Date.now() >= (now.started_at?.getTime() ?? 0) + ANSWER_MS) {
      armed.cancel();
      throw new HttpError(
        504,
        "source_slow",
        `A worker of ${poolWords(now.pool)} took the read of "${options.source}" and has not answered in ${ANSWER_MS / 1000} seconds. Try again.`,
      );
    }
    await armed.wait(LOOK_MS);
  }
}

/**
 * Asks a worker of the source's pool to read a source only workers reach, and waits for its
 * answer (decision 0024 §3, §6): at once `503 no_worker` when no worker of the pool is online,
 * else the task as it ended. The one way every read of such a source is asked: `op: "check"` for
 * Test and health, and the reads of rows that come after (#594, #595).
 */
export async function readThroughWorker(
  kernel: Kernel,
  at: SourceAt,
  source: string,
  request: { op: string } & Record<string, unknown>,
  options: {
    waitMs?: number;
    gone?: () => boolean;
    /**
     * A read shared for 30 seconds by its key (decision 0024 §5): an identical read queued, running
     * or answered that recently is waited for or taken, and no other is queued. The caller checked
     * the asker's access before; the key holds no person.
     */
    share?: string;
  } = {},
): Promise<TaskRow> {
  const binding = await bindingReach(kernel.db, at, source);
  if (binding?.reach !== "workers") {
    throw new HttpError(409, "conflict", `"${source}" is not set to be reached through workers.`);
  }
  const pool = await poolOf(kernel.db, at.workspaceId, source);
  const queue = async (db: Db | Trx) => {
    const presence = await poolPresence(kernel, at, pool);
    if (!presence.online) throw noWorker(noWorkerOnlineWords(source, pool, presence.lastSeenAt));
    return queueTask(db, {
      tenantId: at.tenantId,
      workspaceId: at.workspaceId,
      pool,
      kind: "read-source",
      subject: source,
      request: { ...request, source, ...(options.share ? { key: options.share } : {}) },
      connector: binding.connector,
    });
  };
  const share = options.share;
  if (!share) return awaitTask(kernel, await queue(kernel.db), { source, ...options });
  // One asker at a time per key looks and queues, so two identical reads at once make one task.
  const { task, shared } = await kernel.db.transaction().execute(async (trx) => {
    await sql`select pg_advisory_xact_lock(hashtextextended(${share}, 0))`.execute(trx);
    const found = await sharedRead(trx, at, source, share);
    return found ? { task: found, shared: true } : { task: await queue(trx), shared: false };
  });
  // Another's read is not ended by this asker going away.
  if (shared) {
    return awaitTask(
      kernel,
      task,
      options.waitMs === undefined ? { source } : { source, waitMs: options.waitMs },
    );
  }
  return awaitTask(kernel, task, { source, ...options });
}

/** How long a read's answer is shared, and its rows kept, after it ends (decision 0024 §5). */
export const SHARED_SECONDS = 30;

/**
 * A read of the source with this key that is queued, running, or answered with its rows under 30
 * seconds ago. Each part is found by an index of its own: the queued by tenant, the running by
 * heartbeat, the ended by tenant and end.
 */
async function sharedRead(
  db: Db | Trx,
  at: SourceAt,
  source: string,
  key: string,
): Promise<TaskRow | undefined> {
  const found = await sql<TaskRow>`
    select * from (
      select * from task where tenant_id = ${at.tenantId} and status = 'queued'
        and expires_at > now()
      union all
      select * from task where status = 'running' and tenant_id = ${at.tenantId}
      union all
      select * from task where tenant_id = ${at.tenantId}
        and finished_at > now() - make_interval(secs => ${SHARED_SECONDS})
        and status = 'succeeded' and jsonb_typeof(result->'rows') = 'array'
    ) as t
    where t.workspace_id = ${at.workspaceId} and t.kind = 'read-source' and t.subject = ${source}
      and t.request->>'key' = ${key}
    order by t.created_at desc
    limit 1
  `.execute(db);
  return found.rows[0];
}

/** What a worker's check of a source found, checked: the control plane did not write it. */
function checked(result: unknown): {
  ok: boolean;
  problem: string | null;
  latencyMs: number | null;
} {
  const found = (result ?? {}) as Record<string, unknown>;
  const ok = found.ok === true;
  const latency = Number(found.latencyMs);
  return {
    ok,
    problem: ok
      ? null
      : (typeof found.problem === "string" && found.problem.trim()
          ? found.problem
          : "It could not be reached."
        ).slice(0, 500),
    latencyMs: ok && Number.isFinite(latency) && latency >= 0 ? Math.round(latency) : null,
  };
}

/**
 * Tests a source only workers reach, through a worker of its pool (decision 0024 §7): answered in
 * the words a direct Test gives. The check's ending keeps what it found.
 */
export async function checkThroughWorker(
  kernel: Kernel,
  at: SourceAt,
  source: string,
  options: { gone?: () => boolean } = {},
): Promise<HealthResult> {
  const task = await readThroughWorker(kernel, at, source, { op: "check" }, options);
  if (task.status === "failed") {
    throw new HttpError(
      502,
      "source_refused",
      task.error?.message ?? "The worker could not check it.",
    );
  }
  const found = checked(task.result);
  return { ...found, checkedAt: (task.finished_at ?? new Date()).toISOString() };
}

/**
 * Keeps what a check found as the source's health: reached or failing. A check no worker took, or
 * that failed on the worker's side, is not a finding about the source: it is "not checked", and
 * what the check before found is kept beside it (decision 0024 §7).
 */
onTaskEnded("read-source", async (_kernel, task, outcome, db) => {
  if (task.request.op !== "check" || typeof task.request.source !== "string") return;
  const at = { workspaceId: task.workspace_id, kind: "data_source" as const };
  const path = task.request.source;
  // A binding changed since the check was asked is not what it checked.
  const binding = await db
    .selectFrom("data_source_binding")
    .select(["reach", "updated_at"])
    .where("workspace_id", "=", at.workspaceId)
    .where("path", "=", path)
    .executeTakeFirst();
  if (binding?.reach !== "workers" || binding.updated_at > task.created_at) return;
  if ("result" in outcome) {
    const found = checked(outcome.result);
    await recordHealth(db, {
      tenantId: task.tenant_id,
      workspaceId: at.workspaceId,
      kind: at.kind,
      path,
      problem: found.ok ? null : found.problem,
      latencyMs: found.latencyMs,
    });
    return;
  }
  await db
    .insertInto("health_check")
    .values({
      workspace_id: at.workspaceId,
      tenant_id: task.tenant_id,
      kind: at.kind,
      path,
      ok: false,
      problem: null,
      latency_ms: null,
      checked_at: new Date(),
      state: "unknown",
    })
    .onConflict((conflict) =>
      conflict
        .columns(["workspace_id", "kind", "path"])
        .doUpdateSet({ state: "unknown", checked_at: new Date() }),
    )
    .execute();
});

/**
 * Queues the scheduled check of each source only workers reach that is due (decision 0024 §7):
 * only while a worker of its pool is online, and only when no check of it is queued or running, so
 * that checks never pile up while the clinic's worker is off. Its answer is kept when it ends.
 */
export async function checkDueWorkerSources(
  kernel: Kernel,
  everyMs: number,
  limit = 10,
): Promise<number> {
  const managedHere = kernel.config.managedWorkers !== false;
  const due = await sql<{
    tenant_id: string;
    workspace_id: string;
    path: string;
    connector: string;
    pool: string | null;
  }>`
    select b.tenant_id, b.workspace_id, b.path, b.connector,
      coalesce(b.pool, r.body->>'worker') as pool
    from data_source_binding b
    left join resource r
      on r.workspace_id = b.workspace_id and r.kind = 'data_source' and r.path = b.path
    left join health_check h
      on h.workspace_id = b.workspace_id and h.kind = 'data_source' and h.path = b.path
    where b.reach = 'workers'
      and (h.checked_at is null or h.checked_at < now() - make_interval(secs => ${everyMs / 1000}))
      and not exists (
        select 1 from task t
        where t.workspace_id = b.workspace_id and t.kind = 'read-source' and t.subject = b.path
          and t.status in ('queued', 'running') and t.request->>'op' = 'check'
      )
      and (
        exists (
          select 1 from worker w join worker_credential c on c.id = w.credential_id
          where w.tenant_id = b.tenant_id and c.revoked_at is null
            and w.last_seen_at > now() - make_interval(secs => ${ONLINE_SECONDS})
            and (c.workspace_id is null or c.workspace_id = b.workspace_id)
            and c.pool is not distinct from coalesce(b.pool, r.body->>'worker')
        )
        or (
          ${managedHere} and coalesce(b.pool, r.body->>'worker') is null
          and exists (select 1 from tenant where id = b.tenant_id and managed_workers)
        )
      )
    order by h.checked_at nulls first
    limit ${limit}
  `.execute(kernel.db);
  for (const row of due.rows) {
    await queueTask(kernel.db, {
      tenantId: row.tenant_id,
      workspaceId: row.workspace_id,
      pool: row.pool,
      kind: "read-source",
      subject: row.path,
      request: { op: "check", source: row.path },
      connector: row.connector,
      waitMs: CHECK_WAIT_MS,
    });
  }
  return due.rows.length;
}

/**
 * Queues a worker's read of the source's whole schema, as `Read again` does: when a source is
 * turned to be reached by workers, its tables are read the way it is now reached (decision 0024
 * §1).
 */
export async function queueSchemaRead(
  db: Db | Trx,
  at: SourceAt,
  source: string,
  askedBy?: string | null,
) {
  return queueTask(db, {
    tenantId: at.tenantId,
    workspaceId: at.workspaceId,
    pool: await poolOf(db, at.workspaceId, source),
    kind: "describe-source",
    subject: source,
    request: schemaReadRequest(source, askedBy),
  });
}

/** A source table as the tables route gives it, with what it says of how to copy it (#672). */
export interface SourceTableView extends CopyFacts {
  name: string;
  key: string | null;
  writes: { insert: boolean; update: boolean; delete: boolean };
  readOnly?: string;
  columns: {
    name: string;
    type: string;
    required: boolean;
    hasDefault: boolean;
    writable: boolean;
  }[];
}

/** A table a worker described, as the tables route gives it: read-only (decision 0024 §4). */
export function describedTableView(table: DescribedSourceTable): SourceTableView {
  return {
    name: table.name,
    key: table.key,
    writes: { insert: false, update: false, delete: false },
    readOnly: READ_ONLY_TABLE,
    columns: table.columns.map((column) => ({
      name: column.name,
      type: sourceColumnMeta(column).type,
      required: !column.nullable,
      // A worker's description does not say: nothing is ever written, so nothing is asked for.
      hasDefault: false,
      writable: false,
    })),
    // Its count as of the worker's read, absent when the worker does not say (#672).
    ...describedCopyFacts(table),
  };
}

/**
 * The tables of a source only workers reach, as a worker last read them (decision 0024 §5): kept
 * until read again, with when. Nothing is read from the source by this.
 */
export async function tablesReadByWorkers(
  db: Db | Trx,
  at: SourceAt,
  source: string,
): Promise<{ items: SourceTableView[]; describedAt: Date | null }> {
  const read = await readSourceTables(db, at, source);
  const items: SourceTableView[] = [];
  let describedAt: Date | null = null;
  for (const one of read) {
    if (describedAt === null || one.at > describedAt) describedAt = one.at;
    if (one.table) items.push(describedTableView(one.table));
  }
  return { items, describedAt };
}
