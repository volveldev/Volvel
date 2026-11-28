import { sql } from "@volvel/db";
import type { Db } from "./audit.js";
import { lateSteps } from "./execution/background.js";
import { WORKER_STALE_SECONDS } from "./execution/workers.js";
import { readFigures } from "./figures-read.js";
import type { Kernel } from "./kernel.js";

/**
 * Health (#30): a tenant's state now and over the last quarter of an hour, as numbers and as
 * sentences a person or an agent can act on. One judgement serves a tenant and the instance's
 * list of tenants that are not well, so they cannot disagree.
 */

/** How far back the figures are read. */
export const HEALTH_WINDOW_MINUTES = 15;
/** The oldest due run may have waited this long before the tenant is said to be waiting. */
export const OLDEST_WAIT_SECONDS = 120;
/** The average wait of runs that started in the window, past which the tenant is said to be waiting. */
export const AVERAGE_WAIT_MS = 60_000;
/** Times runs waited for a slot, a share, memory or a workspace limit, from which it is a reason. */
export const WAIT_EVENTS = 5;
/** Runs that must have ended in the window before their failures say anything. */
export const MIN_ENDED = 4;
/** The share of ended runs that failed, from which the tenant is said to be failing: half. */
export const FAILING_SHARE = 0.5;

export type HealthStatus = "ok" | "waiting" | "failing";

/** What is known of one tenant: the state now, and the window's figures. */
export interface Facts {
  due: number;
  running: number;
  oldestSeconds: number | null;
  /** Due runs that no connected worker of the tenant could take (its pool, its workspace). */
  unserved: number;
  workers: number;
  managedWorkers: number;
  ended: number;
  failedShare: number | null;
  averageWaitMs: number | null;
  waits: {
    slots: number;
    share: number;
    memory: number;
    workspaceLimit: number;
    /** The most runs due at once with no worker to take them, looked at each minute. */
    noWorker: number;
    /** The most runs due at once while the tenant's workers were busy with others. */
    busy: number;
  };
  refused: number;
}

export interface Judgement {
  status: HealthStatus;
  reasons: string[];
}

const empty = (): Facts => ({
  due: 0,
  running: 0,
  oldestSeconds: null,
  unserved: 0,
  workers: 0,
  managedWorkers: 0,
  ended: 0,
  failedShare: null,
  averageWaitMs: null,
  waits: { slots: 0, share: 0, memory: 0, workspaceLimit: 0, noWorker: 0, busy: 0 },
  refused: 0,
});

const times = (n: number) => (n === 1 ? "once" : `${n} times`);
const runs = (n: number) => (n === 1 ? "1 run is" : `${n} runs are`);

/** Whether workers are started by the instance on demand, so none connected yet is expected. */
export function judge(facts: Facts, managed: boolean): Judgement {
  const waiting: string[] = [];
  const failing: string[] = [];
  const window = `in the last ${HEALTH_WINDOW_MINUTES} minutes`;
  const oldest = facts.oldestSeconds ?? 0;

  if (facts.unserved > 0) {
    if (!managed) {
      waiting.push(
        `${runs(facts.unserved)} due and no worker is connected to take ${facts.unserved === 1 ? "it" : "them"}. Start a worker, or check the worker host.`,
      );
    } else if (oldest >= OLDEST_WAIT_SECONDS) {
      waiting.push(
        `${runs(facts.unserved)} due and no managed worker has started to take ${facts.unserved === 1 ? "it" : "them"}; the oldest has waited ${oldest} seconds. Check the worker host and the instance's log for why workers do not start.`,
      );
    }
  }
  if (facts.unserved < facts.due && oldest >= OLDEST_WAIT_SECONDS) {
    waiting.push(
      `The oldest due run has waited ${oldest} seconds although workers are connected. Read the tenant's queue and workers to see where it waits.`,
    );
  }
  const waited: [number, string, string][] = [
    [facts.waits.slots, "for a free slot", ": the machines are full"],
    [
      facts.waits.share,
      "for the tenant's fair share of a machine",
      " that other tenants were waiting for",
    ],
    [facts.waits.memory, "for memory", ": the machines are below their memory floor"],
    [facts.waits.workspaceLimit, "at a workspace's limit of runs at once", ""],
  ];
  for (const [n, what, after] of waited) {
    if (n >= WAIT_EVENTS) waiting.push(`Runs waited ${what} ${times(n)} ${window}${after}.`);
  }
  if (facts.averageWaitMs !== null && facts.averageWaitMs >= AVERAGE_WAIT_MS) {
    waiting.push(
      `Runs waited ${Math.round(facts.averageWaitMs / 1000)} seconds on average before they started ${window}.` +
        (facts.waits.busy > 0
          ? " Their workers were busy with other scripts: start more workers, or let each run more at once."
          : ""),
    );
  }
  if (
    facts.ended >= MIN_ENDED &&
    facts.failedShare !== null &&
    facts.failedShare >= FAILING_SHARE
  ) {
    const share = Math.round(facts.failedShare * 100);
    failing.push(
      facts.failedShare >= 0.99
        ? `Every run that ended ${window} failed (${facts.ended} runs). Read the latest failed run's error.`
        : `${share} in 100 of the runs that ended ${window} failed (${facts.ended} runs). Read the latest failed run's error.`,
    );
  }
  const reasons = [...failing, ...waiting];
  return {
    status: failing.length > 0 ? "failing" : waiting.length > 0 ? "waiting" : "ok",
    reasons,
  };
}

