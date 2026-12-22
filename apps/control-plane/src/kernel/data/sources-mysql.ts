import { type Kysely, sql } from "@volvel/db";
import { type SourceConversion, sourceColumnType } from "@volvel/manifest";
import type { ColumnMeta, RowTarget } from "./rows.js";

// biome-ignore lint/suspicious/noExplicitAny: an external database has no schema known in advance
type AnyDb = Kysely<any>;

/** Why a MySQL source's rows are only read: said by the source page, and by the API's refusal. */
export const MYSQL_READ_ONLY = "Volvel reads MySQL sources and does not write to them.";

/**
 * What a column's meta says of its type in MySQL, for every way a MySQL table is described: an
 * `enum` and a `set` sort by the place of a value in the list they were declared with, which the
 * dialect must know to page by (`RowDialect.place`).
 */
export const mysqlSourceType = (type: string): Pick<ColumnMeta, "sourceType"> =>
  /^(enum|set)$/i.test(type) ? { sourceType: type.toLowerCase() } : {};

/** A MySQL column as the one type map shows it (decision 0023 §7). Never writable. */
export function mysqlColumnMeta(column: { type: string; columnType: string }): {
  type: string;
  conversion?: SourceConversion;
  single?: true;
  writable: false;
} {
  const answer = sourceColumnType({
    connector: "mysql",
    type: column.type,
    columnType: column.columnType,
  });
  if (answer.type === null) return { type: column.type, writable: false };
  return {
    type: answer.type,
    ...(answer.conversion ? { conversion: answer.conversion } : {}),
    ...(column.type === "float" ? { single: true as const } : {}),
    writable: false,
  };
}

/**
 * The tables and views of a MySQL source's database, as the platform reads them (decision 0023
 * §10): each column by the MySQL map, the key a single-column primary key, else a single-column
 * unique key that is never empty. `information_schema` shows only what the source's user may
 * read. Read-only: no write is offered, and the page says why.
 */
export async function mysqlSourceTables(db: AnyDb, database: string): Promise<RowTarget[]> {
  const columns = await sql<{
    table_name: string;
    column_name: string;
    data_type: string;
    column_type: string;
    not_null: string;
    has_default: string;
  }>`
    select c.table_name as table_name, c.column_name as column_name,
      lower(c.data_type) as data_type, lower(c.column_type) as column_type,
      c.is_nullable = 'NO' as not_null,
      (c.column_default is not null or c.extra like '%auto_increment%'
        or c.extra like '%generated%') as has_default
    from information_schema.columns c
    where c.table_schema = ${database}
    order by cast(c.table_name as binary), c.ordinal_position
  `.execute(db);
  const keys = await sql<{ table_name: string; column_name: string; is_primary: string }>`
    select k.table_name, k.column_name, k.is_primary
    from (
      select s.table_name as table_name, s.index_name as index_name,
        min(s.column_name) as column_name, s.index_name = 'PRIMARY' as is_primary,
        count(*) as parts, min(c.is_nullable) as nullable
      from information_schema.statistics s
      join information_schema.columns c on c.table_schema = s.table_schema
        and c.table_name = s.table_name and c.column_name = s.column_name
      where s.table_schema = ${database} and s.non_unique = 0
      group by s.table_name, s.index_name
    ) as k
    where k.parts = 1 and (k.is_primary or k.nullable = 'NO')
    order by k.table_name, k.is_primary desc, k.index_name
  `.execute(db);
  const names = [...new Set(columns.rows.map((column) => column.table_name))];
  return names.map((name) => {
    const candidates = keys.rows.filter((candidate) => candidate.table_name === name);
    const key =
      candidates.find((candidate) => candidate.is_primary === "1") ?? candidates[0] ?? undefined;
    return {
      name,
      schema: database,
      table: name,
      key: key?.column_name ?? null,
      writes: { insert: false, update: false, delete: false },
      readOnly: MYSQL_READ_ONLY,
      managed: false,
      policy: { type: "open" as const },
      resourceId: null,
      connector: "mysql" as const,
      columns: columns.rows
        .filter((column) => column.table_name === name)
        .map(
          (column): ColumnMeta => ({
            name: column.column_name,
            physicalName: column.column_name,
            ...mysqlColumnMeta({ type: column.data_type, columnType: column.column_type }),
            ...mysqlSourceType(column.data_type),
            required: column.not_null === "1",
            hasDefault: column.has_default === "1",
          }),
        ),
    };
  });
}
