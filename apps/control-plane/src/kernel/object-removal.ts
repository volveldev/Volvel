import { setTimeout as sleep } from "node:timers/promises";
import { sql } from "@volvel/db";
import type { Db, Trx } from "./audit.js";
import type { Kernel } from "./kernel.js";

/**
 * How a file leaves the file storage. The storage is not part of a transaction, and it
 * may not answer. So a file that has to go is first written down, in the transaction that removes
 * the last row that names it. Its entry goes when the file is gone, and a background step tries
 * again until then.
 *
 * A file that is stored before its row is written down first too (`expectObjects`), and the
 * transaction that adds the row takes the entry out (`keepObjects`). When that never comes, the
 * file is removed as any other.
 */

/** The time a file has to get its row. A slow upload of a large file must fit in it. */
const TIME_FOR_ITS_ROW = "24 hours";

/** Files removed at the same time. */
const AT_ONCE = 20;

/**
 * An entry is held while the storage is asked, for at most this long. No transaction and no
 * connection is open meanwhile: a storage that is slow must not use up the platform's pool.
 */
const HOLD = "10 minutes";

/** How long is waited for files that are being removed at this moment. */
const HOLD_WAIT_MS = 30_000;

/** The background step goes on for no longer than this, and takes the rest at its next turn. */
const STEP_MS = 30_000;

/** The log says that a file is still there when it should have been gone for this long. */
const LATE_MS = 24 * 60 * 60_000;

/** Files whose last row goes with this transaction: they are removed after it, now or later. */
export async function removeObjectsLater(db: Db | Trx, keys: string[]) {
  if (keys.length === 0) return;
  await sql`
    insert into object_removal (key) select distinct unnest(${keys}::text[])
    on conflict (key) do update set not_before = now(), since = now()
  `.execute(db);
}

/** Files that are about to be stored and have no row yet. Commit this before they are stored. */
export async function expectObjects(db: Db | Trx, keys: string[]) {
  if (keys.length === 0) return;
  await sql`
    insert into object_removal (key, not_before, since)
    select distinct on (key) key, now() + ${TIME_FOR_ITS_ROW}::interval, now() + ${TIME_FOR_ITS_ROW}::interval
    from unnest(${keys}::text[]) as key
    on conflict (key) do update set not_before = excluded.not_before, since = excluded.since
  `.execute(db);
}

/**
 * Takes files back that are to be removed, because rows of this transaction name them again. The
 * caller must have made sure that they are its own. Until the transaction ends nobody else can
 * remove them, and when it rolls back they are to be removed as before.
 *
 * Answers the keys that had an entry. A file that is being removed at this moment is waited for:
 * undefined when that takes too long. Only after this does the storage say what is there.
 */
export async function takeBackObjects(
  trx: Trx,
  keys: string[],
  waitMs = HOLD_WAIT_MS,
): Promise<Set<string> | undefined> {
  const taken = new Set<string>();
  const until = Date.now() + waitMs;
  for (;;) {
    const free = await sql<{ key: string }>`
      delete from object_removal
      where key = any(${keys}::text[]) and (held_until is null or held_until < now())
      returning key
    `.execute(trx);
    for (const { key } of free.rows) taken.add(key);
    const held = await trx
      .selectFrom("object_removal")
      .select("key")
      .where(sql<boolean>`key = any(${keys}::text[])`)
      .limit(1)
      .execute();
    if (held.length === 0) return taken;
    if (Date.now() >= until) return undefined;
    await sleep(250);
  }
}

/**
 * Files that a row names from this transaction on: they are not removed. Answers the keys that
 * had an entry. When a key is not in the answer, its file is gone or is being removed: the caller
 * must not add the row.
 */
export async function keepObjects(trx: Trx, keys: string[]): Promise<Set<string>> {
  const kept = await trx
    .deleteFrom("object_removal")
    .where(sql<boolean>`key = any(${keys}::text[]) and held_until is null`)
    .returning("key")
    .execute();
  return new Set(kept.map((row) => row.key));
}

