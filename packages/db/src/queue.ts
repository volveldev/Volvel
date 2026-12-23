import { CompiledQuery, type Transaction } from "kysely";
import type pg from "pg";
import { PgBoss } from "pg-boss";

/** Jobs whose retries are used up land here, so their final failure can be recorded. */
export const DEAD_LETTER_QUEUE = "dead";

/** The highest per-group concurrency limit a job may ask for. */
export const MAX_GROUP_LIMIT = 64;

/** A worker must send a heartbeat at least this often, or its job is taken back. */
export const HEARTBEAT_SECONDS = 30;

/** How often the queue looks for jobs that timed out or whose worker went silent. */
const DEFAULT_SUPERVISE_SECONDS = 10;

export interface EnqueueOptions {
  /** Higher runs first. Default 0. */
  priority?: number;
  /** Do not start before this time, or this many seconds from now. */
  startAfter?: Date | number;
  /** Retries after the first attempt. Default 0. */
  retryLimit?: number;
  /** Seconds before the first retry. Doubles each time when `backoff` is set. */
  retryDelaySeconds?: number;
  backoff?: boolean;
  /** How long one attempt may run. */
  timeoutSeconds?: number;
  /** Jobs with the same group ID run at most `limit` at a time, across all workers. */
  group?: { id: string; limit: number };
}

export interface ClaimedJob<Data> {
  id: string;
  data: Data;
  /** 1 for the first attempt. */
  attempt: number;
  timeoutSeconds: number;
}

export type JobState = "created" | "retry" | "active" | "completed" | "cancelled" | "failed";

export interface QueueTuning {
  /** How often expired and silent jobs are looked for. Lower in tests. */
  superviseIntervalSeconds?: number;
  heartbeatSeconds?: number;
}

// biome-ignore lint/suspicious/noExplicitAny: the queue works inside a transaction over any schema
type AnyTransaction = Transaction<any>;

/** Makes the queue run its statements inside a transaction of ours. */
const within = (trx: AnyTransaction | undefined) =>
  trx
    ? {
        db: {
          executeSql: async (text: string, values?: unknown[]) => ({
            rows: (await trx.executeQuery(CompiledQuery.raw(text, values ?? []))).rows as unknown[],
          }),
        },
      }
    : {};

const tier = (limit: number) => `c${limit}`;
const GROUP_TIERS = Object.fromEntries(
  Array.from({ length: MAX_GROUP_LIMIT }, (_, index) => [tier(index + 1), index + 1]),
);

/**
 * The job queue, held in Postgres. A thin layer over pg-boss that exposes only
 * what the platform uses: explicit claim, heartbeat, complete and fail, so a
 * worker on another network can be served over HTTP.
 */
export class JobQueue {
  readonly #boss: PgBoss;
  readonly #known = new Set<string>();
  readonly #pool: pg.Pool;
  /** A worker silent for this long loses its job. */
  readonly heartbeatSeconds: number;
  #started = false;

