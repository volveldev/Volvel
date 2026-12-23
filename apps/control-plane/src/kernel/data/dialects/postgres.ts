import { isRelayed, newId, sql } from "@volvel/db";
import type { AnyDb, RowDialect, RowFailure, RowWriter, Sql } from "../dialect.js";
import { PLATFORM_TYPES } from "../platform-types.js";
import type { ColumnMeta, Row, RowTarget } from "../rows.js";

/**
 * Postgres, as the row layer has always written it: a workspace's own tables, and a Postgres
 * source. Moved here from `rows.ts` unchanged (#589): `rows-sql.test.ts` holds the statements it
 * sends, written before the move.
 */

/** Text to look for, with `%`, `_` and `\` taken literally. */
const pattern = (text: string) => `%${text.replace(/[\\%_]/g, "\\$&")}%`;

/** A column in a select list, under its logical name. Dates are read as text so no time zone touches them. */
function selected(column: ColumnMeta): Sql {
  const physical = sql.ref(column.physicalName);
  if (column.conversion === "zone")
    return sql`${physical} at time zone 'UTC' as ${sql.id(column.name)}`;
  if (column.conversion === "json") return sql`to_jsonb(${physical}) as ${sql.id(column.name)}`;
  if (column.conversion === "numeric") return sql`${physical}::numeric as ${sql.id(column.name)}`;
  if (column.type === "date" || column.conversion === "text" || !PLATFORM_TYPES.has(column.type))
    return sql`${physical}::text as ${sql.id(column.name)}`;
  return sql`${physical} as ${sql.id(column.name)}`;
}

const selectList = (target: RowTarget) => sql.join(target.columns.map(selected));
const table = (target: RowTarget) => sql.id(target.schema, target.table);
const keyRef = (target: RowTarget) =>
  sql.ref(
    target.columns.find((candidate) => candidate.name === target.key)?.physicalName ??
      String(target.key),
  );

/** What Postgres's codes mean (https://www.postgresql.org/docs/current/errcodes-appendix.html). */
function failure(error: unknown): RowFailure | undefined {
  const { code, detail, message, column, constraint } = error as {
    code?: string;
    detail?: string;
    message?: string;
    column?: string;
    constraint?: string;
  };
  switch (code) {
    case "57014":
      return { kind: "timeout" };
    case "42501":
      return (message ?? "").includes("row-level security") ? { kind: "denied" } : undefined;
    case "23505": {
      const named = /\(([^)]+)\)=/.exec(detail ?? "")?.[1];
      return {
        kind: "unique",
        ...(named ? { column: named } : {}),
        ...(constraint ? { constraint } : {}),
      };
    }
    case "23503":
      return (detail ?? "").includes("is still referenced")
        ? { kind: "referenced" }
        : { kind: "dangling" };
    case "23502":
      return { kind: "required", ...(column ? { column } : {}) };
    case "23514":
      return { kind: "check", ...(constraint ? { constraint } : {}) };
    case "22P02":
    case "22007":
    case "22008":
    case "22003":
      return { kind: "fits" };
    // A character Postgres cannot store, and text it cannot encode.
    case "22021":
    case "22P05":
      return { kind: "character" };
    case "54000":
    case "54001":
      return { kind: "too_long" };
    // More values than the protocol carries in one statement.
    case "08P01":
      return { kind: "too_many" };
    default:
      return undefined;
  }
}

const bound = (meta: ColumnMeta, value: unknown) =>
  value === null
    ? sql`${value}`
    : meta.type === "json"
      ? sql`${value}::jsonb`
      : meta.type === "enum_list"
        ? sql`${value}::text[]`
        : sql`${value}`;

/** The columns an insert names, and each row's values in their order: the default where none is given. */
function tuples(target: RowTarget, rows: Map<ColumnMeta, unknown>[], id?: string) {
  const writable = target.columns.filter((meta) => meta.writable);
  const names = [
    ...(target.managed ? [sql.id("id")] : []),
    ...writable.map((meta) => sql.id(meta.physicalName)),
  ];
  const values = rows.map((row) => {
    const cells = writable.map((meta) =>
      row.has(meta) && !(row.get(meta) === null && meta.hasDefault && meta.required)
        ? bound(meta, row.get(meta))
        : sql`default`,
    );
    return sql`(${sql.join([...(target.managed ? [sql`${id ?? newId()}`] : []), ...cells])})`;
  });
  return { names, values, writable };
}

