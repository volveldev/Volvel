import { sql } from "@volvel/db";
import { type FigureName as AnyFigure, COUNTED_FIGURES, FIGURE_FACTS } from "@volvel/manifest";
import type { Db } from "./audit.js";

type CountedFigure = Exclude<
  AnyFigure,
  | "runs.ended"
  | "runs.failed_share"
  | "runs.avg_ms"
  | "queue_wait.avg_ms"
  | "memory.avg_mb"
  | "requests.avg_ms"
  | "refused.count"
  | "wait.count"
>;

/**
 * Figures for each tenant (#30): what happened in it, counted as it happens. Each replica keeps
 * what it counted in memory and adds it to the `figure` table every minute, in five-minute
 * buckets, so the table is the instance's whole whatever the number of replicas. A name ending in
 * `.max` keeps the greatest value; every other adds up. Counts and times only: never a row, an
 * input or an output.
 *
 * The names, and what each means, are in FIGURES: a figure counted under any other name is a
 * mistake, refused here rather than kept where nothing reads it.
 */
export const FIGURES = Object.fromEntries(
  COUNTED_FIGURES.map((name) => [name, FIGURE_FACTS[name].help]),
) as Record<CountedFigure, string>;

/** A figure the instance counts. */
export type FigureName = CountedFigure;

const NO_WORKSPACE = "00000000-0000-0000-0000-000000000000";
/** How long a bucket is. */
export const BUCKET_MS = 5 * 60_000;
/** How often what was counted is written. */
const FLUSH_MS = 60_000;
/** Counts held at most, while the database cannot be written to: the oldest are dropped. */
const MAX_HELD = 50_000;

export const bucketOf = (at: number) => new Date(Math.floor(at / BUCKET_MS) * BUCKET_MS);

const keyOf = (tenantId: string, workspaceId: string | null, bucket: Date, name: string) =>
  `${tenantId}|${workspaceId ?? ""}|${bucket.getTime()}|${name}`;

interface Held {
  tenantId: string;
  workspaceId: string | null;
  bucket: Date;
  name: FigureName;
  value: number;
}

export class Figures {
  readonly #db: Db;
  readonly #held = new Map<string, Held>();
  readonly #log: (error: unknown) => void;
  #timer: ReturnType<typeof setInterval> | undefined;
  #flushing: Promise<void> | undefined;

  constructor(db: Db, log: (error: unknown) => void = () => {}) {
    this.#db = db;
    this.#log = log;
  }

  /** Counts `value` (default 1) of `name` for a tenant, and a workspace when it is one's. */
  add(tenantId: string, workspaceId: string | null, name: FigureName, value = 1, at = Date.now()) {
    if (!(name in FIGURES) || !Number.isFinite(value)) return;
    const bucket = bucketOf(at);
    const key = keyOf(tenantId, workspaceId, bucket, name);
    const known = this.#held.get(key);
    if (known) {
      known.value = name.endsWith(".max") ? Math.max(known.value, value) : known.value + value;
      return;
    }
    if (this.#held.size >= MAX_HELD) {
      this.#held.delete(this.#held.keys().next().value as string);
    }
    this.#held.set(key, { tenantId, workspaceId, bucket, name, value });
  }