/**
 * What is known of each tenant that has anything to say, or of one tenant. Two statements of the
 * platform database and one read of the figures, whatever the number of tenants.
 */
export async function gatherFacts(
  kernel: Kernel,
  tenantId?: string,
  now = new Date(),
): Promise<Map<string, Facts>> {
  const db: Db = kernel.db;
  const facts = new Map<string, Facts>();
  const of = (id: string) => {
    let one = facts.get(id);
    if (!one) {
      one = empty();
      facts.set(id, one);
    }
    return one;
  };
  const only = (column: string) => (tenantId ? sql`and ${sql.raw(column)} = ${tenantId}` : sql``);

  const queue = await sql<{
    tenant_id: string;
    due: string;
    running: string;
    oldest: string | null;
    unserved: string;
  }>`
    select r.tenant_id,
      count(*) filter (where r.status = 'queued' and coalesce(r.scheduled_for, r.created_at) <= now()) as due,
      count(*) filter (where r.status = 'running') as running,
      extract(epoch from now() - min(coalesce(r.scheduled_for, r.created_at))
        filter (where r.status = 'queued' and coalesce(r.scheduled_for, r.created_at) <= now())) as oldest,
      count(*) filter (where r.status = 'queued' and coalesce(r.scheduled_for, r.created_at) <= now()
        and not exists (
          select 1 from worker w join worker_credential c on c.id = w.credential_id
          where w.tenant_id = r.tenant_id
            and w.last_seen_at > now() - make_interval(secs => ${WORKER_STALE_SECONDS})
            and c.revoked_at is null
            and (c.workspace_id is null or c.workspace_id = r.workspace_id)
            and c.pool is not distinct from r.pool
        )) as unserved
    from run r
    where r.status in ('queued', 'running') ${only("r.tenant_id")}
    group by r.tenant_id
  `.execute(db);
  for (const row of queue.rows) {
    const one = of(row.tenant_id);
    one.due = Number(row.due);
    one.running = Number(row.running);
    one.oldestSeconds = row.oldest === null ? null : Math.max(0, Math.round(Number(row.oldest)));
    one.unserved = Number(row.unserved);
  }
  const workers = await sql<{ tenant_id: string; n: string; managed: string }>`
    select w.tenant_id, count(*) as n, count(*) filter (where c.managed) as managed
    from worker w join worker_credential c on c.id = w.credential_id
    where w.last_seen_at > now() - make_interval(secs => ${WORKER_STALE_SECONDS})
      and c.revoked_at is null ${only("w.tenant_id")}
    group by w.tenant_id
  `.execute(db);
  for (const row of workers.rows) {
    const one = of(row.tenant_id);
    one.workers = Number(row.n);
    one.managedWorkers = Number(row.managed);
  }

  // What this replica counted since its last write is part of the window.
  await kernel.figures.flush().catch(() => {});
  const rows = await readFigures(db, {
    ...(tenantId ? { tenantId } : {}),
    names: [
      "runs.ended",
      "runs.failed_share",
      "queue_wait.avg_ms",
      "wait.slots",
      "wait.share",
      "wait.memory",
      "wait.workspace_limit",
      "wait.no_worker.max",
      "wait.busy.max",
      "refused.count",
    ],
    from: new Date(now.getTime() - HEALTH_WINDOW_MINUTES * 60_000),
    to: new Date(now.getTime() + 1),
    every: "all",
    by: "tenant",
  });
  for (const row of rows) {
    if (!row.tenantId) continue;
    const one = of(row.tenantId);
    const v = row.values;
    one.ended = v["runs.ended"] ?? 0;
    one.failedShare = v["runs.failed_share"] ?? null;
    one.averageWaitMs = v["queue_wait.avg_ms"] ?? null;
    one.waits = {
      slots: v["wait.slots"] ?? 0,
      share: v["wait.share"] ?? 0,
      memory: v["wait.memory"] ?? 0,
      workspaceLimit: v["wait.workspace_limit"] ?? 0,
      noWorker: v["wait.no_worker.max"] ?? 0,
      busy: v["wait.busy.max"] ?? 0,
    };
    one.refused = v["refused.count"] ?? 0;
  }
  if (tenantId) of(tenantId);
  return facts;
}

