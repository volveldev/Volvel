import { createHash } from "node:crypto";
import { type Kysely, type PlatformSchema, sql } from "@volvel/db";
import { HttpError } from "../../errors.js";
import { loadCatalog, workspaceSchema } from "../apply.js";
import { lockKey, querySchema, queryViewsLock, viewName } from "./view-name.js";

export { querySchema };

/**
 * The views a query reads (Decision 0003, guard 3, as amended by 0012, section 7). Each
 * workspace has a schema beside the one its tables are in, holding one view for each live
 * table: named for the table's path, with the columns it has now under the names they have
 * now. A view is made `security_invoker`, so the table's row policy applies to whoever asks,
 * as it does when the table is read directly.
 *
 * The views are made when a query finds them out of date, which covers every way a table
 * changes: a deploy, an import, a clone, a promotion, a restore. Only the views whose table
 * changed are made again, one at a time, so a reader holding one view in an open transaction
 * holds up only a change to that view; and that change waits for it at most
 * `VIEWS_LOCK_TIMEOUT`, past which the query is answered 503, try again, rather than every
 * query of the workspace queueing behind one long reader.
 */

const SYSTEM = ["id", "created_at", "updated_at"];

/** How long making a view the query reads waits for a lock before the query is told to try again. */
export const VIEWS_LOCK_TIMEOUT = "5s";
/** How long making a view the query does not read waits, before it is left for a later query. */
const ASIDE_LOCK_TIMEOUT = "100ms";

/** The answer when a view the query reads could not be made in time. */
export const viewsBusy = () =>
  new HttpError(
    503,
    "busy",
    "A table this query reads has just changed, and another query still holds it. Try again in a moment.",
    undefined,
    { "retry-after": "5" },
  );

/** Serializes the making of one view between requests that find it out of date. */
const viewLock = (workspaceId: string, view: string) => lockKey(`q:${workspaceId}:${view}`);

const hashOf = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

/** A lock was not had within `lock_timeout`. */
const timedOut = (error: unknown) => (error as { code?: unknown }).code === "55P03";

interface ViewShape {
  name: string;
  physical: string;
  columns: { name: string; physical: string }[];
  /** A hash of the above, kept as the view's comment. */
  made: string;
}

export interface QueryTables {
  schema: string;
  /** The paths of the tables that have a view, with the resource each belongs to. */
  tables: Map<string, { resourceId: string | null }>;
  /** What each view is to be made from, by its name. */
  views: Map<string, ViewShape>;
  /** A hash of every view's, kept as the schema's comment once all of them are made. */
  made: string;
}

/** The tables a query may name, and what their views are to be made from. Makes nothing. */
export async function queryTables(
  owner: Kysely<PlatformSchema>,
  workspaceId: string,
): Promise<QueryTables> {
  const catalog = (await loadCatalog(owner, workspaceId)).filter(
    (table) => table.status === "active",
  );
  const views = new Map(
    catalog.map((table) => {
      const view = {
        name: viewName(table.name),
        physical: table.physicalName,
        columns: table.columns
          .filter((column) => column.status === "active")
          .map((column) => ({ name: column.name, physical: column.physicalName })),
      };
      return [view.name, { ...view, made: hashOf(view) }];
    }),
  );
  return {
    schema: querySchema(workspaceId),
    tables: new Map(catalog.map((table) => [table.name, { resourceId: table.resourceId ?? null }])),
    views,
    made: hashOf([...views.values()].map((view) => view.made)),
  };
}

/**
 * Makes sure the views a query reads (`reads`, by view name) are the ones their tables call
 * for. What they were all made from is kept as the schema's comment, so a workspace whose
 * tables have not changed costs one look at it. When it differs, each view keeps what it was
 * made from as its own comment, and only those that differ are made again: the ones the query
 * reads waiting up to `VIEWS_LOCK_TIMEOUT` (then 503), the others briefly, being left for a
 * later query when a reader holds them.
 */