  /**
   * Built by `Database`. The pool never leaves this package. It must be a pool of the
   * queue's own, not the one transactions are taken from: see `Database`.
   */
  constructor(pool: pg.Pool, tuning: QueueTuning = {}, onError: (error: Error) => void = () => {}) {
    this.#pool = pool;
    this.heartbeatSeconds = tuning.heartbeatSeconds ?? HEARTBEAT_SECONDS;
    const supervise = tuning.superviseIntervalSeconds ?? DEFAULT_SUPERVISE_SECONDS;
    this.#boss = new PgBoss({
      db: { executeSql: (text: string, values?: unknown[]) => pool.query(text, values) },
      schema: "pgboss",
      // The platform has its own scheduler and its own instance records.
      schedule: false,
      registerInstance: false,
      superviseIntervalSeconds: supervise,
      monitorIntervalSeconds: supervise,
    });
    this.#boss.on("error", onError);
  }

  /** Creates or upgrades the queue's own tables, then starts supervision. */
  async start(): Promise<void> {
    if (this.#started) return;
    await this.#boss.start();
    this.#started = true;
    await this.#ensure(DEAD_LETTER_QUEUE, false);
  }

  async stop(): Promise<void> {
    if (!this.#started) return;
    this.#started = false;
    await this.#boss.stop({ graceful: false, close: false });
  }

  async #ensure(name: string, work = true): Promise<void> {
    if (this.#known.has(name)) return;
    if (!(await this.#boss.getQueue(name))) {
      await this.#boss
        .createQueue(
          name,
          work ? { deadLetter: DEAD_LETTER_QUEUE, heartbeatSeconds: this.heartbeatSeconds } : {},
        )
        .catch(async (error) => {
          // Another replica created it first.
          if (!(await this.#boss.getQueue(name))) throw error;
        });
    }
    this.#known.add(name);
  }

  /** With `trx`, the job exists only if that transaction commits. */
  async enqueue(
    queue: string,
    data: object,
    options: EnqueueOptions = {},
    trx?: AnyTransaction,
  ): Promise<string> {
    await this.#ensure(queue);
    if (options.group && (options.group.limit < 1 || options.group.limit > MAX_GROUP_LIMIT)) {
      throw new Error(`A concurrency limit must be from 1 to ${MAX_GROUP_LIMIT}.`);
    }
    const id = await this.#boss.send(queue, data, {
      priority: options.priority ?? 0,
      retryLimit: options.retryLimit ?? 0,
      retryDelay: options.retryDelaySeconds ?? 0,
      retryBackoff: options.backoff ?? false,
      ...(options.startAfter !== undefined ? { startAfter: options.startAfter } : {}),
      ...(options.timeoutSeconds !== undefined ? { expireInSeconds: options.timeoutSeconds } : {}),
      ...(options.group
        ? { group: { id: options.group.id, tier: tier(options.group.limit) } }
        : {}),
      ...within(trx),
    });
    if (!id) throw new Error(`The job could not be queued on ${queue}.`);
    return id;
  }

  /** Takes the next job that is due and within its group's limit, or null. */
  async claim<Data = object>(
    queue: string,
    trx?: AnyTransaction,
  ): Promise<ClaimedJob<Data> | null> {
    await this.#ensure(queue);
    const [job] = await this.#boss.fetch<Data>(queue, {
      batchSize: 1,
      priority: true,
      groupConcurrency: { default: MAX_GROUP_LIMIT * 1000, tiers: GROUP_TIERS },
      ...within(trx),
    });
    if (!job) return null;
    return {
      id: job.id,
      data: job.data,
      attempt: job.retryCount + 1,
      timeoutSeconds: job.expireInSeconds,
    };
  }

  /**
   * Counts every job in progress as heard from now. Called when the queue could not be written
   * to for a while, a database that took no writes or was away, before supervision starts
   * again: a worker's heartbeats were refused all that time, and without this its job was taken
   * back the moment writes returned, though the worker had never stopped (phase 35).
   */
  async forgiveSilence(): Promise<void> {
    try {
      await this.#pool.query(
        "update pgboss.job set heartbeat_on = pgboss.job_now() where state = 'active' and heartbeat_on is not null",
      );
    } catch (error) {
      // Before the queue's first start it has no tables, and nothing to forgive.
      const code = (error as { code?: string }).code;
      if (code === "42P01" || code === "3F000" || code === "42883") return;
      throw error;
    }
  }

  /** Says the worker is still alive. Returns false when the job is no longer its to run. */
  async heartbeat(queue: string, id: string): Promise<boolean> {
    const result = await this.#boss.touch(queue, id);
    return result.affected > 0;
  }

  /** With `trx`, the job is completed only if that transaction commits. */
  async complete(
    queue: string,
    id: string,
    output?: object,
    trx?: AnyTransaction,
  ): Promise<boolean> {
    return (await this.#boss.complete(queue, id, output ?? null, within(trx))).affected > 0;
  }

  /** Fails the attempt, with `trx` in that transaction. The job is retried if it has retries left. */
  async fail(queue: string, id: string, error: object, trx?: AnyTransaction): Promise<boolean> {
    return (await this.#boss.fail(queue, id, error, within(trx))).affected > 0;
  }

  /**
   * Puts a claimed job back as it was before the claim, due again after `delaySeconds`. The claim
   * does not count as an attempt: the queue counts one when it takes a job that was started, so
   * the job's start is taken back too. Returns false when the job is not in progress on that
   * attempt any more: another worker's claim is left alone.
   */
  async putBack(
    queue: string,
    job: { id: string; attempt: number },
    delaySeconds: number,
    trx: AnyTransaction,
  ): Promise<boolean> {
    const { rows } = await trx.executeQuery(
      CompiledQuery.raw(
        `update pgboss.job
         set state = (case when retry_count > 0 then 'retry' else 'created' end)::pgboss.job_state,
           started_on = null, heartbeat_on = null,
           start_after = pgboss.job_now() + $3 * interval '1s',
           keep_until = keep_until + (pgboss.job_now() + $3 * interval '1s' - start_after)
         where name = $1 and id = $2 and state = 'active' and retry_count = $4
         returning id`,
        [queue, job.id, delaySeconds, job.attempt - 1],
      ),
    );
    return rows.length > 0;
  }

  /**
   * With `trx`, the job is cancelled in that transaction, and waits there for whoever holds
   * it: on a connection of its own, a cancel that waited for a claim that waited for the
   * cancel's own transaction was a deadlock Postgres could not see.
   */
  async cancel(queue: string, id: string, trx?: AnyTransaction): Promise<boolean> {
    return (await this.#boss.cancel(queue, id, within(trx))).affected > 0;
  }

  async state(queue: string, id: string, trx?: AnyTransaction): Promise<JobState | null> {
    const [job] = await this.#boss.findJobs(queue, { id, ...within(trx) });
    return job?.state ?? null;
  }

  /**
   * Takes one job whose retries are used up, with the queue it came from, so
   * the caller can record the final failure. Completes it in the same call. With `trx`, it is
   * taken only if that transaction commits.
   */
  async takeDead<Data = object>(trx?: AnyTransaction): Promise<{ data: Data } | null> {
    const [job] = await this.#boss.fetch<Data>(DEAD_LETTER_QUEUE, {
      batchSize: 1,
      ...within(trx),
    });
    if (!job) return null;
    await this.#boss.complete(DEAD_LETTER_QUEUE, job.id, null, within(trx));
    return { data: job.data };
  }
}