/** Whether the instance starts workers itself. */
export const managedOn = (kernel: Kernel) => kernel.config.managedWorkers !== false;

/** A tenant's health: its state now, the last quarter of an hour, its status and what to do. */
export async function tenantHealth(kernel: Kernel, tenantId: string, now = new Date()) {
  const facts = (await gatherFacts(kernel, tenantId, now)).get(tenantId) ?? empty();
  const managed = managedOn(kernel);
  return {
    ...judge(facts, managed),
    at: now.toISOString(),
    now: {
      due: facts.due,
      running: facts.running,
      oldestSeconds: facts.oldestSeconds,
      dueWithoutWorker: facts.unserved,
      workers: {
        connected: facts.workers,
        managed: facts.managedWorkers,
        managedWorkersOn: managed,
      },
    },
    recent: {
      minutes: HEALTH_WINDOW_MINUTES,
      ended: facts.ended,
      failedShare: facts.failedShare,
      averageWaitMs: facts.averageWaitMs,
      waited: {
        noSlot: facts.waits.slots,
        fairShare: facts.waits.share,
        memory: facts.waits.memory,
        workspaceLimit: facts.waits.workspaceLimit,
        mostDueWithNoWorker: facts.waits.noWorker,
      },
      refused: facts.refused,
    },
  };
}

/** The database or the object store taking longer than this to answer is slow, not failing. */
export const SLOW_ANSWER_MS = 500;
/** The most tenants named as not well; the count says how many there are. */
const MAX_TENANTS_LISTED = 100;
const CHECK_TIMEOUT_MS = 3000;