export async function ensureQueryViews(
  owner: Kysely<PlatformSchema>,
  role: string,
  workspaceId: string,
  wanted: QueryTables,
  reads: Iterable<string>,
): Promise<void> {
  const { schema } = wanted;
  const found = await sql<{ made: string | null }>`
    select obj_description(n.oid, 'pg_namespace') as made
    from pg_namespace n where n.nspname = ${schema}
  `.execute(owner);
  if (found.rows[0]?.made === wanted.made) return;
  if (found.rows.length === 0) {
    await locked(owner, VIEWS_LOCK_TIMEOUT, async (trx) => {
      await sql`select pg_advisory_xact_lock(${queryViewsLock(workspaceId)}::bigint)`.execute(trx);
      await sql`create schema if not exists ${sql.id(schema)}`.execute(trx);
      await sql`grant usage on schema ${sql.id(schema)} to ${sql.id(role)}`.execute(trx);
    });
  }

  const existing = await madeViews(owner, schema);
  const read = new Set(reads);
  let behind = false;
  const names = [...new Set([...wanted.views.keys(), ...existing.keys()])].filter(
    (name) => existing.get(name) !== wanted.views.get(name)?.made,
  );
  // Those the query reads first, each in a transaction of its own. A view no table calls for
  // any more (its table was retired or renamed) is dropped the same way.
  for (const name of names.sort((a, b) => Number(read.has(b)) - Number(read.has(a)))) {
    const mustHave = read.has(name);
    try {
      await locked(owner, mustHave ? VIEWS_LOCK_TIMEOUT : ASIDE_LOCK_TIMEOUT, (trx) =>
        makeView(trx, role, workspaceId, schema, name),
      );
    } catch (error) {
      if (!timedOut(error)) throw error;
      if (mustHave) throw viewsBusy();
      behind = true;
    }
  }
  if (behind) return;
  // All of them made: noted, so that the next query looks no further. One request notes it.
  await locked(owner, ASIDE_LOCK_TIMEOUT, async (trx) => {
    const got = await sql<{ got: boolean }>`
      select pg_try_advisory_xact_lock(${queryViewsLock(workspaceId)}::bigint) as got
    `.execute(trx);
    if (!got.rows[0]?.got) return;
    // Looked at again under the lock, which a deploy that drops views holds until it is done.
    const now = await madeViews(trx, schema);
    if (now.size !== wanted.views.size) return;
    for (const [name, view] of wanted.views) if (now.get(name) !== view.made) return;
    await sql`comment on schema ${sql.id(schema)} is ${sql.lit(wanted.made)}`.execute(trx);
  }).catch((error) => {
    if (!timedOut(error)) throw error;
  });
}

/** Runs `work` in a transaction whose every wait for a lock gives up after `timeout`. */
function locked<T>(
  owner: Kysely<PlatformSchema>,
  timeout: string,
  work: (trx: Kysely<PlatformSchema>) => Promise<T>,
): Promise<T> {
  return owner.transaction().execute(async (trx) => {
    await sql`select set_config('lock_timeout', ${timeout}, true)`.execute(trx);
    return work(trx);
  });
}

/** The views of the schema, with what each was made from. */
async function madeViews(db: Kysely<PlatformSchema>, schema: string, only?: string) {
  const rows = await sql<{ name: string; made: string | null }>`
    select c.relname as name, obj_description(c.oid, 'pg_class') as made
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = ${schema} and c.relkind = 'v'
      ${only === undefined ? sql`` : sql`and c.relname = ${only}`}
  `.execute(db);
  return new Map(rows.rows.map((row) => [row.name, row.made]));
}

/**
 * Makes one view as its table is now, or drops it when no table calls for it. What it is made
 * from is read again once the view's lock is held, so a request that read the tables before a
 * deploy never puts back a view the deploy changed.
 */
async function makeView(
  trx: Kysely<PlatformSchema>,
  role: string,
  workspaceId: string,
  schema: string,
  name: string,
) {
  await sql`select pg_advisory_xact_lock(${viewLock(workspaceId, name)}::bigint)`.execute(trx);
  const shape = (await queryTables(trx, workspaceId)).views.get(name);
  const now = await madeViews(trx, schema, name);
  const view = sql.id(schema, name);
  if (!shape) {
    if (now.has(name)) await sql`drop view ${view}`.execute(trx);
    return;
  }
  // Another request may have made it while this one waited.
  if (now.get(name) === shape.made) return;
  if (now.has(name)) await sql`drop view ${view}`.execute(trx);
  const columns = [
    ...SYSTEM.map((column) => sql.id(column)),
    ...shape.columns.map((column) => sql`${sql.id(column.physical)} as ${sql.id(column.name)}`),
  ];
  await sql`
    create view ${view} with (security_invoker = true) as
    select ${sql.join(columns)} from ${sql.id(workspaceSchema(workspaceId), shape.physical)}
  `.execute(trx);
  await sql`grant select on ${view} to ${sql.id(role)}`.execute(trx);
  await sql`comment on view ${view} is ${sql.lit(shape.made)}`.execute(trx);
}
