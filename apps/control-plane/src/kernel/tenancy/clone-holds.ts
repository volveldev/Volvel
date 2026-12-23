import { type Session, sql } from "@volvel/db";
import type { Trx } from "../audit.js";
import type { Kernel } from "../kernel.js";

/**
 * Tells whether the process that makes a clone is still there (#1220). It holds an advisory lock
 * for the clone, shared, from before the clone can be seen until its outcome is written. Postgres
 * lets go of the lock when the process or its connection is gone, so nobody has to guess from the
 * clone's age: a large copy can take hours.
 *
 * The lock is held twice:
 * - by one session of this process, for all its clones together, while they wait and copy. It is
 *   a connection outside the pool, so a small pool keeps its connections for requests;
 * - by the transaction that copies, so that a copy still going is seen even when that session was
 *   lost.
 *
 * Whoever ends a clone needs the lock alone (`takeLostClone`).
 */
const nameOf = (cloneId: string) => `workspace-clone:${cloneId}`;

/**
 * A machine that is cut off closes no connection. The server then asks for a sign of life and
 * gives up after about a minute, where Linux by itself waits two hours.
 */
export const KEEPALIVE = `set_config('tcp_keepalives_idle', '30', false),
  set_config('tcp_keepalives_interval', '10', false),
  set_config('tcp_keepalives_count', '3', false)`;

/** How long this waits to try again when a lost session could not be made. */
const AGAIN_AFTER_MS = 1000;

class CloneHolds {
  readonly #kernel: Kernel;
  readonly #held = new Set<string>();
  /** The clones whose lock the session has. */
  readonly #locked = new Set<string>();
  #session: Session | undefined;
  /** One change to the session at a time. */
  #turn: Promise<unknown> = Promise.resolve();

  constructor(kernel: Kernel) {
    this.#kernel = kernel;
  }

  /** Holds the lock of a clone. Throws when no connection can be had: then nothing is held. */
  hold(cloneId: string): Promise<void> {
    return this.#next(async () => {
      this.#held.add(cloneId);
      try {
        // Again once: the session can have been lost without a sign.
        await this.#lockAll().catch(() => this.#lockAll());
      } catch (error) {
        this.#held.delete(cloneId);
        this.#again();
        throw error;
      }
    });
  }

  release(cloneId: string): Promise<void> {
    return this.#next(async () => {
      this.#held.delete(cloneId);
      if (this.#held.size === 0) this.#close();
      if (!this.#session || !this.#locked.delete(cloneId)) return;
      const unlock = "select pg_advisory_unlock_shared(hashtextextended($1, 0))";
      // One that fails has lost its connection, and its locks with it.
      await this.#session.query(unlock, [nameOf(cloneId)]).catch(() => {});
    });
  }

  #next<T>(work: () => Promise<T>): Promise<T> {
    const done = this.#turn.then(work);
    this.#turn = done.catch(() => {});
    return done;
  }

  /** Makes the session if there is none, and locks what is held and not locked yet. */
  async #lockAll(): Promise<void> {
    try {
      let session = this.#session;
      if (!session) {
        const made = await this.#kernel.openSession(() => this.#lost(made));
        session = made;
        this.#session = made;
        await made.query(`select ${KEEPALIVE}`);
      }
      for (const id of this.#held) {
        if (this.#locked.has(id)) continue;
        const lock = "select pg_advisory_lock_shared(hashtextextended($1, 0))";
        await session.query(lock, [nameOf(id)]);
        this.#locked.add(id);
      }
    } catch (error) {
      this.#close();
      throw error;
    }
  }

  #close() {
    this.#session?.close();
    this.#session = undefined;
    this.#locked.clear();
  }

  #lost(session: Session) {
    if (this.#session !== session) return;
    this.#close();
    this.#again();
  }

  /** Takes the locks again at once: a clone that waits has no other sign of life. */
  #again() {
    if (this.#held.size === 0) return;
    this.#next(() => this.#lockAll()).catch((err) => {
      this.#kernel.log.warn({ err }, "the locks of the clones under way could not be taken again");
      setTimeout(() => this.#again(), AGAIN_AFTER_MS).unref();
    });
  }
}

const all = new WeakMap<Kernel, CloneHolds>();

/** The clones that this process makes. */
export function cloneHolds(kernel: Kernel): CloneHolds {
  let holds = all.get(kernel);
  if (!holds) {
    holds = new CloneHolds(kernel);
    all.set(kernel, holds);
  }
  return holds;
}

/** Called first by the transaction that copies. */
export async function holdWhileCopying(trx: Trx, cloneId: string): Promise<void> {
  await sql`select pg_advisory_xact_lock_shared(hashtextextended(${nameOf(cloneId)}, 0)),
    ${sql.raw(KEEPALIVE)}`.execute(trx);
}

/** Whether nobody makes this clone any more. If so, nobody can begin to until `trx` ends. */
export async function takeLostClone(trx: Trx, cloneId: string): Promise<boolean> {
  const { rows } = await sql<{ lost: boolean }>`
    select pg_try_advisory_xact_lock(hashtextextended(${nameOf(cloneId)}, 0)) as lost`.execute(trx);
  return rows[0]?.lost ?? false;
}