  /** Writes what was counted every minute, until stopped. */
  start() {
    if (this.#timer) return;
    this.#timer = setInterval(() => void this.flush(), FLUSH_MS);
    this.#timer.unref?.();
  }

  async stop() {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = undefined;
    await this.flush();
  }

  /**
   * Adds what was counted to the table, and forgets it once written. What could not be written is
   * kept for the next try; a tenant deleted meanwhile is dropped.
   *
   * A tenant or a workspace being deleted holds its row (`remove.ts`), and its figures are
   * passed over, not waited for: kept for the next try, and dropped then if the deletion
   * committed. One write holds the figures of every tenant. Waiting there, it kept the rows of
   * the tenant it had already added to, which the deletion then waited for: a deadlock that
   * failed the deletion (#786), and every other tenant's figures waited for it too.
   */
  flush(): Promise<void> {
    this.#flushing ??= this.#write().finally(() => {
      this.#flushing = undefined;
    });
    return this.#flushing;
  }

  /**
   * Holds again the figures a write passed over whose tenant and workspace are still there: held
   * by a deletion that has not committed. Read without a lock, so nothing here waits for it.
   */
  async #keepHeld(passed: Held[]) {
    const tenants = [...new Set(passed.map((one) => one.tenantId))];
    const workspaces = [
      ...new Set(passed.flatMap((one) => (one.workspaceId ? [one.workspaceId] : []))),
    ];
    const there = new Set(
      (
        await sql<{ id: string }>`
          select id from tenant where id = any(${tenants}::uuid[])
          union all
          select id from workspace where id = any(${workspaces}::uuid[])
        `.execute(this.#db)
      ).rows.map((row) => row.id),
    );
    for (const one of passed) {
      if (!there.has(one.tenantId) || (one.workspaceId && !there.has(one.workspaceId))) continue;
      this.add(one.tenantId, one.workspaceId, one.name, one.value, one.bucket.getTime());
    }
  }

  async #write() {
    if (this.#held.size === 0) return;
    const taken = [...this.#held.entries()];
    for (const [key] of taken) this.#held.delete(key);
    const rows = taken.map(([, one]) => one);
    try {
      for (let at = 0; at < rows.length; at += 500) {
        const part = rows.slice(at, at + 500);
        // The key share is the one the foreign keys take, taken here first: a row held for a
        // deletion is skipped, where the foreign key would wait for it.
        const written = await sql<{
          tenant_id: string;
          workspace_id: string | null;
          bucket: Date;
          name: string;
        }>`
          insert into figure (tenant_id, workspace_id, bucket, name, value)
          select v.tenant_id, v.workspace_id, v.bucket, v.name, v.value
          from (values ${sql.join(
            part.map(
              (one) =>
                sql`(${one.tenantId}::uuid, ${one.workspaceId}::uuid, ${one.bucket}::timestamptz, ${one.name}::text, ${one.value}::float8)`,
            ),
          )}) as v (tenant_id, workspace_id, bucket, name, value)
          where exists (select 1 from tenant where tenant.id = v.tenant_id for key share skip locked)
            and (v.workspace_id is null or exists (
              select 1 from workspace where workspace.id = v.workspace_id for key share skip locked))
          on conflict (tenant_id, coalesce(workspace_id, ${NO_WORKSPACE}::uuid), bucket, name)
          do update set value = case when figure.name like '%.max'
            then greatest(figure.value, excluded.value) else figure.value + excluded.value end
          returning tenant_id, workspace_id, bucket, name
        `.execute(this.#db);
        const done = new Set(
          written.rows.map((row) =>
            keyOf(row.tenant_id, row.workspace_id, new Date(row.bucket), row.name),
          ),
        );
        const passed = part.filter(
          (one) => !done.has(keyOf(one.tenantId, one.workspaceId, one.bucket, one.name)),
        );
        if (passed.length > 0) await this.#keepHeld(passed);
      }
    } catch (error) {
      // Kept for the next try, added to whatever was counted meanwhile.
      for (const one of rows)
        this.add(one.tenantId, one.workspaceId, one.name, one.value, one.bucket.getTime());
      this.#log(error);
    }
  }
}

/** How long a worker may go unheard and still be counted as there, as the API's runs say. */
const WORKER_STALE_SECONDS = 90;

/**
 * Looks at what is waiting now: in each workspace, the runs that are due and not taken, and those
 * of them that no worker connected could take. Kept as `.max` figures, so a look by every replica
 * in the same minute counts once.
 */
export async function sampleWaiting(db: Db, figures: Figures, at = Date.now()) {
  const waiting = await sql<{
    tenant_id: string;
    workspace_id: string;
    due: string;
    unserved: string;
    busy: string;
  }>`
    select r.tenant_id, r.workspace_id, count(*) as due,
      count(*) filter (where not exists (
        select 1 from worker w join worker_credential c on c.id = w.credential_id
        where w.tenant_id = r.tenant_id
          and w.last_seen_at > now() - make_interval(secs => ${WORKER_STALE_SECONDS})
          and c.revoked_at is null
          and (c.workspace_id is null or c.workspace_id = r.workspace_id)
          and c.pool is not distinct from r.pool
      )) as unserved,
      count(*) filter (where exists (
        select 1 from worker w join worker_credential c on c.id = w.credential_id
        where w.tenant_id = r.tenant_id
          and w.last_seen_at > now() - make_interval(secs => ${WORKER_STALE_SECONDS})
          and c.revoked_at is null
          and (c.workspace_id is null or c.workspace_id = r.workspace_id)
          and c.pool is not distinct from r.pool
      ) and exists (
        select 1 from run busy
        where busy.tenant_id = r.tenant_id and busy.status = 'running'
          and busy.pool is not distinct from r.pool
      )) as busy
    from run r
    where r.status = 'queued' and coalesce(r.scheduled_for, r.created_at) <= now()
    group by r.tenant_id, r.workspace_id
  `.execute(db);
  for (const row of waiting.rows) {
    figures.add(row.tenant_id, row.workspace_id, "queued.max", Number(row.due), at);
    if (Number(row.unserved) > 0) {
      figures.add(row.tenant_id, row.workspace_id, "wait.no_worker.max", Number(row.unserved), at);
    }
    // A worker is there and running scripts: what is due waits for one of them to end.
    if (Number(row.busy) > 0) {
      figures.add(row.tenant_id, row.workspace_id, "wait.busy.max", Number(row.busy), at);
    }
  }
}
