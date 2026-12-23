import { type DataStore, sql } from "@volvel/db";
import type { Db } from "../audit.js";
import type { Kernel } from "../kernel.js";

/**
 * Table-level change marks (#423, decision 0014 §5). Every workspace table has a
 * statement trigger that appends one row to `data_change` for each statement that
 * writes it, whoever runs it: the row API, a script, a page action, an app, an import,
 * a clone, a model. Here the log is folded into one mark per table, and the marks are read.
 */

/** Rows of the log one fold reads at most, so that one fold stays short. */
const FOLD_BATCH = 50_000;

/** One table's mark. */
export interface ChangeMark {
  /** How many writing statements have committed. Only goes up, by one a statement. */
  sequence: number;
  /** When the last of them ran. Null for a table no statement has written since it was marked. */
  changedAt: Date | null;
}

/**
 * Folds the log of one database into its marks: deletes the rows it read, adds their count
 * to each table's sequence and sets the time of its last change. One replica folds a
 * database at a time: another that tries is told `busy`. Rows of a table the catalog no
 * longer has are dropped. Returns how many log rows were folded.
 */
export async function foldChanges(owner: Db, batch = FOLD_BATCH): Promise<number | "busy"> {
  return owner.transaction().execute(async (trx) => {
    // Advisory locks belong to one database, so each data store has its own.
    const locked = await sql<{ locked: boolean }>`
      select pg_try_advisory_xact_lock(hashtext('volvel:change-fold')) as locked
    `.execute(trx);
    if (!locked.rows[0]?.locked) return "busy" as const;
    let folded = 0;
    for (;;) {
      const result = await sql<{ n: string }>`
        with gone as (
          delete from data_change
          where ctid = any (array(select ctid from data_change limit ${batch}))
          returning table_id, at
        ),
        counted as (
          select table_id, count(*) as n, max(at) as at from gone group by table_id
        ),
        marked as (
          insert into data_mark (table_id, sequence, changed_at, folded_at)
          select c.table_id, c.n, c.at, now() from counted c
          where exists (select 1 from data_table d where d.id = c.table_id)
          on conflict (table_id) do update set
            sequence = data_mark.sequence + excluded.sequence,
            changed_at = greatest(data_mark.changed_at, excluded.changed_at),
            folded_at = excluded.folded_at
        )
        select coalesce(sum(n), 0)::text as n from counted
      `.execute(trx);
      const n = Number(result.rows[0]?.n ?? 0);
      folded += n;
      if (n < batch) return folded;
    }
  });
}

/**
 * The marks of some tables, by catalog ID, read in the data store that holds them. A table
 * no statement has written has sequence 0.
 *
 * The sequence counts the writes whose rows a statement run now can see, folded or not: a write's
 * row in the log commits with its rows. So a reader that takes the marks, and then reads the tables
 * in a later statement, has read every write they count, and a write that was open then is not
 * counted, however long ago it wrote. Two marks of a table are the same only when nothing
 * committed between them. The log and the marks are read in one statement, so that a fold in
 * between counts nothing twice.
 */
export async function changeMarks(
  db: Db,
  tableIds: readonly string[],
): Promise<Map<string, ChangeMark>> {
  const marks = new Map<string, ChangeMark>();
  for (const id of tableIds) marks.set(id, { sequence: 0, changedAt: null });
  if (tableIds.length === 0) return marks;
  const found = await sql<{ table_id: string; sequence: string; changed_at: Date }>`
    select table_id, sum(n)::text as sequence, max(at) as changed_at
    from (
      select table_id, sequence as n, changed_at as at from data_mark
      where table_id = any(${[...tableIds]}::uuid[])
      union all
      select table_id, 1, at from data_change where table_id = any(${[...tableIds]}::uuid[])
    ) as counted
    group by table_id
  `.execute(db);
  for (const row of found.rows) {
    marks.set(row.table_id, { sequence: Number(row.sequence), changedAt: row.changed_at });
  }
  return marks;
}

/** What a run records of its inputs: each one's count, by its name then and by its table's ID. */
export interface RunMarks {
  input_marks: string;
  table_marks: string;
}

/** The marks of some tables as they are now, for a run that is about to read them. */
export async function runMarks(
  db: Db,
  tables: readonly { id: string; name: string }[],
): Promise<RunMarks> {
  const marks = await changeMarks(
    db,
    tables.map((one) => one.id),
  );
  const count = (id: string) => marks.get(id)?.sequence ?? 0;
  return {
    input_marks: JSON.stringify(Object.fromEntries(tables.map((one) => [one.name, count(one.id)]))),
    table_marks: JSON.stringify(Object.fromEntries(tables.map((one) => [one.id, count(one.id)]))),
  };
}

/**
 * Folds every data store in use: the platform database, and each dedicated database a
 * tenant keeps its tables in. A store that cannot be reached is skipped this time: its log
 * waits for it.
 */
export async function foldAllChanges(kernel: Kernel): Promise<number> {
  const located = await kernel.db
    .selectFrom("tenant")
    .select(sql<string>`data_location ->> 'ref'`.as("name"))
    .where(sql`data_location ->> 'kind'`, "=", "dedicated")
    .distinct()
    .execute();
  const stores: (() => Promise<DataStore>)[] = [
    () => kernel.data.platform(),
    ...located.map((row) => () => kernel.data.location(row.name)),
  ];
  let folded = 0;
  for (const open of stores) {
    try {
      const done = await foldChanges((await open()).owner);
      if (done !== "busy") folded += done;
    } catch (error) {
      kernel.log.debug({ err: error }, "a data store's change log could not be folded");
    }
  }
  return folded;
}
