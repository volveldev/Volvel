// Spike #582: the row layer's read half behind a dialect, on Kysely's own dialects. Never merged.
import { Kysely, MssqlDialect, MysqlDialect, PostgresDialect, sql } from "kysely";
import mysql from "mysql2";
import pg from "pg";
import * as tarn from "tarn";
import * as tedious from "tedious";

const nullsLast = (ref, desc) => sql`${ref} ${sql.raw(desc ? "desc" : "asc")} nulls last`;
const caseNullsLast = (ref, desc) =>
  sql`case when ${ref} is null then 1 else 0 end, ${ref} ${sql.raw(desc ? "desc" : "asc")}`;

export const dialects = {
  postgres: {
    contains: (ref, pattern) => sql`${ref} ilike ${pattern}`,
    order: nullsLast,
    page: (limit, offset) => sql`limit ${limit} offset ${offset}`,
    top: () => sql``,
    bucket: (unit, ref) => sql`date_trunc(${sql.lit(unit)}, ${ref}, 'UTC')`,
    bucketText: (unit, ref) => sql`to_char(date_trunc(${sql.lit(unit)}, ${ref}, 'UTC'), 'YYYY-MM-DD')`,
    count: () => sql`count(*)`,
    sumText: (ref) => sql`sum(${ref})::text`,
    truthy: sql`true`,
    groupByPosition: true,
    asText: (ref) => sql`${ref}::text`,
  },
  mysql: {
    // utf8mb4_0900_ai_ci is blind to accents too: `as_ci` keeps ñ apart from n, as ilike does.
    contains: (ref, pattern) => sql`${ref} like ${pattern} collate utf8mb4_0900_as_ci`,
    order: caseNullsLast,
    page: (limit, offset) => sql`limit ${limit} offset ${offset}`,
    top: () => sql``,
    // The session's time_zone is +00:00, so a timestamp's day is UTC's.
    bucket: (unit, ref) =>
      unit === "day"
        ? sql`date(${ref})`
        : unit === "week"
          ? sql`date(${ref}) - interval weekday(${ref}) day`
          : unit === "month"
            ? sql`date_format(${ref}, '%Y-%m-01')`
            : sql`date_format(${ref}, '%Y-01-01')`,
    bucketText: (unit, ref) => sql`cast(${dialects.mysql.bucket(unit, ref)} as char)`,
    count: () => sql`count(*)`,
    sumText: (ref) => sql`cast(sum(${ref}) as char)`,
    truthy: sql`true`,
    groupByPosition: true,
    asText: (ref) => sql`cast(${ref} as char)`,
  },
  mssql: {
    contains: (ref, pattern) => sql`${ref} collate Latin1_General_100_CI_AS_SC_UTF8 like ${pattern.replaceAll('[', '\\[')} escape '\\'`,
    order: caseNullsLast,
    // OFFSET … FETCH needs an ORDER BY, which every page has (the key breaks ties).
    page: (limit, offset) => sql`offset ${sql.lit(offset)} rows fetch next ${sql.lit(limit)} rows only`,
    top: (limit) => sql`top (${sql.lit(limit)})`,
    bucket: (unit, ref) => sql`datetrunc(${sql.raw(unit === "week" ? "iso_week" : unit)}, ${ref})`,
    bucketText: (unit, ref) =>
      sql`convert(varchar(10), datetrunc(${sql.raw(unit === "week" ? "iso_week" : unit)}, ${ref}), 23)`,
    count: () => sql`count_big(*)`,
    sumText: (ref) => sql`cast(sum(${ref}) as varchar(60))`,
    truthy: sql`1 = 1`,
    asText: (ref) => sql`cast(${ref} as nvarchar(max))`,
  },
};

export function connect(kind, env) {
  if (kind === "postgres")
    return new Kysely({ dialect: new PostgresDialect({ pool: new pg.Pool({ connectionString: env.PGURL_BASE + "/research0120_582", max: 2 }) }) });
  if (kind === "mysql")
    return new Kysely({
      dialect: new MysqlDialect({
        pool: mysql.createPool({ host: "127.0.0.1", port: 33069, user: "root", password: env.MYSQL_ROOT_PASSWORD, database: "research0120_582", ssl: { rejectUnauthorized: false }, connectionLimit: 2, timezone: "Z", dateStrings: true, supportBigNumbers: true, bigNumberStrings: true }),
      }),
    });
  return new Kysely({
    dialect: new MssqlDialect({
      tarn: { ...tarn, options: { min: 0, max: 2 } },
      tedious: {
        ...tedious,
        connectionFactory: () =>
          new tedious.Connection({
            server: "127.0.0.1",
            authentication: { type: "default", options: { userName: "sa", password: env.MSSQL_SA_PASSWORD } },
            options: { port: 14339, database: "research0120_582", trustServerCertificate: true, encrypt: true },
          }),
      },
    }),
  });
}

/** findRows, cut down: a filter, a search, a sort and a page. */
export async function findRows(db, d, table, q) {
  const where = [];
  if (q.gt) where.push(sql`${sql.ref(q.gt.column)} > ${q.gt.value}`);
  if (q.contains) where.push(d.contains(sql.ref(q.contains.column), `%${q.contains.value.replace(/[\\%_]/g, "\\$&")}%`));
  const order = [d.order(sql.ref(q.sort.column), q.sort.desc), sql`${sql.ref("id")} asc`];
  return (
    await sql`select ${sql.join(q.select.map((c) => sql`${d.asText(sql.ref(c))} as ${sql.id(c)}`))} from ${sql.table(table)}
      where ${where.length ? sql.join(where, sql` and `) : d.truthy}
      order by ${sql.join(order)} ${d.page(q.limit, q.offset)}`.execute(db)
  ).rows;
}

/** aggregateRows, cut down: count and sum by a bucket of a time. */
export async function aggregateRows(db, d, table, q) {
  const b = d.bucketText(q.bucket, sql.ref(q.column));
  return (
    await sql`select ${b} as g0, ${d.count()} as a0, ${d.sumText(sql.ref(q.sum))} as a1 from ${sql.table(table)}
      group by ${d.groupByPosition ? sql.raw('1') : d.bucket(q.bucket, sql.ref(q.column))} order by 1 ${d.page(q.limit, 0)}`.execute(db)
  ).rows;
}