async function checked<T>(check: () => Promise<T>) {
  let timer: NodeJS.Timeout | undefined;
  try {
    const value = await Promise.race([
      check(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("timed out")), CHECK_TIMEOUT_MS);
      }),
    ]);
    return { ok: true as const, value };
  } catch (error) {
    return { ok: false as const, error: error instanceof Error ? error.name : "Error" };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The instance as a whole: serving and whole, which `/readyz` does not tell apart. The database
 * and the object store, how far the database is migrated, the workers and the runs waiting,
 * background steps that ran late in this replica, and the tenants that are not well.
 */
export async function instanceHealth(kernel: Kernel, now = new Date()) {
  const reasons: string[] = [];
  let failing = false;

  const started = performance.now();
  const database = await checked(async () => {
    await sql`select 1`.execute(kernel.db);
    const readOnly = await kernel.readOnly();
    return { readOnly, latencyMs: Math.round(performance.now() - started) };
  });
  const store = await checked(() => kernel.storage.check());
  if (!database.ok) {
    failing = true;
    reasons.push(
      `The database does not answer (${database.error}). Check that Postgres is running and reachable from the control plane.`,
    );
  } else {
    if (database.value.readOnly) {
      failing = true;
      reasons.push(
        "The database takes no writes, such as when its disk is full. Reads are served and changes are refused. Free disk space or restore the primary.",
      );
    }
    if (database.value.latencyMs >= SLOW_ANSWER_MS) {
      reasons.push(`The database took ${database.value.latencyMs} ms to answer. Look at its load.`);
    }
  }
  if (!store.ok) {
    failing = true;
    reasons.push(
      `The object store does not answer (${store.error}). Bundles and files cannot be read or written until it does.`,
    );
  }

  const late = [...lateSteps.entries()]
    .filter(([, one]) => now.getTime() - one.at.getTime() < HEALTH_WINDOW_MINUTES * 60_000)
    .map(([step, one]) => ({
      step,
      at: one.at.toISOString(),
      count: one.count,
      limitMs: one.limitMs,
    }));
  for (const one of late) {
    reasons.push(
      `The background step "${one.step}" ran past its limit of ${Math.round(one.limitMs / 1000)} seconds in the last ${HEALTH_WINDOW_MINUTES} minutes (${times(one.count)} since this replica started). The others went on.`,
    );
  }

  let level: number | null = null;
  if (database.ok) {
    level = await kernel.migrationLevel().catch(() => null);
  }

  const managed = managedOn(kernel);
  const facts = await gatherFacts(kernel, undefined, now);
  const total = {
    due: 0,
    oldestSeconds: null as number | null,
    workers: 0,
    managedWorkers: 0,
    running: 0,
  };
  const unwell: { id: string; judgement: Judgement }[] = [];
  for (const [id, one] of facts) {
    total.due += one.due;
    total.running += one.running;
    total.workers += one.workers;
    total.managedWorkers += one.managedWorkers;
    if (one.oldestSeconds !== null) {
      total.oldestSeconds = Math.max(total.oldestSeconds ?? 0, one.oldestSeconds);
    }
    const judgement = judge(one, managed);
    if (judgement.status !== "ok") unwell.push({ id, judgement });
  }
  const names =
    unwell.length > 0
      ? await kernel.db
          .selectFrom("tenant")
          .select(["id", "slug", "name"])
          .where(
            "id",
            "in",
            unwell.map((one) => one.id),
          )
          .execute()
      : [];
  const by = new Map(names.map((one) => [one.id, one]));
  const tenants = unwell
    .flatMap(({ id, judgement }) => {
      const tenant = by.get(id);
      return tenant ? [{ ...tenant, ...judgement }] : [];
    })
    .sort((a, b) =>
      a.status === b.status ? a.slug.localeCompare(b.slug) : a.status === "failing" ? -1 : 1,
    );
  if (tenants.length > 0) {
    const named = tenants.slice(0, 5).map((one) => `${one.slug} (${one.status})`);
    reasons.push(
      `${tenants.length === 1 ? "1 tenant is" : `${tenants.length} tenants are`} not well: ${named.join(", ")}${tenants.length > 5 ? ", and more" : ""}. Read each one's health for what to do.`,
    );
  }

  const status: HealthStatus =
    failing || tenants.some((one) => one.status === "failing")
      ? "failing"
      : reasons.length > 0
        ? "waiting"
        : "ok";
  return {
    status,
    reasons,
    at: now.toISOString(),
    database: database.ok
      ? { ok: true, readOnly: database.value.readOnly, latencyMs: database.value.latencyMs }
      : { ok: false, error: database.error },
    objectStore: store.ok ? { ok: true } : { ok: false, error: store.error },
    migrations: { level },
    workers: {
      connected: total.workers,
      managed: total.managedWorkers,
      standalone: total.workers - total.managedWorkers,
      managedWorkersOn: managed,
    },
    runs: { due: total.due, running: total.running, oldestSeconds: total.oldestSeconds },
    lateSteps: late,
    tenants: tenants.slice(0, MAX_TENANTS_LISTED),
    tenantsNotWell: tenants.length,
  };
}