/**
 * Removes files whose row did not come, at once. Only those that still have an entry: a change
 * can fail after its commit, or its answer can be lost, and then rows name the files. It never
 * throws, and the background step does what is left.
 */
export async function removeUnkept(kernel: Kernel, keys: string[]) {
  try {
    await sql`
      update object_removal set not_before = now(), since = now()
      where key = any(${keys}::text[])
    `.execute(kernel.db);
  } catch (error) {
    kernel.log.warn({ err: error }, "files that got no row are removed later");
    return;
  }
  await removeObjects(kernel, keys);
}

interface Batch {
  tried: number;
  removed: number;
}

/**
 * Removes one batch of files that are due, of these keys or of all. It holds their entries until
 * the storage has answered: nobody can take a file back while it is being removed, and another
 * replica takes other files.
 */
async function removeBatch(kernel: Kernel, keys?: string[]): Promise<Batch> {
  // The time that a hold ends says whose it is: when it ran out, another replica can have its own.
  const { rows: entries } = await sql<{ key: string; since: Date; hold: string }>`
    update object_removal set held_until = now() + ${HOLD}::interval
    where key in (
      select key from object_removal
      where not_before <= now() and (held_until is null or held_until < now())
        ${keys ? sql`and key = any(${keys}::text[])` : sql``}
      order by not_before limit ${AT_ONCE}
      for update skip locked
    )
    returning key, since, held_until::text as hold
  `.execute(kernel.db);
  const hold = entries[0]?.hold ?? null;
  const gone: string[] = [];
  const left: { key: string; since: Date; error: unknown }[] = [];
  await Promise.all(
    entries.map(({ key, since }) =>
      kernel.storage.remove(key).then(
        () => gone.push(key),
        (error) => left.push({ key, since, error }),
      ),
    ),
  );
  if (gone.length > 0) {
    await sql`
      delete from object_removal
      where key = any(${gone}::text[]) and held_until = ${hold}::timestamptz
    `.execute(kernel.db);
  }
  const first = left[0];
  if (first) {
    // After 1, 2, 4 … minutes, and then every six hours.
    await sql`
      update object_removal set
        tries = tries + 1,
        held_until = null,
        not_before = now() + least(interval '1 minute' * (2 ^ least(tries, 10)), interval '6 hours')
      where key = any(${left.map((one) => one.key)}::text[]) and held_until = ${hold}::timestamptz
    `.execute(kernel.db);
    const since = new Date(Math.min(...left.map((one) => one.since.getTime())));
    kernel.log.warn(
      { err: first.error, key: first.key, files: left.length, since },
      Date.now() - since.getTime() > LATE_MS
        ? "files of deleted data are in the file storage for more than a day, because they cannot be removed; Volvel tries again"
        : "files could not be removed from the file storage; Volvel tries again",
    );
  }
  return { tried: entries.length, removed: gone.length };
}

/**
 * Removes files that were written down, once that is committed. When the storage refuses a whole
 * batch it stops, so the caller does not wait for a storage that is away. It never throws: the
 * background step removes what is left. Answers how many are gone.
 */
export async function removeObjects(kernel: Kernel, keys: string[]): Promise<number> {
  let gone = 0;
  try {
    for (let at = 0; at < keys.length; at += AT_ONCE) {
      const { tried, removed } = await removeBatch(kernel, keys.slice(at, at + AT_ONCE));
      gone += removed;
      if (tried > 0 && removed === 0) break;
    }
  } catch (error) {
    kernel.log.warn({ err: error }, "files of deleted data are removed later");
  }
  return gone;
}

/** The background step: files whose removal failed, never came, or whose row never came. */
export async function removeDueObjects(kernel: Kernel): Promise<number> {
  const until = Date.now() + STEP_MS;
  let removed = 0;
  while (Date.now() < until) {
    const batch = await removeBatch(kernel);
    removed += batch.removed;
    if (batch.tried < AT_ONCE || batch.removed === 0) break;
  }
  return removed;
}