const write: RowWriter = {
  bound,
  async insert(db, target, rows, id) {
    const { names, values } = tuples(target, rows, id);
    // Only a row with this very ID is passed over: every other unique column refuses as ever.
    const once = id === undefined ? sql`` : sql`on conflict (id) do nothing`;
    // A statement carries at most 65,535 values, so a big batch goes in as several, in the
    // one transaction the caller holds: all of it is inserted or none.
    const perStatement = Math.max(1, Math.floor(60_000 / Math.max(names.length, 1)));
    const written: Row[] = [];
    for (let from = 0; from < values.length; from += perStatement) {
      const result = await sql<Row>`
        insert into ${table(target)} (${sql.join(names)})
        values ${sql.join(values.slice(from, from + perStatement))}
        ${once}
        returning ${selectList(target)}
      `.execute(db);
      written.push(...result.rows);
    }
    return written;
  },
  async update(db, target, key, values) {
    const assignments = [...values].map(
      ([meta, value]) => sql`${sql.id(meta.physicalName)} = ${bound(meta, value)}`,
    );
    if (target.managed) assignments.push(sql`updated_at = now()`);
    const result = await sql<Row>`
      update ${table(target)} set ${sql.join(assignments)}
      where ${keyRef(target)} = ${key}
      returning ${selectList(target)}
    `.execute(db);
    return result.rows[0];
  },
  async hold(db, target, key, columns) {
    // The lock that an update takes. `for update` also waits for the key of a row that refers to
    // this one, and two transactions that each add one would then wait for each other.
    const result = await sql<Row>`
      select ${sql.join(columns.map(selected))} from ${table(target)}
      where ${keyRef(target)} = ${key} for no key update
    `.execute(db);
    return result.rows[0];
  },
  async remove(db, target, key) {
    const result = await sql`
      delete from ${table(target)}
      where ${keyRef(target)} = ${key}
    `.execute(db);
    return (result.numAffectedRows ?? 0n) > 0n;
  },
  async delete(db, target, keys) {
    const result = await sql<{ id: unknown }>`
      delete from ${table(target)}
      where ${keyRef(target)} in (${sql.join(keys.map((key) => sql`${key}`))})
      returning ${keyRef(target)} as id
    `.execute(db);
    return result.rows.map((row) => row.id);
  },
  async upsert(db, target, rows, on) {
    const { names, values, writable } = tuples(target, rows);
    const changed = writable
      .filter((meta) => meta !== on)
      .map((meta) => sql`${sql.id(meta.physicalName)} = excluded.${sql.id(meta.physicalName)}`);
    if (target.managed) changed.push(sql`updated_at = now()`);
    const result = await sql<Row>`
      insert into ${table(target)} (${sql.join(names)})
      values ${sql.join(values)}
      on conflict (${sql.id(on.physicalName)})
      ${changed.length > 0 ? sql`do update set ${sql.join(changed)}` : sql`do nothing`}
      returning ${selectList(target)}
    `.execute(db);
    return result.rows;
  },
};

export const postgresDialect: RowDialect = {
  connector: "postgres",
  selected,
  text: (ref) => sql`${ref}::text`,
  always: () => sql`true`,
  contains: (ref, text) => sql`${ref} ilike ${pattern(text)}`,
  lacks: (ref, text) => sql`not coalesce(${ref} ilike ${pattern(text)}, false)`,
  notIn: (ref, rows) => sql`not coalesce(${ref} in ${rows}, false)`,
  among: (ref, values, type) =>
    type === "uuid" ? sql`${ref} = any (${values}::uuid[])` : sql`${ref} = any (${values}::text[])`,
  holds: (ref, value) => sql`${ref} @> array[${value}]::text[]`,
  order: (ref, descending) => sql`${ref} ${sql.raw(descending ? "desc" : "asc")} nulls last`,
  page: (limit, offset) =>
    offset === undefined ? sql`limit ${limit}` : sql`limit ${limit} offset ${offset}`,
  time: (value) => ({
    from: sql`${value}::timestamptz`,
    to: sql`(${value}::timestamptz + interval '1 millisecond')`,
  }),
  number: (text) => sql`${text}`,
  // Buckets begin at midnight UTC, so the answer does not depend on who is asking.
  bucket: (unit, ref, type) =>
    type === "timestamp"
      ? sql`date_trunc(${sql.lit(unit)}, ${ref}, 'UTC')`
      : sql`date_trunc(${sql.lit(unit)}, ${ref}::timestamp)::date`,
  groupBy: (groups) => sql.join(groups.map((group) => sql.raw(String(group.position)))),
  count: () => sql`count(*)`,
  async limited(db: AnyDb, ms, run) {
    // A source read through a worker has no session here: each statement is held to the
    // worker's own 15 seconds (decision 0024 §3).
    if (isRelayed(db)) return run();
    // For the rest of the transaction: a statement the caller runs after is held to it too.
    await sql`select set_config('statement_timeout', ${String(ms)}, true)`.execute(db);
    return run();
  },
  failure,
  maxParameters: 65_535,
  write,
};
