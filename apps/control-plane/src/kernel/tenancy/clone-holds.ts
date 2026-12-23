import { type Kysely, type PlatformSchema, sql } from "@volvel/db";
import type { Db, Trx } from "../audit.js";

/**
 * Tells whether the process that makes a clone is still there (#1220). It holds an advisory lock
 * for the clone, shared, from before the clone can be seen until its outcome is written. Postgres
 * lets go of the lock when the process or its connection is gone, so nobody has to guess from the
 * clone's age: a large copy can take hours.
 *
 * The lock is held twice:
 * - by a session of this process, for all its clones together, while they wait and copy;
 * - by the transaction that copies, so that a copy still going is seen even when that session was
 *   lost.
 *
 * Whoever ends a clone needs the lock alone (`takeLostClone`).
 */
const lockOf = (cloneId: string) => sql`hashtextextended(${`workspace-clone:${cloneId}`}, 0)`;

/**
 * A machine that is cut off closes no connection. The server then asks for a sign of life and
 * gives up after about a minute, where Linux by itself waits two hours.
 */
const KEEPALIVE = sql`set_config('tcp_keepalives_idle', '30', false),
  set_config('tcp_keepalives_interval', '10', false),
  set_config('tcp_keepalives_count', '3', false)`;

interface Session {
  db: Kysely<PlatformSchema>;
  /** Gives the connection back to the pool. */
  end(): void;
}

class CloneHolds {
  readonly #db: Db;
  readonly #held = new Set<string>();
  #session: Session | undefined;
  /** One change to the session at a time. */
  #turn: Promise<unknown> = Promise.resolve();

  constructor(db: Db) {
    this.#db = db;
  }

  /** Holds the lock of a clone. Throws when no connection can be had: then nothing is held. */
  hold(cloneId: string): Promise<void> {
    return this.#next(async () => {
      this.#held.add(cloneId);
      try {
        await this.#ensure(cloneId);
      } catch (error) {
        this.#held.delete(cloneId);
        this.#endIfIdle();
        throw error;
      }
    });
  }

  /** Makes the session again if it was lost, with every lock it had. For a clone that waits long. */
  renew(): Promise<void> {
    return this.#next(() => this.#ensure());
  }

  release(cloneId: string): Promise<void> {
    return this.#next(async () => {
      if (!this.#held.delete(cloneId)) return;
      const session = this.#session;
      if (!session) return;
      try {
        await sql`select pg_advisory_unlock_shared(${lockOf(cloneId)})`.execute(session.db);
      } catch {
        // The connection is gone, and its locks with it.
        this.#drop();
      }
      this.#endIfIdle();
    });
  }

  #next<T>(work: () => Promise<T>): Promise<T> {
    const done = this.#turn.then(work);
    this.#turn = done.catch(() => {});
    return done;
  }

  /** The session with the lock of every clone held: `added` alone, or all of them in a new one. */
  async #ensure(added?: string): Promise<void> {
    if (this.#session) {
      try {
        const db = this.#session.db;
        if (added) await sql`select pg_advisory_lock_shared(${lockOf(added)})`.execute(db);
        else await sql`select 1`.execute(db);
        return;
      } catch {
        this.#drop();
      }
    }
    const session = await this.#open();
    this.#session = session;
    try {
      await sql`select ${KEEPALIVE}`.execute(session.db);
      for (const id of this.#held) {
        await sql`select pg_advisory_lock_shared(${lockOf(id)})`.execute(session.db);
      }
    } catch (error) {
      this.#drop();
      throw error;
    }
  }

  #open(): Promise<Session> {
    return new Promise((resolve, reject) => {
      this.#db
        .connection()
        .execute((db) => new Promise<void>((end) => resolve({ db, end })))
        .catch(reject);
    });
  }

  #drop() {
    this.#session?.end();
    this.#session = undefined;
  }

  #endIfIdle() {
    if (this.#held.size === 0) this.#drop();
  }
}

const all = new WeakMap<Db, CloneHolds>();

/** The clones that this process makes on a database. */
export function cloneHolds(db: Db): CloneHolds {
  let holds = all.get(db);
  if (!holds) {
    holds = new CloneHolds(db);
    all.set(db, holds);
  }
  return holds;
}

/** Called first by the transaction that copies. */
export async function holdWhileCopying(trx: Trx, cloneId: string): Promise<void> {
  await sql`select pg_advisory_xact_lock_shared(${lockOf(cloneId)}), ${KEEPALIVE}`.execute(trx);
}

/** Whether nobody makes this clone any more. If so, nobody can begin to until `trx` ends. */
export async function takeLostClone(trx: Trx, cloneId: string): Promise<boolean> {
  const { rows } = await sql<{ lost: boolean }>`
    select pg_try_advisory_xact_lock(${lockOf(cloneId)}) as lost`.execute(trx);
  return rows[0]?.lost ?? false;
}
